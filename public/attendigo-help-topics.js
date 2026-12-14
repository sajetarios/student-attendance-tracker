/* Attendigo Help knowledge. Guidance is intentionally read-only and role-scoped. */
(function (root, factory) {
  const guide = factory();
  if (typeof module === 'object' && module.exports) module.exports = guide;
  if (root) root.AttendigoHelpTopics = guide;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const STAFF = ['TEACHER', 'DEPARTMENT_HEAD', 'SCHOOL_ADMIN'];
  const ALL = [...STAFF, 'GATE_KEEPER', 'SUPER_ADMIN'];
  const topics = [
  {
    "id": "class-attendance",
    "title": "Record class attendance",
    "roles": [
      "TEACHER"
    ],
    "nav": "classAttendanceNav",
    "keywords": [
      "class attendance",
      "take attendance",
      "record attendance",
      "attendance qr",
      "mag attendance",
      "attendance ng klase",
      "scan student",
      "student qr",
      "mark learners",
      "present absent"
    ],
    "steps": [
      "Open Class Attendance under Teaching & Classes. Only teachers assigned as Subject Teacher or Class Adviser have this menu.",
      "Select the correct assigned class or advisory section and its scheduled period; scan the student QR or use the authorized attendance control.",
      "Verify the learner and recorded result. Check existing entries before a repeat scan.",
      "If the class is missing, ask the School Admin to review your teaching designation or schedule."
    ],
    "note": "Student class attendance is separate from staff gate scans."
  },
  {
    "id": "gate-scan",
    "title": "Review your staff gate scans",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "myGateAttendanceNav",
    "keywords": [
      "staff gate",
      "gate attendance",
      "teacher qr",
      "qr badge",
      "gate time in",
      "gate time out",
      "my gate",
      "my qr",
      "teacher badge",
      "staff qr"
    ],
    "steps": [
      "Open My Attendance → Gate Attendance & DTR (Department Head: My Attendance / DTR; School Admin: My Account → Personal Attendance & DTR).",
      "Present your staff QR badge to the authorized Gatekeeper. The Gatekeeper must verify the identity and event before saving.",
      "Check the confirmed scan in your personal gate record and DTR. Logging in to Attendigo does not mark you present.",
      "Report disputed punches for authorized review instead of rescanning without checking."
    ],
    "note": "Gate verification and official DTR punches are subject to their own rules."
  },
  {
    "id": "gatekeeper-scan",
    "title": "Use the Gatekeeper QR scanner",
    "roles": [
      "GATE_KEEPER"
    ],
    "nav": "studentsNav",
    "keywords": [
      "scan a teacher qr",
      "teacher qr",
      "student qr",
      "qr card",
      "scan a teacher",
      "scan qr",
      "scan a student",
      "gate scanner",
      "gatekeeper",
      "gate scan",
      "scan teacher",
      "student qr",
      "scan student",
      "qr verify",
      "time in",
      "time out",
      "gate qr"
    ],
    "steps": [
      "Open Gate scanner from your sidebar; Gatekeeper access does not use the full student roster.",
      "Scan a student QR card or staff badge, and compare identity and photograph before recording.",
      "Verify the predicted attendance event and check the confirmation shown on screen.",
      "If the outcome is uncertain, check the existing record before another scan and report discrepancies."
    ],
    "note": "Gatekeeper scans cannot approve leave/OB or alter official DTR reviews."
  },
  {
    "id": "dtr",
    "title": "Review Daily Time Record (Form 48)",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "myGateAttendanceNav",
    "keywords": [
      "dtr",
      "form 48",
      "daily time record",
      "my time record",
      "time record",
      "dtr print",
      "print dtr",
      "attendance remarks",
      "late",
      "undertime",
      "absent"
    ],
    "steps": [
      "Open My Attendance → Gate Attendance & DTR (Department Heads may see My Attendance / DTR). School Admins open Personal Attendance & DTR from My Account.",
      "Select the date range and use View attendance to review verified staff punches, gate evidence and remarks.",
      "Check approved OB/leave dates alongside the DTR; a missing punch alone is not proof of absence.",
      "Ask for an authorized correction if an entry is missing or incorrect. Do not treat a draft as officially certified."
    ],
    "note": "Staff gate events, DTR review and final Form 48 certification are distinct."
  },
  {
    "id": "form48-admin",
    "title": "Review and print employee Form 48 DTR reports",
    "roles": [
      "SCHOOL_ADMIN"
    ],
    "nav": "form48ReportsNav",
    "keywords": [
      "print employee dtr",
      "review employee dtr",
      "print staff dtr",
      "form 48 staff report",
      "staff dtr",
      "employee dtr",
      "employee form 48",
      "staff form 48",
      "print staff dtr",
      "form48 report",
      "form 48 report",
      "review time records",
      "form 48 reports"
    ],
    "steps": [
      "Open Reports & Compliance → Form 48 DTR reports.",
      "Select the employee and reporting month and generate the preview from verified DTR records.",
      "Review official hours, punches, OB/leave remarks, missing evidence and authorized adjustment or certification status.",
      "Use the provided Print / Save PDF control when the review is ready. The print document is formatted as two copies on one A4 portrait page."
    ],
    "note": "The printed employee name is not an electronic signature. School Admin review does not invent or infer missing punches."
  },
  {
    "id": "official-business",
    "title": "Request Official Business (OB)",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "officialBusinessNav",
    "keywords": [
      "official business",
      "ob",
      "ob request",
      "ob approval",
      "seminar",
      "training",
      "ob time",
      "file ob",
      "mag ob"
    ],
    "steps": [
      "Open Official Business under My Attendance. School Admins file their own OB from the My Attendance page. Department Heads may see Department OB Requests.",
      "Expand Submit My Official Business request and enter Purpose, Destination, Start (Philippine time) and End (Philippine time).",
      "Choose Submit OB request. A Department Head recommends teacher requests; Department Heads file directly with the Principal. Print the Locator Slip when available and obtain the Principal’s handwritten signature before digital authorization.",
      "Continue the approved gate verification procedure. Returns outside the approved window require review."
    ],
    "note": "Approved OB may affect DTR remarks and staff coverage. Submit the certified physical slip to Service Records; Attendigo does not archive scanned slips. The guide cannot approve OB or create punches."
  },
  {
    "id": "leave",
    "title": "Apply for leave (CSC Form No. 6)",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "staffLeaveNav",
    "keywords": [
      "leave",
      "leave application",
      "vacation leave",
      "sick leave",
      "service credit",
      "csc form 6",
      "form no 6",
      "vsc",
      "mag leave",
      "bakasyon"
    ],
    "steps": [
      "Open Leave Requests in My Attendance (School Admin: Operations), then My applications.",
      "Expand New Leave Request. Select Type of leave and the applicable account when prompted, choose Start date and End date, and enter the required Reason.",
      "Add supporting PDF, JPG or PNG documentation when needed. Submit for review; after saving, use Print prefilled CSC Form No. 6 on the request.",
      "Track the application. Department recommendation, school review and verification of an officially signed decision are separate authorized stages."
    ],
    "note": "Teachers cannot certify leave credits or approve their own leave; verified decisions are reflected in attendance and DTR records."
  },
  {
    "id": "leave-approvals",
    "title": "Review leave approvals",
    "roles": [
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "staffLeaveReviewNav",
    "keywords": [
      "leave approvals",
      "leave approval inbox",
      "recommend leave",
      "approve leave",
      "review leave",
      "official decision",
      "pending leave",
      "principal leave"
    ],
    "steps": [
      "Open Leave Approvals under Requests & Approvals / Operations to see requests within your authorized scope.",
      "Department Heads review applications routed to their department. The Principal can see the recorded recommendation and reviewer.",
      "The Principal reviews staff leave, selects Approve or Disapprove and confirms. For a Principal’s own leave, the School Admin records the documented division decision.",
      "You cannot approve your own leave."
    ],
    "note": "The approval history shows the stages that apply to each request."
  },
  {
    "id": "leave-credits",
    "title": "Where to check official leave credits",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "staffLeaveNav",
    "keywords": [
      "leave credits",
      "my credits",
      "hr credits",
      "service credits",
      "vsc credits",
      "credit balance",
      "leave balance",
      "who sets leave credits"
    ],
    "steps": [
      "The Leave Requests window is for filing and tracking leave, not viewing or awarding credits.",
      "For an official credit balance or correction, request the certified record from authorized DepEd HR or the school's authorized personnel.",
      "Authorized Department Heads use Leave Approvals; School Admins use Leave Records. Use official record verification only where authorized; credit balances remain external to Attendigo.",
      "Only official records and separately authorized certification establish credit entitlements."
    ],
    "note": "Attendigo does not itself grant or certify credits. Absence of a recorded balance must not be treated as zero credits."
  },
  {
    "id": "sf1-import",
    "title": "Import learners from LIS SF1",
    "roles": [
      "TEACHER",
      "SCHOOL_ADMIN"
    ],
    "nav": "studentsNav",
    "keywords": [
      "sf1",
      "sf 1",
      "school form 1",
      "import student",
      "import students",
      "import learners",
      "import",
      "upload students",
      "upload sf1",
      "learner roster",
      "excel import",
      "pdf import",
      "list of students",
      "mag import"
    ],
    "steps": [
      "Open My learners / My advisory section (School Admin: Students) and select Import students or Bulk import.",
      "Teachers need Class Adviser designation, an assigned advisory class and an active school year before uploading SF1.",
      "Choose LIS SF1. Upload the original .xls/.xlsx file or a searchable PDF, then review the detected LRN, learner name, sex, grade and labeled guardian/contact fields.",
      "Review the detected grade, learner review cards, missing fields and existing-record matches. Resolve flagged records before selecting Import / update yourself. New learners start Unassigned; existing identity, section and attendance are preserved."
    ],
    "note": "SF1 preview and saving require an internet connection. Limits: 5 MB and 2,000 learners. Scanned image-only PDFs are not supported. The walkthrough never uploads or imports a file."
  },
  {
    "id": "section",
    "title": "Assign learners to a section",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "studentsNav",
    "keywords": [
      "assign section",
      "batch action",
      "bulk assign",
      "section",
      "grade level",
      "create section",
      "move student",
      "advisory",
      "homeroom"
    ],
    "steps": [
      "Open My Students, Department Students or Students, and filter the learner roster.",
      "Select learners and use the permitted batch action Move grade / section.",
      "Choose an existing authorized section. Class Advisers can create a missing section in the batch dialog when the control is shown; Department Heads have a separate Add class section workflow.",
      "Review the selected learners and confirm; refresh the roster to check the result."
    ],
    "note": "Only assigned Class Advisers, Department Heads or School Admins may use their scoped batch actions."
  },
  {
    "id": "sf2",
    "title": "Prepare SF2 or review subject attendance",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD"
    ],
    "nav": "sf2Nav",
    "keywords": [
      "sf2",
      "sf 2",
      "school form 2",
      "monthly attendance",
      "attendance report",
      "generate sf2",
      "print sf2"
    ],
    "steps": [
      "Open Reports → SF2 Attendance Report (teacher) or SF2 Monitoring (Department Head). Select month, grade and section. Select your report type before previewing.",
      "Only assigned Class Advisers may confirm full-day absences with a documented evidence review. Clear unresolved learner-days before submitting the supporting SF2 preparation worksheet for school verification against the LIS-issued SF2.",
      "Subject Teachers select one assigned subject and download its Subject Attendance Report. X means confirmed absence in that subject; gray means unrecorded, not absent. Subject attendance does not establish whole-day absence.",
      "Department Heads can preview section attendance and collect worksheets submitted to their department."
    ],
    "note": "Daily preparation uses class/advisory evidence, not gate scans alone. The school calendar excludes full-day closures and suspensions. Use the LIS-issued SF2 for official submission."
  },
  {
    "id": "monitor-class-registers",
    "title": "Review school-wide class register completion",
    "roles": ["SCHOOL_ADMIN"],
    "nav": "classQrAdminMonitorNav",
    "keywords": ["class attendance monitoring", "class register completion", "registers awaiting finalization", "finalized registers", "classes without a teacher"],
    "steps": [
      "Open Attendance Management → Class Attendance Monitoring.",
      "From School operations, select a count to jump to its class records. In Class Attendance Monitoring, use Class registers to switch between finalized, ended with open registers, upcoming or in progress, and unassigned classes.",
      "Review the register status and any verified QR check-ins shown for each class."
    ],
    "note": "A register becomes pending when its class ends and the register is still open. Learner absences require separate confirmation."
  },
  {
    "id": "collect-sf2",
    "title": "Review submitted SF2 worksheets",
    "roles": ["DEPARTMENT_HEAD"],
    "nav": "sf2Nav",
    "keywords": ["collect sf2", "sf2 submissions", "sf2 awaiting collection", "mark sf2 collected"],
    "steps": [
      "Open Reports → SF2 Monitoring.",
      "Choose Awaiting collection in Submission status.",
      "Download the supporting worksheet and use Mark collected after reviewing the submission."
    ],
    "note": "The collection action requires a live connection and uses the worksheet submitted by the Class Adviser."
  },
  {
    "id": "schedule",
    "title": "Find the class timetable",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "schedulesNav",
    "keywords": [
      "timetable",
      "weekly timetable",
      "teaching schedule",
      "class schedule",
      "schedules",
      "lesson period",
      "where is my class",
      "subject schedule",
      "advisory class"
    ],
    "steps": [
      "Open My Timetable as a Teacher or Department Schedules as a Department Head.",
      "Choose a date in the week you need. Use Class timetable, Weekly view or List view to check subjects, times and assignments.",
      "Open Date-specific changes to review temporary coverage and cancellations for the selected week."
    ],
    "note": "Teachers view their authorized schedules. Department Heads manage classes in their own department."
  },
  {
    "id": "schedule-create",
    "title": "Create a class schedule",
    "roles": [
      "DEPARTMENT_HEAD"
    ],
    "nav": "schedulesNav",
    "keywords": [
      "add class",
      "add a class",
      "add a class schedule",
      "create a class schedule",
      "create class",
      "new class",
      "add schedule",
      "create schedule",
      "class period",
      "make schedule",
      "schedule class"
    ],
    "steps": [
      "Open Department Schedules and select New department class.",
      "Choose the grade, section, subject, teacher, room, meeting days and time before saving.",
      "Resolve class, teacher and classroom conflict warnings before saving.",
      "Department Heads can use Assign Subject Teachers for unassigned department classes with eligible teachers."
    ],
    "note": "Only School Admins configure school-wide timetable templates, operating days and calendar settings."
  },
  {
    "id": "teacher-assignment",
    "title": "Assign a teacher to a class",
    "roles": [
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "schedulesNav",
    "keywords": [
      "assign teacher",
      "unassigned class",
      "class assignment",
      "teacher coverage",
      "manage class",
      "teacher schedule conflict"
    ],
    "steps": [
      "Department Head: open Department Schedules and select Assign teachers to choose unassigned classes in your department.",
      "Choose an eligible Subject Teacher and select Assign teacher. Check the saved result and teacher name in the timetable."
    ],
    "note": "Department Heads cannot assign across department boundaries."
  },
  {
    "id": "student-account",
    "title": "Request or manage student portal accounts",
    "roles": [
      "TEACHER",
      "SCHOOL_ADMIN"
    ],
    "nav": "studentsNav",
    "keywords": [
      "student account",
      "learner login",
      "account request",
      "student sign up",
      "student portal",
      "student password",
      "activate student"
    ],
    "steps": [
      "Teachers open My Students and choose Account Requests. School Admins open Student records and choose Portal accounts in the People navigation.",
      "Teachers can request new logins, password resets or reactivation for their assigned learners, individually or in authorized batches.",
      "School Admins review requests and can create, reactivate, reset or suspend student accounts. A teacher request does not immediately issue credentials.",
      "Use the Portal Accounts request history to track pending and completed decisions."
    ],
    "note": "A learner enrolled in Attendigo does not necessarily have an active student login. Never share temporary passwords with Help Guide."
  },
  {
    "id": "guardian",
    "title": "Review guardian information",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN"
    ],
    "nav": "studentsNav",
    "keywords": [
      "guardian",
      "parent",
      "mother",
      "father",
      "parent contact",
      "guardian contact",
      "guardian phone",
      "guardian details",
      "family details"
    ],
    "steps": [
      "Open an authorized student roster and find the learner.",
      "Choose Manage guardians on the learner row to view approved Guardian contacts and Request history.",
      "Select Request change, then Add secondary guardian, Change primary guardian or Correct primary contact; provide the requested information and reason.",
      "Submit the request for authorized review before assuming the guardian change is effective."
    ],
    "note": "SF1 family information, student primary contact, approved guardians and parent portal accounts are not interchangeable."
  },
  {
    "id": "password",
    "title": "Sign in and account security",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN",
      "GATE_KEEPER"
    ],
    "nav": "accountMenuButton",
    "keywords": [
      "password",
      "login",
      "log in",
      "cannot sign in",
      "account locked",
      "forgot password",
      "change password",
      "profile",
      "security",
      "sign out"
    ],
    "steps": [
      "Open your account menu and choose Change password.",
      "Enter your current and new passwords in the Change password form, then check the result after saving.",
      "For an inaccessible account, follow the available recovery instructions or contact the School Admin.",
      "Never share a password, QR private token or recovery code with the help assistant."
    ],
    "note": "The assistant cannot see or reset passwords or bypass security checks."
  },
  {
    "id": "technical",
    "title": "Troubleshoot a screen or error",
    "roles": [
      "TEACHER",
      "DEPARTMENT_HEAD",
      "SCHOOL_ADMIN",
      "GATE_KEEPER"
    ],
    "nav": "connectionStatus",
    "keywords": [
      "error",
      "blank",
      "not showing",
      "loading",
      "does not work",
      "refresh",
      "internet",
      "offline",
      "sync issue",
      "bug",
      "stuck",
      "failed",
      "hindi gumagana",
      "problema"
    ],
    "steps": [
      "Check the connection status and any warning shown by Attendigo.",
      "Open Attendance Sync Center and check This device for waiting, review or confirmed work. Saved on this device means storage succeeded; it does not mean the school has confirmed attendance.",
      "Use Refresh status to check the connection. Reconnect with the same school account and use Sync this device, then check the acknowledgment and any review reason. Keep saved browser data while work is pending.",
      "If a QR opens a sign-in page while your portal is already signed in, return to that same browser or installed app and use its scanner. Record a persistent error and the affected menu for your School Admin or support."
    ],
    "note": "Do not paste learner records, passwords or private QR tokens into the help chat."
  },
  {
    "id": "school-settings",
    "title": "Manage school configuration",
    "roles": [
      "SCHOOL_ADMIN"
    ],
    "nav": "schedulesNav",
    "keywords": [
      "school timetable settings",
      "timetable settings",
      "school settings",
      "operating days",
      "timetable template",
      "school holiday",
      "period times",
      "school calendar",
      "configure school"
    ],
    "steps": [
      "Sign in as School Admin and open School Schedule Settings → Bell & calendar settings.",
      "Set Operating days and configure Daily timetable templates and period times.",
      "Review special calendar events, holidays, suspensions or shortened days as available.",
      "Save the settings and check affected class schedules."
    ],
    "note": "Timetable settings are school-admin-only and are not the same as SF2 attendance calculations."
  },
{
  "id": "classroom-toolkit",
  "title": "Find and use the Classroom Toolkit",
  "roles": [
    "TEACHER"
  ],
  "nav": "classroomToolkitNav",
  "keywords": [
    "classroom toolkit",
    "classroom tools",
    "classroom view",
    "focus mode",
    "classroom presentation"
  ],
  "steps": [
    "Open Classroom Toolkit under Teaching & Classes.",
    "Choose a tool from the gallery. For classroom activities, choose an assigned class when prompted.",
    "Use the tool's own controls. Focus Mode projects the selected tool; exit Focus Mode to change tools.",
    "Check the lesson and participants before starting a live activity."
  ],
  "note": "Guide assistance is hidden during Focus Mode. It never starts a live activity or changes attendance."
},
{
  "id": "classroom-timer",
  "title": "Use Timer & Stopwatch",
  "roles": [
    "TEACHER"
  ],
  "nav": "classroomToolkitNav",
  "keywords": [
    "timer",
    "stopwatch",
    "countdown",
    "classroom timer"
  ],
  "steps": [
    "Open Classroom Toolkit.",
    "Choose Timer & Stopwatch.",
    "Choose a countdown or stopwatch and use its start, pause and reset controls."
  ],
  "note": "The teacher controls the timer. The guide never starts it."
},
{
  "id": "classroom-groups",
  "title": "Use Quick Group Maker",
  "roles": [
    "TEACHER"
  ],
  "nav": "classroomToolkitNav",
  "keywords": [
    "group maker",
    "quick group maker",
    "random groups",
    "make teams",
    "make pairs"
  ],
  "steps": [
    "Open Classroom Toolkit and choose Quick Group Maker or Group Maker.",
    "Select the correct class meeting and review eligible participants. With live class integration, only learners marked present are grouped.",
    "Choose Teams or Pairs and review the generated groups."
  ],
  "note": "The guide never changes attendance or generates groups automatically."
},
{
  "id": "classroom-picker",
  "title": "Use Smart Recitation Picker",
  "roles": [
    "TEACHER"
  ],
  "nav": "classroomToolkitNav",
  "keywords": [
    "smart recitation picker",
    "recitation picker",
    "name picker",
    "spin the wheel",
    "student picker"
  ],
  "steps": [
    "Open Classroom Toolkit and choose Smart Recitation Picker or Name Picker.",
    "Select the correct class and, when the register is available, its meeting. Check which learners are eligible.",
    "Use the picker to choose a learner and review the result. Start a new round to make earlier selections eligible again."
  ],
  "note": "The guide never chooses learners or changes records."
},
{
  "id": "lunch-qr-presenter",
  "title": "Present a staff Lunch QR",
  "roles": [
    "TEACHER"
  ],
  "nav": "teacherLunchQrNav",
  "keywords": [
    "present lunch qr",
    "generate lunch qr",
    "lunch qr presenter"
  ],
  "steps": [
    "Open My lunch QR. The presenter workspace is available only when authorized.",
    "Select AM Out or PM In while connected. Wait for Lunch QR ready offline for that slot. Check for Saved on this device and enable precise location.",
    "When authorized, use Generate secure QR. Other staff open My Attendance → Scan lunch QR in their own signed-in Attendigo. Displaying the code does not record the presenter's attendance.",
    "If either phone is offline, use prepared staff access. Reconnect and check My Attendance. Offline scans require independent review before DTR confirmation."
  ],
  "note": "Only assigned presenters may display codes. The guide does not generate, copy or expose QR tokens."
},
{
  "id": "lunch-self",
  "title": "Record your own lunch attendance as presenter",
  "roles": [
    "TEACHER"
  ],
  "nav": "teacherLunchQrNav",
  "keywords": [
    "my lunch attendance",
    "record my lunch out",
    "record my lunch in",
    "presenter self attendance",
    "presenter lunch attendance",
    "presenter self attendance lunch"
  ],
  "steps": [
    "Open My lunch QR and find My lunch attendance.",
    "Review the status and your authorized AM Out or PM In action. Your device location and presenter authorization are checked.",
    "Use Record My Lunch Out or Record My Lunch In yourself when eligible. Offline, wait for device storage confirmation. Reconnect and check My Attendance for independent review before trying again."
  ],
  "note": "The guide never records punches or bypasses location validation."
}
];
  const WORKSPACE_TOURS = [
    ['SUPER_ADMIN', 'platform', 'Platform administration', 'platformOverviewHeading', [
      ['platformHelpCenter', 'Help Intelligence Center', 'Open Help Intelligence Center from the platform overview to review guide status and approvals.']
    ]],
    ['SCHOOL_ADMIN', 'school-admin', 'School administration workspace', 'dashboardNav', [
      ['adminFollowupHeading', 'Needs review', 'Open the relevant pending register, DTR, offline scan or approval queue. For Principal SDO coordination, use Administrative Requests in the menu.'],
      ['adminClassHeading', 'Today’s class attendance', 'The counters open the corresponding filtered class register list for the Philippine school date.'],
      ['adminEnrollmentLink', 'Enrolled learners', 'Open the enrollment list for your school’s active school year.']
    ]],
    ['PRINCIPAL', 'principal', 'Principal dashboard', 'principalOverviewNav', [
      ['reportDate', 'Report date', 'Choose the reporting date before interpreting the school overview.'],
      ['principalMyWorkspace', 'My account', 'Use My account for your QR badge or personal attendance, leave and Official Business.']
    ]],
    ['DEPARTMENT_HEAD', 'department-head', 'Department priorities', 'dashboardNav', [
      ['departmentHeadOverview', 'Department overview', 'Review the department summary before opening an available staff or scheduling workspace.']
    ]],
    ['TEACHER', 'teacher', 'My teaching day', 'dashboardNav', [
      ['axStaffDashboardTitle', 'Teaching dashboard', 'Review your assigned learners and confirmed class attendance.']
    ]],
    ['GATE_KEEPER', 'gatekeeper', 'Gate verification workspace', 'studentsNav', [
      ['gateScannerHeading', 'Gate scanner', 'Choose the badge type and verify the registered photo before confirming the scan.']
    ]],
    ['STUDENT', 'student', 'Student class check-in', 'studentWelcome', [
      ['studentQrEntryTitle', 'Class Check-in', 'Open Check-in and follow the directions shown for your teacher’s current QR code.'],
      ['connectionStatus', 'Attendance Sync Center', 'Open the sync center to distinguish a pending check-in from a server-confirmed record.']
    ]],
    ['PARENT', 'parent', 'Linked learners and attendance', 'parentChildrenHeading', [
      ['parentChildSelect', 'Linked learner', 'Select an approved linked learner to view their school information.'],
      ['parentAttendanceDate', 'Attendance date', 'Use the date filter to review attendance for the selected learner.']
    ]]
  ];
  const workspaceAnchors = {};
  for (const [role, key, title, nav, fields] of WORKSPACE_TOURS) {
    const id = 'workspace-' + key;
    topics.push({
      id, title, roles: [role], nav, workspace: true,
      keywords: [title, key.replaceAll('-', ' ') + ' workspace', 'sidebar menu', 'navigation', 'find a feature'],
      steps: ['Start from the highlighted workspace.', ...fields.map(([, , instruction]) => instruction)],
      note: 'The guide highlights controls. You choose any action yourself.'
    });
    workspaceAnchors[id] = fields.map(([anchor, label, instruction]) => ['#' + anchor, label, instruction]);
  }
  // Independently source-reviewed module walkthroughs.
  const WORKFLOW_TOURS = [
    {
      ...topics.find(topic => topic.id === 'password'),
      dialog: 'accountProfileDialog',
      dialogClose: 'closeAccountProfile',
      start: 'Open your account menu using the highlighted control.',
      anchors: [
        ['settingsMenuButton', 'Change password', 'Choose Change password to open your own account profile.'],
        ['accountCurrentPassword', 'Current password', 'Enter your current password privately in the form.'],
        ['accountNewPassword', 'New password', 'Enter a new password of at least 12 characters.'],
        ['accountPasswordForm', 'Update password', 'Use Update password yourself and read the result. Changing your password signs out your other sessions.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'technical'),
      dialog: 'attendanceSyncDialog',
      dialogClose: 'ascClose',
      start: 'Open Attendance Sync Center from the connection control.',
      anchors: [
        ['ascNetwork', 'Server connection', 'Check whether this device can reach the school server and review its offline readiness.'],
        ['ascRefresh', 'Refresh status', 'Use Refresh status to check for a current server response.'],
        ['ascQueueList', 'This device', 'Check which records are waiting or need review. Compare with your existing attendance before retrying a scan.'],
        ['ascSyncNow', 'Sync this device', 'Reconnect with the same school account and send pending records yourself. Check the server acknowledgment and review reason; a Lunch QR receipt still requires independent attendance review.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'classroom-toolkit'),
      anchors: [
        ['#classroomToolkit .ctk-catalogue', 'Classroom tools', 'Filter or search the gallery and open the tool you want to use. Use All tools inside a tool to return to the gallery.'],
        ['#classroomToolkit [data-field="class"]', 'Class for this activity', 'Choose an assigned class for tools that use a roster. Confirm the class and participants before opening any live activity.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'classroom-timer'),
      anchors: [
        ['#classroomToolkit .ctk-card-main[data-tool="timer"]', 'Timer & Stopwatch', 'Open Timer & Stopwatch. Use All tools to return to the gallery if another tool is open.'],
        ['#classroomToolkit .ctk-timer-panel [aria-label="Timer type"]', 'Timer type', 'Choose Countdown or Stopwatch. For a countdown, select a preset or set a custom duration.'],
        ['#classroomToolkit .ctk-timer-panel [data-action="timer-start"]', 'Start or pause', 'Start or pause the clock yourself. Use Reset to start over.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'classroom-groups'),
      anchors: [
        ['#classroomToolkit .ctk-card-main[data-tool="groups"]', 'Quick Group Maker', 'Open the group tool. Use All tools to return to the gallery if another tool is open.'],
        ['#classroomToolkit [data-field="class"]', 'Class for this activity', 'Choose an assigned class and its meeting. When attendance is connected, refresh the register if needed. Only learners marked present are grouped.'],
        ['#classroomToolkit .ctk-workspace [data-field="group-mode"]', 'Create Teams or Pairs', 'Choose Teams or Pairs. For teams, review the available size setting and check who is included.'],
        ['#classroomToolkit .ctk-workspace [data-action="groups-make"]', 'Make groups', 'Create the groups yourself and review who was assigned to each group.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'classroom-picker'),
      anchors: [
        ['#classroomToolkit .ctk-card-main[data-tool="picker"]', 'Smart Recitation Picker', 'Open the picker. Use All tools to return to the gallery if another tool is open.'],
        ['#classroomToolkit [data-field="class"]', 'Class for this activity', 'Choose the assigned class. When the class register is available, select the correct meeting and check who is eligible.'],
        ['#classroomToolkit .ctk-workspace [data-action="picker-pick"]', 'Pick a learner', 'Use Spin the wheel or Pick a name to draw a learner yourself. Check the result and the remaining count.'],
        ['#classroomToolkit .ctk-workspace [data-action="picker-reset"]', 'Start a new round', 'Use Start a new round when you want to make earlier selections eligible again.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'section'),
      adviserOnly: true,
      dialog: 'studentBatchModal',
      dialogClose: 'closeStudentBatch',
      anchors: [
        ['studentRows', 'Learner roster', 'Filter the roster and select the specific learners you intend to move.'],
        ['studentBatchAction', 'Move to an existing grade / section', 'Choose Move to an existing grade / section, then select Apply to open the batch dialog.'],
        ['batchGrade', 'Destination grade', 'Check the selected learners in the dialog and choose the authorized grade.'],
        ['batchSection', 'Destination section', 'Choose the destination section available within your scope.'],
        ['confirmStudentBatch', 'Review and apply changes', 'Review the learner list and destination before applying. Check the refreshed roster after the server confirms the move.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'schedule'),
      roles: ['TEACHER','DEPARTMENT_HEAD'],
      anchors: [
        ['weeklyScheduleAsOf', 'Week containing', 'Choose a date in the school week you want to see.'],
        ['weeklyGradeFilter', 'Grade level', 'Filter by grade and section if needed.'],
        ['weeklyTimetableWorkspace', 'Weekly timetable', 'Use Weekly view or List view to check the subject, section and time. Teachers see their own authorized assignments.'],
        ['datedScheduleList', 'Changes for the selected week', 'Open Date-specific changes to see temporary coverage, time changes or cancellations for this week.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'teacher-assignment'),
      roles: ['DEPARTMENT_HEAD'],
      dialog: 'teacherAssignmentOverlay',
      dialogClose: 'teacherAssignmentClose',
      anchors: [
        ['scheduleAssignmentShortcut', 'Assign teachers', 'Open Assign teachers from Department Schedules.'],
        ['teacherAssignmentClasses', 'Unassigned class schedules', 'Select the unassigned classes in your department that need the same teacher.'],
        ['teacherAssignmentTeacher', 'Subject Teacher', 'Choose an eligible Subject Teacher.'],
        ['teacherAssignmentSave', 'Assign teacher', 'Review the selection, then assign the classes yourself. Check the server result and the assigned teacher in the timetable.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'guardian'),
      roles: ['TEACHER','SCHOOL_ADMIN'],
      adviserOnly: true,
      dialog: 'guardianStudentDialog',
      dialogClose: 'guardianDialogClose',
      anchors: [
        ['studentRows', 'Learner roster', 'Find the learner, open Actions on their row, then select Manage guardians.'],
        ['guardianContacts', 'Guardian contacts', 'Review the approved contacts and check History for prior requests.'],
        ['guardianRequestTab', 'Request change', 'Open Request change and select the applicable request type.'],
        ['guardianChangeForm', 'Guardian change request', 'Enter the name, mobile number, relationship and reason. Submit the request yourself and check History for a decision before using the proposed contact.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'leave-credits'),
      dialog: 'staffLeaveDialog',
      dialogClose: 'leaveClose',
      anchors: [
        ['leaveBody', 'Leave records', 'Use My Leave, or the personal leave list if it is already open, to check application status. Request your certified credit balance from authorized DepEd HR or school personnel.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'form48-admin'),
      anchors: [
        ['form48Employee', 'Individual employee', 'Select the employee whose Form 48 you are authorized to review.'],
        ['form48Month', 'Report month', 'Select the reporting month and choose Preview individual.'],
        ['form48SummaryStrip', 'Monthly DTR summary', 'Review verified punches and incomplete days. Use Review attendance & work schedule or Scan evidence when a date needs investigation.'],
        ['form48Print', 'Print / Save PDF', 'Check the prepared report before printing both copies. Leave missing evidence unresolved until authorized review.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'student-account'),
      followView: 'studentAccounts',
      anchors: [
        ['adminStudentAccountsLink', 'Portal accounts', 'Open Portal accounts in the People navigation above Student records.', 'SCHOOL_ADMIN'],
        ['studentAccountsTab', 'Account Requests', 'Open Account Requests in My Students.', 'TEACHER'],
        ['sapSearch', 'Find a learner', 'Search for the learner and verify their class and account status.'],
        ['sapRows', 'Account directory', 'Choose the action offered for this learner. Teachers submit requests. School Admins manage authorized accounts. Confirm the learner and action in the dialog before proceeding.'],
        ['sapRequestRows', 'Account requests', 'Check pending requests and Request history. A teacher request does not issue a password.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'official-business'),
      roles: ['TEACHER','DEPARTMENT_HEAD'],
      start: 'Open Official Business or Department OB Requests in My Attendance.',
      anchors: [
        ['obNew', 'Submit My Official Business request', 'Expand the request form for your own Official Business.'],
        ['obForm', 'Request details', 'Enter Purpose, Destination and both start and end dates and times in Philippine time. Check them before selecting Submit OB request yourself.'],
        ['obList', 'Requests and decisions', 'Use My OB Requests if you are a Department Head. Check recommendation, Principal authorization and completion in the request record.']
      ]
    },
    {
      id: 'school-admin-personal-ob',
      title: 'Request personal Official Business',
      roles: ['SCHOOL_ADMIN'],
      nav: 'myGateAttendanceNav',
      keywords: ['official business','ob request','my official business','personal ob'],
      start: 'Open Personal Attendance & DTR, then find My Official Business.',
      anchors: [
        ['obNew', 'Submit My Official Business request', 'Expand the application in your personal attendance workspace.'],
        ['obForm', 'Request details', 'Enter Purpose, Destination and the Philippine start and end dates and times before selecting Submit OB request yourself.'],
        ['obList', 'My Official Business', 'Review your own Principal decisions and completion status. Use the applicable gate verification procedure for approved OB.']
      ]
    },
    {
      id: 'platform-reliability',
      title: 'Review System Health and recovery evidence',
      roles: ['SUPER_ADMIN'],
      nav: 'platformReliabilityNav',
      keywords: ['system health', 'reliability', 'backup evidence', 'incidents'],
      anchors: [
        ['platformReliabilityFiltersToggle', 'Filters & date range', 'Open this panel to show the incident and date filters.'],
        ['platformReliability_status', 'Incident status', 'Choose Open to focus on active incidents, or keep All statuses to include resolved incidents.'],
        ['platformReliability_schoolId', 'School filter', 'Optionally select a school and observed date range, then select Apply filters.'],
        ['platformReliabilityResults', 'Operational evidence', 'Review observation timestamps and recovery evidence. Check whether independent retrieval and isolated restore were verified before treating the archive as recoverable.']
      ]
    },
    {
      id: 'platform-schools',
      title: 'Find a registered school',
      roles: ['SUPER_ADMIN'],
      nav: 'platformSchoolsNav',
      keywords: ['school directory', 'registered school', 'school status'],
      anchors: [
        ['platformDirectoryFilter', 'School status', 'Select All schools or Active schools to filter the directory.'],
        ['platformSchoolRows', 'School directory', 'Check the school name, code and status before choosing any action. Deactivation and permanent deletion are separate actions.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'school-settings'),
      start: 'Open School Schedule Settings.',
      anchors: [
        ['scheduleSettingsTab', 'Bell & calendar settings', 'Open Bell & calendar settings to review school-wide hours, templates and special operating dates.'],
        ['operatingDaysForm', 'Operating days', 'Review and save the usual operating days before editing one-off calendar dates.'],
        ['timetableTemplateForm', 'Daily timetable template', 'Give the template a name, add class periods and check their ordering and times before saving.'],
        ['calendarExceptionForm', 'Special calendar date', 'Select the date and exception type. For special classes, select the schedules that operate on that date. Learner suspension requires a published Principal memorandum.'],
        ['calendarExceptionList', 'Saved calendar dates', 'Verify that the date and exception appear after saving.']
      ]
    },
    {
      ...topics.find(topic => topic.id === 'schedule-create'),
      start: 'Open Department Schedules for your department.',
      anchors: [
        ['showScheduleForm', 'New department class', 'Open New department class to start a recurring schedule within your department.'],
        ['periodName', 'Schedule label', 'Choose a saved timetable block or enter the label and the start and end times.'],
        ['periodSubject', 'Subject', 'Choose the subject, then verify the grade, section, meeting days and any teacher assignment.'],
        ['saveScheduleButton', 'Save class schedule', 'Review the form and choose Save class schedule yourself. Resolve any conflict shown by the server before retrying.']
      ]
    },
    {
      id: 'school-admin-staffing',
      title: 'Resolve an unassigned class in the Staffing queue',
      roles: ['SCHOOL_ADMIN'],
      nav: 'schedulesNav',
      keywords: ['staffing queue', 'classes without a teacher', 'staffing override', 'assign teacher'],
      start: 'Open School Schedule Settings or use Classes without a teacher on the operations dashboard.',
      anchors: [
        ['adminStaffingStatus', 'Today’s staffing status', 'Check that the list has loaded for the Philippine school day. The queue shows today’s unassigned classes.'],
        ['scheduleRows', 'Staffing queue', 'Select an eligible Subject Teacher and choose Assign. In Confirm staffing override, enter a reason of 10–500 characters and select Assign teacher yourself. Verify that the assigned class leaves the queue.']
      ]
    },
    {
      "id": "class-attendance",
      "steps": [
        "Open Class Attendance for your assigned subject or advisory section.",
        "Choose the class and date. Record one verified status per learner. Accepted class QR check-ins fill unmarked cells; learners scan the teacher’s class QR, not the other way around.",
        "Review synchronization, open Class Record to save or queue marks, and finalize only after all learners are accounted for. A learner scan saved offline stays pending until the school server accepts it; a review item needs the teacher's attention.",
        "Verify server-confirmed finalization; a queued sign-off is not official. Reopen only for authorized corrections."
      ],
      "anchors": [
        [
          "mfPeriod",
          "Class / Subject",
          "Choose the assigned class."
        ],
        [
          "mfDate",
          "Attendance date",
          "Check the date."
        ],
        [
          "mfRows",
          "Attendance Sheet",
          "Mark actual attendance. Unmarked is not absent; accepted class QR check-ins fill unmarked cells."
        ],
        [
          "mfSyncStrip",
          "Sync status",
          "Distinguish saved on device, pending sync and server-confirmed attendance."
        ],
        [
          "mfSync",
          "Save attendance",
          "Open Class Record yourself to save or securely queue marks."
        ],
        [
          "mfFinalize",
          "Finalize Day",
          "Finalize only when every learner has a synced mark or accepted QR check-in. Verify the official result."
        ]
      ]
    },
    {
      "id": "monitor-class-registers",
      "anchors": [
        [
          "classQrAttendanceFilter",
          "Class registers",
          "Filter finalized, ended with open registers, upcoming or in progress, and unassigned classes."
        ],
        [
          "classRows",
          "Register status",
          "Review actual register status and verified QR check-ins. No QR session does not mean absence."
        ]
      ]
    },
    {
      "id": "gatekeeper-scan",
      "steps": [
        "Open Gate scanner with your authorized Gatekeeper account.",
        "Select the badge type, scan one badge at a time, and verify the registered identity and photograph before confirming.",
        "Prepare this same device while connected before an outage. Offline scans need current prepared access and saved identity evidence. Confirm the available movement or save for review; wait for the device to report that storage succeeded.",
        "Reconnect with the same Gatekeeper account and check the server result. A pending offline observation or movement is not a confirmed DTR entry; the dedicated offline scanner sends observations for authorized review.",
        "If a server response is lost, keep the scan open and retry its existing confirmation after reconnecting. If pending scans cannot be read, reopen the scanner and keep saved browser data; do not guess the next movement."
      ],
      "anchors": [
        [
          "studentScannerToggle",
          "Open scanner",
          "Open the scanner yourself and permit camera access when necessary."
        ],
        [
          "studentScannerPanel",
          "Verify the badge",
          "Select the badge type and verify the identity and registered photo before confirming. Offline, use the prepared evidence and read the saved or review result. A storage error means the scan has not been saved."
        ]
      ]
    },
    {
      "id": "principal-leave-decision",
      "title": "Review and decide staff leave",
      "roles": [
        "PRINCIPAL"
      ],
      "nav": "principalApprovalsNav",
      "keywords": [
        "leave approvals",
        "approve leave",
        "disapprove leave",
        "principal leave approval",
        "staff leave decision"
      ],
      "start": "Open Approvals to review staff leave.",
      "anchors": [
        [
          "principalLeaveQueueButton",
          "Leave approvals",
          "Select Leave approvals to see staff requests awaiting your decision."
        ],
        [
          "principalLeaveInbox",
          "Review and decide",
          "Review the application and Department Head recommendation. Choose Approve leave or Disapprove leave and confirm yourself. Your own application is routed through SDO coordination."
        ]
      ]
    },
    {
      "id": "principal-ob-decision",
      "title": "Review Official Business approvals",
      "roles": [
        "PRINCIPAL"
      ],
      "nav": "principalApprovalsNav",
      "keywords": [
        "official business approvals",
        "approve ob",
        "authorize official business",
        "ob management center",
        "ob completion"
      ],
      "start": "Open Approvals and review the OB Management Center.",
      "anchors": [
        [
          "principalObSummaryGrid",
          "OB status",
          "Review authorization, recommendation, end time verification and coverage separately."
        ],
        [
          "principalObSearch",
          "Find a request",
          "Search the authorized queue."
        ],
        [
          "principalObPending",
          "Action queue",
          "Review pending actions; use All history to review past decisions."
        ],
        [
          "principalObApprovalList",
          "Review the request",
          "Check dates, coverage and conflicts. Sign the physical Locator Slip when required before authorization. Approval and completion are separate decisions."
        ]
      ]
    },
    {
      "id": "teacher-ecr-assessments",
      "title": "Record assessments and submit term grades",
      "roles": [
        "TEACHER"
      ],
      "nav": "ecrNav",
      "keywords": [
        "ecr",
        "e class record",
        "electronic class record",
        "encode scores",
        "add assessment",
        "add quiz",
        "submit term grades"
      ],
      "anchors": [
        [
          "ecrGuideClass",
          "Assigned subject or advisory section",
          "Select your assigned academic subject. Intervention and guidance use separate assessment workflows."
        ],
        [
          "ecrGuideTerm",
          "Grading period",
          "Choose the correct term."
        ],
        [
          "ecrGuideAssessmentTab",
          "Assessments",
          "Open Assessments. Use Add written work, Add task or the required examination component."
        ],
        [
          "ecrGuideAddWritten",
          "Add written work",
          "Enter the assessment name, highest possible score and actual scores. Blank is not zero."
        ],
        [
          "ecrGuideSaveAssessment",
          "Save assessment",
          "Review then save yourself. Offline drafts must synchronize before official submission."
        ],
        [
          "ecrGuideGradeSheetTab",
          "Grade sheet",
          "Review weights, grades and incomplete results."
        ],
        [
          "ecrGuideTermGradesTab",
          "Term grades",
          "Review submission readiness."
        ],
        [
          "ecrGuideSubmit",
          "Submit term grades",
          "Submit only when all grades are ready and server-confirmed. Online submission locks the record."
        ]
      ]
    },
    {
      "id": "dh-grading-rules",
      "title": "Set the applicable JHS grading rule",
      "roles": [
        "DEPARTMENT_HEAD"
      ],
      "nav": "ecrNav",
      "keywords": [
        "jhs grading rules",
        "grading rule",
        "select grading rule",
        "apply grading rule",
        "program guideline",
        "grading weights"
      ],
      "anchors": [
        [
          "ecrGuideClass",
          "Assigned subject",
          "Choose the subject in your department."
        ],
        [
          "ecrGuideTerm",
          "Grading period",
          "Check the term and school year."
        ],
        [
          "ecrGuideRuleChoice",
          "Grading rule",
          "If a rule is not set, choose the correct learning area or documented program guideline."
        ],
        [
          "ecrGuideApplyRule",
          "Apply grading rule",
          "Verify the official reference and weights, then apply the rule yourself online. Do not invent or silently change confirmed rules."
        ]
      ]
    },
    {
      "id": "teacher-sf9-report",
      "title": "Prepare and share an SF9 report",
      "roles": [
        "TEACHER"
      ],
      "nav": "sf9Nav",
      "keywords": [
        "sf9",
        "sf 9",
        "learner progress report",
        "report card",
        "download sf9 excel",
        "share grades",
        "adviser comment"
      ],
      "anchors": [
        [
          "sf9GuideClass",
          "Advisory section",
          "Choose your assigned advisory section."
        ],
        [
          "sf9GuideLearner",
          "Learner",
          "Select the learner and review submitted grades and attendance. Do not infer missing grades or unresolved TLE policy."
        ],
        [
          "sf9GuideActions",
          "Report actions",
          "Review attendance preparation, then download SF9 Excel or Print / Save PDF. These are draft outputs for verification."
        ],
        [
          "sf9GuideSharing",
          "Parent grade review",
          "Save the adviser comment, choose the term and share verified submitted grades yourself. Review acknowledgment status."
        ]
      ]
    },
    {
      "id": "dtr",
      "steps": [
        "Open your own authorized attendance and DTR workspace.",
        "Choose the date range and view actual verified AM/PM punches, OB/leave remarks and missing punches.",
        "Request authorized correction for discrepancies. A missing punch does not by itself establish absence."
      ],
      "anchors": [
        [
          "myGateFrom",
          "From date",
          "Choose the first date."
        ],
        [
          "myGateTo",
          "To date",
          "Choose the last date."
        ],
        [
          "myGateApply",
          "View attendance",
          "Review the verified entries and remarks. Request correction instead of inventing a punch."
        ]
      ]
    },
    {
      "id": "gate-scan",
      "steps": [
        "Open your personal gate records and DTR workspace.",
        "Select the date range and review verified gate scans. Signing into Attendigo does not create a punch.",
        "Report discrepancies through authorized review. Do not repeat a scan merely to fill a missing entry."
      ],
      "anchors": [
        [
          "myGateFrom",
          "From date",
          "Choose the beginning of the period."
        ],
        [
          "myGateTo",
          "To date",
          "Choose the last date."
        ],
        [
          "myGateApply",
          "View attendance",
          "Review actual gate records and their verification state."
        ]
      ]
    },
    {
      "id": "sf2",
      "steps": [
        "Open Reports → SF2 Attendance Report (Teacher) or SF2 Monitoring (Department Head). Select the month, authorized grade, section and report type before previewing.",
        "Only assigned Class Advisers confirm full-day absences after reviewing the supporting evidence. Resolve unrecorded learner-days before submitting the SF2 preparation worksheet for school verification against the LIS-issued SF2.",
        "Subject Teachers choose an assigned subject and download its Subject Attendance Report. X means confirmed absence in that subject; gray means unrecorded, not absent. Subject attendance alone does not establish whole-day absence.",
        "Department Heads review attendance in their authorized scope and collect submitted Class Adviser worksheets. They do not submit the adviser's preparation."
      ],
      "anchors": [
        [
          "sf2Month",
          "Reporting month",
          "Select the month."
        ],
        [
          "sf2Grade",
          "Grade level",
          "Choose an authorized grade."
        ],
        [
          "sf2Section",
          "Section",
          "Select an authorized section and report type."
        ],
        [
          "sf2PreviewButton",
          "Preview attendance",
          "Review the authorized class or advisory evidence. Class Advisers reconcile learner-days; Subject Teachers review only their selected subject. Gray means unrecorded, not absent. Department Heads monitor and collect, not submit for the adviser. Gate scans alone do not establish absence; use the LIS-issued SF2 for official submission."
        ]
      ]
    },
    {
      "id": "collect-sf2",
      "anchors": [
        [
          "sf2SubmissionStatus",
          "Submission status",
          "Choose Awaiting collection or Collected."
        ],
        [
          "sf2SubmissionRows",
          "Submitted worksheets",
          "Review the Class Adviser’s supporting worksheet. Mark collected yourself only after verifying it."
        ],
        [
          "refreshSf2Submissions",
          "Refresh submissions",
          "Confirm the updated collection status."
        ]
      ]
    },
    {
      "id": "lunch-qr-presenter",
      "steps": [
        "Open My lunch QR and review your current presenter assignment.",
        "Choose AM Out or PM In while connected. Wait for Lunch QR ready offline for your slot. Wait for Saved on this device before closing the tab. Generating a code requires a fresh location check.",
        "Other staff use My Attendance → Scan lunch QR in their signed-in Attendigo. When either phone is offline, prepared devices save scans for independent review. Displaying a code does not record your own attendance."
      ],
      "anchors": [
        [
          "staffLunchPresenterSlot",
          "DTR entry",
          "Choose AM Out or PM In for your authorized presenter assignment."
        ],
        [
          "staffLunchIssueQr",
          "Generate secure QR",
          "Generate it when eligible and within the department area. Other staff scan in My Attendance using their own signed-in accounts; this does not record your own punch."
        ]
      ]
    },
    {
      "id": "lunch-self",
      "steps": [
        "Open My lunch QR and find My lunch attendance.",
        "Confirm your own authorized AM Out or PM In action. You can reopen the same browser while your saved pass is valid. Offline punches require precise location and independent review after synchronization.",
        "Read the result and check My Attendance if confirmation is uncertain. Do not record both entries at once or treat a saved offline scan as a verified DTR entry."
      ],
      "anchors": [
        [
          "staffLunchSelfOut",
          "Record My Lunch Out",
          "Confirm your own AM Out only when eligible."
        ],
        [
          "staffLunchSelfIn",
          "Record My Lunch In",
          "Confirm your own PM In only when eligible. Verify the recorded result; do not record both events at once."
        ]
      ]
    },
    {
      "id": "lunch-qr-scan",
      "title": "Scan and synchronize your staff Lunch QR",
      "roles": ["TEACHER", "DEPARTMENT_HEAD", "SCHOOL_ADMIN"],
      "nav": "myGateAttendanceNav",
      "keywords": ["lunch qr", "scan lunch qr", "lunch qr scanner", "lunch qr asks sign in", "lunch sign in again", "offline lunch scan", "save lunch qr", "confirm lunch attendance"],
      "steps": [
        "Open My Attendance (School Admin: Personal Attendance & DTR) and find Scan lunch QR in the same browser or installed Attendigo where you are signed in.",
        "Use Open lunch scanner for your department presenter's current code. If your phone camera opened a separate sign-in page, copy that QR link, return here, and use the paste-link option.",
        "Check your displayed staff account and confirm your own attendance. A code from an offline presenter requires prepared access and independent review even if you are connected. Read whether the server verified the DTR entry or sent the scan for review.",
        "During an outage, a previously prepared device may offer Save this scan on my device for review. Wait for Saved on this device; a storage error means nothing was saved. Keep the page open to retry, or ask the Gatekeeper.",
        "Reconnect using the same staff account and check My Attendance. The saved QR and capture time are checked by the server; an offline Lunch QR still needs independent review before it can become a verified DTR entry."
      ],
      "anchors": [
        ["staffLunchScannerCard", "Scan lunch QR", "Stay in your signed-in Attendigo. For a QR opened in another camera browser, use this card's paste-link option."],
        ["staffLunchScannerOpen", "Open lunch scanner", "Allow camera access and scan your department's current Lunch QR yourself. You will confirm your own attendance on the next page."],
        ["staffLunchScannerStatus", "Scan status", "Read the status before continuing. Prepared offline captures are saved for independent review; they do not confirm a DTR entry."]
      ]
    },
    {
      "id": "student-qr-confirm",
      "title": "Scan, confirm and synchronize class attendance",
      "roles": [
        "STUDENT"
      ],
      "nav": "studentQrEntryTitle",
      "keywords": [
        "scan teacher qr",
        "student qr",
        "class check in",
        "confirm attendance",
        "offline attendance sync",
        "pending check in"
      ],
      "start": "Start at Class Check-in with your signed-in student account.",
      "steps": [
        "Open Class Check-in inside the Student Portal you are already signed into, then scan or paste the teacher's current class QR.",
        "Check the class and confirm your own attendance. If a QR opened a separate page, use Open Student Portal to continue; after sign-in the same class QR resumes when it is still valid.",
        "Prepare the same device while connected before relying on offline scanning. A scan saved offline remains pending confirmation; an expired or denied QR may need a fresh code or teacher review.",
        "Reconnect with the same student account and synchronize. Read Pending confirmation, Needs teacher review or the confirmed result; a device save or an empty scanner does not prove attendance was accepted."
      ],
      "anchors": [
        [
          "studentScanQr",
          "Scan teacher’s QR",
          "Scan the current QR displayed by your assigned teacher inside this signed-in Student Portal. You can paste the QR if the camera is unavailable."
        ],
        [
          "studentQrConfirm",
          "Confirm attendance",
          "Check the class and confirm yourself. Do not submit a duplicate if attendance is already recorded."
        ],
        [
          "studentQrQueueStatus",
          "Sync status",
          "Saved ordinary and signed offline scans appear here. Pending confirmation awaits the server; Needs teacher review requires the teacher's attention."
        ],
        [
          "studentQrSync",
          "Sync pending check-ins",
          "Reconnect and synchronize if needed. Review confirmed records and any unresolved items."
        ]
      ]
    },
    {
      "id": "parent-grade-acknowledgement",
      "title": "Review and acknowledge shared grades",
      "roles": [
        "PARENT"
      ],
      "nav": "parentChildrenHeading",
      "keywords": [
        "grade reports",
        "parent grades",
        "acknowledge grades",
        "review report card",
        "grade acknowledgement",
        "shared grades"
      ],
      "start": "Start at My children and select the approved linked learner.",
      "anchors": [
        [
          "parentChildSelect",
          "Linked learner",
          "Select the approved linked learner."
        ],
        [
          "gradeReviewTitle",
          "Grade reports",
          "Review officially shared term grades, not an unsubmitted teacher draft."
        ],
        [
          "parentGradeReview",
          "Review and acknowledge",
          "Check subjects and report version. While connected, choose I have reviewed these grades yourself if appropriate. Previously acknowledged reports are read-only."
        ]
      ]
    },
    {
      "id": "leave",
      "title": "File and track your own leave application",
      "roles": [
        "TEACHER",
        "DEPARTMENT_HEAD",
        "SCHOOL_ADMIN"
      ],
      "nav": "staffLeaveNav",
      "dialog": "staffLeaveDialog",
      "dialogClose": "leaveClose",
      "keywords": [
        "apply for leave",
        "leave request",
        "file leave",
        "my leave",
        "leave status",
        "csc form 6",
        "sick leave",
        "vacation leave",
        "half day leave"
      ],
      "start": "Open your Leave Requests entry. School Admins use Leave Records → My Leave.",
      "steps": [
        "Open Leave Requests; School Admins open Leave Records and choose My Leave.",
        "Open New Leave Request and complete the actual leave type, dates, applicable session and required details. Review before submitting yourself.",
        "After saving, use Print prefilled CSC Form No. 6 on the application. Track the recorded recommendation and official decision; filing alone is not approval.",
        "An official credit balance comes from authorized HR records, not an inferred Attendigo balance."
      ],
      "anchors": [
        [
          "leaveBody",
          "Personal leave applications",
          "Use New Leave Request and complete the application. After saving, use Print prefilled CSC Form No. 6 and track its status. School Admins first choose My Leave. The guide does not submit or approve anything."
        ]
      ]
    },
    {
      "id": "leave-approvals",
      "title": "Recommend department leave requests",
      "roles": [
        "DEPARTMENT_HEAD"
      ],
      "nav": "staffLeaveReviewNav",
      "dialog": "staffLeaveDialog",
      "dialogClose": "leaveClose",
      "keywords": [
        "leave approvals",
        "recommend leave",
        "review leave",
        "department leave",
        "pending leave"
      ],
      "start": "Open Leave Approvals in your Department Head workspace.",
      "steps": [
        "Open the department Leave Approvals queue.",
        "Review the authorized request and applicable coverage. Record a positive recommendation or documented decline yourself.",
        "A positive recommendation goes to the Principal for a final decision. A Department Head cannot approve their own leave."
      ],
      "anchors": [
        [
          "leaveBody",
          "Department leave queue",
          "Review the request, applicable coverage and recommendation controls. Recommend or document a decline yourself. The Principal makes the final staff leave decision."
        ]
      ]
    },
    {
      "id": "admin-leave-records",
      "title": "Review school leave records",
      "roles": [
        "SCHOOL_ADMIN"
      ],
      "nav": "staffLeaveNav",
      "dialog": "staffLeaveDialog",
      "dialogClose": "leaveClose",
      "keywords": [
        "leave approvals",
        "leave records",
        "school leave",
        "principal leave",
        "official decision",
        "staff leave status"
      ],
      "start": "Open Leave Records, then School Records.",
      "steps": [
        "Open Leave Records under your school attendance management and select School Records.",
        "Review the recorded leave status and decisions. The Principal decides staff leave; the School Admin coordinates the Principal’s own SDO request and records documented official evidence where authorized.",
        "Use My Leave for your own application. A School Admin review or forwarding action is not an independent final approval."
      ],
      "anchors": [
        [
          "leaveBody",
          "School Records",
          "Review the current staff leave records and documented decisions. For the Principal’s own request, use the authorized SDO coordination workflow. My Leave is for your personal application."
        ]
      ]
    }
  ];
  const workflowAnchors={};
  for(const spec of WORKFLOW_TOURS){
    const {anchors,...definition}=spec;
    const previous=topics.find(item=>item.id===definition.id);
    const steps=definition.steps||anchors.map(([, , instruction])=>instruction);
    const guide={...definition,workflow:true,steps:steps.length>1?steps:[definition.start||'Open the highlighted feature.',...steps],note:previous?.note||'The guide is read-only. You choose each authorized action.'};
    if(previous)Object.assign(previous,guide);else topics.push(guide);
    workflowAnchors[definition.id]=anchors.map(([id,...step])=>[id.startsWith('#')?id:'#'+id,...step]);
  }
  function normalize(input) {
    return String(input == null ? '' : input).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function forRole(role) {
    return topics.filter(topic => topic.roles.includes(String(role || '')));
  }
  function availableTo(topic, identity) {
    if (!topic?.roles.includes(identity?.role)) return false;
    const adviserOnly = topic.adviserOnly || ['sf1-import','teacher-sf9-report'].includes(topic.id);
    return !adviserOnly || identity.role !== 'TEACHER' || Boolean(identity.teacherDesignations?.includes('CLASS_ADVISER'));
  }
  // High-risk instructions must never fall through to a similar, lower-
  // privilege topic (e.g. a Teacher asking to approve leave must not get
  // ordinary leave-application instructions).
  function restrictedAnswer(question, role) {
    const q = normalize(question), r = String(role || '');
    if (!['PRINCIPAL','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(r) &&
      /(?:approve|approval|recommend|official decision).{0,25}leave|leave approvals|leave approval inbox|review (?:department|staff|other|employee) leave/.test(q))
      return {title:'Leave approvals require an authorized reviewer',
        steps:['Teachers submit their own application in Leave Requests; they cannot approve it.',
          'Department Heads recommend; the Principal decides staff leave. School Admin coordinates the Principal’s documented SDO decision.',
          'Ask School Admin about the status of your submitted request.'],
        note:'The assistant cannot grant approval authority.'};
    if (r !== 'SCHOOL_ADMIN' &&
      /(?:employee|staff).{0,18}(?:dtr|form 48|time record)|(?:print|review).{0,15}(?:employee|staff).{0,15}(?:dtr|form 48)/.test(q))
      return {title:'Employee Form 48 reports are an administrative function',
        steps:['Use your personal Gate Attendance & DTR to review your own punches.',
          'Only authorized school personnel can review or print other employees’ Form 48 reports.'],
        note:'The guide cannot expose another employee’s attendance.'};
    if (r !== 'GATE_KEEPER' && /gatekeeper|gate scanner/.test(q))
      return {title:'Gate scanner is a Gatekeeper function',
        steps:['Staff should use My Attendance → Gate Attendance & DTR to check their own gate records.',
          'Only an authorized Gatekeeper records student or staff scans at the gate.'],
        note:'Do not try to access restricted scanner routes.'};
    if (!['TEACHER','SCHOOL_ADMIN'].includes(r) && /sf1|import students|import learners/.test(q))
      return {title:'SF1 import is restricted',
        steps:['School Admins or eligible Class Advisers can import official LIS SF1 files.',
          'Ask the School Admin to confirm your authorization and advisory assignment.'],
        note:'A Department Head cannot bypass the import permission with Help Guide.'};
    if (!['TEACHER','SCHOOL_ADMIN'].includes(r) && /student account|student login|learner login|student password|portal account/.test(q))
      return {title:'Student portal accounts need school authorization',
        steps:['Teachers request account access for their assigned learners in My Students → Portal Accounts.',
          'School Admins review account requests and issue credentials.'],
        note:'Other roles cannot provision learner passwords via Help Guide.'};
    if (r !== 'SCHOOL_ADMIN' && /timetable settings|school timetable settings|operating days|school calendar/.test(q))
      return {title:'School timetable settings require School Admin',
        steps:['View your assigned timetable from My Timetable or Department Schedules.',
          'Ask School Admin to change operating days, school-wide templates or calendar settings.'],
        note:'Teaching timetables and school configuration have different permissions.'};
    if (r === 'DEPARTMENT_HEAD' && /submit official sf2|submit sf2/.test(q))
      return {title:'Only Class Advisers submit daily attendance preparation',
        steps:['Department Heads use Reports → SF2 Monitoring to review department submission status.',
          'The assigned Class Adviser reconciles daily attendance and submits the supporting worksheet for school review against the LIS-issued SF2.'],
        note:'Department monitoring cannot submit the adviser’s preparation worksheet.'};
    return null;
  }
  function match(question, role) {
    const query = normalize(question);
    if (!query || restrictedAnswer(question,role)) return null;
    let best = null;
    const tokens = new Set(query.split(' '));
    for (const topic of forRole(role)) {
      let score = 0;
      for (const phrase of topic.keywords) {
        const term = normalize(phrase);
        if (query === term) score += 12;
        else if (query.includes(term) && term.length >= 3) score += 5 + Math.min(3, term.split(' ').length);
        else if (term.includes(' ') && term.split(' ').every(word => word.length < 3 || tokens.has(word))) score += 2;
      }
      // Generic navigation words must not outrank a named feature such as DTR.
      if (topic.id === 'navigation') score = Math.min(score, 5);
      if (score > (best?.score || 0)) best = { topic, score };
    }
    return best && best.score >= 5 ? best.topic : null;
  }
  function answer(question, role) {
    const restriction = restrictedAnswer(question, role);
    if (restriction) return {topic:null, ...restriction};
    const topic = match(question, role);
    if (!topic) return {
      topic: null,
      title: 'I can help you find the right steps',
      steps: ['Try asking about SF1 import, class attendance, QR scanning, DTR, leave, OB or schedules.', 'For an issue with a particular page, mention the menu name and what you were trying to do.'],
      note: 'I only use the known Attendigo guide. I will not guess an answer or change your records.'
    };
    return {topic, title: topic.title, steps: topic.steps.slice(), note: topic.note};
  }

  // Approved UI anchors only. No model-provided selectors, values, or actions.
  const TOUR_ANCHORS = Object.freeze({
    ...workspaceAnchors,
    'sf1-import': [['#bulkImportStudentsButton','Import students / Bulk import','Open the import panel yourself. Class Advisers must have an assigned advisory class and active school year.'],['#studentImportFormat','Import source','Choose DepEd LIS School Form 1 (SF1) Excel or PDF.'],['#studentImportFile','Choose SF1 file','When connected, select the original LIS Excel file or a searchable PDF yourself. The preview checks the file before any save.'],['#studentImportSummary','Validation summary','Check the detected grade, counts and any errors. If a school year is required, ask your School Administrator to activate it.'],['#studentImportSf1Cards','Review learner records','Expand the review cards and verify matches, missing fields and warnings. Resolve all flagged records.'],['#confirmStudentImport','Confirm import','Only after reviewing every record, select the enabled Import / update button yourself if you intend to save. No guide action submits records.']],
    'dtr': [['#myGateFrom','From date','Choose the first date to review.'],['#myGateTo','To date','Choose the last date to review.'],['#myGateApply','View attendance','Use View attendance yourself to review verified entries.']],
    'gate-scan': [['#myGateFrom','From date','Choose the first date for your gate-record review.'],['#myGateTo','To date','Choose the last date.'],['#myGateApply','View attendance','Select View attendance to review the results.']],
    'class-attendance': [['#mfPeriod','Class / Subject','Select your assigned class or subject.'],['#mfDate','Attendance date','Check the attendance date before recording anything.']],
    'monitor-class-registers': [['#classQrAttendanceFilter','Class registers','Choose the set of scheduled classes you need to review.']],
    'collect-sf2': [['#sf2SubmissionStatus','Submission status','Choose Awaiting collection to see submitted worksheets.']],
    'student-account': [['#studentAccountsTab','Portal Accounts','Open Portal Accounts to see the actions available to your role.']],
    'sf2': [['#sf2Month','Reporting month','Choose your reporting month.'],['#sf2Grade','Grade level','Choose the authorized grade.'],['#sf2Section','Section','Choose the assigned section.'],['#sf2PreviewButton','Preview attendance','Review the preview yourself before any submission.']],
    'lunch-qr-presenter': [['#staffLunchPresenterSlot','DTR entry','Choose AM Out or PM In if authorized.'],['#staffLunchIssueQr','Generate secure QR','Only generate the QR yourself when the workspace confirms your authorization.']],
    'lunch-self': [['#staffLunchSelfOut','Record My Lunch Out','Use this yourself only when you are authorized and eligible for AM Out.'],['#staffLunchSelfIn','Record My Lunch In','Use this yourself only when eligible for PM In; do not record both at once.']],
    ...workflowAnchors
  });
  function tourPlan(id, role) {
    const topic = forRole(role).find(item => item.id === id);
    if (!topic || !topic.nav) return [];
    return [{nav:topic.nav,label:topic.title,instruction:topic.start||'Open the highlighted menu to reach the authorized feature.'},
      ...(TOUR_ANCHORS[id] || []).filter(([, , , stepRole])=>!stepRole||stepRole===role)
        .map(([selector,label,instruction])=>({selector,label,instruction}))];
  }
  // Stable content revision for client/server/offline compatibility.
  // These content revisions detect mismatched assets; server policy still authorizes every topic.
  function contentRevision(value) {
    const source = JSON.stringify(value);
    let hash = 2166136261;
    for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
    return 'help-' + (hash >>> 0).toString(16).padStart(8, '0');
  }
  const revision = contentRevision([topics, TOUR_ANCHORS]);
  const topicRevisions = Object.freeze(Object.fromEntries(topics.map(topic =>
    [topic.id, contentRevision([topic, topic.roles.map(role => tourPlan(topic.id, role))])])));
  function compatibleTopicIds(policy, role) {
    if (!Array.isArray(policy?.activeIds)) return [];
    const allowed = new Set(policy.activeIds);
    const revisions = policy.topicRevisions;
    if (revisions == null && policy.revision !== revision) return [];
    if (revisions != null && (typeof revisions !== 'object' || Array.isArray(revisions))) return [];
    return forRole(role).filter(topic => allowed.has(topic.id) &&
      (revisions == null || revisions[topic.id] === topicRevisions[topic.id])).map(topic => topic.id);
  }
  return Object.freeze({ topics, forRole, availableTo, match, answer, normalize, tourPlan, revision, topicRevisions, compatibleTopicIds });
});
