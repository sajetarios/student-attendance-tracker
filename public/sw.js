const CACHE = "attendigo-v651-billing-documents";

// Only public, non-personal offline shells and their executable dependencies.
// An update must not discard the working cache before these are all ready.
const OFFLINE_TOOL_PAGES = ["/offline-sheet.html", "/gate-offline.html", "/student-qr-offline.html", "/offline-welcome.html", "/class-qr-checkin.html", "/staff-lunch-checkin.html"];
const OFFLINE_REQUIRED = [
  ...OFFLINE_TOOL_PAGES,
  // Keep the shared offline preparation URL available alongside the current scanner.
  "/staff-lunch-checkin.js?v=6",
  "/staff-lunch-checkin.js?v=7",
  "/staff-lunch-checkin.js?v=8",
  "/staff-precise-location.js?v=1",
  "/portal.css",
  // A saved native portal shell can still reference v20 during this update.
  "/attendigo-sidebar-adaptive.css?v=20",
  "/attendigo-sidebar-adaptive.css?v=21",
  "/assets/attendigo-symbol-transparent.svg?v=2",
  "/offline-dashboard.html",
  "/offline-dashboard-shell.css?v=2",
  "/attendigo-login-motion.css?v=5",
  "/attendigo-login-refinement.css?v=9",
  "/offline-dashboard-policy.js?v=1",
  "/offline-lease-crypto.js?v=1",
  "/offline-authorization-store.js?v=2",
  "/offline-snapshot-store.js?v=2",
  "/offline-qr-client.js?v=1",
  "/offline-qr-render.js?v=1",
  "/offline-dashboard-runtime.js?v=8",
  "/offline-inline.js?v=5",
  "/session-guard.js?v=11",
  "/offline-provisioning.js?v=2",
  "/offline-lifecycle.js?v=12",
  "/attendigo-experience.css?v=5",
  "/attendigo-portal-layout.css?v=3",
  "/attendigo-portal-layout.css?v=4",
  "/attendigo-revamp.css?v=11",
  "/attendigo-role-workspaces.js?v=12",
  "/attendigo-signature.css?v=15",
  "/school-weather-widget.js?v=4",
  "/school-weather-widget.js?v=5",
  "/attendigo-layout-density.css?v=1",
  "/app-dialog.css?v=2",
  "/app-dialog.js?v=1",
  "/typography.css?v=1",
  "/offline-account-guard.js?v=2",
  "/offline-attendance.js?v=9",
  "/offline-sheet.js?v=8",
  "/attendance-sync-center.js?v=7",
  "/attendance-sync-center.css?v=5",
  "/gate-offline.js?v=11",
  "/student-qr-offline.js?v=6",
  "/student-qr-offline-page.js?v=6",
  "/student-qr-scanner.js?v=9",
  "/fonts/InterVariable.woff2",
  "/fonts/InterVariable-Italic.woff2",
  "/attendigo-brand.css?v=2",
  "/attendigo-brand-refresh.css?v=5",
  "/assets/attendigo-symbol-transparent.svg?v=5",
  "/assets/attendigo-favicon.png?v=3",
  "/assets/attendigo-apple-touch-icon.png?v=3",
  "/manifest.webmanifest",
  "/vendor/html5-qrcode.min.js",
  "/assets/attendigo-official-lockup.svg?v=5"
];

