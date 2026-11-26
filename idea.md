An institutional (UOL) LMS System in which there would be Admins, HOD , professors, CRs and students.
The main idea is that the student can login in this website through their roll number and password and can access their course materials, submit their assignments, check their grades and download their roll number slips and transcripts.

Features:
- Admin can make a student from a section CR.
- CR has the access to make announcements related to a course.
- Each course has its own seperate module.
- Students can check their Grades, assignments, their assignments feedbacks and can make complain which are directly sent to HOD
- Teachers can upload the assignments can make announcements and can give feedback to submissions.
- An AI detection system which would first check the assignmnet for AI and can only allow to upload the assignment if the AI detection percentage is less than or equal to the percentage set by teacher.
- Students can view their time table and deadlines and can download the assignment question papers and roll number slips which would be called admit card.
- CR has the access to only make announcements but it can't change anything which only teacher should update. Similarly HOD, Admin and students have their own authorization.
- Portal should have proper authentication and authorization for everyone.
- Only teacher, admin and HOD can make or remove a CR.
- Students can access the contact information of their teachers which is upload by teacher in its profile.
- Each person in the institute has its own profile.
- Students can see their fee status on portal and can download their fee voucher from website.


Design Guideline:
# LMS Platform – Professional UI/UX Design Guidelines

## 1. Design Vision

Design a modern, professional Learning Management System (LMS) that provides a seamless learning and teaching experience for students, instructors, and administrators.

The platform should feel like a real enterprise-grade educational product rather than a generic website template.

### Core design principles

- **Professionalism:** Consistent layouts, typography, spacing, and visual hierarchy.
- **Simplicity:** Avoid unnecessary elements and visual distractions.
- **Usability:** Important actions should be easy to locate and understand.
- **Consistency:** Maintain a unified design language across all modules.
- **Accessibility:** Ensure readability, keyboard navigation, and sufficient color contrast.
- **Responsiveness:** Support desktop, tablet, and mobile devices.
- **Scalability:** The design should accommodate additional features without becoming cluttered.

## 2. Visual Identity and Design Language

### Overall aesthetic

Use a minimal, contemporary SaaS design language.

The interface should have:
- Light backgrounds.
- Subtle borders.
- Consistent spacing.
- Restrained use of accent colors.
- Clear typography.
- Purposeful icons.
- Natural visual hierarchy.

Avoid:
- Excessive gradients.
- Glassmorphism everywhere.
- Unnecessary glowing effects.
- Random decorative illustrations.
- Excessive rounded cards.
- Oversized headings.
- Emoji used as interface icons.
- Too many colors competing for attention.
- Repetitive dashboard cards that provide little information.

### Suggested color palette

| Purpose | Color |
|---|---|
| Primary | Deep navy `#243B53` |
| Secondary | Slate `#526579` |
| Accent | Blue `#356AE6` |
| Main background | `#F7F8FA` |
| Surface | `#FFFFFF` |
| Main text | `#17212F` |
| Secondary text | `#697586` |
| Borders | `#E5E9F0` |
| Success | `#16865B` |
| Warning | `#D99424` |
| Error | `#D64545` |

Use the accent color primarily for primary actions, active navigation, links, and important interactive states.

## 3. Typography

Use a professional sans-serif font.

Recommended fonts:
- Inter
- Manrope
- IBM Plex Sans

Typography hierarchy:

| Element | Suggested size |
|---|---|
| Main page heading | 26–30px |
| Section heading | 19–22px |
| Card heading | 15–17px |
| Body text | 14–15px |
| Supporting text | 12–13px |
| Buttons | 14px |

Maintain consistent font weights:
- Regular (400) for body text.
- Medium (500) for labels.
- Semibold (600) for headings.
- Bold (700) only when necessary.

## 4. Application Layout

Use a consistent application shell across authenticated pages.

### Sidebar navigation

