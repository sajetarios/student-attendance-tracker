'use strict';

(() => {
  function launch() {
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

    for (const group of groups) {
      const current = group.closest('.nav-group')?.querySelector('[aria-current="page"]');
      setExpanded(group, Boolean(current && !current.hidden));
    }

    new MutationObserver(records => {
      if (search?.value.trim()) return;
      for (const {target} of records) {
        if (target.getAttribute('aria-current') !== 'page' || target.hidden) continue;
        const group = target.closest('.nav-group')?.querySelector('.nav-group-toggle');
        if (group) setExpanded(group, true);
      }
    }).observe(nav, {subtree:true, attributes:true, attributeFilter:['aria-current']});
  }

  document.addEventListener('attendigo:portal-ready', () => {
    window.attendigoStaffIdentity?.then(() => requestAnimationFrame(launch));
  }, {once:true});
})();
