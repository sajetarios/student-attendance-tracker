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
      if (currentPath && video.src) tryPlay();
      else if (!pending) void loadVideo(choosePath());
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
    // Keep the original cache keys so devices can reuse their existing offline copy.
    const mediaOrigin = 'https://media.attendigo.tech';
    const landscape = '/media/Attendigo-4K-Landscape.mp4';
    const portrait = '/media/Attendigo-4K-Portrait.mp4';
    const cinemaCacheName = 'attendigo-optional-cinema-v1';
    const choosePath = () => window.matchMedia('(orientation: portrait)').matches ? portrait : landscape;
    let currentPath = '';
    let generation = 0;
    let activeBlobUrl = '';
    let mediaAvailable = false;
    const staging = location.hostname === 'attendigo-staging.onrender.com' ||
      location.hostname === 'staging.attendigo.tech';
    const skipMedia = staging && !new URLSearchParams(location.search).has('testCinema');
    let pending;
    const openCinemaCache = async () => {
      if (!('caches' in window)) return null;
      try { return await caches.open(cinemaCacheName); } catch { return null; }
    };
    // Use the same bytes for playback and offline storage. Never cache partial responses.
    const cachedBlob = async (cache, path) => {
      try {
        const response = await cache?.match(path);
        if (response?.status !== 200) return null;
        const blob = await response.blob();
        return blob.size && blob.type === 'video/mp4' ? blob : null;
      } catch { return null; }
    };
    const remember = async (cache, path, blob, token) => {
      if (!cache || blob.size > 48 * 1024 * 1024) return;
      try {
        const info = await navigator.storage?.estimate?.();
        if (info?.quota && info.quota - info.usage < blob.size + 96 * 1024 * 1024) return;
        if (token !== generation) return;
        await cache.put(path, new Response(blob));
        if (token === generation) await cache.delete(path === portrait ? landscape : portrait);
      } catch { /* Optional media must never block sign-in or attendance. */ }
    };
    const playBlob = (blob, token) => {
      if (token !== generation) return;
      activeBlobUrl = URL.createObjectURL(blob);
      video.src = activeBlobUrl;
      video.load();
      tryPlay();
    };
    const loginOpen = () => document.body.classList.contains('attendigo-cinema-opened');
    let motion = null;
    const clearPreview = () => {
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
        if (img === motion && token === generation) root.classList.add('has-media');
      }, { once: true });
      img.addEventListener('error', () => {
        img.remove();
        if (motion === img) motion = null;
      }, { once: true });
      img.fetchPriority = 'high';
      img.crossOrigin = 'anonymous';
      img.src = mediaOrigin + (currentPath === portrait ? '/media/attendigo-preview-portrait.webp' :
        '/media/attendigo-preview-landscape.webp');
      root.insertBefore(img, video);
      motion = img;
    };
    const tryPlay = () => {
      if (!currentPath || !video.src || loginOpen() || document.hidden) return;
      const token = generation;
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.play().catch(error => {
        if (error.name !== 'AbortError' && video.paused) showPreview(token);
      });
    };
    const loadVideo = async path => {
      if (skipMedia || navigator.connection?.saveData || !video) return;
      const token = ++generation;
      pending?.abort();
      currentPath = path;
      mediaAvailable = false;
      video.pause();
      root.classList.remove('has-media');
      video.classList.remove('is-playing');
      video.removeAttribute('src');
      if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = '';
      clearPreview();
      const cache = await openCinemaCache();
      const saved = await cachedBlob(cache, path);
      if (token !== generation) return;
      if (saved) return playBlob(saved, token);
      if (!navigator.onLine) {
        const alternate = await cachedBlob(cache, path === portrait ? landscape : portrait);
        if (alternate) playBlob(alternate, token);
        return;
      }
      if (loginOpen() || document.hidden) { currentPath = ''; return; }
      // The CSS still is already visible. Start motion on a cache miss
      // without delaying playback or fetching a second copy of the MP4.
      showPreview(token);
      if (!cache || typeof AbortController === 'undefined') {
        // Private browsing without Cache Storage can still stream directly.
        video.crossOrigin = 'anonymous';
        video.src = mediaOrigin + path;
        video.load();
        tryPlay();
        return;
      }
      const controller = pending = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120000);
      try {
        const response = await fetch(mediaOrigin + path, {
          signal: controller.signal, priority: 'low', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
        });
        if (response.status !== 200 || !/^video\/mp4\b/i.test(response.headers.get('content-type') || '')) {
          throw new Error('Video unavailable');
        }
        const size = Number(response.headers.get('content-length'));
        if (size > 48 * 1024 * 1024) {
          controller.abort();
          throw new Error('Video exceeds offline budget');
        }
        const blob = await response.blob();
        if (size && size !== blob.size) throw new Error('Incomplete video');
        if (token !== generation) return;
        if (!blob.size) throw new Error('Empty video');
        playBlob(blob, token);
        void remember(cache, path, blob, token);
      } catch {
        if (token !== generation) return;
        const alternate = await cachedBlob(cache, path === portrait ? landscape : portrait);
        if (alternate) playBlob(alternate, token);
        else showPreview(token);
      } finally {
        clearTimeout(timeout);
        if (pending === controller) pending = null;
      }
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

    });
    video.addEventListener('error', async () => {
      const token = generation;
      mediaAvailable = false;
      if (!motion) root.classList.remove('has-media');
      video.classList.remove('is-playing');
      const failedPath = currentPath;
      if (activeBlobUrl) void openCinemaCache().then(cache => cache?.delete(failedPath)).catch(() => {});
      if (token !== generation) return;
      showPreview(token);
    });
    window.matchMedia('(orientation: portrait)').addEventListener('change', () => {
      if (choosePath() !== currentPath) void loadVideo(choosePath());
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !loginOpen()) {
        if (!currentPath) void loadVideo(choosePath());
        else if (video.paused && video.getAttribute('src')) tryPlay();
      }
    });
    window.addEventListener('online', () => {
      if (!mediaAvailable && !pending) void loadVideo(choosePath());
      else if (!document.body.classList.contains('attendigo-cinema-opened')) tryPlay();
    });
    window.addEventListener('offline', () => {
      if (!mediaAvailable && !pending) void loadVideo(choosePath());
    });
    document.body.classList.add('attendigo-cinema-ready');
    if (loginOpen() || location.search.includes('signin=1') || !navigator.onLine || skipMedia || navigator.connection?.saveData) openLogin();
    else if (!pending) void loadVideo(choosePath());
    document.body.classList.add('attendigo-cinema-bound');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
