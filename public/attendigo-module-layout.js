'use strict';

/* Section links point at the existing authorized controls and results. */
(() => {
  const staffSections = {
    students: [['studentRosterPanel', 'Learner directory'], ['mySpecialProgramRequests', 'Program requests']],
    studentAccounts: [['sapSearch', 'Find an account'], ['sapRequestsTitle', 'Access requests']],
    schedules: [['weeklyTimetableWorkspace', 'Weekly timetable'], ['timetableSettings', 'School settings'], ['datedSchedulePanel', 'Dated changes'], ['managerScheduleTableWrap', 'Class schedules']],
    academic: [['academicYearForm', 'School years'], ['academicEnrollmentForm', 'Enrollment'], ['academicProgramForm', 'Special programs'], ['specialProgramReviewPanel', 'Program review']],
    teachers: [['teacherMonitorTable', 'Teacher directory'], ['staffAccountsTable', 'Staff accounts'], ['adviserAssignmentsCard', 'Advisory sections']],
    planner: [['plannerDays', 'Calendar'], ['plannerForm', 'Plan an activity'], ['plannerItems', 'Tasks and events']],
    ecr: [['ecrControls', 'Select class and term'], ['ecrWork', 'Class record']],
    sf2: [['sf2PreparationCard', 'Prepare report'], ['sf2SubmissionsCard', 'Submitted reports']],
    sf9: [['sf9Controls', 'Report settings'], ['sf9Work', 'Learner reports']],
    form48Reports: [['smartAttendanceOverview', 'DTR review'], ['form48FilterForm', 'Find personnel'], ['form48PreviewToolbar', 'Preview and print']],
    schoolBranding: [['schoolBrandingForm', 'Name and colors'], ['documentBrandingCard', 'Document appearance'], ['schoolIdentitySignatoryHome', 'Signatories']],
    classAttendance: [['mfSummaryTitle', 'Register summary'], ['mfBook', 'Record attendance'], ['mfHistoryPanel', 'History'], ['mfConflictPanel', 'Conflicts']],
    classQrMonitor: [['scheduledCount', 'Session totals'], ['scheduleTitle', 'Class sessions']],
    myGateAttendance: [['adminStaffBadgeCard', 'Gate badge'], ['myGateHeading', 'My gate history']],
    lunchQrAdmin: [['staffLunchAdminCard', 'Lunch QR settings'], ['staffLunchHeadLocationCard', 'Department location']],
    cloudSync: [['cloudSyncForm', 'Sync settings'], ['cloudSyncReviewPanel', 'Review rejected records']],
    platformSecurity: [['platformAiCenter', 'AI settings'], ['recoveryCenterTitle', 'Account recovery']]
  };
  const principalSections = {
    priorities: [['principalObCenter', 'Official Business'], ['leaveApprovals', 'Leave approvals'], ['principalClassImpactTitle', 'Class coverage']],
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
    if (sections.length < 2) return;
    const links = sections.map(([id, label]) => {
      const link = document.createElement('a');
      link.href = '#' + id;
      link.textContent = label;
      link.hidden = true;
      return {id, link};
    });
    sectionNav = document.createElement('nav');
    sectionNav.className = 'module-section-nav';
    sectionNav.setAttribute('aria-label', 'On this page');
    const label = document.createElement('span');
    label.textContent = 'On this page';
    const nav = sectionNav;
    nav.append(label, ...links.map(({link}) => link));
    panel.prepend(nav);
    const visibleTarget = id => {
      const target = document.getElementById(id);
      return target && panel.contains(target) && !target.closest('[hidden], [inert]') &&
        target.getClientRects().length && getComputedStyle(target).visibility === 'visible' ? target : null;
    };
    nav.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const target = visibleTarget(link.hash.slice(1));
      if (!target) return;
      target.classList.add('module-section-target');
      const focus = target.matches('button, input, select, a, summary, h2, h3, h4, [tabindex]')
        ? target : target.querySelector('h2, h3, h4') || target;
      if (!focus.matches('button, input, select, a, summary, [tabindex]')) focus.tabIndex = -1;
      focus.focus({preventScroll:true});
      target.scrollIntoView({block:'start'});
    });
    const update = () => {
      let visible = 0;
      for (const {id, link} of links) {
        const hidden = !visibleTarget(id);
        if (link.hidden !== hidden) link.hidden = hidden;
        if (!link.hidden) visible++;
      }
      if (nav.hidden !== (visible < 2)) nav.hidden = visible < 2;
    };
    update();
    visibilityObserver = new MutationObserver(records => {
      if (records.some(record => !nav.contains(record.target))) update();
    });
    visibilityObserver.observe(panel, {
      subtree:true, childList:true, attributes:true, attributeFilter:['hidden', 'inert', 'class']
    });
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
