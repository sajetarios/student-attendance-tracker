/* Global WCAG 2.1 AA keyboard focus-trap, Escape dismissal, and focus restoration
 * for custom role="dialog"[aria-modal="true"] overlays across all AttendiGo portals. */
(() => {
  'use strict';
  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  const activeStack = [];
  const openerMap = new WeakMap();

  function isVisibleDialog(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest('[hidden]')) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return true;
  }

  function focusablesInside(dialog) {
    return [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter(el => {
      if (el.hidden || el.closest('[hidden]')) return false;
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      return !style || (style.display !== 'none' && style.visibility !== 'hidden');
    });
  }

  function findCloseButton(dialog) {
    return dialog.querySelector(
      '[data-dialog-close], button[aria-label*="close" i], button.modal-close, button.close-btn, button[id*="Close"], button[id*="Cancel"]'
    );
  }

  function activateDialog(dialog) {
    if (activeStack.includes(dialog)) return;
    const opener = document.activeElement && !dialog.contains(document.activeElement)
      ? document.activeElement : null;
    if (opener) openerMap.set(dialog, opener);
    activeStack.push(dialog);
    if (!dialog.contains(document.activeElement)) {
      const target = dialog.querySelector('[autofocus]') || focusablesInside(dialog)[0] || dialog;
      if (target === dialog && !dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
      try { target.focus({ preventScroll: true }); } catch {}
    }
  }

  function deactivateDialog(dialog) {
    const idx = activeStack.indexOf(dialog);
    if (idx === -1) return;
    activeStack.splice(idx, 1);
    const opener = openerMap.get(dialog);
    openerMap.delete(dialog);
    if (opener && opener.isConnected && !opener.closest('[hidden]') && typeof opener.focus === 'function') {
      try { opener.focus({ preventScroll: true }); } catch {}
    }
  }

  function syncDialogs() {
    const visible = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(isVisibleDialog);
    for (const d of [...activeStack]) {
      if (!visible.includes(d)) deactivateDialog(d);
    }
    for (const d of visible) {
      if (!activeStack.includes(d)) activateDialog(d);
    }
  }

  document.addEventListener('keydown', event => {
    const dialog = activeStack[activeStack.length - 1];
    if (!dialog || !isVisibleDialog(dialog)) return;
    if (event.key === 'Escape') {
      const closeBtn = findCloseButton(dialog);
      if (closeBtn && !closeBtn.disabled) {
        event.preventDefault();
        closeBtn.click();
      }
      return;
    }
    if (event.key !== 'Tab') return;
    const items = focusablesInside(dialog);
    if (!items.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  });

  if (typeof MutationObserver === 'function' && document.documentElement) {
    let scheduled = false;
    const queueSync = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => { scheduled = false; syncDialogs(); });
    };
    const observer = new MutationObserver(queueSync);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style', 'aria-hidden', 'open']
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncDialogs, { once: true });
  } else {
    syncDialogs();
  }
  window.AttendigoModalFocusTrap = Object.freeze({ syncDialogs, focusablesInside });
})();
