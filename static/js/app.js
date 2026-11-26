/**
 * Slate - Core Frontend Application Architecture
 */

const app = {
  currentUser: null,
  activeView: 'dashboard',
  courses: [],
  assignments: [],
  complaints: [],
  hodRoster: [],
  classes: [],
  activeClass: null,
  classPollInterval: null,
  selectedFile: null,
  latestScanResult: null,
  isScanningFile: false,
  isClassFullscreen: false,
  _inNativeFs: false,
  teacherSubmissions: [],
  currentAdmitTab: 'midterm',
  enrollmentSettings: null,

  // -------------------------------------------------------------
  // Initialization
  // -------------------------------------------------------------
  async init() {
    this.installAuthFetchInterceptor();
    this.bindEvents();
    await this.fetchCurrentUser();
    await this.loadEnrollmentStatusBadge();
    await this.loadView(this.activeView);
    if (window.lucide) lucide.createIcons();
  },

  installAuthFetchInterceptor() {
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const token = localStorage.getItem('slate_token');
      if (token && url.startsWith('/api/')) {
        const headers = new Headers(init.headers || {});
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        init = { ...init, headers };
      }
      return origFetch(input, init);
    };
  },

  bindEvents() {
    // Navigation items click
    document.querySelectorAll('.nav-item[data-view]').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const targetView = item.getAttribute('data-view');
        this.navigateTo(targetView);
      });
    });

    // Persona Quick Switcher in Topbar
    const roleSelect = document.getElementById('role-switcher-select');
    if (roleSelect) {
      roleSelect.addEventListener('change', async (e) => {
        await this.switchPersona(e.target.value);
      });
    }

    // Drag and Drop for File Upload
    const dropzone = document.getElementById('file-dropzone');
    if (dropzone) {
      ['dragenter', 'dragover'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('dragover');
        });
      });

      ['dragleave', 'drop'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('dragover');
        });
      });

      dropzone.addEventListener('drop', (e) => {
        const files = e.dataTransfer.files;
        if (files.length > 0) {
          this.handleFileSelected(files[0]);
        }
      });
    }

    // Mobile sidebar toggle
    const mobileBtn = document.getElementById('mobile-toggle');
    if (mobileBtn) {
      mobileBtn.addEventListener('click', () => {
        document.getElementById('sidebar').classList.toggle('open');
      });
    }

    // Keep native browser fullscreen in sync with UI state
    document.addEventListener('fullscreenchange', () => {
      this.syncFullscreenUI();
    });
  },

  // -------------------------------------------------------------
  // 1. AUTHENTICATION & PERSONA MANAGEMENT
  // -------------------------------------------------------------
  async fetchCurrentUser() {
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        this.currentUser = await res.json();
        this.updateUserUI();
      } else if (res.status === 401) {
        this.currentUser = null;
        localStorage.removeItem('slate_token');
        this.showAuthModal('login');
      }
    } catch (err) {
      console.error("Auth fetch error:", err);
    }
  },

  isRoleViewAllowed(viewId, user) {
    if (!user) return true;
    const isStudentOrCr = user.role === 'student' || user.role === 'cr' || Boolean(user.is_cr);
    if (['assignments', 'grades', 'enrollment', 'admit-cards', 'transcript', 'fees', 'complaints'].includes(viewId)) {
      return isStudentOrCr;
    }
    if (viewId === 'hod-complaints' || viewId === 'hod-overrides') return user.role === 'hod';
    if (viewId === 'admin-enrollment' || viewId === 'admin-admit-control') return user.role === 'admin';
    if (viewId === 'teacher-classes') return ['teacher', 'admin'].includes(user.role);
    if (viewId === 'teacher-grading' || viewId === 'manage-crs') {
      return ['teacher', 'hod', 'admin'].includes(user.role);
    }
    if (viewId === 'cr-desk') return Boolean(user.is_cr);
    if (viewId === 'classes') return !(['teacher'].includes(user.role));
    return true;
  },

  async switchPersona(roleOrId) {
    try {
      localStorage.removeItem('slate_token');
      const res = await fetch('/api/auth/switch-role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role_or_id: roleOrId })
      });
      const data = await res.json();
      if (res.ok) {
        this.currentUser = data.switched_to;
        this.courses = [];
        this.assignments = [];
        this.showToast(`Switched persona to: ${this.currentUser.full_name} (${this.getRoleDisplayName(this.currentUser)})`, 'success');
        this.updateUserUI();
        await this.loadEnrollmentStatusBadge();

        if (!this.isRoleViewAllowed(this.activeView, this.currentUser)) {
          await this.navigateTo('dashboard');
        } else {
          await this.loadView(this.activeView);
        }
      }
    } catch (err) {
      this.showToast("Failed to switch persona", "error");
    }
  },

  async handleLogout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      // Proceed with local sign-out
    }
    localStorage.removeItem('slate_token');
    this.currentUser = null;
    this.showToast("Logged out successfully. Sign in or select a persona to continue.", "primary");
    this.showAuthModal('login');
  },

  getRoleDisplayName(user) {
    if (user.is_cr) return 'Class Representative (CR)';
    if (user.role === 'student') return 'Student';
    if (user.role === 'teacher') return 'Faculty / Professor';
    if (user.role === 'hod') return 'Head of Department (HOD)';
    if (user.role === 'admin') return 'Registrar Admin';
    return user.role;
  },

  updateUserUI() {
    const user = this.currentUser;
    if (!user) return;

    // Sidebar user details
    const initials = user.full_name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    document.getElementById('side-user-avatar').textContent = initials;
    document.getElementById('side-user-name').textContent = user.full_name;
    document.getElementById('side-user-role').textContent = `${this.getRoleDisplayName(user)} • ${user.section || user.department}`;

    // Topbar badge & switcher synchronization
    const badge = document.getElementById('top-role-badge');
    badge.textContent = this.getRoleDisplayName(user);
    if (user.is_cr) {
      badge.className = 'badge badge-warning';
    } else if (user.role === 'teacher') {
      badge.className = 'badge badge-primary';
    } else if (user.role === 'hod' || user.role === 'admin') {
      badge.className = 'badge badge-monitor';
    } else {
      badge.className = 'badge badge-accent';
    }

    const select = document.getElementById('role-switcher-select');
    if (select) {
      if (user.identifier === 'FA22-BCS-105') select.value = 'FA22-BCS-105';
      else if (user.is_cr) select.value = 'cr';
      else if (user.role === 'student') select.value = 'student';
      else select.value = user.role;
    }

    // Role-based visibility (Strictly Scoped per Persona)
    const isStudentOrCr = user.role === 'student' || user.role === 'cr' || Boolean(user.is_cr);
    const isTeacher = user.role === 'teacher';
    const isHod = user.role === 'hod';
    const isAdmin = user.role === 'admin';
    const isCr = Boolean(user.is_cr);

    // Student-only workspace items (hidden from Teacher, HOD, Admin)
    const navAssign = document.getElementById('nav-student-assignments');
    if (navAssign) navAssign.style.display = isStudentOrCr ? 'flex' : 'none';

    const navGrades = document.getElementById('nav-student-grades');
    if (navGrades) navGrades.style.display = isStudentOrCr ? 'flex' : 'none';

    const navEnrollGroup = document.getElementById('nav-student-enrollment-group');
    if (navEnrollGroup) navEnrollGroup.style.display = isStudentOrCr ? 'block' : 'none';

    const navDocs = document.getElementById('nav-student-docs');
    if (navDocs) navDocs.style.display = isStudentOrCr ? 'block' : 'none';

    // Online Classroom nav: Students attend, HOD/Admin monitor; Teachers have dedicated Host & Schedule view
    const navStudentClasses = document.getElementById('nav-student-classes');
    if (navStudentClasses) {
      navStudentClasses.style.display = isTeacher ? 'none' : 'flex';
      const clsLbl = document.getElementById('nav-classes-label');
      if (clsLbl) clsLbl.textContent = (isHod || isAdmin) ? 'Monitor Virtual Classes' : 'Online Classroom';
    }

    const navAttLbl = document.getElementById('nav-attendance-label');
    if (navAttLbl) navAttLbl.textContent = isStudentOrCr ? 'Subject Attendance' : 'Attendance Ledger';

    const navTimetable = document.getElementById('nav-timetable-item');
    if (navTimetable) navTimetable.style.display = (isStudentOrCr || isTeacher) ? 'flex' : 'none';

    // Strict Complaint Privacy: Student/CR submits; ONLY HOD reviews inbox; Admin/Teacher have ZERO access
    const navStudentComplaints = document.getElementById('nav-student-complaints');
    if (navStudentComplaints) navStudentComplaints.style.display = isStudentOrCr ? 'flex' : 'none';
    const btnLodgeComplaint = document.getElementById('btn-lodge-complaint');
    if (btnLodgeComplaint) btnLodgeComplaint.style.display = isStudentOrCr ? 'inline-flex' : 'none';

    // Role specific desks
    document.getElementById('nav-cr-desk').style.display = isCr ? 'block' : 'none';
    document.getElementById('nav-teacher-desk').style.display = isTeacher ? 'block' : 'none';
    document.getElementById('nav-hod-desk').style.display = isHod ? 'block' : 'none';
    document.getElementById('nav-admin-desk').style.display = isAdmin ? 'block' : 'none';

    // Dashboard Welcome Banner Quick Actions per role
    const quickActions = document.getElementById('dashboard-quick-actions');
    if (quickActions) {
      if (isStudentOrCr) {
        quickActions.innerHTML = `
          <button class="btn btn-accent" onclick="app.showSubmitAssignmentModal()">
            <i data-lucide="file-up"></i>
            <span>Upload Assignment</span>
          </button>
          <button class="btn btn-secondary" onclick="app.navigateTo('classes')">
            <i data-lucide="video"></i>
            <span>Virtual Classes</span>
          </button>
        `;
      } else if (isTeacher) {
        quickActions.innerHTML = `
          <button class="btn btn-accent" onclick="app.navigateTo('teacher-classes')">
            <i data-lucide="presentation"></i>
            <span>Host / Schedule Class</span>
          </button>
          <button class="btn btn-secondary" onclick="app.navigateTo('teacher-grading')">
            <i data-lucide="check-square"></i>
            <span>Submitted Assignments</span>
          </button>
        `;
      } else if (isHod) {
        quickActions.innerHTML = `
          <button class="btn btn-accent" onclick="app.navigateTo('hod-complaints')">
            <i data-lucide="inbox"></i>
            <span>HOD Complaint Inbox</span>
          </button>
          <button class="btn btn-secondary" onclick="app.navigateTo('hod-overrides')">
            <i data-lucide="shield-alert"></i>
            <span>Admit Card Overrides</span>
          </button>
        `;
      } else if (isAdmin) {
        quickActions.innerHTML = `
          <button class="btn btn-accent" onclick="app.navigateTo('admin-enrollment')">
            <i data-lucide="sliders"></i>
            <span>Enrollment Control</span>
          </button>
          <button class="btn btn-secondary" onclick="app.navigateTo('admin-admit-control')">
            <i data-lucide="file-check-2"></i>
            <span>Admit Card Issuance</span>
          </button>
        `;
      }
    }

    // Buttons visibility
    const btnCreateAssgt = document.getElementById('btn-create-assignment');
    if (btnCreateAssgt) btnCreateAssgt.style.display = (isTeacher || isHod || isAdmin) ? 'inline-flex' : 'none';

    const btnCreateClass = document.getElementById('btn-create-class');
    if (btnCreateClass) btnCreateClass.style.display = (isTeacher || isAdmin) ? 'inline-flex' : 'none';

    const btnPostAnn = document.getElementById('btn-post-announcement');
    if (btnPostAnn) btnPostAnn.style.display = (isTeacher || isHod || isAdmin || isCr) ? 'inline-flex' : 'none';

    const monitoringAlert = document.getElementById('class-monitoring-alert');
    if (monitoringAlert) {
      monitoringAlert.style.display = (isHod || isAdmin) ? 'block' : 'none';
      const roleText = document.getElementById('monitoring-role-text');
      if (roleText) roleText.textContent = isHod ? 'Head of Department (HOD)' : 'Institutional Administrator';
    }

    if (window.lucide) lucide.createIcons();
  },

  showAuthModal(mode = 'login') {
    this.toggleAuthMode(mode);
    document.getElementById('modal-auth').style.display = 'flex';
  },

  toggleAuthMode(mode) {
    const isLogin = mode === 'login';
    document.getElementById('auth-modal-title').textContent = isLogin ? 'Sign In to Slate' : 'Create Slate Account';
    document.getElementById('auth-login-form').style.display = isLogin ? 'block' : 'none';
    document.getElementById('auth-signup-form').style.display = isLogin ? 'none' : 'block';
  },

  async handleAuthLogin(e) {
    e.preventDefault();
    const identifier = document.getElementById('login-identifier').value;
    const password = document.getElementById('login-password').value;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password })
      });
      const data = await res.json();
      if (res.ok) {
        if (data.token) localStorage.setItem('slate_token', data.token);
        this.currentUser = data.user;
        this.showToast(data.message, 'success');
        this.closeModal('modal-auth');
        this.updateUserUI();
        await this.loadEnrollmentStatusBadge();
        await this.navigateTo('dashboard');
      } else {
        this.showToast(data.detail || "Invalid credentials", 'error');
      }
    } catch (err) {
      this.showToast("Login error", 'error');
    }
  },

  async handleAuthSignup(e) {
    e.preventDefault();
    const full_name = document.getElementById('signup-name').value;
    const identifier = document.getElementById('signup-identifier').value;
    const email = document.getElementById('signup-email').value;
    const password = document.getElementById('signup-password').value;
    const role = document.getElementById('signup-role').value;

    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name, identifier, email, password, role })
      });
      const data = await res.json();
      if (res.ok) {
        if (data.token) localStorage.setItem('slate_token', data.token);
        this.currentUser = data.user;
        this.showToast(data.message, 'success');
        this.closeModal('modal-auth');
        this.updateUserUI();
        await this.loadEnrollmentStatusBadge();
        await this.navigateTo('dashboard');
      } else {
        this.showToast(data.detail || "Sign-up failed", 'error');
      }
    } catch (err) {
      this.showToast("Sign-up error", 'error');
    }
  },

  // -------------------------------------------------------------
  // 2. NAVIGATION & ROUTING
  // -------------------------------------------------------------
  async navigateTo(viewId) {
    // Enforce strict RBAC on confidential views
    if (this.currentUser && !this.isRoleViewAllowed(viewId, this.currentUser)) {
      if (viewId === 'complaints' && this.currentUser.role === 'hod') {
        this.showToast("HOD dashboard is for reviewing student complaints, not submitting them.", 'warning');
        return this.navigateTo('hod-complaints');
      }
      this.showToast("Access Denied: Your role is not authorized to open this section.", 'error');
      return this.navigateTo('dashboard');
    }

    // If student clicks enrollment and it's disabled, display message
    if (viewId === 'enrollment' && this.currentUser && ['student', 'cr'].includes(this.currentUser.role)) {
      if (this.enrollmentSettings && !this.enrollmentSettings.is_enabled) {
        this.showToast(`Enrollment is currently closed. Opening on ${this.enrollmentSettings.start_date}.`, 'warning');
      }
    }

    this.activeView = viewId;

    document.querySelectorAll('.nav-item').forEach(item => {
      item.classList.toggle('active', item.getAttribute('data-view') === viewId);
    });

    document.querySelectorAll('.page-view').forEach(view => {
      view.style.display = 'none';
    });

    const targetElement = document.getElementById(`view-${viewId}`);
    if (targetElement) {
      targetElement.style.display = 'block';
    }

    const titles = {
      'dashboard': 'Dashboard Overview',
      'courses': 'My Courses & Weekly Modules',
      'classes': 'Slate Virtual Classroom & Online Classes',
      'assignments': 'Assignments & Document AI Scanner',
      'grades': 'Grades, Results & Feedback',
      'attendance': 'Subject-Wise Attendance Tracker',
      'timetable': 'Weekly Class Timetable',
      'enrollment': 'Semester Course Enrollment (Spring 2027)',
      'admit-cards': 'Examination Admit Cards (Midterm & Final)',
      'transcript': 'Official Academic Transcript',
      'fees': 'Fee Ledger & Challan Voucher',
      'complaints': 'Complaint to HOD',
      'faculty': 'Department Faculty Directory',
      'announcements': 'Campus & Department Announcements',
      'cr-desk': 'Class Representative (CR) Desk',
      'teacher-classes': 'Virtual Classroom Management',
      'teacher-grading': 'Student Submissions & AI Assessment',
      'manage-crs': 'Section CR Governance',
      'hod-overrides': 'HOD Examination Overrides & Roster',
      'hod-complaints': 'HOD Complaint Inbox',
      'admin-enrollment': 'Enrollment & Course Catalog Management',
      'admin-admit-control': 'Admit Card Issuance Governance',
      'profile': 'My Institutional Profile'
    };

    document.getElementById('page-title').textContent = titles[viewId] || 'Slate';

    await this.loadView(viewId);
    lucide.createIcons();
  },

  async loadView(viewId) {
    switch (viewId) {
      case 'dashboard':
        await this.loadDashboard();
        break;
      case 'courses':
        await this.loadCourses();
        break;
      case 'classes':
        await this.loadClasses();
        break;
      case 'teacher-classes':
        await this.loadTeacherClasses();
        break;
      case 'assignments':
        await this.loadAssignments();
        break;
      case 'grades':
        await this.loadGrades();
        break;
      case 'attendance':
        await this.loadAttendance();
        break;
      case 'timetable':
        await this.loadTimetable();
        break;
      case 'enrollment':
        await this.loadEnrollment();
        break;
      case 'admit-cards':
        await this.loadAdmitCards();
        break;
      case 'hod-overrides':
        await this.loadHODOverrides();
        break;
      case 'admin-enrollment':
        await this.loadAdminEnrollment();
        break;
      case 'admin-admit-control':
        await this.loadAdminAdmitControl();
        break;
      case 'transcript':
        await this.loadTranscript();
        break;
      case 'fees':
        await this.loadFees();
        break;
      case 'complaints':
      case 'hod-complaints':
        await this.loadComplaints();
        break;
      case 'faculty':
        await this.loadFaculty();
        break;
      case 'announcements':
      case 'cr-desk':
        await this.loadAnnouncements();
        break;
      case 'teacher-grading':
        await this.loadTeacherGrading();
        break;
      case 'manage-crs':
        await this.loadManageCRs();
        break;
      case 'profile':
        this.loadProfile();
        break;
    }
  },

  // -------------------------------------------------------------
  // 3. DASHBOARD VIEW (DE-CLUTTERED)
  // -------------------------------------------------------------
  async loadDashboard() {
    try {
      const res = await fetch('/api/dashboard/stats');
      const data = await res.json();

      const user = data.user;
      document.getElementById('welcome-greeting').textContent = `Welcome to Slate, ${user.full_name}!`;
      document.getElementById('welcome-subtext').textContent = 
        `${this.getRoleDisplayName(user)} • ${user.department} • Section ${user.section || 'General'}`;

      // Stat cards
      const statContainer = document.getElementById('dashboard-stat-cards');
      statContainer.innerHTML = data.cards.map(card => `
        <div class="card" style="padding: 16px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <span style="font-size: 12px; color: var(--text-secondary); font-weight: 500;">${card.label}</span>
            <div style="width: 32px; height: 32px; border-radius: 6px; background: #F1F5F9; display: flex; align-items: center; justify-content: center; color: var(--primary);">
              <i data-lucide="${card.icon}" style="width: 16px; height: 16px;"></i>
            </div>
          </div>
          <div style="font-size: 20px; font-weight: 700; color: var(--text-main); margin-bottom: 4px;">${card.value}</div>
          <span class="badge badge-accent" style="font-size: 11px;">${card.badge}</span>
        </div>
      `).join('');

      // Check for active Live Online Class
      await this.checkLiveClassBanner();

      // Courses list preview
      await this.loadCoursesPreview();

      // Deadlines preview
      const deadlineList = document.getElementById('dashboard-deadlines-list');
      if (data.upcoming_deadlines.length === 0) {
        deadlineList.innerHTML = `<p class="text-secondary" style="font-size: 13px;">No upcoming assignment deadlines.</p>`;
      } else {
        deadlineList.innerHTML = data.upcoming_deadlines.map(d => `
          <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-radius: 6px; background: #F8FAFC; border: 1px solid var(--border-color);">
            <div>
              <div style="font-weight: 600; font-size: 13px; color: var(--text-main);">${d.title}</div>
              <div style="font-size: 11.5px; color: var(--text-secondary);">${d.code}: ${d.course_title}</div>
            </div>
            <div style="text-align: right;">
              <span class="badge badge-warning" style="font-size: 11px;">Due: ${d.due_date}</span>
              <div style="font-size: 11px; color: var(--secondary); margin-top: 2px;">AI Limit: &le; ${d.ai_threshold_pct}%</div>
            </div>
          </div>
        `).join('');
      }

      // Announcements list
      const announceList = document.getElementById('dashboard-announcements-list');
      announceList.innerHTML = data.recent_announcements.map(an => `
        <div style="border-bottom: 1px solid var(--border-subtle); padding-bottom: 10px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px;">
            <span style="font-weight: 600; font-size: 13px; color: var(--text-main);">${an.title}</span>
            <span class="badge ${an.author_role === 'cr' ? 'badge-warning' : 'badge-primary'}" style="font-size: 10.5px;">${an.author_role.toUpperCase()}</span>
          </div>
          <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.4; white-space: pre-line; max-height: 48px; overflow: hidden; text-overflow: ellipsis;">
            ${an.content}
          </p>
          <div style="font-size: 10.5px; color: var(--text-muted); margin-top: 4px;">
            By ${an.author_name} • ${an.created_at.substring(0, 10)}
          </div>
        </div>
      `).join('');

      lucide.createIcons();
    } catch (err) {
      console.error("Dashboard error:", err);
    }
  },

  async checkLiveClassBanner() {
    try {
      const res = await fetch('/api/classes');
      const classes = await res.json();
      const liveClass = classes.find(c => c.status === 'live');

      const banner = document.getElementById('dashboard-live-class-banner');
      const navIndicator = document.getElementById('nav-live-indicator');

      if (liveClass) {
        banner.style.display = 'block';
        if (navIndicator) navIndicator.style.display = 'inline-flex';
        document.getElementById('live-banner-title').textContent = `${liveClass.course_code}: ${liveClass.title}`;
        document.getElementById('live-banner-desc').textContent = `Hosted by ${liveClass.teacher_name} • ${liveClass.participant_count || 1} participant(s) in session`;
        
        const btnText = document.getElementById('live-banner-btn-text');
        if (this.currentUser.role === 'admin' || this.currentUser.role === 'hod') {
          btnText.textContent = "Enter as Observer / Monitor";
        } else if (this.currentUser.role === 'teacher') {
          btnText.textContent = "Enter Classroom";
        } else {
          btnText.textContent = "Join Live Class";
        }

        banner.setAttribute('data-class-id', liveClass.id);
      } else {
        banner.style.display = 'none';
        if (navIndicator) navIndicator.style.display = 'none';
      }
    } catch (err) {
      console.error("Live banner error:", err);
    }
  },

  joinLiveClassFromBanner() {
    const banner = document.getElementById('dashboard-live-class-banner');
    const classId = banner.getAttribute('data-class-id');
    if (classId) {
      this.joinClassroom(parseInt(classId));
    }
  },

  async loadCoursesPreview() {
    const res = await fetch('/api/courses');
    const courses = await res.json();
    this.courses = courses;

    const list = document.getElementById('dashboard-courses-list');
    list.innerHTML = courses.slice(0, 3).map(c => `
      <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border: 1px solid var(--border-color); border-radius: 6px;">
        <div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="badge badge-primary">${c.code}</span>
            <strong style="font-size: 13px;">${c.title}</strong>
          </div>
          <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px;">
            ${c.teacher_name} • Room: ${c.room || 'CS Lab'}
          </div>
        </div>
        <button class="btn btn-secondary" style="padding: 4px 8px; font-size: 11.5px;" onclick="app.navigateTo('courses')">
          Modules
        </button>
      </div>
    `).join('');
  },

  // -------------------------------------------------------------
  // 4. VIRTUAL ONLINE CLASSROOM (SECTION 2)
  // -------------------------------------------------------------
  async loadClasses() {
    try {
      const res = await fetch('/api/classes');
      const classes = await res.json();
      this.classes = classes;

      const container = document.getElementById('classes-list-container');
      if (classes.length === 0) {
        container.innerHTML = `<p class="text-secondary" style="font-size: 13px;">No online classes scheduled.</p>`;
        return;
      }

      container.innerHTML = classes.map(cl => {
        const isLive = cl.status === 'live';
        const isScheduled = cl.status === 'scheduled';
        const isEnded = cl.status === 'ended';

        const statusBadge = isLive ? `<span class="badge badge-error">LIVE NOW</span>` :
          (isScheduled ? `<span class="badge badge-warning">Scheduled</span>` : `<span class="badge badge-primary">Ended</span>`);

        const isMonitor = (this.currentUser.role === 'admin' || this.currentUser.role === 'hod');
        let actionBtn = '';

        if (isLive) {
          actionBtn = `
            <button class="btn ${isMonitor ? 'btn-primary' : 'btn-accent'}" style="padding: 6px 14px; font-size: 12.5px;" onclick="app.joinClassroom(${cl.id})">
              <i data-lucide="${isMonitor ? 'eye' : 'video'}"></i>
              <span>${isMonitor ? 'Monitor Class (Observer)' : 'Join Live Class'}</span>
            </button>
          `;
        } else if (isScheduled) {
          actionBtn = `
            <button class="btn btn-secondary" style="padding: 6px 14px; font-size: 12.5px;" disabled>
              <i data-lucide="clock"></i>
              <span>Starts at ${cl.scheduled_time.substring(11, 16) || 'Scheduled Time'}</span>
            </button>
          `;
        } else {
          actionBtn = `
            <span class="text-caption">Session Concluded</span>
          `;
        }

        return `
          <div class="card" style="padding: 18px; border-left: 4px solid ${isLive ? 'var(--error)' : 'var(--border-color)'};">
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
              <div>
                <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                  <span class="badge badge-primary">${cl.course_code}</span>
                  ${statusBadge}
                  <span class="text-caption">${cl.scheduled_time}</span>
                </div>
                <h3 style="font-size: 15px; margin-bottom: 4px;">${cl.title}</h3>
                <p style="font-size: 12.5px; color: var(--secondary); margin-bottom: 6px;">${cl.description || 'Virtual classroom interactive lecture.'}</p>
                <div style="font-size: 12px; color: var(--text-main);">
                  Instructor: <strong>${cl.teacher_name}</strong> • Participants: <strong>${cl.participant_count || 0}</strong>
                </div>
              </div>
              <div>${actionBtn}</div>
            </div>
          </div>
        `;
      }).join('');

      lucide.createIcons();
    } catch (err) {
      console.error("Classes load error:", err);
    }
  },

  async loadTeacherClasses() {
    try {
      if (!this.courses || this.courses.length === 0) {
        const cRes = await fetch('/api/courses');
        if (cRes.ok) this.courses = await cRes.json();
      }
      const res = await fetch('/api/classes');
      const classes = await res.json();
      this.classes = classes;

      const container = document.getElementById('teacher-classes-list-container');
      if (!container) return;

      if (classes.length === 0) {
        container.innerHTML = `<div class="card"><p class="text-secondary" style="font-size: 13px;">You have not hosted or scheduled any virtual classes yet. Use the buttons above to start or schedule one.</p></div>`;
        return;
      }

      container.innerHTML = classes.map(cl => {
        const isLive = cl.status === 'live';
        const isScheduled = cl.status === 'scheduled';
        const statusBadge = isLive
          ? `<span class="badge badge-error">LIVE NOW</span>`
          : (isScheduled ? `<span class="badge badge-warning">Scheduled</span>` : `<span class="badge badge-primary">Ended</span>`);

        let controls = '';
        if (isLive) {
          controls = `
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button class="btn btn-accent" style="padding: 6px 14px; font-size: 12.5px;" onclick="app.joinClassroom(${cl.id})">
                <i data-lucide="video"></i>
                <span>Enter &amp; Host Room</span>
              </button>
              <button class="btn btn-danger" style="padding: 6px 12px; font-size: 12.5px;" onclick="app.endClassFromCard(${cl.id})">
                <span>End Session</span>
              </button>
            </div>
          `;
        } else if (isScheduled) {
          controls = `
            <button class="btn btn-primary" style="padding: 6px 14px; font-size: 12.5px;" onclick="app.startScheduledClass(${cl.id})">
              <i data-lucide="radio"></i>
              <span>Start Live Now</span>
            </button>
          `;
        } else {
          controls = `<span class="text-caption">Concluded (${cl.ended_at || 'Ended'})</span>`;
        }

        return `
          <div class="card" style="padding: 18px; border-left: 4px solid ${isLive ? 'var(--error)' : (isScheduled ? 'var(--warning)' : 'var(--border-color)')};">
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
              <div>
                <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                  <span class="badge badge-primary">${cl.course_code}</span>
                  ${statusBadge}
                  <span class="text-caption">Code: <strong>${cl.meeting_code}</strong> • ${cl.scheduled_time}</span>
                </div>
                <h3 style="font-size: 15px; margin-bottom: 4px;">${cl.title}</h3>
                <p style="font-size: 12.5px; color: var(--secondary); margin-bottom: 6px;">${cl.description || 'Interactive faculty virtual lecture.'}</p>
                <div style="font-size: 12px; color: var(--text-main);">
                  Active Participants: <strong>${cl.participant_count || 0}</strong>
                </div>
              </div>
              <div>${controls}</div>
            </div>
          </div>
        `;
      }).join('');

      if (window.lucide) lucide.createIcons();
    } catch (err) {
      console.error("Teacher classes load error:", err);
    }
  },

  async startScheduledClass(classId) {
    try {
      const res = await fetch(`/api/classes/${classId}/start`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadTeacherClasses();
        this.joinClassroom(classId);
      } else {
        this.showToast(data.detail || "Could not start class", 'error');
      }
    } catch (err) {
      this.showToast("Failed to start scheduled class", 'error');
    }
  },

  async endClassFromCard(classId) {
    try {
      const res = await fetch(`/api/classes/${classId}/end`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadTeacherClasses();
        await this.loadClasses();
      }
    } catch (err) {
      this.showToast("Failed to end session", 'error');
    }
  },

  async showCreateClassModal(startNow = true) {
    if (!this.courses || this.courses.length === 0) {
      const cRes = await fetch('/api/courses');
      if (cRes.ok) this.courses = await cRes.json();
    }
    const select = document.getElementById('new-class-course');
    select.innerHTML = this.courses.map(c => `<option value="${c.id}">${c.code} - ${c.title}</option>`).join('');
    
    // Default time now
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    document.getElementById('new-class-time').value = now.toISOString().slice(0, 16);
    const startCheck = document.getElementById('new-class-start-now');
    if (startCheck) startCheck.checked = Boolean(startNow);

    document.getElementById('modal-create-class').style.display = 'flex';
  },

  async handleCreateClass(e) {
    e.preventDefault();
    const course_id = parseInt(document.getElementById('new-class-course').value);
    const title = document.getElementById('new-class-title').value;
    const description = document.getElementById('new-class-desc').value;
    const scheduled_time = document.getElementById('new-class-time').value.replace('T', ' ');
    const is_immediate = document.getElementById('new-class-start-now').checked;

    try {
      const res = await fetch('/api/classes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id, title, description, scheduled_time, is_immediate })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-create-class');
        document.getElementById('create-class-form').reset();
        await this.loadClasses();
        await this.loadTeacherClasses();
        if (is_immediate && data.class_id) {
          this.joinClassroom(data.class_id);
        }
      } else {
        this.showToast(data.detail || "Failed to create class", 'error');
      }
    } catch (err) {
      this.showToast("Class creation error", 'error');
    }
  },

  async joinClassroom(classId) {
    try {
      const res = await fetch(`/api/classes/${classId}/join`, { method: 'POST' });
      const joinData = await res.json();
      if (!res.ok) {
        this.showToast(joinData.detail || "Unable to join class", 'error');
        return;
      }

      const clRes = await fetch(`/api/classes/${classId}`);
      const cl = await clRes.json();
      this.activeClass = cl;

      document.getElementById('classroom-modal-title').textContent = `${cl.course_code}: ${cl.title}`;
      const roleChip = document.getElementById('classroom-role-chip');
      roleChip.textContent = joinData.role_in_class.toUpperCase();
      roleChip.className = `badge ${joinData.is_monitor ? 'badge-monitor' : (joinData.role_in_class === 'host' ? 'badge-primary' : 'badge-accent')}`;

      // End class button for host teacher or admin
      const btnEnd = document.getElementById('btn-end-class');
      if (joinData.role_in_class === 'host' || this.currentUser.role === 'admin') {
        btnEnd.style.display = 'inline-flex';
      } else {
        btnEnd.style.display = 'none';
      }

      document.getElementById('modal-classroom').style.display = 'flex';
      this.showToast(joinData.message, joinData.is_monitor ? 'warning' : 'success');

      // Start live participant & chat updates
      await this.refreshClassroomRoomData();
      if (this.classPollInterval) clearInterval(this.classPollInterval);
      this.classPollInterval = setInterval(() => this.refreshClassroomRoomData(), 3500);

      lucide.createIcons();
    } catch (err) {
      this.showToast("Classroom connection failed", 'error');
    }
  },

  async refreshClassroomRoomData() {
    if (!this.activeClass) return;
    const classId = this.activeClass.id;

    try {
      // Participants
      const pRes = await fetch(`/api/classes/${classId}/participants`);
      const participants = await pRes.json();
      document.getElementById('classroom-participant-count').textContent = participants.length;

      const rosterContainer = document.getElementById('classroom-participants-pane');
      rosterContainer.innerHTML = participants.map(p => {
        let badgeClass = 'badge-primary';
        let badgeLabel = 'Student';
        if (p.role_in_class === 'host') {
          badgeClass = 'badge-primary';
          badgeLabel = 'Host / Faculty';
        } else if (p.role_in_class === 'monitor') {
          badgeClass = 'badge-monitor';
          badgeLabel = `Observer (${p.platform_role.toUpperCase()})`;
        }

        return `
          <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; background: #0F172A; border-radius: 4px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <div style="width: 24px; height: 24px; border-radius: 50%; background: #334155; font-size: 10.5px; display: flex; align-items: center; justify-content: center; font-weight: bold;">
                ${p.full_name[0]}
              </div>
              <span style="font-size: 12.5px; font-weight: 500;">${p.full_name}</span>
            </div>
            <span class="badge ${badgeClass}" style="font-size: 10px;">${badgeLabel}</span>
          </div>
        `;
      }).join('');

      // Messages
      const mRes = await fetch(`/api/classes/${classId}/messages`);
      const messages = await mRes.json();
      const chatContainer = document.getElementById('classroom-chat-messages');
      chatContainer.innerHTML = messages.map(m => `
        <div style="font-size: 12px; line-height: 1.35;">
          <strong style="color: ${m.user_role === 'teacher' ? '#60A5FA' : '#94A3B8'};">${m.user_name}:</strong>
          <span style="color: #E2E8F0; margin-left: 4px;">${m.message}</span>
        </div>
      `).join('');
      chatContainer.scrollTop = chatContainer.scrollHeight;

    } catch (err) {
      console.error("Room refresh error:", err);
    }
  },

  switchClassSideTab(tab) {
    const isRoster = tab === 'roster';
    document.getElementById('classroom-participants-pane').style.display = isRoster ? 'flex' : 'none';
    document.getElementById('classroom-chat-pane').style.display = isRoster ? 'none' : 'flex';
    document.getElementById('tab-class-roster').style.borderBottom = isRoster ? '2px solid var(--accent)' : 'none';
    document.getElementById('tab-class-chat').style.borderBottom = isRoster ? 'none' : '2px solid var(--accent)';
  },

  async sendClassroomMessage() {
    const input = document.getElementById('classroom-chat-input');
    const msg = input.value.trim();
    if (!msg || !this.activeClass) return;

    try {
      await fetch(`/api/classes/${this.activeClass.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg })
      });
      input.value = '';
      await this.refreshClassroomRoomData();
    } catch (err) {
      this.showToast("Message could not be sent", 'error');
    }
  },

  toggleClassMic() {
    const btn = document.getElementById('btn-class-mic');
    btn.classList.toggle('active-off');
    const isMuted = btn.classList.contains('active-off');
    this.showToast(isMuted ? "Microphone muted" : "Microphone unmuted", "primary");
  },

  toggleClassCam() {
    const btn = document.getElementById('btn-class-cam');
    btn.classList.toggle('active-off');
    const isOff = btn.classList.contains('active-off');
    this.showToast(isOff ? "Camera turned off" : "Camera turned on", "primary");
  },

  toggleClassScreen() {
    const btn = document.getElementById('btn-class-screen');
    btn.classList.toggle('active-off');
    const isSharing = !btn.classList.contains('active-off');
    this.showToast(isSharing ? "Screen sharing started" : "Screen sharing stopped", "primary");
  },

  toggleClassFullscreen() {
    const modalOverlay = document.getElementById('modal-classroom');
    const container = document.getElementById('classroom-modal-container');
    if (!modalOverlay || !container) return;

    const enteringFullscreen = !this.isClassFullscreen;
    this.isClassFullscreen = enteringFullscreen;
    container.classList.toggle('classroom-fullscreen', enteringFullscreen);
    modalOverlay.classList.toggle('classroom-fullscreen-overlay', enteringFullscreen);

    if (enteringFullscreen) {
      const reqFs = container.requestFullscreen || container.webkitRequestFullscreen || container.msRequestFullscreen;
      if (reqFs) {
        Promise.resolve(reqFs.call(container))
          .then(() => { this._inNativeFs = true; })
          .catch(() => { this._inNativeFs = false; });
      }
    } else {
      const exitFs = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
      if (document.fullscreenElement && exitFs) {
        Promise.resolve(exitFs.call(document)).catch(() => {});
      }
      this._inNativeFs = false;
    }

    this.updateFullscreenButtonVisuals(enteringFullscreen);
    this.showToast(enteringFullscreen ? "Live session expanded to full-screen" : "Exited full-screen view", "primary");
  },

  syncFullscreenUI() {
    const container = document.getElementById('classroom-modal-container');
    const modalOverlay = document.getElementById('modal-classroom');
    if (!container || !modalOverlay) return;
    if (document.fullscreenElement === container) {
      this._inNativeFs = true;
      return;
    }
    if (this._inNativeFs && !document.fullscreenElement && this.isClassFullscreen) {
      this._inNativeFs = false;
      this.isClassFullscreen = false;
      container.classList.remove('classroom-fullscreen');
      modalOverlay.classList.remove('classroom-fullscreen-overlay');
      this.updateFullscreenButtonVisuals(false);
    }
  },

  updateFullscreenButtonVisuals(isFullscreen) {
    const ctrlBtn = document.getElementById('btn-class-fullscreen');
    const topBtn = document.getElementById('btn-class-fullscreen-top');
    const svgIcon = isFullscreen
      ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

    if (ctrlBtn) {
      ctrlBtn.classList.toggle('active-fullscreen', isFullscreen);
      ctrlBtn.title = isFullscreen ? "Exit Full-Screen" : "Toggle Full-Screen Mode";
      ctrlBtn.innerHTML = svgIcon;
    }
    if (topBtn) {
      topBtn.innerHTML = `${svgIcon}<span id="fullscreen-top-label">${isFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>`;
    }
  },

  async executeEndClass() {
    if (!this.activeClass) return;
    try {
      const res = await fetch(`/api/classes/${this.activeClass.id}/end`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.leaveClassroom();
        await this.loadClasses();
      }
    } catch (err) {
      this.showToast("Failed to end class", 'error');
    }
  },

  leaveClassroom() {
    if (this.activeClass) {
      fetch(`/api/classes/${this.activeClass.id}/leave`, { method: 'POST' });
    }
    if (this.classPollInterval) clearInterval(this.classPollInterval);
    this.activeClass = null;

    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    this.isClassFullscreen = false;
    const container = document.getElementById('classroom-modal-container');
    const modalOverlay = document.getElementById('modal-classroom');
    if (container) container.classList.remove('classroom-fullscreen');
    if (modalOverlay) modalOverlay.classList.remove('classroom-fullscreen-overlay');
    this.updateFullscreenButtonVisuals(false);

    this.closeModal('modal-classroom');
  },

  // -------------------------------------------------------------
  // 5. FILE-BASED ASSIGNMENT & AI DETECTION (SECTION 3)
  // -------------------------------------------------------------
  async loadAssignments() {
    try {
      const res = await fetch('/api/assignments');
      const assignments = await res.json();
      this.assignments = assignments;

      const tbody = document.getElementById('assignments-table-body');
      if (assignments.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px;">No assignments found.</td></tr>`;
        return;
      }

      tbody.innerHTML = assignments.map(a => {
        let statusBadge = `<span class="badge badge-warning">Pending</span>`;
        if (a.submission_status === 'Graded') {
          statusBadge = `<span class="badge badge-success">Graded (${a.marks}/${a.max_marks})</span>`;
        } else if (a.submission_status === 'Submitted') {
          statusBadge = `<span class="badge badge-primary">Submitted</span>`;
        }

        const aiScoreDisplay = a.ai_score_pct !== null && a.ai_score_pct !== undefined ? 
          `<span class="badge ${a.ai_score_pct <= a.ai_threshold_pct ? 'badge-success' : 'badge-error'}" style="font-size: 11px;">${a.ai_score_pct}% AI (${a.ai_classification || 'Scanned'})</span>` :
          `<span class="text-caption">Not Submitted</span>`;

        return `
          <tr>
            <td>
              <strong>${a.course_code}</strong>
              <div class="text-caption">${a.course_title}</div>
            </td>
            <td>
              <div style="font-weight: 600; color: var(--text-main);">${a.title}</div>
              <div style="font-size: 11.5px; color: var(--secondary); max-width: 320px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                ${a.description}
              </div>
            </td>
            <td>${a.due_date}</td>
            <td><strong>${a.max_marks}</strong></td>
            <td><span class="badge badge-accent">&le; ${a.ai_threshold_pct}%</span></td>
            <td>${statusBadge}</td>
            <td>${aiScoreDisplay}</td>
            <td>
              <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.openSubmitModalFor(${a.id})">
                <i data-lucide="file-up" style="width: 13px; height: 13px;"></i>
                <span>${a.submission_status ? 'Resubmit File' : 'Upload File'}</span>
              </button>
            </td>
          </tr>
        `;
      }).join('');

      lucide.createIcons();
    } catch (err) {
      console.error("Assignments load error:", err);
    }
  },

  openSubmitModalFor(assignmentId) {
    this.showSubmitAssignmentModal(assignmentId);
  },

  async showSubmitAssignmentModal(preselectedId = null) {
    const modal = document.getElementById('modal-submit-assignment');
    const select = document.getElementById('modal-select-assignment');

    // Ensure assignments are loaded even when opened directly from Dashboard
    if (!this.assignments || this.assignments.length === 0) {
      try {
        const res = await fetch('/api/assignments');
        if (res.ok) {
          this.assignments = await res.json();
        }
      } catch (err) {
        console.error("Could not load assignments list:", err);
      }
    }

    if (this.assignments && this.assignments.length > 0) {
      select.innerHTML = this.assignments.map(a => `
        <option value="${a.id}" ${preselectedId == a.id ? 'selected' : ''}>
          ${a.course_code}: ${a.title} (Max AI: ${a.ai_threshold_pct}%)
        </option>
      `).join('');
    } else {
      select.innerHTML = `<option value="">Default Threshold Scan (20% AI Limit)</option>`;
    }

    this.onAssignmentSelectChange();
    this.clearSelectedFile();

    modal.style.display = 'flex';
    lucide.createIcons();
  },

  onAssignmentSelectChange() {
    const select = document.getElementById('modal-select-assignment');
    const selectedId = parseInt(select.value);
    const assignment = this.assignments.find(a => a.id === selectedId);
    if (assignment) {
      document.getElementById('modal-threshold-display').textContent = `${assignment.ai_threshold_pct}%`;
    } else {
      document.getElementById('modal-threshold-display').textContent = `20%`;
    }
    // Re-evaluate selected document when target assignment threshold changes
    if (this.selectedFile && !this.isScanningFile) {
      this.executeFileAIScan();
    }
  },

  onFileSelected(input) {
    if (input.files && input.files.length > 0) {
      this.handleFileSelected(input.files[0]);
    }
  },

  handleFileSelected(file) {
    this.selectedFile = file;
    this.latestScanResult = null;
    document.getElementById('selected-file-banner').style.display = 'flex';
    document.getElementById('selected-file-name').textContent = file.name;
    document.getElementById('selected-file-size').textContent = `${(file.size / 1024).toFixed(1)} KB`;
    document.getElementById('btn-run-ai-scan').disabled = false;
    document.getElementById('ai-scan-results').style.display = 'none';
    const errDiv = document.getElementById('ai-scan-error');
    if (errDiv) errDiv.style.display = 'none';
    document.getElementById('btn-final-submit').disabled = true;

    // Automatically trigger AI integrity detection pipeline upon file upload/selection (PDF/DOCX/DOC/TXT)
    this.executeFileAIScan();
  },

  clearSelectedFile() {
    this.selectedFile = null;
    this.latestScanResult = null;
    const fileInput = document.getElementById('assignment-file-input');
    if (fileInput) fileInput.value = '';
    document.getElementById('selected-file-banner').style.display = 'none';
    document.getElementById('btn-run-ai-scan').disabled = true;
    document.getElementById('ai-scan-results').style.display = 'none';
    const errDiv = document.getElementById('ai-scan-error');
    if (errDiv) errDiv.style.display = 'none';
    document.getElementById('btn-final-submit').disabled = true;
  },

  async loadSampleFile(type, ext) {
    const filename = type === 'human' ? `Sample_Human_Report.${ext}` : `Sample_AI_Essay.${ext}`;
    const mimeMap = {
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      txt: 'text/plain'
    };
    try {
      const res = await fetch(`/uploads/samples/${filename}`);
      if (!res.ok) throw new Error("Sample file not found on disk");
      const blob = await res.blob();
      const file = new File([blob], filename, { type: mimeMap[ext] || 'application/octet-stream' });
      this.handleFileSelected(file);
    } catch (err) {
      this.showToast("Could not fetch sample document", 'error');
    }
  },

  async executeFileAIScan() {
    if (!this.selectedFile) {
      this.showToast("Please select a document file (.pdf, .docx, .doc, .txt) to scan.", "error");
      return;
    }
    if (this.isScanningFile) return;
    this.isScanningFile = true;

    const select = document.getElementById('modal-select-assignment');
    const assignmentId = select ? parseInt(select.value, 10) : NaN;

    const btnScan = document.getElementById('btn-run-ai-scan');
    const errDiv = document.getElementById('ai-scan-error');
    if (errDiv) errDiv.style.display = 'none';

    btnScan.disabled = true;
    btnScan.innerHTML = `<i data-lucide="loader-2" class="animate-spin"></i><span>Parsing Document & Scanning AI Indicators...</span>`;
    lucide.createIcons();

    const formData = new FormData();
    formData.append('file', this.selectedFile);
    if (!Number.isNaN(assignmentId)) {
      formData.append('assignment_id', String(assignmentId));
    }

    try {
      const res = await fetch('/api/ai/scan-file', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();

      if (!res.ok) {
        const msg = typeof data.detail === 'string' ? data.detail : "Document extraction error";
        if (errDiv) {
          errDiv.innerHTML = `<strong>AI Scan Could Not Process Document:</strong> ${msg}`;
          errDiv.style.display = 'block';
        }
        document.getElementById('ai-scan-results').style.display = 'none';
        document.getElementById('btn-final-submit').disabled = true;
        this.showToast(msg, 'error');
        return;
      }

      this.latestScanResult = data;
      const resultsDiv = document.getElementById('ai-scan-results');
      resultsDiv.style.display = 'block';

      document.getElementById('ai-filename-label').textContent = `Document: ${data.filename}`;
      document.getElementById('ai-score-percentage').textContent = `${data.overall_ai_pct}%`;
      document.getElementById('ai-human-percentage').textContent = `${data.human_pct}%`;

      // Classification badge
      const classBadge = document.getElementById('ai-classification-badge');
      classBadge.textContent = data.classification;
      if (data.classification === 'Low AI indicators') {
        classBadge.className = 'badge badge-success';
      } else if (data.classification === 'Moderate AI indicators') {
        classBadge.className = 'badge badge-warning';
      } else {
        classBadge.className = 'badge badge-error';
      }

      // Bar
      const bar = document.getElementById('ai-meter-bar');
      bar.style.width = `${Math.min(100, data.overall_ai_pct)}%`;
      bar.className = `ai-meter-fill ${data.is_allowed ? 'safe' : 'flagged'}`;

      // Status
      const statusBadge = document.getElementById('ai-status-badge');
      statusBadge.textContent = data.status;
      statusBadge.className = `badge ${data.is_allowed ? 'badge-success' : 'badge-error'}`;

      // Metrics
      document.getElementById('metric-burstiness').textContent = data.metrics.burstiness;
      document.getElementById('metric-perplexity').textContent = data.metrics.perplexity_score;
      document.getElementById('metric-words').textContent = data.metrics.total_words;

      // Summary
      const summaryDiv = document.getElementById('ai-scan-summary');
      summaryDiv.textContent = data.summary;
      summaryDiv.style.backgroundColor = data.is_allowed ? 'var(--success-bg)' : 'var(--error-bg)';
      summaryDiv.style.color = data.is_allowed ? 'var(--success)' : 'var(--error)';

      // Flagged sentences
      const flaggedContainer = document.getElementById('ai-flagged-container');
      const flaggedList = document.getElementById('ai-flagged-list');
      if (data.flagged_sections && data.flagged_sections.length > 0) {
        flaggedContainer.style.display = 'block';
        flaggedList.innerHTML = data.flagged_sections.map(f => `
          <div style="background: white; border: 1px solid var(--border-color); padding: 6px 10px; border-radius: 4px;">
            <div style="font-weight: 500; color: var(--text-main);">"${f.sentence}"</div>
            <div style="font-size: 11px; color: var(--error); margin-top: 2px;">Probability: ${f.ai_probability}% • ${f.reason}</div>
          </div>
        `).join('');
      } else {
        flaggedContainer.style.display = 'none';
      }

      // Final Submission Button state: STRICTLY ENFORCED
      const btnSubmit = document.getElementById('btn-final-submit');
      if (data.is_allowed) {
        btnSubmit.disabled = false;
        this.showToast(`AI Scan Passed (${data.overall_ai_pct}% <= ${data.threshold_pct}%). Document cleared for upload!`, 'success');
      } else {
        btnSubmit.disabled = true;
        this.showToast(`AI Threshold Exceeded (${data.overall_ai_pct}% > ${data.threshold_pct}%). Submission blocked.`, 'error');
      }

    } catch (err) {
      this.showToast("Failed to process document with AI engine", 'error');
    } finally {
      this.isScanningFile = false;
      btnScan.disabled = false;
      btnScan.innerHTML = `<i data-lucide="cpu"></i><span>Scan Document with AI Engine</span>`;
      lucide.createIcons();
    }
  },

  async executeFinalFileSubmission() {
    if (!this.selectedFile || !this.latestScanResult || !this.latestScanResult.is_allowed) {
      this.showToast("Cannot submit: Document must pass AI Integrity Scan first!", "error");
      return;
    }

    const select = document.getElementById('modal-select-assignment');
    const assignmentId = parseInt(select.value);

    const formData = new FormData();
    formData.append('assignment_id', assignmentId);
    formData.append('file', this.selectedFile);

    try {
      const res = await fetch('/api/assignments/submit-file', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-submit-assignment');
        await this.loadAssignments();
      } else {
        this.showToast(data.detail || "Submission failed", 'error');
      }
    } catch (err) {
      this.showToast("Submission communication error", 'error');
    }
  },

  // -------------------------------------------------------------
  // 6. SEMESTER ENROLLMENT (SECTION 4 - ADMIN CONTROLLED)
  // -------------------------------------------------------------
  async loadEnrollmentStatusBadge() {
    try {
      const res = await fetch('/api/enrollment/settings');
      const settings = await res.json();
      this.enrollmentSettings = settings;

      const badge = document.getElementById('nav-enrollment-badge');
      const navItem = document.getElementById('nav-enrollment-item');

      if (settings.is_enabled) {
        badge.textContent = "OPEN";
        badge.className = "badge badge-success";
        navItem.classList.remove('disabled-nav');
        navItem.removeAttribute('data-tooltip');
      } else {
        badge.textContent = "CLOSED";
        badge.className = "badge badge-error";
        navItem.classList.add('disabled-nav');
        navItem.setAttribute('data-tooltip', `Enrollment is currently closed. Opening on ${settings.start_date} configured by Administrator.`);
      }
    } catch (err) {
      console.error("Enrollment settings error:", err);
    }
  },

  async loadEnrollment() {
    try {
      await this.loadEnrollmentStatusBadge();
      const settings = this.enrollmentSettings;
      const isAdmin = this.currentUser.role === 'admin';

      const statusContainer = document.getElementById('enrollment-status-card');
      if (settings.is_enabled) {
        statusContainer.style.background = "#EAF7F1";
        statusContainer.style.borderColor = "var(--success)";
        statusContainer.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
            <div>
              <span class="badge badge-success">ENROLLMENT ACTIVE & OPEN</span>
              <h3 style="margin: 6px 0 2px; color: var(--primary);">${settings.semester_name} Course Registration</h3>
              <p style="font-size: 12.5px; color: var(--secondary); margin: 0;">Registration Window: <strong>${settings.start_date}</strong> to <strong>${settings.end_date}</strong></p>
              <div style="font-size: 12px; color: var(--text-main); margin-top: 4px;">${settings.announcement_notes || ''}</div>
            </div>
            ${isAdmin ? `<button class="btn btn-secondary" onclick="app.navigateTo('admin-enrollment')">Manage Enrollment</button>` : ''}
          </div>
        `;
      } else {
        statusContainer.style.background = "#FEF7EC";
        statusContainer.style.borderColor = "var(--warning)";
        statusContainer.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
            <div>
              <span class="badge badge-warning">ENROLLMENT CURRENTLY CLOSED</span>
              <h3 style="margin: 6px 0 2px; color: var(--primary);">${settings.semester_name} Registration</h3>
              <p style="font-size: 12.5px; color: var(--secondary); margin: 0;">Official Opening Date: <strong>${settings.start_date}</strong></p>
              <div style="font-size: 12px; color: var(--text-main); margin-top: 4px;">
                Enrollment will become accessible once activated by the Administrator. Courses below are officially published for your curriculum review.
              </div>
            </div>
            ${isAdmin ? `<button class="btn btn-accent" onclick="app.navigateTo('admin-enrollment')">Activate Enrollment</button>` : ''}
          </div>
        `;
      }

      // Load offered courses
      const cRes = await fetch('/api/enrollment/offered-courses');
      const courses = await cRes.json();
      const grid = document.getElementById('offered-courses-grid');

      grid.innerHTML = courses.map(c => {
        let actionBtn = '';
        if (this.currentUser && ['student', 'cr'].includes(this.currentUser.role)) {
          if (c.is_enrolled) {
            actionBtn = `<span class="badge badge-success"><i data-lucide="check"></i> Enrolled</span>`;
          } else if (!settings.is_enabled) {
            actionBtn = `
              <button class="btn btn-secondary has-tooltip" style="padding: 6px 12px; font-size: 12px;" disabled data-tooltip="Enrollment is closed until ${settings.start_date}">
                Enrollment Closed
              </button>
            `;
          } else {
            actionBtn = `
              <button class="btn btn-accent" style="padding: 6px 12px; font-size: 12px;" onclick="app.executeCourseEnrollment(${c.id})">
                Enroll Course
              </button>
            `;
          }
        }

        return `
          <div class="card" style="padding: 16px;">
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
              <span class="badge badge-primary">${c.code}</span>
              <span class="text-caption">${c.credit_hours} Credit Hours</span>
            </div>
            <h4 style="font-size: 14.5px; margin-bottom: 4px;">${c.title}</h4>
            <div style="font-size: 12px; color: var(--secondary); margin-bottom: 8px;">Faculty: <strong>${c.teacher_name}</strong></div>
            <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.4; margin-bottom: 12px;">${c.description}</p>
            <div style="display: flex; justify-content: flex-end;">${actionBtn}</div>
          </div>
        `;
      }).join('');

      lucide.createIcons();
    } catch (err) {
      console.error("Enrollment error:", err);
    }
  },

  async executeCourseEnrollment(courseId) {
    try {
      const res = await fetch('/api/enrollment/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offered_course_id: courseId })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadEnrollment();
      } else {
        this.showToast(data.detail || "Enrollment failed", 'error');
      }
    } catch (err) {
      this.showToast("Enrollment communication error", 'error');
    }
  },

  async loadAdminEnrollment() {
    const res = await fetch('/api/enrollment/settings');
    const settings = await res.json();
    document.getElementById('admin-enroll-semester').value = settings.semester_name;
    document.getElementById('admin-enroll-start').value = settings.start_date;
    document.getElementById('admin-enroll-end').value = settings.end_date;
    document.getElementById('admin-enroll-status-toggle').value = settings.is_enabled ? "1" : "0";
    document.getElementById('admin-enroll-notes').value = settings.announcement_notes || '';
  },

  async handleSaveEnrollmentSettings(e) {
    e.preventDefault();
    const semester_name = document.getElementById('admin-enroll-semester').value;
    const start_date = document.getElementById('admin-enroll-start').value;
    const end_date = document.getElementById('admin-enroll-end').value;
    const is_enabled = document.getElementById('admin-enroll-status-toggle').value === "1";
    const announcement_notes = document.getElementById('admin-enroll-notes').value;

    try {
      const res = await fetch('/api/enrollment/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ semester_name, start_date, end_date, is_enabled, announcement_notes })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadEnrollmentStatusBadge();
      }
    } catch (err) {
      this.showToast("Failed to save enrollment settings", 'error');
    }
  },

  async handlePublishNewCourse(e) {
    e.preventDefault();
    const code = document.getElementById('admin-new-course-code').value;
    const title = document.getElementById('admin-new-course-title').value;
    const credit_hours = parseInt(document.getElementById('admin-new-course-credits').value);
    const teacher_name = document.getElementById('admin-new-course-teacher').value;
    const description = document.getElementById('admin-new-course-desc').value;

    try {
      const res = await fetch('/api/enrollment/offered-courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code, title, department: "Computer Science & IT",
          credit_hours, semester: 6, teacher_name, description
        })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        document.getElementById('admin-publish-course-form').reset();
      }
    } catch (err) {
      this.showToast("Failed to publish course", 'error');
    }
  },

  // -------------------------------------------------------------
  // 7. SUBJECT ATTENDANCE & ADMIT CARD FILTERING + HOD OVERRIDES
  // -------------------------------------------------------------
  async loadAttendance() {
    try {
      const res = await fetch('/api/attendance');
      const records = await res.json();
      const banner = document.getElementById('attendance-summary-banner');
      const container = document.getElementById('attendance-subjects-container');
      const heading = document.getElementById('attendance-view-heading');
      const subtitle = document.getElementById('attendance-view-subtitle');

      const isStudentOrCr = ['student', 'cr'].includes(this.currentUser.role);

      if (isStudentOrCr) {
        heading.textContent = "Individual Subject Attendance";
        subtitle.textContent = "Attendance is tracked separately for each enrolled subject. Subjects below 75% are excluded from your Admit Card PDF.";

        const total = records.length;
        const eligibleCount = records.filter(r => r.attendance_pct >= 75).length;
        const shortCount = total - eligibleCount;

        banner.innerHTML = `
          <div class="card no-lift" style="border-left: 4px solid ${shortCount === 0 ? 'var(--success)' : 'var(--warning)'};">
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
              <div>
                <div class="text-caption">Semester 5 Attendance Compliance Summary</div>
                <h3 style="margin: 4px 0; font-size: 16px;">
                  ${eligibleCount} of ${total} Subjects Meet Examination Threshold (&ge; 75%)
                </h3>
                <p style="font-size: 12.5px; color: var(--secondary); margin: 0;">
                  ${shortCount > 0
                    ? `${shortCount} subject(s) are currently below 75% and will be automatically excluded from generated Admit Card PDFs unless waived by HOD.`
                    : `All enrolled subjects satisfy the 75% attendance requirement for Midterm & Final Admit Cards.`}
                </p>
              </div>
              <button class="btn btn-accent" onclick="app.navigateTo('admit-cards')">
                <i data-lucide="id-card"></i>
                <span>View Admit Card Status</span>
              </button>
            </div>
          </div>
        `;

        container.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 16px; margin-bottom: 24px;">
            ${records.map(r => {
              const ok = r.attendance_pct >= 75;
              return `
                <div class="card" style="padding: 18px; border-top: 3px solid ${ok ? 'var(--success)' : 'var(--error)'};">
                  <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <span class="badge badge-primary">${r.code}</span>
                    <span class="badge ${ok ? 'badge-success' : 'badge-error'}">
                      ${ok ? 'Eligible (≥ 75%)' : 'Excluded (< 75%)'}
                    </span>
                  </div>
                  <h4 style="font-size: 15px; margin-bottom: 4px;">${r.title}</h4>
                  <div style="font-size: 12px; color: var(--secondary); margin-bottom: 10px;">
                    Instructor: <strong>${r.teacher_name}</strong> • ${r.credit_hours} CH
                  </div>
                  <div style="display: flex; align-items: baseline; justify-content: space-between; font-size: 13px;">
                    <span>Classes Attended: <strong>${r.classes_attended} / ${r.classes_held}</strong></span>
                    <strong style="font-size: 18px; color: ${ok ? 'var(--success)' : 'var(--error)'};">${r.attendance_pct}%</strong>
                  </div>
                  <div class="att-progress-track">
                    <div class="att-progress-fill ${ok ? 'eligible' : 'short'}" style="width: ${Math.min(100, r.attendance_pct)}%;"></div>
                    <div class="att-threshold-marker" title="75% Required"></div>
                  </div>
                  <div style="font-size: 11px; color: ${ok ? 'var(--success)' : 'var(--error)'}; font-weight: 500;">
                    ${ok ? 'Included on Examination Admit Card PDF' : 'Omitted from Admit Card PDF unless HOD override granted'}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      } else {
        heading.textContent = "Subject-Wise Student Attendance Ledger";
        subtitle.textContent = "Update individual subject attendance per student. Changes apply immediately to Admit Card eligibility and PDF generation.";
        banner.innerHTML = '';

        container.innerHTML = `
          <div class="data-table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Student</th>
                  <th>Attended / Held</th>
                  <th>Percentage</th>
                  <th>Exam Status</th>
                  <th>Update Attendance</th>
                </tr>
              </thead>
              <tbody>
                ${records.map(r => {
                  const ok = r.attendance_pct >= 75;
                  return `
                    <tr>
                      <td><strong>${r.course_code}</strong><div class="text-caption">${r.course_title}</div></td>
                      <td><strong>${r.student_name}</strong><div class="text-caption">${r.roll_no}</div></td>
                      <td>
                        <div style="display: flex; align-items: center; gap: 6px;">
                          <input type="number" id="att-attended-${r.enrollment_id}" class="form-input" style="width: 68px; padding: 4px 8px;" value="${r.classes_attended}" min="0">
                          <span>/</span>
                          <input type="number" id="att-held-${r.enrollment_id}" class="form-input" style="width: 68px; padding: 4px 8px;" value="${r.classes_held}" min="1">
                        </div>
                      </td>
                      <td><strong style="color: ${ok ? 'var(--success)' : 'var(--error)'};">${r.attendance_pct}%</strong></td>
                      <td><span class="badge ${ok ? 'badge-success' : 'badge-error'}">${ok ? 'Included' : 'Excluded (<75%)'}</span></td>
                      <td>
                        <button class="btn btn-primary" style="padding: 5px 12px; font-size: 12px;" onclick="app.updateStudentAttendance(${r.enrollment_id})">
                          Save
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `;
      }

      lucide.createIcons();
    } catch (err) {
      console.error("Attendance load error:", err);
    }
  },

  async updateStudentAttendance(enrollmentId) {
    const attendedInput = document.getElementById(`att-attended-${enrollmentId}`);
    const heldInput = document.getElementById(`att-held-${enrollmentId}`);
    const classes_attended = parseInt(attendedInput.value, 10);
    const classes_held = parseInt(heldInput.value, 10);

    try {
      const res = await fetch('/api/attendance/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollment_id: enrollmentId, classes_attended, classes_held })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadAttendance();
      } else {
        this.showToast(data.detail || "Could not update attendance", 'error');
      }
    } catch (err) {
      this.showToast("Failed to update attendance", 'error');
    }
  },

  switchAdmitTab(examType) {
    this.currentAdmitTab = examType;
    const isMid = examType === 'midterm';
    document.getElementById('tab-admit-midterm').className = isMid ? 'btn btn-accent' : 'btn btn-secondary';
    document.getElementById('tab-admit-final').className = isMid ? 'btn btn-secondary' : 'btn btn-accent';
    this.loadAdmitCards();
  },

  async downloadAdmitCardPDF() {
    const examType = this.currentAdmitTab;
    try {
      const res = await fetch(`/api/admit-card/student/${examType}/pdf`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        this.showToast(err.detail || "Cannot download Admit Card PDF at this time.", 'error');
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Slate_Admit_Card_${this.currentUser.identifier}_${examType}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      this.showToast(`Downloaded filtered ${examType.toUpperCase()} Admit Card PDF`, 'success');
    } catch (err) {
      this.showToast("Failed to download Admit Card PDF", 'error');
    }
  },

  async loadAdmitCards() {
    const examType = this.currentAdmitTab;

    try {
      // 1. Fetch Eligibility Details (with per-subject breakdown)
      const elRes = await fetch('/api/admit-card/eligibility');
      const elData = await elRes.json();
      const check = elData[examType];
      const subjects = elData.subjects || [];

      // Update Admit Tab Disabled Indicators & Tooltips
      const tabMid = document.getElementById('tab-admit-midterm');
      const tabFin = document.getElementById('tab-admit-final');
      if (tabMid) {
        if (!elData.midterm.is_issued) {
          tabMid.classList.add('has-tooltip');
          tabMid.setAttribute('data-tooltip', 'Midterm admit cards have not been issued yet.');
          tabMid.innerHTML = 'Midterm Examination <span style="opacity:0.75;font-size:11px;">(Not Issued)</span>';
        } else {
          tabMid.classList.remove('has-tooltip');
          tabMid.removeAttribute('data-tooltip');
          tabMid.textContent = 'Midterm Examination';
        }
      }
      if (tabFin) {
        if (!elData.final.is_issued) {
          tabFin.classList.add('has-tooltip');
          tabFin.setAttribute('data-tooltip', 'Final-term admit cards have not been issued yet.');
          tabFin.innerHTML = 'Final-Term Examination <span style="opacity:0.75;font-size:11px;">(Not Issued)</span>';
        } else {
          tabFin.classList.remove('has-tooltip');
          tabFin.removeAttribute('data-tooltip');
          tabFin.textContent = 'Final-Term Examination';
        }
      }

      // Render Eligibility Card
      const elCard = document.getElementById('admit-eligibility-card');
      const isEligible = check.is_eligible;
      const isIssued = check.is_issued;

      const btnPdf = document.getElementById('btn-download-admit-pdf');
      if (btnPdf) btnPdf.disabled = !(isIssued && isEligible);

      let badgeState = '';
      if (!isIssued) badgeState = `<span class="badge badge-warning">Slip Not Issued Yet</span>`;
      else if (isEligible && check.excluded_count > 0) badgeState = `<span class="badge badge-warning">Partial Slip (${check.included_count}/${subjects.length} Subjects)</span>`;
      else if (isEligible) badgeState = `<span class="badge badge-success">Eligible to Print</span>`;
      else badgeState = `<span class="badge badge-error">Action Required / Ineligible</span>`;

      elCard.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border-color); padding-bottom: 12px; margin-bottom: 14px;">
          <div>
            <h3 style="font-size: 15px; margin: 0 0 2px;">${examType.toUpperCase()} Examination Admit Card Status</h3>
            <span class="text-caption">${elData.student_name} (${elData.roll_no})</span>
          </div>
          ${badgeState}
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; font-size: 12.5px; margin-bottom: 16px;">
          <div style="background: #F8FAFC; padding: 10px; border-radius: 6px; border: 1px solid var(--border-color);">
            <div class="text-caption">Subject Eligibility</div>
            <strong style="color: ${check.included_count > 0 ? 'var(--success)' : 'var(--error)'}; font-size: 14px;">
              ${check.included_count} / ${subjects.length} Subjects Eligible
            </strong>
            <div style="font-size: 11px; color: var(--secondary);">Rule: &ge; 75% per subject ${check.attendance_overridden ? '(HOD Override Active)' : ''}</div>
          </div>
          <div style="background: #F8FAFC; padding: 10px; border-radius: 6px; border: 1px solid var(--border-color);">
            <div class="text-caption">Semester Fee Clearance</div>
            <strong style="color: ${elData.fee_status === 'Paid' ? 'var(--success)' : 'var(--warning)'}; font-size: 14px;">${elData.fee_status}</strong>
            <div style="font-size: 11px; color: var(--secondary);">${examType === 'midterm' ? 'Not Required for Midterm' : (check.fee_overridden ? 'Overridden by HOD' : 'Required for Final')}</div>
          </div>
          <div style="background: #F8FAFC; padding: 10px; border-radius: 6px; border: 1px solid var(--border-color);">
            <div class="text-caption">Examination Directives</div>
            <div style="font-size: 12px; color: var(--text-main);">${check.message}</div>
          </div>
        </div>

        <div style="border-top: 1px solid var(--border-subtle); padding-top: 12px;">
          <div style="font-size: 12px; font-weight: 600; color: var(--secondary); margin-bottom: 8px;">Subject-Wise Admit Card Filtering Breakdown:</div>
          <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px;">
            ${subjects.map(sub => {
              const subOk = examType === 'midterm' ? sub.is_eligible_midterm : sub.is_eligible_final;
              const subOvr = examType === 'midterm' ? sub.overridden_midterm : sub.overridden_final;
              return `
                <div style="padding: 8px 10px; border-radius: 6px; border: 1px solid ${subOk ? '#BBF7D0' : '#FECACA'}; background: ${subOk ? '#F0FDF4' : '#FEF2F2'}; font-size: 12px;">
                  <div style="display: flex; justify-content: space-between; align-items: center;">
                    <strong>${sub.code}</strong>
                    <span class="badge ${subOk ? 'badge-success' : 'badge-error'}" style="font-size: 10.5px;">${sub.attendance_pct}%</span>
                  </div>
                  <div style="font-size: 11px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${sub.title}</div>
                  <div style="font-size: 10.5px; font-weight: 600; color: ${subOk ? 'var(--success)' : 'var(--error)'}; margin-top: 2px;">
                    ${subOvr ? 'Included (HOD Override)' : (subOk ? 'Included on Admit Card' : 'Excluded from Admit Card')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;

      // 2. Fetch or Block Document View
      const docContainer = document.getElementById('admit-card-doc-container');
      if (!isIssued) {
        docContainer.innerHTML = `
          <div style="text-align: center; padding: 48px; color: var(--secondary);">
            <i data-lucide="clock" style="width: 48px; height: 48px; margin: 0 auto 12px; color: var(--warning);"></i>
            <h3 style="color: var(--primary);">${examType.toUpperCase()} Admit Cards Have Not Been Issued Yet</h3>
            <p style="font-size: 13px; max-width: 460px; margin: 6px auto;">
              The Controller of Examinations has not released the examination slips for this session. Please check back following faculty grade freeze.
            </p>
          </div>
        `;
        lucide.createIcons();
        return;
      }

      if (!isEligible) {
        docContainer.innerHTML = `
          <div style="text-align: center; padding: 48px; color: var(--secondary);">
            <i data-lucide="shield-alert" style="width: 48px; height: 48px; margin: 0 auto 12px; color: var(--error);"></i>
            <h3 style="color: var(--error);">Admit Card Access Restricted</h3>
            <p style="font-size: 13px; max-width: 480px; margin: 6px auto;">
              ${check.message}
            </p>
            <div style="margin-top: 14px;">
              <button class="btn btn-primary" onclick="app.navigateTo('complaints')">Petition HOD for Concession</button>
            </div>
          </div>
        `;
        lucide.createIcons();
        return;
      }

      // Render Official Document (containing strictly attendance-eligible subjects!)
      const docRes = await fetch(`/api/admit-card/student/${examType}`);
      const card = await docRes.json();
      const excludedNotice = (card.excluded_schedule && card.excluded_schedule.length > 0)
        ? `
          <div class="no-print" style="background: #FEF2F2; border: 1px solid #FCA5A5; border-left: 4px solid var(--error); padding: 12px 14px; border-radius: 6px; margin-bottom: 18px; font-family: var(--font-family);">
            <strong style="color: var(--error); font-size: 13px; display: block; margin-bottom: 4px;">
              Subjects Excluded from Admit Card PDF Due to Attendance (&lt; 75%):
            </strong>
            ${card.excluded_schedule.map(ex => `
              <div style="font-size: 12px; color: #7F1D1D;">
                &bull; <strong>${ex.code} - ${ex.course}</strong> (${ex.attendance_pct}% attendance) &mdash; <em>Omitted from official printed slip.</em>
              </div>
            `).join('')}
          </div>
        `
        : '';

      docContainer.innerHTML = `
        ${excludedNotice}
        <div class="doc-header">
          <div style="font-size: 20px; font-weight: bold; letter-spacing: 1px; color: #1E293B;">SLATE</div>
          <div style="font-size: 13px; font-weight: 600; color: #475569; text-transform: uppercase;">Office of the Controller of Examinations</div>
          <div style="font-size: 15px; font-weight: bold; margin-top: 8px; text-decoration: underline;">EXAMINATION ADMIT CARD / ROLL NUMBER SLIP - ${examType.toUpperCase()} 2026</div>
        </div>

        <div style="display: grid; grid-template-columns: 3fr 1fr; gap: 20px; margin-bottom: 20px; border: 1px solid #94A3B8; padding: 14px;">
          <div>
            <table style="border: none; margin: 0;">
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold; width: 140px;">Candidate Name:</td><td style="border: none; padding: 4px 8px;">${card.full_name}</td></tr>
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold;">Roll Number:</td><td style="border: none; padding: 4px 8px;"><strong style="font-size: 15px; color: #1E293B;">${card.identifier}</strong></td></tr>
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold;">Program & Major:</td><td style="border: none; padding: 4px 8px;">Bachelor of Science in Computer Science</td></tr>
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold;">Semester / Section:</td><td style="border: none; padding: 4px 8px;">Semester ${card.semester} • Section ${card.section}</td></tr>
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold;">Examination Center:</td><td style="border: none; padding: 4px 8px;">${card.exam_center}</td></tr>
              <tr style="border: none;"><td style="border: none; padding: 4px 8px; font-weight: bold;">Allotted Seat No:</td><td style="border: none; padding: 4px 8px;"><strong style="color: #2563EB;">${card.seat_no}</strong></td></tr>
            </table>
          </div>
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; border-left: 1px dashed #CBD5E1; padding-left: 16px;">
            <div style="width: 100px; height: 120px; border: 1px solid #64748B; display: flex; align-items: center; justify-content: center; font-size: 11px; color: #64748B; background: #F8FAFC;">
              Photograph
            </div>
            <div style="margin-top: 8px; font-family: monospace; font-size: 12px; letter-spacing: 2px;">||||||||||||||||||||</div>
            <div style="font-size: 9.5px; color: #64748B;">VERIFIED BIOMETRIC</div>
          </div>
        </div>

        <h4 style="font-size: 13.5px; font-weight: bold; margin-bottom: 6px;">SCHEDULE OF ELIGIBLE THEORY EXAMINATIONS (${card.schedule.length} PAPERS):</h4>
        <table>
          <thead>
            <tr>
              <th>Course Code</th>
              <th>Course Title</th>
              <th>Exam Date</th>
              <th>Day</th>
              <th>Timing Slot</th>
              <th>Hall / Room</th>
              <th>Seat No</th>
              <th>Invigilator Sig.</th>
            </tr>
          </thead>
          <tbody>
            ${card.schedule.map(s => `
              <tr>
                <td><strong>${s.code}</strong></td>
                <td>${s.course}</td>
                <td>${s.date}</td>
                <td>${s.day}</td>
                <td>${s.time}</td>
                <td>${s.room}</td>
                <td>${s.seat}</td>
                <td></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div style="margin-top: 18px; font-size: 11.5px; line-height: 1.5; color: #334155; border: 1px solid #CBD5E1; padding: 12px; background: #F8FAFC;">
          <strong>MANDATORY INSTRUCTIONS FOR CANDIDATES:</strong>
          <pre style="font-family: inherit; white-space: pre-line; margin-top: 4px;">${card.instructions}</pre>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-top: 36px; padding: 0 20px;">
          <div style="text-align: center;">
            <div style="width: 160px; border-bottom: 1px solid #1E293B; margin-bottom: 6px;"></div>
            <span style="font-size: 11px; font-weight: bold;">Candidate's Signature</span>
          </div>
          <div style="text-align: center;">
            <div style="width: 160px; border-bottom: 1px solid #1E293B; margin-bottom: 6px;"></div>
            <span style="font-size: 11px; font-weight: bold;">Controller of Examinations</span>
          </div>
        </div>
      `;

      lucide.createIcons();
    } catch (err) {
      console.error("Admit card load error:", err);
    }
  },

  async loadHODOverrides() {
    try {
      const rosterRes = await fetch('/api/admit-card/roster');
      const roster = await rosterRes.json();
      this.hodRoster = roster;

      const tbody = document.getElementById('hod-roster-table-body');
      tbody.innerHTML = roster.map(st => {
        const shortSubjects = st.short_subjects || [];
        const attDetail = shortSubjects.length === 0
          ? `<span class="badge badge-success">All ${st.subjects_total} &ge; 75%</span>`
          : `<span class="badge badge-error" title="${shortSubjects.map(x => x.code + ': ' + x.attendance_pct + '%').join(', ')}">${st.attendance_pct}% (${shortSubjects.map(x => x.code + ' ' + x.attendance_pct + '%').join(', ')})</span>`;

        return `
          <tr>
            <td><strong>${st.identifier}</strong></td>
            <td>${st.full_name}</td>
            <td>${attDetail}</td>
            <td>
              <span class="badge ${st.fee_status === 'Paid' ? 'badge-success' : 'badge-warning'}">
                ${st.fee_status}
              </span>
            </td>
            <td>
              <span class="badge ${st.midterm_eligible ? 'badge-success' : 'badge-error'}">
                ${st.midterm_eligible ? `Eligible (${st.midterm_eligible_count}/${st.subjects_total})` : 'Ineligible'}
              </span>
            </td>
            <td>
              <span class="badge ${st.final_eligible ? 'badge-success' : 'badge-error'}">
                ${st.final_eligible ? `Eligible (${st.final_eligible_count}/${st.subjects_total})` : 'Ineligible'}
              </span>
            </td>
            <td>
              ${st.has_override ? `<span class="badge badge-accent">Override Active</span>` : `<span class="text-caption">None</span>`}
            </td>
            <td>
              <button class="btn btn-secondary" style="padding: 4px 10px; font-size: 11.5px;" onclick="app.showHODOverrideModal(${st.id})">
                Manage Override
              </button>
            </td>
          </tr>
        `;
      }).join('');

      // Overrides audit log
      const logRes = await fetch('/api/admit-card/overrides-log');
      const logs = await logRes.json();
      const logTbody = document.getElementById('hod-overrides-log-table');
      if (logs.length === 0) {
        logTbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 18px;">No official overrides logged yet.</td></tr>`;
      } else {
        logTbody.innerHTML = logs.map(l => `
          <tr>
            <td><span class="text-caption">${l.created_at}</span></td>
            <td><strong>${l.student_name}</strong> (${l.roll_no})</td>
            <td><span class="badge badge-primary">${l.exam_type.toUpperCase()}${l.course_code ? ' • ' + l.course_code : ''}</span></td>
            <td>${l.override_attendance ? 'Attendance ' : ''}${l.override_fee ? 'Fee Clearance' : ''}</td>
            <td><strong>${l.authorized_by_name}</strong></td>
            <td><span style="font-size: 12px; color: var(--secondary);">${l.reason}</span></td>
          </tr>
        `).join('');
      }

      lucide.createIcons();
    } catch (err) {
      console.error("HOD overrides load error:", err);
    }
  },

  selectedOverrideStudentId: null,
  showHODOverrideModal(studentId) {
    const st = (this.hodRoster || []).find(s => s.id === studentId);
    if (!st) return;
    this.selectedOverrideStudentId = studentId;
    const subjects = st.subjects || [];

    document.getElementById('override-student-preview').innerHTML = `
      <div style="font-weight: 600; font-size: 13.5px;">Student: ${st.full_name} (${st.identifier})</div>
      <div style="font-size: 12px; color: var(--secondary); margin-top: 2px;">
        Average Attendance: <strong>${st.attendance_pct}%</strong> | Fee Status: <strong>${st.fee_status}</strong>
      </div>
    `;

    const courseSelect = document.getElementById('override-course-select');
    if (courseSelect) {
      courseSelect.innerHTML = `
        <option value="">All Enrolled Subjects</option>
        ${subjects.map(sub => `<option value="${sub.course_id}">${sub.code}: ${sub.title} (${sub.attendance_pct}%)</option>`).join('')}
      `;
    }

    document.getElementById('modal-hod-override').style.display = 'flex';
  },

  async handleExecuteHODOverride(e) {
    e.preventDefault();
    const exam_type = document.getElementById('override-exam-type').value;
    const courseSelect = document.getElementById('override-course-select');
    const course_id = courseSelect && courseSelect.value ? parseInt(courseSelect.value, 10) : null;
    const override_attendance = document.getElementById('override-check-att').checked;
    const override_fee = document.getElementById('override-check-fee').checked;
    const reason = document.getElementById('override-reason').value;

    try {
      const res = await fetch('/api/admit-card/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_id: this.selectedOverrideStudentId,
          course_id,
          exam_type,
          override_attendance,
          override_fee,
          reason
        })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-hod-override');
        document.getElementById('hod-override-form').reset();
        await this.loadHODOverrides();
      }
    } catch (err) {
      this.showToast("Failed to record override", 'error');
    }
  },

  async loadAdminAdmitControl() {
    const res = await fetch('/api/admit-card/settings');
    const settings = await res.json();

    const midBadge = document.getElementById('admin-midterm-status-badge');
    const btnMid = document.getElementById('btn-toggle-midterm-issuance');
    if (settings.midterm) {
      midBadge.textContent = "Currently Issued";
      midBadge.className = "badge badge-success";
      btnMid.textContent = "Withdraw Midterm Cards";
      btnMid.setAttribute('data-action', 'disable');
    } else {
      midBadge.textContent = "Currently Withheld";
      midBadge.className = "badge badge-warning";
      btnMid.textContent = "Issue Midterm Cards";
      btnMid.setAttribute('data-action', 'enable');
    }

    const finBadge = document.getElementById('admin-final-status-badge');
    const btnFin = document.getElementById('btn-toggle-final-issuance');
    if (settings.final) {
      finBadge.textContent = "Currently Issued";
      finBadge.className = "badge badge-success";
      btnFin.textContent = "Withdraw Final-Term Cards";
      btnFin.setAttribute('data-action', 'disable');
    } else {
      finBadge.textContent = "Currently Withheld";
      finBadge.className = "badge badge-warning";
      btnFin.textContent = "Issue Final-Term Cards";
      btnFin.setAttribute('data-action', 'enable');
    }
  },

  async toggleAdmitCardIssuance(examType) {
    const btn = examType === 'midterm' ? document.getElementById('btn-toggle-midterm-issuance') : document.getElementById('btn-toggle-final-issuance');
    const isEnabling = btn.getAttribute('data-action') === 'enable';

    try {
      const res = await fetch('/api/admit-card/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exam_type: examType, is_issued: isEnabling })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadAdminAdmitControl();
      }
    } catch (err) {
      this.showToast("Failed to update issuance status", 'error');
    }
  },

  // -------------------------------------------------------------
  // 8. PRESERVED MODULES: COURSES, GRADES, TRANSCRIPTS, FEES, COMPLAINTS, FACULTY
  // -------------------------------------------------------------
  async loadCourses() {
    const res = await fetch('/api/courses');
    const courses = await res.json();
    this.courses = courses;

    const container = document.getElementById('courses-grid-container');
    const actionsContainer = document.getElementById('course-action-buttons');

    const isTeacherOrAdmin = ['teacher', 'hod', 'admin'].includes(this.currentUser.role);
    actionsContainer.innerHTML = isTeacherOrAdmin ? `
      <button class="btn btn-primary" onclick="app.showAddModuleModal()">
        <i data-lucide="upload"></i>
        <span>Upload Module</span>
      </button>
    ` : '';

    container.innerHTML = courses.map(c => `
      <div class="card" style="padding: 22px;">
        <div style="display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 16px;">
          <div>
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
              <span class="badge badge-accent">${c.code}</span>
              <span class="badge badge-primary">${c.credit_hours} CH</span>
              <span class="text-caption">Semester ${c.semester} • Section ${c.section}</span>
            </div>
            <h3 style="font-size: 16px; margin-bottom: 6px;">${c.title}</h3>
            <p style="font-size: 13px; color: var(--secondary); max-width: 800px;">${c.description}</p>
          </div>
          
          <div style="background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px; min-width: 240px;">
            <div style="font-size: 11px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase;">Faculty Member</div>
            <div style="font-weight: 600; font-size: 13px; color: var(--primary);">${c.teacher_name}</div>
            <div style="font-size: 11.5px; color: var(--text-secondary);">${c.teacher_email}</div>
            <div style="font-size: 11.5px; color: var(--secondary); margin-top: 2px;">Cabin: ${c.office_room || 'Room 304'}</div>
          </div>
        </div>

        <div style="border-top: 1px solid var(--border-subtle); padding-top: 14px;">
          <h4 style="font-size: 13.5px; font-weight: 600; margin-bottom: 10px;">Weekly Learning Modules</h4>
          <div style="display: flex; flex-direction: column; gap: 8px;">
            ${c.modules && c.modules.length > 0 ? c.modules.map(m => `
              <div style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px 14px; background: #FAFCFE;">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px;">
                  <span class="badge badge-accent" style="font-size: 11px;">Week ${m.week_number}</span>
                  <strong style="font-size: 13px; color: var(--text-main);">${m.title}</strong>
                </div>
                <p style="font-size: 12px; color: var(--secondary); margin-bottom: 6px;">${m.description || ''}</p>
                <div style="display: flex; flex-wrap: wrap; gap: 6px;">
                  ${m.resources && m.resources.map(res => `
                    <span style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; background: white; border: 1px solid var(--border-color); border-radius: 4px; font-size: 11.5px; color: var(--primary); font-weight: 500;">
                      <i data-lucide="${res.type === 'video' ? 'video' : 'file-text'}" style="width: 13px; height: 13px; color: var(--accent);"></i>
                      <span>${res.title}</span>
                    </span>
                  `).join('')}
                </div>
              </div>
            `).join('') : '<p class="text-secondary" style="font-size: 12.5px;">No modules uploaded yet.</p>'}
          </div>
        </div>
      </div>
    `).join('');

    lucide.createIcons();
  },

  async loadGrades() {
    const res = await fetch('/api/courses');
    const courses = await res.json();
    const tbody = document.getElementById('grades-table-body');

    tbody.innerHTML = courses.map(c => `
      <tr>
        <td><strong>${c.code}</strong> - ${c.title}</td>
        <td><span class="badge ${(c.attendance_pct || 0) >= 75 ? 'badge-success' : 'badge-error'}">${c.attendance_pct}%</span></td>
        <td>${c.total_marks ? (c.total_marks * 0.28).toFixed(1) : '22.0'}</td>
        <td>${c.total_marks ? (c.total_marks * 0.25).toFixed(1) : '21.5'}</td>
        <td>${c.total_marks ? (c.total_marks * 0.47).toFixed(1) : '40.0'}</td>
        <td><strong style="color: var(--primary); font-size: 14px;">${c.total_marks || '85.0'}</strong></td>
        <td><span class="badge badge-primary">${c.grade || 'A'}</span></td>
        <td><span class="badge badge-success">Passed</span></td>
      </tr>
    `).join('');

    const assgtRes = await fetch('/api/assignments');
    const assignments = await assgtRes.json();
    const feedbackContainer = document.getElementById('grades-feedback-list');

    const gradedList = assignments.filter(a => a.submission_status === 'Graded');
    feedbackContainer.innerHTML = gradedList.length === 0 ? 
      `<p class="text-secondary" style="font-size: 13px;">No graded feedback recorded yet.</p>` :
      gradedList.map(g => `
        <div class="card" style="padding: 14px; background: #FAFCFE;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
            <span class="badge badge-accent">${g.course_code}: ${g.title}</span>
            <span class="badge badge-success">Marks: ${g.marks} / ${g.max_marks}</span>
          </div>
          <div style="background: white; border-left: 3px solid var(--accent); padding: 8px 12px; border-radius: 4px; font-size: 12.5px;">
            <strong>Instructor Remarks:</strong> ${g.feedback}
          </div>
        </div>
      `).join('');

    lucide.createIcons();
  },

  async loadTimetable() {
    const res = await fetch('/api/timetable');
    const days = await res.json();

    const container = document.getElementById('timetable-schedule-container');
    container.innerHTML = days.map(d => `
      <div class="card" style="padding: 16px;">
        <h3 style="font-size: 14px; color: var(--primary); margin-bottom: 10px;">${d.day}</h3>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 10px;">
          ${d.slots.map(s => `
            <div style="background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 6px; padding: 10px;">
              <span class="badge badge-primary" style="font-size: 10.5px;">${s.time}</span>
              <strong style="font-size: 13px; display: block; margin-top: 4px;">${s.code}: ${s.course}</strong>
              <div style="font-size: 11.5px; color: var(--secondary); margin-top: 2px;">
                Venue: <strong>${s.room}</strong> • ${s.instructor}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');

    lucide.createIcons();
  },

  async loadTranscript() {
    const res = await fetch('/api/student/transcript');
    const trans = await res.json();
    const container = document.getElementById('transcript-container');

    container.innerHTML = `
      <div class="doc-header">
        <div style="font-size: 20px; font-weight: bold; color: #1E293B; letter-spacing: 1px;">SLATE</div>
        <div style="font-size: 13px; font-weight: 600; color: #475569;">OFFICE OF THE REGISTRAR</div>
        <div style="font-size: 16px; font-weight: bold; margin-top: 8px; text-decoration: underline;">OFFICIAL ACADEMIC TRANSCRIPT</div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 20px; font-size: 12.5px;">
        <div>
          <div><strong>Student Name:</strong> ${trans.full_name}</div>
          <div><strong>Roll Number:</strong> ${trans.identifier}</div>
          <div><strong>Program:</strong> ${trans.degree_title}</div>
        </div>
        <div>
          <div><strong>Cumulative GPA (CGPA):</strong> <strong style="font-size: 15px; color: #2563EB;">${trans.cgpa} / 4.00</strong></div>
          <div><strong>Total Credits Completed:</strong> ${trans.completed_credits} CH</div>
          <div><strong>Issue Date:</strong> ${trans.issue_date}</div>
        </div>
      </div>

      ${trans.records.map(sem => `
        <div style="margin-bottom: 14px;">
          <div style="display: flex; justify-content: space-between; background: #E2E8F0; padding: 5px 8px; font-weight: bold; font-size: 12px;">
            <span>${sem.semester_name}</span>
            <span>SGPA: ${sem.gpa}</span>
          </div>
          <table style="margin: 0; border-top: none;">
            <thead>
              <tr style="background: #F8FAFC;">
                <th>Course Code</th>
                <th>Course Title</th>
                <th>Credits</th>
                <th>Grade</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              ${sem.courses.map(c => `
                <tr>
                  <td><strong>${c.code}</strong></td>
                  <td>${c.title}</td>
                  <td>${c.credits}</td>
                  <td><strong>${c.grade}</strong></td>
                  <td>${c.points.toFixed(1)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `).join('')}

      <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-top: 36px; padding: 0 20px;">
        <div style="font-size: 11px; color: #64748B;">
          <div>* Grading Scale: 4.00 System (HEC Accredited)</div>
          <div>* Certified digital document issued via Slate Portal.</div>
        </div>
        <div style="text-align: center;">
          <div style="width: 180px; border-bottom: 1px solid #1E293B; margin-bottom: 6px;"></div>
          <span style="font-size: 11px; font-weight: bold;">Registrar / Authorized Officer</span>
        </div>
      </div>
    `;
  },

  async loadFees() {
    const res = await fetch('/api/student/fee-voucher');
    const fee = await res.json();

    document.getElementById('fee-summary-amount').textContent = `PKR ${fee.total_amount.toLocaleString()}`;
    document.getElementById('fee-summary-challan').textContent = fee.challan_no;
    
    const badge = document.getElementById('fee-summary-status-badge');
    badge.textContent = fee.status.toUpperCase();
    badge.className = `badge ${fee.status === 'Paid' ? 'badge-success' : 'badge-error'}`;

    const container = document.getElementById('fee-voucher-triplicate-container');
    const copies = ['BANK COPY', 'INSTITUTE / ACCOUNTS COPY', 'STUDENT COPY'];

    container.className = 'voucher-triplicate';
    container.innerHTML = copies.map(copyName => `
      <div class="voucher-copy">
        <h4>SLATE ACCOUNTS</h4>
        <div style="text-align: center; font-weight: bold; font-size: 11px; margin-bottom: 6px;">${copyName}</div>
        
        <div style="margin-bottom: 8px; line-height: 1.4;">
          <div><strong>Challan No:</strong> ${fee.challan_no}</div>
          <div><strong>Due Date:</strong> <span style="color: #D64545; font-weight: bold;">${fee.due_date}</span></div>
        </div>

        <div style="border: 1px solid #CBD5E1; padding: 6px; margin-bottom: 8px; background: #F8FAFC;">
          <div><strong>Student:</strong> ${fee.full_name}</div>
          <div><strong>Roll No:</strong> ${fee.identifier}</div>
          <div><strong>Program:</strong> BS Computer Science</div>
        </div>

        <table style="width: 100%; border-collapse: collapse; margin-bottom: 8px;">
          <tr style="border-bottom: 1px solid #CBD5E1;"><td>Tuition Fee:</td><td style="text-align: right;">${fee.tuition_fee.toLocaleString()}</td></tr>
          <tr style="border-bottom: 1px solid #CBD5E1;"><td>Lab Charges:</td><td style="text-align: right;">${fee.lab_charges.toLocaleString()}</td></tr>
          <tr style="border-bottom: 1px solid #CBD5E1;"><td>Exam Fee:</td><td style="text-align: right;">${fee.exam_fee.toLocaleString()}</td></tr>
          <tr style="font-weight: bold; border-top: 2px solid #000;">
            <td>Total Payable:</td>
            <td style="text-align: right;">PKR ${fee.total_amount.toLocaleString()}</td>
          </tr>
        </table>

        <div style="font-size: 9px; color: #475569; margin-bottom: 8px;">
          Allied Bank • Habib Bank • Meezan Bank
        </div>

        <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-top: 20px;">
          <div style="font-size: 9px;">Barcode: |||||||||||||</div>
          <div style="text-align: center; border-top: 1px solid #64748B; padding-top: 4px; width: 75px; font-size: 9px;">
            Cashier Stamp
          </div>
        </div>
      </div>
    `).join('');
  },

  async loadComplaints() {
    const role = this.currentUser ? this.currentUser.role : 'student';
    const isStudentOrCr = ['student', 'cr'].includes(role) || Boolean(this.currentUser?.is_cr);
    const isHod = role === 'hod';

    if (!isHod && !isStudentOrCr) {
      return;
    }

    const endpoint = isHod ? '/api/hod/complaints' : '/api/complaints';
    const res = await fetch(endpoint);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      this.showToast(err.detail || "Access Denied: Restricted complaint inbox.", 'error');
      return;
    }

    const complaints = await res.json();
    this.complaints = complaints;

    if (isHod) {
      const statsDiv = document.getElementById('hod-complaints-stats');
      if (statsDiv) {
        const pendingCnt = complaints.filter(c => c.status === 'Pending').length;
        const invCnt = complaints.filter(c => c.status === 'Under Investigation').length;
        const resolvedCnt = complaints.filter(c => c.status === 'Resolved').length;
        statsDiv.innerHTML = `
          <div class="card" style="padding: 14px;"><div class="text-caption">Total Received</div><strong style="font-size: 20px;">${complaints.length}</strong></div>
          <div class="card" style="padding: 14px;"><div class="text-caption">Pending Review</div><strong style="font-size: 20px; color: var(--warning);">${pendingCnt}</strong></div>
          <div class="card" style="padding: 14px;"><div class="text-caption">Under Investigation</div><strong style="font-size: 20px; color: var(--accent);">${invCnt}</strong></div>
          <div class="card" style="padding: 14px;"><div class="text-caption">Resolved</div><strong style="font-size: 20px; color: var(--success);">${resolvedCnt}</strong></div>
        `;
      }
    }

    const container = document.getElementById(isHod ? 'hod-complaints-list' : 'complaints-list-container');
    if (!container) return;

    if (complaints.length === 0) {
      container.innerHTML = `<p class="text-secondary" style="font-size: 13px;">${isHod ? 'No student complaints submitted yet.' : 'You have not submitted any complaints.'}</p>`;
      return;
    }

    container.innerHTML = complaints.map(c => `
      <div class="card" style="padding: 16px; background: #FAFCFE;">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; flex-wrap: wrap; gap: 8px;">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <span class="badge badge-accent">${c.category}</span>
            ${c.is_confidential ? `<span class="badge badge-monitor">Confidential</span>` : ''}
            <strong style="font-size: 14px;">${c.subject}</strong>
          </div>
          <span class="badge ${c.status === 'Resolved' ? 'badge-success' : (c.status === 'Dismissed' ? 'badge-error' : 'badge-warning')}">${c.status}</span>
        </div>
        ${isHod ? `
          <div style="font-size: 12px; color: var(--secondary); margin-bottom: 6px;">
            Submitted by: <strong>${c.student_name}</strong> (${c.roll_no}) • Section ${c.section || 'CS-5A'} • ${c.created_at}
          </div>
        ` : ''}
        <p style="font-size: 13px; color: var(--text-main); margin-bottom: 8px;">${c.description}</p>
        ${c.hod_remarks ? `
          <div style="background: white; border-left: 3px solid var(--primary); padding: 8px 12px; border-radius: 4px; font-size: 12px;">
            <strong style="color: var(--primary);">HOD Directive (Dr. M. Haris):</strong> ${c.hod_remarks}
          </div>
        ` : ''}
        ${isHod ? `
          <div style="display: flex; justify-content: flex-end; margin-top: 10px;">
            <button class="btn btn-primary" style="padding: 5px 12px; font-size: 12px;" onclick="app.openHODResolveById(${c.id})">
              Review / Respond
            </button>
          </div>
        ` : ''}
      </div>
    `).join('');

    lucide.createIcons();
  },

  showComplaintModal() {
    const role = this.currentUser ? this.currentUser.role : '';
    const isStudentOrCr = ['student', 'cr'].includes(role) || Boolean(this.currentUser?.is_cr);
    if (!isStudentOrCr) {
      this.showToast("Only students can submit complaints to the HOD.", 'error');
      return;
    }
    document.getElementById('modal-complaint').style.display = 'flex';
  },

  async handleComplaintSubmit(e) {
    e.preventDefault();
    const category = document.getElementById('complaint-category').value;
    const subject = document.getElementById('complaint-subject').value;
    const description = document.getElementById('complaint-description').value;
    const is_confidential = document.getElementById('complaint-confidential').checked;

    try {
      const res = await fetch('/api/complaints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, subject, description, is_confidential })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-complaint');
        document.getElementById('complaint-form').reset();
        await this.loadComplaints();
      } else {
        this.showToast(data.detail || "Unable to submit complaint", 'error');
      }
    } catch (err) {
      this.showToast("Failed to lodge complaint", 'error');
    }
  },

  openHODResolveById(complaintId) {
    const c = (this.complaints || []).find(item => item.id === complaintId);
    if (!c) return;
    this.showHODResolveModal(c.id, c.subject, c.status, c.hod_remarks || '');
  },

  showHODResolveModal(complaintId, subject, status, remarks) {
    this.currentHODComplaintId = complaintId;
    document.getElementById('hod-resolve-details').innerHTML = `<strong>Complaint:</strong> ${subject}`;
    document.getElementById('hod-status-select').value = status || 'Under Investigation';
    document.getElementById('hod-remarks-input').value = remarks || '';
    document.getElementById('modal-hod-resolve').style.display = 'flex';
  },

  async executeHODResolve() {
    const status = document.getElementById('hod-status-select').value;
    const hod_remarks = document.getElementById('hod-remarks-input').value;

    try {
      const res = await fetch(`/api/complaints/${this.currentHODComplaintId}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, hod_remarks })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-hod-resolve');
        await this.loadComplaints();
      }
    } catch (err) {
      this.showToast("Failed to record resolution", 'error');
    }
  },

  async loadFaculty() {
    const res = await fetch('/api/teachers');
    const teachers = await res.json();
    const container = document.getElementById('faculty-grid-container');

    container.innerHTML = teachers.map(t => `
      <div class="card" style="padding: 16px;">
        <h4 style="font-size: 14.5px; margin: 0 0 4px; color: var(--primary);">${t.full_name}</h4>
        <div class="text-caption" style="margin-bottom: 8px;">${t.role === 'hod' ? 'Head of Department' : 'Faculty Member'} • ${t.department}</div>
        <p style="font-size: 12px; color: var(--secondary); margin-bottom: 10px;">${t.bio || 'Faculty researcher in Computer Science & Artificial Intelligence.'}</p>
        <div style="background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 6px; padding: 8px; font-size: 11.5px; display: flex; flex-direction: column; gap: 3px;">
          <div><strong>Email:</strong> ${t.email}</div>
          <div><strong>Cabin:</strong> ${t.office_room || 'Room 304'}</div>
          <div><strong>Consultation:</strong> ${t.office_hours || 'Mon & Wed 2-4 PM'}</div>
        </div>
      </div>
    `).join('');

    lucide.createIcons();
  },

  async loadAnnouncements() {
    const res = await fetch('/api/announcements');
    const announcements = await res.json();

    const fullList = document.getElementById('announcements-full-list');
    if (fullList) {
      fullList.innerHTML = announcements.map(an => `
        <div class="card" style="padding: 16px; border-left: 4px solid ${an.author_role === 'cr' ? 'var(--warning)' : 'var(--accent)'};">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="badge ${an.author_role === 'cr' ? 'badge-warning' : 'badge-primary'}">${an.author_role.toUpperCase()}</span>
              <strong style="font-size: 14px;">${an.title}</strong>
            </div>
            <span class="text-caption">${an.created_at.substring(0, 10)}</span>
          </div>
          <p style="font-size: 13px; line-height: 1.45; white-space: pre-line; margin-bottom: 6px;">${an.content}</p>
          <div style="font-size: 11px; color: var(--secondary);">Author: <strong>${an.author_name}</strong></div>
        </div>
      `).join('');
    }

    const crList = document.getElementById('cr-announcements-list');
    if (crList) {
      const crOnly = announcements.filter(a => a.author_role === 'cr');
      crList.innerHTML = crOnly.map(an => `
        <div style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; background: #FAFCFE;">
          <strong>${an.title}</strong>
          <p style="font-size: 12px; color: var(--secondary); margin-top: 4px;">${an.content}</p>
        </div>
      `).join('');
    }

    lucide.createIcons();
  },

  showAnnouncementModal(roleContext = null) {
    const select = document.getElementById('announcement-course');
    select.innerHTML = `
      <option value="">Section-Wide General Notice</option>
      ${this.courses.map(c => `<option value="${c.id}">${c.code} - ${c.title}</option>`).join('')}
    `;
    document.getElementById('modal-announcement').style.display = 'flex';
  },

  async handleAnnouncementSubmit(e) {
    e.preventDefault();
    const course_id = document.getElementById('announcement-course').value || null;
    const title = document.getElementById('announcement-title').value;
    const content = document.getElementById('announcement-content').value;

    try {
      const res = await fetch('/api/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id: course_id ? parseInt(course_id) : null, title, content })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-announcement');
        document.getElementById('announcement-form').reset();
        await this.loadAnnouncements();
      }
    } catch (err) {
      this.showToast("Failed to publish announcement", 'error');
    }
  },

  async loadTeacherGrading() {
    if (!this.courses || this.courses.length === 0) {
      const cRes = await fetch('/api/courses');
      if (cRes.ok) this.courses = await cRes.json();
    }
    const res = await fetch('/api/assignments');
    const assignments = await res.json();

    const container = document.getElementById('teacher-grading-container');
    container.innerHTML = `
      <div class="card no-lift" style="margin-bottom: 4px;">
        <div style="display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 14px;">
          <div style="flex: 1; min-width: 260px;">
            <label class="form-label">Filter Submitted Assignments</label>
            <select id="teacher-select-assignment" class="form-select" onchange="app.fetchSubmissionsForAssignment()">
              <option value="all">All Assigned Courses &amp; Assignments (${assignments.length})</option>
              ${assignments.map(a => `<option value="${a.id}">${a.course_code}: ${a.title} (AI Limit: ${a.ai_threshold_pct}%)</option>`).join('')}
            </select>
          </div>
          <div id="teacher-submissions-stats" style="display: flex; gap: 10px; flex-wrap: wrap;"></div>
        </div>
      </div>

      <div class="card no-lift">
        <div class="card-header">
          <h3>Student Submitted Assignments &amp; AI Integrity Reports</h3>
          <span class="badge badge-primary">Faculty Review</span>
        </div>
        <div id="submissions-table-container"></div>
      </div>
    `;

    await this.fetchSubmissionsForAssignment();
  },

  async fetchSubmissionsForAssignment() {
    const select = document.getElementById('teacher-select-assignment');
    if (!select) return;
    const val = select.value;
    const url = (val && val !== 'all')
      ? `/api/teacher/submissions?assignment_id=${val}`
      : `/api/teacher/submissions`;

    try {
      const res = await fetch(url);
      const submissions = await res.json();
      this.teacherSubmissions = submissions;

      const statsEl = document.getElementById('teacher-submissions-stats');
      if (statsEl) {
        const gradedCnt = submissions.filter(s => s.marks !== null && s.marks !== undefined).length;
        const pendingCnt = submissions.length - gradedCnt;
        statsEl.innerHTML = `
          <span class="badge badge-primary">Total: ${submissions.length}</span>
          <span class="badge badge-warning">Pending Grade: ${pendingCnt}</span>
          <span class="badge badge-success">Graded: ${gradedCnt}</span>
        `;
      }

      const container = document.getElementById('submissions-table-container');
      if (submissions.length === 0) {
        container.innerHTML = `<p class="text-secondary" style="font-size: 13px; padding: 16px;">No student submissions received yet for this selection.</p>`;
        return;
      }

      container.innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Roll No &amp; Student</th>
              <th>Course &amp; Assignment</th>
              <th>Submitted File</th>
              <th>AI Score &amp; Classification</th>
              <th>Marks</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${submissions.map(s => `
              <tr>
                <td>
                  <strong>${s.student_roll_no}</strong>
                  <div class="text-caption">${s.student_name}</div>
                </td>
                <td>
                  <span class="badge badge-accent" style="font-size: 10.5px;">${s.course_code}</span>
                  <div style="font-weight: 500; font-size: 12.5px; margin-top: 2px;">${s.assignment_title}</div>
                </td>
                <td>
                  <span style="display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--accent); font-weight: 500;">
                    <i data-lucide="file-text" style="width: 14px; height: 14px;"></i>
                    ${s.file_name}
                  </span>
                  <div class="text-caption">${(s.submission_date || '').substring(0, 16)}</div>
                </td>
                <td>
                  <span class="badge ${s.ai_score_pct <= s.ai_threshold_pct ? 'badge-success' : 'badge-error'}">
                    ${s.ai_score_pct}% AI (${s.ai_classification || 'Verified'})
                  </span>
                </td>
                <td><strong>${s.marks !== null && s.marks !== undefined ? s.marks : '-'}</strong> / ${s.max_marks}</td>
                <td>
                  <span class="badge ${s.marks !== null && s.marks !== undefined ? 'badge-success' : 'badge-warning'}">
                    ${s.marks !== null && s.marks !== undefined ? 'Graded' : 'Needs Review'}
                  </span>
                </td>
                <td>
                  <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                    <button class="btn btn-secondary" style="padding: 4px 10px; font-size: 12px;" onclick="app.inspectSubmission(${s.id})">
                      Inspect
                    </button>
                    <button class="btn btn-primary" style="padding: 4px 10px; font-size: 12px;" onclick="app.openGradeModalById(${s.id})">
                      Grade
                    </button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;

      if (window.lucide) lucide.createIcons();
    } catch (err) {
      console.error("Submissions load error:", err);
    }
  },

  inspectSubmission(submissionId) {
    const s = (this.teacherSubmissions || []).find(item => item.id === submissionId);
    if (!s) return;

    document.getElementById('inspect-sub-meta').textContent = `${s.student_name} (${s.student_roll_no}) • ${s.course_code}: ${s.assignment_title}`;
    document.getElementById('inspect-sub-badges').innerHTML = `
      <span class="badge badge-primary">File: ${s.file_name}</span>
      <span class="badge ${s.ai_score_pct <= s.ai_threshold_pct ? 'badge-success' : 'badge-error'}">${s.ai_score_pct}% AI • ${s.ai_classification}</span>
      <span class="badge badge-accent">Marks: ${s.marks !== null && s.marks !== undefined ? s.marks : 'Ungraded'} / ${s.max_marks}</span>
    `;
    document.getElementById('inspect-sub-content').textContent = s.content || "No text extract available.";
    document.getElementById('inspect-sub-download-link').href = `/api/submissions/${s.id}/download`;
    document.getElementById('inspect-sub-grade-btn').onclick = () => {
      this.closeModal('modal-inspect-submission');
      this.openGradeModalById(s.id);
    };

    document.getElementById('modal-inspect-submission').style.display = 'flex';
    if (window.lucide) lucide.createIcons();
  },

  openGradeModalById(submissionId) {
    const s = (this.teacherSubmissions || []).find(item => item.id === submissionId);
    if (!s) return;
    this.showGradeModal(s.id, s.student_name, s.student_roll_no, s.marks || '', s.feedback || '');
  },

  showGradeModal(submissionId, studentName, rollNo, currentMarks, currentFeedback) {
    this.currentGradingSubmissionId = submissionId;
    document.getElementById('grade-modal-student-info').innerHTML = `
      <div><strong>Student:</strong> ${studentName} (${rollNo})</div>
    `;
    document.getElementById('grade-marks-input').value = currentMarks || '';
    document.getElementById('grade-feedback-input').value = currentFeedback || '';
    document.getElementById('modal-grade-submission').style.display = 'flex';
  },

  async executeGrading() {
    const marks = parseFloat(document.getElementById('grade-marks-input').value);
    const feedback = document.getElementById('grade-feedback-input').value;

    try {
      const res = await fetch(`/api/submissions/${this.currentGradingSubmissionId}/grade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ marks, feedback })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-grade-submission');
        await this.fetchSubmissionsForAssignment();
      }
    } catch (err) {
      this.showToast("Failed to save grade", 'error');
    }
  },

  async loadManageCRs() {
    const res = await fetch('/api/sections/students?section=CS-5A');
    const students = await res.json();

    const tbody = document.getElementById('cr-management-table-body');
    tbody.innerHTML = students.map(st => `
      <tr>
        <td><strong>${st.identifier}</strong></td>
        <td>${st.full_name}</td>
        <td>${st.email}</td>
        <td>${st.phone || '-'}</td>
        <td>
          <span class="badge ${st.is_cr ? 'badge-warning' : 'badge-primary'}">
            ${st.is_cr ? 'Class Representative (CR)' : 'Regular Student'}
          </span>
        </td>
        <td>
          <button class="btn ${st.is_cr ? 'btn-danger' : 'btn-accent'}" style="padding: 4px 10px; font-size: 11.5px;" onclick="app.toggleCRStatus(${st.id}, ${!st.is_cr})">
            ${st.is_cr ? 'Revoke CR' : 'Appoint as CR'}
          </button>
        </td>
      </tr>
    `).join('');

    lucide.createIcons();
  },

  async toggleCRStatus(studentId, newStatus) {
    try {
      const res = await fetch('/api/cr/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, is_cr: newStatus })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadManageCRs();
      }
    } catch (err) {
      this.showToast("Failed to update CR status", 'error');
    }
  },

  loadProfile() {
    const user = this.currentUser;
    if (!user) return;

    document.getElementById('profile-avatar-large').textContent = 
      user.full_name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    document.getElementById('profile-display-name').textContent = user.full_name;
    document.getElementById('profile-display-role').textContent = this.getRoleDisplayName(user);

    document.getElementById('profile-identifier').value = user.identifier;
    document.getElementById('profile-email').value = user.email;
    document.getElementById('profile-phone').value = user.phone || '';
    document.getElementById('profile-office-room').value = user.office_room || '';
    document.getElementById('profile-office-hours').value = user.office_hours || '';
    document.getElementById('profile-bio').value = user.bio || '';
  },

  async handleProfileUpdate(e) {
    e.preventDefault();
    const phone = document.getElementById('profile-phone').value;
    const office_room = document.getElementById('profile-office-room').value;
    const office_hours = document.getElementById('profile-office-hours').value;
    const bio = document.getElementById('profile-bio').value;

    try {
      const res = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, office_room, office_hours, bio })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.fetchCurrentUser();
      }
    } catch (err) {
      this.showToast("Failed to update profile", 'error');
    }
  },

  async showCreateAssignmentModal() {
    if (!this.courses || this.courses.length === 0) {
      const cRes = await fetch('/api/courses');
      if (cRes.ok) this.courses = await cRes.json();
    }
    const select = document.getElementById('new-assignment-course');
    select.innerHTML = this.courses.map(c => `<option value="${c.id}">${c.code} - ${c.title}</option>`).join('');
    document.getElementById('modal-create-assignment').style.display = 'flex';
  },

  async handleCreateAssignment(e) {
    e.preventDefault();
    const course_id = parseInt(document.getElementById('new-assignment-course').value);
    const title = document.getElementById('new-assignment-title').value;
    const description = document.getElementById('new-assignment-desc').value;
    const max_marks = parseInt(document.getElementById('new-assignment-marks').value);
    const ai_threshold_pct = parseInt(document.getElementById('new-assignment-threshold').value);
    const due_date = document.getElementById('new-assignment-due').value.replace('T', ' ');

    try {
      const res = await fetch('/api/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id, title, description, max_marks, ai_threshold_pct, due_date })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-create-assignment');
        document.getElementById('create-assignment-form').reset();
        if (this.activeView === 'teacher-grading') {
          await this.loadTeacherGrading();
        } else {
          await this.loadAssignments();
        }
      }
    } catch (err) {
      this.showToast("Failed to create assignment", 'error');
    }
  },

  showAddModuleModal() {
    const select = document.getElementById('module-course-select');
    select.innerHTML = this.courses.map(c => `<option value="${c.id}">${c.code} - ${c.title}</option>`).join('');
    document.getElementById('modal-add-module').style.display = 'flex';
  },

  async handleAddModule(e) {
    e.preventDefault();
    const course_id = parseInt(document.getElementById('module-course-select').value);
    const week_number = parseInt(document.getElementById('module-week-number').value);
    const title = document.getElementById('module-title').value;
    const description = document.getElementById('module-desc').value;
    const resource_title = document.getElementById('module-resource-title').value;
    const resource_file = document.getElementById('module-resource-file').value;

    try {
      const res = await fetch(`/api/courses/${course_id}/modules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id, week_number, title, description, resource_title, resource_file })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-add-module');
        document.getElementById('add-module-form').reset();
        await this.loadCourses();
      }
    } catch (err) {
      this.showToast("Failed to upload module", 'error');
    }
  },

  closeModal(modalId) {
    document.getElementById(modalId).style.display = 'none';
  },

  showToast(message, type = 'primary') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
      <i data-lucide="${type === 'success' ? 'check-circle' : (type === 'error' ? 'alert-triangle' : 'info')}" style="width: 16px; height: 16px;"></i>
      <span>${message}</span>
    `;
    container.appendChild(toast);
    lucide.createIcons();

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 4500);
  }
};

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  app.init();
});
