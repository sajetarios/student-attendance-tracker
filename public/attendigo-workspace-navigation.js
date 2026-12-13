'use strict';

(() => {
  function launch(user) {
    const sidebar = document.getElementById('sidebar');
    const nav = sidebar?.querySelector('.side-nav');
    if (!nav) return;
    const groups = [...nav.querySelectorAll('.nav-group-toggle[aria-controls]')];
    const search = document.getElementById('simpleNavSearch');

    function setExpanded(toggle, expanded) {
      const children = document.getElementById(toggle.getAttribute('aria-controls'));
      if (!children) return;
      toggle.setAttribute('aria-expanded', String(expanded));
      children.hidden = !expanded;
    }

    const current = nav.querySelector('.nav-item[aria-current="page"]:not([hidden])')
      || nav.querySelector('.nav-item.active:not([hidden])');
    const currentGroup = current?.closest('.nav-group')?.querySelector('.nav-group-toggle');
    const teachingGroup = user?.role === 'TEACHER' && (!current || current.id === 'dashboardNav')
      ? nav.querySelector('.nav-group-toggle[data-nav-group="people"]')
      : null;
    for (const group of groups) setExpanded(group, group === (currentGroup || teachingGroup));

    new MutationObserver(records => {
      if (search?.value.trim()) return;
      for (const {target} of records) {
        if (target.getAttribute('aria-current') !== 'page' || target.hidden) continue;
        const group = target.closest('.nav-group')?.querySelector('.nav-group-toggle');
        if (group) setExpanded(group, true);
      }
    }).observe(nav, {subtree:true, attributes:true, attributeFilter:['aria-current']});
  }

  if (document.querySelector('.portal-layout[data-attendigo-role]')) {
    window.attendigoStaffIdentity?.then(user => requestAnimationFrame(() => launch(user)));
  } else {
    document.addEventListener('attendigo:portal-ready', () => {
      window.attendigoStaffIdentity?.then(user => requestAnimationFrame(() => launch(user)));
    }, {once:true});
  }
})();
