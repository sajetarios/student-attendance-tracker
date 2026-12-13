'use strict';

(() => {
  function staff(view, platformPanel) {
    if (view === 'dashboard' || view === 'platform') return;
    const id = view === 'academic' ? 'academicAdminWorkspace' : view + 'View';
    const panel = platformPanel || document.getElementById(id);
    panel?.setAttribute('data-module-surface', '');
  }

  function principal(name, panel) {
    document.querySelector('.principal-content')?.setAttribute('data-current-module', name);
    if (name !== 'overview') panel?.setAttribute('data-module-surface', '');
  }

  window.AttendigoModuleLayout = Object.freeze({staff, principal});
})();
