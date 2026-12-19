"""
FastAPI Backend Application for Slate.
Handles:
- Complete Authentication (Login, Sign-Up, Logout) & Centralized Role-Based Access Control (RBAC)
- Virtual Online Classroom & Real-Time Classes with Admin & HOD Universal Monitoring
- File-Based AI Document & Assignment Detection (PDF, DOCX, DOC, TXT)
- Semester Course Enrollment & Issuance Management (Administrator Controlled)
- Subject-Wise Attendance & Admit Card PDF Generation with HOD Eligibility Overrides
- Preserved Core Modules: Weekly Course Modules, Grading, CR Governance, Confidential Complaints to HOD, Transcripts, Fee Ledger
"""
import os
import io
import json
import uuid
from typing import Optional, Dict, Any, List
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI, HTTPException, Depends, Query, Request, status, UploadFile, File, Form, Header
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse, Response, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle

import database
from database import hash_password
import cache_storage
from ai_engine import extract_text_from_file, analyze_text_for_ai, create_sample_files

app = FastAPI(title="Slate", version="4.0.0")

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    if request.url.path.startswith("/static/"):
        response.headers.setdefault("Cache-Control", "public, max-age=3600")
    elif request.url.path == "/":
        response.headers.setdefault("Cache-Control", "no-cache, must-revalidate")
    return response

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
TEMPLATES_DIR = os.path.join(BASE_DIR, "templates")
UPLOADS_DIR = "/tmp/uploads" if os.environ.get("VERCEL") else os.path.join(BASE_DIR, "uploads")
SUBMISSIONS_DIR = os.path.join(UPLOADS_DIR, "submissions")
SAMPLES_DIR = os.path.join(UPLOADS_DIR, "samples")
MODULES_DIR = os.path.join(UPLOADS_DIR, "modules")

if not os.environ.get("VERCEL"):
    os.makedirs(STATIC_DIR, exist_ok=True)
    os.makedirs(os.path.join(STATIC_DIR, "css"), exist_ok=True)
    os.makedirs(os.path.join(STATIC_DIR, "js"), exist_ok=True)
    os.makedirs(TEMPLATES_DIR, exist_ok=True)
os.makedirs(UPLOADS_DIR, exist_ok=True)
os.makedirs(SUBMISSIONS_DIR, exist_ok=True)
os.makedirs(MODULES_DIR, exist_ok=True)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.mount("/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")

# -------------------------------------------------------------
# Authentication & Centralized RBAC Dependencies
# -------------------------------------------------------------
def get_current_user(request: Request = None, authorization: Optional[str] = Header(None)) -> dict:
    """
    Validates user session strictly via Bearer token, query token, or cookie
    using Redis cache first and Neon PostgreSQL sessions table as source of truth.
    """
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split(" ")[1]
    elif request and request.query_params.get("token"):
        token = request.query_params.get("token")
    elif request and "slate_token" in request.cookies:
        token = request.cookies.get("slate_token")

    if not token:
        raise HTTPException(status_code=401, detail="Authentication required. Please log in.")

    cached_user = cache_storage.cache_get(f"session:{token}")
    if cached_user:
        return cached_user

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT u.* FROM users u
        JOIN sessions s ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > CURRENT_TIMESTAMP
    """, (token,))
    user = cursor.fetchone()
    conn.close()

    if not user:
        raise HTTPException(status_code=401, detail="Session expired or invalid. Please log in again.")
    user_dict = dict(user)
    cache_storage.cache_set(f"session:{token}", user_dict, ttl=3600)
    return user_dict

def require_role(allowed_roles: List[str]):
    """
    Centralized backend Role-Based Access Control decorator/dependency.
    Enforces authorization on backend endpoints.
    """
    def role_checker(user: dict = Depends(get_current_user)):
        user_role = user.get("role")
        is_cr = user.get("is_cr") == 1
        
        # If 'cr' is in allowed roles and user is CR
        if 'cr' in allowed_roles and is_cr:
            return user
        
        if user_role not in allowed_roles:
            raise HTTPException(
                status_code=403, 
                detail=f"Access Denied: Role '{user_role.upper()}' is not authorized to access this resource."
            )
        return user
    return role_checker

# -------------------------------------------------------------
# Pydantic Request Models
# -------------------------------------------------------------
class LoginRequest(BaseModel):
    identifier: str
    password: str

class SignupRequest(BaseModel):
    identifier: str
    email: str
    password: str
    full_name: str
    role: str = "student" # 'student', 'cr', 'teacher', 'hod', 'admin'
    department: str = "Intelligent Systems"
    section: Optional[str] = "A"
    semester: Optional[int] = 5
    phone: Optional[str] = ""

class ForgotPasswordRequest(BaseModel):
    identifier_or_email: str

class ResetPasswordRequest(BaseModel):
    identifier_or_email: str
    code: str
    new_password: str

class UpdateCredentialsRequest(BaseModel):
    username: Optional[str] = None
    password: Optional[str] = None

class ClassSignalRequest(BaseModel):
    to_user_id: int = 0
    signal_type: str
    payload: str

class JoinClassRequest(BaseModel):
    mic_on: bool = True
    cam_on: bool = True

class ParticipantPermissionsRequest(BaseModel):
    allow_mic: Optional[bool] = None
    allow_cam: Optional[bool] = None
    allow_screen: Optional[bool] = None

class GradeSubmissionRequest(BaseModel):
    marks: float
    feedback: str

class CreateAssignmentRequest(BaseModel):
    course_id: int
    title: str
    description: str
    max_marks: int = 100
    ai_threshold_pct: int = 20
    due_date: str
    attachment_name: Optional[str] = "Assignment_Brief.pdf"

class CreateModuleRequest(BaseModel):
    course_id: int
    week_number: int
    title: str
    description: str
    resource_title: str
    resource_type: str = "pdf"
    resource_file: str

class CreateAnnouncementRequest(BaseModel):
    course_id: Optional[int] = None
    title: str
    content: str
    target_scope: str = "Course"

class CreateComplaintRequest(BaseModel):
    category: str
    subject: str
    description: str
    is_confidential: bool = False

class ResolveComplaintRequest(BaseModel):
    status: str
    hod_remarks: str

class ToggleCRRequest(BaseModel):
    student_id: int
    is_cr: bool

class UpdateProfileRequest(BaseModel):
    phone: Optional[str] = None
    office_room: Optional[str] = None
    office_hours: Optional[str] = None
    bio: Optional[str] = None

class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str

class CreateClassRequest(BaseModel):
    course_id: int
    title: str
    description: Optional[str] = ""
    scheduled_time: str
    is_immediate: bool = True

class SendClassMessageRequest(BaseModel):
    message: str

class UpdateEnrollmentSettingsRequest(BaseModel):
    semester_name: str
    start_date: str
    end_date: str
    is_enabled: bool
    announcement_notes: Optional[str] = ""

class CreateOfferedCourseRequest(BaseModel):
    code: str
    title: str
    department: str
    credit_hours: int
    semester: int
    teacher_name: str
    description: str

class EnrollCourseRequest(BaseModel):
    offered_course_id: int

class UpdateAdmitCardSettingsRequest(BaseModel):
    exam_type: str # 'midterm' or 'final'
    is_issued: bool

class GrantAdmitCardOverrideRequest(BaseModel):
    student_id: int
    exam_type: str # 'midterm', 'final', 'both'
    course_id: Optional[int] = None
    override_attendance: bool = True
    override_fee: bool = False
    reason: str

class UpdateAttendanceRequest(BaseModel):
    enrollment_id: int
    classes_held: Optional[int] = None
    classes_attended: Optional[int] = None
    attendance_pct: Optional[int] = None

class AttendanceLogActionRequest(BaseModel):
    log_id: Optional[int] = None
    status: Optional[str] = None # 'Present', 'Absent', 'Late', 'Excused'
    session_date: Optional[str] = None
    topic: Optional[str] = None
    mode: Optional[str] = "In-Person"
    remarks: Optional[str] = ""

class StudentAttendanceEntry(BaseModel):
    enrollment_id: int
    status: str = "Present"
    remarks: Optional[str] = ""

class MarkSessionAttendanceRequest(BaseModel):
    course_id: int
    session_date: str
    topic: str
    mode: Optional[str] = "In-Person"
    records: List[StudentAttendanceEntry]

class BookConsultationRequest(BaseModel):
    faculty_id: int
    slot_date: str
    slot_time: str
    topic: str

# -------------------------------------------------------------
# Base Single-Page App HTML Route
# -------------------------------------------------------------
@app.get("/", response_class=HTMLResponse)
async def serve_index():
    index_file = os.path.join(TEMPLATES_DIR, "index.html")
    if os.path.exists(index_file):
        with open(index_file, "r", encoding="utf-8") as f:
            return f.read()
    return "<h1>Slate is loading...</h1>"


@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)

# -------------------------------------------------------------
# 1. AUTHENTICATION & AUTHORIZATION ENDPOINTS
# -------------------------------------------------------------
@app.get("/api/health")
def health_check():
    """Diagnostic endpoint checking Neon PostgreSQL and Redis connectivity."""
    db_ok = False
    db_err = None
    try:
        conn = database.get_db()
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) as cnt FROM users")
        cnt = cur.fetchone()["cnt"]
        conn.close()
        db_ok = True
    except Exception as e:
        cnt = 0
        db_err = f"{type(e).__name__}: {e}"
    redis_ok = bool(cache_storage.get_redis())
    return {"db_ok": db_ok, "users_count": cnt, "db_err": db_err, "redis_ok": redis_ok}


@app.post("/api/auth/login")
def login(req: LoginRequest):
    try:
        conn = database.get_db()
        cursor = conn.cursor()

        req_ident = req.identifier.strip().lower()
        hashed_input = hash_password(req.password)

        cursor.execute("""
            SELECT * FROM users 
            WHERE (LOWER(identifier) = ? OR LOWER(email) = ?) 
              AND (password = ? OR password_hash = ?)
        """, (req_ident, req_ident, req.password, hashed_input))
        user = cursor.fetchone()

        if not user:
            conn.close()
            raise HTTPException(status_code=401, detail="Invalid Username / SAP ID or Password")

        # Generate session token
        token = str(uuid.uuid4())
        expires = (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
        cursor.execute("""
            INSERT INTO sessions (token, user_id, expires_at)
            VALUES (?, ?, ?)
        """, (token, user["id"], expires))
        conn.commit()
        conn.close()

        user_dict = dict(user)
        cache_storage.cache_set(f"session:{token}", user_dict, ttl=3600)

        return {
            "success": True,
            "token": token,
            "message": f"Welcome back, {user['full_name']}!",
            "user": user_dict
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Login backend error: {type(e).__name__}: {e}")

def _create_user_account(req: SignupRequest):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("SELECT id FROM users WHERE LOWER(identifier) = ? OR LOWER(email) = ?",
                   (req.identifier.lower().strip(), req.email.lower().strip()))
    if cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=400, detail="A user with this Username / SAP ID or Email already exists.")

    pwd_hash = hash_password(req.password)
    allowed_roles = {"student", "cr", "teacher", "hod", "admin"}
    role = req.role.lower() if req.role.lower() in allowed_roles else "student"
    is_cr = 1 if role == "cr" else 0

    cursor.execute("""
        INSERT INTO users (identifier, email, password, password_hash, full_name, role, is_cr, department, section, semester, phone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        req.identifier.strip(), req.email.strip(), req.password, pwd_hash,
        req.full_name.strip(), role, is_cr, req.department or "Intelligent Systems",
        req.section or "A", req.semester or 5, req.phone or ""
    ))
    new_id = cursor.lastrowid

    if role in ("student", "cr"):
        cursor.execute("""
            INSERT INTO fee_records (student_id, semester_label, challan_no, amount_pkr, due_date, status)
            VALUES (?, 'Fall 2026', ?, 85000, '2026-11-28', 'Paid')
        """, (new_id, f"CH-2026-F-{new_id:04d}"))

    conn.commit()
    cursor.execute("SELECT * FROM users WHERE id = ?", (new_id,))
    created = dict(cursor.fetchone())
    conn.close()
    return {
        "success": True,
        "message": f"Account created for {created['full_name']} ({created['identifier']}).",
        "user": created
    }


@app.post("/api/auth/signup")
def signup(req: SignupRequest, user: dict = Depends(require_role(["admin", "hod"]))):
    """Restricted strictly to Admin and HOD: public self-signup is disabled."""
    return _create_user_account(req)


@app.post("/api/admin/users")
def admin_create_user(req: SignupRequest, user: dict = Depends(require_role(["admin", "hod"]))):
    """Restricted strictly to Admin and HOD: creates a new user account."""
    return _create_user_account(req)


def _mask_email(email: str) -> str:
    if "@" not in email:
        return "***"
    local, domain = email.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}***@{domain}"


@app.post("/api/auth/forgot-password")
def forgot_password(req: ForgotPasswordRequest):
    """Generates a 6-digit email recovery code stored in Neon + Redis (sends SMTP email if configured)."""
    ident = req.identifier_or_email.strip().lower()
    if not ident:
        raise HTTPException(status_code=400, detail="Please enter your email, username, or SAP ID.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, identifier, email, full_name FROM users WHERE LOWER(identifier) = ? OR LOWER(email) = ?", (ident, ident))
    user = cursor.fetchone()
    if not user:
        conn.close()
        raise HTTPException(status_code=404, detail="No account found matching that email or username.")

    import random, smtplib
    from email.message import EmailMessage

    code = f"{random.randint(100000, 999999)}"
    expires = (datetime.now() + timedelta(minutes=15)).strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0", (user["id"],))
    cursor.execute("""
        INSERT INTO password_resets (user_id, email, code, expires_at, used)
        VALUES (?, ?, ?, ?, 0)
    """, (user["id"], user["email"], code, expires))
    conn.commit()
    conn.close()

    cache_storage.cache_set(f"pwd_reset:{user['id']}", {"code": code, "email": user["email"]}, ttl=900)

    email_sent = False
    smtp_host = os.environ.get("SMTP_HOST")
    smtp_user = os.environ.get("SMTP_USER")
    smtp_pass = os.environ.get("SMTP_PASS")
    if smtp_host and smtp_user and smtp_pass:
        try:
            msg = EmailMessage()
            msg["Subject"] = "Slate Password Recovery Code"
            msg["From"] = os.environ.get("SMTP_FROM", smtp_user)
            msg["To"] = user["email"]
            msg.set_content(f"Hello {user['full_name']},\n\nYour Slate password reset code is: {code}\nIt expires in 15 minutes.")
            port = int(os.environ.get("SMTP_PORT", "587"))
            with smtplib.SMTP(smtp_host, port, timeout=8) as s:
                s.starttls()
                s.login(smtp_user, smtp_pass)
                s.send_message(msg)
            email_sent = True
        except Exception:
            email_sent = False

    resp = {
        "success": True,
        "masked_email": _mask_email(user["email"]),
        "email_sent": email_sent,
        "message": f"Verification code sent to {_mask_email(user['email'])}. Valid for 15 minutes."
    }
    if not email_sent:
        if os.environ.get("SLATE_DEV_MODE") == "1":
            resp["verification_code"] = code
            resp["message"] = f"DEV MODE: use recovery code {code} for {_mask_email(user['email'])} (valid 15 min)."
        else:
            resp["message"] = f"Email delivery is not configured on this server. Please contact your department Admin or HOD to reset the password for {_mask_email(user['email'])}."
    return resp


@app.post("/api/auth/reset-password")
def reset_password(req: ResetPasswordRequest):
    """Verifies the 6-digit recovery code and updates the account password."""
    ident = req.identifier_or_email.strip().lower()
    code = req.code.strip()
    new_pwd = req.new_password
    if not ident or not code or len(new_pwd) < 3:
        raise HTTPException(status_code=400, detail="Valid identifier, 6-digit code, and new password (min 3 chars) are required.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, identifier, full_name FROM users WHERE LOWER(identifier) = ? OR LOWER(email) = ?", (ident, ident))
    user = cursor.fetchone()
    if not user:
        conn.close()
        raise HTTPException(status_code=404, detail="Account not found.")

    cached = cache_storage.cache_get(f"pwd_reset:{user['id']}")
    valid = bool(cached and cached.get("code") == code)

    if not valid:
        cursor.execute("""
            SELECT id FROM password_resets
            WHERE user_id = ? AND code = ? AND used = 0 AND expires_at > CURRENT_TIMESTAMP
            ORDER BY id DESC LIMIT 1
        """, (user["id"], code))
        row = cursor.fetchone()
        if row:
            valid = True

    if not valid:
        conn.close()
        raise HTTPException(status_code=400, detail="Invalid or expired verification code.")

    cursor.execute("UPDATE users SET password = ?, password_hash = ? WHERE id = ?", (new_pwd, hash_password(new_pwd), user["id"]))
    cursor.execute("UPDATE password_resets SET used = 1 WHERE user_id = ?", (user["id"],))
    cursor.execute("SELECT token FROM sessions WHERE user_id = ?", (user["id"],))
    for s in cursor.fetchall():
        cache_storage.cache_delete(f"session:{s['token']}")
    cursor.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    conn.commit()
    conn.close()
    cache_storage.cache_delete(f"pwd_reset:{user['id']}")

    return {"success": True, "message": "Password reset successfully. You can now sign in with your new password."}

@app.post("/api/auth/logout")
def logout(request: Request = None, authorization: Optional[str] = Header(None), user: dict = Depends(get_current_user)):
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization.split(" ")[1]
    elif request and "slate_token" in request.cookies:
        token = request.cookies.get("slate_token")
    if token:
        cache_storage.cache_delete(f"session:{token}")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT token FROM sessions WHERE user_id = ?", (user["id"],))
    for s in cursor.fetchall():
        cache_storage.cache_delete(f"session:{s['token']}")
    cursor.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Logged out successfully. Please sign in to continue."}

@app.get("/api/auth/me")
def get_me(user: dict = Depends(get_current_user)):
    return user


@app.get("/api/admin/users")
def list_users_for_credentials(q: Optional[str] = "", role_filter: Optional[str] = "all", user: dict = Depends(require_role(["admin", "hod"]))):
    """Strictly Admin & HOD only: lists user accounts for username/password management."""
    conn = database.get_db()
    cursor = conn.cursor()
    query = """
        SELECT id, identifier, email, full_name, role, is_cr, department, section, semester
        FROM users
        WHERE 1=1
    """
    params = []
    if role_filter and role_filter != "all":
        query += " AND LOWER(role) = ?"
        params.append(role_filter.lower())
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        query += " AND (LOWER(identifier) LIKE ? OR LOWER(full_name) LIKE ? OR LOWER(email) LIKE ?)"
        params.extend([like, like, like])
    query += " ORDER BY role ASC, full_name ASC LIMIT 250"
    cursor.execute(query, tuple(params))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


@app.put("/api/admin/users/{target_user_id}/credentials")
def update_user_credentials(target_user_id: int, req: UpdateCredentialsRequest, user: dict = Depends(require_role(["admin", "hod"]))):
    """Strictly Admin & HOD only: updates username (identifier) and/or password for an account."""
    if not (req.username and req.username.strip()) and not (req.password and req.password.strip()):
        raise HTTPException(status_code=400, detail="Provide a new username or password to update.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, identifier, full_name FROM users WHERE id = ?", (target_user_id,))
    target = cursor.fetchone()
    if not target:
        conn.close()
        raise HTTPException(status_code=404, detail="User account not found.")

    if req.username and req.username.strip():
        new_uname = req.username.strip()
        cursor.execute("SELECT id FROM users WHERE LOWER(identifier) = ? AND id != ?", (new_uname.lower(), target_user_id))
        if cursor.fetchone():
            conn.close()
            raise HTTPException(status_code=400, detail=f"Username '{new_uname}' is already taken.")
        cursor.execute("UPDATE users SET identifier = ? WHERE id = ?", (new_uname, target_user_id))

    if req.password and req.password.strip():
        new_pwd = req.password.strip()
        cursor.execute("UPDATE users SET password = ?, password_hash = ? WHERE id = ?", (new_pwd, hash_password(new_pwd), target_user_id))

    # Invalidate active sessions for target user
    cursor.execute("SELECT token FROM sessions WHERE user_id = ?", (target_user_id,))
    for s in cursor.fetchall():
        cache_storage.cache_delete(f"session:{s['token']}")
    cursor.execute("DELETE FROM sessions WHERE user_id = ?", (target_user_id,))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Updated credentials for {target['full_name']}."}

