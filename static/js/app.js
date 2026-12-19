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
  activeModuleContext: null,
  activeResourceContext: null,
  activeAttendanceDetail: null,
  attendanceFilter: 'All',
  attendanceRecordsCache: [],
  facultyListCache: [],
  consultationsCache: [],
  offeredCoursesCache: [],
  announcementsCache: [],
  dashboardDeadlinesCache: [],
  dashboardAnnouncementsCache: [],
  timetableCache: [],
  gradesCoursesCache: [],
  selectedFacultyForConsult: null,
  _videoTimerInterval: null,
  _videoElapsedSec: 0,

  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  // -------------------------------------------------------------
  // Client-Side Cache Helpers (localStorage with TTL)
  // -------------------------------------------------------------
  clientCacheGet(key, ttlMs = 120000) {
    try {
      const uid = this.currentUser?.id || 'anon';
      const storageKey = `slate_cache_${uid}_${key}`;
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (Date.now() - parsed.ts > ttlMs) {
        localStorage.removeItem(storageKey);
        return null;
      }
      return parsed.data;
    } catch {
      return null;
    }
  },

  clientCacheSet(key, data) {
    try {
      const uid = this.currentUser?.id || 'anon';
      localStorage.setItem(`slate_cache_${uid}_${key}`, JSON.stringify({ ts: Date.now(), data }));
    } catch {}
  },

  clientCacheClear() {
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith('slate_cache_'))
        .forEach(k => localStorage.removeItem(k));
    } catch {}
  },

  // -------------------------------------------------------------
  // Initialization
  // -------------------------------------------------------------
  async init() {
    this.installAuthFetchInterceptor();
    if (window.innerWidth > 900 && localStorage.getItem('slate_sidebar_collapsed') === 'true') {
      document.body.classList.add('sidebar-collapsed');
    }
    this.bindEvents();
    const ok = await this.fetchCurrentUser();
    if (ok) {
      await this.loadEnrollmentStatusBadge();
      await this.loadView(this.activeView);
    }
    if (window.lucide) lucide.createIcons();
  },

  toggleSidebar() {
    if (window.innerWidth <= 900) {
      document.getElementById('sidebar')?.classList.toggle('open');
      return;
    }
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    localStorage.setItem('slate_sidebar_collapsed', collapsed ? 'true' : 'false');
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

    // Close topmost open modal on Escape (except fullscreen live classroom handled by browser)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const modalIds = [
        'modal-resource-preview', 'modal-detail-drawer', 'modal-module-viewer',
        'modal-attendance-detail', 'modal-faculty-detail', 'modal-inspect-submission',
        'modal-submit-assignment', 'modal-hod-override', 'modal-create-class',
        'modal-create-assignment', 'modal-grade-submission', 'modal-complaint',
        'modal-hod-resolve', 'modal-announcement', 'modal-add-module'
      ];
      for (const id of modalIds) {
        const el = document.getElementById(id);
        if (el && el.style.display === 'flex') {
          this.closeModal(id);
          return;
        }
      }
    });
  },

  // -------------------------------------------------------------
  // 1. REAL AUTHENTICATION & AUTHORIZATION
  // -------------------------------------------------------------
  showAuthGate(mode = 'login') {
    const gate = document.getElementById('auth-gate');
    const shell = document.getElementById('app-shell');
    if (shell) shell.style.display = 'none';
    if (gate) gate.style.display = 'flex';
    this.switchGateMode(mode);
  },

  hideAuthGate() {
    const gate = document.getElementById('auth-gate');
    const shell = document.getElementById('app-shell');
    if (gate) gate.style.display = 'none';
    if (shell) shell.style.display = 'flex';
  },

  switchGateMode(mode) {
    const isLogin = mode === 'login';
    const lf = document.getElementById('gate-login-form');
    const ff = document.getElementById('gate-forgot-form');
    const tl = document.getElementById('gate-tab-login');
    const tf = document.getElementById('gate-tab-forgot');
    if (lf) lf.style.display = isLogin ? 'block' : 'none';
    if (ff) ff.style.display = isLogin ? 'none' : 'block';
    if (tl) tl.className = isLogin ? 'btn btn-primary' : 'btn btn-secondary';
    if (tf) tf.className = isLogin ? 'btn btn-secondary' : 'btn btn-primary';
    if (window.lucide) lucide.createIcons();
  },

  togglePasswordVisibility(inputId, btnEl) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    if (btnEl) {
      btnEl.innerHTML = `<i data-lucide="${isHidden ? 'eye-off' : 'eye'}" style="width: 16px; height: 16px;"></i>`;
      if (window.lucide) lucide.createIcons();
    }
  },

  async handleGateLogin(e) {
    e.preventDefault();
    const identifier = document.getElementById('gate-login-identifier').value.trim();
    const password = document.getElementById('gate-login-password').value;
    const btn = document.getElementById('btn-gate-login-submit');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password })
      });
      const rawText = await res.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch {}
      if (res.ok) {
        if (data.token) localStorage.setItem('slate_token', data.token);
        this.clientCacheClear();
        this.currentUser = data.user;
        this.hideAuthGate();
        this.updateUserUI();
        await this.loadEnrollmentStatusBadge();
        await this.navigateTo('dashboard');
        this.showToast(data.message || 'Signed in successfully.', 'success');
      } else {
        this.showToast(data.detail || `Login error (HTTP ${res.status})`, 'error');
      }
    } catch (err) {
      this.showToast(`Network error: ${err?.message || 'Unable to reach server'}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async handleForgotPasswordRequest(e) {
    e.preventDefault();
    const identifier_or_email = document.getElementById('gate-forgot-ident').value.trim();
    const notice = document.getElementById('gate-forgot-notice');
    const resetForm = document.getElementById('gate-forgot-reset-form');
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier_or_email })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (notice) {
          notice.style.display = 'block';
          notice.textContent = data.message;
        }
        if (resetForm) resetForm.style.display = 'block';
        this.showToast('Recovery code generated.', 'success');
      } else {
        this.showToast(data.detail || 'Account not found.', 'error');
      }
    } catch {
      this.showToast('Unable to send recovery code.', 'error');
    }
  },

  async handleResetPassword(e) {
    e.preventDefault();
    const identifier_or_email = document.getElementById('gate-forgot-ident').value.trim();
    const code = document.getElementById('gate-forgot-code').value.trim();
    const new_password = document.getElementById('gate-forgot-new-password').value;
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier_or_email, code, new_password })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        this.showToast(data.message, 'success');
        document.getElementById('gate-forgot-request-form')?.reset();
        document.getElementById('gate-forgot-reset-form')?.reset();
        const notice = document.getElementById('gate-forgot-notice');
        const rf = document.getElementById('gate-forgot-reset-form');
        if (notice) notice.style.display = 'none';
        if (rf) rf.style.display = 'none';
        this.switchGateMode('login');
      } else {
        this.showToast(data.detail || 'Invalid or expired code.', 'error');
      }
    } catch {
      this.showToast('Password reset failed.', 'error');
    }
  },

  async fetchCurrentUser() {
    const token = localStorage.getItem('slate_token');
    if (!token) {
      this.currentUser = null;
      this.showAuthGate('login');
      return false;
    }
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        this.currentUser = await res.json();
        this.hideAuthGate();
        this.updateUserUI();
        return true;
      }
    } catch (err) {
      console.error("Auth fetch error:", err);
    }
    this.currentUser = null;
    localStorage.removeItem('slate_token');
    this.showAuthGate('login');
    return false;
  },

  isRoleViewAllowed(viewId, user) {
    if (!user) return true;
    const isStudentOrCr = user.role === 'student' || user.role === 'cr' || Boolean(user.is_cr);
    if (['assignments', 'grades', 'results', 'enrollment', 'admit-cards', 'transcript', 'fees', 'complaints'].includes(viewId)) {
      return isStudentOrCr;
    }
    if (viewId === 'hod-complaints' || viewId === 'hod-overrides') return user.role === 'hod';
    if (viewId === 'admin-enrollment' || viewId === 'admin-admit-control') return user.role === 'admin';
    if (viewId === 'admin-credentials') return ['admin', 'hod'].includes(user.role);
    if (viewId === 'teacher-classes') return ['teacher', 'admin'].includes(user.role);
    if (viewId === 'teacher-grading' || viewId === 'manage-crs' || viewId === 'teacher-results') {
      return ['teacher', 'hod', 'admin'].includes(user.role);
    }
    if (viewId === 'cr-desk') return Boolean(user.is_cr);
    if (viewId === 'classes') return !(['teacher'].includes(user.role));
    return true;
  },

  async handleLogout() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      // Proceed with local sign-out
    }
    localStorage.removeItem('slate_token');
    this.clientCacheClear();
    this.currentUser = null;
    this.showToast("Logged out successfully.", "primary");
    this.showAuthGate('login');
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

    const greetEl = document.getElementById('welcome-greeting');
    const subEl = document.getElementById('welcome-subtext');
    if (greetEl) greetEl.textContent = user.full_name;
    if (subEl) subEl.textContent = `${this.getRoleDisplayName(user)} · ${user.department}${user.section ? ' · Section ' + user.section : ''}`;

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

    // Role specific desks & left rail category visibility
    document.getElementById('nav-cr-desk').style.display = isCr ? 'block' : 'none';
    document.getElementById('nav-teacher-desk').style.display = isTeacher ? 'block' : 'none';
    document.getElementById('nav-hod-desk').style.display = isHod ? 'block' : 'none';
    document.getElementById('nav-admin-desk').style.display = isAdmin ? 'block' : 'none';

    const railRecords = document.getElementById('rail-cat-records');
    if (railRecords) railRecords.style.display = isStudentOrCr ? 'flex' : 'none';
    const railDesk = document.getElementById('rail-cat-desk');
    const railDeskLbl = document.getElementById('rail-desk-label');
    if (railDesk) railDesk.style.display = (isCr || isTeacher || isHod || isAdmin) ? 'flex' : 'none';
    if (railDeskLbl) {
      railDeskLbl.textContent = isTeacher ? 'Faculty' : (isHod ? 'HOD' : (isAdmin ? 'Admin' : 'CR Desk'));
    }
    this.syncSidebarToView(this.activeView || 'dashboard');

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
    this.syncSidebarToView(viewId);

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
      'dashboard': 'Dashboard',
      'courses': 'Courses & Modules',
      'classes': 'Virtual Classroom',
      'assignments': 'Assignments',
      'quizzes': 'Scheduled Online Quizzes',
      'grades': 'Grades',
      'results': 'Semester Results',
      'teacher-results': 'Upload & Manage Results',
      'attendance': 'Attendance',
      'timetable': 'Class Timetable',
      'enrollment': 'Semester Enrollment',
      'admit-cards': 'Admit Cards',
      'transcript': 'Transcript',
      'fees': 'Fee Ledger',
      'complaints': 'Complaint to HOD',
      'faculty': 'Faculty Directory',
      'announcements': 'Announcements',
      'cr-desk': 'CR Desk',
      'teacher-classes': 'Host & Schedule Classes',
      'teacher-grading': 'Submitted Assignments',
      'manage-crs': 'Section CRs',
      'hod-overrides': 'Admit Card Overrides',
      'hod-complaints': 'HOD Complaint Inbox',
      'admin-enrollment': 'Enrollment & Courses',
      'admin-admit-control': 'Admit Card Settings',
      'admin-credentials': 'Account Credentials',
      'profile': 'Profile'
    };

    document.getElementById('page-title').textContent = titles[viewId] || 'Slate';

    await this.loadView(viewId);
    lucide.createIcons();
  },

  getCategoryForView(viewId) {
    const map = {
      'dashboard': 'dashboard',
      'timetable': 'dashboard',
      'courses': 'courses',
      'classes': 'courses',
      'assignments': 'courses',
      'quizzes': (this.currentUser?.role === 'teacher' ? 'desk' : 'courses'),
      'grades': 'courses',
      'results': 'courses',
      'teacher-results': 'desk',
      'attendance': 'attendance',
      'enrollment': 'records',
      'admit-cards': 'records',
      'transcript': 'records',
      'fees': 'records',
      'announcements': 'campus',
      'complaints': 'campus',
      'faculty': 'campus',
      'cr-desk': 'desk',
      'teacher-classes': 'desk',
      'teacher-grading': 'desk',
      'manage-crs': 'desk',
      'hod-overrides': 'desk',
      'hod-complaints': 'desk',
      'admin-enrollment': 'desk',
      'admin-admit-control': 'desk',
      'admin-credentials': 'desk',
      'profile': 'profile'
    };
    return map[viewId] || 'dashboard';
  },

  syncSidebarToView(viewId) {
    const cat = this.getCategoryForView(viewId);
    const titleMap = {
      'dashboard': 'Dashboard',
      'courses': 'Courses',
      'attendance': 'Attendance',
      'records': 'Records',
      'campus': 'Campus',
      'desk': (this.currentUser?.role === 'teacher' ? 'Faculty Desk' : (this.currentUser?.role === 'hod' ? 'HOD Desk' : (this.currentUser?.role === 'admin' ? 'Admin Control' : 'CR Desk'))),
      'profile': 'Profile'
    };
    const panelTitle = document.getElementById('sidebar-panel-title');
    if (panelTitle) panelTitle.textContent = titleMap[cat] || 'Slate';

    document.querySelectorAll('.rail-item[data-category]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-category') === cat);
    });
    document.querySelectorAll('.sidebar-sub-group[data-category]').forEach(grp => {
      grp.style.display = grp.getAttribute('data-category') === cat ? 'block' : 'none';
    });
  },

  selectSidebarCategory(cat) {
    this.syncSidebarToView(
      Array.from(document.querySelectorAll(`.sidebar-sub-group[data-category="${cat}"] .nav-item`))
        .find(el => el.style.display !== 'none' && (!el.parentElement || el.parentElement.style.display !== 'none'))
        ?.getAttribute('data-view') || 'dashboard'
    );
    const subLinks = Array.from(document.querySelectorAll(`.sidebar-sub-group[data-category="${cat}"] .nav-item`));
    const firstVisible = subLinks.find(el => {
      if (el.style.display === 'none') return false;
      let p = el.parentElement;
      while (p && !p.classList.contains('sidebar-sub-group')) {
        if (p.style.display === 'none') return false;
        p = p.parentElement;
      }
      return true;
    });
    if (firstVisible) {
      this.navigateTo(firstVisible.getAttribute('data-view'));
    }
  },

  async handleAdminCreateUser(e) {
    e.preventDefault();
    const full_name = document.getElementById('admin-create-name').value.trim();
    const identifier = document.getElementById('admin-create-ident').value.trim();
    const email = document.getElementById('admin-create-email').value.trim();
    const role = document.getElementById('admin-create-role').value;
    const section = document.getElementById('admin-create-section').value.trim() || 'A';
    const password = document.getElementById('admin-create-password').value;
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name, identifier, email, role, section, password })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        document.getElementById('admin-create-user-form').reset();
        await this.loadAdminCredentials();
      } else {
        this.showToast(data.detail || 'Failed to create account.', 'error');
      }
    } catch {
      this.showToast('Failed to create account.', 'error');
    }
  },

  async loadAdminCredentials() {
    const wrap = document.getElementById('admin-credentials-table-wrap');
    if (!wrap) return;
    const q = document.getElementById('cred-search-input')?.value || '';
    const roleFilter = document.getElementById('cred-role-filter')?.value || 'all';
    try {
      const res = await fetch(`/api/admin/users?q=${encodeURIComponent(q)}&role_filter=${encodeURIComponent(roleFilter)}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        wrap.innerHTML = `<div class="card"><p class="text-secondary">${this.escapeHtml(err.detail || 'Access restricted to Admin and HOD.')}</p></div>`;
        return;
      }
      const users = await res.json();
      wrap.innerHTML = `
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Username</th>
                <th>New Password</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${users.length === 0 ? `<tr><td colspan="5" style="text-align:center;padding:18px;">No matching accounts found.</td></tr>` : users.map(u => `
                <tr>
                  <td><strong>${this.escapeHtml(u.full_name)}</strong><div class="text-caption">${this.escapeHtml(u.email)}</div></td>
                  <td><span class="badge badge-primary">${this.escapeHtml(u.role.toUpperCase())}</span></td>
                  <td><input type="text" id="cred-uname-${u.id}" class="form-input" style="padding:5px 8px;font-size:12.5px;min-width:120px;" value="${this.escapeHtml(u.identifier)}"></td>
                  <td>
                    <div style="position: relative; min-width: 145px;">
                      <input type="password" id="cred-pwd-${u.id}" class="form-input" style="padding:5px 32px 5px 8px;font-size:12.5px;" placeholder="Leave blank to keep">
                      <button type="button" onclick="app.togglePasswordVisibility('cred-pwd-${u.id}', this)" title="Show / Hide Password" style="position: absolute; right: 6px; top: 50%; transform: translateY(-50%); background: transparent; border: none; color: var(--text-secondary); cursor: pointer; padding: 2px; display: flex; align-items: center;">
                        <i data-lucide="eye" style="width: 14px; height: 14px;"></i>
                      </button>
                    </div>
                  </td>
                  <td>
                    <button type="button" class="btn btn-primary" style="padding:5px 12px;font-size:12px;" onclick="app.updateUserCredentials(${u.id})">Update</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      wrap.innerHTML = `<div class="card"><p class="text-secondary">Failed to load accounts.</p></div>`;
    }
  },

  async updateUserCredentials(userId) {
    const username = document.getElementById(`cred-uname-${userId}`)?.value?.trim() || '';
    const password = document.getElementById(`cred-pwd-${userId}`)?.value || '';
    try {
      const res = await fetch(`/api/admin/users/${userId}/credentials`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username || null, password: password || null })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        const pwdEl = document.getElementById(`cred-pwd-${userId}`);
        if (pwdEl) pwdEl.value = '';
      } else {
        this.showToast(data.detail || 'Update failed', 'error');
      }
    } catch {
      this.showToast('Failed to update credentials', 'error');
    }
  },

  downloadTimetablePdf() {
    const token = localStorage.getItem('slate_token') || '';
    const q = token ? `?token=${encodeURIComponent(token)}` : '';
    const a = document.createElement('a');
    a.href = `/api/timetable/pdf${q}`;
    a.setAttribute('download', 'Time_Table_Fall_2026_V1.9.pdf');
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.showToast('Downloading Fall 2026 Timetable PDF...', 'success');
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
      case 'quizzes':
        await this.loadQuizzes();
        break;
      case 'grades':
        await this.loadGrades();
        break;
      case 'results':
        await this.loadStudentResults();
        break;
      case 'teacher-results':
        await this.loadTeacherResultsView();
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
      case 'admin-credentials':
        await this.loadAdminCredentials();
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
      document.getElementById('welcome-greeting').textContent = user.full_name;
      document.getElementById('welcome-subtext').textContent = 
        `${this.getRoleDisplayName(user)} · ${user.department}${user.section ? ' · Section ' + user.section : ''}`;

      // Stat cards (interactive navigation)
      const statContainer = document.getElementById('dashboard-stat-cards');
      statContainer.innerHTML = data.cards.map(card => `
        <div class="card clickable-card" style="padding: 16px;" onclick="app.onStatCardClick('${this.escapeHtml(card.label)}')" title="Click to open details">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <span style="font-size: 12px; color: var(--text-secondary); font-weight: 500;">${card.label}</span>
            <div style="width: 32px; height: 32px; border-radius: 6px; background: #F1F5F9; display: flex; align-items: center; justify-content: center; color: var(--primary);">
              <i data-lucide="${card.icon}" style="width: 16px; height: 16px;"></i>
            </div>
          </div>
          <div style="font-size: 20px; font-weight: 700; color: var(--text-main); margin-bottom: 4px;">${card.value}</div>
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <span class="badge badge-accent" style="font-size: 11px;">${card.badge}</span>
            <span style="font-size: 11px; color: var(--accent); font-weight: 600;">Open &rarr;</span>
          </div>
        </div>
      `).join('');

      // Check for active Live Online Class
      await this.checkLiveClassBanner();

      // Courses list preview
      await this.loadCoursesPreview();

      // Deadlines preview (clickable)
      this.dashboardDeadlinesCache = data.upcoming_deadlines || [];
      const deadlineList = document.getElementById('dashboard-deadlines-list');
      if (data.upcoming_deadlines.length === 0) {
        deadlineList.innerHTML = `<p class="text-secondary" style="font-size: 13px;">No upcoming assignment deadlines.</p>`;
      } else {
        deadlineList.innerHTML = data.upcoming_deadlines.map(d => `
          <div class="interactive-row" style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-radius: 6px; background: #F8FAFC; border: 1px solid var(--border-color); cursor: pointer;" onclick="app.openDashboardDeadline(${d.id})">
            <div>
              <div style="font-weight: 600; font-size: 13px; color: var(--text-main);">${d.title}</div>
              <div style="font-size: 11.5px; color: var(--text-secondary);">${d.code}: ${d.course_title}</div>
            </div>
            <div style="text-align: right;">
              <span class="badge badge-warning" style="font-size: 11px;">Due: ${d.due_date}</span>
              <div style="font-size: 11px; color: var(--accent); font-weight: 600; margin-top: 2px;">AI Limit: &le; ${d.ai_threshold_pct}% &bull; View &rarr;</div>
            </div>
          </div>
        `).join('');
      }

      // Announcements list (clickable to read full circular)
      this.dashboardAnnouncementsCache = data.recent_announcements || [];
      const announceList = document.getElementById('dashboard-announcements-list');
      announceList.innerHTML = data.recent_announcements.map(an => `
        <div class="interactive-row" style="border: 1px solid var(--border-subtle); border-radius: 6px; padding: 10px 12px; cursor: pointer;" onclick="app.openAnnouncementDetail(${an.id}, true)">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px;">
            <span style="font-weight: 600; font-size: 13px; color: var(--text-main);">${an.title}</span>
            <span class="badge ${an.author_role === 'cr' ? 'badge-warning' : 'badge-primary'}" style="font-size: 10.5px;">${an.author_role.toUpperCase()}</span>
          </div>
          <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.4; white-space: pre-line; max-height: 44px; overflow: hidden; text-overflow: ellipsis;">
            ${an.content}
          </p>
          <div style="display: flex; justify-content: space-between; font-size: 10.5px; color: var(--text-muted); margin-top: 4px;">
            <span>By ${an.author_name} • ${an.created_at.substring(0, 10)}</span>
            <span style="color: var(--accent); font-weight: 600;">Read Notice &rarr;</span>
          </div>
        </div>
      `).join('');

      lucide.createIcons();
    } catch (err) {
      console.error("Dashboard error:", err);
    }
  },

  onStatCardClick(label) {
    const l = (label || '').toLowerCase();
    const role = this.currentUser ? this.currentUser.role : 'student';
    if (l.includes('course') || l.includes('catalog')) {
      return this.navigateTo(l.includes('catalog') && role === 'admin' ? 'admin-enrollment' : 'courses');
    }
    if (l.includes('submission') || l.includes('evaluation')) {
      return this.navigateTo(['teacher', 'hod', 'admin'].includes(role) ? 'teacher-grading' : 'assignments');
    }
    if (l.includes('gpa')) return this.navigateTo('grades');
    if (l.includes('attendance')) return this.navigateTo('attendance');
    if (l.includes('live') || l.includes('online class')) {
      return this.navigateTo(role === 'teacher' ? 'teacher-classes' : 'classes');
    }
    if (l.includes('grievance')) return this.navigateTo('hod-complaints');
    if (l.includes('override')) return this.navigateTo('hod-overrides');
    if (l.includes('faculty')) return this.navigateTo('faculty');
    if (l.includes('student')) return this.navigateTo(['hod', 'admin'].includes(role) ? 'attendance' : 'manage-crs');
    if (l.includes('enrollment')) return this.navigateTo(role === 'admin' ? 'admin-enrollment' : 'enrollment');
    if (l.includes('user')) return this.navigateTo('manage-crs');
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
        const titleText = liveClass.title.startsWith(liveClass.course_code)
          ? liveClass.title
          : `${liveClass.course_code}: ${liveClass.title}`;
        document.getElementById('live-banner-title').textContent = titleText;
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
      <div class="interactive-row" style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border: 1px solid var(--border-color); border-radius: 6px; cursor: pointer;" onclick="app.openCourseOverviewModal(${c.id})">
        <div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span class="badge badge-primary">${c.code}</span>
            <strong style="font-size: 13px;">${c.title}</strong>
          </div>
          <div style="font-size: 11.5px; color: var(--text-secondary); margin-top: 3px;">
            ${c.teacher_name} • Room: ${c.room || 'CS Lab'} • ${(c.modules || []).length} Modules
          </div>
        </div>
        <button class="btn btn-secondary" style="padding: 4px 10px; font-size: 11.5px;" onclick="event.stopPropagation(); app.navigateTo('courses')">
          Open Modules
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
          (isScheduled ? `<span class="badge badge-warning">Scheduled</span>` : `<span class="badge badge-secondary" style="background:#E2E8F0;color:#475569;">Ended — Unavailable</span>`);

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
            <span class="text-caption" style="color: var(--text-secondary);">Session Ended — Unavailable</span>
          `;
        }

        return `
          <div class="card" style="padding: 18px; border-left: 4px solid ${isLive ? 'var(--error)' : 'var(--border-color)'}; ${isEnded ? 'opacity: 0.72;' : ''}">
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
        await this.checkLiveClassBanner();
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

  confirmPrejoinClass() {
    const classId = this._pendingJoinClassId;
    if (!classId) return;
    const micOn = document.getElementById('prejoin-mic-toggle')?.checked !== false;
    const camOn = document.getElementById('prejoin-cam-toggle')?.checked !== false;
    this.closeModal('modal-class-prejoin');
    this.joinClassroom(classId, { micOn, camOn });
  },

  async joinClassroom(classId, mediaPrefs = null) {
    if (!mediaPrefs) {
      this._pendingJoinClassId = classId;
      const micChk = document.getElementById('prejoin-mic-toggle');
      const camChk = document.getElementById('prejoin-cam-toggle');
      if (micChk) micChk.checked = true;
      if (camChk) camChk.checked = true;
      document.getElementById('modal-class-prejoin').style.display = 'flex';
      if (window.lucide) lucide.createIcons();
      return;
    }

    const { micOn, camOn } = mediaPrefs;
    try {
      const res = await fetch(`/api/classes/${classId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mic_on: micOn, cam_on: camOn })
      });
      const joinData = await res.json();
      if (!res.ok) {
        this.showToast(joinData.detail || "Unable to join class", 'error');
        return;
      }

      const clRes = await fetch(`/api/classes/${classId}`);
      const cl = await clRes.json();
      this.activeClass = cl;
      this._myClassRole = joinData.role_in_class;
      this._myPermissions = joinData.permissions || { allow_mic: true, allow_cam: true, allow_screen: true };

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

      const micBtn = document.getElementById('btn-class-mic');
      const camBtn = document.getElementById('btn-class-cam');
      if (micBtn) micBtn.classList.toggle('active-off', !micOn);
      if (camBtn) camBtn.classList.toggle('active-off', !camOn);

      document.getElementById('modal-classroom').style.display = 'flex';
      this.showToast(joinData.message, joinData.is_monitor ? 'warning' : 'success');

      // Start live participant, chat & WebRTC video signaling
      this._peerConnections = {};
      this._remoteStreams = {};
      this._pendingIceCandidates = {};
      this._participantsMap = {};
      this._lastSignalId = joinData.latest_signal_id || 0;
      await this.startLocalMedia(micOn, camOn);
      this.applyMyPermissions(this._myPermissions, true);
      await this.refreshClassroomRoomData();
      if (this.classPollInterval) clearInterval(this.classPollInterval);
      if (this.signalPollInterval) clearInterval(this.signalPollInterval);
      this.classPollInterval = setInterval(() => this.refreshClassroomRoomData(), 2500);
      this.signalPollInterval = setInterval(() => this.pollClassSignals(), 1200);

      lucide.createIcons();
    } catch (err) {
      this.showToast("Classroom connection failed", 'error');
    }
  },

  async startLocalMedia(micOn = true, camOn = true) {
    this._localStream = null;
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        this._localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      }
    } catch {
      try {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          this._localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        }
      } catch {
        this._localStream = null;
      }
    }
    if (this._localStream) {
      this._localStream.getAudioTracks().forEach(t => { t.enabled = Boolean(micOn); });
      this._localStream.getVideoTracks().forEach(t => { t.enabled = Boolean(camOn); });
    }
    this.renderClassroomVideoGrid();
  },

  renderClassroomVideoGrid() {
    const grid = document.getElementById('classroom-video-grid');
    if (!grid) return;

    const tiles = [];
    const myName = this.currentUser ? `${this.currentUser.full_name} (You)` : 'You';
    tiles.push({
      id: 'local',
      label: myName,
      stream: this._localStream,
      muted: true
    });

    Object.entries(this._remoteStreams || {}).forEach(([uid, stream]) => {
      const p = (this._participantsMap || {})[uid];
      tiles.push({
        id: `remote-${uid}`,
        label: p ? p.full_name : `Participant #${uid}`,
        stream,
        muted: false
      });
    });

    const existingIds = new Set(tiles.map(t => t.id));
    Array.from(grid.children).forEach(el => {
      if (!existingIds.has(el.getAttribute('data-tile-id'))) el.remove();
    });

    tiles.forEach(t => {
      let tile = grid.querySelector(`[data-tile-id="${t.id}"]`);
      if (!tile) {
        tile = document.createElement('div');
        tile.setAttribute('data-tile-id', t.id);
        tile.style.cssText = 'position:relative;background:#1E293B;border:1px solid #334155;border-radius:8px;overflow:hidden;min-height:190px;display:flex;align-items:center;justify-content:center;';
        if (t.stream) {
          const video = document.createElement('video');
          video.autoplay = true;
          video.playsInline = true;
          video.muted = t.muted;
          video.srcObject = t.stream;
          video.style.cssText = 'width:100%;height:100%;object-fit:cover;max-height:320px;';
          tile.appendChild(video);
          video.play().catch(() => {});
        } else {
          const avatar = document.createElement('div');
          avatar.style.cssText = 'text-align:center;color:#CBD5E1;padding:24px;';
          avatar.innerHTML = `<div style="width:52px;height:52px;border-radius:50%;background:#2563EB;color:#fff;display:flex;align-items:center;justify-content:center;margin:0 auto 8px;font-weight:700;font-size:18px;">${this.escapeHtml(t.label[0] || 'U')}</div><div style="font-size:12px;color:#94A3B8;">Camera Off / Audio Ready</div>`;
          tile.appendChild(avatar);
        }
        const badge = document.createElement('div');
        badge.style.cssText = 'position:absolute;bottom:8px;left:8px;background:rgba(15,23,42,0.82);color:#fff;padding:3px 8px;border-radius:4px;font-size:11.5px;font-weight:500;';
        badge.textContent = t.label;
        tile.appendChild(badge);
        grid.appendChild(tile);
      } else {
        const video = tile.querySelector('video');
        if (video && t.stream && video.srcObject !== t.stream) {
          video.srcObject = t.stream;
          video.play().catch(() => {});
        }
      }
    });
  },

  async sendClassSignal(toUserId, signalType, payloadObj) {
    if (!this.activeClass) return;
    try {
      await fetch(`/api/classes/${this.activeClass.id}/signal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_user_id: toUserId, signal_type: signalType, payload: JSON.stringify(payloadObj) })
      });
    } catch {}
  },

  async createPeerConnection(remoteUserId, initiator = false) {
    const key = String(remoteUserId);
    if (this._peerConnections[key]) return this._peerConnections[key];
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
      ]
    });
    this._peerConnections[key] = pc;

    const hasAudio = Boolean(this._localStream && this._localStream.getAudioTracks().length > 0);
    const hasVideo = Boolean(this._localStream && this._localStream.getVideoTracks().length > 0);
    if (this._localStream) {
      this._localStream.getTracks().forEach(track => pc.addTrack(track, this._localStream));
    }
    if (initiator) {
      if (!hasAudio) pc.addTransceiver('audio', { direction: 'recvonly' });
      if (!hasVideo) pc.addTransceiver('video', { direction: 'recvonly' });
    }

    pc.ontrack = (event) => {
      let stream = this._remoteStreams[key];
      if (!stream) {
        stream = (event.streams && event.streams[0]) ? event.streams[0] : new MediaStream();
        this._remoteStreams[key] = stream;
      }
      if (event.track && !stream.getTracks().some(t => t.id === event.track.id)) {
        stream.addTrack(event.track);
      }
      this.renderClassroomVideoGrid();
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendClassSignal(remoteUserId, 'ice-candidate', event.candidate);
      }
    };

    if (initiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.sendClassSignal(remoteUserId, 'offer', offer);
    }
    return pc;
  },

  async flushPendingIce(remoteUserId) {
    const key = String(remoteUserId);
    const pc = (this._peerConnections || {})[key];
    const queue = (this._pendingIceCandidates || {})[key] || [];
    if (!pc || !pc.remoteDescription || queue.length === 0) return;
    this._pendingIceCandidates[key] = [];
    for (const cand of queue) {
      await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    }
  },

  async pollClassSignals() {
    if (!this.activeClass) return;
    try {
      const res = await fetch(`/api/classes/${this.activeClass.id}/signals?since_id=${this._lastSignalId || 0}`);
      if (!res.ok) return;
      const signals = await res.json();
      for (const sig of signals) {
        this._lastSignalId = Math.max(this._lastSignalId || 0, sig.id);
        const fromId = String(sig.from_user_id);
        const data = JSON.parse(sig.payload);
        if (sig.signal_type === 'offer') {
          const pc = await this.createPeerConnection(fromId, false);
          await pc.setRemoteDescription(new RTCSessionDescription(data));
          await this.flushPendingIce(fromId);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await this.sendClassSignal(Number(fromId), 'answer', answer);
        } else if (sig.signal_type === 'answer') {
          const pc = this._peerConnections[fromId];
          if (pc && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(data));
            await this.flushPendingIce(fromId);
          }
        } else if (sig.signal_type === 'ice-candidate') {
          const pc = this._peerConnections[fromId];
          if (pc && pc.remoteDescription && data) {
            await pc.addIceCandidate(new RTCIceCandidate(data)).catch(() => {});
          } else if (data) {
            if (!this._pendingIceCandidates) this._pendingIceCandidates = {};
            if (!this._pendingIceCandidates[fromId]) this._pendingIceCandidates[fromId] = [];
            this._pendingIceCandidates[fromId].push(data);
          }
        } else if (sig.signal_type === 'peer-left') {
          this.removeRemotePeer(fromId);
        }
      }
    } catch {}
  },

  removeRemotePeer(uid) {
    const key = String(uid);
    let changed = false;
    if (this._peerConnections && this._peerConnections[key]) {
      try { this._peerConnections[key].close(); } catch {}
      delete this._peerConnections[key];
      changed = true;
    }
    if (this._remoteStreams && this._remoteStreams[key]) {
      try { this._remoteStreams[key].getTracks().forEach(t => t.stop()); } catch {}
      delete this._remoteStreams[key];
      changed = true;
    }
    if (changed) this.renderClassroomVideoGrid();
  },

  applyMyPermissions(perms, silent = false) {
    const prev = this._myPermissions || { allow_mic: true, allow_cam: true, allow_screen: true };
    this._myPermissions = {
      allow_mic: perms.allow_mic !== 0 && perms.allow_mic !== false,
      allow_cam: perms.allow_cam !== 0 && perms.allow_cam !== false,
      allow_screen: perms.allow_screen !== 0 && perms.allow_screen !== false,
    };

    const micBtn = document.getElementById('btn-class-mic');
    const camBtn = document.getElementById('btn-class-cam');
    const scrBtn = document.getElementById('btn-class-screen');

    if (!this._myPermissions.allow_mic) {
      if (this._localStream) this._localStream.getAudioTracks().forEach(t => { t.enabled = false; });
      if (micBtn) { micBtn.classList.add('active-off'); micBtn.title = 'Microphone restricted by Host'; }
      if (!silent && prev.allow_mic) this.showToast('Host muted/restricted your microphone.', 'warning');
    } else if (micBtn) {
      micBtn.title = 'Toggle Microphone';
    }

    if (!this._myPermissions.allow_cam) {
      if (this._localStream) this._localStream.getVideoTracks().forEach(t => { t.enabled = false; });
      if (camBtn) { camBtn.classList.add('active-off'); camBtn.title = 'Camera restricted by Host'; }
      if (!silent && prev.allow_cam) this.showToast('Host disabled/restricted your camera.', 'warning');
    } else if (camBtn) {
      camBtn.title = 'Toggle Camera';
    }

    if (!this._myPermissions.allow_screen) {
      if (this._screenStream) this.stopScreenShare();
      if (scrBtn) { scrBtn.classList.add('active-off'); scrBtn.title = 'Screen sharing restricted by Host'; }
      if (!silent && prev.allow_screen) this.showToast('Host restricted your screen sharing.', 'warning');
    } else if (scrBtn) {
      scrBtn.title = 'Share Screen';
    }
  },

  async toggleParticipantPermission(targetUserId, field, newVal) {
    if (!this.activeClass) return;
    try {
      const res = await fetch(`/api/classes/${this.activeClass.id}/participants/${targetUserId}/permissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: newVal })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.refreshClassroomRoomData();
      } else {
        this.showToast(data.detail || 'Permission update failed', 'error');
      }
    } catch {
      this.showToast('Failed to update permission', 'error');
    }
  },

  async refreshClassroomRoomData() {
    if (!this.activeClass) return;
    const classId = this.activeClass.id;

    try {
      // Participants
      const pRes = await fetch(`/api/classes/${classId}/participants`);
      if (pRes.status === 410 || pRes.status === 404) {
        this.showToast("This virtual class has ended and is no longer available.", 'warning');
        this.leaveClassroom(true);
        await this.loadClasses();
        await this.loadTeacherClasses();
        await this.checkLiveClassBanner();
        return;
      }
      const participants = await pRes.json();
      document.getElementById('classroom-participant-count').textContent = participants.length;
      this._participantsMap = {};
      const activeIds = new Set();
      participants.forEach(p => {
        this._participantsMap[p.user_id] = p;
        activeIds.add(String(p.user_id));
      });

      // Clean up peers who left so their video/screen tile never lingers
      Object.keys(this._peerConnections || {}).forEach(uid => {
        if (!activeIds.has(String(uid))) this.removeRemotePeer(uid);
      });
      Object.keys(this._remoteStreams || {}).forEach(uid => {
        if (!activeIds.has(String(uid))) this.removeRemotePeer(uid);
      });

      // Enforce current user's host-configured permissions
      if (this.currentUser && this._participantsMap[this.currentUser.id]) {
        const me = this._participantsMap[this.currentUser.id];
        this.applyMyPermissions({
          allow_mic: me.allow_mic !== 0,
          allow_cam: me.allow_cam !== 0,
          allow_screen: me.allow_screen !== 0,
        });
      }

      // Initiate WebRTC offers to newly joined peers with higher user_id (deterministic glare avoidance)
      if (this.currentUser) {
        for (const p of participants) {
          if (p.user_id !== this.currentUser.id && this.currentUser.id < p.user_id && !this._peerConnections[p.user_id]) {
            this.createPeerConnection(p.user_id, true).catch(() => {});
          }
        }
      }

      const isHostOrAdmin = this._myClassRole === 'host' || (this.currentUser && this.currentUser.role === 'admin');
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

        const allowMic = p.allow_mic !== 0;
        const allowCam = p.allow_cam !== 0;
        const allowScr = p.allow_screen !== 0;
        const permControls = (isHostOrAdmin && p.role_in_class === 'student')
          ? `<div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap;">
               <button type="button" class="btn ${allowMic ? 'btn-secondary' : 'btn-danger'}" style="padding:2px 7px;font-size:10.5px;" onclick="app.toggleParticipantPermission(${p.user_id}, 'allow_mic', ${!allowMic})">${allowMic ? 'Mic: On' : 'Mic: Blocked'}</button>
               <button type="button" class="btn ${allowCam ? 'btn-secondary' : 'btn-danger'}" style="padding:2px 7px;font-size:10.5px;" onclick="app.toggleParticipantPermission(${p.user_id}, 'allow_cam', ${!allowCam})">${allowCam ? 'Cam: On' : 'Cam: Blocked'}</button>
               <button type="button" class="btn ${allowScr ? 'btn-secondary' : 'btn-danger'}" style="padding:2px 7px;font-size:10.5px;" onclick="app.toggleParticipantPermission(${p.user_id}, 'allow_screen', ${!allowScr})">${allowScr ? 'Screen: On' : 'Screen: Blocked'}</button>
             </div>`
          : '';

        return `
          <div style="padding: 8px 10px; background: #0F172A; border-radius: 4px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <div style="display: flex; align-items: center; gap: 8px;">
                <div style="width: 24px; height: 24px; border-radius: 50%; background: #334155; font-size: 10.5px; display: flex; align-items: center; justify-content: center; font-weight: bold;">
                  ${p.full_name[0]}
                </div>
                <span style="font-size: 12.5px; font-weight: 500;">${this.escapeHtml(p.full_name)}</span>
              </div>
              <span class="badge ${badgeClass}" style="font-size: 10px;">${badgeLabel}</span>
            </div>
            ${permControls}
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
    if (this._myPermissions && !this._myPermissions.allow_mic) {
      this.showToast("Your microphone is restricted by the host.", "warning");
      return;
    }
    const btn = document.getElementById('btn-class-mic');
    btn.classList.toggle('active-off');
    const isMuted = btn.classList.contains('active-off');
    if (this._localStream) {
      this._localStream.getAudioTracks().forEach(t => { t.enabled = !isMuted; });
    }
    this.showToast(isMuted ? "Microphone muted" : "Microphone unmuted", "primary");
  },

  toggleClassCam() {
    if (this._myPermissions && !this._myPermissions.allow_cam) {
      this.showToast("Your camera is restricted by the host.", "warning");
      return;
    }
    const btn = document.getElementById('btn-class-cam');
    btn.classList.toggle('active-off');
    const isOff = btn.classList.contains('active-off');
    if (this._localStream) {
      this._localStream.getVideoTracks().forEach(t => { t.enabled = !isOff; });
    }
    this.showToast(isOff ? "Camera turned off" : "Camera turned on", "primary");
  },

  async toggleClassScreen() {
    if (this._myPermissions && !this._myPermissions.allow_screen) {
      this.showToast("Screen sharing is restricted by the host.", "warning");
      return;
    }
    const btn = document.getElementById('btn-class-screen');
    const currentlySharing = Boolean(this._screenStream);
    if (!currentlySharing) {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
        this._screenStream = screenStream;
        const screenTrack = screenStream.getVideoTracks()[0];
        Object.values(this._peerConnections || {}).forEach(pc => {
          const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
          if (sender) sender.replaceTrack(screenTrack).catch(() => {});
        });
        screenTrack.onended = () => this.stopScreenShare();
        btn.classList.add('active-off');
        this.showToast("Screen sharing started", "primary");
      } catch {
        this.showToast("Screen share cancelled", "warning");
      }
    } else {
      this.stopScreenShare();
    }
  },

  stopScreenShare() {
    const btn = document.getElementById('btn-class-screen');
    if (this._screenStream) {
      this._screenStream.getTracks().forEach(t => t.stop());
      this._screenStream = null;
    }
    const camTrack = this._localStream ? this._localStream.getVideoTracks()[0] : null;
    if (camTrack) {
      Object.values(this._peerConnections || {}).forEach(pc => {
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
        if (sender) sender.replaceTrack(camTrack).catch(() => {});
      });
    }
    if (btn) btn.classList.remove('active-off');
    this.showToast("Screen sharing stopped", "primary");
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
        this.leaveClassroom(true);
        await this.loadClasses();
        await this.loadTeacherClasses();
        await this.checkLiveClassBanner();
      }
    } catch (err) {
      this.showToast("Failed to end class", 'error');
    }
  },

  leaveClassroom(skipApi = false) {
    if (this.activeClass && !skipApi) {
      fetch(`/api/classes/${this.activeClass.id}/leave`, { method: 'POST', keepalive: true }).catch(() => {});
    }
    if (this.classPollInterval) clearInterval(this.classPollInterval);
    if (this.signalPollInterval) clearInterval(this.signalPollInterval);
    if (this._localStream) {
      this._localStream.getTracks().forEach(t => t.stop());
      this._localStream = null;
    }
    if (this._screenStream) {
      this._screenStream.getTracks().forEach(t => t.stop());
      this._screenStream = null;
    }
    Object.values(this._peerConnections || {}).forEach(pc => { try { pc.close(); } catch {} });
    this._peerConnections = {};
    this._remoteStreams = {};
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
            <td style="cursor: pointer;" onclick="app.openAssignmentDetailModal(${a.id})">
              <div style="font-weight: 600; color: var(--accent);">${a.title}</div>
              <div style="font-size: 11.5px; color: var(--secondary); max-width: 320px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                ${a.description}
              </div>
              <div style="font-size: 11px; color: var(--accent); font-weight: 600; margin-top: 2px;">Click to read full brief &rarr;</div>
            </td>
            <td>${a.due_date}</td>
            <td><strong>${a.max_marks}</strong></td>
            <td><span class="badge badge-accent">&le; ${a.ai_threshold_pct}%</span></td>
            <td>${statusBadge}</td>
            <td>${aiScoreDisplay}</td>
            <td>
              <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.openAssignmentDetailModal(${a.id})">
                  <i data-lucide="eye" style="width: 13px; height: 13px;"></i>
                  <span>Brief</span>
                </button>
                ${a.submission_status ? `
                  <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.openStudentSubmissionModal(${a.id})">
                    <i data-lucide="file-check" style="width: 13px; height: 13px;"></i>
                    <span>Report</span>
                  </button>
                ` : ''}
                <button class="btn btn-accent" style="padding: 5px 10px; font-size: 12px;" onclick="app.openSubmitModalFor(${a.id})">
                  <i data-lucide="file-up" style="width: 13px; height: 13px;"></i>
                  <span>${a.submission_status ? 'Resubmit' : 'Upload File'}</span>
                </button>
              </div>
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
      this.offeredCoursesCache = courses;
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
              <button class="btn btn-accent" style="padding: 6px 12px; font-size: 12px;" onclick="event.stopPropagation(); app.executeCourseEnrollment(${c.id})">
                Enroll Course
              </button>
            `;
          }
        }

        return `
          <div class="card clickable-card" style="padding: 16px;" onclick="app.openOfferedCourseModal(${c.id})">
            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
              <span class="badge badge-primary">${c.code}</span>
              <span class="text-caption">${c.credit_hours} Credit Hours</span>
            </div>
            <h4 style="font-size: 14.5px; margin-bottom: 4px;">${c.title}</h4>
            <div style="font-size: 12px; color: var(--secondary); margin-bottom: 8px;">Faculty: <strong>${c.teacher_name}</strong></div>
            <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.4; margin-bottom: 12px;">${c.description}</p>
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
              <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 11.5px;" onclick="event.stopPropagation(); app.openOfferedCourseModal(${c.id})">Syllabus Preview</button>
              <div>${actionBtn}</div>
            </div>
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
      this.attendanceRecordsCache = records;
      const banner = document.getElementById('attendance-summary-banner');
      const container = document.getElementById('attendance-subjects-container');
      const heading = document.getElementById('attendance-view-heading');
      const subtitle = document.getElementById('attendance-view-subtitle');

      const isStudentOrCr = ['student', 'cr'].includes(this.currentUser.role);
      const canMarkSession = ['teacher', 'hod'].includes(this.currentUser.role);
      const tabsEl = document.getElementById('att-mode-tabs');
      const markSec = document.getElementById('attendance-mark-section');
      const ledgerSec = document.getElementById('attendance-ledger-section');

      if (tabsEl) tabsEl.style.display = canMarkSession ? 'flex' : 'none';
      if (!canMarkSession) {
        if (markSec) markSec.style.display = 'none';
        if (ledgerSec) ledgerSec.style.display = 'block';
      }

      if (isStudentOrCr) {
        heading.textContent = "Individual Subject Attendance";
        subtitle.textContent = "Click any subject card to inspect lecture-by-lecture attendance logs, simulator, and printable reports.";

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
              <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                <button class="btn btn-secondary" onclick="app.openPrintWindow('attendance-subjects-container', 'Slate Subject Attendance Summary')">
                  <i data-lucide="external-link"></i>
                  <span>Open Summary Window</span>
                </button>
                <button class="btn btn-accent" onclick="app.navigateTo('admit-cards')">
                  <i data-lucide="id-card"></i>
                  <span>View Admit Card Status</span>
                </button>
              </div>
            </div>
          </div>
        `;

        container.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 16px; margin-bottom: 24px;">
            ${records.map(r => {
              const ok = r.attendance_pct >= 75;
              return `
                <div class="card clickable-card" style="padding: 18px; border-top: 3px solid ${ok ? 'var(--success)' : 'var(--error)'};" onclick="app.openAttendanceDetail(${r.enrollment_id})">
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
                  <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 8px;">
                    <span style="font-size: 11px; color: ${ok ? 'var(--success)' : 'var(--error)'}; font-weight: 500;">
                      ${ok ? 'Included on Admit Card' : 'Omitted unless HOD override'}
                    </span>
                    <span style="font-size: 11.5px; color: var(--accent); font-weight: 600;">Detailed Log &rarr;</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      } else {
        heading.textContent = "Subject-Wise Student Attendance Ledger";
        subtitle.textContent = this.currentUser.role === 'hod'
          ? "Mark class attendance, or inspect and edit uploaded attendance records (HOD Access)."
          : (this.currentUser.role === 'teacher'
            ? "Mark class attendance for your courses. Uploaded records are read-only (only HOD can edit)."
            : "View student subject attendance records (Read-Only; only HOD can edit uploaded attendance).");

        if (canMarkSession) {
          const btnLedgerText = document.querySelector('#btn-att-tab-ledger span');
          if (btnLedgerText) {
            btnLedgerText.textContent = this.currentUser.role === 'hod'
              ? 'Attendance Updating Section (HOD)'
              : 'Uploaded Attendance (View)';
          }
          await this.initAttendanceMarkSection();
          this.switchAttendanceTab(this.attendanceTab || 'mark');
        }

        const courseMap = new Map();
        records.forEach(r => {
          if (!courseMap.has(r.course_id)) {
            courseMap.set(r.course_id, {
              course_id: r.course_id,
              course_code: r.course_code,
              course_title: r.course_title,
              items: []
            });
          }
          courseMap.get(r.course_id).items.push(r);
        });
        const courseList = Array.from(courseMap.values());
        if (!this.selectedAttCourseId || !courseMap.has(this.selectedAttCourseId)) {
          this.selectedAttCourseId = courseList.length > 0 ? courseList[0].course_id : null;
        }
        this.attLedgerViewMode = this.attLedgerViewMode || 'by-date';

        banner.innerHTML = `
          <div class="card no-lift" style="padding: 16px;">
            <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-bottom: 12px;">
              <div>
                <div class="text-caption" style="text-transform: uppercase; letter-spacing: 0.04em;">Step 1 · Select Course</div>
                <div style="font-size: 13px; color: var(--secondary);">View one course at a time by session date or student summary.</div>
              </div>
              <div style="display: flex; gap: 6px;">
                <button type="button" id="btn-att-view-bydate" class="btn ${this.attLedgerViewMode === 'by-date' ? 'btn-primary' : 'btn-secondary'}" style="padding: 6px 12px; font-size: 12px;" onclick="app.setAttLedgerViewMode('by-date')">
                  By Session Date
                </button>
                <button type="button" id="btn-att-view-summary" class="btn ${this.attLedgerViewMode === 'summary' ? 'btn-primary' : 'btn-secondary'}" style="padding: 6px 12px; font-size: 12px;" onclick="app.setAttLedgerViewMode('summary')">
                  Student Summary
                </button>
              </div>
            </div>
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              ${courseList.map(c => {
                const avg = Math.round(c.items.reduce((acc, x) => acc + (x.attendance_pct || 0), 0) / Math.max(1, c.items.length));
                const active = c.course_id === this.selectedAttCourseId;
                return `
                  <button type="button" class="btn ${active ? 'btn-primary' : 'btn-secondary'}" style="padding: 8px 14px; font-size: 12.5px; text-align: left;" onclick="app.selectAttCourse(${c.course_id})">
                    <span><strong>${this.escapeHtml(c.course_code)}</strong> · ${c.items.length} students (${avg}% avg)</span>
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `;
        await this.renderModularAttendanceContent();
      }

      lucide.createIcons();
    } catch (err) {
      console.error("Attendance load error:", err);
    }
  },

  async selectAttCourse(courseId) {
    this.selectedAttCourseId = courseId;
    this.selectedAttSessionDate = null;
    await this.loadAttendance();
  },

  async setAttLedgerViewMode(mode) {
    this.attLedgerViewMode = mode;
    await this.loadAttendance();
  },

  async renderModularAttendanceContent() {
    const container = document.getElementById('attendance-subjects-container');
    if (!container) return;
    if (!this.selectedAttCourseId) {
      container.innerHTML = `<div class="card"><p class="text-secondary" style="font-size: 13px;">No courses available.</p></div>`;
      return;
    }
    if (this.attLedgerViewMode === 'summary') {
      this.renderAdminAttendanceTable();
      return;
    }

    try {
      const sRes = await fetch(`/api/attendance/course/${this.selectedAttCourseId}/sessions`);
      if (!sRes.ok) {
        container.innerHTML = `<div class="card"><p class="text-secondary" style="font-size: 13px;">Unable to load course sessions.</p></div>`;
        return;
      }
      const sData = await sRes.json();
      const sessions = sData.sessions || [];
      if (sessions.length === 0) {
        container.innerHTML = `<div class="card"><p class="text-secondary" style="font-size: 13px;">No attendance sessions uploaded yet for ${this.escapeHtml(sData.course?.code || '')}.</p></div>`;
        return;
      }

      if (!this.selectedAttSessionDate || !sessions.some(s => s.session_date === this.selectedAttSessionDate)) {
        this.selectedAttSessionDate = sessions[0].session_date;
      }

      container.innerHTML = `
        <div class="card no-lift" style="padding: 16px; margin-bottom: 16px;">
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
            <div>
              <div class="text-caption" style="text-transform: uppercase; letter-spacing: 0.04em;">Step 2 · Select Uploaded Session Date</div>
              <h3 style="font-size: 15px; margin-top: 2px;">${this.escapeHtml(sData.course.code)} — ${this.escapeHtml(sData.course.title)}</h3>
            </div>
            <div style="min-width: 300px; flex: 0 1 420px;">
              <select id="att-ledger-session-select" class="form-select" onchange="app.loadSessionDateLogs(this.value)">
                ${sessions.map(s => `
                  <option value="${this.escapeHtml(s.session_date)}" ${s.session_date === this.selectedAttSessionDate ? 'selected' : ''}>
                    ${this.escapeHtml(s.session_date)} · ${this.escapeHtml(s.topic || 'Lecture')} (${s.present_count}/${s.total_count} Present)
                  </option>
                `).join('')}
              </select>
            </div>
          </div>
        </div>
        <div id="att-session-date-table-wrap"></div>
      `;
      await this.loadSessionDateLogs(this.selectedAttSessionDate);
    } catch (err) {
      container.innerHTML = `<div class="card"><p class="text-secondary" style="font-size: 13px;">Error loading course sessions.</p></div>`;
    }
  },

  async loadSessionDateLogs(sessionDate) {
    this.selectedAttSessionDate = sessionDate;
    const wrap = document.getElementById('att-session-date-table-wrap');
    if (!wrap || !this.selectedAttCourseId || !sessionDate) return;

    try {
      const res = await fetch(`/api/attendance/course/${this.selectedAttCourseId}/session-logs?session_date=${encodeURIComponent(sessionDate)}`);
      if (!res.ok) {
        wrap.innerHTML = `<div class="card"><p class="text-secondary">Unable to load logs for ${this.escapeHtml(sessionDate)}.</p></div>`;
        return;
      }
      const data = await res.json();
      const logs = data.logs || [];
      const canEdit = Boolean(data.can_edit);

      wrap.innerHTML = `
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Roll No</th>
                <th>Student</th>
                <th>Topic</th>
                <th>Status</th>
                <th>Remarks</th>
                <th>Marked By</th>
              </tr>
            </thead>
            <tbody>
              ${logs.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:18px;">No records for this date.</td></tr>` : logs.map(l => {
                const badgeCls = l.status === 'Present' ? 'badge-success' : (l.status === 'Absent' ? 'badge-error' : (l.status === 'Late' ? 'badge-warning' : 'badge-accent'));
                const statusCell = canEdit
                  ? `<div style="display:flex;gap:4px;flex-wrap:wrap;">
                      ${['Present', 'Absent', 'Late', 'Excused'].map(st => `
                        <button type="button" class="status-pill-btn ${l.status === st ? 'active-' + st.toLowerCase() : ''}" onclick="app.updateSessionDateLog(${l.enrollment_id}, ${l.log_id}, '${st}')">${st}</button>
                      `).join('')}
                     </div>`
                  : `<span class="badge ${badgeCls}">${this.escapeHtml(l.status)}</span>`;
                return `
                  <tr>
                    <td><strong>${this.escapeHtml(l.roll_no)}</strong></td>
                    <td>${this.escapeHtml(l.student_name)}</td>
                    <td><span class="text-caption">${this.escapeHtml(l.topic || '-')}</span></td>
                    <td>${statusCell}</td>
                    <td><span class="text-caption">${this.escapeHtml(l.remarks || '-')}</span></td>
                    <td><span class="text-caption">${this.escapeHtml(l.marked_by || '-')}</span></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      wrap.innerHTML = `<div class="card"><p class="text-secondary">Error loading session logs.</p></div>`;
    }
  },

  async updateSessionDateLog(enrollmentId, logId, newStatus) {
    try {
      const res = await fetch(`/api/attendance/${enrollmentId}/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ log_id: logId, status: newStatus })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadSessionDateLogs(this.selectedAttSessionDate);
      } else {
        this.showToast(data.detail || "Only HOD can edit uploaded attendance.", 'error');
      }
    } catch (err) {
      this.showToast("Failed to update attendance log.", 'error');
    }
  },

  renderAdminAttendanceTable() {
    const container = document.getElementById('attendance-subjects-container');
    if (!container) return;

    const filtered = (this.attendanceRecordsCache || []).filter(r => {
      if (this.selectedAttCourseId && r.course_id !== this.selectedAttCourseId) return false;
      return true;
    });

    const isHod = this.currentUser && this.currentUser.role === 'hod';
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
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:20px;">No matching attendance records.</td></tr>` : filtered.map(r => {
              const ok = r.attendance_pct >= 75;
              const countsCell = isHod
                ? `<div style="display: flex; align-items: center; gap: 6px;">
                     <input type="number" id="att-attended-${r.enrollment_id}" class="form-input" style="width: 68px; padding: 4px 8px;" value="${r.classes_attended}" min="0">
                     <span>/</span>
                     <input type="number" id="att-held-${r.enrollment_id}" class="form-input" style="width: 68px; padding: 4px 8px;" value="${r.classes_held}" min="1">
                   </div>`
                : `<strong>${r.classes_attended} / ${r.classes_held}</strong>`;

              const actionBtns = isHod
                ? `<div style="display: flex; gap: 6px; flex-wrap: wrap;">
                     <button class="btn btn-primary" style="padding: 5px 12px; font-size: 12px;" onclick="app.updateStudentAttendance(${r.enrollment_id})">
                       Save
                     </button>
                     <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.openAttendanceDetail(${r.enrollment_id})">
                       Edit Logs
                     </button>
                   </div>`
                : `<div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
                     <button class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.openAttendanceDetail(${r.enrollment_id})">
                       View Logs
                     </button>
                     <span class="text-caption" style="font-size: 11px;">HOD Edit Only</span>
                   </div>`;

              return `
                <tr>
                  <td><strong>${r.course_code}</strong><div class="text-caption">${r.course_title}</div></td>
                  <td><strong>${r.student_name}</strong><div class="text-caption">${r.roll_no}</div></td>
                  <td>${countsCell}</td>
                  <td><strong style="color: ${ok ? 'var(--success)' : 'var(--error)'};">${r.attendance_pct}%</strong></td>
                  <td><span class="badge ${ok ? 'badge-success' : 'badge-error'}">${ok ? 'Included' : 'Excluded (<75%)'}</span></td>
                  <td>${actionBtns}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  },

  switchAttendanceTab(tab) {
    this.attendanceTab = tab;
    const markSec = document.getElementById('attendance-mark-section');
    const ledgerSec = document.getElementById('attendance-ledger-section');
    const btnMark = document.getElementById('btn-att-tab-mark');
    const btnLedger = document.getElementById('btn-att-tab-ledger');
    const isMark = tab === 'mark';
    if (markSec) markSec.style.display = isMark ? 'block' : 'none';
    if (ledgerSec) ledgerSec.style.display = isMark ? 'none' : 'block';
    if (btnMark) {
      btnMark.className = isMark ? 'btn btn-primary' : 'btn btn-secondary';
      btnMark.style.backgroundColor = isMark ? 'var(--primary)' : '#FFFFFF';
      btnMark.style.color = isMark ? '#FFFFFF' : 'var(--text-main)';
      btnMark.style.borderColor = isMark ? 'var(--primary)' : 'var(--border-color)';
    }
    if (btnLedger) {
      btnLedger.className = isMark ? 'btn btn-secondary' : 'btn btn-primary';
      btnLedger.style.backgroundColor = isMark ? '#FFFFFF' : 'var(--primary)';
      btnLedger.style.color = isMark ? 'var(--text-main)' : '#FFFFFF';
      btnLedger.style.borderColor = isMark ? 'var(--border-color)' : 'var(--primary)';
    }
  },

  async initAttendanceMarkSection() {
    const courseSelect = document.getElementById('att-mark-course');
    const dateInput = document.getElementById('att-mark-date');
    if (dateInput && !dateInput.value) {
      dateInput.value = new Date().toISOString().slice(0, 10);
    }
    if (!courseSelect) return;

    const cRes = await fetch('/api/courses');
    const courses = cRes.ok ? await cRes.json() : [];
    const prevVal = courseSelect.value;
    courseSelect.innerHTML = courses.map(c => `<option value="${c.id}">${c.code} - ${c.title}</option>`).join('');
    if (prevVal && courses.some(c => String(c.id) === String(prevVal))) {
      courseSelect.value = prevVal;
    }
    await this.loadAttendanceMarkRoster();
  },

  async loadAttendanceMarkRoster() {
    const courseId = document.getElementById('att-mark-course')?.value;
    const sessionDate = document.getElementById('att-mark-date')?.value || new Date().toISOString().slice(0, 10);
    const container = document.getElementById('att-mark-roster-container');
    const statusBadge = document.getElementById('att-mark-upload-status');
    const uploadBtn = document.getElementById('btn-upload-class-attendance');
    if (!courseId || !container) return;

    try {
      const res = await fetch(`/api/attendance/roster/${courseId}?session_date=${encodeURIComponent(sessionDate)}`);
      if (!res.ok) {
        container.innerHTML = `<p class="text-secondary" style="font-size: 13px;">Unable to load course roster.</p>`;
        return;
      }
      const data = await res.json();
      this.attMarkRoster = data.students || [];
      const alreadyUploaded = Boolean(data.already_uploaded);
      const isTeacher = this.currentUser && this.currentUser.role === 'teacher';

      if (statusBadge) {
        if (alreadyUploaded) {
          statusBadge.className = 'badge badge-warning';
          statusBadge.textContent = isTeacher
            ? `Already Uploaded for ${sessionDate} (HOD Updating Only)`
            : `Uploaded for ${sessionDate} (HOD Can Update)`;
        } else {
          statusBadge.className = 'badge badge-success';
          statusBadge.textContent = `Not Yet Uploaded for ${sessionDate}`;
        }
      }
      if (uploadBtn) {
        const lockedForTeacher = alreadyUploaded && isTeacher;
        uploadBtn.disabled = lockedForTeacher;
        uploadBtn.title = lockedForTeacher ? 'Already uploaded for this date. Only HOD can update uploaded attendance.' : '';
      }
      const topicEl = document.getElementById('att-mark-topic');
      if (topicEl && !topicEl.value) {
        topicEl.placeholder = `e.g. Lecture #${data.next_session_number}: Course Topic`;
      }

      if (this.attMarkRoster.length === 0) {
        container.innerHTML = `<p class="text-secondary" style="font-size: 13px;">No students enrolled in this course.</p>`;
        return;
      }

      container.innerHTML = `
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Roll No</th>
                <th>Student Name</th>
                <th>Current %</th>
                <th>Mark Status</th>
                <th>Remarks</th>
              </tr>
            </thead>
            <tbody>
              ${this.attMarkRoster.map(st => `
                <tr>
                  <td><strong>${this.escapeHtml(st.roll_no)}</strong></td>
                  <td>${this.escapeHtml(st.student_name)}</td>
                  <td><span class="badge ${st.attendance_pct >= 75 ? 'badge-success' : 'badge-error'}">${st.attendance_pct}% (${st.classes_attended}/${st.classes_held})</span></td>
                  <td>
                    <select id="att-mark-status-${st.enrollment_id}" class="form-select att-mark-status-select" style="padding: 5px 8px; font-size: 12.5px;">
                      <option value="Present" selected>Present</option>
                      <option value="Absent">Absent</option>
                      <option value="Late">Late</option>
                      <option value="Excused">Excused</option>
                    </select>
                  </td>
                  <td>
                    <input type="text" id="att-mark-rem-${st.enrollment_id}" class="form-input" style="padding: 5px 8px; font-size: 12px;" placeholder="Optional note...">
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      container.innerHTML = `<p class="text-secondary" style="font-size: 13px;">Error loading roster.</p>`;
    }
  },

  markAllAttendanceStatus(statusVal) {
    document.querySelectorAll('.att-mark-status-select').forEach(sel => {
      sel.value = statusVal;
    });
    this.showToast(`All students set to ${statusVal}`, 'primary');
  },

  async submitMarkedAttendance() {
    const course_id = parseInt(document.getElementById('att-mark-course')?.value, 10);
    const session_date = document.getElementById('att-mark-date')?.value || new Date().toISOString().slice(0, 10);
    const topic = (document.getElementById('att-mark-topic')?.value || '').trim() || 'Lecture Session';
    const mode = document.getElementById('att-mark-mode')?.value || 'In-Person';
    const roster = this.attMarkRoster || [];
    if (!course_id || roster.length === 0) {
      this.showToast("No students to mark.", 'warning');
      return;
    }

    const records = roster.map(st => ({
      enrollment_id: st.enrollment_id,
      status: document.getElementById(`att-mark-status-${st.enrollment_id}`)?.value || 'Present',
      remarks: document.getElementById(`att-mark-rem-${st.enrollment_id}`)?.value || ''
    }));

    try {
      const res = await fetch('/api/attendance/mark-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id, session_date, topic, mode, records })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        const topicEl = document.getElementById('att-mark-topic');
        if (topicEl) topicEl.value = '';
        await this.loadAttendance();
      } else {
        this.showToast(data.detail || "Failed to upload attendance", 'error');
      }
    } catch (err) {
      this.showToast("Network error uploading attendance", 'error');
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
      if (!docRes.ok) {
        const errData = await docRes.json().catch(() => ({}));
        docContainer.innerHTML = `<div style="padding:32px;text-align:center;color:var(--danger);">${this.escapeHtml(errData.detail || 'Unable to load admit card document.')}</div>`;
        return;
      }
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
  async loadCourses(forceRefresh = false) {
    let courses = !forceRefresh ? this.clientCacheGet('courses', 120000) : null;
    if (!courses) {
      const res = await fetch('/api/courses');
      courses = await res.json();
      this.clientCacheSet('courses', courses);
    }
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

    container.innerHTML = courses.map(c => {
      const mods = c.modules || [];
      const doneCnt = mods.filter(m => m.is_completed).length;
      const pct = mods.length > 0 ? Math.round((doneCnt / mods.length) * 100) : 0;

      return `
      <div class="card" style="padding: 22px;">
        <div style="display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 16px;">
          <div style="flex: 1; min-width: 260px;">
            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap;">
              <span class="badge badge-accent">${c.code}</span>
              <span class="badge badge-primary">${c.credit_hours} CH</span>
              <span class="text-caption">Semester ${c.semester} • Section ${c.section}</span>
              ${mods.length > 0 ? `<span class="badge ${doneCnt === mods.length ? 'badge-success' : 'badge-warning'}">${doneCnt}/${mods.length} Modules Done (${pct}%)</span>` : ''}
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
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
            <h4 style="font-size: 13.5px; font-weight: 600; margin: 0;">Weekly Learning Modules (Click any module or material to open)</h4>
            <span class="text-caption">${mods.length} Module(s)</span>
          </div>
          <div style="display: flex; flex-direction: column; gap: 10px;">
            ${mods.length > 0 ? mods.map(m => `
              <div class="module-item-card" onclick="app.openModuleModal(${c.id}, ${m.id})">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; flex-wrap: wrap; gap: 8px;">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span class="badge badge-accent" style="font-size: 11px;">Week ${m.week_number}</span>
                    ${m.is_completed ? `<span class="badge badge-success" style="font-size: 10.5px;">Completed</span>` : ''}
                    <strong style="font-size: 13.5px; color: var(--text-main);">${m.title}</strong>
                  </div>
                  <span style="font-size: 11.5px; color: var(--accent); font-weight: 600;">Open Module &rarr;</span>
                </div>
                <p style="font-size: 12px; color: var(--secondary); margin-bottom: 8px;">${m.description || ''}</p>
                <div style="display: flex; flex-direction: column; gap: 6px;">
                  ${m.resources && m.resources.map((res, idx) => `
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 7px 10px; background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 6px; flex-wrap: wrap;" onclick="event.stopPropagation(); app.openModuleResource(${c.id}, ${m.id}, ${idx})">
                      <div style="display: flex; align-items: center; gap: 8px; flex: 1; min-width: 200px; cursor: pointer;">
                        <i data-lucide="${res.type === 'video' ? 'video' : (res.type === 'code' ? 'code-2' : (res.type === 'quiz' ? 'help-circle' : (res.type === 'link' ? 'external-link' : 'file-text')))}" style="width: 15px; height: 15px; color: var(--accent); flex-shrink: 0;"></i>
                        <span style="font-size: 12.5px; font-weight: 500; color: var(--text-main);">${this.escapeHtml(res.title)}</span>
                        ${res.size ? `<span class="text-caption" style="font-size: 11px;">(${this.escapeHtml(res.size)})</span>` : ''}
                      </div>
                      <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
                        <button type="button" class="btn btn-secondary" style="padding: 4px 10px; font-size: 11.5px;" onclick="event.stopPropagation(); app.openModuleResource(${c.id}, ${m.id}, ${idx})">
                          <span>Open</span>
                        </button>
                        <button type="button" class="btn btn-primary" title="Download ${this.escapeHtml(res.file || res.title)}" style="padding: 4px 10px; font-size: 11.5px;" onclick="event.stopPropagation(); app.downloadModuleResource(${m.id}, ${idx}, '${this.escapeHtml(res.file || '')}')">
                          <i data-lucide="download" style="width: 12px; height: 12px;"></i>
                          <span>Download</span>
                        </button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            `).join('') : '<p class="text-secondary" style="font-size: 12.5px;">No modules uploaded yet.</p>'}
          </div>
        </div>
      </div>
    `}).join('');

    lucide.createIcons();
  },

  async loadGrades() {
    const res = await fetch('/api/courses');
    const courses = await res.json();
    this.gradesCoursesCache = courses;
    const tbody = document.getElementById('grades-table-body');

    tbody.innerHTML = courses.map(c => {
      const mid = c.midterm_marks !== undefined && c.midterm_marks !== null ? Number(c.midterm_marks).toFixed(1) : (c.total_marks ? (c.total_marks * 0.28).toFixed(1) : '22.0');
      const sess = c.sessional_marks !== undefined && c.sessional_marks !== null ? Number(c.sessional_marks).toFixed(1) : (c.total_marks ? (c.total_marks * 0.25).toFixed(1) : '21.5');
      const fin = c.final_marks !== undefined && c.final_marks !== null ? Number(c.final_marks).toFixed(1) : (c.total_marks ? (c.total_marks * 0.47).toFixed(1) : '40.0');
      return `
      <tr style="cursor: pointer;" onclick="app.openGradeDetailModal(${c.id})" title="Click to inspect full assessment breakdown">
        <td><strong style="color: var(--accent);">${c.code}</strong> - ${c.title} <span class="text-caption" style="color:var(--accent);">&rarr;</span></td>
        <td><span class="badge ${(c.attendance_pct || 0) >= 75 ? 'badge-success' : 'badge-error'}">${c.attendance_pct}%</span></td>
        <td>${mid}</td>
        <td>${sess}</td>
        <td>${fin}</td>
        <td><strong style="color: var(--primary); font-size: 14px;">${c.total_marks || '85.0'}</strong></td>
        <td><span class="badge badge-primary">${c.grade || 'A'}</span></td>
        <td><span class="badge badge-success">Passed</span></td>
      </tr>
    `}).join('');

    const assgtRes = await fetch('/api/assignments');
    const assignments = await assgtRes.json();
    this.assignments = assignments;
    const feedbackContainer = document.getElementById('grades-feedback-list');

    const gradedList = assignments.filter(a => a.submission_status === 'Graded');
    feedbackContainer.innerHTML = gradedList.length === 0 ? 
      `<p class="text-secondary" style="font-size: 13px;">No graded feedback recorded yet.</p>` :
      gradedList.map(g => `
        <div class="card clickable-card" style="padding: 14px; background: #FAFCFE;" onclick="app.openStudentSubmissionModal(${g.id})">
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
    let days = this.clientCacheGet('timetable', 180000);
    if (!days) {
      const res = await fetch('/api/timetable');
      days = await res.json();
      this.clientCacheSet('timetable', days);
    }
    this.timetableCache = days;

    const container = document.getElementById('timetable-schedule-container');
    container.innerHTML = days.map((d, dIdx) => `
      <div class="card" style="padding: 16px;">
        <h3 style="font-size: 14px; color: var(--primary); margin-bottom: 10px;">${d.day}</h3>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 10px;">
          ${d.slots.map((s, sIdx) => `
            <div class="interactive-row" style="background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; cursor: pointer;" onclick="app.openTimetableSlotModal(${dIdx}, ${sIdx})">
              <div style="display: flex; align-items: center; justify-content: space-between;">
                <span class="badge badge-primary" style="font-size: 10.5px;">${s.time}</span>
                <span class="badge badge-accent" style="font-size: 10px;">${s.type || 'Lecture'}</span>
              </div>
              <strong style="font-size: 13px; display: block; margin-top: 6px;">${s.code}: ${s.course}</strong>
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
    const container = document.getElementById('transcript-container');
    if (!container) return;
    try {
      const res = await fetch('/api/student/transcript');
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        container.innerHTML = `<div style="padding:32px;text-align:center;color:var(--danger);">${this.escapeHtml(errData.detail || 'Failed to load official transcript.')}</div>`;
        return;
      }
      const trans = await res.json();
      const degreeTitle = trans.degree_title || trans.department || 'BS Intelligent Systems';
      const completedCredits = trans.completed_credits ?? trans.total_credits ?? 0;
      const issueDate = trans.issue_date || new Date().toISOString().slice(0, 10);
      const records = Array.isArray(trans.records) ? trans.records : [];

      container.innerHTML = `
      <div class="doc-header">
        <div style="font-size: 20px; font-weight: bold; color: #1E293B; letter-spacing: 1px;">SLATE</div>
        <div style="font-size: 13px; font-weight: 600; color: #475569;">OFFICE OF THE REGISTRAR</div>
        <div style="font-size: 16px; font-weight: bold; margin-top: 8px; text-decoration: underline;">OFFICIAL ACADEMIC TRANSCRIPT</div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 20px; font-size: 12.5px;">
        <div>
          <div><strong>Student Name:</strong> ${this.escapeHtml(trans.full_name)}</div>
          <div><strong>Roll Number:</strong> ${this.escapeHtml(trans.identifier)}</div>
          <div><strong>Program:</strong> ${this.escapeHtml(degreeTitle)}</div>
        </div>
        <div>
          <div><strong>Cumulative GPA (CGPA):</strong> <strong style="font-size: 15px; color: #2563EB;">${Number(trans.cgpa ?? 0).toFixed(2)} / 4.00</strong></div>
          <div><strong>Total Credits Completed:</strong> ${completedCredits} CH</div>
          <div><strong>Issue Date:</strong> ${this.escapeHtml(issueDate)}</div>
        </div>
      </div>

      ${records.map(sem => `
        <div style="margin-bottom: 14px;">
          <div style="display: flex; justify-content: space-between; background: #E2E8F0; padding: 5px 8px; font-weight: bold; font-size: 12px;">
            <span>${this.escapeHtml(sem.semester_name || sem.semester || 'Current Semester')}</span>
            <span>SGPA: ${Number(sem.gpa ?? 0).toFixed(2)}</span>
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
              ${(sem.courses || []).map(c => `
                <tr>
                  <td><strong>${this.escapeHtml(c.code)}</strong></td>
                  <td>${this.escapeHtml(c.title)}</td>
                  <td>${c.credits ?? 3}</td>
                  <td><strong>${this.escapeHtml(c.grade || '—')}</strong></td>
                  <td>${Number(c.points ?? 0).toFixed(1)}</td>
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
    } catch (err) {
      container.innerHTML = `<div style="padding:32px;text-align:center;color:var(--danger);">Failed to render official transcript.</div>`;
    }
  },

  async loadFees() {
    const res = await fetch('/api/student/fee-voucher');
    const fee = await res.json();

    document.getElementById('fee-summary-amount').textContent = `PKR ${fee.total_amount.toLocaleString()}`;
    document.getElementById('fee-summary-challan').textContent = fee.challan_no;
    
    const badge = document.getElementById('fee-summary-status-badge');
    badge.textContent = fee.status.toUpperCase();
    badge.className = `badge ${fee.status === 'Paid' ? 'badge-success' : 'badge-error'}`;

    const payBtn = document.getElementById('btn-pay-fee-demo');
    if (payBtn) {
      payBtn.style.display = fee.status === 'Paid' ? 'none' : 'inline-flex';
    }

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
      <div class="card clickable-card" style="padding: 16px; background: #FAFCFE;" onclick="app.openComplaintDetail(${c.id})">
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
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px;">
          <button class="btn btn-secondary" style="padding: 4px 10px; font-size: 12px;" onclick="event.stopPropagation(); app.openComplaintDetail(${c.id})">
            Case Details
          </button>
          ${isHod ? `
            <button class="btn btn-primary" style="padding: 5px 12px; font-size: 12px;" onclick="event.stopPropagation(); app.openHODResolveById(${c.id})">
              Review / Respond
            </button>
          ` : ''}
        </div>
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
    this.facultyListCache = teachers;

    try {
      const cRes = await fetch('/api/consultations');
      if (cRes.ok) {
        this.consultationsCache = await cRes.json();
      }
    } catch (e) {
      this.consultationsCache = [];
    }

    const banner = document.getElementById('faculty-consultations-banner');
    if (banner) {
      if (this.consultationsCache && this.consultationsCache.length > 0) {
        banner.innerHTML = `
          <div class="card no-lift" style="padding: 12px 16px; background: #EFF6FF; border-left: 4px solid var(--accent);">
            <div style="font-size: 12.5px; font-weight: 600; color: var(--primary); margin-bottom: 6px;">
              Upcoming Booked Consultations (${this.consultationsCache.length})
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 8px;">
              ${this.consultationsCache.map(fc => `
                <span class="badge badge-primary" style="background: white; border: 1px solid #BFDBFE; padding: 5px 10px;">
                  <strong>${fc.faculty_name}</strong> &bull; ${fc.slot_date} (${fc.slot_time}) &bull; ${fc.topic}
                </span>
              `).join('')}
            </div>
          </div>
        `;
      } else {
        banner.innerHTML = '';
      }
    }

    this.filterFacultyGrid();
  },

  filterFacultyGrid() {
    const q = (document.getElementById('faculty-search-input')?.value || '').trim().toLowerCase();
    const teachers = (this.facultyListCache || []).filter(t => {
      if (!q) return true;
      return `${t.full_name} ${t.department} ${t.bio || ''} ${(t.courses || []).map(c => c.code + ' ' + c.title).join(' ')}`.toLowerCase().includes(q);
    });
    const container = document.getElementById('faculty-grid-container');
    if (!container) return;

    container.innerHTML = teachers.map(t => `
      <div class="card clickable-card" style="padding: 16px;" onclick="app.openFacultyDetailModal(${t.id})">
        <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;">
          <div>
            <h4 style="font-size: 14.5px; margin: 0 0 4px; color: var(--primary);">${t.full_name}</h4>
            <div class="text-caption" style="margin-bottom: 8px;">${t.role === 'hod' ? 'Head of Department' : 'Faculty Member'} • ${t.department}</div>
          </div>
          <span class="badge badge-accent" style="font-size: 10.5px;">${(t.courses || []).length} Courses</span>
        </div>
        <p style="font-size: 12px; color: var(--secondary); margin-bottom: 10px;">${t.bio || 'Faculty researcher in Computer Science & Artificial Intelligence.'}</p>
        <div style="background: #F8FAFC; border: 1px solid var(--border-color); border-radius: 6px; padding: 8px; font-size: 11.5px; display: flex; flex-direction: column; gap: 3px; margin-bottom: 10px;">
          <div><strong>Email:</strong> ${t.email}</div>
          <div><strong>Cabin:</strong> ${t.office_room || 'Room 304'}</div>
          <div><strong>Consultation:</strong> ${t.office_hours || 'Mon & Wed 2-4 PM'}</div>
        </div>
        <div style="display: flex; justify-content: flex-end;">
          <button type="button" class="btn btn-secondary" style="padding: 5px 10px; font-size: 11.5px;" onclick="event.stopPropagation(); app.openFacultyDetailModal(${t.id})">
            View Profile &amp; Book Slot &rarr;
          </button>
        </div>
      </div>
    `).join('');

    lucide.createIcons();
  },

  async loadAnnouncements() {
    const res = await fetch('/api/announcements');
    const announcements = await res.json();
    this.announcementsCache = announcements;

    const fullList = document.getElementById('announcements-full-list');
    if (fullList) {
      fullList.innerHTML = announcements.map(an => `
        <div class="card clickable-card" style="padding: 16px; border-left: 4px solid ${an.author_role === 'cr' ? 'var(--warning)' : 'var(--accent)'};" onclick="app.openAnnouncementDetail(${an.id}, false)">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="badge ${an.author_role === 'cr' ? 'badge-warning' : 'badge-primary'}">${an.author_role.toUpperCase()}</span>
              <strong style="font-size: 14px;">${an.title}</strong>
            </div>
            <span class="text-caption">${an.created_at.substring(0, 10)}</span>
          </div>
          <p style="font-size: 13px; line-height: 1.45; white-space: pre-line; margin-bottom: 6px;">${an.content}</p>
          <div style="display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: var(--secondary);">
            <span>Author: <strong>${an.author_name}</strong></span>
            <span style="color: var(--accent); font-weight: 600;">Open Notice &rarr;</span>
          </div>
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
    const courseSelect = document.getElementById('cr-course-filter');
    const secSelect = document.getElementById('cr-section-filter');
    const countBadge = document.getElementById('cr-student-count-badge');

    // Populate subject filter options once if empty
    if (courseSelect && courseSelect.options.length <= 1) {
      let courses = this.courses || [];
      if (!courses.length) {
        try {
          const cRes = await fetch('/api/courses');
          if (cRes.ok) courses = await cRes.json();
        } catch (e) {}
      }
      const role = this.currentUser?.role;
      const defaultLabel = role === 'teacher' ? 'All My Subjects' : 'All Subjects (Department)';
      courseSelect.innerHTML = `<option value="">${defaultLabel}</option>` +
        courses.map(c => `<option value="${c.id}">${this.escapeHtml(c.code)} — ${this.escapeHtml(c.title)} (Sem ${c.semester})</option>`).join('');
    }

    const params = new URLSearchParams();
    if (courseSelect && courseSelect.value) params.set('course_id', courseSelect.value);
    if (secSelect && secSelect.value && secSelect.value !== 'All') params.set('section', secSelect.value);

    const qs = params.toString();
    const res = await fetch(`/api/sections/students${qs ? '?' + qs : ''}`);
    const students = res.ok ? await res.json() : [];

    if (countBadge) {
      countBadge.textContent = `${students.length} Student${students.length === 1 ? '' : 's'}`;
    }

    const tbody = document.getElementById('cr-management-table-body');
    if (!students.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--secondary);">No enrolled students found for the selected subject/section.</td></tr>`;
      return;
    }

    const grouped = {};
    students.forEach(st => {
      const secKey = (st.section || 'Unassigned').toString().trim().toUpperCase() || 'UNASSIGNED';
      if (!grouped[secKey]) grouped[secKey] = [];
      grouped[secKey].push(st);
    });

    const sectionKeys = Object.keys(grouped).sort((a, b) => a.localeCompare(b));
    tbody.innerHTML = sectionKeys.map(secKey => {
      const groupList = grouped[secKey];
      const crCount = groupList.filter(s => s.is_cr).length;
      const headerRow = `
        <tr style="background:#F1F5F9;border-top:2px solid #CBD5E1;border-bottom:1px solid #CBD5E1;">
          <td colspan="7" style="padding:10px 14px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
              <div style="display:flex;align-items:center;gap:10px;">
                <span style="font-weight:700;font-size:13.5px;color:#0F172A;">Section ${this.escapeHtml(secKey)}</span>
                <span class="badge badge-primary">${groupList.length} Student${groupList.length === 1 ? '' : 's'}</span>
                ${crCount ? `<span class="badge badge-warning">${crCount} CR</span>` : ''}
              </div>
              <span style="font-size:12px;color:var(--secondary);">Semester ${groupList[0]?.semester || '-'}</span>
            </div>
          </td>
        </tr>
      `;
      const studentRows = groupList.map(st => `
        <tr>
          <td><strong>${this.escapeHtml(st.identifier)}</strong></td>
          <td>${this.escapeHtml(st.full_name)}</td>
          <td>${st.course_code ? `<span class="badge badge-primary">${this.escapeHtml(st.course_code)}</span>` : '—'}</td>
          <td><span class="badge badge-secondary">Sec ${this.escapeHtml(st.section || secKey)}</span> <span style="font-size:12px;color:var(--secondary);">Sem ${st.semester || '-'}</span></td>
          <td>${this.escapeHtml(st.email)}</td>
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
      return headerRow + studentRows;
    }).join('');

    if (window.lucide) lucide.createIcons();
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

  async handleChangePassword(e) {
    e.preventDefault();
    const current_password = document.getElementById('profile-current-password').value;
    const new_password = document.getElementById('profile-new-password').value;
    const confirm_password = document.getElementById('profile-confirm-password').value;

    if (new_password !== confirm_password) {
      this.showToast("New password and confirmation do not match.", 'error');
      return;
    }
    if (new_password.trim().length < 4) {
      this.showToast("New password must be at least 4 characters.", 'error');
      return;
    }

    try {
      const res = await fetch('/api/profile/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password, new_password })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message || "Password updated successfully.", 'success');
        document.getElementById('profile-password-form').reset();
      } else {
        this.showToast(data.detail || "Failed to update password.", 'error');
      }
    } catch (err) {
      this.showToast("Failed to update password.", 'error');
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
    const fileInput = document.getElementById('module-resource-upload');
    const uploadedFile = fileInput && fileInput.files && fileInput.files[0];

    try {
      let res;
      if (uploadedFile) {
        const fd = new FormData();
        fd.append('week_number', week_number);
        fd.append('title', title);
        fd.append('description', description);
        fd.append('resource_title', resource_title);
        fd.append('resource_file', uploadedFile.name || resource_file);
        fd.append('file', uploadedFile);
        res = await fetch(`/api/courses/${course_id}/modules/upload`, { method: 'POST', body: fd });
      } else {
        res = await fetch(`/api/courses/${course_id}/modules`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ course_id, week_number, title, description, resource_title, resource_file })
        });
      }
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-add-module');
        document.getElementById('add-module-form').reset();
        this.clientCacheClear();
        await this.loadCourses(true);
      } else {
        this.showToast(data.detail || "Failed to upload module", 'error');
      }
    } catch (err) {
      this.showToast("Failed to upload module", 'error');
    }
  },

  // -------------------------------------------------------------
  // 9. INTERACTIVE MODALS, DETAIL VIEWS & NEW WINDOWS (UPDATE 4)
  // -------------------------------------------------------------

  openPrintWindow(elementId, docTitle = 'Slate Document') {
    const el = document.getElementById(elementId);
    if (!el) return;
    const win = window.open('', '_blank', 'width=980,height=740');
    if (!win) {
      this.showToast("Popup blocked by browser. Please allow popups to open the new window.", "warning");
      return;
    }
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${this.escapeHtml(docTitle)}</title>
  <link rel="stylesheet" href="/static/css/styles.css?v=4">
  <style>
    body { background: #F4F6FA; padding: 24px; }
    .print-toolbar { display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; background:#fff; padding:12px 18px; border:1px solid #E2E8F0; border-radius:10px; }
    @media print { .print-toolbar { display:none !important; } body { background:#fff; padding:0; } }
  </style>
</head>
<body>
  <div class="print-toolbar">
    <div><strong style="color:#1E334A;font-size:15px;">${this.escapeHtml(docTitle)}</strong><div style="font-size:12px;color:#64748B;">Generated by Slate Academic Portal</div></div>
    <div style="display:flex;gap:8px;">
      <button class="btn btn-primary" onclick="window.print()">Print / Save PDF</button>
      <button class="btn btn-secondary" onclick="window.close()">Close Window</button>
    </div>
  </div>
  <div class="official-doc" style="max-width:960px;margin:0 auto;">${el.innerHTML}</div>
</body>
</html>`;
    win.document.open();
    win.document.write(html);
    win.document.close();
  },

  openStandaloneHtmlWindow(title, bodyHtml) {
    const win = window.open('', '_blank', 'width=920,height=700');
    if (!win) {
      this.showToast("Popup blocked by browser. Please allow popups to open a new window.", "warning");
      return;
    }
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${this.escapeHtml(title)}</title>
  <link rel="stylesheet" href="/static/css/styles.css?v=4">
  <style>
    body { background: #F4F6FA; padding: 28px; }
    .win-shell { max-width: 880px; margin: 0 auto; background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 12px; padding: 24px; box-shadow: 0 10px 24px -6px rgba(15,23,42,0.08); }
    .win-topbar { display: flex; justify-content: space-between; align-items: center; padding-bottom: 14px; margin-bottom: 18px; border-bottom: 1px solid #E2E8F0; }
    @media print { .no-print { display: none !important; } body { background: #fff; padding: 0; } .win-shell { border: none; box-shadow: none; } }
  </style>
</head>
<body>
  <div class="win-shell">
    <div class="win-topbar no-print">
      <div>
        <span class="badge badge-accent">Slate Window</span>
        <h2 style="margin: 6px 0 0; font-size: 18px;">${this.escapeHtml(title)}</h2>
      </div>
      <div style="display: flex; gap: 8px;">
        <button class="btn btn-secondary" onclick="window.print()">Print</button>
        <button class="btn btn-primary" onclick="window.close()">Close Window</button>
      </div>
    </div>
    ${bodyHtml}
  </div>
</body>
</html>`;
    win.document.open();
    win.document.write(html);
    win.document.close();
  },

  // --- Module Content Viewer & Interactive Resource Previewer ---
  openModuleModal(courseId, moduleId) {
    const course = (this.courses || []).find(c => c.id === courseId);
    if (!course) return;
    const mod = (course.modules || []).find(m => m.id === moduleId);
    if (!mod) return;

    this.activeModuleContext = { course, module: mod };

    document.getElementById('mod-view-course-badge').textContent = `${course.code} • ${course.title}`;
    document.getElementById('mod-view-week-badge').textContent = `Week ${mod.week_number}`;
    document.getElementById('mod-view-title').textContent = mod.title;
    document.getElementById('mod-view-desc').textContent = mod.description || 'Weekly curriculum module and learning materials.';

    this.syncModuleCompletionUI(Boolean(mod.is_completed));

    const list = document.getElementById('mod-view-resources-list');
    const resources = mod.resources || [];
    if (resources.length === 0) {
      list.innerHTML = `<p class="text-secondary" style="font-size: 13px;">No resources attached to this module yet.</p>`;
    } else {
      list.innerHTML = resources.map((r, idx) => {
        const iconName = r.type === 'video' ? 'video' : (r.type === 'code' ? 'code-2' : (r.type === 'quiz' ? 'help-circle' : (r.type === 'link' ? 'external-link' : 'file-text')));
        const typeLabel = (r.type || 'doc').toUpperCase();
        return `
          <div class="interactive-row" style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--border-color); border-radius: 8px; background: #FAFCFE; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 12px; flex: 1; min-width: 220px; cursor: pointer;" onclick="app.openModuleResource(${course.id}, ${mod.id}, ${idx})">
              <div style="width: 36px; height: 36px; border-radius: 8px; background: var(--accent-light); color: var(--accent); display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <i data-lucide="${iconName}" style="width: 18px; height: 18px;"></i>
              </div>
              <div>
                <div style="font-weight: 600; font-size: 13.5px; color: var(--text-main);">${this.escapeHtml(r.title)}</div>
                <div class="text-caption">${typeLabel} &bull; ${this.escapeHtml(r.size || 'Interactive')} &bull; ${this.escapeHtml(r.file || '')}</div>
              </div>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button type="button" class="btn btn-accent" style="padding: 5px 12px; font-size: 12px;" onclick="app.openModuleResource(${course.id}, ${mod.id}, ${idx})">
                <i data-lucide="play-circle" style="width: 14px; height: 14px;"></i>
                <span>${r.type === 'video' ? 'Watch' : (r.type === 'quiz' ? 'Take Quiz' : 'Preview')}</span>
              </button>
              <button type="button" class="btn btn-secondary" style="padding: 5px 10px; font-size: 12px;" onclick="app.downloadModuleResource(${mod.id}, ${idx}, '${this.escapeHtml(r.file || '')}')">
                <i data-lucide="download" style="width: 14px; height: 14px;"></i>
                <span>Download</span>
              </button>
            </div>
          </div>
        `;
      }).join('');
    }

    document.getElementById('modal-module-viewer').style.display = 'flex';
    if (window.lucide) lucide.createIcons();
  },

  syncModuleCompletionUI(isCompleted) {
    const statusBadge = document.getElementById('mod-view-status-badge');
    const btn = document.getElementById('mod-view-complete-btn');
    if (statusBadge) statusBadge.style.display = isCompleted ? 'inline-flex' : 'none';
    if (btn) {
      btn.className = isCompleted ? 'btn btn-accent' : 'btn btn-secondary';
      btn.innerHTML = isCompleted
        ? `<i data-lucide="check-circle"></i><span>Completed (Click to Undo)</span>`
        : `<i data-lucide="circle"></i><span>Mark Module Completed</span>`;
    }
    if (window.lucide) lucide.createIcons();
  },

  async toggleActiveModuleComplete() {
    if (!this.activeModuleContext) return;
    const mod = this.activeModuleContext.module;
    try {
      const res = await fetch(`/api/modules/${mod.id}/toggle-complete`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        mod.is_completed = data.is_completed;
        this.syncModuleCompletionUI(data.is_completed);
        this.showToast(data.message, 'success');
        await this.loadCourses();
      }
    } catch (err) {
      this.showToast("Failed to update module progress", "error");
    }
  },

  openModuleInNewWindow() {
    if (!this.activeModuleContext) return;
    const { course, module: mod } = this.activeModuleContext;
    const resHtml = (mod.resources || []).map((r, i) => `
      <div style="border:1px solid #E2E8F0; border-radius:8px; padding:12px; margin-bottom:10px;">
        <strong>${i + 1}. ${this.escapeHtml(r.title)}</strong> <span class="badge badge-primary">${this.escapeHtml((r.type || 'doc').toUpperCase())}</span>
        ${r.content ? `<pre style="margin-top:8px;white-space:pre-wrap;font-size:12.5px;background:#F8FAFC;padding:10px;border-radius:6px;">${this.escapeHtml(r.content)}</pre>` : ''}
        ${r.code ? `<pre style="margin-top:8px;white-space:pre-wrap;font-size:12px;background:#0F172A;color:#E2E8F0;padding:10px;border-radius:6px;">${this.escapeHtml(r.code)}</pre>` : ''}
        ${r.slides ? r.slides.map((sl, si) => `<div style="margin-top:8px;padding:8px;background:#F8FAFC;border-left:3px solid #2563EB;"><strong>Slide ${si + 1}: ${this.escapeHtml(sl.heading)}</strong><ul>${(sl.bullets || []).map(b => `<li>${this.escapeHtml(b)}</li>`).join('')}</ul></div>`).join('') : ''}
      </div>
    `).join('');

    this.openStandaloneHtmlWindow(
      `${course.code} — Week ${mod.week_number}: ${mod.title}`,
      `<p style="color:#526579;margin-bottom:16px;">${this.escapeHtml(mod.description || '')}</p>${resHtml}`
    );
  },

  openModuleResource(courseId, moduleId, resIndex) {
    const course = (this.courses || []).find(c => c.id === courseId);
    const mod = course ? (course.modules || []).find(m => m.id === moduleId) : null;
    if (!mod || !mod.resources || !mod.resources[resIndex]) return;

    const resource = mod.resources[resIndex];
    const hasRemoteFile = Boolean(resource.blob_url || resource.stored_file);
    this.activeResourceContext = {
      course,
      module: mod,
      resource,
      index: resIndex,
      slideIndex: 0,
      videoPlaying: false,
      videoSpeed: '1.0x',
      quizSelections: {},
      previewLoading: hasRemoteFile,
      remotePreview: null
    };
    this._videoElapsedSec = 0;
    if (this._videoTimerInterval) clearInterval(this._videoTimerInterval);

    document.getElementById('res-preview-type-badge').textContent = (resource.type || 'doc').toUpperCase();
    document.getElementById('res-preview-file-badge').textContent = `${course.code} • Week ${mod.week_number} • ${resource.file || ''}`;
    document.getElementById('res-preview-title').textContent = resource.title;

    this.renderResourcePreviewBody();
    document.getElementById('modal-resource-preview').style.display = 'flex';
    if (window.lucide) lucide.createIcons();

    if (hasRemoteFile) {
      fetch(`/api/modules/${moduleId}/resource/${resIndex}/preview`)
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (this.activeResourceContext && this.activeResourceContext.module.id === moduleId && this.activeResourceContext.index === resIndex) {
            this.activeResourceContext.previewLoading = false;
            this.activeResourceContext.remotePreview = data;
            this.renderResourcePreviewBody();
          }
        })
        .catch(() => {
          if (this.activeResourceContext && this.activeResourceContext.module.id === moduleId && this.activeResourceContext.index === resIndex) {
            this.activeResourceContext.previewLoading = false;
            this.renderResourcePreviewBody();
          }
        });
    }
  },

  downloadModuleResource(moduleId, resIndex, suggestedFileName = '') {
    try {
      const token = localStorage.getItem('slate_token') || '';
      const q = token ? `?token=${encodeURIComponent(token)}` : '';
      const url = `/api/modules/${moduleId}/resource/${resIndex}/download${q}`;
      const a = document.createElement('a');
      a.href = url;
      if (suggestedFileName && !suggestedFileName.startsWith('http')) {
        a.setAttribute('download', suggestedFileName);
      } else {
        a.setAttribute('download', `module_${moduleId}_resource_${resIndex}`);
      }
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.showToast(`Downloading ${suggestedFileName || 'module document'}...`, 'success');
    } catch (err) {
      this.showToast("Failed to download document.", 'error');
    }
  },

  downloadActiveResource() {
    if (!this.activeResourceContext) return;
    const { module: mod, index, resource } = this.activeResourceContext;
    this.downloadModuleResource(mod.id, index, resource.file || '');
  },

  renderResourcePreviewBody() {
    const ctx = this.activeResourceContext;
    if (!ctx) return;
    const { resource: r, course, module: mod } = ctx;
    const body = document.getElementById('res-preview-body');
    const token = localStorage.getItem('slate_token') || '';
    const tokenQ = token ? `?token=${encodeURIComponent(token)}` : '';

    if (ctx.previewLoading) {
      body.innerHTML = `<div style="padding:36px;text-align:center;color:var(--secondary);font-size:13.5px;">Loading file content for <strong>${this.escapeHtml(r.file || r.title)}</strong>...</div>`;
      return;
    }

    const rp = ctx.remotePreview;
    if (rp && rp.kind === 'office') {
      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-primary">Live Slide Deck Preview</span>
          <a href="${this.escapeHtml(rp.window_url)}" target="_blank" rel="noopener" class="btn btn-secondary" style="padding:5px 12px;font-size:12px;text-decoration:none;">Open Fullscreen Viewer</a>
        </div>
        <iframe src="${this.escapeHtml(rp.embed_url)}" style="width:100%;height:520px;border:1px solid var(--border-color);border-radius:8px;background:#fff;"></iframe>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }
    if (rp && rp.kind === 'pdf') {
      body.innerHTML = `
        <iframe src="${this.escapeHtml(rp.view_url + tokenQ)}" style="width:100%;height:540px;border:1px solid var(--border-color);border-radius:8px;background:#fff;"></iframe>
      `;
      return;
    }
    if (rp && rp.kind === 'notebook') {
      let codeIdx = 0;
      const cellsHtml = (rp.cells || []).map(c => {
        if (c.type === 'markdown') {
          return `<div style="padding:12px 14px;background:#fff;border:1px solid var(--border-color);border-radius:8px;white-space:pre-wrap;font-size:13px;line-height:1.55;">${this.escapeHtml(c.source || '')}</div>`;
        }
        codeIdx += 1;
        return `
          <div style="border:1px solid var(--border-color);border-radius:8px;overflow:hidden;">
            <div style="background:#F1F5F9;padding:4px 12px;font-size:11px;font-weight:600;color:#475569;">In [${codeIdx}]:</div>
            <pre style="margin:0;padding:12px;background:#0F172A;color:#E2E8F0;font-size:12px;overflow-x:auto;line-height:1.5;">${this.escapeHtml(c.source || '')}</pre>
            ${c.output ? `<pre style="margin:0;padding:10px 12px;background:#F8FAFC;border-top:1px solid var(--border-color);color:#334155;font-size:11.5px;overflow-x:auto;white-space:pre-wrap;">${this.escapeHtml(c.output)}</pre>` : ''}
          </div>
        `;
      }).join('');
      body.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px;max-height:540px;overflow-y:auto;">${cellsHtml || '<div style="padding:16px;color:var(--secondary);">Empty notebook.</div>'}</div>`;
      return;
    }
    if (rp && rp.kind === 'text') {
      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="badge badge-primary">${this.escapeHtml((rp.ext || 'txt').replace('.', '').toUpperCase())} File</span>
          ${rp.truncated ? '<span style="font-size:11.5px;color:var(--secondary);">Preview truncated (download for full file)</span>' : ''}
        </div>
        <div class="code-viewer-box" style="max-height:500px;overflow:auto;">${this.escapeHtml(rp.text || '')}</div>
      `;
      return;
    }

    if (r.type === 'pdf' && r.slides && r.slides.length > 0) {
      const slides = r.slides;
      const idx = Math.max(0, Math.min(slides.length - 1, ctx.slideIndex));
      ctx.slideIndex = idx;
      const slide = slides[idx];
      body.innerHTML = `
        <div class="slide-deck-frame">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:#93C5FD;">
              <span>${this.escapeHtml(course.code)}: ${this.escapeHtml(mod.title)}</span>
              <span>Slide ${idx + 1} of ${slides.length}</span>
            </div>
            <h3 style="color:#FFFFFF;font-size:20px;margin:12px 0 4px;">${this.escapeHtml(slide.heading)}</h3>
            <ul>
              ${(slide.bullets || []).map(b => `<li>${this.escapeHtml(b)}</li>`).join('')}
            </ul>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:20px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.14);">
            <span style="font-size:11.5px;color:#CBD5E1;">Instructor: ${this.escapeHtml(course.teacher_name || 'Faculty')}</span>
            <span style="font-size:11.5px;color:#CBD5E1;">Slate Slide Deck Viewer</span>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;">
          <button type="button" class="btn btn-secondary" ${idx === 0 ? 'disabled' : ''} onclick="app.stepResourceSlide(-1)">&larr; Previous Slide</button>
          <div style="display:flex;gap:6px;">
            ${slides.map((_, si) => `<button type="button" class="btn ${si === idx ? 'btn-accent' : 'btn-secondary'}" style="padding:4px 10px;font-size:12px;" onclick="app.jumpResourceSlide(${si})">${si + 1}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-accent" ${idx === slides.length - 1 ? 'disabled' : ''} onclick="app.stepResourceSlide(1)">Next Slide &rarr;</button>
        </div>
      `;
    } else if (r.type === 'code') {
      const codeStr = r.code || '# No code sample attached';
      body.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="badge badge-primary">${this.escapeHtml((r.language || 'code').toUpperCase())} Source File</span>
          <button type="button" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;" onclick="app.copyActiveCode()">
            <i data-lucide="copy" style="width:13px;height:13px;"></i>
            <span>Copy Code</span>
          </button>
        </div>
        <div class="code-viewer-box">${this.escapeHtml(codeStr)}</div>
      `;
    } else if (r.type === 'video') {
      const mins = Math.floor(this._videoElapsedSec / 60);
      const secs = String(this._videoElapsedSec % 60).padStart(2, '0');
      const chapters = r.chapters || [{ time: '00:00', title: 'Lecture Overview' }];
      body.innerHTML = `
        <div class="video-player-stage">
          <div style="width:64px;height:64px;border-radius:50%;background:${ctx.videoPlaying ? '#16865B' : '#2563EB'};display:flex;align-items:center;justify-content:center;margin:0 auto 12px;cursor:pointer;" onclick="app.toggleVideoPlayback()">
            <i data-lucide="${ctx.videoPlaying ? 'pause' : 'play'}" style="width:28px;height:28px;color:#fff;"></i>
          </div>
          <div style="font-size:15px;font-weight:600;">${this.escapeHtml(r.title)}</div>
          <div style="font-size:12px;color:#94A3B8;margin-top:4px;">
            ${ctx.videoPlaying ? 'Playing Lecture Recording...' : 'Paused — Click Play to stream'} &bull; <span id="video-time-label">${String(mins).padStart(2, '0')}:${secs}</span> / ${this.escapeHtml(r.duration || '42:00')} &bull; Speed: ${ctx.videoSpeed}
          </div>
          <div style="display:flex;justify-content:center;gap:8px;margin-top:14px;flex-wrap:wrap;">
            <button type="button" class="btn btn-accent" style="padding:6px 14px;font-size:12px;" onclick="app.toggleVideoPlayback()">
              ${ctx.videoPlaying ? 'Pause Stream' : 'Play Lecture'}
            </button>
            ${['1.0x', '1.25x', '1.5x', '2.0x'].map(sp => `
              <button type="button" class="btn ${ctx.videoSpeed === sp ? 'btn-primary' : 'btn-secondary'}" style="padding:5px 10px;font-size:11.5px;" onclick="app.setVideoSpeed('${sp}')">${sp}</button>
            `).join('')}
          </div>
        </div>
        <div style="margin-top:14px;">
          <div style="font-size:12.5px;font-weight:600;margin-bottom:8px;">Interactive Lecture Chapters (Click to Jump)</div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${chapters.map(ch => `
              <div class="interactive-row" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;" onclick="app.jumpVideoChapter('${this.escapeHtml(ch.time)}')">
                <span style="font-size:12.5px;font-weight:500;">${this.escapeHtml(ch.title)}</span>
                <span class="badge badge-accent">${this.escapeHtml(ch.time)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    } else if (r.type === 'quiz' && r.questions) {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:14px;">
          ${r.questions.map((q, qi) => `
            <div style="border:1px solid var(--border-color);border-radius:8px;padding:12px 14px;background:#FAFCFE;">
              <div style="font-weight:600;font-size:13.5px;margin-bottom:8px;">Q${qi + 1}. ${this.escapeHtml(q.q)}</div>
              <div>
                ${(q.options || []).map((opt, oi) => {
                  const chosen = ctx.quizSelections[qi] === oi;
                  let cls = 'quiz-option-btn';
                  if (ctx.quizChecked) {
                    if (oi === q.answer) cls += ' correct';
                    else if (chosen) cls += ' wrong';
                  } else if (chosen) {
                    cls += ' selected';
                  }
                  return `<button type="button" class="${cls}" onclick="app.selectQuizOption(${qi}, ${oi})">${this.escapeHtml(opt)}</button>`;
                }).join('')}
              </div>
              ${ctx.quizChecked ? `<div style="font-size:12px;color:var(--secondary);margin-top:6px;"><strong>Explanation:</strong> ${this.escapeHtml(q.explain || '')}</div>` : ''}
            </div>
          `).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;">
          <div id="quiz-score-banner" style="font-size:13px;font-weight:600;color:var(--primary);">
            ${ctx.quizChecked ? `Score: ${r.questions.filter((q, qi) => ctx.quizSelections[qi] === q.answer).length} / ${r.questions.length}` : 'Select answers and check score'}
          </div>
          <button type="button" class="btn btn-accent" onclick="app.checkQuizAnswers()">Check Answers</button>
        </div>
      `;
    } else if (r.type === 'link') {
      body.innerHTML = `
        <div style="text-align:center;padding:28px 16px;background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;">
          <i data-lucide="globe" style="width:42px;height:42px;color:var(--accent);margin-bottom:10px;"></i>
          <h4 style="margin-bottom:6px;">${this.escapeHtml(r.title)}</h4>
          <p style="font-size:12.5px;color:var(--secondary);margin-bottom:16px;">External Interactive Web Resource: <code>${this.escapeHtml(r.file)}</code></p>
          <button type="button" class="btn btn-accent" onclick="window.open('${this.escapeHtml(r.file)}', '_blank', 'noopener')">
            <i data-lucide="external-link"></i>
            <span>Launch Tool in New Window</span>
          </button>
        </div>
      `;
    } else {
      const textContent = r.content || mod.description || 'No preview content available.';
      body.innerHTML = `
        <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:16px;white-space:pre-wrap;font-size:13px;line-height:1.6;">${this.escapeHtml(textContent)}</div>
      `;
    }
    if (window.lucide) lucide.createIcons();
  },

  stepResourceSlide(delta) {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.slideIndex += delta;
    this.renderResourcePreviewBody();
  },

  jumpResourceSlide(idx) {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.slideIndex = idx;
    this.renderResourcePreviewBody();
  },

  copyActiveCode() {
    const code = this.activeResourceContext?.resource?.code || '';
    if (navigator.clipboard && code) {
      navigator.clipboard.writeText(code).then(() => this.showToast("Code copied to clipboard!", "success"));
    } else {
      this.showToast("Code ready in viewer", "primary");
    }
  },

  toggleVideoPlayback() {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.videoPlaying = !this.activeResourceContext.videoPlaying;
    if (this._videoTimerInterval) clearInterval(this._videoTimerInterval);
    if (this.activeResourceContext.videoPlaying) {
      this._videoTimerInterval = setInterval(() => {
        this._videoElapsedSec += 1;
        const lbl = document.getElementById('video-time-label');
        if (lbl) {
          const m = String(Math.floor(this._videoElapsedSec / 60)).padStart(2, '0');
          const s = String(this._videoElapsedSec % 60).padStart(2, '0');
          lbl.textContent = `${m}:${s}`;
        }
      }, 1000);
    }
    this.renderResourcePreviewBody();
  },

  setVideoSpeed(sp) {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.videoSpeed = sp;
    this.renderResourcePreviewBody();
  },

  jumpVideoChapter(timeStr) {
    const parts = (timeStr || '0:0').split(':').map(Number);
    if (parts.length === 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
      this._videoElapsedSec = parts[0] * 60 + parts[1];
    }
    if (this.activeResourceContext) {
      this.activeResourceContext.videoPlaying = true;
    }
    this.showToast(`Jumped to chapter at ${timeStr}`, 'primary');
    this.renderResourcePreviewBody();
  },

  selectQuizOption(qIdx, optIdx) {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.quizSelections[qIdx] = optIdx;
    this.activeResourceContext.quizChecked = false;
    this.renderResourcePreviewBody();
  },

  checkQuizAnswers() {
    if (!this.activeResourceContext) return;
    this.activeResourceContext.quizChecked = true;
    this.renderResourcePreviewBody();
  },

  openCurrentResourceNewWindow() {
    const ctx = this.activeResourceContext;
    if (!ctx) return;
    const { resource: r, course, module: mod, index } = ctx;
    if (r.type === 'link' && r.file && r.file.startsWith('http')) {
      window.open(r.file, '_blank', 'noopener');
      return;
    }
    if (r.blob_url || r.stored_file) {
      if (ctx.remotePreview && ctx.remotePreview.window_url) {
        window.open(ctx.remotePreview.window_url, '_blank', 'noopener');
        return;
      }
      const token = localStorage.getItem('slate_token') || '';
      const tokenQ = token ? `?token=${encodeURIComponent(token)}` : '';
      window.open(`/api/modules/${mod.id}/resource/${index}/view${tokenQ}`, '_blank', 'noopener');
      return;
    }
    const contentEl = document.getElementById('res-preview-body');
    this.openStandaloneHtmlWindow(
      `${course.code} • ${r.title}`,
      `<div style="margin-bottom:12px;color:#526579;font-size:13px;">${this.escapeHtml(course.title)} &bull; Week ${mod.week_number}: ${this.escapeHtml(mod.title)}</div>` +
      (r.slides ? r.slides.map((sl, si) => `<div style="margin-bottom:14px;padding:14px;background:#F8FAFC;border-left:4px solid #2563EB;border-radius:6px;"><strong>Slide ${si + 1}: ${this.escapeHtml(sl.heading)}</strong><ul style="margin:8px 0 0 18px;">${(sl.bullets || []).map(b => `<li>${this.escapeHtml(b)}</li>`).join('')}</ul></div>`).join('')
        : (contentEl ? contentEl.innerHTML : ''))
    );
  },

  // --- Attendance Detailed View & Session Logs ---
  async openAttendanceDetail(enrollmentId) {
    try {
      const res = await fetch(`/api/attendance/${enrollmentId}/details`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        this.showToast(err.detail || "Unable to load attendance logs", "error");
        return;
      }
      const data = await res.json();
      this.activeAttendanceDetail = data;
      this.attendanceFilter = 'All';

      this.renderAttendanceDetailModal();
      document.getElementById('modal-attendance-detail').style.display = 'flex';
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      this.showToast("Failed to load detailed attendance log", "error");
    }
  },

  renderAttendanceDetailModal() {
    const d = this.activeAttendanceDetail;
    if (!d) return;

    const ok = d.attendance_pct >= 75;
    document.getElementById('att-detail-code').textContent = d.course_code;
    const stBadge = document.getElementById('att-detail-status-badge');
    stBadge.textContent = ok ? `Eligible (${d.attendance_pct}%)` : `Short Attendance (${d.attendance_pct}%)`;
    stBadge.className = `badge ${ok ? 'badge-success' : 'badge-error'}`;
    document.getElementById('att-detail-title').textContent = `${d.course_title} — Detailed Attendance Log`;
    document.getElementById('att-detail-meta').textContent = `Student: ${d.student_name} (${d.roll_no}) • Instructor: ${d.teacher_name || 'Faculty'} • ${d.credit_hours} CH`;

    const bd = d.breakdown || { present: 0, late: 0, absent: 0, excused: 0, total_sessions: d.classes_held };
    document.getElementById('att-detail-kpis').innerHTML = `
      <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:10px;">
        <div class="text-caption">Attended / Held</div>
        <strong style="font-size:17px;">${d.classes_attended} / ${d.classes_held}</strong>
      </div>
      <div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;padding:10px;">
        <div class="text-caption">Present / Late</div>
        <strong style="font-size:17px;color:var(--success);">${bd.present} Present${bd.late ? ` (${bd.late} Late)` : ''}</strong>
      </div>
      <div style="background:#FEF2F2;border:1px solid #FECACA;border-radius:8px;padding:10px;">
        <div class="text-caption">Absences</div>
        <strong style="font-size:17px;color:var(--error);">${bd.absent} Absent</strong>
      </div>
      <div style="background:${ok ? '#F0FDF4' : '#FEF2F2'};border:1px solid ${ok ? '#BBF7D0' : '#FECACA'};border-radius:8px;padding:10px;">
        <div class="text-caption">Exam Threshold (75%)</div>
        <strong style="font-size:17px;color:${ok ? 'var(--success)' : 'var(--error)'};">${d.attendance_pct}%</strong>
      </div>
    `;

    // Attendance buffer or recovery message + What-If slider
    const held = d.classes_held || 1;
    const att = d.classes_attended || 0;
    let adviceMsg = '';
    if (ok) {
      const canMiss = Math.max(0, Math.floor((att / 0.75) - held));
      adviceMsg = canMiss > 0
        ? `Safe buffer: You can miss up to <strong>${canMiss}</strong> upcoming lecture(s) and stay at or above 75%.`
        : `On boundary: Attend the next lecture to keep your 75% Admit Card eligibility intact.`;
    } else {
      const needConsecutive = Math.max(1, Math.ceil((0.75 * held - att) / 0.25));
      adviceMsg = `Shortfall alert: Attend the next <strong>${needConsecutive}</strong> consecutive class(es) without absence to reach 75%.`;
    }

    document.getElementById('att-detail-simulator').innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <div style="font-size:12.5px;color:var(--text-main);">${adviceMsg}</div>
        <span class="badge badge-primary">What-If Simulator</span>
      </div>
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
        <label for="att-sim-slider" style="font-size:12px;font-weight:600;color:var(--secondary);">If attending next <span id="att-sim-n">3</span> class(es):</label>
        <input id="att-sim-slider" type="range" min="0" max="15" value="3" style="flex:1;min-width:160px;" oninput="app.updateAttendanceSimulator(this.value)">
        <span id="att-sim-result" class="badge badge-accent">Projected: --%</span>
      </div>
    `;
    this.updateAttendanceSimulator(3);

    // Teacher/HOD new session box
    const addBox = document.getElementById('att-detail-add-session-box');
    if (addBox) {
      addBox.style.display = d.can_mark ? 'block' : 'none';
      const dateInput = document.getElementById('att-new-date');
      if (dateInput && !dateInput.value) {
        dateInput.value = new Date().toISOString().slice(0, 10);
      }
    }

    const petBtn = document.getElementById('att-detail-petition-btn');
    if (petBtn) {
      const isStudent = ['student', 'cr'].includes(this.currentUser?.role);
      petBtn.style.display = (isStudent && !ok) ? 'inline-flex' : 'none';
    }

    this.renderAttendanceLogsTable();
  },

  updateAttendanceSimulator(nextAttendedStr) {
    const d = this.activeAttendanceDetail;
    if (!d) return;
    const nextN = parseInt(nextAttendedStr, 10) || 0;
    const projHeld = (d.classes_held || 0) + nextN;
    const projAtt = (d.classes_attended || 0) + nextN;
    const projPct = projHeld > 0 ? Math.round((projAtt / projHeld) * 100) : 0;
    const nEl = document.getElementById('att-sim-n');
    const rEl = document.getElementById('att-sim-result');
    if (nEl) nEl.textContent = nextN;
    if (rEl) {
      rEl.textContent = `Projected: ${projPct}% (${projAtt}/${projHeld}) — ${projPct >= 75 ? 'Eligible' : 'Below 75%'}`;
      rEl.className = `badge ${projPct >= 75 ? 'badge-success' : 'badge-warning'}`;
    }
  },

  filterAttendanceLogs(filterStatus, btnEl) {
    this.attendanceFilter = filterStatus;
    const btns = document.querySelectorAll('#att-log-filters button');
    btns.forEach(b => { b.className = 'btn btn-secondary'; });
    if (btnEl) btnEl.className = 'btn btn-accent';
    this.renderAttendanceLogsTable();
  },

  renderAttendanceLogsTable() {
    const d = this.activeAttendanceDetail;
    if (!d) return;
    const filter = this.attendanceFilter || 'All';
    const logs = (d.logs || []).filter(l => filter === 'All' || l.status === filter);
    const lbl = document.getElementById('att-log-count-label');
    if (lbl) lbl.textContent = `Showing ${logs.length} of ${(d.logs || []).length} recorded sessions`;

    const tableWrap = document.getElementById('att-detail-logs-table');
    if (logs.length === 0) {
      tableWrap.innerHTML = `<p class="text-secondary" style="padding:16px;font-size:13px;">No lecture sessions match the selected filter.</p>`;
      return;
    }

    tableWrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Date</th>
            <th>Lecture Topic</th>
            <th>Mode</th>
            <th>Status</th>
            <th>Remarks</th>
          </tr>
        </thead>
        <tbody>
          ${logs.map(l => {
            const badgeCls = l.status === 'Present' ? 'badge-success' : (l.status === 'Absent' ? 'badge-error' : (l.status === 'Late' ? 'badge-warning' : 'badge-accent'));
            const statusControl = d.can_edit
              ? `<div style="display:flex;gap:4px;flex-wrap:wrap;">
                  ${['Present', 'Absent', 'Late', 'Excused'].map(st => `
                    <button type="button" class="status-pill-btn ${l.status === st ? 'active-' + st.toLowerCase() : ''}" onclick="app.toggleAttendanceLogStatus(${l.id}, '${st}')">${st}</button>
                  `).join('')}
                 </div>`
              : `<span class="badge ${badgeCls}">${l.status}</span>`;

            return `
              <tr>
                <td><strong>Lec ${l.session_number}</strong></td>
                <td>${this.escapeHtml(l.session_date)}</td>
                <td>${this.escapeHtml(l.topic)}</td>
                <td><span class="badge badge-primary" style="font-size:10.5px;">${this.escapeHtml(l.mode || 'In-Person')}</span></td>
                <td>${statusControl}</td>
                <td><span class="text-caption">${this.escapeHtml(l.remarks || '-')}</span></td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  },

  async toggleAttendanceLogStatus(logId, newStatus) {
    const d = this.activeAttendanceDetail;
    if (!d) return;
    try {
      const res = await fetch(`/api/attendance/${d.id}/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ log_id: logId, status: newStatus })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.openAttendanceDetail(d.id);
        await this.loadAttendance();
      } else {
        this.showToast(data.detail || "Could not update session", "error");
      }
    } catch (err) {
      this.showToast("Failed to update session log", "error");
    }
  },

  async handleAddAttendanceSession(e) {
    e.preventDefault();
    const d = this.activeAttendanceDetail;
    if (!d) return;
    const session_date = document.getElementById('att-new-date').value;
    const topic = document.getElementById('att-new-topic').value;
    const mode = document.getElementById('att-new-mode').value;
    const status = document.getElementById('att-new-status').value;

    try {
      const res = await fetch(`/api/attendance/${d.id}/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_date, topic, mode, status })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        document.getElementById('att-new-topic').value = '';
        await this.openAttendanceDetail(d.id);
        await this.loadAttendance();
      } else {
        this.showToast(data.detail || "Could not add session", "error");
      }
    } catch (err) {
      this.showToast("Failed to record attendance session", "error");
    }
  },

  openAttendanceReportWindow() {
    const d = this.activeAttendanceDetail;
    if (!d) return;
    const tableHtml = document.getElementById('att-detail-logs-table')?.innerHTML || '';
    this.openStandaloneHtmlWindow(
      `Attendance Report — ${d.course_code} (${d.roll_no})`,
      `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;padding:12px;background:#F8FAFC;border:1px solid #CBD5E1;border-radius:6px;font-size:13px;">
          <div><strong>Student:</strong> ${this.escapeHtml(d.student_name)} (${this.escapeHtml(d.roll_no)})</div>
          <div><strong>Course:</strong> ${this.escapeHtml(d.course_code)} - ${this.escapeHtml(d.course_title)}</div>
          <div><strong>Attendance Ratio:</strong> ${d.classes_attended} / ${d.classes_held} (${d.attendance_pct}%)</div>
          <div><strong>Admit Card Status:</strong> ${d.attendance_pct >= 75 ? 'ELIGIBLE (>= 75%)' : 'SHORT ATTENDANCE (< 75%)'}</div>
        </div>
        ${tableHtml}
      `
    );
  },

  // --- General Interactive Detail Drawer Windows ---
  showDetailModal({ badges = [], title, subtitle = '', bodyHtml = '', footerHtml = '' }) {
    document.getElementById('detail-modal-badges').innerHTML = badges.join('');
    document.getElementById('detail-modal-title').textContent = title;
    document.getElementById('detail-modal-subtitle').textContent = subtitle;
    document.getElementById('detail-modal-body').innerHTML = bodyHtml;
    document.getElementById('detail-modal-footer').innerHTML = footerHtml || `<button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>`;
    document.getElementById('modal-detail-drawer').style.display = 'flex';
    if (window.lucide) lucide.createIcons();
  },

  async openDashboardDeadline(assignmentId) {
    if (!this.assignments || this.assignments.length === 0) {
      const res = await fetch('/api/assignments');
      if (res.ok) this.assignments = await res.json();
    }
    const found = (this.assignments || []).find(a => a.id === assignmentId);
    if (found) {
      return this.openAssignmentDetailModal(assignmentId);
    }
    const d = (this.dashboardDeadlinesCache || []).find(item => item.id === assignmentId);
    if (!d) return;
    this.showDetailModal({
      badges: [`<span class="badge badge-primary">${this.escapeHtml(d.code)}</span>`, `<span class="badge badge-warning">Due: ${this.escapeHtml(d.due_date)}</span>`],
      title: d.title,
      subtitle: d.course_title,
      bodyHtml: `<p style="font-size:13.5px;line-height:1.55;">AI Integrity Threshold Limit: <strong>&le; ${d.ai_threshold_pct}%</strong>.</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        <button type="button" class="btn btn-accent" onclick="app.closeModal('modal-detail-drawer'); app.navigateTo('assignments');">Go to Assignments</button>
      `
    });
  },

  openAssignmentDetailModal(assignmentId) {
    const a = (this.assignments || []).find(item => item.id === assignmentId);
    if (!a) return;
    const isStudentOrCr = ['student', 'cr'].includes(this.currentUser?.role);
    this.showDetailModal({
      badges: [
        `<span class="badge badge-primary">${this.escapeHtml(a.course_code)}</span>`,
        `<span class="badge badge-accent">Max Marks: ${a.max_marks}</span>`,
        `<span class="badge badge-warning">AI Limit &le; ${a.ai_threshold_pct}%</span>`
      ],
      title: a.title,
      subtitle: `${a.course_title} • Due: ${a.due_date} • Instructor: ${a.teacher_name || 'Faculty'}`,
      bodyHtml: `
        <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:14px;margin-bottom:14px;">
          <div style="font-size:12px;font-weight:600;color:var(--secondary);margin-bottom:6px;">Assignment Instructions &amp; Deliverables</div>
          <p style="font-size:13.5px;line-height:1.6;white-space:pre-line;">${this.escapeHtml(a.description)}</p>
        </div>
        ${a.attachment_name ? `
          <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border:1px solid var(--border-color);border-radius:8px;">
            <div>
              <strong style="font-size:13px;">Attached Prompt Brief: ${this.escapeHtml(a.attachment_name)}</strong>
              <div class="text-caption">${this.escapeHtml(a.attachment_content || 'Official rubric and submission instructions.')}</div>
            </div>
            <span class="badge badge-primary">PDF Brief</span>
          </div>
        ` : ''}
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        ${isStudentOrCr ? `
          <button type="button" class="btn btn-accent" onclick="app.closeModal('modal-detail-drawer'); app.openSubmitModalFor(${a.id});">
            <i data-lucide="file-up"></i>
            <span>${a.submission_status ? 'Resubmit File' : 'Upload Assignment File'}</span>
          </button>
        ` : ''}
      `
    });
  },

  openStudentSubmissionModal(assignmentId) {
    const a = (this.assignments || []).find(item => item.id === assignmentId);
    if (!a || !a.submission_status) return;
    const passedAI = (a.ai_score_pct || 0) <= a.ai_threshold_pct;
    this.showDetailModal({
      badges: [
        `<span class="badge badge-primary">${this.escapeHtml(a.course_code)}</span>`,
        `<span class="badge ${a.submission_status === 'Graded' ? 'badge-success' : 'badge-accent'}">${this.escapeHtml(a.submission_status)}</span>`,
        `<span class="badge ${passedAI ? 'badge-success' : 'badge-error'}">${a.ai_score_pct}% AI (${this.escapeHtml(a.ai_classification || 'Scanned')})</span>`
      ],
      title: `Submission Report: ${a.title}`,
      subtitle: `File: ${a.submitted_file || 'Uploaded Document'} • Submitted: ${(a.submission_date || '').substring(0, 16)}`,
      bodyHtml: `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
          <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;">
            <div class="text-caption">Awarded Marks</div>
            <strong style="font-size:20px;color:var(--primary);">${a.marks !== null && a.marks !== undefined ? a.marks : 'Pending'} / ${a.max_marks}</strong>
          </div>
          <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;">
            <div class="text-caption">AI Integrity Analysis</div>
            <strong style="font-size:16px;color:${passedAI ? 'var(--success)' : 'var(--error)'};">${a.ai_score_pct}% AI / ${a.human_score_pct || (100 - (a.ai_score_pct || 0))}% Human</strong>
            <div style="font-size:11.5px;color:var(--secondary);margin-top:2px;">${this.escapeHtml(a.ai_flagged_reason || '')}</div>
          </div>
        </div>
        ${a.feedback ? `
          <div style="background:#EFF6FF;border-left:4px solid var(--accent);padding:12px 14px;border-radius:6px;margin-bottom:14px;">
            <strong style="font-size:12.5px;color:var(--primary);">Instructor Feedback:</strong>
            <div style="font-size:13px;margin-top:4px;">${this.escapeHtml(a.feedback)}</div>
          </div>
        ` : ''}
        <div style="font-size:12px;font-weight:600;color:var(--secondary);margin-bottom:6px;">Submitted Document Extract:</div>
        <pre style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;white-space:pre-wrap;font-family:inherit;font-size:12.5px;max-height:220px;overflow-y:auto;">${this.escapeHtml(a.submitted_content || 'Document extract stored on file.')}</pre>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        ${a.submission_id ? `<a class="btn btn-primary" href="/api/submissions/${a.submission_id}/download" target="_blank">Download Submitted File</a>` : ''}
      `
    });
  },

  openAnnouncementDetail(announcementId, fromDashboard = false) {
    const pool = fromDashboard ? (this.dashboardAnnouncementsCache || []) : (this.announcementsCache || []);
    const an = pool.find(item => item.id === announcementId)
      || (this.announcementsCache || []).find(item => item.id === announcementId)
      || (this.dashboardAnnouncementsCache || []).find(item => item.id === announcementId);
    if (!an) return;

    this.showDetailModal({
      badges: [
        `<span class="badge ${an.author_role === 'cr' ? 'badge-warning' : 'badge-primary'}">${this.escapeHtml(an.author_role.toUpperCase())}</span>`,
        `<span class="badge badge-accent">${this.escapeHtml(an.target_scope || 'Campus Notice')}</span>`
      ],
      title: an.title,
      subtitle: `Published by ${an.author_name} • ${(an.created_at || '').substring(0, 16)}`,
      bodyHtml: `<div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:16px;white-space:pre-line;font-size:13.5px;line-height:1.65;">${this.escapeHtml(an.content)}</div>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        <button type="button" class="btn btn-primary" onclick="app.openStandaloneHtmlWindow('${this.escapeHtml(an.title)}', '<p><strong>From:</strong> ${this.escapeHtml(an.author_name)} (${this.escapeHtml(an.author_role.toUpperCase())})</p><div style=\\'white-space:pre-line;line-height:1.7;margin-top:14px;\\'>${this.escapeHtml(an.content)}</div>')">
          <i data-lucide="external-link"></i>
          <span>Open Notice Window</span>
        </button>
      `
    });
  },

  openCourseOverviewModal(courseId) {
    const c = (this.courses || []).find(item => item.id === courseId);
    if (!c) return;
    const mods = c.modules || [];
    this.showDetailModal({
      badges: [`<span class="badge badge-accent">${this.escapeHtml(c.code)}</span>`, `<span class="badge badge-primary">${c.credit_hours} Credit Hours</span>`],
      title: c.title,
      subtitle: `Instructor: ${c.teacher_name} • Schedule: ${c.schedule || 'TBA'} • Room: ${c.room || 'CS Block'}`,
      bodyHtml: `
        <p style="font-size:13.5px;line-height:1.55;margin-bottom:14px;">${this.escapeHtml(c.description || '')}</p>
        <h4 style="font-size:13.5px;margin-bottom:8px;">Available Weekly Modules (${mods.length})</h4>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${mods.length === 0 ? `<p class="text-secondary">No modules uploaded yet.</p>` : mods.map(m => `
            <div class="interactive-row" style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border-color);border-radius:6px;cursor:pointer;" onclick="app.closeModal('modal-detail-drawer'); app.openModuleModal(${c.id}, ${m.id})">
              <div><strong>Week ${m.week_number}:</strong> ${this.escapeHtml(m.title)}</div>
              <span style="font-size:12px;color:var(--accent);font-weight:600;">Open &rarr;</span>
            </div>
          `).join('')}
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        <button type="button" class="btn btn-accent" onclick="app.closeModal('modal-detail-drawer'); app.navigateTo('courses');">View All Courses &amp; Modules</button>
      `
    });
  },

  openGradeDetailModal(courseId) {
    const c = (this.gradesCoursesCache || []).find(item => item.id === courseId);
    if (!c) return;
    const total = Number(c.total_marks || 85.0);
    const mid = c.midterm_marks !== undefined && c.midterm_marks !== null ? Number(c.midterm_marks) : Number((total * 0.28).toFixed(1));
    const sess = c.sessional_marks !== undefined && c.sessional_marks !== null ? Number(c.sessional_marks) : Number((total * 0.25).toFixed(1));
    const fin = c.final_marks !== undefined && c.final_marks !== null ? Number(c.final_marks) : Number((total * 0.47).toFixed(1));
    const classAvg = Math.max(68, Math.round(total - 7));

    this.showDetailModal({
      badges: [
        `<span class="badge badge-primary">${this.escapeHtml(c.code)}</span>`,
        `<span class="badge badge-success">Grade: ${this.escapeHtml(c.grade || 'A')}</span>`,
        `<span class="badge badge-accent">Total: ${total.toFixed(1)} / 100</span>`
      ],
      title: `Assessment Breakdown: ${c.title}`,
      subtitle: `Instructor: ${c.teacher_name || 'Faculty'} • Attendance: ${c.attendance_pct}%`,
      bodyHtml: `
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:16px;">
          <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;">
            <div class="text-caption">Midterm (25)</div>
            <strong style="font-size:18px;">${mid.toFixed(1)}</strong>
          </div>
          <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;">
            <div class="text-caption">Sessional &amp; Labs (25)</div>
            <strong style="font-size:18px;">${sess.toFixed(1)}</strong>
          </div>
          <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;">
            <div class="text-caption">Final Exam (50)</div>
            <strong style="font-size:18px;">${fin.toFixed(1)}</strong>
          </div>
        </div>
        <div style="background:#FAFCFE;border:1px solid var(--border-color);border-radius:8px;padding:14px;">
          <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:6px;">
            <span>Your Total Score: <strong>${total.toFixed(1)}%</strong></span>
            <span>Section CS-5A Class Average: <strong>${classAvg}%</strong></span>
          </div>
          <div class="att-progress-track">
            <div class="att-progress-fill eligible" style="width:${Math.min(100, total)}%;"></div>
          </div>
          <div class="text-caption" style="margin-top:6px;">Standing: ${total >= classAvg ? 'Above Section Average' : 'Below Section Average'} • Credit Hours: ${c.credit_hours} CH</div>
        </div>
      `
    });
  },

  openTimetableSlotModal(dayIdx, slotIdx) {
    const dayObj = (this.timetableCache || [])[dayIdx];
    const slot = dayObj?.slots?.[slotIdx];
    if (!slot) return;
    const isHybrid = (slot.room || '').toLowerCase().includes('virtual') || (slot.type || '').toLowerCase().includes('hybrid');
    const isTeacher = this.currentUser?.role === 'teacher';

    this.showDetailModal({
      badges: [
        `<span class="badge badge-primary">${this.escapeHtml(dayObj.day)}</span>`,
        `<span class="badge badge-accent">${this.escapeHtml(slot.time)}</span>`,
        `<span class="badge badge-warning">${this.escapeHtml(slot.type || 'Theory')}</span>`
      ],
      title: `${slot.code}: ${slot.course}`,
      subtitle: `Venue: ${slot.room} • Instructor: ${slot.instructor}`,
      bodyHtml: `
        <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:14px;font-size:13px;display:flex;flex-direction:column;gap:6px;">
          <div><strong>Scheduled Day &amp; Time:</strong> ${this.escapeHtml(dayObj.day)}, ${this.escapeHtml(slot.time)}</div>
          <div><strong>Room / Lab Venue:</strong> ${this.escapeHtml(slot.room)}</div>
          <div><strong>Assigned Instructor:</strong> ${this.escapeHtml(slot.instructor)}</div>
          <div><strong>Session Format:</strong> ${this.escapeHtml(slot.type || 'Regular Lecture')}</div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer'); app.navigateTo('courses');">Course Modules</button>
        ${isHybrid ? `<button type="button" class="btn btn-accent" onclick="app.closeModal('modal-detail-drawer'); app.navigateTo('${isTeacher ? 'teacher-classes' : 'classes'}');">Open Virtual Classroom</button>` : ''}
      `
    });
  },

  openOfferedCourseModal(courseId) {
    const c = (this.offeredCoursesCache || []).find(item => item.id === courseId);
    if (!c) return;
    const enabled = Boolean(this.enrollmentSettings?.is_enabled);
    const isStudent = this.currentUser && ['student', 'cr'].includes(this.currentUser.role);
    let actionBtn = '';
    if (isStudent && !c.is_enrolled && enabled) {
      actionBtn = `<button type="button" class="btn btn-accent" onclick="app.closeModal('modal-detail-drawer'); app.executeCourseEnrollment(${c.id});">Enroll in ${this.escapeHtml(c.code)}</button>`;
    }

    this.showDetailModal({
      badges: [
        `<span class="badge badge-primary">${this.escapeHtml(c.code)}</span>`,
        `<span class="badge badge-accent">${c.credit_hours} Credit Hours</span>`,
        `<span class="badge ${c.is_enrolled ? 'badge-success' : 'badge-warning'}">${c.is_enrolled ? 'Registered' : (enabled ? 'Open for Enrollment' : 'Preview Only (Closed)')}</span>`
      ],
      title: c.title,
      subtitle: `${c.department} • Semester ${c.semester} • Faculty: ${c.teacher_name}`,
      bodyHtml: `
        <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:14px;margin-bottom:12px;">
          <strong style="font-size:12.5px;color:var(--primary);display:block;margin-bottom:6px;">Course Syllabus Overview</strong>
          <p style="font-size:13.5px;line-height:1.6;">${this.escapeHtml(c.description)}</p>
        </div>
        <div class="text-caption">Weekly Contact Hours: ${c.credit_hours} hrs/week &bull; Recommended Standing: Semester ${c.semester}</div>
      `,
      footerHtml: `<button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>${actionBtn}`
    });
  },

  openComplaintDetail(complaintId) {
    const c = (this.complaints || []).find(item => item.id === complaintId);
    if (!c) return;
    const isHod = this.currentUser?.role === 'hod';
    this.showDetailModal({
      badges: [
        `<span class="badge badge-accent">${this.escapeHtml(c.category)}</span>`,
        c.is_confidential ? `<span class="badge badge-monitor">Confidential</span>` : '',
        `<span class="badge ${c.status === 'Resolved' ? 'badge-success' : (c.status === 'Dismissed' ? 'badge-error' : 'badge-warning')}">${this.escapeHtml(c.status)}</span>`
      ],
      title: c.subject,
      subtitle: `Filed on ${c.created_at}${c.student_name ? ` • By ${c.student_name} (${c.roll_no})` : ''}`,
      bodyHtml: `
        <div style="background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:14px;margin-bottom:14px;">
          <div class="text-caption" style="margin-bottom:6px;">Grievance Statement</div>
          <p style="font-size:13.5px;line-height:1.6;white-space:pre-line;">${this.escapeHtml(c.description)}</p>
        </div>
        ${c.hod_remarks ? `
          <div style="background:#EFF6FF;border-left:4px solid var(--primary);padding:12px 14px;border-radius:6px;">
            <strong style="font-size:12.5px;color:var(--primary);">HOD Official Directive:</strong>
            <div style="font-size:13px;margin-top:4px;">${this.escapeHtml(c.hod_remarks)}</div>
            ${c.resolved_at ? `<div class="text-caption" style="margin-top:4px;">Resolved at: ${this.escapeHtml(c.resolved_at)}</div>` : ''}
          </div>
        ` : `<div class="text-caption">Awaiting HOD review &amp; directive.</div>`}
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary" onclick="app.closeModal('modal-detail-drawer')">Close</button>
        ${isHod ? `<button type="button" class="btn btn-primary" onclick="app.closeModal('modal-detail-drawer'); app.openHODResolveById(${c.id});">Review / Respond</button>` : ''}
      `
    });
  },

  // --- Faculty Profile & Consultation Booking ---
  openFacultyDetailModal(facultyId) {
    const t = (this.facultyListCache || []).find(f => f.id === facultyId);
    if (!t) return;
    this.selectedFacultyForConsult = t;

    document.getElementById('fac-modal-name').textContent = t.full_name;
    document.getElementById('fac-modal-role').textContent = `${t.role === 'hod' ? 'Head of Department' : 'Faculty Member'} • ${t.department}`;
    document.getElementById('fac-modal-info').innerHTML = `
      <p style="font-size:13px;color:var(--secondary);margin-bottom:12px;line-height:1.55;">${this.escapeHtml(t.bio || '')}</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;background:#F8FAFC;border:1px solid var(--border-color);border-radius:8px;padding:12px;font-size:12.5px;margin-bottom:12px;">
        <div><strong>Email:</strong> ${this.escapeHtml(t.email)}</div>
        <div><strong>Phone:</strong> ${this.escapeHtml(t.phone || '-')}</div>
        <div><strong>Office / Cabin:</strong> ${this.escapeHtml(t.office_room || '-')}</div>
        <div><strong>Consultation Hours:</strong> ${this.escapeHtml(t.office_hours || '-')}</div>
      </div>
      <div>
        <div style="font-size:12px;font-weight:600;color:var(--secondary);margin-bottom:6px;">Assigned Courses</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${(t.courses && t.courses.length > 0) ? t.courses.map(c => `<span class="badge badge-primary">${this.escapeHtml(c.code)}: ${this.escapeHtml(c.title)}</span>`).join('') : '<span class="text-caption">Department Administration &amp; Advisory</span>'}
        </div>
      </div>
    `;

    const isStudent = ['student', 'cr'].includes(this.currentUser?.role);
    const bookSection = document.getElementById('fac-modal-booking-section');
    if (bookSection) bookSection.style.display = isStudent ? 'block' : 'none';
    const dInput = document.getElementById('fac-book-date');
    if (dInput && !dInput.value) {
      const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      dInput.value = tomorrow;
    }

    document.getElementById('modal-faculty-detail').style.display = 'flex';
  },

  async handleBookConsultation(e) {
    e.preventDefault();
    if (!this.selectedFacultyForConsult) return;
    const slot_date = document.getElementById('fac-book-date').value;
    const slot_time = document.getElementById('fac-book-time').value;
    const topic = document.getElementById('fac-book-topic').value;

    try {
      const res = await fetch('/api/consultations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          faculty_id: this.selectedFacultyForConsult.id,
          slot_date,
          slot_time,
          topic
        })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        document.getElementById('fac-booking-form').reset();
        this.closeModal('modal-faculty-detail');
        await this.loadFaculty();
      } else {
        this.showToast(data.detail || "Could not book slot", "error");
      }
    } catch (err) {
      this.showToast("Failed to book consultation slot", "error");
    }
  },

  async simulateFeePayment() {
    try {
      const res = await fetch('/api/fees/pay-demo', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadFees();
      } else {
        this.showToast(data.detail || "Payment simulation failed", "error");
      }
    } catch (err) {
      this.showToast("Fee payment error", "error");
    }
  },

  closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.style.display = 'none';
    if (modalId === 'modal-resource-preview' && this._videoTimerInterval) {
      clearInterval(this._videoTimerInterval);
      this._videoTimerInterval = null;
      if (this.activeResourceContext) this.activeResourceContext.videoPlaying = false;
    }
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
  },

  // -------------------------------------------------------------
  // 10. SCHEDULED ONLINE QUIZZES & FULLSCREEN ANTI-CHEAT PROCTORING
  // -------------------------------------------------------------
  formatQuizWindowTime(dtStr) {
    if (!dtStr) return '';
    const d = new Date(dtStr);
    if (Number.isNaN(d.getTime())) {
      return String(dtStr).replace('T', ' ').slice(0, 16);
    }
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  },

  async loadQuizzes() {
    const role = this.currentUser?.role;
    const isStaff = ['teacher', 'hod', 'admin'].includes(role);
    const btnCreate = document.getElementById('btn-open-create-quiz');
    if (btnCreate) btnCreate.style.display = isStaff ? 'inline-flex' : 'none';

    const container = document.getElementById('quizzes-list-container');
    if (!container) return;
    container.innerHTML = `<div class="card" style="padding: 24px; text-align: center; color: var(--secondary);">Loading scheduled quizzes...</div>`;

    try {
      const res = await fetch('/api/quizzes');
      const quizzes = res.ok ? await res.json() : [];
      this.quizzesCache = quizzes;

      if (!quizzes.length) {
        container.innerHTML = `
          <div class="card" style="padding: 36px; text-align: center;">
            <i data-lucide="clipboard-check" style="width: 36px; height: 36px; color: var(--secondary); margin-bottom: 10px;"></i>
            <h4>No Scheduled Quizzes Yet</h4>
            <p class="text-secondary" style="font-size: 13px; margin-top: 6px;">${isStaff ? 'Click "Schedule New Quiz" to create a timed MCQ, short-answer, or file-upload quiz.' : 'No online quizzes have been scheduled for your enrolled courses yet.'}</p>
          </div>
        `;
        if (window.lucide) lucide.createIcons();
        return;
      }

      container.innerHTML = quizzes.map(q => {
        const winBadge = q.window_status === 'active'
          ? `<span class="badge badge-success">LIVE WINDOW</span>`
          : (q.window_status === 'upcoming'
            ? `<span class="badge badge-warning">UPCOMING</span>`
            : `<span class="badge badge-secondary">WINDOW CLOSED</span>`);
        const typeLabel = { mcq: 'MCQs', short_answer: 'Short Answer', file: 'File Upload', mixed: 'Mixed' }[q.quiz_type] || q.quiz_type;

        let actionHtml = '';
        if (isStaff) {
          const reopenLabel = q.window_status === 'closed' ? 'Reopen for Missed' : 'Extend Window';
          const reopenBtnClass = q.window_status === 'closed' ? 'btn-primary' : 'btn-secondary';
          actionHtml = `
            <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
              <button class="btn ${reopenBtnClass}" style="padding: 7px 14px; font-size: 12.5px;" onclick="app.openReopenQuizModal(${q.id})">
                ${reopenLabel}
              </button>
              <button class="btn btn-accent" style="padding: 7px 14px; font-size: 12.5px;" onclick="app.openQuizSubmissions(${q.id})">
                View Attempts &amp; Grade (${q.attempt_count || 0})
              </button>
            </div>
          `;
        } else {
          const attStatus = q.attempt_status;
          if (attStatus && attStatus !== 'in_progress') {
            actionHtml = `
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="badge ${attStatus === 'graded' ? 'badge-success' : 'badge-primary'}">${attStatus.replace('_', ' ').toUpperCase()}</span>
                ${q.attempt_score !== null && q.attempt_score !== undefined ? `<strong style="font-size:13px;">Score: ${q.attempt_score} / ${q.total_marks}</strong>` : `<span style="font-size:12px;color:var(--secondary);">Pending Grading</span>`}
                ${q.violation_count ? `<span class="badge badge-danger">${q.violation_count} Violation(s)</span>` : ''}
              </div>
            `;
          } else if (q.window_status === 'active') {
            actionHtml = `
              <button class="btn btn-primary" style="padding: 8px 16px; font-size: 13px;" onclick="app.launchProctoredQuiz(${q.id})">
                <i data-lucide="shield-check" style="width:15px;height:15px;"></i>
                <span>${attStatus === 'in_progress' ? 'Resume Proctored Quiz' : 'Start Quiz (Fullscreen)'}</span>
              </button>
            `;
          } else if (q.window_status === 'upcoming') {
            actionHtml = `<span style="font-size:12.5px;color:var(--secondary);">Opens at ${this.escapeHtml(this.formatQuizWindowTime(q.start_time))}</span>`;
          } else {
            actionHtml = `<span class="badge badge-danger">Missed / Closed</span>`;
          }
        }

        return `
          <div class="card" style="padding: 18px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
              <div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px;">
                  <span class="badge badge-primary">${this.escapeHtml(q.course_code)}</span>
                  <span class="badge badge-accent">${this.escapeHtml(typeLabel)}</span>
                  ${winBadge}
                </div>
                <h3 style="font-size: 16px; margin-bottom: 4px;">${this.escapeHtml(q.title)}</h3>
                <p style="font-size: 12.5px; color: var(--secondary); margin-bottom: 10px;">${this.escapeHtml(q.instructions || 'Proctored timed assessment.')}</p>
                <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--text-secondary);">
                  <span><strong>Window:</strong> ${this.escapeHtml(this.formatQuizWindowTime(q.start_time))} &rarr; ${this.escapeHtml(this.formatQuizWindowTime(q.end_time))}</span>
                  <span><strong>Time Limit:</strong> ${q.duration_minutes} mins</span>
                  <span><strong>Marks:</strong> ${q.total_marks}</span>
                  <span><strong>Max Strikes:</strong> ${q.max_violations || 3}</span>
                </div>
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px;">
                ${actionHtml}
              </div>
            </div>
          </div>
        `;
      }).join('');
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      container.innerHTML = `<div class="card" style="padding: 24px; color: var(--danger);">Failed to load quizzes.</div>`;
    }
  },

  async showCreateQuizModal() {
    if (!this.courses || !this.courses.length) {
      const cRes = await fetch('/api/courses');
      if (cRes.ok) this.courses = await cRes.json();
    }
    const sel = document.getElementById('quiz-course-id');
    sel.innerHTML = (this.courses || []).map(c => `<option value="${c.id}">${this.escapeHtml(c.code)} — ${this.escapeHtml(c.title)}</option>`).join('');

    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const end = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    document.getElementById('quiz-start-time').value = fmt(now);
    document.getElementById('quiz-end-time').value = fmt(end);

    document.getElementById('quiz-questions-builder-list').innerHTML = '';
    this.addQuizQuestionRow('mcq');
    this.onQuizTypeChange();
    document.getElementById('modal-create-quiz').style.display = 'flex';
    if (window.lucide) lucide.createIcons();
  },

  syncQuizUploadOptionUI() {
    const up = document.getElementById('quiz-opt-upload');
    const req = document.getElementById('quiz-opt-require-upload');
    if (req && up) {
      req.disabled = !up.checked;
      if (!up.checked) req.checked = false;
    }
  },

  onQuizTypeChange() {
    const t = document.getElementById('quiz-type').value;
    const wrap = document.getElementById('quiz-questions-builder-wrap');
    if (wrap) wrap.style.display = t === 'file' ? 'none' : 'block';
    document.getElementById('quiz-opt-mcq').checked = (t === 'mcq' || t === 'mixed');
    document.getElementById('quiz-opt-short').checked = (t === 'short_answer' || t === 'mixed');
    document.getElementById('quiz-opt-upload').checked = (t === 'file' || t === 'mixed');
    this.syncQuizUploadOptionUI();
    document.getElementById('quiz-opt-require-upload').checked = (t === 'file');
    document.getElementById('quiz-opt-instant').checked = (t === 'mcq');
  },

  addQuizQuestionRow(qType = 'mcq', prefill = null) {
    const list = document.getElementById('quiz-questions-builder-list');
    const idx = list.children.length + 1;
    const div = document.createElement('div');
    div.className = 'quiz-builder-q';
    div.dataset.qtype = qType;
    div.style.cssText = 'background:#fff;border:1px solid var(--border-color);border-radius:8px;padding:12px;';
    const pts = prefill?.points ?? (qType === 'mcq' ? 1 : 5);
    const promptVal = this.escapeHtml(prefill?.question || '');
    const opts = prefill?.options || ['', '', '', ''];
    const cIdx = Number.isInteger(prefill?.correct_index) ? prefill.correct_index : 0;
    div.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:12.5px;">Q${idx} (${qType === 'mcq' ? 'MCQ' : 'Short Answer'})</strong>
        <div style="display:flex;gap:8px;align-items:center;">
          <label style="font-size:11.5px;">Points: <input type="number" class="qb-points" value="${pts}" min="0.5" step="0.5" style="width:56px;padding:3px 6px;border:1px solid var(--border-color);border-radius:4px;"></label>
          <button type="button" class="btn btn-danger" style="padding:3px 8px;font-size:11px;" onclick="this.closest('.quiz-builder-q').remove()">Remove</button>
        </div>
      </div>
      <input type="text" class="form-input qb-prompt" value="${promptVal}" placeholder="Enter question prompt..." required style="margin-bottom:8px;">
      ${qType === 'mcq' ? `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <input type="text" class="form-input qb-opt" value="${this.escapeHtml(opts[0] || '')}" placeholder="Option A" required>
          <input type="text" class="form-input qb-opt" value="${this.escapeHtml(opts[1] || '')}" placeholder="Option B" required>
          <input type="text" class="form-input qb-opt" value="${this.escapeHtml(opts[2] || '')}" placeholder="Option C" required>
          <input type="text" class="form-input qb-opt" value="${this.escapeHtml(opts[3] || '')}" placeholder="Option D" required>
        </div>
        <div style="margin-top:8px;">
          <label style="font-size:12px;font-weight:600;">Correct Option:
            <select class="form-select qb-correct" style="width:auto;display:inline-block;margin-left:6px;padding:4px 8px;">
              <option value="0" ${cIdx === 0 ? 'selected' : ''}>Option A</option>
              <option value="1" ${cIdx === 1 ? 'selected' : ''}>Option B</option>
              <option value="2" ${cIdx === 2 ? 'selected' : ''}>Option C</option>
              <option value="3" ${cIdx === 3 ? 'selected' : ''}>Option D</option>
            </select>
          </label>
        </div>
      ` : '<div style="font-size:11.5px;color:var(--secondary);">Student will type a descriptive response in the locked quiz window.</div>'}
    `;
    list.appendChild(div);
  },

  async handleCreateQuiz(e) {
    e.preventDefault();
    const quizType = document.getElementById('quiz-type').value;
    const optionsObj = {
      allow_mcq: Boolean(document.getElementById('quiz-opt-mcq')?.checked),
      allow_short_answer: Boolean(document.getElementById('quiz-opt-short')?.checked),
      allow_file_upload: Boolean(document.getElementById('quiz-opt-upload')?.checked),
      require_file_upload: Boolean(document.getElementById('quiz-opt-require-upload')?.checked),
      shuffle_questions: Boolean(document.getElementById('quiz-opt-shuffle')?.checked),
      show_instant_result: Boolean(document.getElementById('quiz-opt-instant')?.checked),
      allow_question_paper_download: Boolean(document.getElementById('quiz-opt-paper')?.checked),
    };

    const qNodes = Array.from(document.querySelectorAll('#quiz-questions-builder-list .quiz-builder-q'));
    const questions = qNodes.map((node, i) => {
      const qtype = node.dataset.qtype || 'mcq';
      const question = node.querySelector('.qb-prompt')?.value.trim() || '';
      const points = parseFloat(node.querySelector('.qb-points')?.value || '1');
      if (qtype === 'mcq') {
        const options = Array.from(node.querySelectorAll('.qb-opt')).map(el => el.value.trim());
        const correct_index = parseInt(node.querySelector('.qb-correct')?.value || '0', 10);
        return { id: `q${i + 1}`, type: 'mcq', question, options, correct_index, points };
      }
      return { id: `q${i + 1}`, type: 'short_answer', question, points };
    });

    const fd = new FormData();
    fd.append('course_id', document.getElementById('quiz-course-id').value);
    fd.append('title', document.getElementById('quiz-title').value);
    fd.append('instructions', document.getElementById('quiz-instructions').value);
    fd.append('quiz_type', quizType);
    fd.append('start_time', document.getElementById('quiz-start-time').value);
    fd.append('end_time', document.getElementById('quiz-end-time').value);
    fd.append('tz_offset_minutes', String(-new Date().getTimezoneOffset()));
    fd.append('duration_minutes', document.getElementById('quiz-duration').value);
    fd.append('total_marks', document.getElementById('quiz-total-marks').value);
    fd.append('max_violations', document.getElementById('quiz-max-violations').value);
    fd.append('questions_json', JSON.stringify(questions));
    fd.append('options_json', JSON.stringify(optionsObj));
    const fileInput = document.getElementById('quiz-attachment-file');
    if (fileInput && fileInput.files && fileInput.files[0]) {
      fd.append('file', fileInput.files[0]);
    }

    try {
      const res = await fetch('/api/quizzes', { method: 'POST', body: fd });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-create-quiz');
        await this.loadQuizzes();
      } else {
        this.showToast(data.detail || 'Failed to schedule quiz.', 'error');
      }
    } catch (err) {
      this.showToast('Failed to schedule quiz.', 'error');
    }
  },

  async openQuizSubmissions(quizId) {
    const quiz = (this.quizzesCache || []).find(q => q.id === quizId);
    document.getElementById('quiz-subs-title').textContent = `${quiz ? quiz.title : 'Quiz'} — Attempts & Proctoring`;
    document.getElementById('quiz-subs-subtitle').textContent = quiz ? `${quiz.course_code} • Total Marks: ${quiz.total_marks} • Max Strikes: ${quiz.max_violations}` : '';
    const body = document.getElementById('quiz-subs-body');
    body.innerHTML = `<p class="text-secondary">Loading student attempts...</p>`;
    document.getElementById('modal-quiz-submissions').style.display = 'flex';

    try {
      const res = await fetch(`/api/quizzes/${quizId}/submissions`);
      const rows = res.ok ? await res.json() : [];
      if (!rows.length) {
        body.innerHTML = `<p class="text-secondary" style="padding:20px;text-align:center;">No students have attempted this quiz yet.</p>`;
        return;
      }
      const token = localStorage.getItem('slate_token') || '';
      const tokenQ = token ? `?token=${encodeURIComponent(token)}` : '';
      body.innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Student</th>
              <th>Sec</th>
              <th>Status</th>
              <th>Violations</th>
              <th>Answers / File</th>
              <th>Score &amp; Grade</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => {
              let ansPreview = '';
              try {
                const parsed = JSON.parse(r.answers_json || '{}');
                ansPreview = Object.entries(parsed).map(([k, v]) => `<div><strong>${this.escapeHtml(k)}:</strong> ${this.escapeHtml(String(v))}</div>`).join('');
              } catch {}
              return `
                <tr>
                  <td><strong>${this.escapeHtml(r.student_name)}</strong><div style="font-size:11px;color:var(--secondary);">${this.escapeHtml(r.roll_no)}</div></td>
                  <td>Sem ${r.semester} &bull; ${this.escapeHtml(r.section)}</td>
                  <td><span class="badge ${r.status === 'auto_submitted' ? 'badge-danger' : (r.status === 'graded' ? 'badge-success' : 'badge-primary')}">${this.escapeHtml(r.status)}</span></td>
                  <td><span class="badge ${r.violation_count > 0 ? 'badge-danger' : 'badge-success'}">${r.violation_count || 0}</span></td>
                  <td style="font-size:11.5px;max-width:240px;">
                    ${ansPreview || '<span class="text-secondary">—</span>'}
                    ${r.file_name ? `<div style="margin-top:4px;"><a href="/api/quizzes/attempts/${r.id}/file${tokenQ}" target="_blank" class="btn btn-secondary" style="padding:3px 8px;font-size:11px;">Download ${this.escapeHtml(r.file_name)}</a></div>` : ''}
                  </td>
                  <td>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                      <input type="number" step="0.5" id="qgrade-score-${r.id}" class="form-input" style="width:74px;padding:4px 6px;" value="${r.score ?? ''}" placeholder="Marks">
                      <button class="btn btn-accent" style="padding:4px 10px;font-size:11.5px;" onclick="app.gradeQuizAttempt(${r.id}, ${quizId})">Save</button>
                      <button class="btn btn-secondary" style="padding:4px 8px;font-size:11px;" title="Reset this student's attempt so they can retake" onclick="app.reopenSingleQuizAttempt(${r.id}, ${quizId})">Reopen</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } catch {
      body.innerHTML = `<p style="color:var(--danger);">Failed to load quiz attempts.</p>`;
    }
  },

  async gradeQuizAttempt(attemptId, quizId) {
    const score = document.getElementById(`qgrade-score-${attemptId}`)?.value;
    if (score === '' || score === undefined) {
      this.showToast('Enter marks before saving.', 'warning');
      return;
    }
    const fd = new FormData();
    fd.append('score', score);
    fd.append('feedback', 'Graded by instructor');
    const res = await fetch(`/api/quizzes/attempts/${attemptId}/grade`, { method: 'POST', body: fd });
    if (res.ok) {
      this.showToast('Quiz grade saved.', 'success');
      await this.openQuizSubmissions(quizId);
    } else {
      this.showToast('Failed to save grade.', 'error');
    }
  },

  openReopenQuizModal(quizId) {
    const quiz = (this.quizzesCache || []).find(q => q.id === quizId);
    document.getElementById('reopen-quiz-id').value = String(quizId);
    document.getElementById('reopen-quiz-subtitle').textContent = quiz
      ? `${quiz.course_code} • ${quiz.title}`
      : 'Extend quiz window for students who missed it';
    this.setReopenPresetMinutes(60);
    const resetBox = document.getElementById('reopen-quiz-reset-incomplete');
    if (resetBox) resetBox.checked = true;
    document.getElementById('modal-reopen-quiz').style.display = 'flex';
  },

  setReopenPresetMinutes(mins) {
    const target = new Date(Date.now() + mins * 60000);
    const pad = (n) => String(n).padStart(2, '0');
    const localVal = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
    const input = document.getElementById('reopen-quiz-end-time');
    if (input) input.value = localVal;
  },

  async handleReopenQuiz(e) {
    e.preventDefault();
    const quizId = document.getElementById('reopen-quiz-id').value;
    const endTime = document.getElementById('reopen-quiz-end-time').value;
    const resetIncomplete = Boolean(document.getElementById('reopen-quiz-reset-incomplete')?.checked);
    const fd = new FormData();
    fd.append('end_time', endTime);
    fd.append('tz_offset_minutes', String(-new Date().getTimezoneOffset()));
    fd.append('reset_incomplete', resetIncomplete ? 'true' : 'false');

    try {
      const res = await fetch(`/api/quizzes/${quizId}/reopen`, { method: 'POST', body: fd });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message || 'Quiz reopened successfully.', 'success');
        this.closeModal('modal-reopen-quiz');
        await this.loadQuizzes();
      } else {
        this.showToast(data.detail || 'Failed to reopen quiz.', 'error');
      }
    } catch {
      this.showToast('Failed to reopen quiz.', 'error');
    }
  },

  async reopenSingleQuizAttempt(attemptId, quizId) {
    try {
      const res = await fetch(`/api/quizzes/attempts/${attemptId}/reopen`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message || 'Student attempt reset.', data.window_closed ? 'warning' : 'success');
        await this.openQuizSubmissions(quizId);
        await this.loadQuizzes();
      } else {
        this.showToast(data.detail || 'Failed to reopen student attempt.', 'error');
      }
    } catch {
      this.showToast('Failed to reopen student attempt.', 'error');
    }
  },

  async launchProctoredQuiz(quizId) {
    const overlay = document.getElementById('proctored-quiz-overlay');
    if (overlay) {
      overlay.style.display = 'block';
      overlay.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;color:#F8FAFC;font-family:system-ui,sans-serif;"><h2 style="margin-bottom:8px;">Entering Proctored Fullscreen Mode...</h2><p style="color:#94A3B8;font-size:13.5px;">Preparing your timed quiz window. Do not switch tabs or exit fullscreen.</p></div>`;
      if (overlay.requestFullscreen) {
        overlay.requestFullscreen().catch(() => {});
      }
    }
    try {
      const res = await fetch(`/api/quizzes/${quizId}/start`, { method: 'POST' });
      const quizData = await res.json();
      if (!res.ok) {
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        if (overlay) { overlay.style.display = 'none'; overlay.innerHTML = ''; }
        this.showToast(quizData.detail || 'Cannot start quiz right now.', 'error');
        return;
      }

      const token = localStorage.getItem('slate_token') || '';
      this._mountProctoredOverlay(overlay, quizData, token);
    } catch (err) {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      if (overlay) { overlay.style.display = 'none'; overlay.innerHTML = ''; }
      this.showToast('Failed to start proctored quiz.', 'error');
    }
  },

  _buildProctoredQuizInnerHtml(quizData, token) {
    const tokenQ = token ? `?token=${encodeURIComponent(token)}` : '';
    const watermark = `${this.escapeHtml(quizData.student_name)} (${this.escapeHtml(quizData.student_identifier)}) • PROCTORED`;
    const qHtml = (quizData.questions || []).map((q, i) => `
      <div class="pq-card" style="background:#1E293B;border:1px solid #334155;border-radius:10px;padding:18px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:10px;">
          <strong style="font-size:15px;color:#F8FAFC;">Question ${i + 1}</strong>
          <span style="font-size:12px;background:#1D4ED8;color:#fff;padding:2px 8px;border-radius:999px;">${q.points} Marks</span>
        </div>
        <div style="font-size:14.5px;line-height:1.55;margin-bottom:12px;color:#E2E8F0;">${this.escapeHtml(q.question)}</div>
        ${q.type === 'mcq' ? `
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${(q.options || []).map((opt, oi) => `
              <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:#0F172A;border:1px solid #334155;border-radius:8px;cursor:pointer;color:#E2E8F0;">
                <input type="radio" name="pq_ans_${this.escapeHtml(String(q.id))}" value="${oi}">
                <span>${this.escapeHtml(opt)}</span>
              </label>
            `).join('')}
          </div>
        ` : `
          <textarea data-qid="${this.escapeHtml(String(q.id))}" class="pq-short-answer" rows="4" placeholder="Type your answer here..." style="width:100%;padding:10px;border-radius:8px;border:1px solid #475569;background:#0F172A;color:#F8FAFC;font-size:13.5px;user-select:text;"></textarea>
        `}
      </div>
    `).join('');

    const allowUpload = quizData.options ? Boolean(quizData.options.allow_file_upload) : (quizData.quiz_type === 'file' || quizData.quiz_type === 'mixed');
    const requireUpload = quizData.options ? Boolean(quizData.options.require_file_upload) : (quizData.quiz_type === 'file');
    const fileUploadHtml = allowUpload ? `
      <div style="background:#1E293B;border:1px solid #334155;border-radius:10px;padding:18px;margin-bottom:14px;">
        <strong style="display:block;margin-bottom:6px;">Upload Quiz Solution File ${requireUpload ? '<span style="color:#FCA5A5;">(Required)</span>' : '<span style="color:#94A3B8;">(Optional)</span>'}</strong>
        <p style="font-size:12.5px;color:#94A3B8;margin-bottom:10px;">Accepted formats: PDF, DOCX, TXT, IPYNB, PY, ZIP</p>
        <input type="file" id="pq-file-upload" accept=".pdf,.doc,.docx,.txt,.ipynb,.py,.zip" style="color:#E2E8F0;" ${requireUpload ? 'required' : ''}>
      </div>
    ` : '';

    return `
      <div id="pq-watermark" style="pointer-events:none;position:fixed;inset:0;z-index:2;opacity:0.06;display:flex;flex-wrap:wrap;gap:80px;align-items:center;justify-content:center;transform:rotate(-24deg);font-size:18px;font-weight:700;color:#fff;overflow:hidden;">
        ${Array(16).fill(`<span>${watermark}</span>`).join('')}
      </div>
      <div style="position:relative;z-index:3;max-width:920px;margin:0 auto;padding:20px 24px 60px;">
        <div style="position:sticky;top:0;z-index:10;background:#0F172A;border-bottom:1px solid #334155;padding:14px 0;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-size:12px;color:#93C5FD;font-weight:600;">${this.escapeHtml(quizData.course_code)} &bull; PROCTORED FULLSCREEN QUIZ</div>
            <h2 style="margin:2px 0 0;font-size:18px;color:#fff;">${this.escapeHtml(quizData.title)}</h2>
          </div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <span id="pq-strikes-badge" style="background:#7F1D1D;color:#FECACA;padding:6px 12px;border-radius:8px;font-size:12.5px;font-weight:600;">Strikes: ${quizData.violation_count || 0} / ${quizData.max_violations}</span>
            <span id="pq-timer-badge" style="background:#1E3A8A;color:#DBEAFE;padding:6px 14px;border-radius:8px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;">--:--</span>
            <button type="button" id="pq-fullscreen-btn" style="background:#334155;color:#fff;border:none;padding:7px 12px;border-radius:8px;cursor:pointer;font-size:12px;">Enter Fullscreen</button>
          </div>
        </div>
        <div id="pq-warning-banner" style="display:none;background:#991B1B;color:#FEE2E2;padding:12px 16px;border-radius:8px;margin-bottom:16px;font-size:13px;font-weight:600;"></div>
        ${quizData.instructions ? `<div style="background:#1E293B;border-left:4px solid #3B82F6;padding:12px 16px;border-radius:6px;margin-bottom:16px;font-size:13px;color:#CBD5E1;">${this.escapeHtml(quizData.instructions)}</div>` : ''}
        ${quizData.has_attachment ? `<div style="background:#1E293B;border:1px solid #334155;padding:12px 16px;border-radius:8px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;"><span>Question Paper: <strong>${this.escapeHtml(quizData.attachment_filename)}</strong></span><a href="/api/quizzes/${quizData.quiz_id}/attachment${tokenQ}" target="_blank" style="background:#2563EB;color:#fff;padding:6px 12px;border-radius:6px;text-decoration:none;font-size:12.5px;">Open Question Paper</a></div>` : ''}
        <form id="pq-form">
          ${qHtml}
          ${fileUploadHtml}
          <div style="display:flex;justify-content:flex-end;margin-top:18px;">
            <button type="submit" id="pq-submit-btn" style="background:#16A34A;color:#fff;border:none;padding:12px 26px;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Submit Quiz &amp; Exit</button>
          </div>
        </form>
      </div>
    `;
  },

  _renderProctoredQuizDocument(win, doc, quizData, token) {
    const inner = this._buildProctoredQuizInnerHtml(quizData, token);
    const cfg = JSON.stringify({
      quizId: quizData.quiz_id,
      remainingSeconds: quizData.remaining_seconds,
      maxViolations: quizData.max_violations,
      token
    });
    doc.open();
    doc.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Proctored Quiz — ${this.escapeHtml(quizData.title)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0F172A; color: #F8FAFC; font-family: system-ui, -apple-system, sans-serif; user-select: none; -webkit-user-select: none; }
    @media print { body { display: none !important; } }
  </style>
</head>
<body>
${inner}
<script>
(function(){
  const CFG = ${cfg};
  let remaining = CFG.remainingSeconds;
  let submitted = false;
  let lastStrikeAt = 0;

  function reqFs() {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(()=>{});
  }
  document.getElementById('pq-fullscreen-btn').addEventListener('click', reqFs);
  reqFs();

  function collectAnswers() {
    const ans = {};
    document.querySelectorAll('input[type="radio"]:checked').forEach(r => {
      ans[r.name.replace('pq_ans_', '')] = r.value;
    });
    document.querySelectorAll('.pq-short-answer').forEach(t => {
      ans[t.dataset.qid] = t.value;
    });
    return ans;
  }

  async function submitQuiz(isAuto) {
    if (submitted) return;
    submitted = true;
    const fd = new FormData();
    fd.append('answers_json', JSON.stringify(collectAnswers()));
    fd.append('auto_submitted', isAuto ? 'true' : 'false');
    const fi = document.getElementById('pq-file-upload');
    if (fi && fi.files && fi.files[0]) fd.append('file', fi.files[0]);
    const res = await fetch('/api/quizzes/' + CFG.quizId + '/submit', {
      method: 'POST',
      headers: CFG.token ? { 'Authorization': 'Bearer ' + CFG.token } : {},
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(()=>{});
    if (window.opener && window.opener.app) {
      window.opener.app.showToast(data.message || 'Quiz submitted!', 'success');
      window.opener.app.loadQuizzes();
    }
    const escHtml = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    document.body.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px;"><h2>' + (isAuto ? 'Quiz Auto-Submitted' : 'Quiz Submitted Successfully') + '</h2><p style="color:#94A3B8;margin:10px 0 20px;">' + escHtml(data.message || '') + '</p><button onclick="window.close()" style="background:#2563EB;color:#fff;border:none;padding:10px 22px;border-radius:8px;cursor:pointer;">Close Window</button></div>';
  }

  async function recordStrike(reason) {
    if (submitted) return;
    const now = Date.now();
    if (now - lastStrikeAt < 1200) return;
    lastStrikeAt = now;
    const banner = document.getElementById('pq-warning-banner');
    banner.style.display = 'block';
    banner.textContent = 'ANTI-CHEAT WARNING (' + reason + '): Copying, screenshots, tab switching, or leaving fullscreen is prohibited!';
    const fd = new FormData();
    fd.append('reason', reason);
    fd.append('answers_json', JSON.stringify(collectAnswers()));
    const res = await fetch('/api/quizzes/' + CFG.quizId + '/violation', {
      method: 'POST',
      headers: CFG.token ? { 'Authorization': 'Bearer ' + CFG.token } : {},
      body: fd
    });
    const data = await res.json().catch(() => ({}));
    document.getElementById('pq-strikes-badge').textContent = 'Strikes: ' + (data.violation_count || 0) + ' / ' + CFG.maxViolations;
    if (data.auto_submitted) await submitQuiz(true);
  }

  ['copy', 'cut', 'paste', 'contextmenu', 'dragstart', 'selectstart'].forEach(ev => {
    document.addEventListener(ev, e => {
      if (e.target && e.target.tagName === 'TEXTAREA' && ev === 'selectstart') return;
      e.preventDefault();
      if (ev === 'copy' || ev === 'paste' || ev === 'cut') recordStrike(ev + '_blocked');
    });
  });

  document.addEventListener('keydown', e => {
    const k = (e.key || '').toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;
    if (k === 'printscreen' || k === 'f12' || (ctrl && ['c','v','x','a','s','p','u','w','r'].includes(k)) || (ctrl && e.shiftKey && ['i','j','c','s'].includes(k))) {
      e.preventDefault();
      recordStrike('restricted_shortcut_' + k);
    }
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) recordStrike('tab_switch');
  });
  window.addEventListener('blur', () => recordStrike('window_blur'));
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !submitted) recordStrike('fullscreen_exit');
  });
  window.addEventListener('beforeunload', e => {
    if (!submitted) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  document.getElementById('pq-form').addEventListener('submit', e => {
    e.preventDefault();
    submitQuiz(false);
  });

  const timerEl = document.getElementById('pq-timer-badge');
  const iv = setInterval(() => {
    if (submitted) { clearInterval(iv); return; }
    const m = String(Math.floor(remaining / 60)).padStart(2, '0');
    const s = String(remaining % 60).padStart(2, '0');
    timerEl.textContent = m + ':' + s;
    if (remaining <= 0) {
      clearInterval(iv);
      submitQuiz(true);
    }
    remaining -= 1;
  }, 1000);
})();
<\/script>
</body>
</html>`);
    doc.close();
  },

  _mountProctoredOverlay(overlay, quizData, token) {
    overlay.innerHTML = this._buildProctoredQuizInnerHtml(quizData, token) + `
      <div id="pq-fs-lock" style="display:none;position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.97);backdrop-filter:blur(8px);flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;color:#F8FAFC;">
        <h2 style="margin-bottom:8px;">Fullscreen Required</h2>
        <p style="color:#94A3B8;max-width:460px;margin-bottom:18px;font-size:13.5px;">This quiz must stay in fullscreen mode so the window cannot be minimized or switched. Click below to resume.</p>
        <button type="button" id="pq-fs-resume-btn" style="background:#2563EB;color:#fff;border:none;padding:12px 24px;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer;">Enter Fullscreen &amp; Continue</button>
      </div>
    `;
    let remaining = quizData.remaining_seconds;
    let submitted = false;
    let lastStrikeAt = 0;
    const launchedAt = Date.now();
    let pickingFileUntil = 0;

    const fsLock = overlay.querySelector('#pq-fs-lock');
    const syncFsLock = () => {
      if (!fsLock || submitted) return;
      const inFs = Boolean(document.fullscreenElement);
      fsLock.style.display = inFs ? 'none' : 'flex';
    };
    const enterFullscreen = () => {
      if (!document.fullscreenElement && overlay.requestFullscreen) {
        overlay.requestFullscreen().then(syncFsLock).catch(() => {});
      } else {
        syncFsLock();
      }
    };
    overlay.querySelector('#pq-fs-resume-btn')?.addEventListener('click', enterFullscreen);
    syncFsLock();

    const fileInput = overlay.querySelector('#pq-file-upload');
    if (fileInput) {
      fileInput.addEventListener('click', () => {
        pickingFileUntil = Date.now() + 20000;
      });
      fileInput.addEventListener('change', () => {
        pickingFileUntil = 0;
        setTimeout(enterFullscreen, 150);
      });
    }

    const collectAnswers = () => {
      const ans = {};
      overlay.querySelectorAll('input[type="radio"]:checked').forEach(r => {
        ans[r.name.replace('pq_ans_', '')] = r.value;
      });
      overlay.querySelectorAll('.pq-short-answer').forEach(t => {
        ans[t.dataset.qid] = t.value;
      });
      return ans;
    };

    const cleanupListeners = [];
    const addListener = (target, ev, fn, cap = false) => {
      target.addEventListener(ev, fn, cap);
      cleanupListeners.push(() => target.removeEventListener(ev, fn, cap));
    };

    const submitQuiz = async (isAuto, autoReason = '') => {
      if (submitted) return;
      submitted = true;
      cleanupListeners.forEach(fn => fn());
      const fd = new FormData();
      fd.append('answers_json', JSON.stringify(collectAnswers()));
      fd.append('auto_submitted', isAuto ? 'true' : 'false');
      const fi = overlay.querySelector('#pq-file-upload');
      if (fi && fi.files && fi.files[0]) fd.append('file', fi.files[0]);
      const res = await fetch(`/api/quizzes/${quizData.quiz_id}/submit`, { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
      overlay.style.display = 'none';
      overlay.innerHTML = '';
      if (isAuto && autoReason) {
        this.showToast(`Quiz auto-submitted (${autoReason}).`, 'warning');
      } else {
        this.showToast(data.message || 'Quiz submitted!', 'success');
      }
      await this.loadQuizzes();
    };

    const recordStrike = async (reason) => {
      if (submitted) return;
      const now = Date.now();
      if (now - launchedAt < 2500) return;
      if (now < pickingFileUntil && (reason === 'window_blur' || reason === 'fullscreen_exit')) return;
      if (now - lastStrikeAt < 1500) return;
      lastStrikeAt = now;
      const banner = overlay.querySelector('#pq-warning-banner');
      if (banner) {
        banner.style.display = 'block';
        banner.textContent = `ANTI-CHEAT WARNING (${reason}): Copying, screenshots, tab switching, or leaving fullscreen is prohibited!`;
      }
      const fd = new FormData();
      fd.append('reason', reason);
      fd.append('answers_json', JSON.stringify(collectAnswers()));
      const res = await fetch(`/api/quizzes/${quizData.quiz_id}/violation`, { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      const sb = overlay.querySelector('#pq-strikes-badge');
      if (sb) sb.textContent = `Strikes: ${data.violation_count || 0} / ${quizData.max_violations}`;
      if (data.auto_submitted) await submitQuiz(true, `max strikes reached: ${reason}`);
    };

    overlay.querySelector('#pq-fullscreen-btn')?.addEventListener('click', enterFullscreen);
    ['copy', 'cut', 'paste', 'contextmenu', 'dragstart'].forEach(ev => {
      addListener(overlay, ev, e => {
        e.preventDefault();
        if (['copy', 'paste', 'cut'].includes(ev)) recordStrike(`${ev}_blocked`);
      });
    });
    addListener(document, 'keydown', e => {
      const k = (e.key || '').toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (k === 'printscreen' || k === 'f12' || (ctrl && ['c', 'v', 'x', 'a', 's', 'p', 'u', 'w', 'r'].includes(k)) || (ctrl && e.shiftKey && ['i', 'j', 'c', 's'].includes(k))) {
        e.preventDefault();
        recordStrike(`restricted_shortcut_${k}`);
      }
    }, true);
    addListener(document, 'visibilitychange', () => { if (document.hidden) recordStrike('tab_switch'); });
    addListener(window, 'blur', () => recordStrike('window_blur'));
    addListener(document, 'fullscreenchange', () => {
      syncFsLock();
      if (!document.fullscreenElement && !submitted) recordStrike('fullscreen_exit');
    });

    overlay.querySelector('#pq-form')?.addEventListener('submit', e => {
      e.preventDefault();
      submitQuiz(false);
    });

    const timerEl = overlay.querySelector('#pq-timer-badge');
    const iv = setInterval(() => {
      if (submitted) { clearInterval(iv); return; }
      if (timerEl) timerEl.textContent = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
      if (remaining <= 0) { clearInterval(iv); submitQuiz(true); }
      remaining -= 1;
    }, 1000);
  },

  // -------------------------------------------------------------
  // 11. WEIGHTED RESULTS UPLOAD, GRADE CALCULATOR & PAPER REVIEW
  // -------------------------------------------------------------
  _computeLetterGradeJS(pct) {
    if (pct >= 85) return { grade: 'A', gpa: 4.0 };
    if (pct >= 80) return { grade: 'A-', gpa: 3.7 };
    if (pct >= 75) return { grade: 'B+', gpa: 3.3 };
    if (pct >= 70) return { grade: 'B', gpa: 3.0 };
    if (pct >= 65) return { grade: 'B-', gpa: 2.7 };
    if (pct >= 61) return { grade: 'C+', gpa: 2.3 };
    if (pct >= 58) return { grade: 'C', gpa: 2.0 };
    if (pct >= 55) return { grade: 'C-', gpa: 1.7 };
    if (pct >= 50) return { grade: 'D', gpa: 1.0 };
    return { grade: 'F', gpa: 0.0 };
  },

  async loadStudentResults() {
    const sem = document.getElementById('results-semester-filter')?.value || '';
    const yr = document.getElementById('results-year-filter')?.value || 'All';
    const params = new URLSearchParams();
    if (sem) params.set('semester', sem);
    if (yr && yr !== 'All') params.set('academic_year', yr);
    const qs = params.toString();

    const container = document.getElementById('student-results-container');
    if (!container) return;
    container.innerHTML = `<div class="card" style="padding:24px;text-align:center;color:var(--secondary);">Loading semester results...</div>`;

    try {
      const res = await fetch(`/api/results/my${qs ? '?' + qs : ''}`);
      if (!res.ok) {
        container.innerHTML = `<div class="card" style="padding:24px;color:var(--danger);">Unable to load results.</div>`;
        return;
      }
      const data = await res.json();
      const results = data.results || [];
      this.studentResultsCache = results;

      document.getElementById('results-sgpa-val').textContent = (data.sgpa ?? 0).toFixed(2);
      document.getElementById('results-cgpa-val').textContent = (data.cgpa ?? 0).toFixed(2);
      document.getElementById('results-count-val').textContent = String(results.length);

      if (!results.length) {
        container.innerHTML = `
          <div class="card" style="padding: 36px; text-align: center;">
            <i data-lucide="graduation-cap" style="width:36px;height:36px;color:var(--secondary);margin-bottom:10px;"></i>
            <h4>No Published Results Found</h4>
            <p class="text-secondary" style="font-size: 13px; margin-top: 6px;">No results have been uploaded for the selected semester/year yet.</p>
          </div>
        `;
        if (window.lucide) lucide.createIcons();
        return;
      }

      container.innerHTML = results.map(r => {
        const comps = r.components || [];
        const gradeBadgeCls = r.letter_grade === 'F' ? 'badge-danger' : (['A', 'A-', 'B+'].includes(r.letter_grade) ? 'badge-success' : 'badge-primary');
        const reviewBtn = r.review_id
          ? `<span class="badge ${r.review_status === 'Approved' ? 'badge-success' : (r.review_status === 'Rejected' ? 'badge-danger' : 'badge-warning')}">Paper Review: ${this.escapeHtml(r.review_status)}${r.hod_remarks ? ' — ' + this.escapeHtml(r.hod_remarks) : ''}</span>`
          : `<button type="button" class="btn btn-secondary" style="padding:6px 12px;font-size:12px;" onclick="app.openPaperReviewModal(${r.id})"><i data-lucide="file-pen" style="width:14px;height:14px;"></i><span>Apply for Paper Review</span></button>`;

        return `
          <div class="card" style="padding: 18px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
              <div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
                  <span class="badge badge-primary">${this.escapeHtml(r.course_code)}</span>
                  <span class="badge badge-secondary">Semester ${r.semester} &bull; ${this.escapeHtml(r.academic_year || '2026')}</span>
                  <span class="text-caption">${r.credit_hours || 3} CH</span>
                </div>
                <h3 style="font-size:16px;margin:0;">${this.escapeHtml(r.course_title)}</h3>
                <div style="font-size:12px;color:var(--secondary);margin-top:2px;">Instructor: ${this.escapeHtml(r.teacher_name || 'Faculty')}</div>
              </div>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <div style="text-align:right;">
                  <div style="font-size:18px;font-weight:700;color:#0F172A;">${Number(r.total_percentage).toFixed(2)}%</div>
                  <div style="font-size:11.5px;color:var(--secondary);">GPA: ${Number(r.gpa_points).toFixed(2)}</div>
                </div>
                <span class="badge ${gradeBadgeCls}" style="font-size:15px;padding:6px 12px;">${this.escapeHtml(r.letter_grade)}</span>
              </div>
            </div>

            ${comps.length ? `
              <div class="data-table-container" style="margin-bottom:12px;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Assessment Component</th>
                      <th>Obtained Marks</th>
                      <th>Total Marks</th>
                      <th>Weightage (%)</th>
                      <th>Weighted Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${comps.map(c => `
                      <tr>
                        <td><strong>${this.escapeHtml(c.name)}</strong></td>
                        <td>${c.obtained}</td>
                        <td>${c.total}</td>
                        <td>${c.weightage}%</td>
                        <td><strong>${c.weighted_score}%</strong></td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            ` : ''}

            <div style="display:flex;justify-content:flex-end;align-items:center;">
              ${reviewBtn}
            </div>
          </div>
        `;
      }).join('');
      if (window.lucide) lucide.createIcons();
    } catch {
      container.innerHTML = `<div class="card" style="padding:24px;color:var(--danger);">Failed to load semester results.</div>`;
    }
  },

  openPaperReviewModal(resultId) {
    const r = (this.studentResultsCache || []).find(x => x.id === resultId);
    if (!r) return;
    this.activePaperReviewResult = r;
    document.getElementById('paper-review-course-label').textContent = `${r.course_code} — ${r.course_title} (Grade: ${r.letter_grade}, ${r.total_percentage}%)`;
    document.getElementById('paper-review-reason').value = 'Requesting totaling verification and re-evaluation of my final paper.';
    this.updateGeneratedPaperReviewLetter();
    document.getElementById('modal-paper-review').style.display = 'flex';
  },

  updateGeneratedPaperReviewLetter() {
    const r = this.activePaperReviewResult;
    const u = this.currentUser;
    if (!r || !u) return;
    const reason = document.getElementById('paper-review-reason')?.value.trim() || 'Requesting re-checking of paper.';
    document.getElementById('paper-review-letter').value =
      `To,\nThe Head of Department (HOD),\nDepartment of Intelligent Systems\n\n` +
      `Subject: Formal Application for Paper Review (${r.course_code} - ${r.course_title})\n\n` +
      `Respected Sir,\n\n` +
      `I, ${u.full_name} (Roll No: ${u.identifier}, Semester ${r.semester}, Section ${u.section || 'A'}), ` +
      `respectfully request a formal review and re-checking of my examination script for ${r.course_code} (${r.course_title}). ` +
      `My recorded score is ${r.total_percentage}% (Grade: ${r.letter_grade}).\n\n` +
      `Reason for Review: ${reason}\n\n` +
      `I kindly request your office to forward my script for re-evaluation. Thank you.\n\n` +
      `Yours obediently,\n${u.full_name} (${u.identifier})`;
  },

  async submitPaperReview(e) {
    e.preventDefault();
    const r = this.activePaperReviewResult;
    if (!r) return;
    const reason = document.getElementById('paper-review-reason').value.trim();
    const application_text = document.getElementById('paper-review-letter').value.trim();
    try {
      const res = await fetch(`/api/results/${r.id}/paper-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, application_text })
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        this.closeModal('modal-paper-review');
        await this.loadStudentResults();
      } else {
        this.showToast(data.detail || 'Failed to submit application.', 'error');
      }
    } catch {
      this.showToast('Failed to submit paper review application.', 'error');
    }
  },

  async loadTeacherResultsView() {
    if (!this.courses || !this.courses.length) {
      const cRes = await fetch('/api/courses');
      if (cRes.ok) this.courses = await cRes.json();
    }
    const sel = document.getElementById('res-upload-course');
    if (sel) {
      const prevVal = sel.value;
      sel.innerHTML = (this.courses || []).map(c => `<option value="${c.id}">${this.escapeHtml(c.code)} — ${this.escapeHtml(c.title)} (Sem ${c.semester})</option>`).join('');
      if (prevVal && (this.courses || []).some(c => String(c.id) === String(prevVal))) sel.value = prevVal;
    }
    await this.loadResultUploadSheet();
    const hodCard = document.getElementById('hod-paper-reviews-card');
    if (hodCard) {
      const isHodOrAdmin = ['hod', 'admin'].includes(this.currentUser?.role);
      hodCard.style.display = isHodOrAdmin ? 'block' : 'none';
      if (isHodOrAdmin) await this.loadHodPaperReviews();
    }
  },

  async loadResultUploadSheet() {
    const courseId = document.getElementById('res-upload-course')?.value;
    if (!courseId) return;
    const tbody = document.getElementById('res-marks-tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--secondary);">Loading enrolled students...</td></tr>`;

    try {
      const res = await fetch(`/api/results/course/${courseId}`);
      if (!res.ok) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--danger);">Unable to load course grading sheet.</td></tr>`;
        return;
      }
      const data = await res.json();
      this.activeResultSheet = {
        course: data.course,
        components: data.components || [],
        students: data.students || []
      };
      this.renderResultComponents();
      this.renderResultMarksTable();
    } catch {
      if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--danger);">Failed to load grading sheet.</td></tr>`;
    }
  },

  renderResultComponents() {
    const list = document.getElementById('res-components-list');
    const badge = document.getElementById('res-weightage-status-badge');
    const comps = this.activeResultSheet?.components || [];
    const totalW = comps.reduce((acc, c) => acc + (parseFloat(c.weightage) || 0), 0);
    const is100 = Math.abs(totalW - 100) < 0.01;

    if (badge) {
      badge.className = `badge ${is100 ? 'badge-success' : 'badge-danger'}`;
      badge.textContent = `Total Weightage: ${totalW.toFixed(1)}% / 100%${is100 ? ' (Valid)' : ' — Must equal 100%'}`;
    }
    if (!list) return;
    list.innerHTML = comps.map((c, idx) => `
      <div style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:10px;align-items:center;background:#F8FAFC;padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;">
        <div>
          <label style="font-size:11px;color:var(--secondary);">Component Name</label>
          <input type="text" class="form-input" value="${this.escapeHtml(c.name)}" onchange="app.updateResultSchemeField(${idx}, 'name', this.value)">
        </div>
        <div>
          <label style="font-size:11px;color:var(--secondary);">Total Marks</label>
          <input type="number" min="1" step="0.5" class="form-input" value="${c.total_marks}" onchange="app.updateResultSchemeField(${idx}, 'total_marks', parseFloat(this.value))">
        </div>
        <div>
          <label style="font-size:11px;color:var(--secondary);">Weightage (%)</label>
          <input type="number" min="1" max="100" step="0.5" class="form-input" value="${c.weightage}" oninput="app.updateResultSchemeField(${idx}, 'weightage', parseFloat(this.value))">
        </div>
        <div style="padding-top:16px;">
          <button type="button" class="btn btn-danger" style="padding:6px 10px;font-size:12px;" onclick="app.removeResultComponentRow(${idx})">Remove</button>
        </div>
      </div>
    `).join('');
  },

  addResultComponentRow() {
    if (!this.activeResultSheet) return;
    const idx = this.activeResultSheet.components.length + 1;
    this.activeResultSheet.components.push({
      id: `c_${Date.now()}_${idx}`,
      name: `Component ${idx}`,
      total_marks: 20,
      weightage: 0
    });
    this.renderResultComponents();
    this.renderResultMarksTable();
  },

  removeResultComponentRow(idx) {
    if (!this.activeResultSheet || this.activeResultSheet.components.length <= 1) {
      this.showToast('At least one assessment component is required.', 'warning');
      return;
    }
    this.activeResultSheet.components.splice(idx, 1);
    this.renderResultComponents();
    this.renderResultMarksTable();
  },

  updateResultSchemeField(idx, field, val) {
    if (!this.activeResultSheet) return;
    const comp = this.activeResultSheet.components[idx];
    if (!comp) return;
    comp[field] = field === 'name' ? val : (Number.isNaN(val) ? 0 : val);
    this.renderResultComponents();
    this.renderResultMarksTable();
  },

  renderResultMarksTable() {
    const sheet = this.activeResultSheet;
    if (!sheet) return;
    const comps = sheet.components;
    const students = sheet.students;
    const thead = document.getElementById('res-marks-thead');
    const tbody = document.getElementById('res-marks-tbody');
    const cntBadge = document.getElementById('res-students-count-badge');
    if (cntBadge) cntBadge.textContent = `${students.length} Enrolled Student${students.length === 1 ? '' : 's'}`;

    thead.innerHTML = `
      <tr>
        <th>Roll No &amp; Student</th>
        <th>Sec</th>
        ${comps.map(c => `<th>${this.escapeHtml(c.name)}<div style="font-size:10.5px;font-weight:400;color:var(--secondary);">/${c.total_marks} (${c.weightage}%)</div></th>`).join('')}
        <th>Calculated %</th>
        <th>Auto Grade (GPA)</th>
      </tr>
    `;

    if (!students.length) {
      tbody.innerHTML = `<tr><td colspan="${comps.length + 4}" style="text-align:center;padding:24px;color:var(--secondary);">No students enrolled in this course.</td></tr>`;
      return;
    }

    const grouped = {};
    students.forEach(st => {
      const sec = (st.section || 'A').toUpperCase();
      if (!grouped[sec]) grouped[sec] = [];
      grouped[sec].push(st);
    });

    tbody.innerHTML = Object.keys(grouped).sort().map(sec => {
      const groupRows = grouped[sec];
      const hdr = `
        <tr style="background:#F1F5F9;border-top:2px solid #CBD5E1;">
          <td colspan="${comps.length + 4}" style="padding:8px 14px;font-weight:700;font-size:13px;">Section ${this.escapeHtml(sec)} (${groupRows.length} Students)</td>
        </tr>
      `;
      const rows = groupRows.map(st => {
        let pct = 0;
        comps.forEach(c => {
          const obt = parseFloat(st.marks?.[c.id] ?? st.marks?.[c.name] ?? 0) || 0;
          if (c.total_marks > 0) pct += (obt / c.total_marks) * c.weightage;
        });
        const calc = this._computeLetterGradeJS(pct);
        return `
          <tr>
            <td><strong>${this.escapeHtml(st.roll_no)}</strong><div style="font-size:12px;">${this.escapeHtml(st.full_name)}</div></td>
            <td><span class="badge badge-secondary">Sec ${this.escapeHtml(st.section)}</span></td>
            ${comps.map(c => {
              const val = st.marks?.[c.id] ?? st.marks?.[c.name] ?? '';
              return `<td><input type="number" min="0" max="${c.total_marks}" step="0.5" class="form-input" style="width:76px;padding:5px 7px;" value="${val}" oninput="app.recomputeResultRowPreview(${st.student_id}, '${this.escapeHtml(c.id)}', this.value)"></td>`;
            }).join('')}
            <td id="res-pct-${st.student_id}"><strong>${pct.toFixed(2)}%</strong></td>
            <td id="res-grade-${st.student_id}"><span class="badge ${calc.grade === 'F' ? 'badge-danger' : 'badge-success'}">${calc.grade} (${calc.gpa.toFixed(1)})</span></td>
          </tr>
        `;
      }).join('');
      return hdr + rows;
    }).join('');
  },

  recomputeResultRowPreview(studentId, compId, rawVal) {
    const sheet = this.activeResultSheet;
    if (!sheet) return;
    const st = sheet.students.find(s => s.student_id === studentId);
    if (!st) return;
    if (!st.marks) st.marks = {};
    st.marks[compId] = parseFloat(rawVal) || 0;

    let pct = 0;
    sheet.components.forEach(c => {
      const obt = parseFloat(st.marks[c.id] ?? st.marks[c.name] ?? 0) || 0;
      if (c.total_marks > 0) pct += (obt / c.total_marks) * c.weightage;
    });
    const calc = this._computeLetterGradeJS(pct);
    const pctEl = document.getElementById(`res-pct-${studentId}`);
    const grdEl = document.getElementById(`res-grade-${studentId}`);
    if (pctEl) pctEl.innerHTML = `<strong>${pct.toFixed(2)}%</strong>`;
    if (grdEl) grdEl.innerHTML = `<span class="badge ${calc.grade === 'F' ? 'badge-danger' : 'badge-success'}">${calc.grade} (${calc.gpa.toFixed(1)})</span>`;
  },

  async saveCourseResults() {
    const sheet = this.activeResultSheet;
    if (!sheet) return;
    const totalW = sheet.components.reduce((acc, c) => acc + (parseFloat(c.weightage) || 0), 0);
    if (Math.abs(totalW - 100) > 0.01) {
      this.showToast(`Total weightage must equal 100% (currently ${totalW.toFixed(1)}%).`, 'error');
      return;
    }
    const academic_year = document.getElementById('res-upload-year')?.value.trim() || '2026';
    const payload = {
      academic_year,
      components: sheet.components.map(c => ({
        id: String(c.id),
        name: String(c.name).trim() || 'Component',
        total_marks: parseFloat(c.total_marks) || 10,
        weightage: parseFloat(c.weightage) || 0
      })),
      student_marks: sheet.students.map(st => ({
        student_id: st.student_id,
        marks: st.marks || {}
      }))
    };

    try {
      const res = await fetch(`/api/results/course/${sheet.course.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok) {
        this.showToast(data.message, 'success');
        await this.loadResultUploadSheet();
      } else {
        this.showToast(data.detail || 'Failed to upload results.', 'error');
      }
    } catch {
      this.showToast('Failed to upload results.', 'error');
    }
  },

  async loadHodPaperReviews() {
    const list = document.getElementById('hod-paper-reviews-list');
    const cnt = document.getElementById('hod-paper-reviews-count');
    if (!list) return;
    try {
      const res = await fetch('/api/results/paper-reviews');
      const rows = res.ok ? await res.json() : [];
      if (cnt) cnt.textContent = `${rows.length} Application${rows.length === 1 ? '' : 's'}`;
      if (!rows.length) {
        list.innerHTML = `<p class="text-secondary" style="font-size:13px;">No paper review applications submitted yet.</p>`;
        return;
      }
      list.innerHTML = rows.map(pr => `
        <div style="border:1px solid var(--border-color);border-radius:8px;padding:14px;background:#FAFCFE;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div>
              <strong>${this.escapeHtml(pr.student_name)} (${this.escapeHtml(pr.roll_no)})</strong>
              <span class="badge badge-primary" style="margin-left:6px;">${this.escapeHtml(pr.course_code)} &bull; ${pr.total_percentage}% (${this.escapeHtml(pr.letter_grade)})</span>
            </div>
            <span class="badge ${pr.status === 'Approved' ? 'badge-success' : (pr.status === 'Rejected' ? 'badge-danger' : 'badge-warning')}">${this.escapeHtml(pr.status)}</span>
          </div>
          <pre style="white-space:pre-wrap;font-family:inherit;font-size:12.5px;background:#fff;border:1px solid var(--border-subtle);padding:10px;border-radius:6px;margin-bottom:10px;">${this.escapeHtml(pr.application_text)}</pre>
          ${pr.status === 'Pending HOD Review' ? `
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <input type="text" id="pr-remarks-${pr.id}" class="form-input" style="flex:1;min-width:200px;" placeholder="HOD remarks (e.g. Forwarded to exam controller)">
              <button type="button" class="btn btn-accent" style="padding:6px 12px;font-size:12px;" onclick="app.resolvePaperReview(${pr.id}, 'Approved')">Approve Review</button>
              <button type="button" class="btn btn-danger" style="padding:6px 12px;font-size:12px;" onclick="app.resolvePaperReview(${pr.id}, 'Rejected')">Reject</button>
            </div>
          ` : `<div style="font-size:12px;color:var(--secondary);"><strong>HOD Remarks:</strong> ${this.escapeHtml(pr.hod_remarks || '—')}</div>`}
        </div>
      `).join('');
    } catch {
      list.innerHTML = `<p style="color:var(--danger);">Failed to load paper review applications.</p>`;
    }
  },

  async resolvePaperReview(reviewId, status) {
    const remarks = document.getElementById(`pr-remarks-${reviewId}`)?.value.trim() || '';
    const res = await fetch(`/api/results/paper-reviews/${reviewId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, hod_remarks: remarks })
    });
    if (res.ok) {
      this.showToast(`Paper review ${status}.`, 'success');
      await this.loadHodPaperReviews();
    } else {
      this.showToast('Failed to update paper review.', 'error');
    }
  }
};

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  app.init();
});
