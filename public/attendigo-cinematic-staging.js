(() => {
  // Fail open to the original login when the cinematic controller cannot initialize.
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
    let mediaAvailable = false;
    const pause = () => { if (video) video.pause(); };
    const openLogin = () => {
      previouslyFocused.element = document.activeElement;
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
      if (mediaAvailable && navigator.onLine) video.play().catch(() => {});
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
    // Streaming media is strictly online-only, never part of offline attendance cache.
    const status = document.createElement('p');
    status.className = 'attendigo-cinema-status';
    status.setAttribute('role', 'status');
    status.textContent = 'Loading Attendigo introduction…';
    root.appendChild(status);
    const landscape = '/media/A4EA502B-1DFF-4846-8646-20F346491DB3.mp4';
    const portrait = '/media/A3704C52-8A31-45B8-A268-5181421CDFBF.mov';
    let currentVideoPath = '';
    let fallbackAttempted = false;
    const setStatus = (message) => { status.textContent = message; status.hidden = !message; };
    const startPlayback = () => {
      if (document.body.classList.contains('attendigo-cinema-opened')) return;
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.play().then(() => {
        mediaAvailable = true;
        video.classList.add('is-playing');
        setStatus('');
      }).catch(() => {
        // A poster frame should still be visible when browsers block autoplay.
        setStatus('Autoplay is unavailable on this browser. Sign in remains available.');
      });
    };
    const chooseVideoPath = () => window.matchMedia('(orientation: portrait)').matches ? portrait : landscape;
    const loadVideo = (next) => {
      if (next === currentVideoPath) return;
      currentVideoPath = next;
      mediaAvailable = false;
      video.classList.remove('is-playing');
      video.pause();
      setStatus('Loading Attendigo introduction…');
      video.src = next;
      video.load();
    };
    video.addEventListener('loadeddata', () => {
      video.classList.add('is-playing');
      startPlayback();
    });
    video.addEventListener('canplay', startPlayback);
    video.addEventListener('playing', () => {
      mediaAvailable = true;
      video.classList.add('is-playing');
      setStatus('');
    });
    video.addEventListener('error', () => {
      mediaAvailable = false;
      video.classList.remove('is-playing');
      if (!fallbackAttempted && currentVideoPath !== landscape) {
        fallbackAttempted = true;
        loadVideo(landscape);
        return;
      }
      setStatus('Introduction video could not load. Sign in is still available.');
    });
    if (video && navigator.onLine) {
      loadVideo(chooseVideoPath());
      window.addEventListener('orientationchange', () => { fallbackAttempted = false; loadVideo(chooseVideoPath()); });
    } else {
      setStatus('Offline mode — sign in to continue.');
    }
    window.addEventListener('offline', pause);
    window.addEventListener('online', () => {
      if (mediaAvailable && !document.body.classList.contains('attendigo-cinema-opened')) video.play().catch(() => {});
    });
    document.body.classList.add('attendigo-cinema-ready');
    if (location.search.includes('signin=1') || !navigator.onLine) openLogin();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
