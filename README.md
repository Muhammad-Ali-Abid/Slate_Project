# Slate — Department of Intelligent Systems Academic Portal

**Slate** is a full-stack university academic management and virtual classroom portal built with **FastAPI**, **Neon PostgreSQL**, **Redis**, **Vercel Blob**, and a responsive vanilla JavaScript/CSS dual-tier sidebar interface.

---

## Key Features

### Role-Based Access Control (RBAC)
Slate enforces strict token-based authentication (`Bearer` / `slate_token`) across five institutional roles:
- **Student (`student`)** — View enrolled courses, weekly learning modules, timetable, assignments, subject-wise attendance, admit cards, transcripts, fee ledger, and join live virtual classes.
- **Class Representative (`cr`)** — All student capabilities plus section-level submission tracking and class coordination tools.
- **Faculty / Teacher (`teacher`)** — Manage course modules & real file uploads, create and grade assignments with AI originality checks, mark attendance, host live WebRTC virtual classes, view section-grouped enrolled student rosters, and appoint/revoke CRs.
- **Head of Department (`hod`)** — Department-wide academic overview, confidential student complaint inbox, admit card eligibility overrides, attendance edits, live class monitoring, and account creation/credential management.
- **Administrator (`admin`)** — Full portal governance, semester enrollment window & offered-course publishing, fee challan management, and user account/credential administration.

### Academic & Classroom Modules
- **Course Content & Rich File Viewer**: Supports `.pptx` slide decks (Vercel Blob + Office Online Viewer), `.pdf` inline viewing, `.ipynb` Jupyter Notebook cell rendering, and `.py` / `.csv` / `.txt` previews, both in-modal and in a dedicated new window.
- **Live Virtual Classroom (WebRTC)**:
  - Teacher-initiated live sessions (classes remain offline until started by the instructor).
  - Pre-join camera & microphone prompt before entering.
  - Host media controls to restrict or allow participant mic, camera, and screen sharing.
  - Real-time peer signaling, participant roster cleanup on leave, and Enter-to-send classroom chat.
- **AI Document Integrity Engine (`ai_engine.py`)**: Analyzes `.pdf`, `.docx`, `.doc`, and `.txt` assignment submissions for AI-generated content probability against configurable thresholds.
- **Scheduled Online Proctored Quizzes**:
  - Teachers can schedule timed quizzes in **MCQs**, **Short Answer**, **File Upload**, or **Mixed** formats (with optional question paper attachment) and granular checkboxes to control exactly which student capabilities are enabled (MCQs, short answers, optional/mandatory file upload, question shuffling, instant score display, and paper viewing).
  - Students can only attempt quizzes within the scheduled window in a **dedicated fullscreen anti-cheat window** that blocks copy/cut/paste, right-click, `PrintScreen`/`F12`/DevTools/screenshot shortcuts, tracks tab switches, window blur, and fullscreen exits, watermarks the screen, and auto-submits when time expires or maximum strikes are reached.
  - Automatic grading for MCQs, instructor grading + proctoring log review for file/short-answer submissions, and **Reopen for Missed Students** / per-attempt reset controls for faculty.
- **Weighted Result Upload, Auto-Grading & Paper Review Applications**:
  - Teachers, HODs, and Admins can configure per-course assessment components (Quizzes, Assignments, Midterm, Final Exam, Labs) with total marks and weightages strictly validated to equal **100%**, enter student marks, and automatically compute weighted percentages, letter grades (`A`–`F`), and GPA.
  - Students can filter current and previous semester results by **Semester** (`1st`–`8th`) and **Year**, view component-wise breakdowns and SGPA/CGPA, and auto-generate a formal **Paper Review Application** forwarded directly to the **HOD** for approval or rejection.
- **Automated Timetable & PDF Generation**:
  - Program-, semester-, and section-aware timetable (`BSES` / `BSRAI`) with merged time-slot spans.
  - Server-side ReportLab PDF generation for **Admit Cards** and **Academic Transcripts**.
