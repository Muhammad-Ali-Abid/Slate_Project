"""
Automated Integration and Verification Test Suite for Slate (Update 2).
Tests all requirements specified in update2.txt, update1.txt, and idea.md:
1. Slate Portal Branding & Database setup (strictly Slate)
2. Authentication (Login, Sign-Up, Session token, Logout) & Backend RBAC
3. Online Virtual Classroom & Full-Screen support
4. File-Based Document AI Detection (PDF/DOCX/TXT extraction, classification, threshold enforcement)
5. Semester Course Enrollment (Admin activation/closure, tooltip enforcement, course issuance, enrollment)
6. Admit Card Management & Fee Rules (Midterm fee exemption, Final-term fee requirement)
7. HOD Eligibility Overrides with Mandatory Audit Trail
8. Preserved Features (Modules, Transcripts)
9. Strict Branding & Live Session Fullscreen Verification
10. End-to-End PDF Upload AI Detection Pipeline (HTTP Multipart)
11. Strict Privacy RBAC for HOD Complaint Portal (Student-only submission, HOD-only inbox)
12. Subject-Wise Attendance & Attendance-Based Admit Card PDF Filtering
"""
import io
import os
import sys
import json
import pypdf
from fastapi import HTTPException
from fastapi.testclient import TestClient
import database
from ai_engine import extract_text_from_file, analyze_text_for_ai, create_sample_files
import app as main_app

