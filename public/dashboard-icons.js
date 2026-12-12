'use strict';
/* One local stroke-icon vocabulary; no external font or CDN dependency. */
(function () {
  const paths = {
    inbox:'<path d="M3 13l4-9h10l4 9v7H3zM3 13h5l2 3h4l2-3h5"/>',
    'gate-entry':'<path d="M3 21V8h3v13M18 21V8h3v13M6 10q6-7 12 0M9 9v9m3-10v10m3-9v9M3 6h3m12 0h3M8 20h9m-3-3 3 3-3 3"/>',
    'briefcase-review':'<path d="M3 7h14a2 2 0 0 1 2 2v2M3 7v12h7M7 7V4h7v3M3 12h9"/><rect x="12" y="11" width="9" height="11" rx="1.5"/><path d="M15 15h3m-3 3h3"/>',
    'teacher-coverage':'<rect x="9" y="3" width="12" height="11" rx="1.5"/><path d="M12 7h6m-6 3h3M10 20h11m-3-3 3 3-3 3M2 22v-4a4 4 0 0 1 8 0v4M9 17l5-5"/><circle cx="6" cy="10" r="3"/>',
    timetable:'<rect x="3" y="4" width="17" height="16" rx="2"/><path d="M7 2v4m9-4v4M3 9h17M7 12h2m-2 4h2"/><circle cx="17" cy="17" r="5"/><path d="M17 14v3h2"/>',
    megaphone:'<path d="m8 9 11-5v16L8 15H3V9h5Zm0 6 2 7H6l-2-7M22 8v8"/>',
    notices:'<rect x="2" y="3" width="16" height="13" rx="2"/><path d="M6 7h8M6 11h4"/><rect x="9" y="11" width="13" height="11" rx="2"/><path d="M12 15h7m-7 3h5"/>',
    'scan-alert':'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M12 8l6 10H6L12 8Zm0 3v3m0 2h.01"/>',
    timecard:'<path d="M14 2H4v20h7M14 2v5h5l-5-5M7 10h7m-7 4h3"/><circle cx="17" cy="17" r="5"/><path d="M17 14v3h2"/>',
    'learner-calendar':'<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M7 2v4m10-4v4M3 9h18M8 20v-1a4 4 0 0 1 8 0v1"/><circle cx="12" cy="13" r="2"/>',
    'attendance-register':'<path d="M14 2H5v20h14V7Zm0 0v5h5M8 11h3m-3 4h3m-3 4h3m3-8h2m-2 4h2m-2 4h2"/>',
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
    more:'<circle cx="4" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="20" cy="12" r="1.5" fill="currentColor"/>',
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
  const aliases = { 'layout-dashboard': 'grid', 'shield-check': 'shield', coverage:'teacher-coverage' };
  function html(name) { return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+(paths[aliases[name] || name] || paths.grid)+'</svg>'; }
  const controls={refreshDashboard:'refresh',refreshButton:'refresh',logoutButton:'logout',platformRefreshButton:'refresh',studentRefresh:'refresh',studentLogout:'logout',showScheduleForm:'plus',scheduleAdjustmentShortcut:'swap',scheduleSettingsShortcut:'settings',saveScheduleButton:'check',backButton:'back',saveScheduleAdjustment:'check'};
  const defaultNav={dashboardNav:'grid',studentsNav:'graduation',studentAccountsNav:'id-card',adminStudentAccountsNav:'id-card',teachersNav:'users',parentsNav:'user',requestsApprovalsNav:'inbox',guardianApprovalsNav:'shield',classAttendanceNav:'clipboard-check',sf2Nav:'attendance-register',plannerNav:'calendar-check',schedulesNav:'timetable',academicAdminNav:'book',cloudSyncNav:'swap',smsNav:'mail',schoolBrandingNav:'school'};
  const defaultViews={dashboard:'grid',students:'graduation',studentAccounts:'id-card',teachers:'users',parents:'users',
    classAttendance:'clipboard-check',sf2:'attendance-register',schedules:'timetable',planner:'calendar-check',cloudSync:'swap',
    schoolBranding:'school',platform:'shield'};
  const defaultGroups={users:'users',people:'school',academics:'book',operations:'settings',reports:'file-chart',settings:'settings'};
  const defaultStaff={staffNavToggle:'users',directory:'id-card',accounts:'users',permissions:'shield',departments:'building'};
  const nav = {
    dashboardNav: 'grid', studentsNav: 'graduation', studentAccountsNav: 'id-card',
    adminStudentAccountsNav: 'id-card', teachersNav: 'users', parentsNav: 'user',
    requestsApprovalsNav: 'inbox', guardianApprovalsNav: 'shield',
    academicAdminNav: 'book', principalSdoRequestsNav: 'building', smsNav: 'mail',
    staffLeaveNav: 'calendar', staffLeaveReviewNav: 'calendar-check',
    obDepartmentReviewNav: 'briefcase-review', missingScanHeadNav: 'scan-alert',
    missingScanPolicyNav: 'settings'
  };
  const views = {
    classAttendance: 'clipboard-check', lunchQrAdmin: 'scan', form48Reports: 'timecard',
    teacherLunchQr: 'scan', myGateAttendance: 'timecard', officialBusiness: 'briefcase',
    sf2: 'attendance-register', planner: 'calendar-check', ecr: 'book-user', classroomToolkit: 'briefcase',
    schedules: 'timetable', cloudSync: 'swap', schoolBranding: 'school',
    classQrMonitor: 'clipboard-check', offlineScanReviews: 'scan-alert', sf9: 'file-chart'
  };
  const groups = {
    users: 'users', people: 'school', academics: 'book', personalAttendance: 'timecard',
    attendanceManagement: 'attendance-register', requests: 'inbox', operations: 'settings',
    assignedDuties: 'briefcase', reports: 'file-chart', settings: 'settings'
  };
  const staff = { directory: 'id-card', accounts: 'users', permissions: 'shield', departments: 'building' };
  const actionIcons={accounts:'users',permissions:'shield',departments:'building'};
  const shortIcons={students:'graduation',teachers:'users',schedules:'timetable',sf2:'attendance-register'};
  function setIcon(host, name) {
    name = aliases[name] || name;
    if (!host || !name || (host.dataset.iconName === name && host.querySelector('.ui-icon'))) return;
    host.innerHTML = html(name);
    host.dataset.iconName = name;
  }
  function render(){
    const role = document.querySelector('.portal-layout')?.dataset.attendigoRole;
    document.querySelectorAll('.sidebar .nav-item,.sidebar .nav-group-toggle').forEach(item => {
      const glyph = item.querySelector(':scope > .nav-icon');
      // A feature keeps the same object across roles. Only a group whose
      // existing purpose changes with the role needs a contextual icon.
      const context = item.dataset.navGroup === 'operations' && role === 'DEPARTMENT_HEAD' ? 'inbox'
        : item.dataset.navGroup === 'personalAttendance' && role === 'SCHOOL_ADMIN' ? 'user' : null;
      const name = glyph?.dataset.uiIcon || context || staff[item.dataset.staffSection] ||
        nav[item.id] || defaultNav[item.id] || defaultStaff[item.id] ||
        views[item.dataset.view] || defaultViews[item.dataset.view] ||
        groups[item.dataset.navGroup] || defaultGroups[item.dataset.navGroup];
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
  // Standalone vector scenes. Each image owns its paint IDs, so repeated
  // icons stay independent of page SVGs, QR codes and school palettes.
  function glassArtwork() {
    const colors = {
      blue:['#1640dd','#007aff','#54e6ff'],
      mint:['#008f9c','#00cfc2','#60fff1'],
      iris:['#4f44cf','#827aff','#c2d4ff'],
      sky:['#0066d6','#05afff','#2bf2dd']
    };
    function paints(key) {
      const [edge,mid,light]=colors[key];
      return `<linearGradient id="${key}Edge" x2=".65" y2="1">
        <stop stop-color="${edge}"/><stop offset=".22" stop-color="${light}"/>
        <stop offset=".49" stop-color="${mid}"/><stop offset=".78" stop-color="${edge}"/>
        <stop offset="1" stop-color="${light}"/></linearGradient>
        <radialGradient id="${key}" cx=".34" cy=".21" r=".86">
        <stop stop-color="#fff"/><stop offset=".16" stop-color="${light}"/>
        <stop offset=".5" stop-color="${mid}" stop-opacity=".76"/>
        <stop offset=".82" stop-color="${edge}" stop-opacity=".88"/>
        <stop offset="1" stop-color="${light}"/></radialGradient>
        <linearGradient id="${key}Pane" x2=".84" y2="1">
        <stop stop-color="white"/><stop offset=".38" stop-color="${mid}" stop-opacity=".32"/>
        <stop offset=".72" stop-color="${light}" stop-opacity=".23"/><stop offset="1" stop-color="${mid}" stop-opacity=".63"/></linearGradient>`;
    }
    const defs=`<linearGradient id="shine" x2=".28" y2="1">
      <stop stop-color="#fff"/><stop offset=".24" stop-color="#fff" stop-opacity=".2"/>
      <stop offset=".57" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".86"/></linearGradient>
      <radialGradient id="pool"><stop stop-color="#228aff" stop-opacity=".46"/><stop offset="1" stop-color="#41d9ff" stop-opacity="0"/></radialGradient>`;
    const lens=(d,c='blue',pane=false)=>`<path d="${d}" fill="url(#${c}${pane?'Pane':''})" stroke="url(#${c}Edge)" stroke-width="2.8"/>
      <path d="${d}" fill="none" stroke="url(#shine)" stroke-width="1.5" transform="translate(.6 -.6)"/>`;
    const tube=(d,c='blue',w=6)=>`<path d="${d}" fill="none" stroke="${colors[c][0]}" stroke-opacity=".68" stroke-width="${w+.6}"/><path d="${d}" fill="none" stroke="url(#${c}Edge)" stroke-width="${w}"/>
      <path d="${d}" fill="none" stroke="url(#shine)" stroke-width="${w*.53}" transform="translate(-.6 -.9)"/>`;
    const glint=d=>`<path d="${d}" fill="none" stroke="white" stroke-opacity=".91" stroke-width="2.6"/>`;
    const person=c=>lens('M4 84C4 48 64 48 64 84Q64 92 55 92H13Q4 92 4 84Z',c)+
      lens('M53 39A19 19 0 1 1 15 39A19 19 0 1 1 53 39Z',c)+glint('M20 35Q22 28 30 25M10 80Q12 71 20 68');
    const card=lens('M6 34Q6 22 19 22H81Q94 22 94 35V79Q94 91 81 91H19Q6 91 6 78Z','sky',true)+
      lens('M6 40V35Q6 22 19 22H81Q94 22 94 35V40Z','sky')+
      lens('M27 27V15A6 6 0 0 1 39 15V27A6 6 0 0 1 27 27ZM61 27V15A6 6 0 0 1 73 15V27A6 6 0 0 1 61 27Z')+glint('M11 34Q12 28 19 27M30 19V15M64 19V15');
    const page=lens('M11 19Q11 6 24 6H64L89 31V80Q89 92 77 92H24Q11 92 11 79Z','iris',true)+
      lens('M64 6V24Q64 32 72 32H89Z','iris')+glint('M15 19Q16 11 23 11');
    const tick=tube('M34 56L45 67L66 44','blue',8);
    const art={
      users:`<g transform="translate(44 12) scale(.8)">${person('mint')}</g><g transform="translate(0 -9) scale(1.06)">${person('blue')}</g>`,
      user:`<g transform="translate(10 -15) scale(1.17)">${person('sky')}</g>`+lens('M37 55L50 60L63 55L59 67L50 60L41 67Z','sky',true),
      'id-card':card+`<g transform="translate(17 40) scale(.46)">${person('blue')}</g>`+tube('M57 56H79M57 69H77','sky',5),
      calendar:card+tube('M24 56H26M48 56H50M72 56H74M24 72H26M48 72H50','blue',7),
      'clipboard-check':tube('M32 25H23Q14 25 14 35V83Q14 91 24 91H76Q86 91 86 81V35Q86 25 76 25H68','mint',8)+
        lens('M30 29V21Q30 17 40 17A10 10 0 0 1 60 17Q70 17 70 22V29Q70 33 65 33H35Q30 33 30 29Z','mint')+tick+glint('M17 37Q17 24 26 24M44 15Q46 10 50 11'),
      'file-chart':page+['mint','sky','iris'].map((c,i)=>`<g transform="translate(${25+18*i} 0)">${lens('M0 76V'+(65-10*i)+'q0 -5 5 -5h4q5 0 5 5V76q0 5 -5 5H5q-5 0 -5 -5Z',c)}</g>`).join(''),
      'file-text':page+tube('M28 43H68M28 57H68M28 71H54','blue',5),
      book:lens('M5 27Q5 20 12 20H88Q95 20 95 27V78Q95 84 88 84Q56 81 50 89Q43 82 12 84Q5 84 5 78Z','iris')+
        [false,true].map(f=>`<g transform="${f?'translate(100 0) scale(-1 1)':''}">${lens('M50 23Q41 9 17 13Q11 13 11 21V71Q11 78 17 77Q39 73 50 84Z','iris',true)+glint('M15 26V20Q15 16 23 16')}</g>`).join(''),
      clock:tube('M50 10A40 40 0 1 1 49.9 10Z','sky',9)+tube('M50 28V52H67','blue',7)+glint('M15 40Q20 20 39 15'),
      scan:tube('M13 34V22Q13 13 22 13H34M66 13H78Q87 13 87 22V34M87 66V78Q87 87 78 87H66M34 87H22Q13 87 13 78V66','mint',12),
      inbox:lens('M6 63L19 39H81L94 63V82Q94 91 84 91H16Q6 91 6 82Z','blue')+
        lens('M21 77V15Q21 8 28 8H72Q79 8 79 15V77Z','sky',true)+tube('M34 24H66M34 36H66M34 48H62','sky',4)+
        lens('M6 61H31Q36 61 38 68Q40 73 46 73H54Q60 73 62 68Q64 61 69 61H94V82Q94 91 84 91H16Q6 91 6 82Z','sky')
    };
    art['calendar-check']=card+'<g transform="translate(0 10)">'+tick+'</g>';
    art['book-user']=art.book;
    art.graduation=lens('M20 44V73Q50 96 80 73V44Z','sky')+lens('M4 36L50 12L96 36L50 60Z','blue')+tube('M50 35L89 43V71','mint',5)+glint('M16 34L49 17');
    art.check=tube('M50 10A40 40 0 1 1 49.9 10Z','mint',8)+tick;
    art['qr-code']=art.scan;
    art.grid=[0,1,2,3].map(i=>`<g transform="translate(${7+46*(i%2)} ${7+46*Math.floor(i/2)})">${lens('M11 0H27Q38 0 38 11V27Q38 38 27 38H11Q0 38 0 27V11Q0 0 11 0Z',['blue','sky','mint','iris'][i])}</g>`).join('');
    // Keep the same glass materials while giving each workflow a recognizable
    // object. Gate evidence, pending reviews and approvals stay visually distinct.
    const clockBadge=lens('M50 8A42 42 0 1 1 49.9 8Z','sky',true)+art.clock;
    art['gate-entry']=tube('M22 87V39Q50 11 78 39V87','iris',6)+
      tube('M33 32V87M44 26V87M56 26V87M67 32V87','blue',4)+
      lens('M7 35H22V90H7ZM78 35H93V90H78Z','sky')+
      lens('M25 28A10 10 0 1 1 5 28A10 10 0 1 1 25 28ZM96 28A10 10 0 1 1 76 28A10 10 0 1 1 96 28Z','sky')+
      lens('M40 58H64V46L88 66L64 86V74H40Q35 74 35 69V63Q35 58 40 58Z','mint')+glint('M11 40V79M83 40V52');
    art.briefcase=tube('M32 29V20Q32 12 40 12H60Q68 12 68 20V29','blue',8)+
      lens('M13 28H87Q94 28 94 36V78Q94 87 85 87H15Q6 87 6 78V36Q6 28 13 28Z','blue')+
      lens('M6 36Q6 28 15 28H85Q94 28 94 36V52Q50 66 6 52Z','sky',true)+
      lens('M43 51H57V65Q57 70 52 70H48Q43 70 43 65Z','mint')+glint('M12 39Q12 33 19 33');
    art['briefcase-review']='<g transform="translate(0 -5) scale(.85)">'+art.briefcase+'</g>'+
      '<g transform="translate(55 43) scale(.46)">'+page+tube('M28 43H68M28 57H68M28 71H54','blue',6)+'</g>';
    art['teacher-coverage']=lens('M34 9H86Q94 9 94 17V59Q94 67 86 67H34Q27 67 27 59V17Q27 9 34 9Z','sky',true)+
      tube('M39 24H80M39 36H72','blue',4)+tube('M60 68V83','iris',5)+
      '<g transform="translate(-1 29) scale(.63)">'+person('blue')+'</g>'+tube('M30 66L52 44','blue',5)+
      lens('M60 72H77V63L96 78L77 93V84H60Z','mint');
    art.timetable=card+tube('M24 55H28M46 55H50M24 72H28','blue',7)+
      '<g transform="translate(53 51) scale(.47)">'+clockBadge+'</g>';
    art.megaphone=lens('M26 58H42L51 86Q52 92 46 92H38Q33 92 32 87Z','iris')+
      lens('M30 34L79 13V76L30 57Z','sky')+lens('M13 32H33V61H13Q6 61 6 54V39Q6 32 13 32Z','blue')+
      lens('M79 13Q91 16 91 44Q91 72 79 76Q69 72 69 44Q69 16 79 13Z','blue',true)+
      tube('M94 27L98 23M96 45H99M94 63L98 67','mint',4)+glint('M15 37H27M43 33L62 25');
    art.notices=lens('M15 9H70Q79 9 79 18V57Q79 66 70 66H26L14 76V66Q7 66 7 57V18Q7 9 15 9Z','iris',true)+
      tube('M23 25H64M23 39H52','iris',5)+
      lens('M36 39H86Q94 39 94 47V82Q94 90 86 90H47L35 98V90Q27 90 27 82V47Q27 39 36 39Z','sky')+
      tube('M43 55H79M43 69H72','mint',5)+glint('M33 50Q33 44 39 44');
    art['scan-alert']=art.scan+lens('M47 30Q50 25 53 30L77 73Q80 79 73 79H27Q20 79 23 73Z','iris',true)+
      tube('M50 43V59M50 69V70','blue',6);
    art.timecard=page+tube('M28 43H62M28 57H48M28 71H43','blue',5)+
      '<g transform="translate(52 50) scale(.49)">'+clockBadge+'</g>';
    art['learner-calendar']=card+'<g transform="translate(32 35) scale(.54)">'+person('blue')+'</g>';
    art['attendance-register']=page+tube('M28 44H43M28 58H43M28 72H43M57 44H68M57 58H68M57 72H68','blue',5)+
      tube('M51 39V79','sky',3);
    // Smaller tools keep their original silhouette, with a beveled glass stroke.
    for(const [name,shape] of Object.entries(paths)){
      if(art[name])continue;
      art[name]=`<g transform="translate(2 1) scale(4)" fill="none">
        <g stroke="#0c50a8" stroke-width="2.6">${shape}</g>
        <g stroke="#35c9fc" stroke-width="1.9" transform="translate(0 -.12)">${shape}</g>
        <g stroke="#ebffff" stroke-width=".62" transform="translate(-.32 -.48)">${shape}</g></g>`;
    }
    art.report=art['file-chart'];
    return Object.fromEntries(Object.entries(art).map(([name,body])=>{
      const paint=Object.keys(colors).filter(c=>body.includes('#'+c)).map(paints).join('');
      return [name,`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" stroke-linejoin="round" stroke-linecap="round">
        <defs>${defs}${paint}</defs><ellipse cx="50" cy="92" rx="49" ry="8" fill="url(#pool)"/>${body}</svg>`];
    }));
  }
  function installObjectIcons() {
    if(document.getElementById('ag-object-art'))return;
    // Bind by meaning, not by tile order. This also covers lazy dashboard cards.
    const slots={
      users:'.admin-workspace-shortcuts [data-ui-icon="graduation"], .learner-metric:has(#learnerTotal) .teacher-v3-metric-icon, .metric-card:has(#activeStudentRecords) .metric-icon, .tt-stat:has(#ttStatAdvisory) .tt-stat-icon, .parent-stat .stat-symbol.blue',
      'id-card':'.admin-workspace-shortcuts [data-ui-icon="users"], .dh-command-metric:has(#dhTeacherTotal) .dh-metric-icon, [data-admin-go="accounts"] .admin-action-icon',
      'clipboard-check':'.admin-workspace-shortcuts [data-ui-icon="book"], #teacherTodayAttendance .teacher-today-symbol, .metric-card:has(#withVerifiedPunch) .metric-icon, [data-metric="total"] .student-summary-icon, [data-form48-tab="review"] .form48-nav-icon',
      'learner-calendar':'.learner-metric:has(#learnerMonthDays) .teacher-v3-metric-icon',
      'attendance-register':'#teacherTodaySf2 .teacher-today-symbol',
      timecard:'[data-form48-tab="reports"] .form48-nav-icon',
      'file-text':'.attendigo-memo-icon',
      'calendar-check':'.planner-dashboard-icon',
      timetable:'#teacherTodaySchedule .teacher-today-symbol, .tt-stat:has(#ttStatSessions) .tt-stat-icon',
      calendar:'.dh-attention-row:has(#dhTeacherLeave) .dh-attention-icon, [data-form48-tab="leave"] .form48-nav-icon',
      book:'[data-metric="class"] .student-summary-icon, .tt-stat:has(#ttStatSubjects) .tt-stat-icon',
      user:'.dh-command-metric:has(#dhTeacherActive) .dh-metric-icon',
      check:'.learner-metric:has(#learnerPresent) .teacher-v3-metric-icon, .parent-stat .stat-symbol.green, .planner-stat-1 .planner-stat-icon',
      clock:'.learner-metric:has(#learnerPending) .teacher-v3-metric-icon, .metric-card:has(#pendingDtrSlots) .metric-icon, [data-metric="late"] .student-summary-icon, .dh-attention-row:has(#dhCoverageAlerts) .dh-attention-icon, .tt-stat:has(#ttStatDuration) .tt-stat-icon, .parent-stat .stat-symbol.amber, .planner-stat-0 .planner-stat-icon',
      scan:'.metric-card:has(#acceptedClassCheckins) .metric-icon',
      'gate-entry':'[data-metric="gate"] .student-summary-icon',
      swap:'[data-metric="pending"] .student-summary-icon, .dh-command-metric:has(#dhTeacherCovers) .dh-metric-icon',
      'teacher-coverage':'.dh-command-metric:has(#dhUncoveredClasses) .dh-metric-icon',
      settings:'[data-form48-tab="config"] .form48-nav-icon',
      shield:'[data-admin-go="permissions"] .admin-action-icon',
      building:'[data-admin-go="departments"] .admin-action-icon',
      close:'.parent-stat .stat-symbol.red'
    };
    const hosts=':is(.nav-icon,.principal-nav-item .principal-nav-icon,.stat-icon,.admin-module-icon,.platform-icon,.platform-metric-icon,.dh-shortcut-icon,.quick-action-icon,.admin-operations-icon,.admin-workspace-shortcuts [data-ui-icon],.ax-page-links .workspace-control-icon,.dashboard-open-scanner-icon,.admin-notification-icon,.menu-symbol,.dh-monitor-heading-icon,.dh-kpi-icon,.dh-panel-glyph,.dh-metric-icon,.dh-attention-icon,.admin-metric-icon,.teacher-v3-metric-icon,.student-summary-icon,.parent-summary-icon,.metric-icon,.class-qr-link-icon,.scan-setup-icon,.form48-nav-icon,.teacher-today-symbol,.planner-dashboard-icon,.attendigo-memo-icon,.tt-stat-icon,.admin-action-icon,.parent-stat .stat-symbol,.planner-stat-icon)';
    // Older cached markup lacks semantic annotations. Preserve its objects,
    // but let an explicit current annotation always own the feature's meaning.
    const legacySlots=Object.fromEntries(Object.entries(slots).map(([name,selectors])=>[
      name,selectors.split(',').map(selector=>selector.trim()+':not([data-icon-name])').join(', ')
    ]));
    const style=document.createElement('style');
    style.id='ag-object-art';
    const rules=[];
    const names=[];
    for(const [name,image] of Object.entries(glassArtwork())){
      const key='[data-icon-name="'+name+'"]';
      const standard=':where('+hosts+')'+key;
      const target=legacySlots[name]?standard+', '+legacySlots[name]:standard;
      rules.push(target+'{--ag-object:url("data:image/svg+xml,'+encodeURIComponent(image)+'")}');
      names.push(key);
    }
    const all='html body :is('+hosts+':is('+names.join(',')+'), '+Object.values(legacySlots).join(',')+')';
    // Important declarations in this layer take precedence over the old
    // unlayered sidebar resets, including the active and collapsed states.
    style.textContent='@media screen and (forced-colors: none){@layer ag-icon-art {'+rules.join('')+
      all+'{background:transparent var(--ag-object) center / contain no-repeat!important;box-shadow:none!important;border-color:transparent!important;border-radius:0!important;filter:drop-shadow(0 2px 2px #087dcd38)}'+
      all+' > svg{opacity:0!important}'+
      '#sidebar .nav-icon[data-icon-name] > svg > :is(path,rect,circle,line,polyline,polygon,ellipse){stroke:currentColor!important;fill:none!important}'+
      'html body :is(.parent-stat .stat-symbol,.planner-stat-0 .planner-stat-icon,.planner-stat-1 .planner-stat-icon){font-size:0!important}}}';
    document.head.append(style);
  }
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
  function init(){installGlassPaint();installObjectIcons();const style=document.createElement('style');style.textContent='#refreshButton::before,#refreshButton::after,#platformRefreshButton::before,#platformRefreshButton::after,#studentRefresh::before,#studentRefresh::after,#refreshDashboard::before,#refreshDashboard::after{content:none!important;display:none!important}';document.head.append(style);render();new MutationObserver(render).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-ui-icon','data-attendigo-role']});}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