const SHELL = [
  "/modal-focus-trap.js?v=1",
  "/attendigo-revamp.css?v=6",
  "/attendigo-role-workspaces.js?v=10",
  "/attendigo-revamp.css?v=9",
  "/attendigo-revamp.css?v=10",
  "/department-workspaces.css?v=1",
  "/attendigo-adaptive-palette.js?v=5",
  "/install.html",
  "/attendigo-install.js?v=5",
  "/attendigo-install.js?v=6",
  "/attendigo-install-walkthrough.js?v=2",
  "/attendigo-install.css?v=6",
  "/typography.css?v=1",
  "/attendigo-form-overlap-guard.css?v=3",
  "/attendigo-workspace-density-theme.css?v=1",
  "/attendigo-unified-workspace.css?v=1",
  "/attendigo-unified-navigation.js?v=1",
  "/attendigo-insights.js?v=2",
  "/attendigo-workspace-navigation.js?v=3",
  "/attendigo-module-layout.js?v=4",
  "/simplified-workspace.js?v=13",
  "/simplified-workspace.css?v=6",
  "/school-admin-workspace.css?v=6",
  "/assets/admin-campus.webp?v=1",
  "/teacher-timetable-identities.css?v=6",
  "/schedule-relationships.js?v=2",
  "/fonts/InterVariable.woff2",
  "/fonts/InterVariable-Italic.woff2",
  "/attendigo-brand-refresh.css?v=5",
  "/assets/attendigo-favicon.png?v=3",
  "/assets/attendigo-apple-touch-icon.png?v=3",
  "/assets/attendigo-icon-192.png?v=3",
  "/assets/attendigo-icon-512.png?v=3",
  "/assets/attendigo-sidebar-logo.png?v=3",
  "/assets/attendigo-wordmark-on-dark.svg?v=5",
  "/assets/attendigo-wordmark-on-light.svg?v=5",
  "/assets/attendigo-symbol-transparent.svg?v=5",
  "/user-management-readability.css?v=6",
  "/user-nav-reorg.css?v=1",
  "/attendigo-sidebar-adaptive.js?v=9",
  "/assets/attendigo-logo.png?v=3",
  "/assets/attendigo-icon.png?v=3",
  "/attendigo-brand.css?v=2",
  "/dashboard-icons.js?v=13",
  "/dashboard-icons.js?v=14",
  "/dashboard-ui.css?v=wide11",
  "/dashboard-night.css?v=1",
  "/planner.css?v=3",
  "/planner.js?v=5",
  "/attendigo-dark-unified.css?v=1",
  "/dashboard-polish.css?v=2",
  "/photo-editor.css?v=2",
  "/photo-editor.js?v=12",
  "/session-guard.js?v=11",
  "/flicker-diagnostics.js?v=1",
  "/school-header-responsive.js?v=2",
  "/student-portal-refinement.css?v=6",
  "/student-portal.js?v=40",
  "/student-qr-offline.js?v=6",
  "/student-qr-offline.html",
  "/student-qr-offline-page.js?v=6",
  "/vendor/html5-qrcode.min.js",
  "/student-qr-scanner.js?v=9",
  "/parent-portal.js?v=14",
  "/parent-subject.js?v=2",
  "/parent-subject.css?v=1",
  "/parent-push.js?v=4",
  "/parent-push.css?v=3",
  "/parent-portal-refinement.css?v=2",
  "/dashboard-appearance.js?v=3",
  "/subject-classification.js?v=1",
  "/timetable-grid.js?v=12",
  "/schedule-workspace-ui.js?v=15",
  "/schedule-list-filters.js?v=4",
  "/school-timetable.css?v=5",
  "/teacher-assignment-modal.css?v=1",
  "/portal-login.html",
  "/offline-welcome.html",
  "/sf1-review-cards.css?v=2",
  "/portal.css?v=0.9.123",
  "/student-roster-toolbar.css?v=2",
  "/learner-roster-view.css?v=1",
  "/teacher-learner-roster.css?v=9",
  "/learner-roster-view.js?v=1",
  "/student-name-format.js?v=2",
  "/class-qr-dashboard-link.js?v=14",
  "/class-qr-dashboard-link.js?v=15",
  "/class-qr-dashboard-link.js?v=16",
  "/class-qr-monitor.js?v=6",
  "/class-qr-monitor-embedded.css?v=2",
  "/teacher-scanner-schedule.js?v=1",
  "/teacher-roster-popover.js?v=2",
  "/workspace-policy.js?v=4",
  "/portal.js?v=296",
  "/portal.js?v=297",
  "/portal.js?v=299",
  "/school-onboarding.js?v=2",
  "/school-onboarding.css?v=1",
  "/classroom-toolkit.js?v=8",
  "/classroom-toolkit.css?v=4",
  "/attendigo-metric-icons.css?v=2",
  "/classroom-live-activities.js?v=7",
  "/classroom-live-activities.css?v=3",
  "/attendigo-help-topics.js?v=23",
  "/attendigo-help-topics.js?v=25",
  "/attendigo-help-guide.js?v=16",
  "/attendigo-help-guide.js?v=17",
  "/attendigo-help-guide.js?v=18",
  "/attendigo-help-guide.js?v=19",
  "/school-services.js?v=2",
  "/school-services.js?v=3",
  "/school-services.css?v=1",
  "/platform-help-center.js?v=2",
  "/attendigo-help.css?v=9",
  "/staff-leave-ui.js?v=18",
  "/staff-leave-ui.js?v=19",
  "/leave-approval-inbox.js?v=7",
  "/leave-approval-inbox.js?v=8",
  "/leave-approval-inbox.js?v=9",
  "/leave-approval-inbox.js?v=10",
  "/leave-approval-inbox.css?v=3",
  "/attendigo-presenter-nav.js?v=2",
  "/staff-leave-ui.css?v=9",
  "/leave-status-indicator.css?v=1",
  "/department-workspace.css?v=1",
  "/department-workspace.js?v=8",
  "/department-workspace.js?v=9",
  "/department-monitor-refresh.css?v=1",
  "/department-dashboard-v2.css?v=2",
  "/department-dashboard-v2.js?v=5",
  "/department-dashboard-v2.js?v=6",
  "/teacher-dashboard.css?v=1",
  "/teacher-dashboard.js?v=1",
  "/teacher-dashboard.js?v=2",
  "/teacher-shortcuts-compact.css?v=1",
  "/teacher-teaching-overview.css?v=3",
  "/teacher-teaching-overview.js?v=5",
  "/form48-report.js?v=27",
  "/form48-report.js?v=28",
  "/form48-report.js?v=28.1",
  "/missing-scan-ui.js?v=8",
  "/missing-scan-ui.js?v=9",
  "/missing-scan-ui.js?v=10",
  "/missing-scan-ui.css?v=4",
  "/form48-intelligence.js?v=6",
  "/form48-intelligence.js?v=7",
  "/form48-bulk-ui.js?v=7",
  "/form48-bulk-ui.js?v=8",
  "/form48-report.css?v=23",
  "/smart-attendance-overview.css?v=5",
  "/role-controls-responsive.css?v=2",
  "/smart-attendance-overview.js?v=10",
  "/my-gate-insights.css?v=4",
  "/staff-lunch-ui.js?v=17",
  "/staff-precise-location.js?v=1",
  "/staff-department-location.js?v=8",
  "/staff-ob-ui.js?v=17",
  "/staff-ob-ui.js?v=18",
  "/staff-ob-ui.js?v=19",
  "/staff-ob-ui.js?v=20",
  "/staff-ob-ui.js?v=21",
  "/staff-ob-ui.js?v=23",
  "/staff-ob-ui.js?v=24",
  "/class-coverage-requests.js?v=1",
  "/class-coverage-requests.js?v=2",
  "/class-coverage-requests.js?v=3",
  "/class-coverage-requests.js?v=5",
  "/class-coverage-requests.css?v=1",
  "/class-coverage-requests.css?v=2",
  "/class-coverage-requests.css?v=3",
  "/locator-slip-ui.js?v=5",
  "/staff-ob.css?v=4",
  "/staff-ob.css?v=5",
  "/staff-ob.css?v=6",
  "/staff-ob.css?v=8",
  "/staff-lunch.css?v=10",
  "/staff-lunch-checkin.js?v=8",
  "/sardo-monitor.js?v=5",
  "/sardo-monitor.css?v=1",
  "/schedule-form-layout.css?v=15",
  "/parent-dashboard.js?v=5",
  "/offline-attendance.js?v=9",
  "/offline-provisioning.js?v=2",
  "/offline-lifecycle.js?v=12",
  "/offline-sheet.html",
  "/gate-offline.html",
  "/gate-offline.js?v=11",
  "/gate-offline-review.html",
  "/gate-offline-review.css?v=2",
  "/gate-offline-review.js?v=5",
  "/offline-sheet.js?v=8",
  "/manual-folio.css?v=13",
  "/class-attendance-mobile.css?v=5",
  "/recent-class-attendance.css?v=2",
  "/attendance-sync-center.css?v=5",
  "/attendance-sync-center.js?v=7",
  "/manual-folio.js?v=25",
  "/student-portal-accounts.css?v=6",
  "/student-workspace-tabs.css?v=1",
  "/student-portal-accounts.js?v=11",
  "/account-directory.js?v=2",
  "/admin-request-notifications.js?v=8",
  "/admin-request-notifications.css?v=2",
  "/admin-approval-navigation.css?v=1",
  "/universal-notifications.js?v=15",
  "/universal-notifications.js?v=16",
  "/universal-notifications.js?v=17",
  "/universal-notifications.js?v=18",
  "/universal-notifications.js?v=19",
  "/universal-notifications.js?v=20",
  "/universal-notifications.css?v=4",
  "/guardian-ui.js?v=8",
  "/guardian-ui.css?v=4",
  "/academic-admin.css?v=1",
  "/academic-admin.js?v=10",
  "/shs-school-ui.js?v=2",
  "/shs-school-ui.css?v=2",
  "/special-program-ui.js?v=7",
  "/special-program-batch-ui.js?v=3",
  "/special-program-ui.css?v=5",
  "/app-dialog.css?v=2",
  "/app-dialog.css?v=3",
  "/app-dialog.css?v=4",
  "/app-dialog.css?v=5",
  "/app-dialog.css?v=6",
  "/app-dialog.css?v=7",
  "/app-dialog.js?v=1",
  "/app-dialog.js?v=2",
  "/app-dialog.js?v=3",
  "/app-dialog.js?v=4",
  "/app-dialog.js?v=5",
  "/sw-refresh.js?v=3",
  "/smart-mobile-header.js?v=4",
  "/form-system.css?v=1",
  "/password-visibility.css",
  "/password-visibility.js",
  "/portal-login.js?v=19",
  "/portal-login.js?v=21",
  "/login-routing.js",
  "/principal-dashboard.js?v=31",
  "/principal-dashboard.js?v=32",
  "/principal-dashboard.js?v=33",
  "/principal-dashboard.js?v=34",
  "/principal-dashboard.js?v=35",
  "/principal-dashboard.js?v=36",
  "/principal-dashboard.js?v=39",
  "/principal-dashboard.js?v=45",
  "/principal-dashboard.js?v=46",
  "/principal-dashboard.js?v=47",
  "/principal-dashboard.js?v=48",
  "/principal-dashboard.js?v=49",
  "/principal-dashboard.js?v=50",
  "/principal-insights.js?v=1",
  "/principal-insights.css?v=1",
  "/principal-trusted-campus.js?v=6",
  "/campus-location-ui.css?v=1",
  "/principal-dashboard.css?v=18",
  "/principal-dashboard.css?v=23",
  "/principal-dashboard.css?v=24",
  "/principal-dashboard.css?v=25",
  "/principal-dashboard.css?v=26",
  "/principal-dashboard.css?v=27",
  "/principal-dashboard.css?v=28",
  "/principal-operations.css?v=1",
  "/school-memo-banner.js?v=9",
  "/school-memo-banner.js?v=14",
  "/school-memo-banner.css?v=9",
  "/school-memos-redirect.js?v=1",
  "/responsive.css?v=0.8.3",
  "/comfort-ui.css?v=0.8.8",
  "/manifest.webmanifest",
  "/assets/attendigo-official-emblem.svg?v=5",
  "/assets/attendigo-official-lockup.svg?v=5",
  "/attendigo-brand-polish.css?v=2",
  "/parent-admin.css?v=8",
  "/schedule-mobile-layout.css?v=1",
  "/weekly-list-mobile.css?v=1",
  "/platform-ai-ui.js?v=2",
  "/question-maker-ui.js?v=1",
  "/platform-plans-ui.js?v=9",
  "/platform-plans-ui.js?v=11",
  "/platform-school-health.js?v=5-645",
  "/jhs-grade-policy.js?v=aral-unified-1",
  "/jhs-ecr-ui.js?v=aral-unified-4",
  "/jhs-ecr-portal.css?v=7",
  "/jhs-ecr-register.css?v=20"
];

