"""
Database schema and mock data initialization for Slate.
Preserves existing functionality and adds:
- Role-based authentication & sessions
- Online virtual classes & participants & monitoring
- File-based AI assignment submissions & documents
- Semester enrollment management & course issuance
- Subject-wise attendance tracking & filtered admit cards with HOD eligibility overrides
"""
import sqlite3
import json
import os
import shutil
import hashlib
from datetime import datetime, timedelta

BUNDLED_DB_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lms.db")
if os.environ.get("VERCEL"):
    DB_FILE = "/tmp/lms.db"
    if not os.path.exists(DB_FILE) and os.path.exists(BUNDLED_DB_FILE):
        shutil.copy2(BUNDLED_DB_FILE, DB_FILE)
else:
    DB_FILE = BUNDLED_DB_FILE

def get_db():
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    return conn

def hash_password(password: str) -> str:
    """Hash password with sha256 for secure local storage."""
    return hashlib.sha256(password.encode('utf-8')).hexdigest()

def init_db():
    conn = get_db()
    cursor = conn.cursor()

    # Drop existing tables to ensure clean updated schema
    cursor.executescript("""
    DROP TABLE IF EXISTS faculty_consultations;
    DROP TABLE IF EXISTS module_progress;
    DROP TABLE IF EXISTS attendance_logs;
    DROP TABLE IF EXISTS class_messages;
    DROP TABLE IF EXISTS class_participants;
    DROP TABLE IF EXISTS online_classes;
    DROP TABLE IF EXISTS student_course_enrollments;
    DROP TABLE IF EXISTS offered_courses;
    DROP TABLE IF EXISTS enrollment_settings;
    DROP TABLE IF EXISTS admit_card_overrides;
    DROP TABLE IF EXISTS admit_card_settings;
    DROP TABLE IF EXISTS sessions;
    DROP TABLE IF EXISTS submissions;
    DROP TABLE IF EXISTS assignments;
    DROP TABLE IF EXISTS modules;
    DROP TABLE IF EXISTS enrollments;
    DROP TABLE IF EXISTS courses;
    DROP TABLE IF EXISTS complaints;
    DROP TABLE IF EXISTS announcements;
    DROP TABLE IF EXISTS fee_records;
    DROP TABLE IF EXISTS admit_cards;
    DROP TABLE IF EXISTS transcripts;
    DROP TABLE IF EXISTS users;

    -- 1. Users table with secure authentication
    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        identifier TEXT UNIQUE NOT NULL, -- Roll No for student/cr, employee ID for staff
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        password_hash TEXT,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL, -- 'student', 'cr', 'teacher', 'hod', 'admin'
        is_cr INTEGER DEFAULT 0,
        department TEXT DEFAULT 'Computer Science & IT',
        section TEXT DEFAULT 'CS-5A',
        semester INTEGER DEFAULT 5,
        phone TEXT,
        office_room TEXT,
        office_hours TEXT,
        bio TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- 2. Sessions table
    CREATE TABLE sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
    );

    -- 3. Courses table
    CREATE TABLE courses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        department TEXT NOT NULL,
        credit_hours INTEGER NOT NULL,
        semester INTEGER NOT NULL,
        section TEXT NOT NULL,
        teacher_id INTEGER,
        description TEXT,
        room TEXT,
        schedule TEXT,
        FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    -- 4. Current Semester Enrollments (with Subject-Wise Attendance)
    CREATE TABLE enrollments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        course_id INTEGER NOT NULL,
        classes_held INTEGER DEFAULT 24,
        classes_attended INTEGER DEFAULT 21,
        attendance_pct INTEGER DEFAULT 88,
        midterm_marks REAL DEFAULT 24.5,
        sessional_marks REAL DEFAULT 22.0,
        final_marks REAL DEFAULT 41.0,
        total_marks REAL DEFAULT 87.5,
        grade TEXT DEFAULT 'A',
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    -- 5. Modules table
    CREATE TABLE modules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        course_id INTEGER NOT NULL,
        week_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        resources_json TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    -- 6. Assignments table
    CREATE TABLE assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        course_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        max_marks INTEGER DEFAULT 100,
        ai_threshold_pct INTEGER DEFAULT 20, -- Teacher max allowed AI percentage
        due_date DATETIME NOT NULL,
        attachment_name TEXT,
        attachment_content TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    -- 7. Submissions table (File-based with extracted text & AI score)
    CREATE TABLE submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        assignment_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        content TEXT,
        file_name TEXT,
        file_path TEXT,
        file_size INTEGER DEFAULT 0,
        ai_score_pct REAL DEFAULT 0.0,
        human_score_pct REAL DEFAULT 100.0,
        ai_classification TEXT DEFAULT 'Low AI indicators',
        ai_flagged_reason TEXT,
        submission_date DATETIME DEFAULT CURRENT_TIMESTAMP,
        marks REAL,
        feedback TEXT,
        status TEXT DEFAULT 'Submitted',
        graded_by INTEGER,
        FOREIGN KEY (assignment_id) REFERENCES assignments(id),
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (graded_by) REFERENCES users(id)
    );

    -- 8. Online Classes table
    CREATE TABLE online_classes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        course_id INTEGER NOT NULL,
        teacher_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        meeting_code TEXT UNIQUE NOT NULL,
        scheduled_time TEXT NOT NULL,
        status TEXT DEFAULT 'scheduled', -- 'scheduled', 'live', 'ended'
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        ended_at DATETIME,
        FOREIGN KEY (course_id) REFERENCES courses(id),
        FOREIGN KEY (teacher_id) REFERENCES users(id)
    );

    -- 9. Online Class Participants table
    CREATE TABLE class_participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        class_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        role_in_class TEXT NOT NULL, -- 'host', 'student', 'monitor'
        is_muted INTEGER DEFAULT 0,
        is_video_off INTEGER DEFAULT 0,
        joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        left_at DATETIME,
        FOREIGN KEY (class_id) REFERENCES online_classes(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
    );

    -- 10. Online Class Live Messages table
    CREATE TABLE class_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        class_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (class_id) REFERENCES online_classes(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
    );

    -- 11. Semester Enrollment Management (Admin Controlled)
    CREATE TABLE enrollment_settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        semester_name TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        is_enabled INTEGER DEFAULT 0, -- 0 = closed, 1 = open
        announcement_notes TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- 12. Issued / Offered Courses for Upcoming Semester
    CREATE TABLE offered_courses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL,
        title TEXT NOT NULL,
        department TEXT NOT NULL,
        credit_hours INTEGER NOT NULL,
        semester INTEGER NOT NULL,
        teacher_name TEXT NOT NULL,
        description TEXT,
        is_published INTEGER DEFAULT 1
    );

    -- 13. Student Registrations in Upcoming Semester Courses
    CREATE TABLE student_course_enrollments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        offered_course_id INTEGER NOT NULL,
        enrolled_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (offered_course_id) REFERENCES offered_courses(id)
    );

    -- 14. Admit Card Settings (Admin & HOD Controlled)
    CREATE TABLE admit_card_settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        exam_type TEXT UNIQUE NOT NULL, -- 'midterm', 'final'
        semester_name TEXT NOT NULL,
        is_issued INTEGER DEFAULT 0, -- 0 = unavailable, 1 = issued
        issued_at DATETIME,
        issued_by INTEGER,
        FOREIGN KEY (issued_by) REFERENCES users(id)
    );

    -- 15. Admit Card HOD Overrides & Audit Trail
    CREATE TABLE admit_card_overrides (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        course_id INTEGER DEFAULT NULL, -- NULL = all subjects for exam_type; specific ID = single subject waiver
        exam_type TEXT NOT NULL, -- 'midterm', 'final', 'both'
        override_attendance INTEGER DEFAULT 0,
        override_fee INTEGER DEFAULT 0,
        reason TEXT NOT NULL,
        overridden_by INTEGER NOT NULL, -- HOD or Admin user id
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (course_id) REFERENCES courses(id),
        FOREIGN KEY (overridden_by) REFERENCES users(id)
    );

    -- 16. Admit Cards Details
    CREATE TABLE admit_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        semester INTEGER NOT NULL,
        exam_type TEXT NOT NULL DEFAULT 'midterm', -- 'midterm', 'final'
        exam_title TEXT NOT NULL,
        exam_center TEXT NOT NULL,
        seat_no TEXT NOT NULL,
        issue_date TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        instructions TEXT NOT NULL,
        FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- 17. Announcements table
    CREATE TABLE announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        course_id INTEGER,
        author_id INTEGER NOT NULL,
        author_role TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        target_scope TEXT DEFAULT 'Course',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (author_id) REFERENCES users(id)
    );

    -- 18. Complaints to HOD table
    CREATE TABLE complaints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        category TEXT NOT NULL,
        subject TEXT NOT NULL,
        description TEXT NOT NULL,
        is_confidential INTEGER DEFAULT 0,
        status TEXT DEFAULT 'Pending',
        hod_remarks TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        resolved_at DATETIME,
        FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- 19. Fee Records table
    CREATE TABLE fee_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        semester INTEGER NOT NULL,
        challan_no TEXT UNIQUE NOT NULL,
        tuition_fee REAL NOT NULL,
        lab_charges REAL NOT NULL,
        exam_fee REAL NOT NULL,
        library_fee REAL NOT NULL,
        total_amount REAL NOT NULL,
        due_date TEXT NOT NULL,
        status TEXT DEFAULT 'Pending', -- 'Paid', 'Pending'
        paid_date TEXT,
        FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- 20. Transcripts table
    CREATE TABLE transcripts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        cgpa REAL NOT NULL,
        completed_credits INTEGER NOT NULL,
        degree_title TEXT NOT NULL,
        issue_date TEXT NOT NULL,
        records_json TEXT NOT NULL,
        FOREIGN KEY (student_id) REFERENCES users(id)
    );

    -- 21. Lecture-by-Lecture Subject Attendance Logs
    CREATE TABLE attendance_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        enrollment_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        course_id INTEGER NOT NULL,
        session_number INTEGER NOT NULL,
        session_date TEXT NOT NULL,
        topic TEXT NOT NULL,
        mode TEXT DEFAULT 'In-Person', -- 'In-Person', 'Virtual'
        status TEXT NOT NULL, -- 'Present', 'Absent', 'Late', 'Excused'
        remarks TEXT DEFAULT '',
        marked_by TEXT DEFAULT 'Course Instructor',
        FOREIGN KEY (enrollment_id) REFERENCES enrollments(id),
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (course_id) REFERENCES courses(id)
    );

    -- 22. Module Completion Progress
    CREATE TABLE module_progress (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        module_id INTEGER NOT NULL,
        is_completed INTEGER DEFAULT 1,
        completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, module_id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (module_id) REFERENCES modules(id)
    );

    -- 23. Faculty Consultation Bookings
    CREATE TABLE faculty_consultations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        faculty_id INTEGER NOT NULL,
        slot_date TEXT NOT NULL,
        slot_time TEXT NOT NULL,
        topic TEXT NOT NULL,
        status TEXT DEFAULT 'Confirmed',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (student_id) REFERENCES users(id),
        FOREIGN KEY (faculty_id) REFERENCES users(id)
    );
    """)

    seed_data(cursor)
    conn.commit()
    conn.close()
    print("Database initialized & populated with Slate data!")