def run_tests():
    print("==================================================================")
    print("       RUNNING SLATE LMS SYSTEM INTEGRATION TEST SUITE           ")
    print("==================================================================")

    # -------------------------------------------------------------
    # Test 1: Clean Database Setup & Slate Data
    # -------------------------------------------------------------
    print("\n>>> 1. Initializing clean Slate LMS database...")
    database.init_db()
    conn = database.get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) as cnt FROM users")
    user_cnt = cursor.fetchone()["cnt"]
    cursor.execute("SELECT COUNT(*) as cnt FROM courses")
    course_cnt = cursor.fetchone()["cnt"]
    conn.close()
    print(f"    Verified: {user_cnt} users and {course_cnt} courses initialized.")
    assert user_cnt >= 8
    assert course_cnt >= 5

    # -------------------------------------------------------------
    # Test 2: Authentication & Centralized RBAC
    # -------------------------------------------------------------
    print("\n>>> 2. Testing Authentication (Login, Sign-Up, RBAC)...")
    
    # 2.1 Valid Login
    login_res = main_app.login(main_app.LoginRequest(identifier="FA22-BCS-042", password="student123"))
    assert login_res["success"] == True
    token = login_res["token"]
    student_user = login_res["user"]
    print(f"    Login successful for: {student_user['full_name']} (Token: {token[:8]}...)")

    # 2.2 Invalid Login (Should raise 401)
    failed_login = False
    try:
        main_app.login(main_app.LoginRequest(identifier="FA22-BCS-042", password="wrong_password"))
    except HTTPException as e:
        failed_login = True
        assert e.status_code == 401
    assert failed_login, "Invalid login must be rejected with 401"
    print("    Invalid login correctly rejected with 401.")

    # 2.3 Sign-Up New Student
    signup_res = main_app.signup(main_app.SignupRequest(
        identifier="FA23-BCS-999",
        email="fa23-bcs-999@student.slate.edu.pk",
        password="newpassword123",
        full_name="Hamza Tariq",
        role="student",
        department="Computer Science & IT",
        section="CS-3A"
    ))
    assert signup_res["success"] == True
    print(f"    Sign-up successful for new user: {signup_res['user']['full_name']} ({signup_res['user']['identifier']})")

    # 2.4 RBAC enforcement: Student attempting admin route must be 403 Forbidden
    checker = main_app.require_role(["admin"])
    forbidden = False
    try:
        checker(user=student_user)
    except HTTPException as e:
        forbidden = True
        assert e.status_code == 403
    assert forbidden, "Student must be forbidden from admin resources!"
    print("    Centralized RBAC correctly rejected unauthorized student from admin resources.")

    # -------------------------------------------------------------
    # Test 3: Online Virtual Classroom & Universal Monitoring (Section 2)
    # -------------------------------------------------------------
    print("\n>>> 3. Testing Online Virtual Classroom & Universal Monitoring...")
    teacher_user = main_app.switch_role(main_app.SwitchRoleRequest(role_or_id="teacher"))["switched_to"]
    hod_user = main_app.switch_role(main_app.SwitchRoleRequest(role_or_id="hod"))["switched_to"]
    admin_user = main_app.switch_role(main_app.SwitchRoleRequest(role_or_id="admin"))["switched_to"]
    student_user = main_app.switch_role(main_app.SwitchRoleRequest(role_or_id="student"))["switched_to"]

    # 3.1 Teacher creates a new Live Class
    create_class_res = main_app.create_online_class(
        main_app.CreateClassRequest(
            course_id=1,
            title="AI-402: Live Lab Session - Heuristic Search Implementation",
            description="Live code walkthrough of A* Manhattan Distance algorithm.",
            scheduled_time="2026-11-24 10:00",
            is_immediate=True
        ),
        user=teacher_user
    )
    assert create_class_res["success"] == True
    class_id = create_class_res["class_id"]
    print(f"    Teacher created LIVE virtual class #{class_id}: '{create_class_res['meeting_code']}'")

    # 3.2 Student joins class (enrolled in course)
    student_join_res = main_app.join_online_class(class_id, user=student_user)
    assert student_join_res["success"] == True
    assert student_join_res["role_in_class"] == "student"
    print(f"    Enrolled student joined as: '{student_join_res['role_in_class']}'")

    # 3.3 HOD enters ongoing class as MONITOR (Universal Department Monitoring - Section 2)
    hod_join_res = main_app.join_online_class(class_id, user=hod_user)
    assert hod_join_res["success"] == True
    assert hod_join_res["role_in_class"] == "monitor"
    assert hod_join_res["is_monitor"] == True
    print(f"    HOD entered live class as: '{hod_join_res['role_in_class']}' (Independent observer mode)")

    # 3.4 Admin enters ongoing class as MONITOR (Universal Platform Monitoring - Section 2)
    admin_join_res = main_app.join_online_class(class_id, user=admin_user)
    assert admin_join_res["success"] == True
    assert admin_join_res["role_in_class"] == "monitor"
    print(f"    Administrator entered live class as: '{admin_join_res['role_in_class']}' (Universal access)")

    # 3.5 Check participant roster distinguishes roles
    participants = main_app.get_class_participants(class_id, user=teacher_user)
    roles_in_roster = [p["role_in_class"] for p in participants]
    print(f"    Active participants in classroom: {roles_in_roster} (Total: {len(participants)})")
    assert "host" in roles_in_roster
    assert "student" in roles_in_roster
    assert "monitor" in roles_in_roster

    # 3.6 Send class message
    msg_res = main_app.send_class_message(
        class_id,
        main_app.SendClassMessageRequest(message="Hello class, can everyone see the screen?"),
        user=teacher_user
    )
    assert msg_res["success"] == True
    messages = main_app.get_class_messages(class_id, user=student_user)
    assert len(messages) > 0
    print(f"    In-class live chat message verified: '{messages[-1]['message']}'")

    # 3.7 Teacher ends class
    end_res = main_app.end_online_class(class_id, user=teacher_user)
    assert end_res["success"] == True
    print("    Teacher ended live class successfully.")

    # -------------------------------------------------------------
    # Test 4: File-Based AI Document Detection (Section 3)
    # -------------------------------------------------------------
    print("\n>>> 4. Testing File-Based Document AI Detection (PDF/DOCX/TXT)...")
    samples_dir = os.path.join(os.path.dirname(__file__), "uploads", "samples")
    create_sample_files(samples_dir)

    # 4.1 Test Human DOCX document extraction and scan
    human_docx_path = os.path.join(samples_dir, "Sample_Human_Report.docx")
    with open(human_docx_path, "rb") as f:
        human_bytes = f.read()
    extracted_human = extract_text_from_file(human_bytes, "Sample_Human_Report.docx")
    assert len(extracted_human) > 50
    human_analysis = analyze_text_for_ai(extracted_human, threshold_pct=20.0, filename="Sample_Human_Report.docx")
    print(f"    Human DOCX extracted ({len(extracted_human.split())} words) -> Score: {human_analysis['overall_ai_pct']}% AI, {human_analysis['human_pct']}% Human")
    print(f"    Classification: '{human_analysis['classification']}' | Allowed: {human_analysis['is_allowed']} (Expected True)")
    assert human_analysis["is_allowed"] == True
    assert human_analysis["classification"] == "Low AI indicators"

    # 4.2 Test Synthetic AI DOCX document extraction and scan
    ai_docx_path = os.path.join(samples_dir, "Sample_AI_Essay.docx")
    with open(ai_docx_path, "rb") as f:
        ai_bytes = f.read()
    extracted_ai = extract_text_from_file(ai_bytes, "Sample_AI_Essay.docx")
    ai_analysis = analyze_text_for_ai(extracted_ai, threshold_pct=20.0, filename="Sample_AI_Essay.docx")
    print(f"    AI DOCX extracted ({len(extracted_ai.split())} words) -> Score: {ai_analysis['overall_ai_pct']}% AI, {ai_analysis['human_pct']}% Human")
    print(f"    Classification: '{ai_analysis['classification']}' | Allowed: {ai_analysis['is_allowed']} (Expected False)")
    assert ai_analysis["is_allowed"] == False
    assert ai_analysis["classification"] == "High AI indicators"
    assert len(ai_analysis["flagged_sections"]) > 0

    # 4.3 Error handling: empty or invalid file must not be silently called human-written
    empty_error = False
    try:
        extract_text_from_file(b"", "Empty.pdf")
    except ValueError as e:
        empty_error = True
    assert empty_error, "Empty file must raise descriptive ValueError!"
    print("    Empty document correctly raised error without silently classifying as human-written.")

    # -------------------------------------------------------------
    # Test 5: Semester Course Enrollment & Issuance (Section 4)
    # -------------------------------------------------------------
    print("\n>>> 5. Testing Semester Enrollment Management (Administrator Controlled)...")
    # 5.1 When enrollment is disabled, student enrollment must be BLOCKED
    # Ensure enrollment is disabled
    conn = database.get_db()
    conn.execute("UPDATE enrollment_settings SET is_enabled = 0 WHERE id = 1")
    conn.commit()
    conn.close()

    enroll_blocked = False
    try:
        main_app.enroll_student_course(main_app.EnrollCourseRequest(offered_course_id=1), user=student_user)
    except HTTPException as e:
        enroll_blocked = True
        assert e.status_code == 403
    assert enroll_blocked, "Course enrollment must be blocked when disabled by Administrator!"
    print("    Student enrollment attempt correctly blocked when enrollment is closed (HTTP 403).")

    # 5.2 Administrator enables enrollment and configures window
    admin_settings_res = main_app.update_enrollment_settings(
        main_app.UpdateEnrollmentSettingsRequest(
            semester_name="Spring 2027",
            start_date="2027-01-10",
            end_date="2027-01-25",
            is_enabled=True,
            announcement_notes="Official Spring 2027 enrollment now active for all accredited CS students."
        ),
        user=admin_user
    )
    assert admin_settings_res["success"] == True
    print("    Administrator enabled enrollment and published window dates.")

    # 5.3 Administrator publishes a new course catalog offering
    new_course_res = main_app.create_offered_course(
        main_app.CreateOfferedCourseRequest(
            code="CS-415",
            title="Generative AI & Large Language Models",
            department="Computer Science & IT",
            credit_hours=3,
            semester=6,
            teacher_name="Dr. Asim Farooq",
            description="Transformer architectures, attention mechanisms, fine-tuning, and prompt engineering."
        ),
        user=admin_user
    )
    assert new_course_res["success"] == True
    print("    Administrator published new course: CS-415 Generative AI.")

    # 5.4 Student enrolls in course now that it is enabled
    enroll_success = main_app.enroll_student_course(main_app.EnrollCourseRequest(offered_course_id=1), user=student_user)
    assert enroll_success["success"] == True
    print(f"    Student enrolled successfully: {enroll_success['message']}")

    # -------------------------------------------------------------
    # Test 6: Admit Card Management & Fee Rules (Section 5)
    # -------------------------------------------------------------
    print("\n>>> 6. Testing Admit Card Management & Fee Rules (Midterm vs Final)...")
    
    # Student 1 (Bilal Ahmed: Attendance 92%, Fee: Paid) -> Eligible for both
    el_bilal = main_app.get_student_admit_card_eligibility(student_id=1, user=admin_user)
    assert el_bilal["midterm"]["is_eligible"] == True
    assert el_bilal["final"]["is_eligible"] == True
    print(f"    Bilal Ahmed (Att: {el_bilal['attendance_pct']}%, Fee: {el_bilal['fee_status']}) -> Midterm: Eligible, Final: Eligible")

    # Student 3 (Zubair Tariq: Attendance 68%, Fee: Pending)
    # Section 5.3: "Midterm admit cards must not require fee payment."
    # But attendance is 68% (< 75%), so without override, Zubair is ineligible.
    el_zubair = main_app.get_student_admit_card_eligibility(student_id=3, user=admin_user)
    print(f"    Zubair Tariq (Att: {el_zubair['attendance_pct']}%, Fee: {el_zubair['fee_status']}) -> Midterm Att Overridden: {el_zubair['midterm']['attendance_overridden']}")
    # Midterm is eligible because in seed data HOD granted attendance override!
    assert el_zubair["midterm"]["is_eligible"] == True
    # Final is NOT eligible because fee is pending and fee override was NOT granted!
    assert el_zubair["final"]["is_eligible"] == False
    print("    Verified Section 5.3: Midterm does not require fee. Final-term strictly enforces fee clearance!")

    # -------------------------------------------------------------
    # Test 7: HOD Eligibility Override & Audit Trail (Section 5.4 - 5.5)
    # -------------------------------------------------------------
    print("\n>>> 7. Testing HOD Eligibility Override & Audit Trail...")
    
    # HOD grants fee override for Zubair Tariq for Final-term exams
    override_res = main_app.grant_admit_card_override(
        main_app.GrantAdmitCardOverrideRequest(
            student_id=3,
            exam_type="final",
            override_attendance=True,
            override_fee=True,
            reason="Special financial aid concession authorized by HOD and Dean of Faculty. Student fee deferral approved."
        ),
        user=hod_user
    )
    assert override_res["success"] == True
    print(f"    HOD granted official override: {override_res['message']}")

    # Check eligibility again: now Final-term must be ELIGIBLE for Zubair Tariq!
    el_zubair_after = main_app.get_student_admit_card_eligibility(student_id=3, user=admin_user)
    assert el_zubair_after["final"]["is_eligible"] == True
    print("    Zubair Tariq Final-Term Admit Card successfully unlocked via HOD Override!")

    # Verify audit trail log
    audit_logs = main_app.get_overrides_log(user=hod_user)
    assert len(audit_logs) >= 2
    latest_log = audit_logs[0]
    print(f"    Audit Log Verified: Overridden by '{latest_log['authorized_by_name']}' for '{latest_log['student_name']}'")
    print(f"    Audit Reason: '{latest_log['reason']}'")

    # -------------------------------------------------------------
    # Test 8: Preserved Features (Modules, Complaints, Transcripts)
    # -------------------------------------------------------------
    print("\n>>> 8. Verifying Preserved Existing Functionality...")
    courses = main_app.get_courses(user=student_user)
    assert len(courses) >= 5
    assert len(courses[0]["modules"]) > 0
    print(f"    Course modules preserved: {courses[0]['code']} has {len(courses[0]['modules'])} weekly modules.")

    transcript = main_app.get_transcript(user=student_user)
    assert transcript["cgpa"] >= 3.0
    print(f"    Academic transcript preserved: CGPA {transcript['cgpa']} with {len(transcript['records'])} semesters.")

    # -------------------------------------------------------------
    # Test 9: Strict Slate Branding & Live Classroom Full-Screen UI
    # -------------------------------------------------------------
    print("\n>>> 9. Verifying Strictly 'Slate' Branding, UI Polish & Fullscreen Mode...")
    client = TestClient(main_app.app)
    html_res = client.get("/")
    assert html_res.status_code == 200
    html_body = html_res.text
    assert "<title>Slate</title>" in html_body
    assert "Slate LMS" not in html_body
    assert "Learning Management System" not in html_body
    assert "btn-class-fullscreen" in html_body
    assert "toggleClassFullscreen" in html_body
    assert "nav-student-complaints" in html_body
    assert "view-attendance" in html_body

    css_res = client.get("/static/css/styles.css")
    assert css_res.status_code == 200
    assert ".classroom-fullscreen" in css_res.text
    assert ".att-progress-fill" in css_res.text

    js_res = client.get("/static/js/app.js")
    assert js_res.status_code == 200
    assert "Slate LMS" not in js_res.text
    assert "LEARNING MANAGEMENT SYSTEM" not in js_res.text
    assert "toggleClassFullscreen" in js_res.text
    print("    Verified strictly 'Slate' branding, full-screen controls, and subject attendance UI assets.")

    # -------------------------------------------------------------
    # Test 10: PDF Upload & AI Detection Pipeline (HTTP Multipart)
    # -------------------------------------------------------------
    print("\n>>> 10. Testing End-to-End PDF Upload & AI Detection Pipeline...")
    human_pdf_path = os.path.join(samples_dir, "Sample_Human_Report.pdf")
    ai_pdf_path = os.path.join(samples_dir, "Sample_AI_Essay.pdf")
    assert os.path.exists(human_pdf_path), "Sample_Human_Report.pdf missing"
    assert os.path.exists(ai_pdf_path), "Sample_AI_Essay.pdf missing"

    # Scan Human PDF via HTTP endpoint (also test empty/NaN assignment_id handling!)
    with open(human_pdf_path, "rb") as f:
        scan_h_res = client.post(
            "/api/ai/scan-file",
            files={"file": ("Sample_Human_Report.pdf", f, "application/pdf")},
            data={"assignment_id": "NaN"},
        )
    assert scan_h_res.status_code == 200, scan_h_res.text
    scan_h_data = scan_h_res.json()
    assert scan_h_data["is_allowed"] == True
    assert scan_h_data["overall_ai_pct"] < 20.0
    print(f"    Human PDF scanned via API -> {scan_h_data['overall_ai_pct']}% AI ({scan_h_data['classification']})")

    # Scan AI PDF via HTTP endpoint
    with open(ai_pdf_path, "rb") as f:
        scan_a_res = client.post(
            "/api/ai/scan-file",
            files={"file": ("Sample_AI_Essay.pdf", f, "application/pdf")},
            data={"assignment_id": "1"},
        )
    assert scan_a_res.status_code == 200, scan_a_res.text
    scan_a_data = scan_a_res.json()
    assert scan_a_data["is_allowed"] == False
    assert scan_a_data["classification"] == "High AI indicators"
    print(f"    AI PDF scanned via API -> {scan_a_data['overall_ai_pct']}% AI ({scan_a_data['classification']}), blocked={not scan_a_data['is_allowed']}")

    # Submit Human PDF vs AI PDF as Student Bilal Ahmed
    bilal_tok = client.post("/api/auth/login", json={"identifier": "FA22-BCS-042", "password": "student123"}).json()["token"]
    bilal_headers = {"Authorization": f"Bearer {bilal_tok}"}

    with open(ai_pdf_path, "rb") as f:
        sub_fail = client.post(
            "/api/assignments/submit-file",
            headers=bilal_headers,
            files={"file": ("Sample_AI_Essay.pdf", f, "application/pdf")},
            data={"assignment_id": "1"},
        )
    assert sub_fail.status_code == 403, f"AI PDF should be rejected, got {sub_fail.status_code}"

    with open(human_pdf_path, "rb") as f:
        sub_ok = client.post(
            "/api/assignments/submit-file",
            headers=bilal_headers,
            files={"file": ("Sample_Human_Report.pdf", f, "application/pdf")},
            data={"assignment_id": "1"},
        )
    assert sub_ok.status_code == 200, sub_ok.text
    print("    PDF assignment submission enforcement verified (Human PDF accepted, AI PDF rejected with 403).")

    # -------------------------------------------------------------
    # Test 11: Strict Role-Based Privacy on HOD Complaint Portal
    # -------------------------------------------------------------
    print("\n>>> 11. Testing Strict Privacy RBAC for HOD Complaint Portal...")
    hod_tok = client.post("/api/auth/login", json={"identifier": "HOD-CS-001", "password": "hod123"}).json()["token"]
    admin_tok = client.post("/api/auth/login", json={"identifier": "ADMIN-SLATE-01", "password": "admin123"}).json()["token"]
    teacher_tok = client.post("/api/auth/login", json={"identifier": "EMP-CS-101", "password": "teacher123"}).json()["token"]
    cr_tok = client.post("/api/auth/login", json={"identifier": "FA22-BCS-089", "password": "cr123"}).json()["token"]

    # Student submits complaint
    post_comp = client.post(
        "/api/complaints",
        headers=bilal_headers,
        json={"category": "Academic", "subject": "Confidential Lab Workstation Request", "description": "Need Python libraries updated on WS-04.", "is_confidential": True},
    )
    assert post_comp.status_code == 200

    # Student sees own complaints, blocked from HOD inbox
    assert client.get("/api/complaints", headers=bilal_headers).status_code == 200
    assert client.get("/api/hod/complaints", headers=bilal_headers).status_code == 403
    assert client.get("/api/hod/complaints", headers={"Authorization": f"Bearer {cr_tok}"}).status_code == 403

    # Admin strictly blocked from viewing, submitting, or responding to complaints
    assert client.get("/api/complaints", headers={"Authorization": f"Bearer {admin_tok}"}).status_code == 403
    assert client.get("/api/hod/complaints", headers={"Authorization": f"Bearer {admin_tok}"}).status_code == 403
    assert client.post("/api/complaints", headers={"Authorization": f"Bearer {admin_tok}"}, json={"category": "Other", "subject": "X", "description": "Y"}).status_code == 403
    assert client.post("/api/complaints/1/respond", headers={"Authorization": f"Bearer {admin_tok}"}, json={"status": "Resolved", "hod_remarks": "No access"}).status_code == 403

    # Teacher strictly blocked from viewing, submitting, or responding to complaints
    assert client.get("/api/complaints", headers={"Authorization": f"Bearer {teacher_tok}"}).status_code == 403
    assert client.get("/api/hod/complaints", headers={"Authorization": f"Bearer {teacher_tok}"}).status_code == 403
    assert client.post("/api/complaints", headers={"Authorization": f"Bearer {teacher_tok}"}, json={"category": "Other", "subject": "X", "description": "Y"}).status_code == 403
    assert client.post("/api/complaints/1/respond", headers={"Authorization": f"Bearer {teacher_tok}"}, json={"status": "Resolved", "hod_remarks": "No access"}).status_code == 403

    # HOD CANNOT submit complaints (student-only form), CAN view HOD inbox & respond
    hod_post_blocked = client.post(
        "/api/complaints",
        headers={"Authorization": f"Bearer {hod_tok}"},
        json={"category": "Academic", "subject": "Test", "description": "Should fail"},
    )
    assert hod_post_blocked.status_code == 403
    hod_inbox = client.get("/api/hod/complaints", headers={"Authorization": f"Bearer {hod_tok}"})
    assert hod_inbox.status_code == 200
    inbox_items = hod_inbox.json()
    assert any(c["subject"] == "Confidential Lab Workstation Request" for c in inbox_items)
    new_comp_id = [c["id"] for c in inbox_items if c["subject"] == "Confidential Lab Workstation Request"][0]
    hod_resp = client.post(
        f"/api/complaints/{new_comp_id}/respond",
        headers={"Authorization": f"Bearer {hod_tok}"},
        json={"status": "Resolved", "hod_remarks": "Assigned lab staff to update WS-04."},
    )
    assert hod_resp.status_code == 200
    print("    Strict Privacy Verified: Only HOD views/resolves inbox; Admin & Teacher receive 403; only Students submit.")

    # -------------------------------------------------------------
    # Test 12: Subject-Wise Attendance & Admit Card PDF Filtering
    # -------------------------------------------------------------
    print("\n>>> 12. Testing Subject-Wise Attendance & Admit Card PDF Filtering...")
    att_res = client.get("/api/attendance", headers=bilal_headers)
    assert att_res.status_code == 200
    subj_records = att_res.json()
    assert len(subj_records) == 5, f"Expected 5 subject records, got {len(subj_records)}"
    short_subjs = [s for s in subj_records if s["attendance_pct"] < 75]
    assert len(short_subjs) == 1 and short_subjs[0]["code"] == "HU-302", f"Expected HU-302 short, got {short_subjs}"
    print(f"    Verified 5 distinct subject attendance records for Bilal Ahmed (HU-302 short at {short_subjs[0]['attendance_pct']}%).")

    # Verify JSON Admit Card filters out HU-302 while keeping 4 eligible subjects
    admit_res = client.get("/api/admit-card/student/midterm", headers=bilal_headers)
    assert admit_res.status_code == 200
    admit_data = admit_res.json()
    included_codes = [s["code"] for s in admit_data["schedule"]]
    excluded_codes = [s["code"] for s in admit_data["excluded_schedule"]]
    assert set(included_codes) == {"AI-402", "CS-301", "CS-305", "SE-401"}, f"Unexpected schedule: {included_codes}"
    assert excluded_codes == ["HU-302"], f"Expected HU-302 excluded, got {excluded_codes}"

    # Verify generated Admit Card PDF excludes HU-302 and includes eligible courses
    pdf_res = client.get("/api/admit-card/student/midterm/pdf", headers=bilal_headers)
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    pdf_reader = pypdf.PdfReader(io.BytesIO(pdf_res.content))
    pdf_text = "\n".join((page.extract_text() or "") for page in pdf_reader.pages)
    for code in ["AI-402", "CS-301", "CS-305", "SE-401"]:
        assert code in pdf_text, f"Expected eligible subject {code} inside generated Admit Card PDF!"
    assert "HU-302" not in pdf_text, "Short-attendance subject HU-302 must be EXCLUDED from Admit Card PDF!"
    print("    Verified Admit Card PDF contains 4 eligible subjects and strictly excludes HU-302 (62%).")

    # Dynamically update CS-301 attendance via HOD (only HOD can edit uploaded attendance) to < 75% and verify PDF dynamically updates
    cs301_enrollment = [s for s in subj_records if s["code"] == "CS-301"][0]["enrollment_id"]
    dr_zeeshan_tok = client.post("/api/auth/login", json={"identifier": "EMP-CS-115", "password": "teacher123"}).json()["token"]
    blocked_teacher_upd = client.post(
        "/api/attendance/update",
        headers={"Authorization": f"Bearer {dr_zeeshan_tok}"},
        json={"enrollment_id": cs301_enrollment, "classes_attended": 14, "classes_held": 24},
    )
    assert blocked_teacher_upd.status_code == 403, f"Teacher must be blocked from editing uploaded attendance: {blocked_teacher_upd.text}"
    hod_headers = {"Authorization": f"Bearer {hod_tok}"}
    admin_headers = {"Authorization": f"Bearer {admin_tok}"}
    upd_att = client.post(
        "/api/attendance/update",
        headers=hod_headers,
        json={"enrollment_id": cs301_enrollment, "classes_attended": 14, "classes_held": 24},
    )
    assert upd_att.status_code == 200, upd_att.text

    pdf_res2 = client.get("/api/admit-card/student/midterm/pdf", headers=bilal_headers)
    assert pdf_res2.status_code == 200
    pdf_text2 = "\n".join((p.extract_text() or "") for p in pypdf.PdfReader(io.BytesIO(pdf_res2.content)).pages)
    assert "AI-402" in pdf_text2 and "CS-305" in pdf_text2 and "SE-401" in pdf_text2
    assert "CS-301" not in pdf_text2 and "HU-302" not in pdf_text2
    print("    Verified dynamic subject filtering: lowering CS-301 to 58% excluded CS-301 from regenerated Admit Card PDF!")

    # -------------------------------------------------------------
    # Test 13: Update 3 - Authorization Audit, Teacher Virtual Studio & Submitted Assignments
    # -------------------------------------------------------------
    print("\n>>> 13. Testing Update 3 Authorization Audit & Teacher Dedicated Views...")
    teacher_headers = {"Authorization": f"Bearer {teacher_tok}"}

    # 13.1 Teachers must be BLOCKED from student-only enrollment, admit card, transcript, fee endpoints
    assert client.get("/api/enrollment/offered-courses", headers=teacher_headers).status_code == 403
    assert client.get("/api/admit-card/eligibility", headers=teacher_headers).status_code == 403
    assert client.get("/api/admit-card/student/midterm", headers=teacher_headers).status_code == 403
    assert client.get("/api/student/transcript", headers=teacher_headers).status_code == 403
    assert client.get("/api/student/fee-voucher", headers=teacher_headers).status_code == 403
    print("    Verified Teacher strictly blocked (403) from student-only Enrollment, Admit Cards, Transcript, and Fees.")

    # 13.2 Students must be BLOCKED from Teacher Submissions & Section CR rosters
    assert client.get("/api/teacher/submissions", headers=bilal_headers).status_code == 403
    assert client.get("/api/sections/students?section=CS-5A", headers=bilal_headers).status_code == 403

    # 13.3 Teacher Dedicated Submitted Assignments endpoint & File Download
    sub_list_res = client.get("/api/teacher/submissions", headers=teacher_headers)
    assert sub_list_res.status_code == 200
    teacher_subs = sub_list_res.json()
    assert len(teacher_subs) >= 2, f"Expected >= 2 submissions for Dr. Asim Farooq, got {len(teacher_subs)}"
    first_sub_id = teacher_subs[0]["id"]
    dl_res = client.get(f"/api/submissions/{first_sub_id}/download", headers=teacher_headers)
    assert dl_res.status_code == 200
    print(f"    Verified Teacher Submitted Assignments view ({len(teacher_subs)} submissions) & download endpoint.")

    # 13.4 Teacher schedules a virtual class and activates it live via /start
    sched_res = client.post(
        "/api/classes",
        headers=teacher_headers,
        json={"course_id": 1, "title": "AI-402 Scheduled Workshop", "description": "Constraint Satisfaction", "scheduled_time": "2026-12-01 10:00", "is_immediate": False},
    )
    assert sched_res.status_code == 200
    sched_id = sched_res.json()["class_id"]
    start_res = client.post(f"/api/classes/{sched_id}/start", headers=teacher_headers)
    assert start_res.status_code == 200
    print(f"    Verified Teacher scheduled class #{sched_id} and started it live via /api/classes/{sched_id}/start.")

    # 13.5 Verify HTML & JS contain dedicated Teacher views, role guards, and fullscreen wiring
    html_check = client.get("/").text
    assert "view-teacher-classes" in html_check
    assert "view-teacher-grading" in html_check
    assert "nav-student-enrollment-group" in html_check
    assert "modal-inspect-submission" in html_check
    js_check = client.get("/static/js/app.js?v=4").text
    assert "loadTeacherClasses" in js_check
    assert "startScheduledClass" in js_check
    assert "inspectSubmission" in js_check
    assert "handleLogout" in js_check

    # 13.6 Verify Logout clears session & rejects protected /api/auth/me with 401
    logout_res = client.post("/api/auth/logout", headers=bilal_headers)
    assert logout_res.status_code == 200
    assert client.get("/api/auth/me", headers=bilal_headers).status_code == 401
    print("    Verified Logout invalidates session and rejects unauthenticated requests with HTTP 401.")

    # -------------------------------------------------------------
    # Test 14: Update 4 - Interactive Modules, Detailed Attendance Logs & Consultations
    # -------------------------------------------------------------
    print("\n>>> 14. Testing Update 4 Interactive Endpoints (Modules, Attendance Logs, Consultations)...")
    bilal_tok2 = client.post("/api/auth/login", json={"identifier": "FA22-BCS-042", "password": "student123"}).json()["token"]
    bilal_h2 = {"Authorization": f"Bearer {bilal_tok2}"}

    # 14.1 Courses & Modules across all 5 subjects + completion toggle + resource download
    courses_res = client.get("/api/courses", headers=bilal_h2)
    assert courses_res.status_code == 200
    courses_list = courses_res.json()
    assert len(courses_list) == 5
    assert all(len(c["modules"]) >= 1 for c in courses_list), "Every course should have sample modules!"
    first_mod_id = courses_list[0]["modules"][0]["id"]
    toggle_mod = client.post(f"/api/modules/{first_mod_id}/toggle-complete", headers=bilal_h2)
    assert toggle_mod.status_code == 200
    dl_mod = client.get(f"/api/modules/{first_mod_id}/resource/0/download", headers=bilal_h2)
    assert dl_mod.status_code == 200 and dl_mod.headers["content-type"] == "application/pdf"
    print("    Verified rich modules across 5 courses, completion toggle, and PDF resource download.")

    # 14.2 Detailed Attendance Logs & Teacher Session Marker
    att_list = client.get("/api/attendance", headers=bilal_h2).json()
    hu302_eid = [s for s in att_list if s["code"] == "HU-302"][0]["enrollment_id"]
    det_res = client.get(f"/api/attendance/{hu302_eid}/details", headers=bilal_h2)
    assert det_res.status_code == 200
    det_data = det_res.json()
    assert len(det_data["logs"]) == det_data["classes_held"]
    assert det_data["breakdown"]["absent"] > 0

    # Teacher (Prof. Sarah Khan, ID 5 teaches HU-302) marks a new Present session and checks recalculation
    sarah_tok = client.post("/api/auth/login", json={"identifier": "EMP-CS-108", "password": "teacher123"}).json()["token"]
    add_sess = client.post(
        f"/api/attendance/{hu302_eid}/logs",
        headers={"Authorization": f"Bearer {sarah_tok}"},
        json={"session_date": "2026-11-27", "topic": "Technical Proposal Workshop", "mode": "In-Person", "status": "Present"},
    )
    assert add_sess.status_code == 200, add_sess.text
    assert add_sess.json()["classes_held"] == det_data["classes_held"] + 1
    print("    Verified Detailed Attendance Logs & Teacher session marking recalculates attendance %.")

    # 14.3 Faculty Consultation Booking
    book_res = client.post(
        "/api/consultations",
        headers=bilal_h2,
        json={"faculty_id": 4, "slot_date": "2026-12-02", "slot_time": "02:00 PM - 02:20 PM", "topic": "A* Heuristic Tie-breaking"},
    )
    assert book_res.status_code == 200
    cons_list = client.get("/api/consultations", headers=bilal_h2).json()
    assert any(c["topic"] == "A* Heuristic Tie-breaking" for c in cons_list)
    print("    Verified Faculty Consultation booking & retrieval.")

    # 14.4 Verify UI HTML/JS contains interactive modals and new-window handlers
    assert "modal-module-viewer" in html_check
    assert "modal-resource-preview" in html_check
    assert "modal-attendance-detail" in html_check
    assert "modal-faculty-detail" in html_check
    assert "modal-detail-drawer" in html_check
    assert "openModuleModal" in js_check
    assert "openAttendanceDetail" in js_check
    assert "openPrintWindow" in js_check
    print("    Verified all Update 4 interactive modal & new-window UI bindings.")

    # -------------------------------------------------------------
    # Test 15: Update 5 - Module Downloads, Ended Class Unavailability, Attendance Mark vs HOD-Only Edit
    # -------------------------------------------------------------
    print("\n>>> 15. Testing Update 5 (Module Downloads, Ended Class Unavailability, Attendance RBAC)...")
    # 15.1 Upload real module document and download it back (both via header and ?token= query param)
    asim_tok = client.post("/api/auth/login", json={"identifier": "EMP-CS-101", "password": "teacher123"}).json()["token"]
    asim_headers = {"Authorization": f"Bearer {asim_tok}"}
    up_mod = client.post(
        "/api/courses/1/modules/upload",
        headers=asim_headers,
        data={
            "week_number": "9",
            "title": "Module 09: Reinforcement Learning",
            "description": "Q-Learning and Policy Gradients",
            "resource_title": "RL Lecture Notes",
            "resource_file": "RL_Notes.txt",
        },
        files={"file": ("RL_Notes.txt", b"Q(s,a) <- Q(s,a) + alpha * (r + gamma * max Q(s',a') - Q(s,a))", "text/plain")},
    )
    assert up_mod.status_code == 200, up_mod.text
    c1_mods = [c for c in client.get("/api/courses", headers=bilal_h2).json() if c["id"] == 1][0]["modules"]
    rl_mod = [m for m in c1_mods if m["week_number"] == 9][0]
    dl_rl = client.get(f"/api/modules/{rl_mod['id']}/resource/0/download", headers=bilal_h2)
    assert dl_rl.status_code == 200 and b"Q(s,a)" in dl_rl.content
    dl_rl_q = client.get(f"/api/modules/{rl_mod['id']}/resource/0/download?token={bilal_tok2}")
    assert dl_rl_q.status_code == 200 and "attachment" in dl_rl_q.headers.get("content-disposition", "")
    print("    Verified real module document upload & synchronous token-authenticated download.")

    # 15.2 Virtual class ended -> unavailable for ALL persons (Student, Teacher, HOD, Admin)
    vc_res = client.post(
        "/api/classes",
        headers=asim_headers,
        json={"course_id": 1, "title": "Temp Live Class", "description": "Testing end lock", "scheduled_time": "2026-11-27 12:00", "is_immediate": True},
    )
    assert vc_res.status_code == 200
    vc_id = vc_res.json()["class_id"]
    assert client.post(f"/api/classes/{vc_id}/join", headers=bilal_h2).status_code == 200
    assert client.post(f"/api/classes/{vc_id}/end", headers=asim_headers).status_code == 200

    for label, hdrs in [("Student", bilal_h2), ("Teacher", asim_headers), ("HOD", hod_headers), ("Admin", admin_headers)]:
        j_res = client.post(f"/api/classes/{vc_id}/join", headers=hdrs)
        p_res = client.get(f"/api/classes/{vc_id}/participants", headers=hdrs)
        m_res = client.post(f"/api/classes/{vc_id}/messages", headers=hdrs, json={"message": "Still here?"})
        assert j_res.status_code == 410, f"{label} should be blocked from joining ended class, got {j_res.status_code}"
        assert p_res.status_code == 410, f"{label} should be blocked from participants of ended class"
        assert m_res.status_code == 410, f"{label} should be blocked from messaging ended class"
    print("    Verified ended virtual class is strictly unavailable (410) for Student, Teacher, HOD, and Admin.")

    # 15.3 Teacher & HOD can mark attendance; ONLY HOD can edit uploaded attendance
    roster_res = client.get("/api/attendance/roster/1", headers=asim_headers)
    assert roster_res.status_code == 200
    roster_students = roster_res.json()["students"]
    assert len(roster_students) > 0
    mark_res = client.post(
        "/api/attendance/mark-session",
        headers=asim_headers,
        json={
            "course_id": 1,
            "session_date": "2026-11-27",
            "topic": "MDP & Value Iteration",
            "mode": "In-Person",
            "records": [{"enrollment_id": st["enrollment_id"], "status": "Present", "remarks": "On time"} for st in roster_students],
        },
    )
    assert mark_res.status_code == 200, mark_res.text

    # Re-uploading attendance for the same course & date by Teacher must be blocked (409)
    dup_mark = client.post(
        "/api/attendance/mark-session",
        headers=asim_headers,
        json={
            "course_id": 1,
            "session_date": "2026-11-27",
            "topic": "Duplicate attempt",
            "mode": "In-Person",
            "records": [{"enrollment_id": st["enrollment_id"], "status": "Absent", "remarks": ""} for st in roster_students],
        },
    )
    assert dup_mark.status_code == 409, f"Teacher must not re-upload already-uploaded attendance, got {dup_mark.status_code}"

    target_eid = roster_students[0]["enrollment_id"]
    det_t = client.get(f"/api/attendance/{target_eid}/details", headers=asim_headers).json()
    assert det_t["can_mark"] is True and det_t["can_edit"] is False
    latest_log_id = det_t["logs"][0]["id"]

    # Teacher & Admin must be blocked (403) from editing uploaded attendance log
    for role_lbl, hdrs in [("Teacher", asim_headers), ("Admin", admin_headers)]:
        edit_blocked = client.post(
            f"/api/attendance/{target_eid}/logs",
            headers=hdrs,
            json={"log_id": latest_log_id, "status": "Absent"},
        )
        assert edit_blocked.status_code == 403, f"{role_lbl} must get 403 when editing uploaded attendance, got {edit_blocked.status_code}"

    # HOD CAN edit uploaded attendance log
    hod_edit = client.post(
        f"/api/attendance/{target_eid}/logs",
        headers=hod_headers,
        json={"log_id": latest_log_id, "status": "Late", "remarks": "Verified late arrival by HOD"},
    )
    assert hod_edit.status_code == 200, hod_edit.text
    assert "attendance-mark-section" in html_check
    assert "submitMarkedAttendance" in js_check
    assert "downloadModuleResource" in js_check
    assert "renderModularAttendanceContent" in js_check

    sess_list_res = client.get("/api/attendance/course/1/sessions", headers=asim_headers)
    assert sess_list_res.status_code == 200 and len(sess_list_res.json()["sessions"]) > 0
    first_date = sess_list_res.json()["sessions"][0]["session_date"]
    sess_logs_t = client.get(f"/api/attendance/course/1/session-logs?session_date={first_date}", headers=asim_headers)
    sess_logs_h = client.get(f"/api/attendance/course/1/session-logs?session_date={first_date}", headers=hod_headers)
    assert sess_logs_t.status_code == 200 and sess_logs_t.json()["can_edit"] is False
    assert sess_logs_h.status_code == 200 and sess_logs_h.json()["can_edit"] is True
    print("    Verified Teacher/HOD session attendance marking, modular date view & strict HOD-only editing.")

    # Reset clean DB after test suite completes so app starts fresh for user
    database.init_db()

    print("\n==================================================================")
    print("   ALL 15 SLATE INTEGRATION TEST SUITES PASSED WITH 100% SUCCESS! ")
    print("==================================================================")

if __name__ == "__main__":
    run_tests()