- **Security & Account Recovery**:
  - Admin/HOD-only account provisioning (no public self-signup).
  - In-profile password change (`POST /api/profile/change-password`) with current-password verification.
  - 6-digit password reset flow (`POST /api/auth/forgot-password` & `POST /api/auth/reset-password`) with optional SMTP delivery.
  - Security response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) and authenticated API protection.

---

## Architecture & Project Structure

![Slate System Architecture](docs/slate_architecture.png)

The compilable LaTeX/TikZ source for the 4-tier architecture diagram above is included at [`docs/slate_architecture.tex`](docs/slate_architecture.tex), illustrating the bidirectional communication across:
1. **Institutional Personas & Client Layer** — 5 role workspaces (`Student`, `CR`, `Teacher`, `HOD`, `Admin`), Dual-Tier Web SPA (`localStorage` TTL cache), WebRTC Live Classroom, and Fullscreen Proctored Quiz Overlay.
2. **API Gateway & RBAC** — FastAPI core (`app.py`) with `Bearer` token validation, 5-role guards, security headers, and cache-control policies.
3. **Application & AI Processing Engines** — Academic Hub, Quiz Engine (`UTC+5` window sync & reopen controls), AI Integrity Engine (`ai_engine.py`), and Results & Document Engine (100% weighted grader & ReportLab PDFs).
4. **Storage & Cache** — Redis cache, Neon PostgreSQL relational pool, and Vercel Blob / SMTP.

```text
Project/
├── api/
│   └── index.py            # Vercel serverless FastAPI entrypoint
├── docs/
│   ├── slate_architecture.png # Rendered TikZ system architecture diagram
│   └── slate_architecture.tex # LaTeX/TikZ source for architecture diagram
├── static/
│   ├── css/
│   │   └── styles.css      # Dual-tier sidebar, modals, tables, and responsive UI styles
│   └── js/
│       └── app.js          # Frontend SPA controller, WebRTC client, and API bindings
├── templates/
│   └── index.html          # Main application shell, auth gate, views, and modals
├── app.py                  # FastAPI backend routes, RBAC, PDF & file serving
├── database.py             # Neon PostgreSQL connection pool & schema initialization
├── cache_storage.py        # Redis caching & Neon stored_files persistence layer
├── ai_engine.py            # Text extraction & AI-content detection engine
├── requirements.txt        # Python dependencies
└── vercel.json             # Vercel routing & Python build configuration
```

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Python 3.13, FastAPI, Pydantic v2, Uvicorn |
| **Database** | Neon PostgreSQL (`psycopg2-binary` pooled connections) |
| **Cache & File Storage** | Redis (`redis`), Vercel Blob, PostgreSQL `stored_files` |
| **Document Processing** | ReportLab (PDF export), `pypdf`, `python-docx` |
| **Frontend** | HTML5, CSS3, Vanilla JavaScript, Lucide Icons, WebRTC |
| **Deployment** | Vercel (`@vercel/python` via `api/index.py`) |

---

## Local Development Setup

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/Muhammad-Ali-Abid/Slate_Project.git
cd Slate_Project
pip install -r requirements.txt
```

### 2. Configure Environment Variables
Create a `.env` file in the project root with your connection strings:
```env
DATABASE_URL=postgresql://<user>:<password>@<neon-host>/<db>?sslmode=require
STORAGE_REDIS_URL=rediss://default:<password>@<redis-host>:<port>
BLOB_READ_WRITE_TOKEN=<vercel-blob-token>

# Optional SMTP for Forgot Password email delivery
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=noreply@example.com
SMTP_PASS=<smtp-password>
```

### 3. Run the Server
```bash
uvicorn app:app --host 127.0.0.1 --port 8000 --reload
```
Then open `http://127.0.0.1:8000` in your browser.

---

## Deployment (Vercel)
The repository includes `vercel.json` and `api/index.py` for zero-config Vercel Python deployment. Set `DATABASE_URL`, `STORAGE_REDIS_URL`, and `BLOB_READ_WRITE_TOKEN` (plus optional `SMTP_*` variables) in your Vercel Project Environment Variables before deploying.