def seed_data(cursor):
    # 1. Users
    users_data = [
        # Student 1 (Bilal Ahmed - Regular Student, 4 subjects >= 88%, 1 subject [HU-302] at 62% < 75%)
        ("FA22-BCS-042", "fa22-bcs-042@student.slate.edu.pk", "student123", hash_password("student123"), "Bilal Ahmed", "student", 0, "Computer Science & IT", "CS-5A", 5, "+92 301 5551234", "N/A", "N/A", "5th semester BS Computer Science student on Slate."),
        # Student 2 (Ayesha Malik - CR, 94% attendance across all 5 subjects, fee paid)
        ("FA22-BCS-089", "fa22-bcs-089@student.slate.edu.pk", "cr123", hash_password("cr123"), "Ayesha Malik", "cr", 1, "Computer Science & IT", "CS-5A", 5, "+92 322 8884321", "N/A", "N/A", "Class Representative (CR) for Section CS-5A. Liaison between faculty, HOD and students."),
        # Student 3 (Zubair Tariq - Short attendance (<75%), fee pending -> Demonstrates HOD Override!)
        ("FA22-BCS-105", "fa22-bcs-105@student.slate.edu.pk", "student123", hash_password("student123"), "Zubair Tariq", "student", 0, "Computer Science & IT", "CS-5A", 5, "+92 333 4449876", "N/A", "N/A", "Enthusiastic CS student specializing in Data Science and Cloud Infrastructure."),
        # Teacher 1 (Dr. Asim Farooq)
        ("EMP-CS-101", "prof.asim@slate.edu.pk", "teacher123", hash_password("teacher123"), "Dr. Asim Farooq", "teacher", 0, "Computer Science & IT", "Faculty", 0, "+92 42 111-865-865 Ext 301", "Room 304, CS Faculty Block", "Mon & Wed: 02:00 PM - 04:00 PM", "Associate Professor in CS. PhD in Artificial Intelligence & Machine Learning. Research focused on NLP and Deep Learning."),
        # Teacher 2 (Prof. Sarah Khan)
        ("EMP-CS-108", "prof.sarah@slate.edu.pk", "teacher123", hash_password("teacher123"), "Prof. Sarah Khan", "teacher", 0, "Computer Science & IT", "Faculty", 0, "+92 42 111-865-865 Ext 308", "Room 211, CS Faculty Block", "Tue & Thu: 11:00 AM - 01:00 PM", "Assistant Professor. Research in High-Performance Distributed Systems & Database Optimization."),
        # Teacher 3 (Dr. Zeeshan Tariq)
        ("EMP-CS-115", "prof.zeeshan@slate.edu.pk", "teacher123", hash_password("teacher123"), "Dr. Zeeshan Tariq", "teacher", 0, "Computer Science & IT", "Faculty", 0, "+92 42 111-865-865 Ext 315", "Room 105, IT Block", "Fri: 09:00 AM - 12:00 PM", "Senior Lecturer. Specializes in Algorithms, Graph Theory, and Advanced Data Structures."),
        # HOD (Dr. M. Haris)
        ("HOD-CS-001", "hod.cs@slate.edu.pk", "hod123", hash_password("hod123"), "Dr. M. Haris", "hod", 0, "Computer Science & IT", "Administration", 0, "+92 42 111-865-865 Ext 101", "HOD Office, Ground Floor, CS Wing", "Daily: 10:00 AM - 12:00 PM (By Appointment)", "Head of Computer Science & Information Technology Department. Oversees academic standards, student affairs, and research directives."),
        # Admin (Registrar Admin Office)
        ("ADMIN-SLATE-01", "admin@slate.edu.pk", "admin123", hash_password("admin123"), "Registrar Admin Office", "admin", 0, "Central Administration", "Registrar", 0, "+92 42 111-865-865 Ext 005", "Registrar Office, Main Admin Complex", "Mon - Fri: 08:30 AM - 04:30 PM", "Slate platform governance and institutional registrar administration.")
    ]

    cursor.executemany("""
    INSERT INTO users (identifier, email, password, password_hash, full_name, role, is_cr, department, section, semester, phone, office_room, office_hours, bio)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, users_data)

    # 2. Courses
    courses_data = [
        ("AI-402", "Artificial Intelligence & Heuristics", "Computer Science & IT", 4, 5, "CS-5A", 4, "Core concepts of Intelligent Agents, Heuristic Search, Adversarial Search, CSP, and introductory Machine Learning.", "CS Lab 3", "Mon & Wed 09:00 AM - 11:00 AM"),
        ("CS-301", "Design & Analysis of Algorithms", "Computer Science & IT", 3, 5, "CS-5A", 6, "Asymptotic analysis, divide-and-conquer, dynamic programming, greedy methods, and graph algorithms.", "Lecture Hall B-12", "Tue & Thu 11:30 AM - 01:00 PM"),
        ("CS-305", "Database Systems & Implementation", "Computer Science & IT", 4, 5, "CS-5A", 5, "Relational modeling, SQL, normalization, index structures, query optimization, and transaction ACID properties.", "CS Lab 1", "Tue & Fri 09:00 AM - 10:30 AM"),
        ("SE-401", "Software Engineering & Architecture", "Computer Science & IT", 3, 5, "CS-5A", 4, "Agile practices, software design patterns, architectural styles, CI/CD, and quality assurance.", "Hall C-04", "Wed & Fri 02:00 PM - 03:30 PM"),
        ("HU-302", "Technical & Business Writing", "Humanities & Sciences", 3, 5, "CS-5A", 5, "Research paper formulation, technical documentation, business communication, and formal proposals.", "Room 208", "Thu 02:00 PM - 04:30 PM")
    ]

    cursor.executemany("""
    INSERT INTO courses (code, title, department, credit_hours, semester, section, teacher_id, description, room, schedule)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, courses_data)

    # 3. Current Semester Enrollments (Subject-wise attendance tracking)
    enrollments_data = [
        # Bilal Ahmed (ID 1 - 4 courses >= 88%, 1 course [HU-302] at 62% < 75% to demonstrate subject-level filtering!)
        (1, 1, 24, 22, 92, 23.5, 22.0, 42.0, 87.5, "A"),
        (1, 2, 24, 21, 88, 21.0, 23.0, 39.5, 83.5, "B+"),
        (1, 3, 20, 19, 95, 24.0, 24.0, 44.0, 92.0, "A+"),
        (1, 4, 20, 18, 90, 22.5, 21.5, 41.0, 85.0, "A-"),
        (1, 5, 24, 15, 62, 20.0, 22.0, 38.0, 80.0, "B+"),

        # Ayesha Malik (ID 2 - CR - all 5 subjects >= 89% attendance)
        (2, 1, 24, 23, 96, 24.5, 24.0, 45.0, 93.5, "A+"),
        (2, 2, 18, 17, 94, 23.0, 24.0, 43.0, 90.0, "A"),
        (2, 3, 24, 24, 98, 25.0, 25.0, 46.0, 96.0, "A+"),
        (2, 4, 22, 20, 91, 23.0, 22.0, 42.0, 87.0, "A"),
        (2, 5, 18, 16, 89, 21.5, 23.0, 40.0, 84.5, "B+"),

        # Zubair Tariq (ID 3 - <75% attendance across subjects + fee pending -> requires HOD override!)
        (3, 1, 24, 16, 68, 19.5, 20.0, 36.0, 75.5, "B"),
        (3, 2, 24, 15, 65, 18.0, 21.0, 35.0, 74.0, "B"),
        (3, 3, 24, 17, 70, 21.0, 22.0, 38.0, 81.0, "B+"),
        (3, 4, 24, 16, 66, 19.0, 20.5, 37.0, 76.5, "B"),
        (3, 5, 24, 16, 68, 17.5, 19.0, 34.0, 70.5, "C+")
    ]

    cursor.executemany("""
    INSERT INTO enrollments (student_id, course_id, classes_held, classes_attended, attendance_pct, midterm_marks, sessional_marks, final_marks, total_marks, grade)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, enrollments_data)

    # 4. Modules (Rich Interactive Content across all 5 Courses)
    modules_data = [
        (1, 1, "Module 01: Foundations of Intelligent Agents", 
         "Exploration of rational agents, PEAS environments, reflex agents, goal-based architectures, and state representations.",
         json.dumps([
             {
                 "title": "Lecture 01 - Intelligent Agents Architecture (Slides)", "type": "pdf", "size": "3.8 MB", "file": "AI_Lec01_Agents.pdf",
                 "slides": [
                     {"heading": "1. What is an Intelligent Agent?", "bullets": ["An agent perceives its environment through sensors and acts upon it using actuators.", "Rationality maximizes expected performance measure given percept sequence.", "Autonomy means relying on learned experience rather than only prior designer knowledge."]},
                     {"heading": "2. PEAS Task Environment Framework", "bullets": ["Performance Measure: Safety, speed, legal compliance, passenger comfort.", "Environment: Urban roads, traffic signals, pedestrians, weather.", "Actuators & Sensors: Steering, throttle, brakes; LiDAR, cameras, GPS."]},
                     {"heading": "3. Taxonomy of Agent Programs", "bullets": ["Simple Reflex Agents: Condition-action rules on current percept only.", "Model-Based Reflex Agents: Maintain internal world state for partial observability.", "Goal-Based & Utility-Based Agents: Plan sequences and compare trade-offs."]}
                 ]
             },
             {
                 "title": "PEAS Specification & Environment Types Reference", "type": "doc", "size": "1.2 MB", "file": "PEAS_Reference_Notes.txt",
                 "content": "PEAS REFERENCE SHEET (AI-402)\n================================\n1. Observability: Fully observable vs Partially observable (e.g., Poker, Autonomous Car).\n2. Determinism: Deterministic vs Stochastic (uncertain outcomes or exogenous events).\n3. Episodic vs Sequential: Does the current action affect future decisions?\n4. Static vs Dynamic: Does the environment change while the agent deliberates?\n5. Discrete vs Continuous: Finite percepts/actions vs continuous state variables."
             },
             {
                 "title": "Recorded Session: Agent Paradigms in Modern Robotics", "type": "video", "size": "45 mins", "file": "https://stream.slate.edu.pk/ai402/lec1",
                 "duration": "45:18",
                 "chapters": [
                     {"time": "00:00", "title": "Course Introduction & Rationality"},
                     {"time": "12:40", "title": "PEAS Case Study: Autonomous Warehouse AGVs"},
                     {"time": "28:15", "title": "Utility Functions & Learning Agents"}
                 ]
             },
             {
                 "title": "Self-Check Quiz: Agent Architectures & PEAS", "type": "quiz", "size": "3 Questions", "file": "Module01_SelfCheck.json",
                 "questions": [
                     {"q": "Which environment property applies when the world changes while the agent is thinking?", "options": ["Static", "Dynamic", "Episodic", "Discrete"], "answer": 1, "explain": "A dynamic environment evolves independently while the agent deliberates."},
                     {"q": "A simple reflex agent chooses actions based solely on:", "options": ["Complete percept history", "Current percept only", "Utility maximization", "Future goal trees"], "answer": 1, "explain": "Simple reflex agents map the current percept directly to an action without internal state."}
                 ]
             }
         ])),
        (1, 2, "Module 02: Uninformed & Informed Heuristic Search", 
         "BFS, DFS, Uniform Cost Search, Greedy Best-First Search, A* admissibility, and consistency analysis with heuristics.",
         json.dumps([
             {
                 "title": "Lecture 02 - A* Search Algorithm & Proof of Optimality", "type": "pdf", "size": "4.5 MB", "file": "AI_Lec02_AStar.pdf",
                 "slides": [
                     {"heading": "1. Evaluation Function f(n) = g(n) + h(n)", "bullets": ["g(n): Exact path cost from start node to node n.", "h(n): Heuristic estimated cost from n to nearest goal.", "A* expands nodes in order of lowest f(n) using a min-heap priority queue."]},
                     {"heading": "2. Admissibility & Consistency", "bullets": ["Admissible heuristic: 0 <= h(n) <= h*(n) (never overestimates true cost).", "Consistent (Monotone): h(n) <= c(n, a, n') + h(n').", "Theorem: If h(n) is consistent, A* graph search is guaranteed optimal."]},
                     {"heading": "3. Dominant Heuristics for 8-Puzzle", "bullets": ["h1: Number of misplaced tiles (weaker, expands more nodes).", "h2: Sum of Manhattan distances (dominates h1, always >= h1).", "Both h1 and h2 are admissible and consistent."]}
                 ]
             },
             {
                 "title": "Python Implementation of 8-Puzzle using Manhattan Distance", "type": "code", "size": "45 KB", "file": "astar_8puzzle_starter.py",
                 "language": "python",
                 "code": "import heapq\n\ndef manhattan_distance(state, goal=(1,2,3,4,5,6,7,8,0)):\n    dist = 0\n    for idx, val in enumerate(state):\n        if val == 0:\n            continue\n        goal_idx = goal.index(val)\n        r1, c1 = divmod(idx, 3)\n        r2, c2 = divmod(goal_idx, 3)\n        dist += abs(r1 - r2) + abs(c1 - c2)\n    return dist\n\ndef astar_solve(start):\n    pq = [(manhattan_distance(start), 0, start, [])]\n    visited = {}\n    while pq:\n        f, g, state, path = heapq.heappop(pq)\n        if state == (1,2,3,4,5,6,7,8,0):\n            return path, g\n        if state in visited and visited[state] <= g:\n            continue\n        visited[state] = g\n    return None, -1"
             },
             {"title": "Interactive Search Tree Visualizer Tool", "type": "link", "size": "Web App", "file": "https://visualgo.net/en/sssp"}
         ])),
        (1, 3, "Module 03: Adversarial Search & Game Playing", 
         "Minimax formulation, alpha-beta pruning optimization, evaluation functions, and game tree depth cutoff techniques.",
         json.dumps([
             {
                 "title": "Lecture 03 - Minimax & Alpha-Beta Cutoffs", "type": "pdf", "size": "3.2 MB", "file": "AI_Lec03_Minimax.pdf",
                 "slides": [
                     {"heading": "1. Zero-Sum Two-Player Games", "bullets": ["MAX aims to maximize utility; MIN aims to minimize MAX's outcome.", "Minimax complexity is O(b^m) time and O(bm) space."]},
                     {"heading": "2. Alpha-Beta Pruning", "bullets": ["Alpha: best already explored option along path for MAX.", "Beta: best already explored option along path for MIN.", "Prune subtree immediately whenever alpha >= beta; optimal move ordering reduces search to O(b^(m/2))."]}
                 ]
             },
             {
                 "title": "Practice Problems: Alpha-Beta Tracing with Solutions", "type": "doc", "size": "1.9 MB", "file": "AlphaBeta_Practice_Set.txt",
                 "content": "ALPHA-BETA PRUNING WORKED EXAMPLE\n===================================\nRoot (MAX) -> Children B(MIN), C(MIN)\nB evaluates leaves [3, 12, 8] -> B returns 3. Root updates alpha = 3.\nC evaluates first leaf [2] -> C's beta becomes 2.\nSince alpha (3) >= beta (2), remaining leaves of C [4, 6] are PRUNED!\nFinal Root Minimax Value = 3."
             }
         ])),
        (2, 1, "Module 01: Asymptotic Complexity & Recurrence Relations",
         "Big-O, Theta, Omega bounds, recursion trees, substitution method, and the three cases of the Master Theorem.",
         json.dumps([
             {
                 "title": "Lecture 01 - Master Theorem & Divide-and-Conquer", "type": "pdf", "size": "2.9 MB", "file": "CS301_Lec01_MasterTheorem.pdf",
                 "slides": [
                     {"heading": "1. Master Theorem Form: T(n) = aT(n/b) + f(n)", "bullets": ["Case 1: f(n) = O(n^(log_b(a) - eps)) => T(n) = Theta(n^log_b(a)).", "Case 2: f(n) = Theta(n^log_b(a)) => T(n) = Theta(n^log_b(a) * log n).", "Case 3: f(n) = Omega(n^(log_b(a) + eps)) with regularity => T(n) = Theta(f(n))."]},
                     {"heading": "2. Common Recurrences", "bullets": ["Merge Sort: T(n) = 2T(n/2) + Theta(n) => Theta(n log n).", "Binary Search: T(n) = T(n/2) + Theta(1) => Theta(log n)."]}
                 ]
             },
             {
                 "title": "Recorded Workshop: Solving Tough Recurrences", "type": "video", "size": "38 mins", "file": "https://stream.slate.edu.pk/cs301/lec1",
                 "duration": "38:10",
                 "chapters": [
                     {"time": "00:00", "title": "Asymptotic Notations Recap"},
                     {"time": "14:20", "title": "Recursion Tree Visual Proof"},
                     {"time": "26:45", "title": "Master Theorem Edge Cases"}
                 ]
             }
         ])),
        (2, 2, "Module 02: Dynamic Programming & Memoization",
         "Optimal substructure, overlapping subproblems, Longest Increasing Subsequence (LIS), and 0/1 Knapsack optimization.",
         json.dumps([
             {
                 "title": "Longest Increasing Subsequence O(n log n) Solution", "type": "code", "size": "18 KB", "file": "lis_nlogn.py",
                 "language": "python",
                 "code": "import bisect\n\ndef length_of_lis(nums):\n    tails = []\n    for x in nums:\n        pos = bisect.bisect_left(tails, x)\n        if pos == len(tails):\n            tails.append(x)\n        else:\n            tails[pos] = x\n    return len(tails)\n\nprint('LIS length:', length_of_lis([10, 9, 2, 5, 3, 7, 101, 18]))"
             },
             {
                 "title": "DP Table Formulation Cheatsheet", "type": "doc", "size": "900 KB", "file": "DP_Cheatsheet.txt",
                 "content": "DYNAMIC PROGRAMMING DESIGN STEPS\n================================\n1. Define state clearly (e.g., dp[i][w] = max value using first i items with capacity w).\n2. Establish base cases (dp[0][*] = 0).\n3. Write recurrence transition carefully.\n4. Optimize space with rolling 1D array when only previous row is needed."
             }
         ])),
        (3, 1, "Module 01: Relational Data Model & Integrity Constraints",
         "Entities, attributes, primary keys, foreign keys, referential integrity, and relational algebra operations.",
         json.dumps([
             {
                 "title": "Lecture 01 - Relational Algebra Fundamentals", "type": "pdf", "size": "3.1 MB", "file": "DB_Lec01_Relational.pdf",
                 "slides": [
                     {"heading": "1. Core Relational Algebra Operators", "bullets": ["Selection (sigma): Filters rows matching a predicate.", "Projection (pi): Selects specific columns and removes duplicates.", "Natural Join (bowtie): Combines tuples on common attributes."]},
                     {"heading": "2. Referential Integrity Rules", "bullets": ["Foreign keys must match an existing primary key or be NULL.", "Cascade vs Restrict delete policies prevent orphan records."]}
                 ]
             },
             {
                 "title": "PostgreSQL Setup & Schema Creation Script", "type": "code", "size": "12 KB", "file": "hospital_schema.sql",
                 "language": "sql",
                 "code": "CREATE TABLE patients (\n  patient_id SERIAL PRIMARY KEY,\n  full_name VARCHAR(120) NOT NULL,\n  dob DATE NOT NULL\n);\n\nCREATE TABLE appointments (\n  appt_id SERIAL PRIMARY KEY,\n  patient_id INT REFERENCES patients(patient_id) ON DELETE CASCADE,\n  scheduled_at TIMESTAMP NOT NULL\n);\nCREATE INDEX idx_appt_patient ON appointments(patient_id);"
             }
         ])),
        (3, 2, "Module 02: Normalization (1NF to BCNF) & Index Tuning",
         "Functional dependencies, Armstrong's axioms, lossless-join decomposition, BCNF, and B+ Tree indexing.",
         json.dumps([
             {
                 "title": "Lecture 02 - Lossless BCNF Decomposition Guide", "type": "doc", "size": "1.4 MB", "file": "BCNF_Normalization_Notes.txt",
                 "content": "BOYCE-CODD NORMAL FORM (BCNF)\n==============================\nA relation R is in BCNF if for every non-trivial functional dependency X -> Y, X is a superkey of R.\nAlgorithm:\n- Find a violating FD X -> Y where X is not a superkey.\n- Decompose R into R1 = (X U Y) and R2 = (R - Y).\n- Repeat until all decomposed relations satisfy BCNF."
             },
             {
                 "title": "Self-Check Quiz: Normal Forms & Indexing", "type": "quiz", "size": "2 Questions", "file": "DB_Module02_Quiz.json",
                 "questions": [
                     {"q": "Which normal form eliminates transitive dependencies of non-prime attributes?", "options": ["1NF", "2NF", "3NF", "4NF"], "answer": 2, "explain": "Third Normal Form (3NF) removes transitive dependencies on candidate keys."},
                     {"q": "Which index structure is most commonly used for range queries in relational DBMS?", "options": ["Hash Index", "B+ Tree", "Bitmap Index", "Linked List"], "answer": 1, "explain": "B+ Trees keep sorted leaf pointers linked sequentially, making range scans fast."}
                 ]
             }
         ])),
        (4, 1, "Module 01: Agile Engineering & Architectural Patterns",
         "Scrum sprints, clean architecture, MVC vs Microservices, SOLID principles, and automated CI/CD pipelines.",
         json.dumps([
             {
                 "title": "Lecture 01 - SOLID Principles & Clean Architecture", "type": "pdf", "size": "2.6 MB", "file": "SE401_Lec01_SOLID.pdf",
                 "slides": [
                     {"heading": "1. SOLID Design Principles", "bullets": ["Single Responsibility: One reason to change per module.", "Open/Closed: Extend behavior without modifying core logic.", "Dependency Inversion: Depend on abstractions, not concrete implementations."]},
                     {"heading": "2. CI/CD Quality Gates", "bullets": ["Automated unit/integration tests run on every pull request.", "Static linting and security scanning block regressions early."]}
                 ]
             },
             {
                 "title": "Recorded Session: Designing Scalable Microservices", "type": "video", "size": "42 mins", "file": "https://stream.slate.edu.pk/se401/lec1",
                 "duration": "42:00",
                 "chapters": [
                     {"time": "00:00", "title": "Monolith vs Modular Services"},
                     {"time": "18:30", "title": "API Gateways & Event Buses"},
                     {"time": "31:00", "title": "Observability & Circuit Breakers"}
                 ]
             }
         ])),
        (5, 1, "Module 01: Technical Writing Clarity & IEEE Structuring",
         "Audience analysis, concise engineering prose, IEEE abstract formulation, and visual data presentation.",
         json.dumps([
             {
                 "title": "Lecture 01 - Structuring Technical Proposals & Abstracts", "type": "pdf", "size": "1.8 MB", "file": "HU302_Lec01_Proposals.pdf",
                 "slides": [
                     {"heading": "1. Four Pillars of Technical Prose", "bullets": ["Clarity: Prefer active voice and concrete verbs.", "Conciseness: Eliminate redundant filler phrases.", "Precision: Use measurable units and unambiguous terms.", "Tone: Objective, formal, and evidence-backed."]},
                     {"heading": "2. IEEE Abstract Anatomy", "bullets": ["Context & Problem Statement (1-2 sentences).", "Methodology & Architecture (1-2 sentences).", "Quantitative Results & Impact (1-2 sentences)."]}
                 ]
             },
             {
                 "title": "Sample Annotated Technical Report Template", "type": "doc", "size": "740 KB", "file": "Technical_Report_Template.txt",
                 "content": "TECHNICAL REPORT TEMPLATE (HU-302)\n====================================\n1. Executive Summary\n2. Problem Definition & Scope\n3. System Architecture & Methodology\n4. Empirical Evaluation & Error Analysis\n5. Conclusion & Future Recommendations"
             }
         ]))
    ]

    cursor.executemany("""
    INSERT INTO modules (course_id, week_number, title, description, resources_json)
    VALUES (?, ?, ?, ?, ?)
    """, modules_data)

    # 5. Assignments
    now = datetime.now()
    due_1 = (now + timedelta(days=4)).strftime("%Y-%m-%d 23:59")
    due_2 = (now + timedelta(days=9)).strftime("%Y-%m-%d 23:59")
    due_past = (now - timedelta(days=5)).strftime("%Y-%m-%d 23:59")

    assignments_data = [
        (1, "Assignment 02: Heuristic Evaluation & A* Implementation",
         "Implement A* search algorithm for the 15-puzzle problem comparing Manhattan Distance vs Nilson's Sequence Score. Provide full empirical analysis report comparing node expansions. Note: AI detection threshold is strictly enforced at 20%. Ensure your analysis is written independently.",
         100, 20, due_1, "AI402_Assignment_02_Prompt.pdf", "Question 1: Formulate the heuristic function h(n)..."),
        
        (1, "Assignment 01: Rational Agent PEAS Specifications",
         "Analyze four real-world robotic domains: Automated Warehouse Delivery, Medical Diagnosis Bot, Autonomous Harvest Drone, and Smart Power Grid. Tabulate PEAS characteristics and evaluate environment dimensions.",
         100, 15, due_past, "AI402_Assignment_01_Rubric.pdf", "Submit report in PDF format with environment taxonomy..."),

        (2, "Assignment 01: Asymptotic Recurrence & Dynamic Programming",
         "Solve divide-and-conquer recurrences using Master Theorem. Design an O(n log n) dynamic programming algorithm for the Longest Increasing Subsequence with space optimization.",
         50, 25, due_2, "CS301_HW1_Recurrences.pdf", "Include rigorous mathematical induction proofs..."),

        (3, "Assignment 02: Normalization to BCNF and Index Tuning",
         "Given the unnormalized university hospital relational schema, decompose into 3NF and BCNF preserving dependencies. Write SQL EXPLAIN scripts proving performance gain after composite indexing.",
         100, 20, due_1, "CS305_Assgt2_Schema_Design.pdf", "Submit SQL migration script and benchmark diagrams...")
    ]

    cursor.executemany("""
    INSERT INTO assignments (course_id, title, description, max_marks, ai_threshold_pct, due_date, attachment_name, attachment_content)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, assignments_data)

    # 6. Submissions
    submissions_data = [
        (2, 1, 
         "In this study, we analyzed the PEAS properties across autonomous warehouse robotics, medical triage agents, aerial crop monitoring drones, and municipal power distribution grids. Each environment is characterized by its degree of observability, determinism, dynamism, and whether it operates in discrete or continuous state spaces.\n\nFor warehouse AGVs, the environment is partially observable due to blind spots around aisle shelves, stochastic owing to mechanical traction slippage, and dynamic because human pickers navigate the floor simultaneously.",
         "Bilal_Ahmed_FA22_BCS_042_AI_Assignment1.pdf",
         "uploads/Bilal_Ahmed_FA22_BCS_042_AI_Assignment1.pdf",
         184200,
         12.0, 88.0, "Low AI indicators",
         "Verified authentic human authorship with natural structural variance.",
         (now - timedelta(days=6)).strftime("%Y-%m-%d %H:%M"),
         92.0, "Excellent depth of PEAS analysis. The distinction between episodic and sequential dynamics was exceptionally well articulated. Keep it up!", "Graded", 4),

        (2, 2,
         "This paper investigates the rational agent paradigm in four complex operational environments: automated logistics fulfillment, clinical diagnostic decision support, precision agricultural aerial survey, and smart micro-grid telemetry balancing.",
         "Ayesha_Malik_CR_AI_Assignment1.pdf",
         "uploads/Ayesha_Malik_CR_AI_Assignment1.pdf",
         162000,
         8.5, 91.5, "Low AI indicators",
         "High lexical diversity and natural sentence length variation.",
         (now - timedelta(days=6)).strftime("%Y-%m-%d %H:%M"),
         95.0, "Outstanding academic rigor and thorough environment classification. Model diagrams were very clear.", "Graded", 4)
    ]

    cursor.executemany("""
    INSERT INTO submissions (assignment_id, student_id, content, file_name, file_path, file_size, ai_score_pct, human_score_pct, ai_classification, ai_flagged_reason, submission_date, marks, feedback, status, graded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, submissions_data)

    # 7. Online Virtual Classes
    class_now = now.strftime("%Y-%m-%d %H:%M")
    class_tomorrow = (now + timedelta(days=1)).strftime("%Y-%m-%d 11:30")
    class_yesterday = (now - timedelta(days=1)).strftime("%Y-%m-%d 09:00")

    classes_data = [
        # Active LIVE class right now
        (1, 4, "AI-402: Live Session - A* Search Algorithm & Heuristic Admissibility",
         "Interactive virtual lecture demonstrating A* Manhattan distance vs Misplaced Tiles with code walk-through.",
         "SLATE-LIVE-AI402", class_now, "live", now.strftime("%Y-%m-%d %H:%M"), None),

        # Scheduled upcoming class
        (2, 6, "CS-301: Asymptotic Master Theorem & Divide-and-Conquer Recurrences",
         "Review of recursion tree method and divide-and-conquer runtime analysis.",
         "SLATE-LIVE-CS301", class_tomorrow, "scheduled", now.strftime("%Y-%m-%d %H:%M"), None),

        # Past ended class
        (3, 5, "CS-305: Relational Algebra & Boyce-Codd Normal Form (BCNF)",
         "Lecture recording and live demonstration of database decomposition preserving dependencies.",
         "SLATE-LIVE-CS305", class_yesterday, "ended", (now - timedelta(days=1)).strftime("%Y-%m-%d %H:%M"), (now - timedelta(days=1, hours=-2)).strftime("%Y-%m-%d %H:%M"))
    ]

    cursor.executemany("""
    INSERT INTO online_classes (course_id, teacher_id, title, description, meeting_code, scheduled_time, status, created_at, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, classes_data)

    # Class participants for the live class
    cursor.execute("""
    INSERT INTO class_participants (class_id, user_id, role_in_class, is_muted, is_video_off)
    VALUES 
    (1, 4, 'host', 0, 0),
    (1, 1, 'student', 1, 0),
    (1, 2, 'student', 1, 1)
    """)

    # Class live messages
    cursor.execute("""
    INSERT INTO class_messages (class_id, user_id, user_name, user_role, message)
    VALUES
    (1, 4, 'Dr. Asim Farooq', 'teacher', 'Good morning class. Today we will explore heuristic admissibility proofs for A*. Feel free to ask questions in chat.'),
    (1, 2, 'Ayesha Malik (CR)', 'cr', 'Good morning Sir! Everyone can see the slides clearly on screen.'),
    (1, 1, 'Bilal Ahmed', 'student', 'Sir, will we also cover tie-breaking strategies in the priority queue today?')
    """)

    # 8. Semester Enrollment Settings (Admin controlled)
    cursor.execute("""
    INSERT INTO enrollment_settings (semester_name, start_date, end_date, is_enabled, announcement_notes)
    VALUES (?, ?, ?, ?, ?)
    """, (
        "Spring 2027",
        (now + timedelta(days=7)).strftime("%Y-%m-%d"),
        (now + timedelta(days=21)).strftime("%Y-%m-%d"),
        0, # Disabled by default -> Demonstrates disabled state with tooltip, Administrator can enable with 1 click!
        "Official notice: Spring 2027 course enrollment will open following midterm grade review. Contact academic advisor for pre-requisite waivers."
    ))

    # 9. Offered Courses for Upcoming Semester
    offered_data = [
        ("CS-403", "Deep Learning & Neural Networks", "Computer Science & IT", 4, 6, "Dr. Asim Farooq", "CNNs, RNNs, Transformers, attention mechanisms, backpropagation calculus, and PyTorch models.", 1),
        ("CS-405", "Cloud Computing & Distributed Systems", "Computer Science & IT", 3, 6, "Prof. Sarah Khan", "Virtualization, microservices, Docker, Kubernetes, AWS architecture, and distributed consensus.", 1),
        ("CS-407", "Compiler Construction & Lexical Analysis", "Computer Science & IT", 3, 6, "Dr. Zeeshan Tariq", "Lexical parsing, context-free grammars, LL(1)/LR parsers, intermediate code, and LLVM bytecode.", 1),
        ("SE-402", "Mobile Application Development", "Computer Science & IT", 3, 6, "Engr. Usman Latif", "Native Android & Flutter frameworks, reactive state management, SQLite integration, and RESTful APIs.", 1),
        ("CS-409", "Information Security & Cryptography", "Computer Science & IT", 3, 6, "Dr. M. Haris", "Symmetric/Asymmetric encryption, RSA, AES, SHA-3, digital signatures, PKI, and network defense.", 1)
    ]

    cursor.executemany("""
    INSERT INTO offered_courses (code, title, department, credit_hours, semester, teacher_name, description, is_published)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, offered_data)

    # 10. Admit Card Settings (Admin & HOD controlled)
    cursor.execute("""
    INSERT INTO admit_card_settings (exam_type, semester_name, is_issued, issued_at, issued_by)
    VALUES 
    ('midterm', 'Fall 2026', 1, CURRENT_TIMESTAMP, 7),
    ('final', 'Fall 2026', 0, NULL, NULL)
    """)

    # 11. Admit Card Overrides (Audit trail)
    # HOD override granted for Zubair Tariq for Midterm examinations (attendance was 68%, override granted)
    cursor.execute("""
    INSERT INTO admit_card_overrides (student_id, exam_type, override_attendance, override_fee, reason, overridden_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    """, (3, 'midterm', 1, 0, "Approved by HOD: Medical leave certificate verified for 2-week hospital stay. Departmental attendance restriction waived.", 7))

    # 12. Midterm & Final Admit Cards
    exam_schedule_bilal = [
        {"code": "AI-402", "course": "Artificial Intelligence & Heuristics", "date": "2026-11-28", "day": "Saturday", "time": "09:00 AM - 11:30 AM", "room": "Exam Hall NAB-101", "seat": "NAB-A42"},
        {"code": "CS-301", "course": "Design & Analysis of Algorithms", "date": "2026-12-01", "day": "Tuesday", "time": "09:00 AM - 11:30 AM", "room": "Exam Hall NAB-102", "seat": "NAB-B15"},
        {"code": "CS-305", "course": "Database Systems & Implementation", "date": "2026-12-03", "day": "Thursday", "time": "01:30 PM - 04:00 PM", "room": "CS Lab Complex 1", "seat": "LAB1-22"},
        {"code": "SE-401", "course": "Software Engineering & Architecture", "date": "2026-12-06", "day": "Sunday", "time": "09:00 AM - 11:30 AM", "room": "Exam Hall NAB-103", "seat": "NAB-C08"},
        {"code": "HU-302", "course": "Technical & Business Writing", "date": "2026-12-08", "day": "Tuesday", "time": "01:30 PM - 04:00 PM", "room": "Exam Hall NAB-101", "seat": "NAB-A42"}
    ]

    final_schedule_bilal = [
        {"code": "AI-402", "course": "Artificial Intelligence & Heuristics", "date": "2027-01-15", "day": "Friday", "time": "09:00 AM - 12:00 PM", "room": "Auditorium Hall 1", "seat": "AUD-42"},
        {"code": "CS-301", "course": "Design & Analysis of Algorithms", "date": "2027-01-18", "day": "Monday", "time": "09:00 AM - 12:00 PM", "room": "Auditorium Hall 1", "seat": "AUD-42"},
        {"code": "CS-305", "course": "Database Systems & Implementation", "date": "2027-01-21", "day": "Thursday", "time": "02:00 PM - 05:00 PM", "room": "CS Lab Complex 1", "seat": "LAB1-05"},
        {"code": "SE-401", "course": "Software Engineering & Architecture", "date": "2027-01-24", "day": "Sunday", "time": "09:00 AM - 12:00 PM", "room": "Auditorium Hall 2", "seat": "AUD2-14"},
        {"code": "HU-302", "course": "Technical & Business Writing", "date": "2027-01-27", "day": "Wednesday", "time": "02:00 PM - 05:00 PM", "room": "Auditorium Hall 1", "seat": "AUD-42"}
    ]

    admit_instructions = (
        "1. Candidate must bring this original Computerized Admit Card along with University Student ID Card or CNIC.\n"
        "2. Candidates will not be admitted into the Examination Hall after 15 minutes of commencement of the paper.\n"
        "3. Mobile phones, programmable calculators, smartwatch devices, and any unauthorized notes are strictly prohibited.\n"
        "4. Any candidate caught using unfair means will be booked under the University Examination Disciplinary Code."
    )

    # Midterm admit cards
    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'midterm', ?, ?, ?, ?, ?, ?)
    """, (1, 5, "MIDTERM EXAMINATIONS - FALL 2026", "Main Campus, New Academic Block (NAB), 1-KM Defence Road, Lahore", "NAB-A42", "2026-11-15", json.dumps(exam_schedule_bilal), admit_instructions))

    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'midterm', ?, ?, ?, ?, ?, ?)
    """, (2, 5, "MIDTERM EXAMINATIONS - FALL 2026", "Main Campus, New Academic Block (NAB), 1-KM Defence Road, Lahore", "NAB-A89", "2026-11-15", json.dumps(exam_schedule_bilal), admit_instructions))

    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'midterm', ?, ?, ?, ?, ?, ?)
    """, (3, 5, "MIDTERM EXAMINATIONS - FALL 2026", "Main Campus, New Academic Block (NAB), 1-KM Defence Road, Lahore", "NAB-C15", "2026-11-15", json.dumps(exam_schedule_bilal), admit_instructions))

    # Final-term admit cards
    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'final', ?, ?, ?, ?, ?, ?)
    """, (1, 5, "FINAL-TERM EXAMINATIONS - FALL 2026", "Main Campus, Central Auditorium Complex, 1-KM Defence Road, Lahore", "AUD-42", "2027-01-05", json.dumps(final_schedule_bilal), admit_instructions))

    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'final', ?, ?, ?, ?, ?, ?)
    """, (2, 5, "FINAL-TERM EXAMINATIONS - FALL 2026", "Main Campus, Central Auditorium Complex, 1-KM Defence Road, Lahore", "AUD-89", "2027-01-05", json.dumps(final_schedule_bilal), admit_instructions))

    cursor.execute("""
    INSERT INTO admit_cards (student_id, semester, exam_type, exam_title, exam_center, seat_no, issue_date, schedule_json, instructions)
    VALUES (?, ?, 'final', ?, ?, ?, ?, ?, ?)
    """, (3, 5, "FINAL-TERM EXAMINATIONS - FALL 2026", "Main Campus, Central Auditorium Complex, 1-KM Defence Road, Lahore", "AUD-105", "2027-01-05", json.dumps(final_schedule_bilal), admit_instructions))

    # 13. Fee Records
    fee_data = [
        # Bilal Ahmed (Paid)
        (1, 5, "CH-2026-F-04289", 125000.0, 12000.0, 5000.0, 3000.0, 145000.0, "2026-10-15", "Paid", "2026-10-12"),
        # Ayesha Malik (Paid)
        (2, 5, "CH-2026-F-08912", 125000.0, 12000.0, 5000.0, 3000.0, 145000.0, "2026-10-15", "Paid", "2026-10-10"),
        # Zubair Tariq (Pending fee -> triggers final-term admit card fee restriction!)
        (3, 5, "CH-2026-F-10543", 125000.0, 12000.0, 5000.0, 3000.0, 145000.0, "2026-11-28", "Pending", None)
    ]

    cursor.executemany("""
    INSERT INTO fee_records (student_id, semester, challan_no, tuition_fee, lab_charges, exam_fee, library_fee, total_amount, due_date, status, paid_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, fee_data)

    # 14. Announcements
    announcements_data = [
        (1, 4, "teacher", "Assignment 02 & Online Virtual Class Details",
         "Dear Students of CS-5A,\n\nAssignment 02 has been uploaded. Please note that Slate enforces strict document-based AI detection (max 20%). You can now upload PDF, DOCX, or TXT files directly to the portal for real-time integrity verification.\n\nOur interactive online lecture will commence today at the scheduled time. Join through the Online Classes tab.\n\nBest regards,\nDr. Asim Farooq",
         "Course"),

        (1, 2, "cr", "[CR Announcement] Virtual Class Reminder & Lab Venue",
         "Assalam-o-Alaikum classmates,\n\n1. Please ensure your microphone is tested before joining today's live online class with Dr. Asim.\n2. In-person lab on Wednesday will be held in CS Lab 3 from 09:00 AM sharp.\n\nAyesha Malik (CR CS-5A)",
         "Course"),

        (None, 7, "hod", "Department Notice: Midterm Admit Cards & Eligibility Guidelines",
         "Notice to all CS & IT Undergraduate Students:\n\n1. Midterm Examination Admit Cards have been issued on Slate. Please verify your exam timetable.\n2. Note: Midterm admit cards DO NOT require prior fee clearance and are available to all students with 75% attendance.\n3. Students with verified medical or compassionate attendance deficiencies may petition the HOD office for eligibility review.\n\nDr. M. Haris\nHead of Department, CS & IT",
         "Department"),

        (None, 8, "admin", "Slate Circular: Spring 2027 Semester Enrollment Schedule",
         "Attention All Students & Faculty:\n\nCourse catalogues for the upcoming Spring 2027 semester have been prepared. The Administrator will open the online enrollment portal shortly. Students are advised to review pre-requisite requirements.\n\nRegistrar Office\nSlate Academic Portal",
         "University")
    ]

    cursor.executemany("""
    INSERT INTO announcements (course_id, author_id, author_role, title, content, target_scope)
    VALUES (?, ?, ?, ?, ?, ?)
    """, announcements_data)

    # 15. Complaints to HOD
    complaints_data = [
        (1, "Lab & Facility", "Air Conditioning and GPU Drivers in CS Lab 3",
         "Respected HOD Sir, in CS Lab 3 where our AI practical sessions occur, two workstations (WS-08 and WS-09) have corrupt CUDA drivers, preventing us from testing our deep learning assignments. Additionally, the AC unit in the rear aisle has been tripping since last week. Kindly request the lab administrator to resolve this.",
         0, "Under Investigation", "Lab Engineer Engr. Kamran has been notified to re-image the workstations with latest CUDA drivers today. Facility maintenance requested for AC inspection.",
         (now - timedelta(days=3)).strftime("%Y-%m-%d %H:%M"), None),

        (3, "Academic", "Clash in Make-up Class Timings for CS-5A",
         "Respected Sir, a make-up lecture for Database Systems was scheduled on Thursday at 02:00 PM, which directly clashes with our Technical Writing regular class in Room 208. We request rescheduling to Friday morning.",
         0, "Resolved", "Discussed with both faculty members. The make-up class has been rescheduled to Friday at 11:30 AM in Hall B. Notice updated on timetable.",
         (now - timedelta(days=7)).strftime("%Y-%m-%d %H:%M"), (now - timedelta(days=5)).strftime("%Y-%m-%d %H:%M"))
    ]

    cursor.executemany("""
    INSERT INTO complaints (student_id, category, subject, description, is_confidential, status, hod_remarks, created_at, resolved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, complaints_data)

    # 16. Transcripts
    transcript_records_bilal = [
        {
            "semester_name": "Semester 1 (Fall 2024)",
            "gpa": 3.65,
            "courses": [
                {"code": "CS-101", "title": "Introduction to Computing", "credits": 3, "grade": "A", "points": 12.0},
                {"code": "CS-102", "title": "Programming Fundamentals", "credits": 4, "grade": "A", "points": 16.0},
                {"code": "MT-101", "title": "Calculus & Analytical Geometry", "credits": 3, "grade": "B+", "points": 10.0},
                {"code": "EG-101", "title": "Functional English", "credits": 3, "grade": "A-", "points": 11.0},
                {"code": "PH-101", "title": "Applied Physics", "credits": 3, "grade": "B+", "points": 10.0}
            ]
        },
        {
            "semester_name": "Semester 2 (Spring 2025)",
            "gpa": 3.72,
            "courses": [
                {"code": "CS-201", "title": "Object Oriented Programming", "credits": 4, "grade": "A+", "points": 16.0},
                {"code": "CS-202", "title": "Digital Logic Design", "credits": 4, "grade": "A", "points": 16.0},
                {"code": "MT-201", "title": "Linear Algebra & Differential Eq", "credits": 3, "grade": "A-", "points": 11.0},
                {"code": "HU-201", "title": "Islamic / Ethical Studies", "credits": 2, "grade": "A", "points": 8.0},
                {"code": "EG-201", "title": "Communication Skills", "credits": 3, "grade": "A", "points": 12.0}
            ]
        },
        {
            "semester_name": "Semester 3 (Fall 2025)",
            "gpa": 3.58,
            "courses": [
                {"code": "CS-203", "title": "Data Structures", "credits": 4, "grade": "B+", "points": 13.3},
                {"code": "CS-204", "title": "Discrete Structures", "credits": 3, "grade": "A", "points": 12.0},
                {"code": "CS-205", "title": "Computer Organization & Assembly", "credits": 4, "grade": "B+", "points": 13.3},
                {"code": "MT-301", "title": "Probability & Statistics", "credits": 3, "grade": "A-", "points": 11.0},
                {"code": "HU-202", "title": "Pakistan Studies", "credits": 2, "grade": "A", "points": 8.0}
            ]
        },
        {
            "semester_name": "Semester 4 (Spring 2026)",
            "gpa": 3.68,
            "courses": [
                {"code": "CS-302", "title": "Operating Systems", "credits": 4, "grade": "A", "points": 16.0},
                {"code": "CS-303", "title": "Theory of Automata", "credits": 3, "grade": "B+", "points": 10.0},
                {"code": "CS-304", "title": "Computer Networks", "credits": 4, "grade": "A-", "points": 14.7},
                {"code": "MG-301", "title": "Principles of Management", "credits": 3, "grade": "A", "points": 12.0},
                {"code": "HU-301", "title": "Professional Ethics", "credits": 2, "grade": "A+", "points": 8.0}
            ]
        }
    ]

    cursor.execute("""
    INSERT INTO transcripts (student_id, cgpa, completed_credits, degree_title, issue_date, records_json)
    VALUES (?, ?, ?, ?, ?, ?)
    """, (1, 3.66, 64, "Bachelor of Science in Computer Science (BSCS)", "2026-10-01", json.dumps(transcript_records_bilal)))

    cursor.execute("""
    INSERT INTO transcripts (student_id, cgpa, completed_credits, degree_title, issue_date, records_json)
    VALUES (?, ?, ?, ?, ?, ?)
    """, (2, 3.82, 64, "Bachelor of Science in Computer Science (BSCS)", "2026-10-01", json.dumps(transcript_records_bilal)))

    cursor.execute("""
    INSERT INTO transcripts (student_id, cgpa, completed_credits, degree_title, issue_date, records_json)
    VALUES (?, ?, ?, ?, ?, ?)
    """, (3, 3.25, 64, "Bachelor of Science in Computer Science (BSCS)", "2026-10-01", json.dumps(transcript_records_bilal)))

    # 17. Seed Lecture-by-Lecture Attendance Logs matching enrollments
    course_topics = {
        1: [
            "Intelligent Agents & PEAS Framework", "Uninformed Search (BFS & DFS)", "Uniform Cost Search & Completeness",
            "Heuristic Functions & Greedy Search", "A* Search & Admissibility Proof", "Consistency & Graph Search",
            "Local Search & Hill Climbing", "Simulated Annealing & Genetic Algos", "Adversarial Search: Minimax",
            "Alpha-Beta Pruning Optimization", "Constraint Satisfaction Problems", "Backtracking & Arc Consistency",
            "Propositional Logic & Inference", "First-Order Logic & Unification", "Bayesian Networks Basics",
            "Markov Decision Processes", "Reinforcement Learning Intro", "Supervised Learning & Regression",
            "Decision Trees & Entropy", "Support Vector Machines", "Neural Networks & Perceptrons",
            "Backpropagation Walkthrough", "Natural Language Processing Intro", "Midterm Review & Case Studies"
        ],
        2: [
            "Asymptotic Notations (O, Omega, Theta)", "Loop Invariants & Correctness", "Recursion Trees & Substitution",
            "Master Theorem Cases 1-3", "Quicksort & Randomized Partition", "Lower Bounds & Counting Sort",
            "Dynamic Programming Foundations", "Matrix Chain Multiplication", "Longest Common Subsequence",
            "Longest Increasing Subsequence", "0/1 Knapsack & Memoization", "Greedy Activity Selection",
            "Huffman Coding Compression", "Graph Representation & BFS/DFS", "Topological Sort & SCCs",
            "Minimum Spanning Tree (Kruskal)", "Prim's MST Algorithm", "Dijkstra's Shortest Path",
            "Bellman-Ford Negative Edges", "Floyd-Warshall All-Pairs", "Max-Flow Min-Cut (Ford-Fulkerson)",
            "NP-Completeness & Reductions", "Approximation Algorithms", "Problem Solving Workshop"
        ],
        3: [
            "Database Systems Architecture", "ER & Enhanced ER Modeling", "Relational Model & Keys",
            "Relational Algebra Operations", "SQL DDL & Constraints", "Complex Joins & Subqueries",
            "Views, Triggers & Stored Procs", "Functional Dependencies", "Armstrong's Axioms & Closure",
            "1NF, 2NF, 3NF Normalization", "Boyce-Codd Normal Form (BCNF)", "Storage & File Organization",
            "B+ Tree Indexing Mechanics", "Hash Indexing & Hashing", "Query Processing & Cost Model",
            "Query Plan Optimization (EXPLAIN)", "Transactions & ACID Properties", "Serializability & Conflict Graph",
            "Two-Phase Locking (2PL)", "Deadlock Handling & Recovery"
        ],
        4: [
            "Software Process Models & SDLC", "Agile Manifesto & Scrum Sprints", "Requirements Engineering & SRS",
            "Use Case & Domain Modeling", "UML Class & Sequence Diagrams", "SOLID Design Principles",
            "Creational Patterns (Factory/Singleton)", "Structural Patterns (Adapter/Decorator)", "Behavioral Patterns (Observer/Strategy)",
            "Layered & Clean Architecture", "Microservices & API Gateways", "REST API Versioning & Contracts",
            "Unit Testing & Mocking", "Integration & End-to-End QA", "CI/CD Pipelines & Git Workflows",
            "Docker Containers & Deployment", "Code Review & Static Analysis", "Software Metrics & Risk Mgmt",
            "Refactoring Legacy Codebases", "Architecture Case Study"
        ],
        5: [
            "Audience Analysis & Tone", "Clarity & Conciseness in Prose", "Active vs Passive Voice",
            "Technical Definitions & Descriptions", "IEEE Paper Structure & Abstracts", "Literature Review Synthesis",
            "Writing System Specifications", "API & Developer Documentation", "Visualizing Quantitative Data",
            "Formal Business Proposals", "Executive Summaries & Memos", "Progress & Feasibility Reports",
            "Email Etiquette & Stakeholder Updates", "Incident Post-Mortem Reports", "Peer Editing Workshop I",
            "Citation Styles (IEEE & APA)", "Academic Integrity & Paraphrasing", "Designing Technical Slide Decks",
            "Oral Presentation Delivery", "Handling Q&A Professionally", "User Manuals & SOP Writing",
            "Grant Proposal Fundamentals", "Ethics in Technical Reporting", "Final Portfolio Review"
        ]
    }
    course_instructors = {
        1: "Dr. Asim Farooq",
        2: "Dr. Zeeshan Tariq",
        3: "Prof. Sarah Khan",
        4: "Dr. Asim Farooq",
        5: "Prof. Sarah Khan"
    }

    cursor.execute("SELECT id, student_id, course_id, classes_held, classes_attended FROM enrollments")
    enrollment_rows = cursor.fetchall()
    logs_to_insert = []
    base_start = datetime(2026, 9, 7, 9, 0)

    for er in enrollment_rows:
        eid = er["id"]
        sid = er["student_id"]
        cid = er["course_id"]
        held = er["classes_held"]
        attended = er["classes_attended"]
        absent_needed = max(0, held - attended)
        topics = course_topics.get(cid, ["Course Lecture"])
        instructor = course_instructors.get(cid, "Faculty")

        # Spread absences deterministically so patterns look realistic
        absent_indices = set()
        if absent_needed > 0:
            step = max(1, held // absent_needed)
            idx = 2
            while len(absent_indices) < absent_needed:
                absent_indices.add(idx % held)
                idx += step
                if idx % held in absent_indices:
                    idx += 1

        for s_idx in range(held):
            s_num = s_idx + 1
            s_date = (base_start + timedelta(days=s_idx * 3)).strftime("%Y-%m-%d")
            topic = topics[s_idx % len(topics)]
            mode = "Virtual" if (s_num % 6 == 0) else "In-Person"
            if s_idx in absent_indices:
                status = "Absent"
                remarks = "Unexcused absence" if cid != 5 else "Missed lecture session"
            elif s_num % 9 == 0:
                status = "Late"
                remarks = "Joined 10 mins after start (counted present)"
            else:
                status = "Present"
                remarks = "Attended full session"
            logs_to_insert.append((eid, sid, cid, s_num, s_date, topic, mode, status, remarks, instructor))

    cursor.executemany("""
    INSERT INTO attendance_logs (enrollment_id, student_id, course_id, session_number, session_date, topic, mode, status, remarks, marked_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, logs_to_insert)

    # 18. Seed Initial Module Progress for Bilal Ahmed (ID 1)
    cursor.execute("INSERT INTO module_progress (user_id, module_id, is_completed) VALUES (1, 1, 1)")
    cursor.execute("INSERT INTO module_progress (user_id, module_id, is_completed) VALUES (1, 4, 1)")

    # 19. Seed Sample Faculty Consultation Booking
    cursor.execute("""
    INSERT INTO faculty_consultations (student_id, faculty_id, slot_date, slot_time, topic, status)
    VALUES (1, 4, ?, '02:30 PM - 02:50 PM', 'Reviewing A* tie-breaking heuristic design for Assignment 02', 'Confirmed')
    """, ((now + timedelta(days=2)).strftime("%Y-%m-%d"),))

if __name__ == "__main__":
    init_db()
