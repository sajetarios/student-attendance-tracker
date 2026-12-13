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
      const input = document.getElementById('schoolCode') || panel.querySelector('input');
      if (input) input.focus({ preventScroll: true });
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
    // The film is optional and must never enter the offline-required asset list.
    if (video && navigator.onLine && !navigator.connection?.saveData) {
      // Separate 24-second cuts supplied for landscape and portrait screens.
      // The filenames must be published to the staging server's /public/media/ directory.
      const chooseVideoPath = () => window.matchMedia('(orientation: portrait)').matches
        ? '/media/A3704C52-8A31-45B8-A268-5181421CDFBF.mov'
        : '/media/A4EA502B-1DFF-4846-8646-20F346491DB3.mp4';
      let currentVideoPath = '';
      const loadVideo = () => {
        const next = chooseVideoPath();
        if (next === currentVideoPath) return;
        currentVideoPath = next;
        mediaAvailable = false;
        video.classList.remove('is-playing');
        video.pause();
        video.src = next;
        video.load();
      };
      window.addEventListener('orientationchange', loadVideo);
      window.addEventListener('resize', loadVideo);
      video.addEventListener('canplay', () => {
        mediaAvailable = true;
        if (!document.body.classList.contains('attendigo-cinema-opened')) {
          video.play().then(() => video.classList.add('is-playing')).catch(() => {});
        }
      });
      video.addEventListener('error', () => { mediaAvailable = false; video.classList.remove('is-playing'); });
      loadVideo();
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