A fixed or collapsible sidebar should contain:
- Platform logo and name.
- Dashboard.
- My Courses.
- Assignments.
- Quizzes and Exams.
- Learning Resources.
- Calendar.
- Messages.
- Grades and Results.
- Settings.

The sidebar should:
- Have a consistent width of approximately 240–260px.
- Clearly highlight the active navigation item.
- Use a consistent icon library.
- Support collapsing on smaller screens.
- Separate navigation groups where appropriate.

### Top navigation bar

Include:
- Current page title or breadcrumb.
- Search functionality.
- Notifications.
- User profile and account menu.

Keep the top navigation lightweight and avoid unnecessary controls.

### Main content area

- Use a consistent maximum content width.
- Maintain approximately 24–32px page padding on desktop.
- Use consistent section spacing.
- Align cards, tables, headings, and filters.
- Avoid filling every available space with cards.

## 5. Role-Based Interfaces

The platform must provide distinct experiences for three main user roles.

### A. Student Dashboard

The student dashboard should answer three questions immediately:

1. What am I currently learning?
2. What do I need to complete?
3. What is coming next?

Include:

- Welcome section with the student's name.
- Enrolled courses.
- Course progress.
- Upcoming assignments.
- Pending quizzes.
- Recent announcements.
- Upcoming classes and deadlines.
- Recent learning activity.

Course cards should display:
- Course title.
- Instructor.
- Course thumbnail or restrained visual identifier.
- Progress percentage.
- Next upcoming activity.
- Continue Learning action.

Avoid displaying too many statistics that do not help students make decisions.

### B. Instructor Dashboard

The instructor dashboard should focus on course management and student engagement.

Include:
- Courses being taught.
- Total enrolled students.
- Pending assignment evaluations.
- Upcoming classes.
- Recent student submissions.
- Course announcements.
- Student performance overview.
- Quick actions for creating assignments and quizzes.

The instructor should be able to access course management without navigating through multiple unnecessary pages.

### C. Administrator Dashboard

The administrator dashboard should focus on platform operations.

Include:
- Total students.
- Total instructors.
- Active courses.
- Total enrollments.
- User management.
- Course management.
- Department management.
- Reports and analytics.
- Platform configuration.
- Role and permission management.

Use data tables and filters for administrative tasks instead of excessive dashboard cards.

## 6. Course Management Interface

The course page is one of the most important parts of the LMS.

### Course overview

Display:
- Course title.
- Course description.
- Instructor information.
- Course progress.
- Course announcements.
- Learning objectives.

### Course content organization

Organize course material into modules or weekly sections.

Each module can contain:
- Lecture videos.
- PDF documents.
- Presentation slides.
- Reading materials.
- Assignments.
- Quizzes.
- Discussion activities.

Use expandable sections to organize content and prevent excessively long pages.

### Course player

The learning interface should include:
- Video or document viewer.
- Course navigation panel.
- Lesson title and description.
- Previous and Next controls.
- Mark as Complete action.
- Downloadable resources.
- Progress indicator.

The learning experience should prioritize content over decorative UI elements.

## 7. Assignments and Assessment

### Assignment listing

Use a structured table or organized list.

Display:
- Assignment title.
- Associated course.
- Due date.
- Submission status.
- Marks or grade, when available.
- Action to view or submit.

Use clearly differentiated statuses:

- Not Started.
- In Progress.
- Submitted.
- Under Review.
- Graded.
- Late.

### Assignment details

Include:
- Instructions.
- Attached resources.
- Submission deadline.
- Submission format.
- File upload area.
- Submission confirmation.
- Feedback and grading information.

### Quiz interface

The quiz interface should prioritize concentration and usability.

Include:
- Question number.
- Question text.
- Answer options.
- Progress indicator.
- Previous and Next controls.
- Remaining time, where applicable.
- Submit Quiz action.

Provide a confirmation step before final submission.

## 8. Tables, Forms and Components

Use consistent reusable components throughout the application.

### Tables

Tables should support:
- Sorting.
- Search.
- Filtering.
- Pagination.
- Clear column headings.
- Row-level actions.

