"""
Neon PostgreSQL Database Layer & Compatibility Wrapper for Slate.
"""
import os
import re
import hashlib
from typing import Any, List, Optional, Tuple

from dotenv import load_dotenv
import psycopg2
from psycopg2.extras import RealDictCursor
from psycopg2.pool import ThreadedConnectionPool

load_dotenv()

_pool: Optional[ThreadedConnectionPool] = None

TABLES_WITH_SERIAL_ID = {
    "users", "courses", "enrollments", "modules", "assignments", "submissions",
    "online_classes", "class_participants", "class_messages", "enrollment_settings",
    "offered_courses", "student_course_enrollments", "admit_card_settings",
    "admit_card_overrides", "fee_records", "announcements", "complaints",
    "transcripts", "attendance_logs", "module_progress", "faculty_consultations",
    "timetable_entries", "class_signals", "password_resets", "quizzes", "quiz_attempts",
    "course_grade_schemes", "student_results", "paper_review_applications",
}


def hash_password(password: str) -> str:
    """Hash password with sha256."""
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


def _translate_sql(sql: str) -> str:
    """Converts SQLite-style '?' placeholders outside string literals to '%s' for psycopg2."""
    out: List[str] = []
    in_single = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch == "'":
            if in_single and i + 1 < n and sql[i + 1] == "'":
                out.append("''")
                i += 2
                continue
            in_single = not in_single
            out.append(ch)
        elif ch == "?" and not in_single:
            out.append("%s")
        else:
            out.append(ch)
        i += 1
    return "".join(out)


class PgCursorWrapper:
    """Wraps psycopg2 RealDictCursor to match sqlite3 cursor ergonomics (qmark params + lastrowid)."""

    def __init__(self, raw_cursor):
        self._cur = raw_cursor
        self.lastrowid = None

    def execute(self, sql: str, params: Tuple[Any, ...] = ()):
        pg_sql = _translate_sql(sql).strip()
        add_returning = False
        m = re.match(r"^INSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_]*)", pg_sql, re.IGNORECASE)
        if m and "RETURNING" not in pg_sql.upper() and "ON CONFLICT" not in pg_sql.upper():
            tbl = m.group(1).lower()
            if tbl in TABLES_WITH_SERIAL_ID:
                pg_sql = pg_sql.rstrip(";") + " RETURNING id"
                add_returning = True

        self._cur.execute(pg_sql, params or None)
        if add_returning:
            row = self._cur.fetchone()
            self.lastrowid = row["id"] if row and "id" in row else None
        else:
            self.lastrowid = None
        return self

    def executemany(self, sql: str, seq_of_params):
        pg_sql = _translate_sql(sql)
        self._cur.executemany(pg_sql, seq_of_params)
        return self

    def executescript(self, script: str):
        for stmt in script.split(";"):
            s = stmt.strip()
            if s:
                self._cur.execute(s)
        return self

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()

    def close(self):
        self._cur.close()


class PgConnectionWrapper:
    """Wraps a pooled psycopg2 connection."""

    def __init__(self, pool: ThreadedConnectionPool, raw_conn):
        self._pool = pool
        self._conn = raw_conn
        self._closed = False

    def cursor(self):
        return PgCursorWrapper(self._conn.cursor(cursor_factory=RealDictCursor))

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        if not self._closed:
            self._closed = True
            try:
                self._pool.putconn(self._conn)
            except Exception:
                try:
                    self._conn.close()
                except Exception:
                    pass


def _get_pool() -> ThreadedConnectionPool:
    global _pool
    if _pool is not None:
        return _pool
    db_url = (
        os.environ.get("DATABASE_URL")
        or os.environ.get("POSTGRES_URL")
        or os.environ.get("POSTGRES_URL_NON_POOLING")
        or os.environ.get("DATABASE_URL_UNPOOLED")
        or os.environ.get("STORAGE_DATABASE_URL")
        or os.environ.get("STORAGE_POSTGRES_URL")
    )
    if not db_url:
        raise RuntimeError("No PostgreSQL connection string found in environment (DATABASE_URL / POSTGRES_URL).")
    _pool = ThreadedConnectionPool(minconn=1, maxconn=10, dsn=db_url)
    return _pool


def get_db() -> PgConnectionWrapper:
    """Returns a pooled Neon PostgreSQL connection wrapped for compatibility."""
    pool = _get_pool()
    raw_conn = pool.getconn()
    try:
        if raw_conn.closed:
            pool.putconn(raw_conn, close=True)
            raw_conn = pool.getconn()
    except Exception:
        raw_conn = pool.getconn()
    return PgConnectionWrapper(pool, raw_conn)


