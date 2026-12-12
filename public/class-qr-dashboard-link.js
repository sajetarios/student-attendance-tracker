(() => {
  'use strict';
  const linkId = 'classQrTeacherShortcut';
  const remove = () => {
    document.querySelectorAll('a[href*="class-qr-teacher.html"]').forEach(link => link.remove());
  };
  // A shortcut is authorized by the current server session, never cached role data.
  remove();

  fetch('/api/auth/me', {
    cache: 'no-store'
  }).then(async response => {
    if (!response.ok) return null;
    return (await response.json()).user;
  }).then(user => {
    remove();
    if (!user) return;
    if (user.role === 'SCHOOL_ADMIN') {
      // The in-workspace, role-guarded navigation is in portal.html.
      return;
    }
    if (user.role !== 'TEACHER') return;
    const link = document.createElement('a');
    link.id = linkId;
    link.href = '/class-qr-teacher.html';
    link.innerHTML = '<span class="class-qr-link-icon" data-ui-icon="qr-code" aria-hidden="true"></span><span class="class-qr-link-label">Class QR Attendance</span>';
    link.setAttribute('aria-label', 'Class QR Attendance');
    const panel = document.getElementById('studentsView');
    const dashboard = document.getElementById('dashboardView');
    const classAttendance = document.getElementById('classAttendanceView');
    const positionShortcut = () => {
      const rosterVisible = Boolean(panel && !panel.hidden && !panel.closest('[hidden]') && panel.getClientRects().length);
      const dashboardVisible = Boolean(dashboard && !dashboard.hidden && !dashboard.closest('[hidden]') && dashboard.getClientRects().length);
      const attendanceVisible = Boolean(classAttendance && !classAttendance.hidden && !classAttendance.closest('[hidden]') && classAttendance.getClientRects().length);
      const rosterHost = rosterVisible ? panel.querySelector('#studentRosterPanel .student-roster-viewbar') : null;
      // Teachers get a compact in-page shortcut instead of a floating overlay.
      const dashboardHost = user.role === 'TEACHER' && dashboardVisible
        ? dashboard.querySelector('.dashboard-quick-buttons') : null;
      const attendanceHost = attendanceVisible ? classAttendance.querySelector('.manual-head') : null;
      const inlineHost = attendanceHost || rosterHost || dashboardHost;
      // Never attach an attendance shortcut to the viewport. If this view
      // has no authorized inline destination, keep the link detached.
      if (!inlineHost || (rosterVisible && !rosterHost)) {
        link.hidden = true;
        link.remove();
        return;
      }
      const host = inlineHost;
      link.classList.toggle('is-roster-inline', Boolean(rosterHost));
      link.classList.toggle('manual-qr-inline', Boolean(attendanceHost));
      link.classList.toggle('is-dashboard-inline', Boolean(dashboardHost));
      link.hidden = false;
      // Inline placement only; never cover account or attendance controls.
      link.style.setProperty('position', 'static', 'important');
      // Static flex items still honor the former floating shortcut's z-index.
      link.style.setProperty('z-index', 'auto', 'important');
      for (const edge of ['top', 'left', 'right', 'bottom']) link.style.setProperty(edge, 'auto', 'important');
      link.style.setProperty('transform', 'none', 'important');
      if (link.parentElement !== host) host.append(link);
    };
    positionShortcut();
    const observer = new MutationObserver(positionShortcut);
    if (panel) observer.observe(panel, {
      attributes: true, attributeFilter: ['hidden', 'style', 'class']
    });
    if (dashboard) observer.observe(dashboard, {
      attributes: true, attributeFilter: ['hidden', 'style', 'class']
    });
    if (classAttendance) observer.observe(classAttendance, {
      attributes: true, attributeFilter: ['hidden', 'style', 'class']
    });
    for (const id of ['schoolWorkspace', 'platformWorkspace']) {
      const section = document.getElementById(id);
      if (section) observer.observe(section, {
        attributes: true, attributeFilter: ['hidden', 'style', 'class']
      });
    }
    // Navigation handlers may update view visibility after the originating click.
    document.addEventListener('click', event => {
      if (event.target.closest?.('.nav-item[data-view], [data-view], #studentsNav')) {
        requestAnimationFrame(positionShortcut);
      }
    });
    window.addEventListener('pageshow', positionShortcut);
  }).catch(() => remove());
})();