// Reuse only these unchanged public dependencies across worker releases.
// The test suite checks each digest against the exact published file.
const REUSABLE_ASSETS = {
  "/assets/attendigo-symbol-transparent.svg": "fc3e9ccb116b02fd115bc5fab3777ad52835da640c329f09a4bb179652d9ef81",
  "/fonts/InterVariable.woff2": "693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3",
  "/fonts/InterVariable-Italic.woff2": "e564f652916db6c139570fefb9524a77c4d48f30c92928de9db19b6b5c7a262a",
  "/assets/attendigo-favicon.png": "bcfa200f6ff7029fcf9850c8276d13fc3e9b785b3f612fc44cfb70c6f790801e",
  "/assets/attendigo-apple-touch-icon.png": "cc8630187277fdc55ef785234145e52151cfb0f1752374abe6809de3fda7072e",
  "/vendor/html5-qrcode.min.js": "660b12437b1d747e3e68b8be0685c08cb728140110ad213f167b14b66f8b1d8e",
  "/assets/attendigo-official-lockup.svg": "c15e85170abed85875be5c9f1442f3be55e40dda51fedab852e0d24919153860"
};

async function installDependency(cache, url) {
  const digest = REUSABLE_ASSETS[url.split('?')[0]];
  if (digest && self.crypto?.subtle) {
    try {
      const previous = await caches.match(url);
      if (previous?.status === 200 && !previous.redirected && previous.type !== 'opaque') {
        const bytes = await self.crypto.subtle.digest('SHA-256', await previous.clone().arrayBuffer());
        const actual = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
        if (actual === digest) return await cache.put(url, previous);
      }
    } catch { /* WebKit can evict a cache mid-read. Use the required network path. */ }
  }
  await cache.add(url);
}

