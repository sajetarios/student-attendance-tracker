'use strict';

/* Section links point at the existing authorized controls and results. */
(() => {
  const staffSections = {
    students: [['studentRosterPanel', 'Learner directory'], ['mySpecialProgramRequests', 'Program requests']],
    studentAccounts: [['sapSearch', 'Find an account'], ['sapRequestsTitle', 'Access requests']],
    classAttendance: [['mfSheet', 'Class register'], ['classRegisterActions', 'Finalize and sync'], ['mfHistoryPanel', 'Attendance history']],
    schedules: [['weeklyTimetableWorkspace', 'Weekly timetable'], ['timetableSettings', 'School settings'], ['datedSchedulePanel', 'Dated changes'], ['managerScheduleTableWrap', 'Class schedules']],
    academic: [['academicYearForm', 'School years'], ['academicEnrollmentForm', 'Enrollment'], ['academicProgramForm', 'Special programs'], ['specialProgramReviewPanel', 'Program review']],
    teachers: [['teacherMonitorTable', 'Teacher directory'], ['staffAccountsTable', 'Staff accounts'], ['adviserAssignmentsCard', 'Advisory sections']],
    planner: [['plannerDays', 'Calendar'], ['plannerForm', 'Plan an activity'], ['plannerItems', 'Tasks and events']],
    ecr: [['ecrControls', 'Select class and term'], ['ecrWork', 'Class record']],
    sf2: [['sf2PreparationCard', 'Prepare report'], ['sf2SubmissionsCard', 'Submitted reports']],
    sf9: [['sf9Controls', 'Report settings'], ['sf9Work', 'Learner reports']],
    form48Reports: [['smartAttendanceOverview', 'DTR review'], ['form48FilterForm', 'Find personnel'], ['form48PreviewToolbar', 'Preview and print']],
    schoolBranding: [['schoolBrandingForm', 'Name and colors'], ['documentBrandingCard', 'Document appearance'], ['schoolIdentitySignatoryHome', 'Signatories']]
  };
  const principalSections = {
    priorities: [['leaveApprovals', 'Leave approvals'], ['principalObCenter', 'Official Business'], ['principalClassImpactTitle', 'Class coverage']],
    calendar: [['principalMemoPublishPanel', 'Publish a memorandum'], ['principalCalendarEvents', 'School calendar']],
    reports: [['principalExportSummary', 'Export reports'], ['principalReportingScope', 'Reporting period']]
  };
  let sectionNav;
  let visibilityObserver;

  function clear() {
    sectionNav?.remove();
    visibilityObserver?.disconnect();
  }

  function show(panel, sections = []) {
    clear();
    if (!panel) return;
    panel.dataset.moduleSurface = '';
    const links = sections.map(([id, label]) => {
      const target = document.getElementById(id);
      if (!target || !panel.contains(target)) return null;
      const link = document.createElement('a');
      link.href = '#' + id;
      link.textContent = label;
      link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (target.closest('[hidden]') || !target.getClientRects().length) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        const focus = target.matches('button, input, select, a, [tabindex]') ? target : target.querySelector('h2, h3, h4') || target;
        if (!focus.matches('button, input, select, a, [tabindex]')) focus.tabIndex = -1;
        focus.focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      });
      return {link, target};
    }).filter(Boolean);
    if (links.length < 2) return;
    sectionNav = document.createElement('nav');
    sectionNav.className = 'module-section-nav';
    sectionNav.setAttribute('aria-label', 'On this page');
    const label = document.createElement('span');
    label.textContent = 'On this page';
    const nav = sectionNav;
    nav.append(label, ...links.map(({link}) => link));
    panel.prepend(nav);
    const update = () => {
      let visible = 0;
      for (const {link, target} of links) {
        link.hidden = Boolean(target.closest('[hidden]') || !target.getClientRects().length);
        if (!link.hidden) visible++;
      }
      nav.hidden = visible < 2;
    };
    update();
    visibilityObserver = new MutationObserver(update);
    for (const {target} of links) {
      for (let node = target; node && panel.contains(node); node = node.parentElement) {
        visibilityObserver.observe(node, {attributes:true, attributeFilter:['hidden']});
      }
    }
  }

  function staff(view, platformPanel) {
    if (view === 'dashboard' || view === 'platform') return clear();
    const id = view === 'academic' ? 'academicAdminWorkspace' : view + 'View';
    show(platformPanel || document.getElementById(id), staffSections[view]);
  }

  function principal(name, panel) {
    document.querySelector('.principal-content')?.setAttribute('data-current-module', name);
    if (name === 'overview') return clear();
    show(panel, principalSections[name]);
  }

  window.AttendigoModuleLayout = Object.freeze({staff, principal});
})();