def create_schema(conn: PgConnectionWrapper):
    """Creates all PostgreSQL tables if they do not exist."""
    cur = conn.cursor()
    cur.executescript("""
    CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        identifier TEXT UNIQUE NOT NULL,
        email TEXT NOT NULL,
        password TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL,
        is_cr INTEGER DEFAULT 0,
        department TEXT DEFAULT 'Intelligent Systems',
        section TEXT DEFAULT 'A',
        semester INTEGER DEFAULT 5,
        phone TEXT DEFAULT '',
        office_room TEXT DEFAULT 'Academic Block',
        office_hours TEXT DEFAULT 'Mon-Thu 11:00 AM - 1:00 PM',
        bio TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS courses (
        id SERIAL PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        credit_hours INTEGER DEFAULT 3,
        semester INTEGER DEFAULT 5,
        section TEXT DEFAULT 'A',
        teacher_id INTEGER REFERENCES users(id),
        department TEXT DEFAULT 'Intelligent Systems',
        room TEXT DEFAULT 'Room 1'
    );

    CREATE TABLE IF NOT EXISTS enrollments (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        classes_held INTEGER DEFAULT 0,
        classes_attended INTEGER DEFAULT 0,
        attendance_pct INTEGER DEFAULT 100,
        midterm_marks REAL DEFAULT 0.0,
        sessional_marks REAL DEFAULT 0.0,
        final_marks REAL DEFAULT 0.0,
        total_marks REAL DEFAULT 0.0,
        grade TEXT DEFAULT 'N/A',
        UNIQUE(student_id, course_id)
    );

    CREATE TABLE IF NOT EXISTS modules (
        id SERIAL PRIMARY KEY,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        week_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        resources_json TEXT DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS assignments (
        id SERIAL PRIMARY KEY,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT,
        due_date TEXT NOT NULL,
        max_marks REAL DEFAULT 100.0,
        ai_threshold REAL DEFAULT 30.0,
        ai_threshold_pct REAL DEFAULT 30.0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS submissions (
        id SERIAL PRIMARY KEY,
        assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        file_name TEXT,
        file_path TEXT,
        file_size INTEGER DEFAULT 0,
        file_type TEXT,
        ai_score_pct REAL DEFAULT 0.0,
        human_score_pct REAL DEFAULT 100.0,
        ai_classification TEXT,
        ai_flagged_reason TEXT,
        status TEXT DEFAULT 'Submitted',
        marks REAL,
        feedback TEXT,
        submission_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS online_classes (
        id SERIAL PRIMARY KEY,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        description TEXT,
        meeting_code TEXT UNIQUE NOT NULL,
        scheduled_time TEXT NOT NULL,
        status TEXT DEFAULT 'scheduled',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        ended_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_participants (
        id SERIAL PRIMARY KEY,
        class_id INTEGER NOT NULL REFERENCES online_classes(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_in_class TEXT NOT NULL,
        is_muted INTEGER DEFAULT 1,
        is_video_off INTEGER DEFAULT 0,
        allow_mic INTEGER DEFAULT 1,
        allow_cam INTEGER DEFAULT 1,
        allow_screen INTEGER DEFAULT 1,
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        left_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_messages (
        id SERIAL PRIMARY KEY,
        class_id INTEGER NOT NULL REFERENCES online_classes(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL,
        message TEXT NOT NULL,
        sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_signals (
        id SERIAL PRIMARY KEY,
        class_id INTEGER NOT NULL REFERENCES online_classes(id) ON DELETE CASCADE,
        from_user_id INTEGER NOT NULL,
        to_user_id INTEGER NOT NULL,
        signal_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS enrollment_settings (
        id SERIAL PRIMARY KEY,
        semester_name TEXT NOT NULL,
        is_enabled INTEGER DEFAULT 0,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        updated_by INTEGER,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS offered_courses (
        id SERIAL PRIMARY KEY,
        course_code TEXT NOT NULL,
        title TEXT NOT NULL,
        credit_hours INTEGER DEFAULT 3,
        department TEXT DEFAULT 'Intelligent Systems',
        instructor_name TEXT NOT NULL,
        schedule TEXT NOT NULL,
        max_seats INTEGER DEFAULT 50,
        is_open INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS student_course_enrollments (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        offered_course_id INTEGER NOT NULL REFERENCES offered_courses(id) ON DELETE CASCADE,
        status TEXT DEFAULT 'Enrolled',
        enrolled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(student_id, offered_course_id)
    );

    CREATE TABLE IF NOT EXISTS admit_card_settings (
        id SERIAL PRIMARY KEY,
        midterm_issued INTEGER DEFAULT 1,
        final_issued INTEGER DEFAULT 1,
        min_attendance_pct INTEGER DEFAULT 75,
        midterm_fee_required INTEGER DEFAULT 0,
        final_fee_required INTEGER DEFAULT 1,
        updated_by INTEGER,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS admit_card_overrides (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
        exam_type TEXT NOT NULL,
        override_attendance INTEGER DEFAULT 0,
        override_fee INTEGER DEFAULT 0,
        reason TEXT NOT NULL,
        overridden_by INTEGER NOT NULL REFERENCES users(id),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS fee_records (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        semester_label TEXT NOT NULL,
        challan_no TEXT UNIQUE NOT NULL,
        amount_pkr INTEGER DEFAULT 85000,
        due_date TEXT NOT NULL,
        status TEXT DEFAULT 'Paid',
        paid_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS announcements (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        author_id INTEGER NOT NULL REFERENCES users(id),
        author_role TEXT NOT NULL,
        target_audience TEXT DEFAULT 'All',
        target_scope TEXT DEFAULT 'All',
        course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS complaints (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        subject TEXT NOT NULL,
        description TEXT NOT NULL,
        is_confidential INTEGER DEFAULT 1,
        status TEXT DEFAULT 'Pending Review',
        hod_response TEXT,
        resolved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transcripts (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        semester_name TEXT NOT NULL,
        gpa REAL NOT NULL,
        credits_earned INTEGER NOT NULL,
        courses_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
        id SERIAL PRIMARY KEY,
        enrollment_id INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        session_number INTEGER NOT NULL,
        session_date TEXT NOT NULL,
        topic TEXT NOT NULL,
        mode TEXT DEFAULT 'In-Person',
        status TEXT NOT NULL,
        remarks TEXT DEFAULT '',
        marked_by TEXT DEFAULT 'Instructor',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS module_progress (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
        is_completed INTEGER DEFAULT 1,
        completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, module_id)
    );

    CREATE TABLE IF NOT EXISTS faculty_consultations (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        faculty_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slot_date TEXT NOT NULL,
        slot_time TEXT NOT NULL,
        topic TEXT NOT NULL,
        status TEXT DEFAULT 'Confirmed',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS timetable_entries (
        id SERIAL PRIMARY KEY,
        course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
        course_code TEXT NOT NULL,
        course_title TEXT NOT NULL,
        teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        teacher_name TEXT NOT NULL,
        semester INTEGER DEFAULT 5,
        program_code TEXT DEFAULT 'BSRAI',
        section TEXT DEFAULT 'A',
        day TEXT NOT NULL,
        time_slot TEXT NOT NULL,
        room TEXT DEFAULT 'Room 1',
        mode TEXT DEFAULT 'In-Person'
    );

    CREATE TABLE IF NOT EXISTS stored_files (
        file_key TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER DEFAULT 0,
        data_b64 TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS password_resets (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        code TEXT NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS quizzes (
        id SERIAL PRIMARY KEY,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        teacher_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        instructions TEXT DEFAULT '',
        quiz_type TEXT NOT NULL DEFAULT 'mcq',
        questions_json TEXT DEFAULT '[]',
        attachment_file TEXT,
        attachment_filename TEXT,
        start_time TIMESTAMP NOT NULL,
        end_time TIMESTAMP NOT NULL,
        duration_minutes INTEGER NOT NULL DEFAULT 20,
        total_marks REAL DEFAULT 10.0,
        max_violations INTEGER DEFAULT 3,
        options_json TEXT DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE quizzes ADD COLUMN IF NOT EXISTS options_json TEXT DEFAULT '{}';

    CREATE TABLE IF NOT EXISTS quiz_attempts (
        id SERIAL PRIMARY KEY,
        quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NOT NULL,
        submitted_at TIMESTAMP,
        answers_json TEXT DEFAULT '{}',
        stored_file TEXT,
        file_name TEXT,
        score REAL,
        status TEXT DEFAULT 'in_progress',
        violation_count INTEGER DEFAULT 0,
        violation_log_json TEXT DEFAULT '[]',
        feedback TEXT DEFAULT '',
        UNIQUE(quiz_id, student_id)
    );

    CREATE TABLE IF NOT EXISTS course_grade_schemes (
        id SERIAL PRIMARY KEY,
        course_id INTEGER UNIQUE NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        components_json TEXT NOT NULL DEFAULT '[]',
        updated_by INTEGER REFERENCES users(id),
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS student_results (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        semester INTEGER NOT NULL DEFAULT 5,
        academic_year TEXT DEFAULT '2026',
        components_marks_json TEXT NOT NULL DEFAULT '[]',
        total_percentage REAL NOT NULL DEFAULT 0.0,
        letter_grade TEXT NOT NULL DEFAULT 'F',
        gpa_points REAL NOT NULL DEFAULT 0.0,
        uploaded_by INTEGER REFERENCES users(id),
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(student_id, course_id)
    );

    CREATE TABLE IF NOT EXISTS paper_review_applications (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        result_id INTEGER NOT NULL REFERENCES student_results(id) ON DELETE CASCADE,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        semester INTEGER NOT NULL DEFAULT 5,
        application_text TEXT NOT NULL,
        reason TEXT DEFAULT '',
        status TEXT DEFAULT 'Pending HOD Review',
        hod_remarks TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        reviewed_at TIMESTAMP
    );
    """)
    conn.commit()


def init_db():
    """Ensures schema exists in Neon PostgreSQL."""
    conn = get_db()
    try:
        create_schema(conn)
    finally:
        conn.close()