// Accept only same-origin shell dependencies with bounded release keys.
// No school uploads, records, free-form URLs or credentials belong in Cache Storage.
function publicDependency(uri) {
  if (typeof uri !== 'string' || /[\s#%\\]/.test(uri)) return false;
  const [file, query, extra] = uri.split('?');
  if (extra !== undefined || (query !== undefined && !/^v=[a-zA-Z0-9._-]{1,64}$/.test(query))) return false;
  return file === '/manifest.webmanifest' || file === '/vendor/html5-qrcode.min.js' ||
    /^\/fonts\/InterVariable(?:-Italic)?\.woff2$/.test(file) ||
    /^\/assets\/(?:attendigo-[a-z0-9-]+\.(?:svg|png)|admin-campus\.webp)$/.test(file) ||
    (file !== '/sw.js' && /^\/[a-z0-9][a-z0-9._-]*\.(?:css|js)$/.test(file));
}

// Cache the essential public offline tools before activation. Keep download
// concurrency bounded and do not warm unrelated portal modules on every device.
// The existing runtime fetch handlers still cache assets on demand.
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.add("/offline-welcome.html");
    const required = [...new Set(OFFLINE_REQUIRED)].filter(url => url !== "/offline-welcome.html");
    // Small batches keep a school-wide wave of installations from fanning out
    // into hundreds of requests per browser. A failed required asset prevents activation.
    for (let i = 0; i < required.length; i += 4) {
      await Promise.all(required.slice(i, i + 4).map(url => installDependency(cache, url)));
    }
    await self.skipWaiting();
  })());
});

const NATIVE_PORTAL_ROUTES = ["/portal.html", "/principal.html", "/student-portal.html", "/parent-portal.html"];
const ALLOWED_WARM_HTML = new Set([...NATIVE_PORTAL_ROUTES, "/portal-login.html", "/offline-dashboard.html", ...OFFLINE_TOOL_PAGES]);

