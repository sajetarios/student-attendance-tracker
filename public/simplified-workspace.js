/* Attendigo simplified role workspace.
   Presentation and navigation hierarchy only. Reuses original authorized links,
   their IDs, hrefs, event handlers and view controllers; never changes permissions. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const menu = key => document.querySelector('#sidebar .nav-submenu[data-submenu="' + key + '"]');
  const group = key => document.querySelector('#sidebar .nav-group-toggle[data-nav-group="' + key + '"]')?.closest('.nav-group');
  const label = (key, value) => {
    const text = group(key)?.querySelector('.nav-group-toggle .nav-label');
    if (text) text.textContent = value;
  };
  const move = (item, destination, first = false) => {
    const link = typeof item === 'string' ? $(item) : item;
    const target = menu(destination);
    // Move the actual node; never clone or create a privileged shortcut.
    if (!link || !target || link.parentElement === target) return;
    if (first) target.prepend(link);
    else target.append(link);
  };
  const authorizedChildren = node =>
    [...(node?.querySelectorAll('.nav-submenu .nav-item') || [])].filter(link => !link.hidden);

  function arrangeSidebar(role) {
    const nav = document.querySelector('#sidebar .side-nav');
    if (!nav || role === 'GATE_KEEPER' || role === 'PARENT' || role === 'STUDENT') return;

    if (role === 'SCHOOL_ADMIN') {
      label('people', 'Learners & Families');
      label('users', 'Staff & Access');
      label('academics', 'Academic Management');
      label('attendanceManagement', 'Attendance Management');
      label('settings', 'School Settings');
      label('reports', 'Reports & Compliance');
    } else if (role === 'DEPARTMENT_HEAD') {
      move('myGateAttendanceNav', 'personalAttendance');
      move('officialBusinessNav', 'personalAttendance');
      move('schedulesNav', 'people');
      move('plannerNav', 'people');
      label('people', 'Department Management');
      label('personalAttendance', 'My Attendance');
      label('operations', 'Requests & Approvals');
      label('reports', 'Reports');
    } else if (role === 'TEACHER') {
      move('plannerNav', 'academics');
      move('ecrNav', 'academics');
      label('academics', 'Planning & Grading');
      move('teacherLunchQrNav', 'assignedDuties');
      label('people', 'My Classes');
      label('personalAttendance', 'My Attendance');
      label('assignedDuties', 'Assigned Duties');
      label('reports', 'Reports');
    }

    // Reconcile the final order after both the entitlement renderer and this
    // legacy grouping pass have run. Compare complete order to avoid observer loops.
    const orderChildren = (container, items) => {
      if (!container) return;
      const existing = Array.from(container.children);
      const preferred = items.filter(node => node && node.parentElement === container);
      const next = [...preferred, ...existing.filter(node => !preferred.includes(node))];
      if (next.some((node, index) => node !== existing[index])) next.forEach(node => container.append(node));
    };
    const priority = role === 'SCHOOL_ADMIN'
      ? []
      : role === 'DEPARTMENT_HEAD'
      ? [$('dashboardNav'), group('people'), group('operations'), group('attendanceManagement'), group('personalAttendance'), group('reports'), group('academics'), group('settings')]
      : [$('dashboardNav'), group('people'), group('academics'), group('personalAttendance'), group('assignedDuties'), group('reports'), group('operations'), group('settings')];
    orderChildren(nav, priority);
    if (role === 'TEACHER') {
      label('people', 'Teaching & Classes');
      orderChildren(menu('people'), ['schedulesNav','classAttendanceNav','classroomToolkitNav','studentsNav','studentAccountsNav'].map($));
      orderChildren(menu('academics'), [$('plannerNav'), $('ecrNav')]);
    } else if (role === 'DEPARTMENT_HEAD') {
      label('people', 'Department Management');
      orderChildren(menu('people'), ['schedulesNav','teachersNav','studentsNav','plannerNav'].map($));
    } else if (role === 'SCHOOL_ADMIN') {
      orderChildren(menu('people'), [$('studentsNav'), $('parentsNav')]);
    }
    nav.dataset.axMenuOrganization = 'v56';
    // Hide only genuinely empty structural containers. Existing role-based
    // hidden flags remain authoritative; never unhide a forbidden link or group.
    nav.querySelectorAll('.nav-group').forEach(wrapper => {
      // Only this new, role-scoped duty group changes its structural visibility
      // as the server verifies a presenter's assignment.
      if (wrapper.id === 'assignedDutiesNavGroup') {
        const hasDuties = role === 'TEACHER' && authorizedChildren(wrapper).length > 0;
        wrapper.toggleAttribute('hidden', !hasDuties);
        return;
      }
      if (!authorizedChildren(wrapper).length && !wrapper.hidden) wrapper.hidden = true;
    });
  }

  function focusActiveGroup() {
    const nav = document.querySelector('#sidebar .side-nav');
    const activeLink = [...(nav?.querySelectorAll('.nav-item.active') || [])]
      .find(link => !link.hidden);
    const activeWrapper = activeLink?.closest('.nav-group');
    const currentToggle = activeWrapper?.querySelector('.nav-group-toggle[data-nav-group]');
    if (currentToggle && !activeWrapper.hidden) {
      currentToggle.setAttribute('aria-expanded', 'true');
      const children = menu(currentToggle.dataset.navGroup);
      if (children) children.hidden = false;
    }
  }

  function setUpNavigationSearch() {
    const sidebar = $('sidebar');
    const nav = sidebar?.querySelector('.side-nav');
    if (!sidebar || !nav || $('simpleNavSearch')) return;
    const searchLabel = document.createElement('label');
    searchLabel.className = 'simple-nav-search';
    searchLabel.htmlFor = 'simpleNavSearch';
    const caption = document.createElement('span');
    caption.className = 'simple-nav-search-caption';
    caption.textContent = 'Find a feature';
    const input = document.createElement('input');
    input.id = 'simpleNavSearch';
    input.type = 'search';
    input.autocomplete = 'off';
    input.placeholder = 'Search your menu…';
    searchLabel.append(caption, input);
    sidebar.insertBefore(searchLabel, nav);
    const searchStatus = document.createElement('span');
    searchStatus.className = 'sidebar-section-label';
    searchStatus.setAttribute('role', 'status');
    searchStatus.hidden = true;
    sidebar.insertBefore(searchStatus, nav);

    const before = new Map();
    const clear = () => {
      searchStatus.hidden = true;
      nav.querySelectorAll('.simple-nav-filtered').forEach(node =>
        node.classList.remove('simple-nav-filtered'));
      for (const [toggle, expanded] of before) {
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        const children = menu(toggle.dataset.navGroup);
        if (children) children.hidden = !expanded;
      }
      before.clear();
    };
    input.addEventListener('input', () => {
      const query = input.value.trim().toLocaleLowerCase();
      if (!query) { clear(); return; }
      const words = query.split(/\s+/);
      const matches = (link, heading = '') => {
        const label = link.querySelector('.nav-label')?.textContent || link.textContent;
        const names = [label, link.title, heading].join(' ').toLocaleLowerCase();
        return words.every(word => names.includes(word));
      };
      if (!before.size) {
        nav.querySelectorAll('.nav-group-toggle[data-nav-group]').forEach(toggle => {
          before.set(toggle, toggle.getAttribute('aria-expanded') === 'true');
        });
      }
      let resultCount = 0;
      for (const child of nav.children) {
        if (child.hidden) continue;
        if (!child.matches('.nav-group')) {
          const visible = child.matches('.nav-item') && matches(child);
          child.classList.toggle('simple-nav-filtered', !visible);
          if (visible) resultCount++;
          continue;
        }
        const toggle = child.querySelector('.nav-group-toggle[data-nav-group]');
        const links = authorizedChildren(child);
        const heading = toggle?.querySelector('.nav-label')?.textContent;
        let groupMatches = 0;
        for (const link of links) {
          const ok = matches(link, heading);
          link.classList.toggle('simple-nav-filtered', !ok);
          if (ok) groupMatches++;
        }
        resultCount += groupMatches;
        child.classList.toggle('simple-nav-filtered', groupMatches === 0);
        if (groupMatches && toggle) {
          toggle.setAttribute('aria-expanded', 'true');
          const submenu = menu(toggle.dataset.navGroup);
          if (submenu) submenu.hidden = false;
        }
      }
      searchStatus.textContent = resultCount ? '' : 'No matching destinations';
      searchStatus.hidden = resultCount > 0;
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape' && input.value) {
        event.preventDefault();
        event.stopPropagation();
        input.value = '';
        clear();
      }
    });
    nav.addEventListener('click', event => {
      const toggle = event.target.closest('.nav-group-toggle[data-nav-group]');
      if (input.value.trim()) { input.value = ''; clear(); }
      if (!toggle && event.target.closest('.nav-item')) {
        // Keep all other groups as the user left them. The original handler
        // alone controls individual collapse/expand interactions.
        requestAnimationFrame(focusActiveGroup);
      }
    });
    window.addEventListener('popstate', () => requestAnimationFrame(focusActiveGroup));
  }

  function detailsBlock(id, summaryText, parent, contents) {
    if (!parent || !contents?.length || $(id)) return null;
    const details = document.createElement('details');
    details.id = id;
    details.className = 'simple-workspace-details';
    const summary = document.createElement('summary');
    summary.textContent = summaryText;
    const body = document.createElement('div');
    body.className = 'simple-workspace-details-body';
    details.append(summary, body);
    parent.append(details);
    contents.forEach(item => body.append(item));
    return details;
  }

  function simplifyPlatformOverview() {
    const overview = document.querySelector('#platformWorkspace [data-platform-tab="overview"]');
    const storage = $('platformStorageCard');
    if (!overview || !storage || $('simplePlatformStorage')) return;
    detailsBlock('simplePlatformStorage', 'Database storage & technical details',
      overview, [storage]);
  }

  function monitorRoleNavigation(role) {
    const nav = document.querySelector('#sidebar .side-nav');
    if (!nav || typeof MutationObserver !== 'function') return;
    let scheduled = false;
    const observer = new MutationObserver(records => {
      // Entitlement changes can re-run the original navigation renderer.
      // Ignore ordinary menu expansion and text/badge updates: only re-group
      // actual relocated links or role-based visibility changes.
      const changed = records.some(record =>
        (record.type === 'childList' && record.target.matches?.('.side-nav,.nav-submenu')) ||
        (record.type === 'attributes' && record.attributeName === 'hidden' &&
          record.target.matches?.('.nav-item,.nav-group'))
      );
      if (!changed || scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        arrangeSidebar(role);
        const search = $('simpleNavSearch');
        if (search?.value.trim()) search.dispatchEvent(new Event('input', { bubbles: true }));
        else focusActiveGroup();
      });
    });
    observer.observe(nav, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['hidden']
    });
  }

  function init(user) {
    const role = user?.role;
    if (!['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER', 'SUPER_ADMIN'].includes(role)) return;
    document.documentElement.classList.add('attendigo-simple-workspace');
    document.documentElement.dataset.simpleWorkspaceRole = role;
    if (role === 'SUPER_ADMIN') {
      simplifyPlatformOverview();
      setUpNavigationSearch();
      return;
    }
    arrangeSidebar(role);
    // The HTML initially expands every authorized group. Keep that default
    // instead of turning navigation into a single-open accordion.
    focusActiveGroup();
    setUpNavigationSearch();
    monitorRoleNavigation(role);
  }

  let initialized = false;
  function initialize() {
    if (initialized || !window.attendigoStaffIdentity?.then) return;
    window.attendigoStaffIdentity.then(user => {
      if (initialized) return;
      initialized = true;
      init(user);
    }).catch(() => {});
  }

  document.addEventListener('attendigo:portal-ready', initialize);
  // The verified role may already be applied when this deferred script loads.
  if (document.querySelector('.portal-layout[data-attendigo-role]')) initialize();
})();
