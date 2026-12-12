'use strict';
/* One local stroke-icon vocabulary; no external font or CDN dependency. */
(function () {
  const paths = {
    inbox:'<path d="M3 13l4-9h10l4 9v7H3zM3 13h5l2 3h4l2-3h5"/>',
    back:'<path d="M20 12H4m7-7-7 7 7 7"/>',
    'id-card':'<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M14 10h4m-4 4h4M6 16h6"/>',
    'user-cog':'<circle cx="10" cy="8" r="3"/><path d="M4 20v-2a6 6 0 0 1 10-4.5M18 15.5l.8 1.1 1.4.3-.5 1.4.5 1.4-1.4.3-.8 1.1-1.2-.9-1.4.2-.2-1.5-1-1 1-1 .2-1.5 1.4.2Z"/>',
    'book-user':'<path d="M12 6C9 4 6 4 3 5v14c4-1 7 0 9 2 2-2 5-3 9-2V5c-3-1-6-1-9 1Zm0 0v15"/><path d="M7 10h2m-2 4h2m6-4h2m-2 4h2"/>',
    'clipboard-check':'<rect x="5" y="4" width="14" height="18" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/>',
    'file-chart':'<path d="M6 2h9l4 4v16H6zM15 2v5h4M9 18v-4m3 4v-7m3 7v-3"/>',
    'mail':'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="m3 7 9 7 9-7"/>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18m-14 4h3m4 0h3m-10 3h3"/>',
    'calendar-check':'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18m-12 5 2 2 4-4"/>',
    grid:'<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    book:'<path d="M12 6C9 3 5 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-3-1-7-1-10 2Zm0 0v15"/>',
    users:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 4a5 5 0 0 1 3 5v1"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
    home:'<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 21v-7h6v7"/>',
    bolt:'<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    pin:'<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
    swap:'<path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4"/>',
    settings:'<path d="m10 3-1 3-3 1-3 3v4l3 3 3 1 1 3h4l1-3 3-1 3-3v-4l-3-3-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/>',
    palette:'<path d="M21 12a9 9 0 1 0-9 9h2a2 2 0 0 0 1-4c-1-1 0-3 2-3h2a2 2 0 0 0 2-2Z"/><path d="M7 9h.01M10 6h.01M15 6h.01M18 10h.01"/>',
    report:'<path d="M14 2H5v20h14V7Zm0 0v5h5M8 17v-3m4 3v-6m4 6v-4"/>',
    check:'<path d="m5 12 4 4L19 6"/>',
    plus:'<path d="M12 5v14M5 12h14"/>',
    refresh:'<path d="M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 14 6M4 12a8 8 0 0 0 14 6"/>',
    logout:'<path d="M9 4H3v16h6m6-12 4 4-4 4m-8-4h12"/>',
    sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>',
    moon:'<path d="M20 14A8 8 0 0 1 10 4a9 9 0 1 0 10 10Z"/>',
    scan:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 12h18M8 8h2v2H8zm6 6h2v2h-2z"/>',
    'qr-code':'<path d="M7 3H3v4m14-4h4v4M3 17v4h4m14-4v4h-4M7 7h3v3H7zm7 0h3v3h-3zm-7 7h3v3H7zm7 0h3v3h-3z"/>',
    menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
    close:'<path d="m6 6 12 12M18 6 6 18"/>',
    shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
    key:'<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-2 2 3 3m-6 0 3 3"/>',
    school:'<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-7h6v7M8 10h.01M16 10h.01"/>',
    graduation:'<path d="m2 10 10-5 10 5-10 5-10-5ZM6 12v5c4 3 8 3 12 0v-5M22 10v6"/>',
    filter:'<path d="M4 6h16M7 12h10m-7 6h4"/>',
    download:'<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
    search:'<circle cx="11" cy="11" r="7"/><path d="m16 16 5 5"/>',
    bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Zm-8 12h4"/>',
    building:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 7h2m4 0h2M8 12h2m4 0h2M9 21v-5h6v5"/>',
    arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>',
    chevron:'<path d="m9 18 6-6-6-6"/>',
    camera:'<path d="M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/>',
    cloud:'<path d="M7 18a5 5 0 1 1 .4-10 6 6 0 0 1 11.4 1.5A4.3 4.3 0 0 1 18 18H7Z"/>',
    briefcase:'<rect x="3" y="7" width="18" height="14" rx="3"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18m-9-1v3"/>',
    'file-text':'<path d="M14 2H5v20h14V7Zm0 0v5h5M8 11h8m-8 4h8m-8 4h5"/>',
    'school-plus':'<path d="M3 21h13M5 21V8l7-5 7 5v5M9 21v-7h5m5 1v6m-3-3h6"/>',
    'credit-card':'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
    activity:'<path d="M2 12h5l3-7 4 14 3-7h5"/>',
    'panel-collapse':'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m7-11-3 3 3 3"/>',
    'panel-expand':'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16m4-11 3 3-3 3"/>'
  };
  const aliases = { 'layout-dashboard': 'grid', 'shield-check': 'shield' };
  function html(name) { return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+(paths[aliases[name] || name] || paths.grid)+'</svg>'; }
  const controls={refreshDashboard:'refresh',refreshButton:'refresh',logoutButton:'logout',platformRefreshButton:'refresh',studentRefresh:'refresh',studentLogout:'logout',showScheduleForm:'plus',scheduleAdjustmentShortcut:'swap',scheduleSettingsShortcut:'settings',saveScheduleButton:'check',backButton:'back',saveScheduleAdjustment:'check'};
  const defaultNav={dashboardNav:'grid',studentsNav:'graduation',studentAccountsNav:'id-card',adminStudentAccountsNav:'id-card',teachersNav:'users',parentsNav:'user',requestsApprovalsNav:'clipboard-check',guardianApprovalsNav:'shield',classAttendanceNav:'clipboard-check',sf2Nav:'file-chart',plannerNav:'calendar',schedulesNav:'calendar',academicAdminNav:'book',cloudSyncNav:'swap',smsNav:'mail',schoolBrandingNav:'school'};
  const defaultViews={dashboard:'grid',students:'graduation',studentAccounts:'id-card',teachers:'users',parents:'users',
    classAttendance:'clipboard-check',sf2:'file-chart',schedules:'calendar',planner:'calendar-check',cloudSync:'swap',
    schoolBranding:'school',platform:'shield'};
  const defaultGroups={users:'users',people:'school',academics:'book',operations:'settings',reports:'file-chart',settings:'settings'};
  const defaultStaff={staffNavToggle:'users',directory:'id-card',accounts:'users',permissions:'shield',departments:'building'};
  const nav = {
    dashboardNav: 'grid', studentsNav: 'graduation', studentAccountsNav: 'id-card',
    adminStudentAccountsNav: 'id-card', teachersNav: 'users', parentsNav: 'user',
    requestsApprovalsNav: 'clipboard-check', guardianApprovalsNav: 'shield',
    academicAdminNav: 'book', principalSdoRequestsNav: 'building', smsNav: 'mail',
    staffLeaveNav: 'calendar', staffLeaveReviewNav: 'clipboard-check',
    obDepartmentReviewNav: 'clipboard-check', missingScanHeadNav: 'clock',
    missingScanPolicyNav: 'settings'
  };
  const views = {
    classAttendance: 'clipboard-check', lunchQrAdmin: 'scan', form48Reports: 'file-chart',
    teacherLunchQr: 'scan', myGateAttendance: 'clock', officialBusiness: 'briefcase',
    sf2: 'file-chart', planner: 'calendar-check', ecr: 'book-user', classroomToolkit: 'briefcase',
    schedules: 'calendar', cloudSync: 'swap', schoolBranding: 'school',
    classQrMonitor: 'scan', offlineScanReviews: 'scan', sf9: 'file-chart'
  };
  const groups = {
    users: 'users', people: 'school', academics: 'book', personalAttendance: 'clock',
    attendanceManagement: 'clock', requests: 'clipboard-check', operations: 'settings',
    assignedDuties: 'briefcase', reports: 'file-chart', settings: 'settings'
  };
  const staff = { directory: 'id-card', accounts: 'users', permissions: 'shield', departments: 'building' };
  const actionIcons={accounts:'users',permissions:'shield',departments:'building'};
  const shortIcons={students:'graduation',teachers:'users',schedules:'calendar',sf2:'report'};
  function setIcon(host, name) {
    if (!host || !name || (host.dataset.iconName === name && host.querySelector('.ui-icon'))) return;
    host.innerHTML = html(name);
    host.dataset.iconName = name;
  }
  function render(){
    const admin = Boolean(document.querySelector('.portal-layout[data-attendigo-role="SCHOOL_ADMIN"]'));
    document.querySelectorAll('.sidebar .nav-item,.sidebar .nav-group-toggle').forEach(item => {
      const glyph = item.querySelector(':scope > .nav-icon');
      const name = glyph?.dataset.uiIcon || (admin
        ? staff[item.dataset.staffSection] || nav[item.id] || views[item.dataset.view] || groups[item.dataset.navGroup]
        : defaultStaff[item.id] || defaultStaff[item.dataset.staffSection] || defaultNav[item.id] ||
          defaultViews[item.dataset.view] || defaultGroups[item.dataset.navGroup] ||
          nav[item.id] || views[item.dataset.view] || groups[item.dataset.navGroup]);
      setIcon(glyph, name);
    });
    document.querySelectorAll('.admin-dashboard-action[data-admin-go]').forEach(button=>{
      const icon=button.querySelector('.admin-action-icon');
      const name=actionIcons[button.dataset.adminGo];
      if(icon&&name&&!icon.querySelector('.ui-icon'))icon.innerHTML=html(name);
      const arrow=button.querySelector(':scope > b');
      if(arrow&&!arrow.querySelector('.ui-icon'))arrow.innerHTML=html('chevron');
    });
    document.querySelectorAll('.quick-action[data-go]').forEach(button=>{
      const glyph=button.querySelector('.quick-action-icon');
      const name=shortIcons[button.dataset.go];
      if(glyph&&name&&!glyph.querySelector('.ui-icon'))glyph.innerHTML=html(name);
      const arrow=button.querySelector(':scope > b');
      if(arrow&&!arrow.querySelector('.ui-icon'))arrow.innerHTML=html('chevron');
    });
    document.querySelectorAll('[data-ui-icon]').forEach(el => {
      let name = el.dataset.uiIcon;
      if (el.closest('.admin-workspace-shortcuts')) {
        if (name === 'users') name = 'id-card';
        if (name === 'book') name = 'clipboard-check';
      } else if (el.classList.contains('admin-operations-icon')) {
        const row = el.closest('.admin-operations-item');
        if (row?.querySelector('#adminPendingCount')) name = 'book-user';
        if (row?.querySelector('#adminUnassignedCount')) name = 'user';
        if (row?.querySelector('#adminOverviewRequests')) name = 'inbox';
      }
      setIcon(el, name);
    });
    for(const [id,name] of Object.entries(controls)){
      const el=document.getElementById(id);if(!el)continue;
      if(name==='refresh'){
        const glyphs=[...el.querySelectorAll('svg,.ui-icon')];
        for(const node of [...el.childNodes])if(node.nodeType===3&&/^[\s↻⟳⟲🔄]+/.test(node.textContent)){const label=node.textContent.replace(/^[\s↻⟳⟲🔄]+/u,'');if(label!==node.textContent)node.textContent=label;}
        for(const node of [...el.children])if(node.tagName==='SPAN'&&/^[\s↻⟳⟲🔄]+$/u.test(node.textContent))node.remove();
        if(glyphs.length>1)glyphs.slice(1).forEach(icon=>icon.remove());
        if(el.querySelector('.ui-icon,svg'))continue;
      }else if(el.querySelector('.ui-icon'))continue;
      const first=el.firstChild;
      if(first?.nodeType===3)first.textContent=first.textContent.replace(/^[＋+⇄⚙↻←✓]\s*/, '');
      el.insertAdjacentHTML('afterbegin',html(name));
    }
  }
  window.DashboardIcons={html,render};
  function installGlassPaint() {
    if (!document.getElementById('ag-glass-edge')) {
      document.body.insertAdjacentHTML('beforeend', `
        <svg width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;pointer-events:none">
          <defs>
            <linearGradient id="ag-glass-edge" gradientUnits="userSpaceOnUse" x1="3" y1="1" x2="19" y2="23">
              <stop stop-color="#143ca9"/><stop offset=".28" stop-color="#1678eb"/>
              <stop offset=".44" stop-color="#0861c6"/><stop offset=".76" stop-color="#008f9e"/>
              <stop offset="1" stop-color="#0749a4"/>
            </linearGradient>
            <linearGradient id="ag-glass-tint" x2=".25" y2="1">
              <stop stop-color="#fff" stop-opacity=".9"/><stop offset=".45" stop-color="#73cdff" stop-opacity=".28"/>
              <stop offset="1" stop-color="#24dad0" stop-opacity=".4"/>
            </linearGradient>
          </defs>
        </svg>`);
    }
  }
  function init(){installGlassPaint();const style=document.createElement('style');style.textContent='#refreshButton::before,#refreshButton::after,#platformRefreshButton::before,#platformRefreshButton::after,#studentRefresh::before,#studentRefresh::after,#refreshDashboard::before,#refreshDashboard::after{content:none!important;display:none!important}';document.head.append(style);render();new MutationObserver(render).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-ui-icon','data-attendigo-role']});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