// Public release identifier + verified bounded native portal shell warming.
// No account/session information is exposed or stored in SW state.
self.addEventListener("message", event => {
  if (event.data?.type === "ATTENDIGO_OFFLINE_RELEASE" && event.ports?.[0]) {
    event.ports[0].postMessage({ offlineRelease: CACHE });
    return;
  }
  if (event.data?.type === "ATTENDIGO_WARM_PORTAL_SHELL") {
    const replyPort = event.ports?.[0] || null;
    const route = typeof event.data.route === "string" ? event.data.route : "";
    if (!NATIVE_PORTAL_ROUTES.includes(route)) {
      if (replyPort) {
        replyPort.postMessage({
          ok: false,
          reason: "INVALID_ROUTE",
          cacheName: CACHE,
          route,
          totalRequested: 0,
          cachedCount: 0,
          failedAssets: [],
          missingAssets: []
        });
      }
      return;
    }
    const rawAssets = Array.isArray(event.data.assets) ? event.data.assets : [];
    const safeAssets = [...new Set([route, "/portal-login.html", "/login-routing.js", "/portal-login.js?v=21", "/attendigo-install.js?v=6", ...rawAssets])]
      .filter(u => ALLOWED_WARM_HTML.has(u) || publicDependency(u))
      .slice(0, 260);
    event.waitUntil((async () => {
      const failedAssets = [];
      const missingAssets = [];
      try {
        const cache = await caches.open(CACHE);
        for (let i = 0; i < safeAssets.length; i += 4) {
          await Promise.all(safeAssets.slice(i, i + 4).map(async asset => {
            try {
              const cleanPath = asset.split("?")[0].split("#")[0];
              const isPrimaryShell = NATIVE_PORTAL_ROUTES.includes(cleanPath) || cleanPath === "/portal-login.html";
              const isAnyHtml = cleanPath.endsWith(".html");
              if (!isPrimaryShell) {
                const existing = await cache.match(asset);
                if (existing && existing.ok) return;
              }
              const res = await fetch(asset, { credentials: "same-origin", cache: "no-store" });
              if (!res.ok || res.redirected) {
                failedAssets.push(asset);
                return;
              }
              if (isAnyHtml && !(res.headers.get("content-type") || "").includes("text/html")) {
                failedAssets.push(asset);
                return;
              }
              await cache.put(asset, res.clone());
            } catch {
              failedAssets.push(asset);
            }
          }));
        }
        // Post-warm verification: confirm every required shell, CSS, JS, and tool asset is present in cache.
        for (const asset of safeAssets) {
          try {
            const hit = await cache.match(asset);
            if (!hit || !hit.ok) missingAssets.push(asset);
          } catch {
            missingAssets.push(asset);
          }
        }
        const ok = failedAssets.length === 0 && missingAssets.length === 0 && safeAssets.includes(route);
        if (replyPort) {
          replyPort.postMessage({
            ok,
            reason: ok ? "OK" : (failedAssets.length ? "ASSET_FETCH_FAILED" : "ASSET_CACHE_MISSING"),
            cacheName: CACHE,
            route,
            totalRequested: safeAssets.length,
            cachedCount: safeAssets.length - missingAssets.length,
            failedAssets,
            missingAssets
          });
        }
      } catch {
        if (replyPort) {
          replyPort.postMessage({
            ok: false,
            reason: "CACHE_UNAVAILABLE",
            cacheName: CACHE,
            route,
            totalRequested: safeAssets.length,
            cachedCount: 0,
            failedAssets: safeAssets,
            missingAssets: safeAssets
          });
        }
      }
    })());
  }
});

