(() => {
  // Optional UI: fall back to the original production login if the controller cannot initialize.
  const start = () => {
    const root = document.getElementById('attendigoCinema');
    const video = document.getElementById('attendigoCinemaVideo');
    const shell = document.querySelector('.login-shell');
    const panel = document.querySelector('.login-panel');
    const open = document.getElementById('attendigoCinemaOpen');
    if (!root || !shell || !panel || !open) return;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'attendigo-cinema-close';
    close.setAttribute('aria-label', 'Close sign-in');
    close.textContent = '×';
    panel.insertBefore(close, panel.firstChild);
    const previouslyFocused = { element: null };
    const pause = () => { if (video) video.pause(); };
    const openLogin = () => {
      previouslyFocused.element = open;
      document.body.classList.add('attendigo-cinema-opened');
      shell.setAttribute('role', 'dialog');
      shell.setAttribute('aria-modal', 'true');
      shell.setAttribute('aria-label', 'Sign in to Attendigo');
      pause();
      // Do not auto-focus an input: iOS raises the keyboard and moves the sheet.
      // The close control is a stable, keyboard-free initial focus target.
      close.focus({ preventScroll: true });
    };
    const closeLogin = () => {
      document.body.classList.remove('attendigo-cinema-opened');
      shell.removeAttribute('role');
      shell.removeAttribute('aria-modal');
      shell.removeAttribute('aria-label');
      (previouslyFocused.element?.focus ? previouslyFocused.element : open).focus({ preventScroll: true });
      tryPlay();
    };
    open.addEventListener('click', openLogin);
    close.addEventListener('click', closeLogin);
    shell.addEventListener('click', e => { if (e.target === shell) closeLogin(); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && document.body.classList.contains('attendigo-cinema-opened')) closeLogin();
      if (e.key === 'Tab' && document.body.classList.contains('attendigo-cinema-opened')) {
        const candidates = [...panel.querySelectorAll('button:not([disabled]),input:not([disabled]):not([hidden]),a[href],select,textarea')].filter(el => el.getClientRects().length);
        if (!candidates.length) return;
        const first = candidates[0], last = candidates[candidates.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    // Optional offline cinema cache is separate from Attendigo's critical
    // attendance/authorization service-worker caches. Failure is non-fatal.
    const landscape = '/media/Attendigo-4K-Landscape.mp4';
    const portrait = '/media/Attendigo-4K-Portrait.mp4';
    const cinemaCacheName = 'attendigo-optional-cinema-v1';
    const choosePath = () => window.matchMedia('(orientation: portrait)').matches ? portrait : landscape;
    let currentPath = '';
    let generation = 0;
    let activeBlobUrl = '';
    let mediaAvailable = false;
    let cacheInProgress = false;
    const openCinemaCache = async () => {
      if (!('caches' in window)) return null;
      try { return await caches.open(cinemaCacheName); } catch { return null; }
    };
    const loadCachedVideo = async (path, token) => {
      const cache = await openCinemaCache();
      if (!cache) return false;
      const cached = await cache.match(path).catch(() => null) ||
        await cache.match(path === portrait ? landscape : portrait).catch(() => null);
      if (!cached || token !== generation) return false;
      const blob = await cached.blob().catch(() => null);
      if (!blob || !blob.size || token !== generation) return false;
      const objectURL = URL.createObjectURL(blob);
      if (token !== generation) { URL.revokeObjectURL(objectURL); return false; }
      if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = objectURL;
      video.src = objectURL;
      video.load();
      return true;
    };
    // Cache only the currently shown cut after online playback starts.
    // Keep at most one video in this optional cache to limit storage use.
    const saveForOffline = async path => {
      if (cacheInProgress || !navigator.onLine || !('caches' in window) ||
          navigator.connection?.saveData) return;
      cacheInProgress = true;
      try {
        const cache = await openCinemaCache();
        if (!cache || await cache.match(path)) return;
        if (navigator.storage?.estimate) {
          const info = await navigator.storage.estimate();
          if (info.quota && info.usage &&
              info.quota - info.usage < 96 * 1024 * 1024) return;
        }
        const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok || response.status !== 200) return;
        const size = Number(response.headers.get('content-length')) || 0;
        if (size > 48 * 1024 * 1024) return;
        const buffer = await response.arrayBuffer();
        if (!buffer.byteLength || buffer.byteLength > 48 * 1024 * 1024) return;
        const type = 'video/mp4';
        await cache.put(path, new Response(buffer, { headers: { 'Content-Type': type } }));
        for (const request of await cache.keys()) {
          if (new URL(request.url).pathname !== path) await cache.delete(request);
        }
      } catch {
        // Storage quotas and permissions vary; offline attendance must not depend on media.
      } finally {
        cacheInProgress = false;
      }
    };
    const loginOpen = () => document.body.classList.contains('attendigo-cinema-opened');
    let motion = null;
    let timer;
    const clearPreview = () => {
      clearTimeout(timer);
      motion?.remove();
      motion = null;
    };
    const showPreview = token => {
      if (token !== generation || mediaAvailable || motion || loginOpen() ||
          !navigator.onLine || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const img = document.createElement('img');
      img.alt = '';
      img.className = 'attendigo-cinema-motion';
      img.addEventListener('load', () => {
        if (img === motion) root.classList.add('has-media');
      }, { once: true });
      img.addEventListener('error', () => {
        img.remove();
        if (motion === img) motion = null;
      }, { once: true });
      img.src = currentPath === portrait ? '/media/attendigo-preview-portrait.webp' :
        '/media/attendigo-preview-landscape.webp';
      root.insertBefore(img, video);
      motion = img;
    };
    const tryPlay = () => {
      if (loginOpen() || document.hidden) return;
      const token = generation;
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.play().catch(error => {
        if (error.name !== 'AbortError' && video.paused) showPreview(token);
      });
    };
    const loadVideo = async path => {
      const token = ++generation;
      currentPath = path;
      mediaAvailable = false;
      video.pause();
      root.classList.remove('has-media');
      video.classList.remove('is-playing');
      if (activeBlobUrl) {
        video.removeAttribute('src');
        URL.revokeObjectURL(activeBlobUrl);
        activeBlobUrl = '';
      }
      clearPreview();
      timer = setTimeout(() => showPreview(token), 4000);
      // Try the saved offline copy first when the browser reports offline.
      if (!navigator.onLine && await loadCachedVideo(path, token)) return;
      if (token !== generation) return;
      // navigator.onLine can be inaccurate on mobile. Always try the URL;
      // a failed request will fall back to the optional cache or static background.
      video.src = path;
      video.load();
      tryPlay();
    };
    video.addEventListener('loadeddata', tryPlay);
    video.addEventListener('canplay', tryPlay);
    video.addEventListener('playing', () => {
      if (loginOpen()) {
        video.pause();
        return;
      }
      mediaAvailable = true;
      root.classList.add('has-media');
      video.classList.add('is-playing');
      clearPreview();
      if (!activeBlobUrl) void saveForOffline(currentPath);
    });
    video.addEventListener('error', async () => {
      const token = generation;
      mediaAvailable = false;
      root.classList.remove('has-media');
      video.classList.remove('is-playing');
      if (!activeBlobUrl && await loadCachedVideo(currentPath, token)) return;
      if (token !== generation) return;
      showPreview(token);
    });
    window.matchMedia('(orientation: portrait)').addEventListener('change', () => {
      if (choosePath() !== currentPath) void loadVideo(choosePath());
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && video.paused) tryPlay();
    });
    window.addEventListener('online', () => {
      if (!mediaAvailable) void loadVideo(choosePath());
      else if (!document.body.classList.contains('attendigo-cinema-opened')) tryPlay();
    });
    window.addEventListener('offline', () => {
      if (!mediaAvailable) void loadVideo(choosePath());
    });
    document.body.classList.add('attendigo-cinema-ready');
    void loadVideo(choosePath());
    if (loginOpen() || location.search.includes('signin=1') || !navigator.onLine) openLogin();
    document.body.classList.add('attendigo-cinema-bound');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
