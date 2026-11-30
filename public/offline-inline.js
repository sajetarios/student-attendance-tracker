/* In-document transition to the existing signed native workspace. No iframe,
 * new page, legacy session stamp, or localStorage-derived authorization. */
(() => {
  'use strict';
  const routes = new Set(['/portal.html','/principal.html','/student-portal.html','/parent-portal.html']);
  if (!routes.has(location.pathname)) return;
  let entering = null;
  let activated = false;
  function active() { return activated; }
  function enter() {
    if (entering) return entering;
    activated = true;
    entering = (async () => {
      // Original dashboard nodes stay in the document but must never expose
      // stale private records or accept actions after a transport failure.
      const host = document.createElement('section');
      host.id = 'attendigo-inline-offline';
      host.setAttribute('aria-label','Dashboard offline mode');
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto;background:#f4f6fc;color:#182947;visibility:visible;';
      document.body.append(host);
      document.documentElement.dataset.attendigoInlineOffline = 'true';
      const isolate = child => {
        if (child !== host && child.tagName !== 'SCRIPT' && child.tagName !== 'STYLE' && child.tagName !== 'LINK') {
          child.inert = true;
          child.style.setProperty('display','none','important');
          child.setAttribute('aria-hidden','true');
        }
      };
      for (const child of document.body.children) isolate(child);
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes)
          if (node.nodeType === 1 && node.parentNode === document.body) isolate(node);
      }).observe(document.body,{childList:true});
      document.documentElement.style.visibility = '';
      document.body.style.visibility = 'visible';
      // Prevent a previously open camera or dialog from continuing behind
      // the verified offline surface. Native camera starts only on request.
      for (const video of document.querySelectorAll('video')) {
        try { for (const track of video.srcObject?.getTracks?.() || []) track.stop(); } catch {}
      }
      const header = document.createElement('header');
      header.className = 'workspace-header';
      const brand = document.createElement('span'); brand.className = 'brand'; brand.textContent = 'Attendigo';
      const connection = document.createElement('span'); connection.className = 'connection'; connection.textContent = 'Offline';
      header.append(brand,connection);
      const main = document.createElement('main'); main.className = 'workspace';
      const locked = document.createElement('section'); locked.className = 'workspace-status';
      const title = document.createElement('h1'); title.textContent = 'Checking dashboard offline access';
      const status = document.createElement('p'); status.setAttribute('role','status'); status.textContent = 'Verifying the device’s signed authorization and cached school records.';
      const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry connection';
      retry.addEventListener('click',async () => {
        const health = await window.AttendigoOfflineLifecycle?.checkReachability?.();
        if (health?.ok && health?.dbAvailable) location.reload();
        else status.textContent = 'Connection unavailable. Saved records remain on this device.';
      });
      locked.append(title,status,retry);
      const mount = document.createElement('section'); mount.id = 'offline-authorized-workspace'; mount.hidden = true;
      main.append(locked,mount); host.append(header,main);
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/offline-dashboard-shell.css?v=2'; document.head.append(css);
      try {
        const runtime = window.AttendigoOfflineDashboardRuntime;
        if (!runtime) throw Error('Native dashboard files not ready.');
        const initialReachStatus = {
          reachable: false,
          state: 'offline',
          label: navigator.onLine === false ? 'Offline' : 'Offline · server unreachable'
        };
        await runtime.boot({ root:host, embedded:true, initialReachStatus });
        if (mount.hidden) {
          await new Promise(resolve => setTimeout(resolve, 300));
          await runtime.boot({ root:host, embedded:true, initialReachStatus });
        }
        if (mount.hidden) {
          title.textContent = 'Offline access not ready';
          status.textContent = 'Reconnect to finish automatic device authorization. No new attendance can be saved until authorization is verified.';
        }
      } catch {
        title.textContent = 'Offline workspace unavailable';
        status.textContent = 'Reconnect to refresh the dashboard files. Existing saved attendance has not been deleted.';
      }
      // Reconnect to the same canonical dashboard, never to a standalone tool.
      // Preserve any unsaved in-progress selections before reloading.
      window.addEventListener('online',async () => {
        const health = await window.AttendigoOfflineLifecycle?.checkReachability?.();
        if (health?.ok && health?.dbAvailable) {
          if (host.dataset.unsavedOfflineDrafts === 'true') {
            status.textContent = 'Connection restored. Save your unsaved offline selections or click Retry connection to return online.';
            return;
          }
          location.reload();
        }
      });
      return !mount.hidden;
    })();
    return entering;
  }
  window.AttendigoInlineOffline = Object.freeze({ enter, active });
  // WebKit and some mobile networks do not reliably emit an offline event.
  // Use the existing lightweight reachability endpoint only while a verified
  // dashboard is visible; the signed runtime remains the sole offline authority.
  let probeInFlight = false;
  async function checkConnection() {
    if (activated || document.hidden || probeInFlight || !window.__attendigoVerifiedSession?.user) return;
    if (navigator.onLine === false) { void enter(); return; }
    probeInFlight = true;
    try {
      const health = await window.AttendigoOfflineLifecycle?.checkReachability?.(2500);
      if (health && (health.offline || health.unreachable || health.status >= 500 ||
          (health.status === 200 && !health.dbAvailable))) void enter();
    } finally { probeInFlight = false; }
  }
  const monitor = setInterval(() => {
    if (activated) clearInterval(monitor);
    else void checkConnection();
  }, 4000);
  monitor?.unref?.();
  window.addEventListener('offline',() => void enter());
  window.addEventListener('focus',() => void checkConnection());
  document.addEventListener('visibilitychange',() => void checkConnection());
  if (navigator.onLine === false) void enter();
})();