// Background Sync (when supported by browser): signal open controlled clients
// to run coordinated, server-authenticated outbox synchronization.
self.addEventListener("sync", event => {
  if (event.tag !== "attendigo-attendance-sync") return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: false });
    for (const client of clients) client.postMessage({ type: "ATTENDIGO_BACKGROUND_SYNC" });
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(key => key.startsWith('attendigo-v') && key !== CACHE).map(key => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('push', event => {
  let payload={};
  try {payload=event.data?.json()||{}} catch {payload={}}
  const title=typeof payload.title==='string'?payload.title.slice(0,75):'Attendigo';
  const body=typeof payload.body==='string'?payload.body.slice(0,170):
    'An attendance update is available. Open Attendigo to view it securely.';
  let url='/parent-portal.html';
  if(typeof payload.url==='string'&&
     /^\/parent-portal\.html(?:#[a-zA-Z0-9?&=%._:-]{0,220})?$/.test(payload.url)) url=payload.url;
  const tag=typeof payload.tag==='string'&&/^attendigo-[a-z0-9-]{1,70}$/.test(payload.tag)?
    payload.tag:'attendigo-subject-update';
  event.waitUntil(self.registration.showNotification(title,{
    body,tag,icon:'/assets/attendigo-icon-192.png?v=3',
    badge:'/assets/attendigo-icon-192.png?v=3',
    data:{url},renotify:false
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const path=event.notification?.data?.url||'/parent-portal.html';
    const target=new URL(path,self.location.origin);
    if(target.origin!==self.location.origin||target.pathname!=='/parent-portal.html')return;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows){
      try{
        const current=new URL(client.url);
        if(current.origin===self.location.origin&&current.pathname==='/parent-portal.html'){
          if(client.navigate)await client.navigate(target.href);
          if(client.focus)await client.focus();
          return;
        }
      }catch{}
    }
    if(self.clients.openWindow)await self.clients.openWindow(target.href);
  })());
});

// Cache Storage can be missing or inaccessible on iOS. Never resolve a
// navigation with Response.error() solely because the offline shell is absent.
async function offlineCachedPage(path) {
  try { return await caches.match(path); } catch { return undefined; }
}

async function offlineNavigationFallback(preferred, allowWelcome = false, fallbackToPublicShell = false) {
  if (preferred) {
    const prepared = await offlineCachedPage(preferred);
    if (prepared && prepared.ok) return prepared;
  }
  if (fallbackToPublicShell && preferred !== "/offline-dashboard.html") {
    const publicShell = await offlineCachedPage("/offline-dashboard.html");
    if (publicShell && publicShell.ok) return publicShell;
  }
  const welcome = allowWelcome ? await offlineCachedPage("/offline-welcome.html") : undefined;
  if (welcome && welcome.ok) return welcome;
  // No role tools or account data are exposed in this emergency document.
  // It has no external dependencies and does not claim that offline is ready.
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Attendigo | Connection unavailable</title><style>html{color-scheme:light}body{font:16px system-ui,sans-serif;background:#f5f8fc;color:#153451;min-height:90vh;display:grid;place-items:center;margin:0;padding:24px;box-sizing:border-box}main{max-width:420px;background:#fff;padding:28px;border:1px solid #dce7f1;border-radius:20px}h1{font-size:28px}p{line-height:1.6}a{display:inline-block;background:#174b78;color:white;text-decoration:none;padding:14px 20px;border-radius:10px}</style><main><strong>Attendigo</strong><h1>Connection unavailable</h1><p>Your offline tools are not available in this browser right now. Reconnect and open Attendigo to prepare your authorized attendance tool.</p><a href="/portal-login.html">Try again</a></main></html>`, {
    status: 200,
    headers: {"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}
  });
}

self.addEventListener("fetch", event => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (
    url.origin !== self.location.origin ||
    /^\/api(?:\/|$)/i.test(url.pathname) ||
    url.pathname.startsWith("/media/") || // Optional promotional media is not an offline attendance asset.
    request.headers.has("Authorization")
  ) {
    return;
  }

  // Never send, cache, or serve a document request with credentials in its URL.
  // This also protects people who still have a legacy cached login form.
  const isAccountPage = ['/', '/index.html', '/portal-login.html',
    '/parent-register.html', '/platform-setup.html',
    '/force-password-change.html', '/class-qr-checkin.html', '/attendance-pin.html', '/staff-lunch-checkin.html', '/class-qr-monitor.html', '/portal.html',
    '/student-portal.html', '/parent-portal.html', '/principal.html', '/offline-dashboard.html'].includes(url.pathname);
  const credentialKey = /^(?:password|passwd|pwd|pass|currentpassword|newpassword|confirmpassword|recoverycode|setupcode|accesstoken)$/i;
  if (isAccountPage && [...url.searchParams.keys()].some(key => credentialKey.test(key))) {
    event.respondWith(Response.redirect(new URL('/portal-login.html', url.origin).href, 303));
    return;
  }

  // Reloads and query-string variations of public offline tools use the same
  // canonical shell. Network failure, timeout, and server errors must not
  // replace a prepared attendance screen with a browser error or login page.
  if (request.mode === "navigate" && OFFLINE_TOOL_PAGES.includes(url.pathname)) {
    event.respondWith((async () => {
      const canonical = url.pathname;
      const fallback = () => offlineNavigationFallback(canonical, true, false);
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller && typeof setTimeout === "function" ? setTimeout(() => controller.abort(), 4500) : null;
      try {
        const fresh = await fetch(request, { cache: "no-store", ...(controller ? { signal: controller.signal } : {}) });
        if (!fresh.ok || fresh.redirected) return await fallback();
        // Avoid caching unexpected HTML or redirected login responses as a tool.
        if (fresh.url && new URL(fresh.url).pathname !== canonical) return await fallback();
        if (fresh.headers && !(fresh.headers.get("content-type") || "").includes("text/html")) return await fallback();
        try { const cache = await caches.open(CACHE); await cache.put(canonical, fresh.clone()); } catch {}
        return fresh;
      } catch {
        return await fallback();
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })());
    return;
  }

  // Launch routes (/, /index.html, /portal-login.html, /offline-dashboard.html):
  // Online always prefers live network (preserving 4xx responses).
  // Offline serves cached /portal-login.html (which discovers a single verified
  // device lease and opens the canonical native portal) or /offline-dashboard.html.
  if (request.mode === "navigate" && ["/", "/index.html", "/portal-login.html", "/offline-dashboard.html"].includes(url.pathname)) {
    event.respondWith((async () => {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller && typeof setTimeout === "function" ? setTimeout(() => controller.abort(), 4500) : null;
      try {
        const fresh = await fetch(request, { cache: "no-store", ...(controller ? { signal: controller.signal } : {}) });
        if (fresh.status < 500) {
          if (url.pathname === "/portal-login.html" && fresh.ok && !fresh.redirected &&
              (fresh.headers?.get("content-type") || "").includes("text/html")) {
            try { const cache = await caches.open(CACHE); await cache.put("/portal-login.html", fresh.clone()); } catch {}
          }
          return fresh;
        }
      } catch {} finally { if (timer !== null) clearTimeout(timer); }
      if (url.pathname === "/offline-dashboard.html") {
        return offlineNavigationFallback("/offline-dashboard.html", false, false);
      }
      return offlineNavigationFallback("/portal-login.html", false, true);
    })());
    return;
  }

  // Canonical native portal shells (/portal.html, /principal.html, /student-portal.html, /parent-portal.html):
  // All four files are static public UI shells with zero embedded user/school PII,
  // guarded fail-closed by session-guard.js + cryptographic ECDSA P-256 lease verification.
  // Online: network-first (401/403/428/redirects are ALWAYS authoritative and never cached).
  // Offline / 5xx outage: serve the cached native portal shell directly so the user
  // sees the exact identical native dashboard (falling back to /offline-dashboard.html only if uncached).
  if (NATIVE_PORTAL_ROUTES.includes(url.pathname)) {
    event.respondWith((async () => {
      if (request.mode !== "navigate") {
        return await fetch(request, { cache: "no-store" });
      }
      const canonical = url.pathname;
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller && typeof setTimeout === "function" ? setTimeout(() => controller.abort(), 4500) : null;
      const fallback = () => offlineNavigationFallback(canonical, false, true);
      try {
        const fresh = await fetch(request, { cache: "no-store", ...(controller ? { signal: controller.signal } : {}) });
        if (fresh.status >= 500) return await fallback();
        if (fresh.ok && !fresh.redirected && (!fresh.url || new URL(fresh.url).pathname === canonical) &&
            (fresh.headers?.get("content-type") || "").includes("text/html") &&
            typeof caches !== "undefined") {
          try { const cache = await caches.open(CACHE); await cache.put(canonical, fresh.clone()); } catch {}
        }
        return fresh;
      } catch {
        return await fallback();
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })());
    return;
  }

  // Other authenticated utility pages have no verified offline workflow.
  if (["/class-qr-monitor.html", "/school-memos.html", "/admin-sdo-coordination.html",
       "/force-password-change.html", "/attendance-pin.html", "/leave-form6.html"].includes(url.pathname)) {
    event.respondWith((async () => {
      const controller = request.mode === "navigate" && typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller && typeof setTimeout === "function" ? setTimeout(() => controller.abort(), 4500) : null;
      try {
        return await fetch(request, { cache: "no-store", ...(controller ? { signal: controller.signal } : {}) });
      } catch (error) {
        if (request.mode === 'navigate') return await offlineNavigationFallback(undefined, false);
        throw error;
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })());
    return;
  }

  if (request.mode !== 'navigate' && !publicDependency(url.pathname + url.search)) return;

  // Authentication scripts must never remain stale across releases or domain changes.
  // They need the deployed code online, with cached copies available only offline.
  if (['/session-guard.js','/offline-inline.js','/offline-account-guard.js','/offline-dashboard-policy.js','/offline-lease-crypto.js','/offline-authorization-store.js','/offline-snapshot-store.js','/offline-provisioning.js','/offline-lifecycle.js','/offline-qr-client.js','/offline-dashboard-runtime.js','/attendigo-install.js','/portal-login.js', '/login-routing.js', '/student-portal.js', '/student-qr-scanner.js', '/student-qr-offline.js', '/student-qr-offline-page.js', '/staff-lunch-checkin.js'].includes(url.pathname)) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request, { cache: 'no-store' });
        if (!fresh.ok) throw Error('Login asset could not be refreshed');
        const cache = await caches.open(CACHE);
        cache.put(request, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        return (await caches.match(request)) || (await caches.match(request, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // QuickPlay is live-only; cache only versioned public assets, never game responses.
  if (/^\/quickplay-[a-z-]+-staging\.(?:js|css)$/.test(url.pathname)) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request, { cache: "no-store" });
        if (fresh.ok && !fresh.redirected) {
          try { const cache = await caches.open(CACHE); await cache.put(request, fresh.clone()); } catch {}
          return fresh;
        }
        if (fresh.status < 500) return fresh;
        throw Error("QuickPlay assets temporarily unavailable");
      } catch {
        return (await caches.match(request)) || Response.error();
      }
    })());
    return;
  }

  // Native iOS form styling needs current CSS; never pin obsolete button layouts.
  // Keep scheduling and shared notification UI fresh without breaking offline operation.
  // Notifications change often; always prefer online JS/CSS to avoid old large-text layouts.
  // Unlike cache-first general assets, these role-critical resources prefer the deployed version.
  if (['/universal-notifications.js','/universal-notifications.css','/portal.js','/smart-attendance-overview.js','/platform-reliability.js','/platform-resources.js','/platform-school-health.js','/offline-attendance.js','/attendance-sync-center.js','/attendance-sync-center.css','/attendigo-help.css','/attendigo-help-guide.js','/platform-help-center.js','/attendigo-help-topics.js','/missing-scan-ui.js','/missing-scan-ui.css','/parent-push.js','/parent-push.css','/parent-grade-review.js','/subject-classification.js','/timetable-grid.js','/jhs-grade-policy.js','/jhs-ecr-ui.js','/jhs-ecr-register.css','/jhs-ecr-portal.css','/parent-subject.js','/parent-subject.css','/parent-portal.js','/parent-portal-refinement.css','/parent-dashboard.js','/parent-admin.js','/parent-admin.css','/student-portal.js','/student-portal-refinement.css','/student-portal-accounts.css','/portal-login.js','/force-password-change.html','/school-memo-banner.js','/school-memo-banner.css','/school-memos-redirect.js','/principal-dashboard.js','/principal-trusted-campus.js','/principal-dashboard.css','/leave-approval-inbox.js','/leave-approval-inbox.css','/staff-leave-ui.js','/staff-leave-ui.css','/leave-status-indicator.css','/special-program-batch-ui.js','/learner-roster-view.js','/learner-roster-view.css','/student-name-format.js','/teacher-learner-roster.css','/portal.css','/guardian-ui.js','/manual-folio.js','/manual-folio.css','/schedule-form-layout.css','/schedule-workspace-ui.js','/teacher-assignment-modal.css','/smart-attendance-overview.css','/role-controls-responsive.css','/typography.css','/attendigo-layout-density.css','/attendigo-metric-icons.css','/attendigo-experience.css','/attendigo-dark-unified.css','/dashboard-night.css','/dashboard-appearance.js','/attendigo-sidebar-adaptive.css','/attendigo-role-workspaces.js','/sardo-monitor.css','/sardo-monitor.js','/planner.css','/academic-admin.css','/admin-request-notifications.css','/form-system.css','/app-dialog.css','/app-dialog.js','/form48-intelligence.js','/staff-ob-ui.js','/staff-ob.css','/department-workspace.js','/locator-slip-ui.js','/locator-template-library.js','/central-locator-ui.js','/locator-table-suggest.js','/locator-field-library.js','/document-branding.css','/form48-bulk-ui.js','/admin-request-notifications.js','/gate-offline-review.js','/gate-offline.js','/planner.js','/platform-plans-ui.js','/class-qr-teacher.js','/shs-school-ui.js','/flicker-diagnostics.js','/mobile-overflow-repair.css','/user-management-readability.css','/form48-report.css','/form48-report.js','/class-qr-monitor.js','/class-qr-monitor-embedded.css','/class-qr-dashboard-link.js','/attendigo-form-overlap-guard.css','/school-weather-widget.js','/attendigo-signature.css','/simplified-workspace.js','/campus-location-ui.css','/school-services.js','/school-services.css','/school-onboarding.js','/staff-department-location.js','/staff-lunch-ui.js'].includes(url.pathname) || ['/dashboard-icons.js','/school-admin-workspace.css','/simplified-workspace.css','/workspace-policy.js','/academic-admin.js','/classroom-toolkit.js','/classroom-toolkit.css','/class-coverage-requests.js','/class-coverage-requests.css'].includes(url.pathname)) {
    event.respondWith((async () => {
      try {
        // Existing installed portals still request the older script URLs. Refresh
        // the review UI together, keeping the original keys for offline fallback.
        const reviewAsset = ['/form48-report.js','/form48-bulk-ui.js','/form48-intelligence.js','/missing-scan-ui.js',
          '/smart-attendance-overview.js','/universal-notifications.js'].includes(url.pathname);
        if (reviewAsset) url.searchParams.set('gateReview', url.pathname === '/universal-notifications.js' ? '4' : '3');
        const fresh = reviewAsset
          ? await fetch(new Request(url.href, request), { cache: 'no-store' })
          : await fetch(request, { cache: 'no-store' });
        if (!fresh.ok || (reviewAsset && (fresh.redirected || !/javascript/i.test(fresh.headers.get('content-type') || ''))))
          throw Error('Portal asset could not be refreshed');
        const cache = await caches.open(CACHE);
        cache.put(request, fresh.clone()).catch(() => {});
        return fresh;
      } catch {
        // A previous loader may omit Cost & resources entirely. Keep the
        // version requested by the portal even during a network failure.
        if (['/platform-school-health.js', '/platform-resources.js', '/platform-reliability.js'].includes(url.pathname)) {
          return (await caches.match(request)) || Response.error();
        }
        return (await caches.match(request)) || (await caches.match(request, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // Never keep a stale profile-photo editor after a hotfix. The editor
  // changes upload formats and validation, so cached code can block uploads.
  if (url.pathname === "/photo-editor.js") {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request, { cache: "no-store" });
        if (fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put(request, fresh.clone()).catch(() => {});
          return fresh;
        }
        throw Error("Photo editor fetch failed");
      } catch {
        return (await caches.match(request)) || (await caches.match(request, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  if (request.mode === "navigate" && url.pathname === '/account-authenticator.html') {
    event.respondWith(fetch(request).catch(() => offlineNavigationFallback(undefined, false)));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && !url.search && !response.redirected &&
            ['/install.html', '/privacy-notice.html'].includes(url.pathname)) {
          try { const cache = await caches.open(CACHE); await cache.put(request, response.clone()); } catch {}
        }
        return response;
      } catch {
        // Unrelated navigations must not automatically launch legacy tools.
        const cached = await offlineCachedPage(request);
        if (cached && cached.ok) return cached;
        return offlineNavigationFallback();
      }
    })());
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response.ok && !response.redirected && !/\bprivate\b/i.test(response.headers?.get('cache-control') || '')) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});