# -------------------------------------------------------------
# 2. DASHBOARD SUMMARY STATS (CLEANED UP & DE-CLUTTERED)
# -------------------------------------------------------------
@app.get("/api/dashboard/stats")
def get_dashboard_stats(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    role = user["role"]
    user_id = user["id"]

    stats = {
        "user": user,
        "role": role,
        "cards": [],
        "upcoming_deadlines": [],
        "recent_announcements": [],
        "live_classes_count": 0
    }

    # Count active live online classes
    cursor.execute("SELECT COUNT(id) as cnt FROM online_classes WHERE status = 'live'")
    stats["live_classes_count"] = cursor.fetchone()["cnt"]

    if role in ["student", "cr"]:
        cursor.execute("""
            SELECT COUNT(e.id) as course_count,
                   AVG(e.attendance_pct) as avg_att,
                   SUM(CASE WHEN e.attendance_pct >= 75 THEN 1 ELSE 0 END) as eligible_subjects
            FROM enrollments e WHERE e.student_id = ?
        """, (user_id,))
        res = cursor.fetchone()
        course_count = res["course_count"] or 0
        avg_att = round(res["avg_att"] or 0, 1)
        eligible_subj = res["eligible_subjects"] or 0

        cursor.execute("""
            SELECT COUNT(a.id) as pending_count
            FROM assignments a
            JOIN enrollments e ON a.course_id = e.course_id
            WHERE e.student_id = ? AND a.id NOT IN (SELECT assignment_id FROM submissions WHERE student_id = ?)
        """, (user_id, user_id))
        pending_count = cursor.fetchone()["pending_count"]

        cursor.execute("SELECT ROUND(AVG(gpa)::numeric, 2) as cgpa FROM transcripts WHERE student_id = ?", (user_id,))
        trans = cursor.fetchone()
        cgpa = float(trans["cgpa"]) if (trans and trans["cgpa"] is not None) else 3.45

        # Focused compact cards
        att_badge = "All Subjects Eligible" if eligible_subj == course_count else f"{eligible_subj}/{course_count} Subjects ≥75%"
        stats["cards"] = [
            {"label": "Active Courses", "value": str(course_count), "badge": "Semester 5", "icon": "book-open"},
            {"label": "Pending Submissions", "value": str(pending_count), "badge": "AI Scanned", "icon": "file-clock"},
            {"label": "Cumulative GPA", "value": f"{cgpa} / 4.0", "badge": "Good Standing", "icon": "award"},
            {"label": "Subject Attendance", "value": f"{avg_att}% Avg", "badge": att_badge, "icon": "check-circle-2"}
        ]

    elif role == "teacher":
        cursor.execute("SELECT COUNT(id) as cnt FROM courses WHERE teacher_id = ?", (user_id,))
        courses_taught = cursor.fetchone()["cnt"]

        cursor.execute("""
            SELECT COUNT(e.id) as cnt FROM enrollments e
            JOIN courses c ON e.course_id = c.id
            WHERE c.teacher_id = ?
        """, (user_id,))
        student_count = cursor.fetchone()["cnt"]

        cursor.execute("""
            SELECT COUNT(s.id) as cnt FROM submissions s
            JOIN assignments a ON s.assignment_id = a.id
            JOIN courses c ON a.course_id = c.id
            WHERE c.teacher_id = ? AND s.marks IS NULL
        """, (user_id,))
        pending_grading = cursor.fetchone()["cnt"]

        stats["cards"] = [
            {"label": "Assigned Courses", "value": str(courses_taught), "badge": "Fall 2026", "icon": "book-open"},
            {"label": "Enrolled Students", "value": str(student_count), "badge": "All Sections", "icon": "users"},
            {"label": "Pending Evaluations", "value": str(pending_grading), "badge": "AI Verified", "icon": "clipboard-check"},
            {"label": "Live Class Roster", "value": str(stats["live_classes_count"]) + " Active", "badge": "Virtual Room", "icon": "video"}
        ]

    elif role == "hod":
        cursor.execute("SELECT COUNT(id) as cnt FROM users WHERE role = 'student'")
        total_students = cursor.fetchone()["cnt"]
        cursor.execute("SELECT COUNT(id) as cnt FROM users WHERE role = 'teacher'")
        total_faculty = cursor.fetchone()["cnt"]
        cursor.execute("SELECT COUNT(id) as cnt FROM complaints WHERE status = 'Pending'")
        pending_complaints = cursor.fetchone()["cnt"]
        cursor.execute("SELECT COUNT(id) as cnt FROM admit_card_overrides")
        active_overrides = cursor.fetchone()["cnt"]

        stats["cards"] = [
            {"label": "Department Faculty", "value": str(total_faculty), "badge": "CS & IT", "icon": "graduation-cap"},
            {"label": "Department Students", "value": str(total_students), "badge": "Enrolled", "icon": "users"},
            {"label": "Student Grievances", "value": str(pending_complaints), "badge": "HOD Review", "icon": "alert-circle"},
            {"label": "Admit Card Overrides", "value": str(active_overrides), "badge": "Exceptions Granted", "icon": "shield-alert"}
        ]

    elif role == "admin":
        cursor.execute("SELECT COUNT(id) as cnt FROM users")
        total_users = cursor.fetchone()["cnt"]
        cursor.execute("SELECT is_enabled FROM enrollment_settings LIMIT 1")
        enroll_row = cursor.fetchone()
        enroll_status = "Active / Open" if (enroll_row and enroll_row["is_enabled"]) else "Closed / Inactive"

        cursor.execute("SELECT COUNT(id) as cnt FROM offered_courses")
        offered_cnt = cursor.fetchone()["cnt"]

        cursor.execute("SELECT COUNT(id) as cnt FROM online_classes")
        classes_cnt = cursor.fetchone()["cnt"]

        stats["cards"] = [
            {"label": "System Users", "value": str(total_users), "badge": "RBAC Secured", "icon": "shield-check"},
            {"label": "Semester Enrollment", "value": enroll_status, "badge": "Spring 2027", "icon": "calendar"},
            {"label": "Published Catalog", "value": f"{offered_cnt} Courses", "badge": "Next Semester", "icon": "layers"},
            {"label": "Online Classes", "value": f"{classes_cnt} Total", "badge": f"{stats['live_classes_count']} Live", "icon": "video"}
        ]

    # Upcoming assignment deadlines (role-scoped)
    if role in ["student", "cr"]:
        cursor.execute("""
            SELECT a.id, a.title, a.due_date, a.ai_threshold_pct, c.code, c.title as course_title
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            JOIN enrollments e ON c.id = e.course_id
            WHERE e.student_id = ?
            ORDER BY a.due_date ASC LIMIT 4
        """, (user_id,))
    elif role == "teacher":
        cursor.execute("""
            SELECT a.id, a.title, a.due_date, a.ai_threshold_pct, c.code, c.title as course_title
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            WHERE c.teacher_id = ?
            ORDER BY a.due_date ASC LIMIT 4
        """, (user_id,))
    else:
        cursor.execute("""
            SELECT a.id, a.title, a.due_date, a.ai_threshold_pct, c.code, c.title as course_title
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            ORDER BY a.due_date ASC LIMIT 4
        """)
    stats["upcoming_deadlines"] = [dict(row) for row in cursor.fetchall()]

    # Recent announcements
    cursor.execute("""
        SELECT an.id, an.title, an.content, an.author_role, an.target_scope, an.created_at,
               u.full_name as author_name, c.code as course_code
        FROM announcements an
        JOIN users u ON an.author_id = u.id
        LEFT JOIN courses c ON an.course_id = c.id
        ORDER BY an.created_at DESC LIMIT 4
    """)
    stats["recent_announcements"] = [dict(row) for row in cursor.fetchall()]

    conn.close()
    return stats

# -------------------------------------------------------------
# 3. ONLINE CLASSES & VIRTUAL CLASSROOM (SECTION 2)
# -------------------------------------------------------------
@app.get("/api/classes")
def get_online_classes(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    role = user["role"]
    user_id = user["id"]

    # Role-based query
    if role in ["student", "cr"]:
        # Only classes associated with enrolled courses
        cursor.execute("""
            SELECT cl.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name
            FROM online_classes cl
            JOIN courses c ON cl.course_id = c.id
            JOIN enrollments e ON c.id = e.course_id
            JOIN users u ON cl.teacher_id = u.id
            WHERE e.student_id = ?
            ORDER BY CASE WHEN cl.status = 'live' THEN 1 WHEN cl.status = 'scheduled' THEN 2 ELSE 3 END, cl.scheduled_time ASC
        """, (user_id,))
    elif role == "teacher":
        # Classes taught by teacher
        cursor.execute("""
            SELECT cl.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name
            FROM online_classes cl
            JOIN courses c ON cl.course_id = c.id
            JOIN users u ON cl.teacher_id = u.id
            WHERE cl.teacher_id = ?
            ORDER BY CASE WHEN cl.status = 'live' THEN 1 WHEN cl.status = 'scheduled' THEN 2 ELSE 3 END, cl.scheduled_time ASC
        """, (user_id,))
    elif role == "hod":
        # HOD: all departmental classes
        cursor.execute("""
            SELECT cl.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name
            FROM online_classes cl
            JOIN courses c ON cl.course_id = c.id
            JOIN users u ON cl.teacher_id = u.id
            WHERE c.department = ?
            ORDER BY CASE WHEN cl.status = 'live' THEN 1 WHEN cl.status = 'scheduled' THEN 2 ELSE 3 END, cl.scheduled_time ASC
        """, (user.get("department", "Computer Science & IT"),))
    else: # admin
        # Admin: universal institutional monitoring
        cursor.execute("""
            SELECT cl.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name
            FROM online_classes cl
            JOIN courses c ON cl.course_id = c.id
            JOIN users u ON cl.teacher_id = u.id
            ORDER BY CASE WHEN cl.status = 'live' THEN 1 WHEN cl.status = 'scheduled' THEN 2 ELSE 3 END, cl.scheduled_time ASC
        """)

    classes = [dict(row) for row in cursor.fetchall()]

    # Fetch participant counts
    for cl in classes:
        cursor.execute("SELECT COUNT(id) as cnt FROM class_participants WHERE class_id = ? AND left_at IS NULL", (cl["id"],))
        cl["participant_count"] = cursor.fetchone()["cnt"]

    conn.close()
    return classes

@app.post("/api/classes")
def create_online_class(req: CreateClassRequest, user: dict = Depends(require_role(["teacher"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    code = f"SLATE-LIVE-{uuid.uuid4().hex[:6].upper()}"
    status = "live" if req.is_immediate else "scheduled"

    cursor.execute("""
        INSERT INTO online_classes (course_id, teacher_id, title, description, meeting_code, scheduled_time, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (req.course_id, user["id"], req.title, req.description, code, req.scheduled_time, status))

    new_id = cursor.lastrowid

    # If immediate, add teacher as host participant
    if req.is_immediate:
        cursor.execute("""
            INSERT INTO class_participants (class_id, user_id, role_in_class, is_muted, is_video_off)
            VALUES (?, ?, 'host', 0, 0)
        """, (new_id, user["id"]))

    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": f"Class '{req.title}' {'started live' if req.is_immediate else 'scheduled'} successfully!",
        "class_id": new_id,
        "meeting_code": code
    }

@app.get("/api/classes/{class_id}")
def get_class_details(class_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT cl.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name
        FROM online_classes cl
        JOIN courses c ON cl.course_id = c.id
        JOIN users u ON cl.teacher_id = u.id
        WHERE cl.id = ?
    """, (class_id,))
    class_row = cursor.fetchone()
    if not class_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Online class session not found")

    cl_dict = dict(class_row)

    # Validate permission to access
    role = user["role"]
    if role in ["student", "cr"]:
        cursor.execute("SELECT id FROM enrollments WHERE student_id = ? AND course_id = ?", (user["id"], cl_dict["course_id"]))
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(status_code=403, detail="You are not enrolled in the course for this class.")

    conn.close()
    return cl_dict

@app.post("/api/classes/{class_id}/join")
def join_online_class(class_id: int, req: Optional[JoinClassRequest] = None, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("SELECT * FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")

    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="This virtual class has ended and is no longer available.")
    if cl["status"] != "live":
        conn.close()
        raise HTTPException(status_code=400, detail="This virtual class is not live yet.")

    role = user["role"]
    user_id = user["id"]

    # Determine role in class
    # Section 2: "Clearly distinguish monitoring users from teachers and students in the participant list."
    if role == "admin":
        role_in_class = "monitor" # Universal monitoring
    elif role == "hod":
        role_in_class = "monitor" # Department monitoring
    elif role == "teacher" and cl["teacher_id"] == user_id:
        role_in_class = "host"
    elif role == "teacher":
        role_in_class = "monitor"
    else:
        # Check student enrollment
        cursor.execute("SELECT id FROM enrollments WHERE student_id = ? AND course_id = ?", (user_id, cl["course_id"]))
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(status_code=403, detail="You are not enrolled in this course. Access restricted.")
        role_in_class = "student"

    is_muted = 0 if (req is None or req.mic_on) else 1
    is_video_off = 0 if (req is None or req.cam_on) else 1

    # Add or update participant
    cursor.execute("SELECT id, allow_mic, allow_cam, allow_screen FROM class_participants WHERE class_id = ? AND user_id = ?", (class_id, user_id))
    existing = cursor.fetchone()
    if existing:
        cursor.execute("""
            UPDATE class_participants
            SET left_at = NULL, role_in_class = ?, is_muted = ?, is_video_off = ?
            WHERE id = ?
        """, (role_in_class, is_muted, is_video_off, existing["id"]))
        perms = {
            "allow_mic": bool(existing["allow_mic"] if existing["allow_mic"] is not None else 1),
            "allow_cam": bool(existing["allow_cam"] if existing["allow_cam"] is not None else 1),
            "allow_screen": bool(existing["allow_screen"] if existing["allow_screen"] is not None else 1),
        }
    else:
        cursor.execute("""
            INSERT INTO class_participants (class_id, user_id, role_in_class, is_muted, is_video_off, allow_mic, allow_cam, allow_screen)
            VALUES (?, ?, ?, ?, ?, 1, 1, 1)
        """, (class_id, user_id, role_in_class, is_muted, is_video_off))
        perms = {"allow_mic": True, "allow_cam": True, "allow_screen": True}

    cursor.execute("SELECT COALESCE(MAX(id), 0) as max_sig FROM class_signals WHERE class_id = ?", (class_id,))
    max_sig = int(cursor.fetchone()["max_sig"] or 0)

    conn.commit()
    conn.close()

    return {
        "success": True,
        "role_in_class": role_in_class,
        "is_monitor": role_in_class == "monitor",
        "permissions": perms,
        "latest_signal_id": max_sig,
        "message": "Joined classroom successfully" if role_in_class != "monitor" else "Entered classroom in Observer / Monitoring Mode (Silent Observer)."
    }

@app.post("/api/classes/{class_id}/leave")
def leave_online_class(class_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE class_participants 
        SET left_at = CURRENT_TIMESTAMP 
        WHERE class_id = ? AND user_id = ?
    """, (class_id, user["id"]))
    cursor.execute("""
        INSERT INTO class_signals (class_id, from_user_id, to_user_id, signal_type, payload)
        VALUES (?, ?, 0, 'peer-left', ?)
    """, (class_id, user["id"], json.dumps({"user_id": user["id"]})))
    conn.commit()
    conn.close()
    return {"success": True}


@app.post("/api/classes/{class_id}/participants/{target_user_id}/permissions")
def update_participant_permissions(
    class_id: int,
    target_user_id: int,
    req: ParticipantPermissionsRequest,
    user: dict = Depends(get_current_user)
):
    """Host teacher (or Admin) restricts/allows a student's mic, camera, and screen sharing."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")

    if user["role"] != "admin" and cl["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Only the class host or administrator can manage participant permissions.")

    cursor.execute("SELECT * FROM class_participants WHERE class_id = ? AND user_id = ?", (class_id, target_user_id))
    part = cursor.fetchone()
    if not part:
        conn.close()
        raise HTTPException(status_code=404, detail="Participant not found in this session.")

    allow_mic = int(req.allow_mic) if req.allow_mic is not None else int(part["allow_mic"] if part["allow_mic"] is not None else 1)
    allow_cam = int(req.allow_cam) if req.allow_cam is not None else int(part["allow_cam"] if part["allow_cam"] is not None else 1)
    allow_screen = int(req.allow_screen) if req.allow_screen is not None else int(part["allow_screen"] if part["allow_screen"] is not None else 1)

    cursor.execute("""
        UPDATE class_participants
        SET allow_mic = ?, allow_cam = ?, allow_screen = ?
        WHERE class_id = ? AND user_id = ?
    """, (allow_mic, allow_cam, allow_screen, class_id, target_user_id))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "permissions": {
            "allow_mic": bool(allow_mic),
            "allow_cam": bool(allow_cam),
            "allow_screen": bool(allow_screen),
        },
        "message": "Participant permissions updated."
    }

@app.post("/api/classes/{class_id}/start")
def start_scheduled_class(class_id: int, user: dict = Depends(require_role(["teacher"]))):
    """Transitions a scheduled online class to LIVE immediately and adds host (Teacher only)."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")

    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=400, detail="Ended virtual classes cannot be restarted.")

    if user["role"] != "admin" and cl["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Only the assigned faculty instructor or administrator can start this class.")

    cursor.execute("UPDATE online_classes SET status = 'live' WHERE id = ?", (class_id,))
    cursor.execute("SELECT id FROM class_participants WHERE class_id = ? AND user_id = ?", (class_id, user["id"]))
    existing = cursor.fetchone()
    if existing:
        cursor.execute("UPDATE class_participants SET left_at = NULL, role_in_class = 'host' WHERE id = ?", (existing["id"],))
    else:
        cursor.execute("""
            INSERT INTO class_participants (class_id, user_id, role_in_class, is_muted, is_video_off)
            VALUES (?, ?, 'host', 0, 0)
        """, (class_id, user["id"]))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Virtual class '{cl['title']}' is now LIVE!", "class_id": class_id}


@app.post("/api/classes/{class_id}/end")
def end_online_class(class_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")

    # Only host teacher or admin can end class
    if user["role"] != "admin" and cl["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Only the host instructor or administrator can terminate the class session.")

    cursor.execute("""
        UPDATE online_classes 
        SET status = 'ended', ended_at = CURRENT_TIMESTAMP 
        WHERE id = ?
    """, (class_id,))
    cursor.execute("UPDATE class_participants SET left_at = CURRENT_TIMESTAMP WHERE class_id = ? AND left_at IS NULL", (class_id,))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Class session ended successfully."}

@app.get("/api/classes/{class_id}/participants")
def get_class_participants(class_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT status FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")
    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="This virtual class has ended and is no longer available.")
    cursor.execute("""
        SELECT cp.*, u.full_name, u.identifier, u.role as platform_role
        FROM class_participants cp
        JOIN users u ON cp.user_id = u.id
        WHERE cp.class_id = ? AND cp.left_at IS NULL
        ORDER BY CASE WHEN cp.role_in_class = 'host' THEN 1 WHEN cp.role_in_class = 'monitor' THEN 2 ELSE 3 END, u.full_name ASC
    """, (class_id,))
    participants = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return participants

@app.get("/api/classes/{class_id}/messages")
def get_class_messages(class_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT status FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")
    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="This virtual class has ended and is no longer available.")
    cursor.execute("""
        SELECT * FROM class_messages WHERE class_id = ? ORDER BY id ASC LIMIT 50
    """, (class_id,))
    messages = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return messages

@app.post("/api/classes/{class_id}/messages")
def send_class_message(class_id: int, req: SendClassMessageRequest, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT status FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")
    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="Cannot send messages: this virtual class has ended and is no longer available.")

    cursor.execute("""
        INSERT INTO class_messages (class_id, user_id, user_name, user_role, message)
        VALUES (?, ?, ?, ?, ?)
    """, (class_id, user["id"], user["full_name"], user["role"], req.message.strip()))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True}


@app.post("/api/classes/{class_id}/signal")
def post_class_signal(class_id: int, req: ClassSignalRequest, user: dict = Depends(get_current_user)):
    """WebRTC signaling endpoint (offer, answer, ice-candidate, media-state) for live classroom streaming."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT status FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")
    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="This virtual class has ended.")

    cursor.execute("""
        INSERT INTO class_signals (class_id, from_user_id, to_user_id, signal_type, payload)
        VALUES (?, ?, ?, ?, ?)
    """, (class_id, user["id"], req.to_user_id, req.signal_type, req.payload))
    sig_id = cursor.lastrowid
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "id": sig_id}


@app.get("/api/classes/{class_id}/signals")
def get_class_signals(class_id: int, since_id: int = 0, user: dict = Depends(get_current_user)):
    """Fetches new WebRTC signaling messages addressed to current user or broadcast (to_user_id=0)."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT status FROM online_classes WHERE id = ?", (class_id,))
    cl = cursor.fetchone()
    if not cl:
        conn.close()
        raise HTTPException(status_code=404, detail="Class not found")
    if cl["status"] == "ended":
        conn.close()
        raise HTTPException(status_code=410, detail="This virtual class has ended.")

    cursor.execute("""
        SELECT id, class_id, from_user_id, to_user_id, signal_type, payload, created_at
        FROM class_signals
        WHERE class_id = ? AND id > ? AND from_user_id != ? AND (to_user_id = ? OR to_user_id = 0)
        ORDER BY id ASC
        LIMIT 100
    """, (class_id, since_id, user["id"], user["id"]))
    signals = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return signals
# -------------------------------------------------------------
@app.post("/api/ai/scan-file")
async def scan_file_ai(
    file: UploadFile = File(...),
    assignment_id: Optional[str] = Form(None),
    custom_threshold: Optional[float] = Form(None),
    user: dict = Depends(get_current_user)
):
    """
    Processes uploaded academic document (.pdf, .docx, .doc, .txt) and runs AI detection analysis.
    """
    content_bytes = await file.read()
    if len(content_bytes) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds 10 MB limit.")
    filename = os.path.basename(file.filename or "Uploaded_Document")

    # 1. Document text extraction (pass content_type for resilient PDF matching)
    try:
        extracted_text = extract_text_from_file(content_bytes, filename, content_type=file.content_type)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # 2. Determine threshold safely (prevents 422 if frontend passes empty or NaN assignment_id)
    threshold = 20.0
    parsed_assgt_id = None
    if assignment_id is not None and str(assignment_id).strip().isdigit():
        parsed_assgt_id = int(str(assignment_id).strip())

    if custom_threshold is not None:
        threshold = float(custom_threshold)
    elif parsed_assgt_id:
        conn = database.get_db()
        cursor = conn.cursor()
        cursor.execute("SELECT ai_threshold_pct FROM assignments WHERE id = ?", (parsed_assgt_id,))
        row = cursor.fetchone()
        conn.close()
        if row and row["ai_threshold_pct"]:
            threshold = float(row["ai_threshold_pct"])

    # 3. Analyze text
    analysis = analyze_text_for_ai(extracted_text, threshold_pct=threshold, filename=filename)
    return analysis

@app.post("/api/assignments/submit-file")
async def submit_assignment_file(
    assignment_id: int = Form(...),
    file: UploadFile = File(...),
    user: dict = Depends(require_role(["student", "cr"]))
):
    """
    Submits an assignment file with strict AI threshold validation.
    Section 3: File-based submission with automatic threshold enforcement.
    """
    file_bytes = await file.read()
    filename = os.path.basename(file.filename or "Submitted_Document")

    # Extract text
    try:
        extracted_text = extract_text_from_file(file_bytes, filename, content_type=file.content_type)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=f"File extraction error: {str(e)}")

    conn = database.get_db()
    cursor = conn.cursor()

    # Fetch assignment threshold
    cursor.execute("SELECT * FROM assignments WHERE id = ?", (assignment_id,))
    assignment = cursor.fetchone()
    if not assignment:
        conn.close()
        raise HTTPException(status_code=404, detail="Assignment not found.")

    threshold = float(assignment.get("ai_threshold_pct") or assignment.get("ai_threshold") or 30.0)

    # Run AI analysis
    ai_result = analyze_text_for_ai(extracted_text, threshold_pct=threshold, filename=filename)

    # Strict threshold enforcement
    if not ai_result["is_allowed"]:
        conn.close()
        raise HTTPException(
            status_code=403,
            detail=f"Submission Rejected! AI Detection Score is {ai_result['overall_ai_pct']}% ({ai_result['classification']}), "
                   f"which exceeds the instructor's limit of {threshold}%. You must revise your document before submitting."
        )

    # Persist file in Neon stored_files (+ Redis cache) and local disk fallback
    save_filename = f"user_{user['id']}_assgt_{assignment_id}_{int(datetime.now().timestamp())}_{filename}"
    file_key = f"sub_{save_filename}"
    cache_storage.save_file_bytes(file_key, filename, file.content_type or "application/octet-stream", file_bytes, db_conn=conn)
    try:
        save_path = os.path.join(SUBMISSIONS_DIR, save_filename)
        with open(save_path, "wb") as f:
            f.write(file_bytes)
    except Exception:
        pass

    rel_path = file_key
    file_size = len(file_bytes)

    # Check for existing submission
    cursor.execute("SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?", (assignment_id, user["id"]))
    existing = cursor.fetchone()

    if existing:
        cursor.execute("""
            UPDATE submissions
            SET content = ?, file_name = ?, file_path = ?, file_size = ?,
                ai_score_pct = ?, human_score_pct = ?, ai_classification = ?, ai_flagged_reason = ?,
                submission_date = CURRENT_TIMESTAMP, status = 'Submitted'
            WHERE id = ?
        """, (extracted_text[:4000], filename, rel_path, file_size,
              ai_result["overall_ai_pct"], ai_result["human_pct"], ai_result["classification"],
              ai_result["summary"], existing["id"]))
    else:
        cursor.execute("""
            INSERT INTO submissions (assignment_id, student_id, content, file_name, file_path, file_size,
                                     ai_score_pct, human_score_pct, ai_classification, ai_flagged_reason, submission_date, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 'Submitted')
        """, (assignment_id, user["id"], extracted_text[:4000], filename, rel_path, file_size,
              ai_result["overall_ai_pct"], ai_result["human_pct"], ai_result["classification"], ai_result["summary"]))

    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": f"Document submitted successfully! AI Content Score: {ai_result['overall_ai_pct']}% ({ai_result['classification']}).",
        "ai_result": ai_result
    }

# -------------------------------------------------------------
# 5. SEMESTER ENROLLMENT & COURSE ISSUANCE (SECTION 4)
# -------------------------------------------------------------
@app.get("/api/enrollment/settings")
def get_enrollment_settings(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM enrollment_settings ORDER BY id DESC LIMIT 1")
    settings = cursor.fetchone()
    conn.close()
    if not settings:
        return {
            "semester_name": "Spring 2027",
            "start_date": "2027-01-10",
            "end_date": "2027-01-25",
            "is_enabled": False,
            "announcement_notes": "Enrollment period pending official release."
        }
    return dict(settings)

@app.put("/api/enrollment/settings")
def update_enrollment_settings(req: UpdateEnrollmentSettingsRequest, user: dict = Depends(require_role(["admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE enrollment_settings
        SET semester_name = ?, start_date = ?, end_date = ?, is_enabled = ?, announcement_notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
    """, (req.semester_name, req.start_date, req.end_date, 1 if req.is_enabled else 0, req.announcement_notes))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Semester enrollment settings updated. Status: {'Enabled & Open' if req.is_enabled else 'Disabled & Closed'}."}

@app.get("/api/enrollment/offered-courses")
def get_offered_courses(user: dict = Depends(require_role(["student", "cr", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, course_code AS code, title, credit_hours, department,
               instructor_name AS teacher_name, schedule AS description,
               max_seats, is_open
        FROM offered_courses
        WHERE is_open = 1
        ORDER BY course_code ASC
    """)
    courses = [dict(row) for row in cursor.fetchall()]

    # If student, check which courses they have already enrolled in
    if user["role"] in ["student", "cr"]:
        cursor.execute("SELECT offered_course_id FROM student_course_enrollments WHERE student_id = ?", (user["id"],))
        enrolled_ids = {row["offered_course_id"] for row in cursor.fetchall()}
        for c in courses:
            c["is_enrolled"] = c["id"] in enrolled_ids

    conn.close()
    return courses

@app.post("/api/enrollment/offered-courses")
def create_offered_course(req: CreateOfferedCourseRequest, user: dict = Depends(require_role(["admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO offered_courses (course_code, title, credit_hours, department, instructor_name, schedule, is_open)
        VALUES (?, ?, ?, ?, ?, ?, 1)
    """, (req.code, req.title, req.credit_hours, req.department, req.teacher_name, req.description))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Course {req.code}: {req.title} published for upcoming semester!"}

@app.post("/api/enrollment/enroll")
def enroll_student_course(req: EnrollCourseRequest, user: dict = Depends(require_role(["student", "cr"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    # Section 4: "Enrollment should remain unavailable until the Administrator officially enables it."
    cursor.execute("SELECT is_enabled FROM enrollment_settings LIMIT 1")
    settings = cursor.fetchone()
    if not settings or not settings["is_enabled"]:
        conn.close()
        raise HTTPException(
            status_code=403,
            detail="Course enrollment is currently closed. It will become accessible once officially activated by the Administrator."
        )

    # Check already enrolled
    cursor.execute("SELECT id FROM student_course_enrollments WHERE student_id = ? AND offered_course_id = ?",
                   (user["id"], req.offered_course_id))
    if cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=400, detail="You are already registered in this course.")

    cursor.execute("""
        INSERT INTO student_course_enrollments (student_id, offered_course_id)
        VALUES (?, ?)
    """, (user["id"], req.offered_course_id))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Successfully registered in course for upcoming semester!"}

@app.get("/api/enrollment/my-enrollments")
def get_my_new_enrollments(user: dict = Depends(require_role(["student", "cr"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT oc.*, sce.enrolled_at
        FROM student_course_enrollments sce
        JOIN offered_courses oc ON sce.offered_course_id = oc.id
        WHERE sce.student_id = ?
    """, (user["id"],))
    results = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return results

# -------------------------------------------------------------
# 6. ADMIT CARDS & HOD ELIGIBILITY OVERRIDES (SECTION 5)
# -------------------------------------------------------------
@app.get("/api/admit-card/settings")
def get_admit_card_settings(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM admit_card_settings ORDER BY id DESC LIMIT 1")
    row = cursor.fetchone()
    conn.close()
    if not row:
        return {"midterm": True, "final": True}
    return {
        "midterm": bool(row["midterm_issued"]),
        "final": bool(row["final_issued"]),
    }

@app.put("/api/admit-card/settings")
def update_admit_card_settings(req: UpdateAdmitCardSettingsRequest, user: dict = Depends(require_role(["hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    val = 1 if req.is_issued else 0
    col = "midterm_issued" if req.exam_type.lower() == "midterm" else "final_issued"
    cursor.execute(f"""
        UPDATE admit_card_settings 
        SET {col} = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ?
    """, (val, user["id"]))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {
        "success": True,
        "message": f"{req.exam_type.capitalize()} admit cards {'officially issued and made available to students' if req.is_issued else 'withdrawn / disabled'}."
    }

def _compute_subject_eligibility_for_student(cursor, target_student_id: int):
    """Helper computing subject-wise attendance and HOD override status per course."""
    cursor.execute("""
        SELECT e.id as enrollment_id, e.course_id, e.classes_held, e.classes_attended, e.attendance_pct,
               c.code, c.title, c.credit_hours, u.full_name as teacher_name
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        LEFT JOIN users u ON c.teacher_id = u.id
        WHERE e.student_id = ?
        ORDER BY c.code ASC
    """, (target_student_id,))
    enrolled_rows = [dict(r) for r in cursor.fetchall()]

    cursor.execute("""
        SELECT ao.*, c.code as course_code
        FROM admit_card_overrides ao
        LEFT JOIN courses c ON ao.course_id = c.id
        WHERE ao.student_id = ?
        ORDER BY ao.id DESC
    """, (target_student_id,))
    overrides = [dict(r) for r in cursor.fetchall()]

    subjects = []
    for row in enrolled_rows:
        cid = row["course_id"]
        att_pct = float(row["attendance_pct"] or 0)
        att_met = att_pct >= 75.0

        mid_subj_override = any(
            o["override_attendance"]
            and o["exam_type"] in ["midterm", "both"]
            and (o["course_id"] is None or o["course_id"] == cid)
            for o in overrides
        )
        fin_subj_override = any(
            o["override_attendance"]
            and o["exam_type"] in ["final", "both"]
            and (o["course_id"] is None or o["course_id"] == cid)
            for o in overrides
        )

        is_mid_ok = att_met or mid_subj_override
        is_fin_ok = att_met or fin_subj_override

        subjects.append({
            "enrollment_id": row["enrollment_id"],
            "course_id": cid,
            "code": row["code"],
            "title": row["title"],
            "credit_hours": row["credit_hours"],
            "teacher_name": row["teacher_name"] or "Department Faculty",
            "classes_held": row["classes_held"] or 24,
            "classes_attended": row["classes_attended"] or int(round((att_pct / 100.0) * 24)),
            "attendance_pct": round(att_pct, 1),
            "required_pct": 75.0,
            "meets_threshold": att_met,
            "overridden_midterm": mid_subj_override,
            "overridden_final": fin_subj_override,
            "is_eligible_midterm": is_mid_ok,
            "is_eligible_final": is_fin_ok,
            "exclusion_reason": None if att_met else f"Attendance {round(att_pct, 1)}% is below 75% minimum requirement"
        })

    return enrolled_rows, overrides, subjects


def _generate_admit_card_pdf_bytes(card_dict: dict, exam_type: str) -> bytes:
    """
    Generates an official Examination Admit Card PDF containing ONLY subjects
    that satisfy subject-wise attendance (>= 75%) or an active HOD override.
    """
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        topMargin=40,
        bottomMargin=40,
        leftMargin=42,
        rightMargin=42,
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "SlateDocTitle",
        parent=styles["Heading1"],
        fontName="Helvetica-Bold",
        fontSize=16,
        alignment=1,
        textColor=colors.HexColor("#1E293B"),
        spaceAfter=4,
    )
    sub_style = ParagraphStyle(
        "SlateDocSub",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=10,
        alignment=1,
        textColor=colors.HexColor("#475569"),
        spaceAfter=4,
    )
    slip_style = ParagraphStyle(
        "SlateSlipTitle",
        parent=styles["Normal"],
        fontName="Helvetica-Bold",
        fontSize=11.5,
        alignment=1,
        textColor=colors.HexColor("#0F172A"),
        spaceAfter=14,
    )
    cell_style = ParagraphStyle("SlateCell", parent=styles["Normal"], fontSize=8.5, leading=11)
    small_style = ParagraphStyle("SlateSmall", parent=styles["Normal"], fontSize=8.5, leading=12, textColor=colors.HexColor("#334155"))

    story = [
        Paragraph("SLATE", title_style),
        Paragraph("OFFICE OF THE CONTROLLER OF EXAMINATIONS", sub_style),
        Paragraph(f"<u>EXAMINATION ADMIT CARD / ROLL NUMBER SLIP - {exam_type.upper()} 2026</u>", slip_style),
    ]

    info_data = [
        [Paragraph("<b>Candidate Name:</b>", cell_style), Paragraph(str(card_dict.get("full_name", "")), cell_style),
         Paragraph("<b>Roll Number:</b>", cell_style), Paragraph(f"<b>{card_dict.get('identifier', '')}</b>", cell_style)],
        [Paragraph("<b>Department:</b>", cell_style), Paragraph(str(card_dict.get("department", "Computer Science & IT")), cell_style),
         Paragraph("<b>Semester / Sec:</b>", cell_style), Paragraph(f"Semester {card_dict.get('semester', 5)} • {card_dict.get('section', 'CS-5A')}", cell_style)],
        [Paragraph("<b>Exam Center:</b>", cell_style), Paragraph(str(card_dict.get("exam_center", "")), cell_style),
         Paragraph("<b>Allotted Seat:</b>", cell_style), Paragraph(f"<b>{card_dict.get('seat_no', '')}</b>", cell_style)],
    ]
    info_table = Table(info_data, colWidths=[95, 195, 90, 148])
    info_table.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.75, colors.HexColor("#64748B")),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.append(info_table)
    story.append(Spacer(1, 14))

    story.append(Paragraph("<b>SCHEDULE OF ELIGIBLE THEORY EXAMINATIONS:</b>", ParagraphStyle("SecHead", parent=styles["Normal"], fontSize=10, spaceAfter=6)))

    schedule_rows = [[
        Paragraph("<b>Code</b>", cell_style),
        Paragraph("<b>Course Title</b>", cell_style),
        Paragraph("<b>Date</b>", cell_style),
        Paragraph("<b>Day</b>", cell_style),
        Paragraph("<b>Timing Slot</b>", cell_style),
        Paragraph("<b>Hall / Room</b>", cell_style),
        Paragraph("<b>Seat</b>", cell_style),
    ]]

    # Strictly include ONLY attendance-eligible (or overridden) subjects
    for s in card_dict.get("schedule", []):
        schedule_rows.append([
            Paragraph(f"<b>{s.get('code', '')}</b>", cell_style),
            Paragraph(str(s.get("course", "")), cell_style),
            Paragraph(str(s.get("date", "")), cell_style),
            Paragraph(str(s.get("day", "")), cell_style),
            Paragraph(str(s.get("time", "")), cell_style),
            Paragraph(str(s.get("room", "")), cell_style),
            Paragraph(str(s.get("seat", "")), cell_style),
        ])

    sched_table = Table(schedule_rows, colWidths=[48, 162, 62, 54, 90, 68, 44])
    sched_table.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), 0.8, colors.HexColor("#475569")),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#94A3B8")),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E2E8F0")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.append(sched_table)
    story.append(Spacer(1, 14))

    instructions_html = str(card_dict.get("instructions", "")).replace("\n", "<br/>")
    story.append(Paragraph(f"<b>MANDATORY INSTRUCTIONS FOR CANDIDATES:</b><br/>{instructions_html}", small_style))
    story.append(Spacer(1, 28))

    sig_table = Table(
        [["_______________________________", "", "_______________________________"],
         ["Candidate's Signature", "", "Controller of Examinations"]],
        colWidths=[190, 148, 190],
    )
    sig_table.setStyle(TableStyle([
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("FONTNAME", (0, 1), (-1, 1), "Helvetica-Bold"),
    ]))
    story.append(sig_table)

    doc.build(story)
    return buffer.getvalue()


@app.get("/api/attendance")
def get_subject_attendance(user: dict = Depends(get_current_user)):
    """
    Returns individual subject-wise attendance records:
    - Students/CRs: Distinct attendance record per enrolled course.
    - Teacher: Student attendance records for courses they teach.
    - HOD/Admin: All student subject attendance records.
    """
    conn = database.get_db()
    cursor = conn.cursor()
    role = user["role"]

    if role in ["student", "cr"]:
        _, _, subjects = _compute_subject_eligibility_for_student(cursor, user["id"])
        conn.close()
        return subjects

    if role == "teacher":
        cursor.execute("""
            SELECT e.id as enrollment_id, e.student_id, e.course_id, e.classes_held, e.classes_attended, e.attendance_pct,
                   u.full_name as student_name, u.identifier as roll_no,
                   c.code as course_code, c.title as course_title
            FROM enrollments e
            JOIN courses c ON e.course_id = c.id
            JOIN users u ON e.student_id = u.id
            WHERE c.teacher_id = ?
            ORDER BY c.code ASC, u.full_name ASC
        """, (user["id"],))
    else:
        cursor.execute("""
            SELECT e.id as enrollment_id, e.student_id, e.course_id, e.classes_held, e.classes_attended, e.attendance_pct,
                   u.full_name as student_name, u.identifier as roll_no,
                   c.code as course_code, c.title as course_title
            FROM enrollments e
            JOIN courses c ON e.course_id = c.id
            JOIN users u ON e.student_id = u.id
            ORDER BY c.code ASC, u.full_name ASC
        """)

    rows = [dict(r) for r in cursor.fetchall()]
    for r in rows:
        r["meets_threshold"] = (r["attendance_pct"] or 0) >= 75
    conn.close()
    return rows


@app.get("/api/attendance/course/{course_id}/sessions")
def get_course_attendance_sessions(course_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    """Returns distinct uploaded attendance session dates for a course with summary counts."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT c.id, c.code, c.title, c.section, c.teacher_id, u.full_name as teacher_name
        FROM courses c
        LEFT JOIN users u ON c.teacher_id = u.id
        WHERE c.id = ?
    """, (course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="You can only view attendance sessions for your assigned courses.")

    cursor.execute("""
        SELECT session_date,
               MAX(session_number) as session_number,
               MAX(topic) as topic,
               MAX(mode) as mode,
               SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END) as present_count,
               SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END) as absent_count,
               SUM(CASE WHEN status = 'Late' THEN 1 ELSE 0 END) as late_count,
               SUM(CASE WHEN status = 'Excused' THEN 1 ELSE 0 END) as excused_count,
               COUNT(id) as total_count
        FROM attendance_logs
        WHERE course_id = ?
        GROUP BY session_date
        ORDER BY session_date DESC, MAX(session_number) DESC
    """, (course_id,))
    sessions = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"course": dict(course), "sessions": sessions}


@app.get("/api/attendance/course/{course_id}/session-logs")
def get_course_session_logs(course_id: int, session_date: str, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    """Returns student-by-student attendance logs for a specific course and session date."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, code, title, teacher_id FROM courses WHERE id = ?", (course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="You can only view attendance logs for your assigned courses.")

    cursor.execute("""
        SELECT al.id as log_id, al.enrollment_id, al.student_id, al.session_number,
               al.session_date, al.topic, al.mode, al.status, al.remarks, al.marked_by,
               u.full_name as student_name, u.identifier as roll_no
        FROM attendance_logs al
        JOIN users u ON al.student_id = u.id
        WHERE al.course_id = ? AND al.session_date = ?
        ORDER BY u.identifier ASC, u.full_name ASC
    """, (course_id, session_date))
    logs = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {
        "course": dict(course),
        "session_date": session_date,
        "can_edit": (user["role"] == "hod"),
        "logs": logs
    }


@app.get("/api/attendance/roster/{course_id}")
def get_course_attendance_roster(course_id: int, session_date: Optional[str] = None, user: dict = Depends(require_role(["teacher", "hod"]))):
    """Returns enrolled student roster for a course so Teacher or HOD can mark a new attendance session."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, code, title, teacher_id, section FROM courses WHERE id = ?", (course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="You can only mark attendance for your assigned courses.")

    check_date = (session_date or datetime.now().strftime("%Y-%m-%d")).strip()
    cursor.execute("SELECT COUNT(id) as cnt FROM attendance_logs WHERE course_id = ? AND session_date = ?", (course_id, check_date))
    already_uploaded = (cursor.fetchone()["cnt"] or 0) > 0

    cursor.execute("""
        SELECT e.id as enrollment_id, e.student_id, e.classes_held, e.classes_attended, e.attendance_pct,
               u.full_name as student_name, u.identifier as roll_no
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        WHERE e.course_id = ?
        ORDER BY u.identifier ASC, u.full_name ASC
    """, (course_id,))
    students = [dict(r) for r in cursor.fetchall()]

    cursor.execute("SELECT COALESCE(MAX(session_number), 0) as max_num FROM attendance_logs WHERE course_id = ?", (course_id,))
    next_session = (cursor.fetchone()["max_num"] or 0) + 1
    conn.close()

    return {
        "course": dict(course),
        "session_date": check_date,
        "already_uploaded": already_uploaded,
        "next_session_number": next_session,
        "students": students
    }


@app.post("/api/attendance/mark-session")
def mark_session_attendance(req: MarkSessionAttendanceRequest, user: dict = Depends(require_role(["teacher", "hod"]))):
    """Allows Teacher (for not-yet-uploaded sessions on own courses) or HOD to mark and upload a new class attendance session."""
    if not req.records:
        raise HTTPException(status_code=400, detail="At least one student attendance entry is required.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, code, title, teacher_id FROM courses WHERE id = ?", (req.course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="You can only mark attendance for your assigned courses.")

    valid_statuses = {"Present", "Absent", "Late", "Excused"}
    s_date = (req.session_date or datetime.now().strftime("%Y-%m-%d")).strip()
    topic = (req.topic or "Class Lecture Session").strip()
    mode = (req.mode or "In-Person").strip()

    cursor.execute("SELECT COUNT(id) as cnt FROM attendance_logs WHERE course_id = ? AND session_date = ?", (req.course_id, s_date))
    if (cursor.fetchone()["cnt"] or 0) > 0 and user["role"] == "teacher":
        conn.close()
        raise HTTPException(
            status_code=409,
            detail=f"Attendance for {course['code']} on {s_date} has already been uploaded. Only the HOD can access the attendance updating section."
        )

    updated_count = 0
    for entry in req.records:
        cursor.execute("SELECT id, student_id, course_id, classes_held, classes_attended FROM enrollments WHERE id = ? AND course_id = ?", (entry.enrollment_id, req.course_id))
        enr = cursor.fetchone()
        if not enr:
            continue

        status_val = entry.status if entry.status in valid_statuses else "Present"
        cursor.execute("SELECT COALESCE(MAX(session_number), 0) as max_num FROM attendance_logs WHERE enrollment_id = ?", (enr["id"],))
        next_num = (cursor.fetchone()["max_num"] or 0) + 1
        remarks = (entry.remarks or "").strip() or ("Attended full session" if status_val in ("Present", "Late") else "Marked absent")

        cursor.execute("""
            INSERT INTO attendance_logs (enrollment_id, student_id, course_id, session_number, session_date, topic, mode, status, remarks, marked_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (enr["id"], enr["student_id"], req.course_id, next_num, s_date, topic, mode, status_val, remarks, user["full_name"]))

        cursor.execute("SELECT status FROM attendance_logs WHERE enrollment_id = ?", (enr["id"],))
        all_logs = cursor.fetchall()
        held = len(all_logs)
        attended = sum(1 for l in all_logs if l["status"] in ("Present", "Late", "Excused"))
        pct = max(0, min(100, round((attended / held) * 100))) if held > 0 else 0

        cursor.execute("""
            UPDATE enrollments
            SET classes_held = ?, classes_attended = ?, attendance_pct = ?
            WHERE id = ?
        """, (held, attended, pct, enr["id"]))
        updated_count += 1

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {
        "success": True,
        "message": f"Uploaded {course['code']} attendance for {updated_count} student(s) on {s_date}.",
        "updated_count": updated_count
    }


@app.post("/api/attendance/update")
def update_subject_attendance(req: UpdateAttendanceRequest, user: dict = Depends(require_role(["hod"]))):
    """Updates uploaded attendance for a single enrolled student subject (Strictly HOD-only)."""
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT e.*, c.teacher_id, c.code
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        WHERE e.id = ?
    """, (req.enrollment_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Enrollment record not found.")

    held = req.classes_held if (req.classes_held is not None and req.classes_held > 0) else (row["classes_held"] or 24)
    if req.attendance_pct is not None and req.classes_attended is None:
        pct = max(0, min(100, int(req.attendance_pct)))
        attended = max(0, min(held, round((pct / 100.0) * held)))
    else:
        attended = req.classes_attended if req.classes_attended is not None else (row["classes_attended"] or 0)
        attended = max(0, min(held, attended))
        pct = max(0, min(100, round((attended / held) * 100)))

    cursor.execute("""
        UPDATE enrollments
        SET classes_held = ?, classes_attended = ?, attendance_pct = ?
        WHERE id = ?
    """, (held, attended, pct, req.enrollment_id))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": f"Updated {row['code']} attendance to {pct}% ({attended}/{held} classes).",
        "attendance_pct": pct,
        "classes_attended": attended,
        "classes_held": held
    }


@app.get("/api/attendance/{enrollment_id}/details")
def get_attendance_details(enrollment_id: int, user: dict = Depends(get_current_user)):
    """
    Returns detailed subject-wise attendance record and lecture-by-lecture session logs
    for a specific student enrollment.
    """
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT e.*, u.full_name as student_name, u.identifier as roll_no, u.section,
               c.code as course_code, c.title as course_title, c.credit_hours, c.teacher_id,
               t.full_name as teacher_name
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        JOIN courses c ON e.course_id = c.id
        LEFT JOIN users t ON c.teacher_id = t.id
        WHERE e.id = ?
    """, (enrollment_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Attendance record not found.")

    record = dict(row)
    role = user["role"]
    if role in ["student", "cr"] and record["student_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Access Denied: You can only view your own attendance details.")
    if role == "teacher" and record["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Access Denied: This record belongs to another instructor's course.")

    cursor.execute("""
        SELECT * FROM attendance_logs
        WHERE enrollment_id = ?
        ORDER BY session_number DESC, id DESC
    """, (enrollment_id,))
    logs = [dict(r) for r in cursor.fetchall()]

    present_cnt = sum(1 for l in logs if l["status"] == "Present")
    late_cnt = sum(1 for l in logs if l["status"] == "Late")
    absent_cnt = sum(1 for l in logs if l["status"] == "Absent")
    excused_cnt = sum(1 for l in logs if l["status"] == "Excused")

    conn.close()
    record["logs"] = logs
    record["breakdown"] = {
        "present": present_cnt,
        "late": late_cnt,
        "absent": absent_cnt,
        "excused": excused_cnt,
        "total_sessions": len(logs)
    }
    record["can_edit"] = (role == "hod")
    record["can_mark"] = role in ["teacher", "hod"]
    return record


@app.post("/api/attendance/{enrollment_id}/logs")
def update_or_add_attendance_log(
    enrollment_id: int,
    req: AttendanceLogActionRequest,
    user: dict = Depends(require_role(["teacher", "hod"]))
):
    """
    Adds a new lecture attendance session (Teacher & HOD) OR edits an existing uploaded
    lecture attendance log (Strictly HOD-only), and recalculates attendance percentage.
    """
    if req.log_id is not None and user["role"] != "hod":
        raise HTTPException(status_code=403, detail="Access Denied: Only the HOD has access to edit uploaded attendance.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT e.*, c.teacher_id, c.code
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        WHERE e.id = ?
    """, (enrollment_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Enrollment record not found.")
    if user["role"] == "teacher" and row["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="You can only mark attendance for your assigned courses.")

    valid_statuses = ["Present", "Absent", "Late", "Excused"]
    status_val = req.status if req.status in valid_statuses else "Present"

    if req.log_id is not None:
        cursor.execute("""
            UPDATE attendance_logs
            SET status = ?, remarks = COALESCE(NULLIF(?, ''), remarks), marked_by = ?
            WHERE id = ? AND enrollment_id = ?
        """, (status_val, req.remarks or "", user["full_name"], req.log_id, enrollment_id))
        msg = f"Session status updated to {status_val}."
    else:
        cursor.execute("SELECT COALESCE(MAX(session_number), 0) as max_num FROM attendance_logs WHERE enrollment_id = ?", (enrollment_id,))
        next_num = (cursor.fetchone()["max_num"] or 0) + 1
        s_date = req.session_date or datetime.now().strftime("%Y-%m-%d")
        topic = (req.topic or f"Lecture Session #{next_num}").strip()
        mode = req.mode or "In-Person"
        remarks = req.remarks or ("Attended full session" if status_val in ["Present", "Late"] else "Marked absent by instructor")
        cursor.execute("""
            INSERT INTO attendance_logs (enrollment_id, student_id, course_id, session_number, session_date, topic, mode, status, remarks, marked_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (enrollment_id, row["student_id"], row["course_id"], next_num, s_date, topic, mode, status_val, remarks, user["full_name"]))
        msg = f"Recorded new Lecture #{next_num} ({status_val})."

    # Recalculate attendance totals from logs
    cursor.execute("SELECT status FROM attendance_logs WHERE enrollment_id = ?", (enrollment_id,))
    all_logs = cursor.fetchall()
    held = len(all_logs) if all_logs else (row["classes_held"] or 1)
    attended = sum(1 for l in all_logs if l["status"] in ("Present", "Late", "Excused")) if all_logs else (row["classes_attended"] or 0)
    pct = max(0, min(100, round((attended / held) * 100))) if held > 0 else 0

    cursor.execute("""
        UPDATE enrollments
        SET classes_held = ?, classes_attended = ?, attendance_pct = ?
        WHERE id = ?
    """, (held, attended, pct, enrollment_id))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": f"{msg} Updated {row['code']} attendance: {pct}% ({attended}/{held}).",
        "attendance_pct": pct,
        "classes_attended": attended,
        "classes_held": held
    }


@app.get("/api/admit-card/eligibility")
def get_student_admit_card_eligibility(student_id: Optional[int] = None, user: dict = Depends(require_role(["student", "cr", "hod", "admin"]))):
    """
    Computes admit card eligibility with subject-wise attendance thresholds (>= 75% per course):
    - Subjects < 75% (without HOD override) are excluded individually from the Admit Card PDF.
    - Midterm: NO fee requirement (can access eligible subjects even if fee unpaid!).
    - Final-term: Paid fee required (or HOD fee override).
    """
    if student_id and student_id != user["id"] and user["role"] not in ["hod", "admin"]:
        raise HTTPException(status_code=403, detail="Access Denied: You can only view your own admit card eligibility.")
    target_student_id = user["id"]
    if student_id and user["role"] in ["hod", "admin"]:
        target_student_id = student_id

    conn = database.get_db()
    cursor = conn.cursor()

    # Get student info
    cursor.execute("SELECT * FROM users WHERE id = ?", (target_student_id,))
    student = cursor.fetchone()
    if not student:
        conn.close()
        raise HTTPException(status_code=404, detail="Student not found")

    _, overrides, subjects = _compute_subject_eligibility_for_student(cursor, target_student_id)
    avg_att = round(sum(s["attendance_pct"] for s in subjects) / len(subjects), 1) if subjects else 0.0

    # Fee status
    cursor.execute("SELECT status FROM fee_records WHERE student_id = ? ORDER BY id DESC LIMIT 1", (target_student_id,))
    fee_row = cursor.fetchone()
    fee_status = fee_row["status"] if fee_row else "Paid"

    # Issuance settings
    cursor.execute("SELECT * FROM admit_card_settings ORDER BY id DESC LIMIT 1")
    s_row = cursor.fetchone()
    mid_issued = bool(s_row["midterm_issued"]) if s_row else True
    fin_issued = bool(s_row["final_issued"]) if s_row else True

    mid_att_override = any(o["override_attendance"] for o in overrides if o["exam_type"] in ["midterm", "both"])
    fin_att_override = any(o["override_attendance"] for o in overrides if o["exam_type"] in ["final", "both"])
    fin_fee_override = any(o["override_fee"] for o in overrides if o["exam_type"] in ["final", "both"])

    mid_included = [s for s in subjects if s["is_eligible_midterm"]]
    mid_excluded = [s for s in subjects if not s["is_eligible_midterm"]]
    fin_included = [s for s in subjects if s["is_eligible_final"]]
    fin_excluded = [s for s in subjects if not s["is_eligible_final"]]

    # 1. Midterm Eligibility (Fee NOT required)
    mid_eligible = len(mid_included) > 0
    if not mid_issued:
        mid_msg = "Midterm admit cards have not been issued yet."
    elif not mid_eligible:
        mid_msg = f"Ineligible: All enrolled subjects are below 75% attendance (Avg: {avg_att}%). HOD override needed."
    elif len(mid_excluded) > 0:
        excluded_codes = ", ".join(f"{s['code']} ({s['attendance_pct']}%)" for s in mid_excluded)
        mid_msg = f"Partial Eligibility: {len(mid_included)}/{len(subjects)} subjects approved. Excluded (<75%): {excluded_codes}."
    else:
        mid_msg = f"Eligible for all {len(subjects)} enrolled subjects."

    # 2. Final-term Eligibility (Requires >=75% subjects + Fee Paid or Fee Override)
    fin_att_ok = len(fin_included) > 0
    fin_fee_ok = (fee_status == "Paid" or fin_fee_override)
    fin_eligible = fin_att_ok and fin_fee_ok
    if not fin_issued:
        fin_msg = "Final-term admit cards have not been issued yet."
    elif not fin_att_ok and not fin_fee_ok:
        fin_msg = f"Ineligible: All subjects <75% attendance and semester fee is unpaid."
    elif not fin_att_ok:
        fin_msg = f"Ineligible: All enrolled subjects are below 75% attendance (minimum 75% required)."
    elif not fin_fee_ok:
        fin_msg = "Ineligible: Semester fee is unpaid. Final-term admit cards require fee clearance or HOD concession."
    elif len(fin_excluded) > 0:
        excluded_codes = ", ".join(f"{s['code']} ({s['attendance_pct']}%)" for s in fin_excluded)
        fin_msg = f"Partial Eligibility: {len(fin_included)}/{len(subjects)} subjects approved. Excluded (<75%): {excluded_codes}."
    else:
        fin_msg = f"Eligible for all {len(subjects)} enrolled subjects."

    conn.close()

    return {
        "student_id": target_student_id,
        "student_name": student["full_name"],
        "roll_no": student["identifier"],
        "attendance_pct": avg_att,
        "fee_status": fee_status,
        "subjects": subjects,
        "midterm": {
            "is_issued": mid_issued,
            "is_eligible": mid_eligible,
            "is_accessible": mid_issued and mid_eligible,
            "attendance_overridden": mid_att_override,
            "included_count": len(mid_included),
            "excluded_count": len(mid_excluded),
            "included_subjects": mid_included,
            "excluded_subjects": mid_excluded,
            "message": mid_msg
        },
        "final": {
            "is_issued": fin_issued,
            "is_eligible": fin_eligible,
            "is_accessible": fin_issued and fin_eligible,
            "attendance_overridden": fin_att_override,
            "fee_overridden": fin_fee_override,
            "included_count": len(fin_included),
            "excluded_count": len(fin_excluded),
            "included_subjects": fin_included,
            "excluded_subjects": fin_excluded,
            "message": fin_msg
        },
        "overrides": overrides
    }

@app.get("/api/admit-card/student/{exam_type}")
def get_student_admit_card_doc(exam_type: str, student_id: Optional[int] = None, user: dict = Depends(require_role(["student", "cr", "hod", "admin"]))):
    """
    Returns official admit card document filtered strictly by subject-wise attendance (>= 75%).
    Short-attendance subjects are excluded from the schedule while eligible subjects remain.
    """
    exam_type = exam_type.lower()
    if exam_type not in ["midterm", "final"]:
        raise HTTPException(status_code=400, detail="Exam type must be 'midterm' or 'final'")

    if student_id and student_id != user["id"] and user["role"] not in ["hod", "admin"]:
        raise HTTPException(status_code=403, detail="Access Denied: You can only view your own admit card.")
    target_student_id = user["id"]
    if student_id and user["role"] in ["hod", "admin"]:
        target_student_id = student_id

    eligibility = get_student_admit_card_eligibility(target_student_id, user)
    check = eligibility[exam_type]

    if not check["is_issued"]:
        raise HTTPException(status_code=403, detail=f"{exam_type.capitalize()} admit cards have not been officially issued yet.")

    if not check["is_eligible"]:
        raise HTTPException(status_code=403, detail=f"Admit Card Inaccessible: {check['message']}")

    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("SELECT * FROM users WHERE id = ?", (target_student_id,))
    student_user = dict(cursor.fetchone())
    conn.close()

    seat_prefix = "NAB" if exam_type == "midterm" else "AUD"
    seat_no = f"{seat_prefix}-{target_student_id:03d}"
    base_date = datetime(2026, 12, 22) if exam_type == "midterm" else datetime(2027, 1, 12)
    slot_time = "09:00 AM - 11:00 AM" if exam_type == "midterm" else "09:00 AM - 12:00 PM"

    def _build_exam_entry(subj: dict, idx: int) -> dict:
        exam_dt = base_date + timedelta(days=idx * 2)
        if exam_dt.weekday() == 6:  # Skip Sunday
            exam_dt += timedelta(days=1)
        return {
            "code": subj["code"],
            "course": subj["title"],
            "date": exam_dt.strftime("%Y-%m-%d"),
            "day": exam_dt.strftime("%A"),
            "time": slot_time,
            "room": f"{seat_prefix}-10{(idx % 4) + 1}",
            "seat": seat_no,
            "attendance_pct": subj["attendance_pct"],
        }

    included_sorted = sorted(check["included_subjects"], key=lambda s: s["code"])
    excluded_sorted = sorted(check["excluded_subjects"], key=lambda s: s["code"])

    filtered_schedule = [_build_exam_entry(s, idx) for idx, s in enumerate(included_sorted)]
    excluded_schedule = []
    for idx, subj in enumerate(excluded_sorted):
        entry = _build_exam_entry(subj, len(included_sorted) + idx)
        entry["reason"] = subj["exclusion_reason"] or "Attendance below 75% threshold"
        excluded_schedule.append(entry)

    card_dict = {
        "student_id": target_student_id,
        "exam_type": exam_type,
        "full_name": student_user["full_name"],
        "identifier": student_user["identifier"],
        "department": student_user.get("department") or "Department of Intelligent Systems",
        "section": student_user.get("section") or "A",
        "semester": student_user.get("semester") or 5,
        "exam_center": "Main Academic Block — Department of Intelligent Systems",
        "seat_no": seat_no,
        "instructions": (
            "1. Bring your University Student ID Card and this printed Admit Card to the examination hall.\n"
            "2. Report at least 15 minutes before the scheduled exam start time.\n"
            "3. Mobile phones, smartwatches, and unauthorized electronic devices are strictly prohibited."
        ),
        "schedule": filtered_schedule,
        "excluded_schedule": excluded_schedule,
        "eligibility_meta": check,
        "subjects": eligibility["subjects"],
    }
    return card_dict


@app.get("/api/admit-card/student/{exam_type}/pdf")
def download_student_admit_card_pdf(exam_type: str, student_id: Optional[int] = None, user: dict = Depends(require_role(["student", "cr", "hod", "admin"]))):
    """
    Generates and streams the filtered official Admit Card PDF.
    Excludes any subjects whose attendance falls below 75% (unless overridden by HOD).
    """
    card_dict = get_student_admit_card_doc(exam_type, student_id=student_id, user=user)
    pdf_bytes = _generate_admit_card_pdf_bytes(card_dict, exam_type)
    safe_roll = str(card_dict.get("identifier", "STUDENT")).replace(" ", "_")
    filename = f"Slate_Admit_Card_{safe_roll}_{exam_type.lower()}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@app.get("/api/admit-card/roster")
def get_admit_card_roster(user: dict = Depends(require_role(["hod", "admin"]))):
    """
    Returns student roster with subject-wise attendance summary, fee status, and admit card eligibility.
    """
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT u.id, u.identifier, u.full_name, u.email, u.section, u.semester,
               COALESCE((SELECT status FROM fee_records WHERE student_id = u.id ORDER BY id DESC LIMIT 1), 'Paid') as fee_status
        FROM users u
        WHERE u.role IN ('student', 'cr')
        ORDER BY u.full_name ASC
    """)
    students = [dict(r) for r in cursor.fetchall()]

    for s in students:
        _, st_overrides, subjects = _compute_subject_eligibility_for_student(cursor, s["id"])
        s["attendance_pct"] = round(sum(sub["attendance_pct"] for sub in subjects) / len(subjects), 1) if subjects else 0.0
        s["subjects"] = subjects
        s["subjects_total"] = len(subjects)
        s["short_subjects"] = [sub for sub in subjects if not sub["meets_threshold"]]
        s["has_override"] = len(st_overrides) > 0
        s["overrides"] = st_overrides
        mid_ok_count = sum(1 for sub in subjects if sub["is_eligible_midterm"])
        fin_ok_count = sum(1 for sub in subjects if sub["is_eligible_final"])
        fin_fee_ok = s["fee_status"] == "Paid" or any(o["override_fee"] for o in st_overrides if o["exam_type"] in ["final", "both"])
        s["midterm_eligible"] = mid_ok_count > 0
        s["final_eligible"] = (fin_ok_count > 0) and fin_fee_ok
        s["midterm_eligible_count"] = mid_ok_count
        s["final_eligible_count"] = fin_ok_count

    conn.close()
    return students

@app.post("/api/admit-card/override")
def grant_admit_card_override(req: GrantAdmitCardOverrideRequest, user: dict = Depends(require_role(["hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        INSERT INTO admit_card_overrides (student_id, course_id, exam_type, override_attendance, override_fee, reason, overridden_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (req.student_id, req.course_id, req.exam_type, 1 if req.override_attendance else 0, 1 if req.override_fee else 0, req.reason.strip(), user["id"]))

    conn.commit()
    conn.close()

    return {"success": True, "message": f"HOD Eligibility Override recorded for student ID #{req.student_id} with official audit trail."}

@app.get("/api/admit-card/overrides-log")
def get_overrides_log(user: dict = Depends(require_role(["hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT ao.*, u.full_name as student_name, u.identifier as roll_no,
               auth.full_name as authorized_by_name, c.code as course_code
        FROM admit_card_overrides ao
        JOIN users u ON ao.student_id = u.id
        JOIN users auth ON ao.overridden_by = auth.id
        LEFT JOIN courses c ON ao.course_id = c.id
        ORDER BY ao.created_at DESC
    """)
    logs = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return logs

# -------------------------------------------------------------
# 7. COURSES & WEEKLY MODULES
# -------------------------------------------------------------
@app.get("/api/courses")
def get_courses(user: dict = Depends(get_current_user)):
    role = user["role"]
    user_id = user["id"]
    cache_key = f"courses:{role}:{user_id}"
    cached = cache_storage.cache_get(cache_key)
    if cached is not None:
        return cached

    conn = database.get_db()
    cursor = conn.cursor()

    if role in ["student", "cr"]:
        cursor.execute("""
            SELECT c.*, u.full_name as teacher_name, u.email as teacher_email, u.office_room,
                   e.id as enrollment_id, e.classes_held, e.classes_attended, e.attendance_pct,
                   e.midterm_marks, e.sessional_marks, e.final_marks, e.total_marks, e.grade
            FROM courses c
            JOIN enrollments e ON c.id = e.course_id
            JOIN users u ON c.teacher_id = u.id
            WHERE e.student_id = ?
        """, (user_id,))
    elif role == "teacher":
        cursor.execute("""
            SELECT c.*, u.full_name as teacher_name, u.email as teacher_email, u.office_room,
                   (SELECT COUNT(e.id) FROM enrollments e WHERE e.course_id = c.id) as enrolled_count
            FROM courses c
            JOIN users u ON c.teacher_id = u.id
            WHERE c.teacher_id = ?
        """, (user_id,))
    else: # hod or admin
        cursor.execute("""
            SELECT c.*, u.full_name as teacher_name, u.email as teacher_email, u.office_room,
                   (SELECT COUNT(e.id) FROM enrollments e WHERE e.course_id = c.id) as enrolled_count
            FROM courses c
            LEFT JOIN users u ON c.teacher_id = u.id
        """)

    courses = [dict(row) for row in cursor.fetchall()]

    cursor.execute("SELECT module_id FROM module_progress WHERE user_id = ? AND is_completed = 1", (user_id,))
    completed_module_ids = {r["module_id"] for r in cursor.fetchall()}

    for c in courses:
        cursor.execute("""
            SELECT id, week_number, title, description, resources_json, created_at
            FROM modules WHERE course_id = ? ORDER BY week_number ASC
        """, (c["id"],))
        module_rows = cursor.fetchall()
        modules = []
        for m in module_rows:
            m_dict = dict(m)
            try:
                m_dict["resources"] = json.loads(m_dict["resources_json"] or "[]")
            except:
                m_dict["resources"] = []
            m_dict["is_completed"] = m_dict["id"] in completed_module_ids
            modules.append(m_dict)
        c["modules"] = modules

        # Check for section CR
        cursor.execute("""
            SELECT u.id, u.full_name, u.identifier, u.email, u.phone
            FROM users u
            JOIN enrollments e ON u.id = e.student_id
            WHERE e.course_id = ? AND u.is_cr = 1
            LIMIT 1
        """, (c["id"],))
        cr_user = cursor.fetchone()
        c["cr"] = dict(cr_user) if cr_user else None

    conn.close()
    cache_storage.cache_set(cache_key, courses, ttl=120)
    return courses

@app.post("/api/courses/{course_id}/modules")
def add_module(course_id: int, req: CreateModuleRequest, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    resources = [{
        "title": req.resource_title,
        "type": req.resource_type,
        "size": "2.8 MB",
        "file": req.resource_file,
        "content": f"{req.title}\n\n{req.description}\n\nResource: {req.resource_title} ({req.resource_file})"
    }]

    cursor.execute("""
        INSERT INTO modules (course_id, week_number, title, description, resources_json)
        VALUES (?, ?, ?, ?, ?)
    """, (course_id, req.week_number, req.title, req.description, json.dumps(resources)))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix("courses:")
    return {"success": True, "message": "Course module and materials uploaded successfully!"}


@app.post("/api/courses/{course_id}/modules/upload")
async def upload_module_with_file(
    course_id: int,
    week_number: int = Form(...),
    title: str = Form(...),
    description: str = Form(""),
    resource_title: str = Form(...),
    resource_file: str = Form(""),
    file: Optional[UploadFile] = File(None),
    user: dict = Depends(require_role(["teacher", "hod", "admin"]))
):
    """Uploads a weekly course module with an optional real document attachment."""
    conn = database.get_db()
    cursor = conn.cursor()

    stored_file = None
    final_filename = resource_file.strip() or "Module_Document.pdf"
    size_label = "Document"
    if file and file.filename:
        final_filename = os.path.basename(file.filename)
        stored_name = f"mod_{uuid.uuid4().hex[:8]}_{final_filename}"
        file_bytes = await file.read()
        cache_storage.save_file_bytes(stored_name, final_filename, file.content_type or "application/octet-stream", file_bytes, db_conn=conn)
        try:
            stored_path = os.path.join(MODULES_DIR, stored_name)
            with open(stored_path, "wb") as f_out:
                f_out.write(file_bytes)
        except Exception:
            pass
        stored_file = stored_name
        kb = max(1, round(len(file_bytes) / 1024))
        size_label = f"{kb} KB"

    ext = os.path.splitext(final_filename)[1].lower()
    res_type = "pdf" if ext == ".pdf" else ("code" if ext in (".py", ".sql", ".js", ".cpp", ".java") else "doc")

    resources = [{
        "title": resource_title.strip(),
        "type": res_type,
        "size": size_label,
        "file": final_filename,
        "stored_file": stored_file,
        "content": f"{title}\n\n{description}\n\nResource: {resource_title} ({final_filename})"
    }]

    cursor.execute("""
        INSERT INTO modules (course_id, week_number, title, description, resources_json)
        VALUES (?, ?, ?, ?, ?)
    """, (course_id, week_number, title.strip(), description.strip(), json.dumps(resources)))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix("courses:")
    return {"success": True, "message": "Course module and document uploaded successfully!"}


@app.post("/api/modules/{module_id}/toggle-complete")
def toggle_module_completion(module_id: int, user: dict = Depends(get_current_user)):
    """Toggles a module's completed state for the current user."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, title FROM modules WHERE id = ?", (module_id,))
    mod = cursor.fetchone()
    if not mod:
        conn.close()
        raise HTTPException(status_code=404, detail="Module not found.")

    cursor.execute("SELECT id, is_completed FROM module_progress WHERE user_id = ? AND module_id = ?", (user["id"], module_id))
    existing = cursor.fetchone()
    if existing and existing["is_completed"] == 1:
        cursor.execute("UPDATE module_progress SET is_completed = 0 WHERE id = ?", (existing["id"],))
        new_state = False
    elif existing:
        cursor.execute("UPDATE module_progress SET is_completed = 1, completed_at = CURRENT_TIMESTAMP WHERE id = ?", (existing["id"],))
        new_state = True
    else:
        cursor.execute("INSERT INTO module_progress (user_id, module_id, is_completed) VALUES (?, ?, 1)", (user["id"], module_id))
        new_state = True

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {
        "success": True,
        "module_id": module_id,
        "is_completed": new_state,
        "message": f"Marked '{mod['title']}' as {'completed' if new_state else 'incomplete'}."
    }


@app.get("/api/modules/{module_id}/resource/{res_index}/download")
def download_module_resource(module_id: int, res_index: int, user: dict = Depends(get_current_user)):
    """Generates and downloads a real sample file for any module resource."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT m.*, c.code as course_code, c.title as course_title
        FROM modules m
        JOIN courses c ON m.course_id = c.id
        WHERE m.id = ?
    """, (module_id,))
    mod = cursor.fetchone()
    conn.close()
    if not mod:
        raise HTTPException(status_code=404, detail="Module not found.")

    try:
        resources = json.loads(mod["resources_json"] or "[]")
    except Exception:
        resources = []
    if res_index < 0 or res_index >= len(resources):
        raise HTTPException(status_code=404, detail="Resource not found.")

    res = resources[res_index]
    blob_url = res.get("blob_url")
    if blob_url:
        return RedirectResponse(url=blob_url)

    filename = str(res.get("file") or f"module_{module_id}_resource_{res_index}.txt")
    if filename.startswith("http"):
        filename = f"{mod['course_code']}_Week{mod['week_number']}_Resource.txt"

    stored_file = res.get("stored_file")
    if stored_file:
        persisted = cache_storage.load_file_bytes(stored_file)
        if persisted:
            return Response(
                content=persisted["data"],
                media_type=persisted["content_type"] or "application/octet-stream",
                headers={"Content-Disposition": f'attachment; filename="{os.path.basename(filename)}"'}
            )
        stored_path = os.path.join(MODULES_DIR, os.path.basename(stored_file))
        if os.path.exists(stored_path):
            return FileResponse(path=stored_path, filename=os.path.basename(filename))

    if filename.lower().endswith(".json"):
        return Response(
            content=json.dumps(res, indent=2).encode("utf-8"),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{os.path.basename(filename)}"'}
        )

    # Compose readable content
    lines = [
        f"SLATE ACADEMIC PORTAL - COURSE MATERIAL",
        f"Course: {mod['course_code']} - {mod['course_title']}",
        f"Module: Week {mod['week_number']} - {mod['title']}",
        f"Resource: {res.get('title', 'Learning Material')}",
        "=" * 60,
        "",
    ]
    if res.get("code"):
        lines.append(res["code"])
    elif res.get("content"):
        lines.append(res["content"])
    elif res.get("slides"):
        for idx, sl in enumerate(res["slides"], 1):
            lines.append(f"Slide {idx}: {sl.get('heading', '')}")
            for b in sl.get("bullets", []):
                lines.append(f"  - {b}")
            lines.append("")
    elif res.get("questions"):
        for idx, q in enumerate(res["questions"], 1):
            lines.append(f"Q{idx}. {q.get('q', '')}")
            for oi, opt in enumerate(q.get("options", [])):
                lines.append(f"   [{oi+1}] {opt}")
            lines.append(f"   Answer: {q.get('options', [''])[q.get('answer', 0)]} — {q.get('explain', '')}")
            lines.append("")
    else:
        lines.append(mod["description"] or "Course reference material.")

    text_body = "\n".join(lines)

    # If target filename ends with .pdf, build a real PDF using ReportLab
    if filename.lower().endswith(".pdf"):
        buf = io.BytesIO()
        doc = SimpleDocTemplate(buf, pagesize=letter, topMargin=42, bottomMargin=42, leftMargin=45, rightMargin=45)
        styles = getSampleStyleSheet()
        story = [
            Paragraph(f"<b>SLATE - {mod['course_code']}: {mod['course_title']}</b>", styles["Heading2"]),
            Paragraph(f"Week {mod['week_number']}: {mod['title']}", styles["Heading3"]),
            Paragraph(f"<i>{res.get('title', '')}</i>", styles["Normal"]),
            Spacer(1, 12),
        ]
        for line in lines[6:]:
            safe_line = line.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            if safe_line.strip():
                story.append(Paragraph(safe_line, styles["Normal"]))
            else:
                story.append(Spacer(1, 6))
        doc.build(story)
        return Response(
            content=buf.getvalue(),
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{os.path.basename(filename)}"'}
        )

    return Response(
        content=text_body.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{os.path.basename(filename)}"'}
    )


def _load_module_resource_context(module_id: int, res_index: int):
    """Fetches module, resource metadata, filename, and persisted bytes if stored."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT m.*, c.code as course_code, c.title as course_title
        FROM modules m
        JOIN courses c ON m.course_id = c.id
        WHERE m.id = ?
    """, (module_id,))
    mod = cursor.fetchone()
    conn.close()
    if not mod:
        raise HTTPException(status_code=404, detail="Module not found.")
    try:
        resources = json.loads(mod["resources_json"] or "[]")
    except Exception:
        resources = []
    if res_index < 0 or res_index >= len(resources):
        raise HTTPException(status_code=404, detail="Resource not found.")
    res = resources[res_index]
    filename = str(res.get("file") or f"module_{module_id}_resource_{res_index}.txt")
    if filename.startswith("http"):
        filename = f"{mod['course_code']}_Week{mod['week_number']}_Resource.txt"

    raw_bytes = None
    content_type = None
    stored_file = res.get("stored_file")
    if stored_file:
        persisted = cache_storage.load_file_bytes(stored_file)
        if persisted:
            raw_bytes = persisted["data"]
            content_type = persisted.get("content_type")
        else:
            stored_path = os.path.join(MODULES_DIR, os.path.basename(stored_file))
            if os.path.exists(stored_path):
                with open(stored_path, "rb") as f:
                    raw_bytes = f.read()
    return mod, res, os.path.basename(filename), raw_bytes, content_type


def _parse_ipynb_cells(raw_bytes: bytes) -> List[Dict[str, Any]]:
    """Extracts clean markdown/code cells and text outputs from a Jupyter notebook."""
    nb = json.loads(raw_bytes.decode("utf-8", errors="replace"))
    cells = []
    for c in nb.get("cells", [])[:150]:
        ctype = c.get("cell_type", "code")
        src = c.get("source", "")
        if isinstance(src, list):
            src = "".join(src)
        out_parts = []
        for out in c.get("outputs", [])[:5]:
            txt = out.get("text")
            if isinstance(txt, list):
                txt = "".join(txt)
            elif not txt and isinstance(out.get("data"), dict):
                txt = out["data"].get("text/plain", "")
                if isinstance(txt, list):
                    txt = "".join(txt)
            if txt:
                out_parts.append(str(txt))
        out_str = "\n".join(out_parts)
        if len(out_str) > 3000:
            out_str = out_str[:3000] + "\n... [output truncated]"
        cells.append({"type": ctype, "source": src, "output": out_str})
    return cells


def _render_ipynb_html(title: str, subtitle: str, cells: List[Dict[str, Any]]) -> str:
    """Renders a Jupyter notebook as a clean standalone HTML document."""
    import html as html_lib
    blocks = []
    code_num = 0
    for c in cells:
        src = html_lib.escape(c.get("source", ""))
        if c.get("type") == "markdown":
            blocks.append(
                f'<div style="padding:12px 16px;background:#fff;border:1px solid #E2E8F0;border-radius:8px;white-space:pre-wrap;line-height:1.6;">{src}</div>'
            )
        else:
            code_num += 1
            out = html_lib.escape(c.get("output", ""))
            out_html = (
                f'<pre style="margin:8px 0 0;padding:10px 12px;background:#F8FAFC;border-top:1px solid #E2E8F0;color:#334155;font-size:12px;overflow-x:auto;white-space:pre-wrap;">{out}</pre>'
                if out else ""
            )
            blocks.append(
                f'<div style="border:1px solid #CBD5E1;border-radius:8px;overflow:hidden;">'
                f'<div style="background:#F1F5F9;padding:4px 12px;font-size:11px;font-weight:600;color:#475569;">In [{code_num}]:</div>'
                f'<pre style="margin:0;padding:12px;background:#0F172A;color:#E2E8F0;font-size:12.5px;overflow-x:auto;line-height:1.5;">{src}</pre>'
                f'{out_html}</div>'
            )
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>{html_lib.escape(title)}</title>
<style>body{{font-family:system-ui,-apple-system,sans-serif;background:#F4F6FA;margin:0;padding:24px;color:#0F172A;}}
.wrap{{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:14px;}}
.hdr{{background:#fff;padding:16px 20px;border:1px solid #E2E8F0;border-radius:10px;}}
</style></head>
<body><div class="wrap">
<div class="hdr"><div style="font-size:12px;color:#64748B;">{html_lib.escape(subtitle)}</div><h2 style="margin:4px 0 0;font-size:18px;">{html_lib.escape(title)}</h2></div>
{"".join(blocks)}
</div></body></html>"""


@app.get("/api/modules/{module_id}/resource/{res_index}/preview")
def preview_module_resource(module_id: int, res_index: int, user: dict = Depends(get_current_user)):
    """Returns structured preview metadata or content for a module resource."""
    from urllib.parse import quote
    mod, res, filename, raw_bytes, _ = _load_module_resource_context(module_id, res_index)
    blob_url = res.get("blob_url")
    ext = os.path.splitext(filename)[1].lower()
    if blob_url:
        if ext in (".ppt", ".pptx", ".doc", ".docx", ".xls", ".xlsx"):
            encoded = quote(blob_url, safe="")
            return {
                "kind": "office",
                "filename": filename,
                "embed_url": f"https://view.officeapps.live.com/op/embed.aspx?src={encoded}",
                "window_url": f"https://view.officeapps.live.com/op/view.aspx?src={encoded}",
                "download_url": blob_url,
            }
        return {"kind": "external", "filename": filename, "window_url": blob_url, "download_url": blob_url}

    if raw_bytes is None:
        return {"kind": "inline", "filename": filename}

    view_url = f"/api/modules/{module_id}/resource/{res_index}/view"
    if ext == ".pdf":
        return {"kind": "pdf", "filename": filename, "view_url": view_url}
    if ext == ".ipynb":
        try:
            cells = _parse_ipynb_cells(raw_bytes)
            return {"kind": "notebook", "filename": filename, "cells": cells, "view_url": view_url}
        except Exception:
            pass
    if ext in (".py", ".csv", ".txt", ".md", ".json"):
        text = raw_bytes.decode("utf-8", errors="replace")
        truncated = False
        if len(text) > 120000:
            text = text[:120000]
            truncated = True
        return {"kind": "text", "filename": filename, "ext": ext, "text": text, "truncated": truncated, "view_url": view_url}
    return {"kind": "binary", "filename": filename, "view_url": view_url}


@app.get("/api/modules/{module_id}/resource/{res_index}/view")
def view_module_resource(module_id: int, res_index: int, user: dict = Depends(get_current_user)):
    """Opens a module resource inline in a new browser window/tab with real file content."""
    from urllib.parse import quote
    mod, res, filename, raw_bytes, content_type = _load_module_resource_context(module_id, res_index)
    blob_url = res.get("blob_url")
    ext = os.path.splitext(filename)[1].lower()
    if blob_url:
        if ext in (".ppt", ".pptx", ".doc", ".docx", ".xls", ".xlsx"):
            return RedirectResponse(url=f"https://view.officeapps.live.com/op/view.aspx?src={quote(blob_url, safe='')}")
        return RedirectResponse(url=blob_url)

    if raw_bytes is None:
        raise HTTPException(status_code=404, detail="Stored file content not found.")

    if ext == ".pdf":
        return Response(
            content=raw_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="{filename}"'},
        )
    if ext == ".ipynb":
        cells = _parse_ipynb_cells(raw_bytes)
        subtitle = f"{mod['course_code']} • Week {mod['week_number']}: {mod['title']} ({filename})"
        return HTMLResponse(content=_render_ipynb_html(res.get("title") or filename, subtitle, cells))
    if ext in (".py", ".csv", ".txt", ".md", ".json"):
        return Response(
            content=raw_bytes,
            media_type="text/plain; charset=utf-8",
            headers={"Content-Disposition": f'inline; filename="{filename}"'},
        )
    return Response(
        content=raw_bytes,
        media_type=content_type or "application/octet-stream",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )

# -------------------------------------------------------------
# 8. ASSIGNMENTS & TEACHER GRADING
# -------------------------------------------------------------
@app.get("/api/assignments")
def get_assignments(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    role = user["role"]
    user_id = user["id"]

    if role in ["student", "cr"]:
        cursor.execute("""
            SELECT a.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name,
                   s.id as submission_id, s.marks, s.feedback, s.ai_score_pct, s.human_score_pct,
                   s.ai_classification, s.ai_flagged_reason, s.content as submitted_content,
                   s.status as submission_status, s.submission_date, s.file_name as submitted_file
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            JOIN users u ON c.teacher_id = u.id
            JOIN enrollments e ON c.id = e.course_id
            LEFT JOIN submissions s ON (a.id = s.assignment_id AND s.student_id = ?)
            WHERE e.student_id = ?
            ORDER BY a.due_date ASC
        """, (user_id, user_id))
    elif role == "teacher":
        cursor.execute("""
            SELECT a.*, c.code as course_code, c.title as course_title,
                   (SELECT COUNT(s.id) FROM submissions s WHERE s.assignment_id = a.id) as submission_count,
                   (SELECT COUNT(e.id) FROM enrollments e WHERE e.course_id = c.id) as total_students
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            WHERE c.teacher_id = ?
            ORDER BY a.due_date DESC
        """, (user_id,))
    else: # hod or admin
        cursor.execute("""
            SELECT a.*, c.code as course_code, c.title as course_title, u.full_name as teacher_name,
                   (SELECT COUNT(s.id) FROM submissions s WHERE s.assignment_id = a.id) as submission_count
            FROM assignments a
            JOIN courses c ON a.course_id = c.id
            JOIN users u ON c.teacher_id = u.id
            ORDER BY a.due_date DESC
        """)

    assignments = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return assignments

@app.post("/api/assignments")
def create_assignment(req: CreateAssignmentRequest, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        INSERT INTO assignments (course_id, title, description, max_marks, ai_threshold_pct, due_date, attachment_name, attachment_content)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (req.course_id, req.title, req.description, req.max_marks, req.ai_threshold_pct, req.due_date, req.attachment_name, "Brief attachment"))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Assignment created with {req.ai_threshold_pct}% AI Threshold limit!"}

@app.get("/api/teacher/submissions")
def get_teacher_all_submissions(assignment_id: Optional[int] = None, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    """
    Dedicated Submitted Assignments view endpoint for Teachers (and HOD/Admin).
    Lists all student submissions for courses assigned to the teacher.
    """
    conn = database.get_db()
    cursor = conn.cursor()

    query = """
        SELECT s.*, u.full_name as student_name, u.identifier as student_roll_no, u.email as student_email,
               a.title as assignment_title, a.max_marks, a.ai_threshold_pct, a.due_date,
               c.id as course_id, c.code as course_code, c.title as course_title
        FROM submissions s
        JOIN users u ON s.student_id = u.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE 1=1
    """
    params = []
    if user["role"] == "teacher":
        query += " AND c.teacher_id = ?"
        params.append(user["id"])
    if assignment_id is not None:
        query += " AND a.id = ?"
        params.append(assignment_id)

    query += " ORDER BY s.submission_date DESC"
    cursor.execute(query, tuple(params))
    submissions = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return submissions


@app.get("/api/submissions/{submission_id}/download")
def download_submission_file(submission_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin", "student", "cr"]))):
    """Allows authorized teachers/HOD/admin (or owning student) to download the submitted file or text extract."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT s.*, c.teacher_id
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE s.id = ?
    """, (submission_id,))
    sub = cursor.fetchone()
    conn.close()

    if not sub:
        raise HTTPException(status_code=404, detail="Submission not found.")

    if user["role"] in ["student", "cr"] and sub["student_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Access Denied: You can only download your own submissions.")
    if user["role"] == "teacher" and sub["teacher_id"] != user["id"]:
        raise HTTPException(status_code=403, detail="Access Denied: Submission belongs to another instructor's course.")

    file_rel = sub["file_path"] or ""
    if file_rel:
        persisted = cache_storage.load_file_bytes(file_rel)
        if persisted:
            return Response(
                content=persisted["data"],
                media_type=persisted["content_type"] or "application/octet-stream",
                headers={"Content-Disposition": f'attachment; filename="{sub["file_name"] or persisted["filename"]}"'}
            )
    abs_path = os.path.join(BASE_DIR, file_rel) if file_rel else ""
    if abs_path and os.path.isfile(abs_path):
        return FileResponse(abs_path, filename=sub["file_name"] or "submission")

    fallback_text = sub["content"] or "No text preview stored."
    safe_name = (sub["file_name"] or f"submission_{submission_id}.txt").rsplit(".", 1)[0] + "_extract.txt"
    return Response(
        content=fallback_text.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'}
    )


@app.get("/api/assignments/{assignment_id}/submissions")
def get_assignment_submissions(assignment_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT s.*, u.full_name as student_name, u.identifier as student_roll_no, u.email as student_email,
               a.title as assignment_title, a.max_marks, a.ai_threshold_pct, c.code as course_code, c.teacher_id
        FROM submissions s
        JOIN users u ON s.student_id = u.id
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE s.assignment_id = ?
        ORDER BY s.submission_date DESC
    """, (assignment_id,))

    submissions = [dict(row) for row in cursor.fetchall()]
    if user["role"] == "teacher":
        submissions = [s for s in submissions if s["teacher_id"] == user["id"]]
    conn.close()
    return submissions

@app.post("/api/submissions/{submission_id}/grade")
def grade_submission(submission_id: int, req: GradeSubmissionRequest, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT s.id, c.teacher_id
        FROM submissions s
        JOIN assignments a ON s.assignment_id = a.id
        JOIN courses c ON a.course_id = c.id
        WHERE s.id = ?
    """, (submission_id,))
    sub = cursor.fetchone()
    if not sub:
        conn.close()
        raise HTTPException(status_code=404, detail="Submission not found.")
    if user["role"] == "teacher" and sub["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Access Denied: You can only grade submissions for your assigned courses.")

    cursor.execute("""
        UPDATE submissions
        SET marks = ?, feedback = ?, status = 'Graded', graded_by = ?
        WHERE id = ?
    """, (req.marks, req.feedback, user["id"], submission_id))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Grade of {req.marks} and feedback recorded successfully!"}

# -------------------------------------------------------------
# 9. CLASS REPRESENTATIVE (CR) GOVERNANCE
# -------------------------------------------------------------
@app.get("/api/sections/students")
def get_section_students(
    course_id: Optional[int] = None,
    section: Optional[str] = None,
    user: dict = Depends(require_role(["teacher", "hod", "admin"]))
):
    conn = database.get_db()
    cursor = conn.cursor()
    sec_filter = section.strip() if section and section.strip() not in ("", "All", "CS-5A") else None

    if course_id is not None:
        query = """
            SELECT DISTINCT u.id, u.identifier, u.full_name, u.email, u.role, u.is_cr,
                   u.section, u.semester, u.phone, c.code AS course_code, c.title AS course_title
            FROM enrollments e
            JOIN users u ON e.student_id = u.id
            JOIN courses c ON e.course_id = c.id
            WHERE u.role IN ('student', 'cr') AND e.course_id = ?
        """
        params: List[Any] = [course_id]
        if sec_filter:
            query += " AND UPPER(u.section) = UPPER(?)"
            params.append(sec_filter)
        query += " ORDER BY u.semester ASC, u.section ASC, u.full_name ASC"
        cursor.execute(query, tuple(params))
    elif user["role"] == "teacher":
        query = """
            SELECT DISTINCT u.id, u.identifier, u.full_name, u.email, u.role, u.is_cr,
                   u.section, u.semester, u.phone, c.code AS course_code, c.title AS course_title
            FROM enrollments e
            JOIN users u ON e.student_id = u.id
            JOIN courses c ON e.course_id = c.id
            WHERE u.role IN ('student', 'cr') AND c.teacher_id = ?
        """
        params = [user["id"]]
        if sec_filter:
            query += " AND UPPER(u.section) = UPPER(?)"
            params.append(sec_filter)
        query += " ORDER BY u.semester ASC, u.section ASC, u.full_name ASC"
        cursor.execute(query, tuple(params))
    else:
        query = """
            SELECT id, identifier, full_name, email, role, is_cr, section, semester, phone,
                   '' AS course_code, '' AS course_title
            FROM users
            WHERE role IN ('student', 'cr')
        """
        params = []
        if sec_filter:
            query += " AND UPPER(section) = UPPER(?)"
            params.append(sec_filter)
        query += " ORDER BY semester ASC, section ASC, full_name ASC"
        cursor.execute(query, tuple(params))

    students = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return students

@app.post("/api/cr/toggle")
def toggle_cr(req: ToggleCRRequest, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()

    new_is_cr = 1 if req.is_cr else 0
    new_role = "cr" if req.is_cr else "student"

    cursor.execute("""
        UPDATE users
        SET is_cr = ?, role = ?
        WHERE id = ?
    """, (new_is_cr, new_role, req.student_id))

    conn.commit()
    conn.close()

    action = "appointed as Class Representative (CR)" if req.is_cr else "reverted to regular student status"
    return {"success": True, "message": f"Student has been {action} successfully."}

# -------------------------------------------------------------
# 10. ANNOUNCEMENTS (CR, TEACHER, HOD, ADMIN)
# -------------------------------------------------------------
@app.get("/api/announcements")
def get_announcements(user: dict = Depends(get_current_user)):
    cached = cache_storage.cache_get("announcements:all")
    if cached is not None:
        return cached
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT an.*, u.full_name as author_name, c.code as course_code, c.title as course_title
        FROM announcements an
        JOIN users u ON an.author_id = u.id
        LEFT JOIN courses c ON an.course_id = c.id
        ORDER BY an.created_at DESC
    """)
    announcements = [dict(row) for row in cursor.fetchall()]
    conn.close()
    cache_storage.cache_set("announcements:all", announcements, ttl=60)
    return announcements

@app.post("/api/announcements")
def create_announcement(req: CreateAnnouncementRequest, user: dict = Depends(get_current_user)):
    # Regular students CANNOT post announcements
    if user["role"] == "student" and not user.get("is_cr"):
        raise HTTPException(status_code=403, detail="Unauthorized: Regular students cannot post announcements. CRs, faculty, and administrators only.")

    author_role = "cr" if user.get("is_cr") else user["role"]

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO announcements (course_id, author_id, author_role, title, content, target_scope)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.course_id, user["id"], author_role, req.title, req.content, req.target_scope))

    conn.commit()
    conn.close()
    cache_storage.cache_delete("announcements:all")
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Announcement published successfully to Slate portal!"}

# -------------------------------------------------------------
# 11. COMPLAINTS (DIRECT TO HOD - STRICT PRIVACY RBAC)
# -------------------------------------------------------------
@app.get("/api/complaints")
def get_complaints(user: dict = Depends(get_current_user)):
    """
    Strictly isolates complaints access:
    - HOD: Views all departmental student complaints (confidential inbox).
    - Student/CR: Views ONLY their own submitted grievances.
    - Admin, Teacher, or any other role: Strictly 403 Forbidden.
    """
    conn = database.get_db()
    cursor = conn.cursor()
    role = user["role"]

    if role == "hod":
        cursor.execute("""
            SELECT c.*, u.full_name as student_name, u.identifier as roll_no, u.section
            FROM complaints c
            JOIN users u ON c.student_id = u.id
            ORDER BY c.created_at DESC
        """)
    elif role in ["student", "cr"] or user.get("is_cr") == 1:
        cursor.execute("""
            SELECT c.*, u.full_name as student_name, u.identifier as roll_no
            FROM complaints c
            JOIN users u ON c.student_id = u.id
            WHERE c.student_id = ?
            ORDER BY c.created_at DESC
        """, (user["id"],))
    else:
        conn.close()
        raise HTTPException(
            status_code=403,
            detail="Access Denied: Student complaints are strictly confidential and accessible only to the Head of Department (HOD)."
        )

    complaints = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return complaints


@app.get("/api/hod/complaints")
def get_hod_complaints_inbox(user: dict = Depends(require_role(["hod"]))):
    """
    Dedicated HOD-only Complaint Inbox.
    Admins, teachers, students, and all other roles are strictly forbidden (HTTP 403).
    """
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT c.*, u.full_name as student_name, u.identifier as roll_no, u.section
        FROM complaints c
        JOIN users u ON c.student_id = u.id
        ORDER BY CASE WHEN c.status = 'Pending' THEN 1 WHEN c.status = 'Under Investigation' THEN 2 ELSE 3 END, c.created_at DESC
    """)
    complaints = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return complaints


@app.post("/api/complaints")
def create_complaint(req: CreateComplaintRequest, user: dict = Depends(require_role(["student", "cr"]))):
    """Only Students (and student CRs) may lodge complaints to HOD. HOD/Admin/Teacher cannot submit."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO complaints (student_id, category, subject, description, is_confidential, status)
        VALUES (?, ?, ?, ?, ?, 'Pending')
    """, (user["id"], req.category, req.subject, req.description, 1 if req.is_confidential else 0))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Your grievance has been transmitted directly to Dr. M. Haris (HOD Computer Science)."}


@app.post("/api/complaints/{complaint_id}/respond")
def respond_complaint(complaint_id: int, req: ResolveComplaintRequest, user: dict = Depends(require_role(["hod"]))):
    """Strictly only HOD may review and respond to student complaints."""
    conn = database.get_db()
    cursor = conn.cursor()
    resolved_at = datetime.now().strftime("%Y-%m-%d %H:%M") if req.status in ["Resolved", "Dismissed"] else None

    cursor.execute("""
        UPDATE complaints
        SET status = ?, hod_remarks = ?, resolved_at = ?
        WHERE id = ?
    """, (req.status, req.hod_remarks, resolved_at, complaint_id))

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Grievance status updated to '{req.status}' with HOD official remarks recorded."}

# -------------------------------------------------------------
# 12. OFFICIAL TRANSCRIPT & FEE VOUCHERS
# -------------------------------------------------------------
_GRADE_POINTS_MAP = {
    "A": 4.0, "A-": 3.7, "B+": 3.3, "B": 3.0, "B-": 2.7,
    "C+": 2.3, "C": 2.0, "C-": 1.7, "D": 1.0, "F": 0.0,
}


@app.get("/api/student/transcript")
def get_transcript(user: dict = Depends(require_role(["student", "cr"]))):
    student_id = user["id"]
    conn = database.get_db()
    cursor = conn.cursor()

    dept = user.get("department") or "Department of Intelligent Systems"
    degree_title = f"BS {dept}" if not str(dept).upper().startswith("BS") else dept
    issue_date = datetime.now().strftime("%Y-%m-%d")

    cursor.execute("""
        SELECT t.*, u.full_name, u.identifier, u.department, u.section, u.semester
        FROM transcripts t
        JOIN users u ON t.student_id = u.id
        WHERE t.student_id = ?
        ORDER BY t.id ASC
    """, (student_id,))
    rows = [dict(r) for r in cursor.fetchall()]

    if rows:
        records = []
        total_credits = 0
        weighted_gpa = 0.0
        for r in rows:
            raw_courses = json.loads(r.get("courses_json") or "[]")
            norm_courses = []
            for c in raw_courses:
                g = str(c.get("grade") or "B+")
                pts = float(c.get("points") if c.get("points") is not None else _GRADE_POINTS_MAP.get(g, 3.3))
                norm_courses.append({
                    "code": c.get("code", ""),
                    "title": c.get("title", ""),
                    "credits": int(c.get("credits") or c.get("credit_hours") or 3),
                    "grade": g,
                    "points": round(pts, 2),
                })
            sem_credits = int(r.get("credits_earned") or sum(x["credits"] for x in norm_courses) or 0)
            sem_gpa = float(r.get("gpa") or 0)
            records.append({
                "semester_name": r["semester_name"],
                "semester": r["semester_name"],
                "gpa": round(sem_gpa, 2),
                "credits": sem_credits,
                "courses": norm_courses,
            })
            total_credits += sem_credits
            weighted_gpa += sem_gpa * sem_credits
        cgpa = round(weighted_gpa / total_credits, 2) if total_credits > 0 else 3.50
        conn.close()
        return {
            "full_name": user["full_name"],
            "identifier": user["identifier"],
            "department": dept,
            "degree_title": degree_title,
            "section": user.get("section", "A"),
            "semester": user.get("semester", 5),
            "cgpa": cgpa,
            "completed_credits": total_credits,
            "total_credits": total_credits,
            "issue_date": issue_date,
            "records": records,
        }

    # Check published semester results first, then fall back to enrollments
    cursor.execute("""
        SELECT sr.semester, sr.academic_year, sr.letter_grade, sr.gpa_points,
               c.code, c.title, c.credit_hours
        FROM student_results sr
        JOIN courses c ON sr.course_id = c.id
        WHERE sr.student_id = ?
        ORDER BY sr.semester ASC, c.code ASC
    """, (student_id,))
    res_rows = [dict(r) for r in cursor.fetchall()]

    if res_rows:
        conn.close()
        grouped = {}
        for r in res_rows:
            sem_num = r.get("semester") or user.get("semester", 5)
            yr = r.get("academic_year") or "2026"
            key = f"Semester {sem_num} ({yr})"
            grouped.setdefault(key, []).append({
                "code": r["code"],
                "title": r["title"],
                "credits": int(r.get("credit_hours") or 3),
                "grade": r.get("letter_grade") or "B",
                "points": round(float(r.get("gpa_points") if r.get("gpa_points") is not None else _GRADE_POINTS_MAP.get(str(r.get("letter_grade")), 3.0)), 2),
            })
        records = []
        total_credits = 0
        weighted_pts = 0.0
        for sem_name, clist in grouped.items():
            sc = sum(c["credits"] for c in clist)
            sgpa = round(sum(c["points"] * c["credits"] for c in clist) / sc, 2) if sc else 0.0
            records.append({"semester_name": sem_name, "semester": sem_name, "gpa": sgpa, "credits": sc, "courses": clist})
            total_credits += sc
            weighted_pts += sgpa * sc
        cgpa = round(weighted_pts / total_credits, 2) if total_credits else 0.0
        return {
            "full_name": user["full_name"],
            "identifier": user["identifier"],
            "department": dept,
            "degree_title": degree_title,
            "section": user.get("section", "A"),
            "semester": user.get("semester", 5),
            "cgpa": cgpa,
            "completed_credits": total_credits,
            "total_credits": total_credits,
            "issue_date": issue_date,
            "records": records,
        }

    # Dynamically compute transcript from enrolled courses
    cursor.execute("""
        SELECT c.code, c.title, c.credit_hours, e.total_marks, e.grade
        FROM enrollments e
        JOIN courses c ON e.course_id = c.id
        WHERE e.student_id = ?
        ORDER BY c.code ASC
    """, (student_id,))
    enr_rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    courses_list = []
    credits_earned = 0
    weighted_pts = 0.0
    for c in enr_rows:
        ch = int(c.get("credit_hours") or 3)
        g = c.get("grade") or "In Progress"
        pts = _GRADE_POINTS_MAP.get(str(g), 3.3)
        courses_list.append({
            "code": c["code"],
            "title": c["title"],
            "credits": ch,
            "grade": g,
            "points": round(pts, 2),
        })
        credits_earned += ch
        weighted_pts += pts * ch

    computed_gpa = round(weighted_pts / credits_earned, 2) if credits_earned > 0 else 3.45
    sem_label = f"Semester {user.get('semester', 5)} (Current)"
    return {
        "full_name": user["full_name"],
        "identifier": user["identifier"],
        "department": dept,
        "degree_title": degree_title,
        "section": user.get("section", "A"),
        "semester": user.get("semester", 5),
        "cgpa": computed_gpa,
        "completed_credits": credits_earned,
        "total_credits": credits_earned,
        "issue_date": issue_date,
        "records": [{
            "semester_name": sem_label,
            "semester": sem_label,
            "gpa": computed_gpa,
            "credits": credits_earned,
            "courses": courses_list,
        }],
    }

@app.get("/api/student/fee-voucher")
def get_fee_voucher(user: dict = Depends(require_role(["student", "cr"]))):
    student_id = user["id"]
    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT f.*, u.full_name, u.identifier, u.department, u.section, u.semester
        FROM fee_records f
        JOIN users u ON f.student_id = u.id
        WHERE f.student_id = ?
        ORDER BY f.id DESC LIMIT 1
    """, (student_id,))
    fee = cursor.fetchone()
    conn.close()

    if not fee:
        return {
            "full_name": user["full_name"],
            "identifier": user["identifier"],
            "department": user.get("department", "Intelligent Systems"),
            "section": user.get("section", "A"),
            "semester": user.get("semester", 5),
            "semester_label": "Fall 2026",
            "challan_no": f"INV-{user['identifier']}-2026F",
            "amount_pkr": 85000,
            "total_amount": 85000,
            "tuition_fee": 85000,
            "lab_charges": 0,
            "exam_fee": 0,
            "library_fee": 0,
            "due_date": "2026-09-15",
            "status": "Paid"
        }

    d = dict(fee)
    amt = d.get("amount_pkr") or 85000
    d["total_amount"] = amt
    d["tuition_fee"] = amt
    d["lab_charges"] = 0
    d["exam_fee"] = 0
    d["library_fee"] = 0
    return d

# -------------------------------------------------------------
# 13. FACULTY DIRECTORY & USER PROFILE
# -------------------------------------------------------------
@app.get("/api/teachers")
def get_teachers(user: dict = Depends(get_current_user)):
    cached = cache_storage.cache_get("teachers:directory")
    if cached is not None:
        return cached
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, identifier, full_name, email, phone, office_room, office_hours, bio, department, role
        FROM users
        WHERE role = 'teacher' OR role = 'hod'
        ORDER BY full_name ASC
    """)
    teachers = [dict(row) for row in cursor.fetchall()]

    for t in teachers:
        cursor.execute("SELECT code, title, room, semester, section FROM courses WHERE teacher_id = ?", (t["id"],))
        t["courses"] = [dict(c) for c in cursor.fetchall()]

    conn.close()
    cache_storage.cache_set("teachers:directory", teachers, ttl=300)
    return teachers


@app.get("/api/consultations")
def get_consultations(user: dict = Depends(get_current_user)):
    """Lists booked faculty office-hour consultations for the active user."""
    conn = database.get_db()
    cursor = conn.cursor()
    if user["role"] in ["teacher", "hod"]:
        cursor.execute("""
            SELECT fc.*, u.full_name as student_name, u.identifier as roll_no,
                   f.full_name as faculty_name, f.office_room
            FROM faculty_consultations fc
            JOIN users u ON fc.student_id = u.id
            JOIN users f ON fc.faculty_id = f.id
            WHERE fc.faculty_id = ?
            ORDER BY fc.slot_date ASC, fc.id DESC
        """, (user["id"],))
    else:
        cursor.execute("""
            SELECT fc.*, u.full_name as student_name, u.identifier as roll_no,
                   f.full_name as faculty_name, f.office_room
            FROM faculty_consultations fc
            JOIN users u ON fc.student_id = u.id
            JOIN users f ON fc.faculty_id = f.id
            WHERE fc.student_id = ?
            ORDER BY fc.slot_date ASC, fc.id DESC
        """, (user["id"],))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


@app.post("/api/consultations")
def book_consultation(req: BookConsultationRequest, user: dict = Depends(require_role(["student", "cr"]))):
    """Books an interactive office-hours consultation slot with a faculty member."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT full_name FROM users WHERE id = ? AND role IN ('teacher', 'hod')", (req.faculty_id,))
    fac = cursor.fetchone()
    if not fac:
        conn.close()
        raise HTTPException(status_code=404, detail="Faculty member not found.")

    cursor.execute("""
        INSERT INTO faculty_consultations (student_id, faculty_id, slot_date, slot_time, topic, status)
        VALUES (?, ?, ?, ?, ?, 'Confirmed')
    """, (user["id"], req.faculty_id, req.slot_date, req.slot_time, req.topic.strip()))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Consultation confirmed with {fac['full_name']} on {req.slot_date} ({req.slot_time})."}


@app.post("/api/fees/pay-demo")
def simulate_fee_payment(user: dict = Depends(require_role(["student", "cr"]))):
    """Simulates instant online challan payment for testing fee clearance & final admit card unlock."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, challan_no, status FROM fee_records WHERE student_id = ? ORDER BY id DESC LIMIT 1", (user["id"],))
    fee = cursor.fetchone()
    if not fee:
        conn.close()
        raise HTTPException(status_code=404, detail="Fee voucher not found.")
    if fee["status"] == "Paid":
        conn.close()
        return {"success": True, "message": f"Challan {fee['challan_no']} is already marked PAID."}

    cursor.execute("UPDATE fee_records SET status = 'Paid', paid_at = CURRENT_TIMESTAMP WHERE id = ?", (fee["id"],))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": f"Payment received! Challan {fee['challan_no']} is now PAID."}

@app.put("/api/profile")
def update_profile(req: UpdateProfileRequest, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE users
        SET phone = COALESCE(?, phone),
            office_room = COALESCE(?, office_room),
            office_hours = COALESCE(?, office_hours),
            bio = COALESCE(?, bio)
        WHERE id = ?
    """, (req.phone, req.office_room, req.office_hours, req.bio, user["id"]))
    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix(f"courses:{user['role']}:{user['id']}")
    return {"success": True, "message": "Profile updated successfully."}

@app.post("/api/profile/change-password")
def change_profile_password(req: ChangePasswordRequest, user: dict = Depends(get_current_user)):
    new_pwd = (req.new_password or "").strip()
    if len(new_pwd) < 4:
        raise HTTPException(status_code=400, detail="New password must be at least 4 characters long.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT password, password_hash FROM users WHERE id = ?", (user["id"],))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="User account not found.")

    cur_hash = hash_password(req.current_password)
    if cur_hash != row["password_hash"] and req.current_password != row["password"]:
        conn.close()
        raise HTTPException(status_code=400, detail="Current password is incorrect.")

    new_hash = hash_password(new_pwd)
    cursor.execute(
        "UPDATE users SET password = ?, password_hash = ? WHERE id = ?",
        (new_pwd, new_hash, user["id"]),
    )
    conn.commit()
    conn.close()
    return {"success": True, "message": "Password changed successfully."}

@app.get("/api/timetable")
def get_timetable(user: dict = Depends(get_current_user)):
    """Returns real timetable schedule from Neon PostgreSQL filtered by program, semester, and section (cached in Redis)."""
    role = user.get("role", "student")
    uid = user["id"]
    sem = user.get("semester") or 5
    sec = (user.get("section") or "A").strip()
    dept = (user.get("department") or "").lower()
    prog = "BSRAI" if ("bsrai" in dept or "robot" in dept) else "BSES"
    cache_key = f"timetable:v2:{role}:{uid}:{prog}:{sem}:{sec}"
    cached = cache_storage.cache_get(cache_key)
    if cached is not None:
        return cached

    conn = database.get_db()
    cursor = conn.cursor()
    if role == "teacher":
        cursor.execute("""
            SELECT day, time_slot, course_code, course_title, room, teacher_name, mode, section, semester, program_code
            FROM timetable_entries
            WHERE teacher_id = ?
            ORDER BY time_slot ASC, id ASC
        """, (uid,))
    elif role in ("student", "cr"):
        cursor.execute("""
            SELECT day, time_slot, course_code, course_title, room, teacher_name, mode, section, semester, program_code
            FROM timetable_entries
            WHERE UPPER(program_code) = UPPER(?)
              AND semester = ?
              AND (UPPER(section) = UPPER(?) OR UPPER(section) LIKE UPPER(?))
            ORDER BY time_slot ASC, id ASC
        """, (prog, sem, sec, f"%{sec}%"))
    else:
        cursor.execute("""
            SELECT day, time_slot, course_code, course_title, room, teacher_name, mode, section, semester, program_code
            FROM timetable_entries
            ORDER BY semester ASC, time_slot ASC, id ASC
            LIMIT 150
        """)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    days_order = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    by_day = {d: [] for d in days_order}
    for r in rows:
        d = r["day"]
        if d not in by_day:
            by_day[d] = []
        by_day[d].append({
            "time": r["time_slot"],
            "code": r["course_code"],
            "course": f"{r['course_title']} ({r['semester']} {r['section']})",
            "room": r["room"],
            "instructor": r["teacher_name"],
            "type": r["mode"] or "In-Person",
        })

    schedule = [{"day": d, "slots": by_day[d]} for d in days_order if by_day[d]]
    cache_storage.cache_set(cache_key, schedule, ttl=300)
    return schedule


@app.get("/api/timetable/pdf")
def download_timetable_pdf(user: dict = Depends(get_current_user)):
    """Downloads the official Fall 2026 Timetable PDF stored in Neon/Redis."""
    persisted = cache_storage.load_file_bytes("timetable_fall_2026_pdf")
    if not persisted:
        raise HTTPException(status_code=404, detail="Timetable PDF has not been uploaded yet.")
    return Response(
        content=persisted["data"],
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{persisted["filename"]}"'}
    )


# -------------------------------------------------------------
# 15. SCHEDULED ONLINE QUIZZES & ANTI-CHEAT PROCTORING
# -------------------------------------------------------------
APP_DEFAULT_TZ = timezone(timedelta(hours=5))  # Pakistan Standard Time (UTC+5)


def _quiz_utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_quiz_dt(dt_str: str, default_tz: timezone = APP_DEFAULT_TZ) -> datetime:
    """Parse a quiz timestamp and return a timezone-aware UTC datetime."""
    s = (dt_str or "").strip()
    if not s:
        raise ValueError("Empty datetime string")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    # Normalize space separator if present
    if " " in s and "T" not in s:
        s = s.replace(" ", "T", 1)
    # Pad HH:MM to HH:MM:00 when no seconds are present (e.g. '2026-12-18T20:27')
    if len(s) == 16:
        s += ":00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=default_tz)
    return dt.astimezone(timezone.utc)


def _parse_quiz_dt_preserve_tz(dt_str: str, default_tz: timezone = APP_DEFAULT_TZ) -> datetime:
    """Parse a quiz timestamp preserving its explicit or default timezone."""
    s = (dt_str or "").strip()
    if not s:
        raise ValueError("Empty datetime string")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    if " " in s and "T" not in s:
        s = s.replace(" ", "T", 1)
    if len(s) == 16:
        s += ":00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=default_tz)
    return dt


def _to_quiz_db_ts(dt: datetime) -> str:
    """Store naive timestamp in APP_DEFAULT_TZ (UTC+5) so Postgres TIMESTAMP never drops offsets."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=APP_DEFAULT_TZ)
    return dt.astimezone(APP_DEFAULT_TZ).strftime("%Y-%m-%d %H:%M:%S")


def _format_quiz_dt_for_api(dt_str: str) -> str:
    """Return an ISO-8601 string with timezone offset so clients render in local time."""
    try:
        dt = _parse_quiz_dt_preserve_tz(str(dt_str))
        return dt.isoformat()
    except Exception:
        return str(dt_str).replace(" ", "T")[:16]


def _auto_score_mcqs(questions: List[Dict[str, Any]], answers: Dict[str, Any]) -> Optional[float]:
    mcq_qs = [q for q in questions if q.get("type", "mcq") == "mcq"]
    if not mcq_qs:
        return None
    earned = 0.0
    for idx, q in enumerate(questions):
        if q.get("type", "mcq") != "mcq":
            continue
        qid = str(q.get("id", idx))
        chosen = answers.get(qid)
        if chosen is not None and str(chosen) == str(q.get("correct_index")):
            earned += float(q.get("points", 1) or 1)
    return round(earned, 2)


@app.get("/api/quizzes")
def list_quizzes(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    role = user.get("role", "student")
    now = _quiz_utc_now()

    if role in ("student", "cr"):
        cursor.execute("""
            SELECT q.id, q.course_id, q.teacher_id, q.title, q.instructions, q.quiz_type,
                   q.attachment_filename, q.start_time, q.end_time, q.duration_minutes,
                   q.total_marks, q.max_violations, q.created_at,
                   c.code AS course_code, c.title AS course_title,
                   u.full_name AS teacher_name,
                   qa.id AS attempt_id, qa.status AS attempt_status, qa.score AS attempt_score,
                   qa.violation_count, qa.started_at AS attempt_started_at,
                   qa.expires_at AS attempt_expires_at, qa.submitted_at AS attempt_submitted_at,
                   qa.feedback AS attempt_feedback
            FROM quizzes q
            JOIN courses c ON q.course_id = c.id
            JOIN enrollments e ON e.course_id = c.id AND e.student_id = ?
            LEFT JOIN users u ON q.teacher_id = u.id
            LEFT JOIN quiz_attempts qa ON qa.quiz_id = q.id AND qa.student_id = ?
            ORDER BY q.start_time DESC, q.id DESC
        """, (user["id"], user["id"]))
    elif role == "teacher":
        cursor.execute("""
            SELECT q.*, c.code AS course_code, c.title AS course_title,
                   u.full_name AS teacher_name,
                   (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) AS attempt_count
            FROM quizzes q
            JOIN courses c ON q.course_id = c.id
            LEFT JOIN users u ON q.teacher_id = u.id
            WHERE q.teacher_id = ? OR c.teacher_id = ?
            ORDER BY q.start_time DESC, q.id DESC
        """, (user["id"], user["id"]))
    else:
        cursor.execute("""
            SELECT q.*, c.code AS course_code, c.title AS course_title,
                   u.full_name AS teacher_name,
                   (SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.quiz_id = q.id) AS attempt_count
            FROM quizzes q
            JOIN courses c ON q.course_id = c.id
            LEFT JOIN users u ON q.teacher_id = u.id
            ORDER BY q.start_time DESC, q.id DESC
        """)

    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    for r in rows:
        try:
            st = _parse_quiz_dt(str(r["start_time"]))
            en = _parse_quiz_dt(str(r["end_time"]))
            if now < st:
                r["window_status"] = "upcoming"
            elif now <= en:
                r["window_status"] = "active"
            else:
                r["window_status"] = "closed"
        except Exception:
            r["window_status"] = "active"
        r["start_time"] = _format_quiz_dt_for_api(str(r["start_time"]))
        r["end_time"] = _format_quiz_dt_for_api(str(r["end_time"]))
    return rows


def _normalize_quiz_options(raw_json: Optional[str], quiz_type: str) -> Dict[str, Any]:
    defaults = {
        "allow_mcq": quiz_type in ("mcq", "mixed"),
        "allow_short_answer": quiz_type in ("short_answer", "mixed"),
        "allow_file_upload": quiz_type in ("file", "mixed"),
        "require_file_upload": quiz_type == "file",
        "shuffle_questions": False,
        "show_instant_result": quiz_type == "mcq",
        "allow_question_paper_download": True,
    }
    try:
        parsed = json.loads(raw_json or "{}")
        if isinstance(parsed, dict):
            for k in defaults:
                if k in parsed:
                    defaults[k] = bool(parsed[k])
    except Exception:
        pass
    if not defaults["allow_file_upload"]:
        defaults["require_file_upload"] = False
    return defaults


@app.post("/api/quizzes")
async def create_quiz(
    course_id: int = Form(...),
    title: str = Form(...),
    instructions: str = Form(""),
    quiz_type: str = Form("mcq"),
    start_time: str = Form(...),
    end_time: str = Form(...),
    tz_offset_minutes: Optional[int] = Form(None),
    duration_minutes: int = Form(20),
    total_marks: float = Form(10.0),
    max_violations: int = Form(3),
    questions_json: str = Form("[]"),
    options_json: str = Form("{}"),
    file: Optional[UploadFile] = File(None),
    user: dict = Depends(require_role(["teacher", "hod", "admin"]))
):
    client_tz = timezone(timedelta(minutes=int(tz_offset_minutes))) if tz_offset_minutes is not None else APP_DEFAULT_TZ
    try:
        st_dt = _parse_quiz_dt_preserve_tz(start_time, default_tz=client_tz)
        en_dt = _parse_quiz_dt_preserve_tz(end_time, default_tz=client_tz)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid start or end date/time format.")
    if en_dt <= st_dt:
        raise HTTPException(status_code=400, detail="End time must be after start time.")
    if duration_minutes < 1 or duration_minutes > 300:
        raise HTTPException(status_code=400, detail="Duration must be between 1 and 300 minutes.")

    try:
        parsed_qs = json.loads(questions_json or "[]")
        if not isinstance(parsed_qs, list):
            parsed_qs = []
    except Exception:
        parsed_qs = []

    opts = _normalize_quiz_options(options_json, quiz_type)
    if not opts["allow_mcq"]:
        parsed_qs = [q for q in parsed_qs if q.get("type", "mcq") != "mcq"]
    if not opts["allow_short_answer"]:
        parsed_qs = [q for q in parsed_qs if q.get("type", "mcq") != "short_answer"]

    if not parsed_qs and not opts["allow_file_upload"] and not (file and file.filename):
        raise HTTPException(status_code=400, detail="Add at least one question, enable Student File Upload, or attach a question paper.")

    conn = database.get_db()
    cursor = conn.cursor()

    cursor.execute("SELECT id, teacher_id FROM courses WHERE id = ?", (course_id,))
    course_row = cursor.fetchone()
    if not course_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course_row["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only schedule quizzes for your own courses.")

    attachment_file = None
    attachment_filename = None
    if file and file.filename:
        raw_bytes = await file.read()
        if len(raw_bytes) > 15 * 1024 * 1024:
            conn.close()
            raise HTTPException(status_code=413, detail="Quiz attachment exceeds 15 MB limit.")
        attachment_filename = os.path.basename(file.filename)
        attachment_file = f"quiz_prompt_{uuid.uuid4().hex[:8]}_{attachment_filename}"
        cache_storage.save_file_bytes(
            attachment_file,
            attachment_filename,
            file.content_type or "application/octet-stream",
            raw_bytes,
            db_conn=conn,
        )

    cursor.execute("""
        INSERT INTO quizzes (
            course_id, teacher_id, title, instructions, quiz_type, questions_json,
            attachment_file, attachment_filename, start_time, end_time,
            duration_minutes, total_marks, max_violations, options_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        course_id, user["id"], title.strip(), instructions.strip(), quiz_type,
        json.dumps(parsed_qs), attachment_file, attachment_filename,
        _to_quiz_db_ts(st_dt), _to_quiz_db_ts(en_dt),
        duration_minutes, total_marks, max(1, min(10, max_violations)), json.dumps(opts)
    ))
    quiz_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "quiz_id": quiz_id, "message": f"Quiz '{title.strip()}' scheduled successfully."}


@app.get("/api/quizzes/{quiz_id}/attachment")
def download_quiz_attachment(quiz_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT q.course_id, q.teacher_id, q.start_time, q.attachment_file, q.attachment_filename,
               c.teacher_id AS course_teacher_id
        FROM quizzes q
        JOIN courses c ON q.course_id = c.id
        WHERE q.id = ?
    """, (quiz_id,))
    q = cursor.fetchone()
    if not q or not q["attachment_file"]:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz attachment not found.")
    if user["role"] in ("student", "cr"):
        cursor.execute("SELECT id FROM enrollments WHERE student_id = ? AND course_id = ?", (user["id"], q["course_id"]))
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(status_code=403, detail="You are not enrolled in this course.")
        if _quiz_utc_now() < _parse_quiz_dt(str(q["start_time"])):
            conn.close()
            raise HTTPException(status_code=403, detail="Quiz question paper is locked until the scheduled start time.")
    elif user["role"] == "teacher" and q["teacher_id"] != user["id"] and q["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You do not own this quiz.")
    persisted = cache_storage.load_file_bytes(q["attachment_file"], db_conn=conn)
    conn.close()
    if not persisted:
        raise HTTPException(status_code=404, detail="Attachment bytes not found.")
    return Response(
        content=persisted["data"],
        media_type=persisted["content_type"] or "application/octet-stream",
        headers={"Content-Disposition": f'inline; filename="{q["attachment_filename"] or persisted["filename"]}"'},
    )


@app.post("/api/quizzes/{quiz_id}/start")
def start_quiz_attempt(quiz_id: int, user: dict = Depends(require_role(["student", "cr"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT q.*, c.code AS course_code, c.title AS course_title
        FROM quizzes q
        JOIN courses c ON q.course_id = c.id
        WHERE q.id = ?
    """, (quiz_id,))
    quiz = cursor.fetchone()
    if not quiz:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found.")

    cursor.execute("SELECT id FROM enrollments WHERE student_id = ? AND course_id = ?", (user["id"], quiz["course_id"]))
    if not cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=403, detail="You are not enrolled in this course.")

    now = _quiz_utc_now()
    st_dt = _parse_quiz_dt(str(quiz["start_time"]))
    en_dt = _parse_quiz_dt(str(quiz["end_time"]))

    if now < st_dt:
        conn.close()
        st_local = _parse_quiz_dt_preserve_tz(str(quiz["start_time"]))
        raise HTTPException(status_code=403, detail=f"Quiz opens at {st_local.strftime('%Y-%m-%d %H:%M')}. You cannot attempt it early.")
    if now > en_dt:
        conn.close()
        raise HTTPException(status_code=403, detail="The scheduled quiz window has ended.")

    cursor.execute("SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?", (quiz_id, user["id"]))
    attempt = cursor.fetchone()

    if attempt:
        if attempt["status"] != "in_progress":
            conn.close()
            raise HTTPException(status_code=400, detail="You have already submitted this quiz.")
        exp_dt = _parse_quiz_dt(str(attempt["expires_at"]))
        if now >= exp_dt:
            cursor.execute(
                "UPDATE quiz_attempts SET status = 'auto_submitted', submitted_at = ? WHERE id = ?",
                (_to_quiz_db_ts(now), attempt["id"])
            )
            conn.commit()
            conn.close()
            raise HTTPException(status_code=403, detail="Your allotted quiz time has expired.")
        attempt_id = attempt["id"]
        remaining_seconds = max(1, int((exp_dt - now).total_seconds()))
        violation_count = attempt["violation_count"] or 0
    else:
        exp_dt = min(now + timedelta(minutes=int(quiz["duration_minutes"])), en_dt)
        cursor.execute("""
            INSERT INTO quiz_attempts (quiz_id, student_id, started_at, expires_at, status)
            VALUES (?, ?, ?, ?, 'in_progress')
        """, (quiz_id, user["id"], _to_quiz_db_ts(now), _to_quiz_db_ts(exp_dt)))
        attempt_id = cursor.lastrowid
        conn.commit()
        remaining_seconds = max(1, int((exp_dt - now).total_seconds()))
        violation_count = 0

    conn.close()

    try:
        raw_qs = json.loads(quiz["questions_json"] or "[]")
    except Exception:
        raw_qs = []

    opts = _normalize_quiz_options(quiz.get("options_json"), quiz["quiz_type"])
    sanitized_qs = []
    for idx, q in enumerate(raw_qs):
        qt = q.get("type", "mcq")
        if qt == "mcq" and not opts["allow_mcq"]:
            continue
        if qt == "short_answer" and not opts["allow_short_answer"]:
            continue
        sanitized_qs.append({
            "id": q.get("id", idx),
            "type": qt,
            "question": q.get("question", ""),
            "options": q.get("options", []),
            "points": q.get("points", 1),
        })

    if opts["shuffle_questions"] and len(sanitized_qs) > 1:
        import random
        random.shuffle(sanitized_qs)

    return {
        "attempt_id": attempt_id,
        "quiz_id": quiz["id"],
        "course_code": quiz["course_code"],
        "course_title": quiz["course_title"],
        "title": quiz["title"],
        "instructions": quiz["instructions"],
        "quiz_type": quiz["quiz_type"],
        "options": opts,
        "questions": sanitized_qs,
        "has_attachment": bool(quiz["attachment_file"]) and opts["allow_question_paper_download"],
        "attachment_filename": quiz["attachment_filename"],
        "duration_minutes": quiz["duration_minutes"],
        "total_marks": quiz["total_marks"],
        "max_violations": quiz["max_violations"] or 3,
        "violation_count": violation_count,
        "remaining_seconds": remaining_seconds,
        "student_name": user["full_name"],
        "student_identifier": user["identifier"],
    }


@app.post("/api/quizzes/{quiz_id}/violation")
def log_quiz_violation(
    quiz_id: int,
    reason: str = Form("tab_switch"),
    answers_json: str = Form("{}"),
    user: dict = Depends(require_role(["student", "cr"]))
):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT max_violations, questions_json, quiz_type FROM quizzes WHERE id = ?", (quiz_id,))
    quiz = cursor.fetchone()
    cursor.execute("SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?", (quiz_id, user["id"]))
    attempt = cursor.fetchone()
    if not quiz or not attempt or attempt["status"] != "in_progress":
        conn.close()
        return {"violation_count": 0, "auto_submitted": False}

    try:
        logs = json.loads(attempt["violation_log_json"] or "[]")
    except Exception:
        logs = []
    logs.append({"reason": reason[:60], "at": _to_quiz_db_ts(_quiz_utc_now())})
    new_count = (attempt["violation_count"] or 0) + 1
    max_v = quiz["max_violations"] or 3
    auto_submit = new_count >= max_v

    if auto_submit:
        try:
            qs = json.loads(quiz["questions_json"] or "[]")
            ans = json.loads(answers_json or "{}")
        except Exception:
            qs, ans = [], {}
        auto_score = _auto_score_mcqs(qs, ans)
        cursor.execute("""
            UPDATE quiz_attempts
            SET violation_count = ?, violation_log_json = ?, answers_json = ?,
                score = COALESCE(?, score), status = 'auto_submitted', submitted_at = ?
            WHERE id = ?
        """, (new_count, json.dumps(logs), answers_json, auto_score, _to_quiz_db_ts(_quiz_utc_now()), attempt["id"]))
    else:
        cursor.execute("""
            UPDATE quiz_attempts SET violation_count = ?, violation_log_json = ? WHERE id = ?
        """, (new_count, json.dumps(logs), attempt["id"]))

    conn.commit()
    conn.close()
    return {"violation_count": new_count, "max_violations": max_v, "auto_submitted": auto_submit}


@app.post("/api/quizzes/{quiz_id}/submit")
async def submit_quiz_attempt(
    quiz_id: int,
    answers_json: str = Form("{}"),
    auto_submitted: bool = Form(False),
    file: Optional[UploadFile] = File(None),
    user: dict = Depends(require_role(["student", "cr"]))
):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM quizzes WHERE id = ?", (quiz_id,))
    quiz = cursor.fetchone()
    cursor.execute("SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?", (quiz_id, user["id"]))
    attempt = cursor.fetchone()

    if not quiz or not attempt:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")
    if attempt["status"] != "in_progress":
        conn.close()
        return {"success": True, "already_submitted": True, "score": attempt["score"], "status": attempt["status"], "message": "Quiz already submitted."}

    now = _quiz_utc_now()
    exp_dt = _parse_quiz_dt(str(attempt["expires_at"]))
    is_late = now > (exp_dt + timedelta(seconds=20))

    opts = _normalize_quiz_options(quiz.get("options_json"), quiz["quiz_type"])
    stored_file = attempt["stored_file"]
    file_name = attempt["file_name"]
    if file and file.filename:
        if not opts["allow_file_upload"]:
            conn.close()
            raise HTTPException(status_code=400, detail="File upload is disabled for this quiz by the instructor.")
        raw_bytes = await file.read()
        if len(raw_bytes) > 15 * 1024 * 1024:
            conn.close()
            raise HTTPException(status_code=413, detail="Submitted file exceeds 15 MB limit.")
        file_name = os.path.basename(file.filename)
        stored_file = f"quiz_sub_{quiz_id}_{user['id']}_{uuid.uuid4().hex[:6]}_{file_name}"
        cache_storage.save_file_bytes(stored_file, file_name, file.content_type or "application/octet-stream", raw_bytes, db_conn=conn)
    elif opts["allow_file_upload"] and opts["require_file_upload"] and not auto_submitted and not stored_file:
        conn.close()
        raise HTTPException(status_code=400, detail="Instructor requires a solution file upload for this quiz.")

    try:
        qs = json.loads(quiz["questions_json"] or "[]")
        ans = json.loads(answers_json or "{}")
    except Exception:
        qs, ans = [], {}

    auto_score = _auto_score_mcqs(qs, ans)
    has_manual = any(q.get("type", "mcq") != "mcq" for q in qs) or opts["allow_file_upload"] or quiz["quiz_type"] in ("file", "short_answer", "mixed")
    final_status = "auto_submitted" if (auto_submitted or is_late) else ("submitted" if has_manual else "graded")

    cursor.execute("""
        UPDATE quiz_attempts
        SET answers_json = ?, stored_file = ?, file_name = ?,
            score = ?, status = ?, submitted_at = ?
        WHERE id = ?
    """, (answers_json, stored_file, file_name, auto_score, final_status, _to_quiz_db_ts(now), attempt["id"]))
    conn.commit()
    conn.close()
    show_score = opts["show_instant_result"] and auto_score is not None and not has_manual
    return {
        "success": True,
        "score": auto_score if opts["show_instant_result"] else None,
        "total_marks": quiz["total_marks"],
        "status": final_status,
        "message": "Quiz submitted successfully!" + (f" Auto-graded MCQ score: {auto_score}/{quiz['total_marks']}" if show_score else " Sent to instructor for review."),
    }


@app.get("/api/quizzes/{quiz_id}/submissions")
def get_quiz_submissions(quiz_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT q.teacher_id, c.teacher_id AS course_teacher_id
        FROM quizzes q
        JOIN courses c ON q.course_id = c.id
        WHERE q.id = ?
    """, (quiz_id,))
    q = cursor.fetchone()
    if not q:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found.")
    if user["role"] == "teacher" and q["teacher_id"] != user["id"] and q["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only view submissions for your own quizzes.")
    cursor.execute("""
        SELECT qa.*, u.identifier AS roll_no, u.full_name AS student_name, u.section, u.semester
        FROM quiz_attempts qa
        JOIN users u ON qa.student_id = u.id
        WHERE qa.quiz_id = ?
        ORDER BY qa.submitted_at DESC NULLS LAST, qa.id DESC
    """, (quiz_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


@app.post("/api/quizzes/attempts/{attempt_id}/grade")
def grade_quiz_attempt(
    attempt_id: int,
    score: float = Form(...),
    feedback: str = Form(""),
    user: dict = Depends(require_role(["teacher", "hod", "admin"]))
):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT qa.id, q.total_marks, q.teacher_id, c.teacher_id AS course_teacher_id
        FROM quiz_attempts qa
        JOIN quizzes q ON qa.quiz_id = q.id
        JOIN courses c ON q.course_id = c.id
        WHERE qa.id = ?
    """, (attempt_id,))
    att = cursor.fetchone()
    if not att:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")
    if user["role"] == "teacher" and att["teacher_id"] != user["id"] and att["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only grade attempts for your own quizzes.")
    if score < 0 or score > float(att["total_marks"] or 100):
        conn.close()
        raise HTTPException(status_code=400, detail=f"Score must be between 0 and {att['total_marks']}.")
    cursor.execute("""
        UPDATE quiz_attempts SET score = ?, feedback = ?, status = 'graded' WHERE id = ?
    """, (score, feedback.strip(), attempt_id))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Quiz grade saved."}


@app.post("/api/quizzes/{quiz_id}/reopen")
def reopen_quiz_for_missed(
    quiz_id: int,
    end_time: str = Form(...),
    start_time: Optional[str] = Form(None),
    tz_offset_minutes: Optional[int] = Form(None),
    reset_incomplete: bool = Form(True),
    user: dict = Depends(require_role(["teacher", "hod", "admin"]))
):
    client_tz = timezone(timedelta(minutes=int(tz_offset_minutes))) if tz_offset_minutes is not None else APP_DEFAULT_TZ
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT q.id, q.title, q.course_id, q.teacher_id, q.start_time, q.end_time,
               c.teacher_id AS course_teacher_id
        FROM quizzes q
        JOIN courses c ON q.course_id = c.id
        WHERE q.id = ?
    """, (quiz_id,))
    quiz = cursor.fetchone()
    if not quiz:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz not found.")
    if user["role"] == "teacher" and quiz["teacher_id"] != user["id"] and quiz["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only reopen your own quizzes.")

    try:
        en_dt = _parse_quiz_dt_preserve_tz(end_time, default_tz=client_tz)
        st_dt = _parse_quiz_dt_preserve_tz(start_time, default_tz=client_tz) if start_time and start_time.strip() else _parse_quiz_dt_preserve_tz(str(quiz["start_time"]), default_tz=client_tz)
    except Exception:
        conn.close()
        raise HTTPException(status_code=400, detail="Invalid date/time format.")

    now_utc = _quiz_utc_now()
    if en_dt.astimezone(timezone.utc) <= now_utc:
        conn.close()
        raise HTTPException(status_code=400, detail="New closing time must be in the future.")
    if en_dt.astimezone(timezone.utc) <= st_dt.astimezone(timezone.utc):
        conn.close()
        raise HTTPException(status_code=400, detail="Closing time must be after start time.")

    cursor.execute(
        "UPDATE quizzes SET start_time = ?, end_time = ? WHERE id = ?",
        (_to_quiz_db_ts(st_dt), _to_quiz_db_ts(en_dt), quiz_id)
    )

    if reset_incomplete:
        cursor.execute(
            "DELETE FROM quiz_attempts WHERE quiz_id = ? AND status = 'in_progress'",
            (quiz_id,)
        )

    cursor.execute("""
        SELECT COUNT(*) AS cnt
        FROM enrollments e
        WHERE e.course_id = ?
          AND NOT EXISTS (
              SELECT 1 FROM quiz_attempts qa
              WHERE qa.quiz_id = ? AND qa.student_id = e.student_id AND qa.status != 'in_progress'
          )
    """, (quiz["course_id"], quiz_id))
    missed_count = cursor.fetchone()["cnt"]

    conn.commit()
    conn.close()
    return {
        "success": True,
        "missed_count": missed_count,
        "message": f"Quiz '{quiz['title']}' reopened until {en_dt.strftime('%Y-%m-%d %H:%M')}. {missed_count} student(s) who missed it can now attempt it."
    }


@app.post("/api/quizzes/attempts/{attempt_id}/reopen")
def reopen_single_quiz_attempt(attempt_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT qa.id, qa.quiz_id, qa.student_id, q.end_time, q.teacher_id, c.teacher_id AS course_teacher_id
        FROM quiz_attempts qa
        JOIN quizzes q ON qa.quiz_id = q.id
        JOIN courses c ON q.course_id = c.id
        WHERE qa.id = ?
    """, (attempt_id,))
    att = cursor.fetchone()
    if not att:
        conn.close()
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")
    if user["role"] == "teacher" and att["teacher_id"] != user["id"] and att["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only reopen attempts for your own quizzes.")

    cursor.execute("DELETE FROM quiz_attempts WHERE id = ?", (attempt_id,))
    conn.commit()
    conn.close()

    window_closed = _quiz_utc_now() > _parse_quiz_dt(str(att["end_time"]))
    msg = "Student attempt reset. " + ("Note: the quiz window is currently closed — click 'Reopen Quiz' to extend the window so they can enter." if window_closed else "The student can now retake the quiz.")
    return {"success": True, "window_closed": window_closed, "message": msg}


@app.get("/api/quizzes/attempts/{attempt_id}/file")
def download_quiz_attempt_file(attempt_id: int, user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT qa.student_id, qa.stored_file, qa.file_name, q.teacher_id, c.teacher_id AS course_teacher_id
        FROM quiz_attempts qa
        JOIN quizzes q ON qa.quiz_id = q.id
        JOIN courses c ON q.course_id = c.id
        WHERE qa.id = ?
    """, (attempt_id,))
    att = cursor.fetchone()
    if not att or not att["stored_file"]:
        conn.close()
        raise HTTPException(status_code=404, detail="Submitted quiz file not found.")
    if user["role"] in ("student", "cr") and att["student_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized.")
    if user["role"] == "teacher" and att["teacher_id"] != user["id"] and att["course_teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized.")
    persisted = cache_storage.load_file_bytes(att["stored_file"], db_conn=conn)
    conn.close()
    if not persisted:
        raise HTTPException(status_code=404, detail="File content not found.")
    return Response(
        content=persisted["data"],
        media_type=persisted["content_type"] or "application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{att["file_name"] or persisted["filename"]}"'},
    )


# -------------------------------------------------------------
# 16. WEIGHTED RESULTS UPLOAD, GRADE CALCULATION & PAPER REVIEW
# -------------------------------------------------------------
def _calculate_letter_grade_and_gpa(pct: float) -> tuple[str, float]:
    if pct >= 85.0:
        return "A", 4.0
    if pct >= 80.0:
        return "A-", 3.7
    if pct >= 75.0:
        return "B+", 3.3
    if pct >= 70.0:
        return "B", 3.0
    if pct >= 65.0:
        return "B-", 2.7
    if pct >= 61.0:
        return "C+", 2.3
    if pct >= 58.0:
        return "C", 2.0
    if pct >= 55.0:
        return "C-", 1.7
    if pct >= 50.0:
        return "D", 1.0
    return "F", 0.0


class ResultComponentItem(BaseModel):
    id: str
    name: str
    total_marks: float
    weightage: float


class StudentResultMarkItem(BaseModel):
    student_id: int
    marks: Dict[str, float]


class SaveCourseResultsRequest(BaseModel):
    academic_year: str = "2026"
    components: List[ResultComponentItem]
    student_marks: List[StudentResultMarkItem]


class PaperReviewApplyRequest(BaseModel):
    reason: str = ""
    application_text: Optional[str] = None


class PaperReviewResolveRequest(BaseModel):
    status: str
    hod_remarks: str = ""


@app.get("/api/results/course/{course_id}")
def get_course_results_sheet(course_id: int, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    """Returns the assessment weightage scheme and enrolled students' marks for a course."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, code, title, semester, credit_hours, teacher_id FROM courses WHERE id = ?", (course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only manage results for your own courses.")

    cursor.execute("SELECT components_json FROM course_grade_schemes WHERE course_id = ?", (course_id,))
    scheme_row = cursor.fetchone()
    if scheme_row:
        try:
            components = json.loads(scheme_row["components_json"] or "[]")
        except Exception:
            components = []
    else:
        components = [
            {"id": "c1", "name": "Quizzes", "total_marks": 20.0, "weightage": 15.0},
            {"id": "c2", "name": "Assignments", "total_marks": 20.0, "weightage": 15.0},
            {"id": "c3", "name": "Midterm Exam", "total_marks": 50.0, "weightage": 30.0},
            {"id": "c4", "name": "Final Exam", "total_marks": 100.0, "weightage": 40.0},
        ]

    cursor.execute("""
        SELECT u.id AS student_id, u.identifier AS roll_no, u.full_name, u.section, u.semester,
               sr.components_marks_json, sr.total_percentage, sr.letter_grade, sr.gpa_points, sr.academic_year
        FROM enrollments e
        JOIN users u ON e.student_id = u.id
        LEFT JOIN student_results sr ON sr.student_id = u.id AND sr.course_id = e.course_id
        WHERE e.course_id = ? AND u.role IN ('student', 'cr')
        ORDER BY u.section ASC, u.full_name ASC
    """, (course_id,))
    students = []
    for row in cursor.fetchall():
        r = dict(row)
        marks_map: Dict[str, float] = {}
        if r.get("components_marks_json"):
            try:
                for cm in json.loads(r["components_marks_json"]):
                    marks_map[str(cm.get("id") or cm.get("name"))] = float(cm.get("obtained", 0.0))
            except Exception:
                pass
        students.append({
            "student_id": r["student_id"],
            "roll_no": r["roll_no"],
            "full_name": r["full_name"],
            "section": r["section"],
            "semester": r["semester"],
            "marks": marks_map,
            "total_percentage": r["total_percentage"],
            "letter_grade": r["letter_grade"],
            "gpa_points": r["gpa_points"],
            "academic_year": r.get("academic_year") or "2026",
        })
    conn.close()
    return {"course": dict(course), "components": components, "students": students}


@app.post("/api/results/course/{course_id}")
def save_course_results(course_id: int, req: SaveCourseResultsRequest, user: dict = Depends(require_role(["teacher", "hod", "admin"]))):
    """Validates that component weightages sum to 100%, computes grades/GPA, and saves results."""
    if not req.components:
        raise HTTPException(status_code=400, detail="Add at least one assessment component.")

    total_weight = sum(float(c.weightage) for c in req.components)
    if abs(total_weight - 100.0) > 0.01:
        raise HTTPException(status_code=400, detail=f"Total weightage must equal 100% (currently {round(total_weight, 2)}%).")

    for c in req.components:
        if c.total_marks <= 0 or c.weightage <= 0:
            raise HTTPException(status_code=400, detail=f"Component '{c.name}' must have positive total marks and weightage.")

    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, code, title, semester, credit_hours, teacher_id FROM courses WHERE id = ?", (course_id,))
    course = cursor.fetchone()
    if not course:
        conn.close()
        raise HTTPException(status_code=404, detail="Course not found.")
    if user["role"] == "teacher" and course["teacher_id"] != user["id"]:
        conn.close()
        raise HTTPException(status_code=403, detail="Unauthorized: You can only upload results for your own courses.")

    comp_list = [c.model_dump() for c in req.components]
    cursor.execute("""
        INSERT INTO course_grade_schemes (course_id, components_json, updated_by, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (course_id) DO UPDATE SET
            components_json = EXCLUDED.components_json,
            updated_by = EXCLUDED.updated_by,
            updated_at = CURRENT_TIMESTAMP
    """, (course_id, json.dumps(comp_list), user["id"]))

    saved_count = 0
    for sm in req.student_marks:
        breakdown = []
        weighted_pct = 0.0
        for c in req.components:
            obt = float(sm.marks.get(c.id, sm.marks.get(c.name, 0.0)) or 0.0)
            if obt < 0 or obt > c.total_marks:
                conn.close()
                raise HTTPException(
                    status_code=400,
                    detail=f"Obtained marks ({obt}) for '{c.name}' must be between 0 and {c.total_marks}."
                )
            comp_pct = (obt / c.total_marks) * c.weightage
            weighted_pct += comp_pct
            breakdown.append({
                "id": c.id,
                "name": c.name,
                "obtained": round(obt, 2),
                "total": round(c.total_marks, 2),
                "weightage": round(c.weightage, 2),
                "weighted_score": round(comp_pct, 2),
            })

        total_pct = round(weighted_pct, 2)
        letter_grade, gpa_points = _calculate_letter_grade_and_gpa(total_pct)

        cursor.execute("""
            INSERT INTO student_results (
                student_id, course_id, semester, academic_year, components_marks_json,
                total_percentage, letter_grade, gpa_points, uploaded_by, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT (student_id, course_id) DO UPDATE SET
                semester = EXCLUDED.semester,
                academic_year = EXCLUDED.academic_year,
                components_marks_json = EXCLUDED.components_marks_json,
                total_percentage = EXCLUDED.total_percentage,
                letter_grade = EXCLUDED.letter_grade,
                gpa_points = EXCLUDED.gpa_points,
                uploaded_by = EXCLUDED.uploaded_by,
                updated_at = CURRENT_TIMESTAMP
        """, (
            sm.student_id, course_id, course["semester"] or 5, req.academic_year.strip() or "2026",
            json.dumps(breakdown), total_pct, letter_grade, gpa_points, user["id"]
        ))

        cursor.execute(
            "UPDATE enrollments SET grade = ? WHERE student_id = ? AND course_id = ?",
            (letter_grade, sm.student_id, course_id)
        )
        saved_count += 1

    conn.commit()
    conn.close()
    cache_storage.cache_invalidate_prefix("courses:")
    return {"success": True, "saved_count": saved_count, "message": f"Uploaded and calculated grades for {saved_count} student(s) in {course['code']}."}


@app.get("/api/results/my")
def get_my_results(
    semester: Optional[int] = None,
    academic_year: Optional[str] = None,
    user: dict = Depends(require_role(["student", "cr"]))
):
    """Returns student's current and previous semester results with SGPA/CGPA and paper review status."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT sr.*, c.code AS course_code, c.title AS course_title, c.credit_hours,
               u.full_name AS teacher_name,
               pr.id AS review_id, pr.status AS review_status, pr.hod_remarks
        FROM student_results sr
        JOIN courses c ON sr.course_id = c.id
        LEFT JOIN users u ON c.teacher_id = u.id
        LEFT JOIN paper_review_applications pr ON pr.result_id = sr.id AND pr.student_id = sr.student_id
        WHERE sr.student_id = ?
        ORDER BY sr.semester DESC, c.code ASC
    """, (user["id"],))
    all_rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    for r in all_rows:
        try:
            r["components"] = json.loads(r.get("components_marks_json") or "[]")
        except Exception:
            r["components"] = []

    available_semesters = sorted({int(r["semester"]) for r in all_rows if r.get("semester") is not None})
    available_years = sorted({str(r["academic_year"]) for r in all_rows if r.get("academic_year")}, reverse=True)

    filtered = all_rows
    if semester is not None:
        filtered = [r for r in filtered if int(r["semester"]) == int(semester)]
    if academic_year and academic_year != "All":
        filtered = [r for r in filtered if str(r.get("academic_year") or "2026") == str(academic_year)]

    def _calc_gpa(rows_list):
        tot_ch = sum(float(x.get("credit_hours") or 3) for x in rows_list)
        if not tot_ch:
            return 0.0
        pts = sum(float(x.get("gpa_points") or 0.0) * float(x.get("credit_hours") or 3) for x in rows_list)
        return round(pts / tot_ch, 2)

    return {
        "results": filtered,
        "sgpa": _calc_gpa(filtered),
        "cgpa": _calc_gpa(all_rows),
        "available_semesters": available_semesters,
        "available_years": available_years,
        "current_semester": user.get("semester") or 5,
    }


@app.post("/api/results/{result_id}/paper-review")
def submit_paper_review_application(
    result_id: int,
    req: PaperReviewApplyRequest,
    user: dict = Depends(require_role(["student", "cr"]))
):
    """Generates and forwards a formal paper review application for a result directly to the HOD."""
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT sr.*, c.code AS course_code, c.title AS course_title
        FROM student_results sr
        JOIN courses c ON sr.course_id = c.id
        WHERE sr.id = ? AND sr.student_id = ?
    """, (result_id, user["id"]))
    res_row = cursor.fetchone()
    if not res_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Result record not found.")

    cursor.execute("SELECT id, status FROM paper_review_applications WHERE result_id = ? AND student_id = ?", (result_id, user["id"]))
    existing = cursor.fetchone()
    if existing:
        conn.close()
        raise HTTPException(status_code=400, detail=f"Paper review application already submitted (Status: {existing['status']}).")

    reason = (req.reason or "").strip() or "Requesting re-evaluation and totaling verification of final exam script."
    app_text = (req.application_text or "").strip() or (
        f"To,\n"
        f"The Head of Department (HOD),\n"
        f"Department of Intelligent Systems\n\n"
        f"Subject: Formal Application for Paper Review ({res_row['course_code']} - {res_row['course_title']})\n\n"
        f"Respected Sir,\n\n"
        f"I, {user['full_name']} (Roll No: {user['identifier']}, Semester {res_row['semester']}, Section {user.get('section', 'A')}), "
        f"respectfully request a formal review and re-checking of my examination paper for {res_row['course_code']} ({res_row['course_title']}). "
        f"My recorded score is {res_row['total_percentage']}% (Grade: {res_row['letter_grade']}).\n\n"
        f"Reason for Review: {reason}\n\n"
        f"I kindly request your office to forward my script for re-evaluation. Thank you.\n\n"
        f"Yours obediently,\n"
        f"{user['full_name']} ({user['identifier']})"
    )

    cursor.execute("""
        INSERT INTO paper_review_applications (
            student_id, result_id, course_id, semester, application_text, reason, status
        )
        VALUES (?, ?, ?, ?, ?, ?, 'Pending HOD Review')
    """, (user["id"], result_id, res_row["course_id"], res_row["semester"], app_text, reason))
    review_id = cursor.lastrowid

    # Also forward to HOD Inbox (complaints table) for unified HOD visibility
    cursor.execute("""
        INSERT INTO complaints (student_id, category, subject, description, status)
        VALUES (?, 'Paper Review Application', ?, ?, 'Pending HOD Review')
    """, (user["id"], f"Paper Review: {res_row['course_code']} ({res_row['letter_grade']} / {res_row['total_percentage']}%)", app_text))

    conn.commit()
    conn.close()
    return {"success": True, "review_id": review_id, "application_text": app_text, "message": "Paper review application generated and forwarded to the HOD."}


@app.get("/api/results/paper-reviews")
def list_paper_review_applications(user: dict = Depends(get_current_user)):
    conn = database.get_db()
    cursor = conn.cursor()
    if user["role"] in ("hod", "admin"):
        cursor.execute("""
            SELECT pr.*, u.identifier AS roll_no, u.full_name AS student_name, u.section,
                   c.code AS course_code, c.title AS course_title,
                   sr.total_percentage, sr.letter_grade
            FROM paper_review_applications pr
            JOIN users u ON pr.student_id = u.id
            JOIN courses c ON pr.course_id = c.id
            JOIN student_results sr ON pr.result_id = sr.id
            ORDER BY pr.created_at DESC, pr.id DESC
        """)
    else:
        cursor.execute("""
            SELECT pr.*, c.code AS course_code, c.title AS course_title,
                   sr.total_percentage, sr.letter_grade
            FROM paper_review_applications pr
            JOIN courses c ON pr.course_id = c.id
            JOIN student_results sr ON pr.result_id = sr.id
            WHERE pr.student_id = ?
            ORDER BY pr.created_at DESC, pr.id DESC
        """, (user["id"],))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows


@app.post("/api/results/paper-reviews/{review_id}/resolve")
def resolve_paper_review_application(
    review_id: int,
    req: PaperReviewResolveRequest,
    user: dict = Depends(require_role(["hod", "admin"]))
):
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE paper_review_applications
        SET status = ?, hod_remarks = ?, reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ?
    """, (req.status.strip() or "Approved", req.hod_remarks.strip(), review_id))
    conn.commit()
    conn.close()
    return {"success": True, "message": f"Paper review application marked as '{req.status}'."}
