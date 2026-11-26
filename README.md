# Slate

A modern, enterprise-grade academic platform built in accordance with [`idea.md`](idea.md), [`update1.txt`](update1.txt), and [`update2.txt`](update2.txt).

---

## 🏛️ Platform Overview

**Slate** is a refined academic workspace featuring a clean SaaS design language:
- **Design Identity:** Deep Navy Slate (`#1E334A`), Slate (`#526579`), and Cobalt Blue Accent (`#2563EB`) with consistent hover & interactive feedback.
- **Backend:** Python 3.13 + FastAPI with SQLite persistent storage and ReportLab PDF generation.
- **Frontend:** Single-page dashboard architecture with responsive sidebar, dynamic modular routing, full-screen virtual classroom, drag-and-drop PDF/DOCX/TXT AI scanner, and print layouts (`@media print`).

---

## 🚀 Key Feature Enhancements (Update 1)

### 1. Authentication & Centralized Role-Based Access Control (RBAC)
- **Login & Sign-Up:** Secure user registration and authentication for Students, Faculty, HODs, and Administrators.
- **Session Management:** Secure token validation on every backend route, session persistence, and logout functionality.
- **Backend RBAC:** Protected API routes and resources enforced via `require_role(...)` dependencies.
- **Persona Quick Switcher:** Seamless 1-click persona switching in the top navigation bar for testing all 5 roles.

### 2. Online Virtual Classroom & Live Class Sessions
- **Live Class Hosting:** Teachers can schedule or start immediate interactive virtual classes associated with their courses.
- **Audio & Video Controls:** Camera toggle, microphone mute/unmute, and screen-sharing support.
- **In-Class Live Chat & Roster:** Real-time participant roster and persistent in-class chat messages.
- **Universal Monitoring Access:**
  - Administrators can enter any ongoing online class institution-wide.
  - HODs can enter any ongoing class within their academic department.
  - Monitoring access is independent of teacher invitations and places observers in silent monitoring mode.
  - Participant roster clearly distinguishes between **Host / Faculty**, **Student**, and **Observer (HOD / Admin)**.

### 3. File-Based Document & Assignment AI Detection
- **Multi-Format Document Extraction:** Direct file upload support for `.pdf`, `.docx`, `.doc`, and `.txt`.
- **Text-Based Input Replaced:** Dedicated drag-and-drop file upload zone.
- **Comprehensive Detection Metrics:**
  1. Overall AI-generated content probability percentage.
  2. Estimated Human-written content percentage.
  3. Official classification:
     - **Low AI indicators** (`< 20%`)
     - **Moderate AI indicators** (`20% - 50%`)
     - **High AI indicators** (`> 50%`)
  4. Flagged synthetic passages with probability scores and rationale.
  5. Probabilistic estimate disclaimer notice.
- **Threshold Enforcement:** Submissions exceeding the instructor's allowed threshold (e.g. `20%`) are strictly blocked from upload.
- **Instant Sample Testing:** 1-click sample file loader (`Sample_Human_Report.docx` vs. `Sample_AI_Essay.docx`) for testing.

### 4. Semester Course Enrollment (Administrator Controlled)
- **Enrollment Availability Control:** Enrollment remains completely closed and disabled until officially enabled by the Administrator.
- **Contextual Tooltip:** Hovering over the disabled enrollment option displays an informative message explaining the official opening date.
- **Course Issuance:** Administrator can publish and issue upcoming semester courses (`Spring 2027`) to the academic catalog.
- **Student Registration:** Once enabled, students can browse offered courses with credit hours and faculty, and register with a single click.

### 5. Centralized Admit Card Management & HOD Eligibility Overrides
- **Dual Slip Tabs:** Separate access for **Midterm Examination** and **Final-Term Examination** admit cards.
- **Examination Fee Rules:**
  - **Midterm Admit Card:** Does **NOT** require fee payment! Students with $\ge 75\%$ attendance can access and print midterm admit cards even if their fees are unpaid.
  - **Final-Term Admit Card:** Strictly requires cleared semester fee payment AND $\ge 75\%$ attendance.
- **HOD Eligibility Overrides & Audit Trail:**
  - HOD (and Administrator) can grant individual eligibility exceptions for attendance deficiencies ($< 75\%$) or fee restrictions.
  - Overrides apply per student with a mandatory justification reason, authorizer identity, and timestamp logged in the official audit trail.

### 6. Clean, Professional User Interface
- De-cluttered dashboard prioritizing active courses, live class alerts, and high-impact metric cards.
- Grouped, organized sidebar navigation.
- Consistent typography and Lucide iconography.

---

## 👥 Five Role-Based Personas (RBAC)

| Role | Persona Name | Identifier / Roll No | Special Privileges |
|---|---|---|---|
| **Student** | Bilal Ahmed | `FA22-BCS-042` | Access weekly modules, attend virtual classes, upload assignment files with AI checks, check grades & feedback, view timetable, download Midterm/Final Admit Cards, Transcripts, and Fee Vouchers, register for next semester courses, lodge complaints to HOD. |
| **Class Representative (CR)** | Ayesha Malik | `FA22-BCS-089` | Full student capabilities plus the **CR Announcements Desk**. Restricted from altering grades or course settings. |
| **Faculty / Professor** | Dr. Asim Farooq | `EMP-CS-101` | Host and schedule live virtual classes, upload weekly modules, create assignments with custom AI thresholds, grade submissions, manage section CRs. |
| **Head of Department (HOD)** | Dr. M. Haris | `HOD-CS-001` | Universal monitoring of departmental live classes, review student grievances, manage admit card eligibility overrides with audit trail logging, appoint department CRs. |
| **Administrator** | Registrar Admin | `ADMIN-SLATE-01` | Platform-wide virtual class monitoring, semester enrollment window activation, course issuance, admit card platform release. |

---

## 🚀 How to Run the Application

### Option 1: 1-Click Launch (Windows)
Double-click [`run.bat`](run.bat).

### Option 2: Terminal Command
Run the launcher in your terminal:
```powershell
python run.py
```
Open your browser and navigate to:
**[http://localhost:8000](http://localhost:8000)**

---

## 🧪 Verification & Automated Testing

To run the automated 8-part verification test suite:
```powershell
python test_system.py
```
The test suite verifies authentication, virtual classroom hosting, observer monitoring, file-based AI detection, semester enrollment controls, fee rules, and HOD overrides with 100% success.