Avoid excessive borders and unnecessary visual decoration.

### Forms

Forms should have:
- Clearly visible labels.
- Helpful validation messages.
- Appropriate input types.
- Required field indicators.
- Consistent spacing.
- Clear Submit and Cancel actions.

### Buttons

Establish three button styles:

1. Primary: Main actions such as Create Course or Submit Assignment.
2. Secondary: Supporting actions such as Edit or View Details.
3. Destructive: Actions such as Delete or Remove User.

All interactive components must have hover, focus, active, and disabled states.

## 9. Iconography and Imagery

Use one consistent icon library throughout the application.

Recommended:
- Lucide Icons.
- Phosphor Icons.

Rules:
- Do not mix different icon styles.
- Avoid emoji as functional interface icons.
- Use icons alongside labels where clarity is important.
- Maintain consistent icon sizing.
- Use real educational imagery only where it adds value.

Course thumbnails should have a consistent aspect ratio and restrained visual treatment.

## 10. Interaction and Micro-Interactions

Interactions should be subtle and functional.

Include:
- Smooth but restrained transitions.
- Clear hover states.
- Loading indicators.
- Skeleton loading for content-heavy pages.
- Toast notifications.
- Confirmation dialogs for destructive actions.
- Empty states with useful next actions.
- Inline validation.

Avoid animations that delay navigation or distract from learning.

## 11. Responsive Design

The LMS must work across different screen sizes.

### Desktop
- Full sidebar.
- Multi-column dashboard layouts.
- Data tables.
- Spacious content areas.

### Tablet
- Collapsible sidebar.
- Reduced grid columns.
- Adapted tables.

### Mobile
- Compact navigation or drawer.
- Single-column layouts.
- Touch-friendly controls.
- Responsive course player.
- Simplified data tables.
- Properly sized forms.

Do not simply shrink the desktop interface. Reorganize content according to mobile usage patterns.

## 12. Accessibility

Follow WCAG 2.2 AA as the accessibility target.

Requirements:
- Sufficient text contrast.
- Keyboard accessibility.
- Visible focus indicators.
- Descriptive form labels.
- Meaningful alternative text.
- Accessible error messages.
- Do not communicate status using color alone.
- Support screen readers where applicable.

## 13. Technical Design Standards

Build the interface using reusable components.

Recommended component architecture:

- Application Layout
- Sidebar
- Topbar
- Breadcrumbs
- Page Header
- Stat Card
- Course Card
- Course Progress
- Data Table
- Search Bar
- Filter Panel
- Modal
- Dropdown
- Notification
- Empty State
- Loading State
- Pagination

Maintain consistent design tokens for:
- Colors.
- Typography.
- Spacing.
- Border radius.
- Shadows.
- Breakpoints.
- Component dimensions.

Avoid duplicating page-specific styling when a shared component can be used.

## 14. Quality Assurance Checklist

Before considering the LMS design complete, verify:

- [ ] All pages follow the same design language.
- [ ] Sidebar navigation is consistent.
- [ ] Active navigation states are visible.
- [ ] Typography hierarchy is consistent.
- [ ] Spacing is balanced.
- [ ] No unnecessary decorative elements exist.
- [ ] Tables and forms are readable.
- [ ] Dashboard information is relevant.
- [ ] Every button has a meaningful action.
- [ ] Loading, empty, error, and success states exist.
- [ ] Mobile layouts are properly reorganized.
- [ ] Accessibility requirements are considered.
- [ ] No placeholder content remains in the final product.
- [ ] No broken links or nonfunctional interactions exist.

## 15. Final Design Philosophy

The LMS should look like a carefully engineered educational product.

Every component must serve a purpose. Every page should have a clear hierarchy. Every interaction should be predictable.

Prioritize usability, information architecture, consistency, and functionality over visual trends.

**The final result should feel like a product designed by an experienced product design team, not a collection of AI-generated dashboard templates.**
