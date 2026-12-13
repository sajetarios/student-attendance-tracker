/* AttendiGo Classroom Toolkit: authenticated context is supplied by the portal. */
(function classroomToolkitModule() {
  'use strict';

  const PREF_VERSION = 1;
  const MAX_TEXT = 2000;
  const CATEGORIES = [
    ['all', 'All tools'],
    ['time', 'Time & Pacing'],
    ['group', 'Grouping & Fairness'],
    ['flow', 'Behavior & Flow'],
    ['clarity', 'Clarity & Instruction'],
    ['engage', 'Engagement & Checks']
  ];
  const live = window.AttendigoClassroomLive;
  const TOOLS = [
    { id: 'timer', title: 'Timer & Stopwatch', category: 'time', accent: 'one', hint: 'Make every minute count.', description: 'Give tasks and transitions a clear, visible rhythm.' },
    { id: 'groups', title: live ? 'Quick Group Maker' : 'Group Maker', category: 'group', accent: 'two', hint: 'Mix. Match. Collaborate.', description: 'Shuffle your class into balanced teams or pairs.' },
    { id: 'picker', title: live ? 'Smart Recitation Picker' : 'Name Picker', category: 'group', accent: 'three', hint: 'Everyone gets a turn.', description: 'Pick fairly, with no repeats within a round.' },
    { id: 'agenda', title: 'Lesson Agenda', category: 'time', accent: 'four', hint: 'A little structure. More flow.', description: 'Build a lesson sequence and spotlight the current step.' },
    { id: 'tasks', title: 'Task Board', category: 'clarity', accent: 'three', hint: 'Make the next step clear.', description: 'Display a warm-up, activity checklist, or exit prompt.' },
    { id: 'mode', title: 'Work Mode', category: 'flow', accent: 'two', hint: 'Set the mood for learning.', description: 'Make silent, whisper, and group expectations visible.' },
    { id: 'draw', title: 'Scratchpad', category: 'clarity', accent: 'one', hint: 'Think it. Sketch it.', description: 'Draw, explain, and work through ideas together.' },
    { id: 'score', title: 'Team Scoreboard', category: 'engage', accent: 'four', hint: 'Bring a little team spirit.', description: 'Track points and celebrate classroom effort.' },
    ...(live ? [{ id: 'tally', title: 'Participation Tally', category: 'group', accent: 'four', hint: 'See who has contributed today.', description: 'Record contributions by student with a quick tap.' }, ...live.tools] : [])
  ];
  const PLANNED = [
    ['Focus Sounds', 'time', 'A calm background for independent work.'],
    ['Dice & Coin', 'group', 'Quick random choices and turn order.'],
    ['Classroom Jobs', 'group', 'Rotate classroom responsibilities.'],
    ['Noise Level Meter', 'flow', 'A visual guide to classroom volume.'],
    ['Attention Cue', 'flow', 'A gentle signal to bring everyone back.'],
    ['Hall Pass', 'flow', 'Keep track of classroom departures.'],
    ['Seating & Attendance', 'flow', 'See your classroom at a glance.'],
    ['Document View', 'clarity', 'Keep a reading or worksheet beside your tools.'],
    ['Confidence Poll', 'engage', 'Check understanding before moving on.'],
    ['Word Cloud', 'engage', 'Bring the class\'s ideas together.'],
    ['Brain Break', 'engage', 'Short prompts to stretch, reset, and refocus.']
  ].filter(([title]) => !live?.tools.some((tool) => tool.title === title));
  const MODES = {
    silent: { title: 'Silent focus', short: 'Silent', icon: '○', text: 'Work independently. Give everyone space to think.' },
    whisper: { title: 'Whisper voices', short: 'Whisper', icon: '◒', text: 'Talk softly with a partner. Keep your voices close.' },
    group: { title: 'Group talk', short: 'Group talk', icon: '◉', text: 'Share ideas with your group. Take turns and listen.' }
  };
  const DRAW_COLORS = [
    ['Ink', '#27364b'], ['Violet', '#6c4ce4'], ['Teal', '#168579'],
    ['Coral', '#df5b6e'], ['Gold', '#b17b0b']
  ];
  let instance = null;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

  function cleanText(value, limit) {
    return String(value == null ? '' : value).trim().slice(0, limit || MAX_TEXT);
  }

  function normalizedGrade(value) {
    return cleanText(value, 100).toLowerCase().replace(/^grade\s*/i, '').trim();
  }

  function normalizedSection(value) {
    return cleanText(value, 100).toLowerCase();
  }

  function identityFor(user) {
    if (!user || user.role !== 'TEACHER') return null;
    const school = cleanText(user.schoolId, 200);
    const account = cleanText(user.userId, 200);
    return school && account ? `${encodeURIComponent(school)}:${encodeURIComponent(account)}` : null;
  }

  function sanitizeStudents(students) {
    const seen = new Set();
    return (Array.isArray(students) ? students : []).reduce((rows, row) => {
      if (!row || typeof row !== 'object') return rows;
      const id = cleanText(row.studentId, 200);
      const name = cleanText(row.fullName, 300);
      if (!id || !name || seen.has(id)) return rows;
      seen.add(id);
      const grade = cleanText(row.gradeLevel, 100);
      const section = cleanText(row.section, 100);
      rows.push({
        id, name, grade, section,
        classKey: JSON.stringify([normalizedGrade(grade), normalizedSection(section)])
      });
      return rows;
    }, []).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }

  function classLabel(student) {
    const grade = student.grade
      ? (/^grade\b/i.test(student.grade) ? student.grade : `Grade ${student.grade}`)
      : 'Unspecified grade';
    return student.section ? `${grade} · ${student.section}` : `${grade} · No section`;
  }

  function shuffle(items) {
    const result = items.slice();
    for (let index = result.length - 1; index > 0; index -= 1) {
      const random = Math.floor(Math.random() * (index + 1));
      [result[index], result[random]] = [result[random], result[index]];
    }
    return result;
  }

  function formatTime(milliseconds, stopwatch) {
    const seconds = Math.max(0, stopwatch ? Math.floor(milliseconds / 1000) : Math.ceil(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    return hours
      ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }

  function button(label, action, options) {
    const opts = options || {};
    const attrs = Object.entries(opts.data || {}).map(([key, value]) => ` data-${key}="${escapeHtml(value)}"`).join('');
    const key = opts.focus || `${action}:${Object.values(opts.data || {}).join(':')}`;
    return `<button type="button" class="ctk-button ${escapeHtml(opts.className || '')}" data-action="${action}" data-focus="${escapeHtml(key)}"${attrs}${opts.disabled ? ' disabled' : ''}${opts.pressed === undefined ? '' : ` aria-pressed="${opts.pressed}"`}${opts.label ? ` aria-label="${escapeHtml(opts.label)}"` : ''}>${escapeHtml(label)}</button>`;
  }

  function preview(tool) {
    switch (tool) {
      case 'timer': return '<div class="ctk-mini-timer"><strong>05:00</strong><span>Focus time</span></div>';
      case 'groups': return '<div class="ctk-mini-groups"><div><i></i><i></i><i></i></div><div><i></i><i></i><i></i></div></div>';
      case 'picker': return '<div class="ctk-mini-picker"><span>Everyone gets a turn</span><strong>Who\'s next?</strong><i>↻</i></div>';
      case 'agenda': return '<ol class="ctk-mini-agenda"><li><i>1</i><span>Warm up</span></li><li><i>2</i><span>Explore</span></li><li><i>3</i><span>Reflect</span></li></ol>';
      case 'tasks': return '<div class="ctk-mini-tasks"><span>Today\'s challenge</span><i></i><i></i><i></i></div>';
      case 'mode': return '<div class="ctk-mini-mode"><i></i><i></i><i></i><span>Set the mood</span></div>';
      case 'draw': return '<div class="ctk-mini-draw"><svg viewBox="0 0 180 80" focusable="false"><path d="M15 59 Q40 3 65 45 T125 34 T165 24"/></svg><i>✦</i></div>';
      case 'score': return '<div class="ctk-mini-score"><span>TEAM SPIRIT</span><strong>0 <small>:</small> 0</strong></div>';
      /* All live tools share the original toolkit's large, layered illustration language. */
      case 'pulse': return "<div class=\"ctk-mini-scene ctk-mini-pulse\"> <div class=\"ctk-art-paper ctk-pulse-paper\"><span class=\"ctk-art-kicker\">QUICK CHECK</span> <span class=\"ctk-pulse-options\"><i>A</i><i>B</i><i>C</i><i>D</i></span> <span class=\"ctk-pulse-bars\"><i></i><i></i><i></i></span></div> <span class=\"ctk-art-sticker ctk-pulse-sticker\">✓</span></div>";
      case 'parking': return "<div class=\"ctk-mini-scene ctk-mini-parking\"> <span class=\"ctk-parking-back-note\"></span> <div class=\"ctk-art-paper ctk-parking-note\"><strong>?</strong> <span class=\"ctk-parking-lines\"><i></i><i></i><i></i></span></div> <span class=\"ctk-parking-pin\"></span></div>";
      case 'flash': return "<div class=\"ctk-mini-scene ctk-mini-flash\"> <div class=\"ctk-art-paper ctk-flash-card\"><span class=\"ctk-art-kicker\">REVIEW ROUND</span> <strong>TRUE <small>or</small> FALSE</strong></div> <span class=\"ctk-flash-bolt\"></span><span class=\"ctk-art-sticker ctk-flash-time\">2 MIN</span></div>";
      case 'brain': return "<div class=\"ctk-mini-scene ctk-mini-brain\"> <span class=\"ctk-brain-cloud ctk-brain-cloud-left\"></span> <div class=\"ctk-brain-ring\"><span>INHALE · EXHALE</span><strong>Breathe</strong></div> <span class=\"ctk-brain-cloud ctk-brain-cloud-right\"></span> <span class=\"ctk-brain-caption\">A LITTLE RESET</span></div>";
      case 'cloud': return "<div class=\"ctk-mini-scene ctk-mini-cloud\"> <span class=\"ctk-cloud-word ctk-cloud-word-top\">Explore</span> <strong class=\"ctk-cloud-word ctk-cloud-word-main\">IDEAS</strong> <span class=\"ctk-cloud-word ctk-cloud-word-left\">Learn</span> <span class=\"ctk-cloud-word ctk-cloud-word-right\">Share</span></div>";
      case 'confidence': return "<div class=\"ctk-mini-scene ctk-mini-confidence\"> <div class=\"ctk-confidence-panel\"><span class=\"ctk-art-kicker\">HOW ARE WE DOING?</span> <svg viewBox=\"0 0 160 87\" focusable=\"false\" aria-hidden=\"true\"> <path class=\"ctk-confidence-track\" d=\"M23 79 A57 57 0 0 1 137 79\"/> <path class=\"ctk-confidence-low\" d=\"M23 79 A57 57 0 0 1 42 39\"/> <path class=\"ctk-confidence-mid\" d=\"M47 34 A57 57 0 0 1 88 23\"/> <path class=\"ctk-confidence-high\" d=\"M95 25 A57 57 0 0 1 137 79\"/> <path class=\"ctk-confidence-needle\" d=\"M80 79 L116 44\"/><circle cx=\"80\" cy=\"79\" r=\"6\"/> </svg><strong>CHECK-IN</strong></div></div>";
      case 'tally': return "<div class=\"ctk-mini-scene ctk-mini-tally\"> <div class=\"ctk-art-paper ctk-tally-paper\"><span class=\"ctk-art-kicker\">EVERY VOICE COUNTS</span> <span class=\"ctk-tally-strokes\"><i></i><i></i><i></i><i></i><i></i></span> <small>PARTICIPATION</small></div><span class=\"ctk-art-sticker ctk-tally-pop\">+1</span></div>";
      default: return '';
    }
  }

  class Toolkit {
    constructor(options, identity) {
      this.element = options.element;
      this.identity = identity;
      this.preferenceKey = `attendigo.classroom-toolkit.v${PREF_VERSION}:${identity}`;
      this.destroyed = false;
      this.visible = true;
      this.timeouts = new Set();
      this.ticker = null;
      this.audio = null;
      this.audioNodes = [];
      this.canvasCleanup = null;
      this.overlay = null;
      this.presentationTool = null;
      this.presentationFocus = null;
      this.fullscreenOwned = false;
      this.pickerGeneration = 0;
      this.sequence = 0;
      this.preferencesAvailable = true;
      this.motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const preferences = this.readPreferences();
      this.state = {
        view: 'gallery', category: 'all', favoritesOnly: false, search: '',
        preferences,
        students: [], classes: [], selectedClass: '', loading: false, error: '', offline: false,
        exclusions: new Set(), noRepeat: true, includeUnrecorded: false, keepApart: [], apartDraft: {},
        groups: { mode: 'teams', results: [], generated: false },
        picker: { used: new Set(), passed: new Set(), currentId: '', history: [], busy: false },
        timer: {
          mode: 'countdown', duration: preferences.timerDuration,
          remaining: preferences.timerDuration * 1000, elapsed: 0,
          deadline: 0, startedAt: 0, running: false, sound: false,
          finished: false, message: '',
          customDraft: { minutes: null, seconds: null }
        },
        agenda: { steps: [], currentId: '' },
        tasks: { template: 'do-now', title: 'Do now', body: '', early: '', checked: new Set() },
        workMode: 'silent',
        drawing: { color: DRAW_COLORS[0][1], eraser: false, strokes: [] },
        score: {
          teams: [{ id: 'team-1', name: 'Team 1', points: 0 }, { id: 'team-2', name: 'Team 2', points: 0 }],
          history: [], celebration: ''
        },
        notice: ''
      };
      this.liveActivities = live ? new live.TeacherActivities(this, options.api) : null;
      this.element.classList.add('ctk-shell');
      this.element.innerHTML = '<div class="ctk-content"></div><div class="ctk-sr-only ctk-live" role="status" aria-live="polite" aria-atomic="true"></div>';
      this.content = this.element.querySelector('.ctk-content');
      this.live = this.element.querySelector('.ctk-live');
      this.onClick = this.handleClick.bind(this);
      this.onInput = this.handleInput.bind(this);
      this.onChange = this.handleChange.bind(this);
      this.onKeyDown = this.handleKeyDown.bind(this);
      this.onFullscreenChange = this.handleFullscreenChange.bind(this);
      this.onMotionChange = () => {
        this.applyRootAttributes();
        if (!this.motionEnabled()) this.cancelPicker();
        this.render();
      };
      this.element.addEventListener('click', this.onClick);
      this.element.addEventListener('input', this.onInput);
      this.element.addEventListener('change', this.onChange);
      document.addEventListener('keydown', this.onKeyDown);
      document.addEventListener('fullscreenchange', this.onFullscreenChange);
      if (this.motionQuery) {
        if (this.motionQuery.addEventListener) this.motionQuery.addEventListener('change', this.onMotionChange);
        else if (this.motionQuery.addListener) this.motionQuery.addListener(this.onMotionChange);
      }
      this.updateContext(options, true);
      this.startTicker();
    }

    readPreferences() {
      const defaults = { pins: [], layout: 'auto', motion: true, timerDuration: 300, groupCount: 4 };
      try {
        const data = JSON.parse(window.localStorage.getItem(this.preferenceKey) || 'null');
        if (!data || typeof data !== 'object' || Array.isArray(data)) return defaults;
        if (Array.isArray(data.pins)) defaults.pins = [...new Set(data.pins.filter((id) => TOOLS.some((tool) => tool.id === id)))];
        if (['auto', 'grid', 'list'].includes(data.layout)) defaults.layout = data.layout;
        if (typeof data.motion === 'boolean') defaults.motion = data.motion;
        if (Number.isInteger(data.timerDuration) && data.timerDuration >= 1 && data.timerDuration <= 10800) defaults.timerDuration = data.timerDuration;
        if (Number.isInteger(data.groupCount) && data.groupCount >= 1 && data.groupCount <= 30) defaults.groupCount = data.groupCount;
      } catch (_) {
        this.preferencesAvailable = false;
      }
      return defaults;
    }

    savePreferences() {
      const prefs = this.state.preferences;
      try {
        // An explicit allowlist keeps student and lesson data out of browser storage.
        window.localStorage.setItem(this.preferenceKey, JSON.stringify({
          pins: prefs.pins.slice(), layout: prefs.layout, motion: prefs.motion,
          timerDuration: prefs.timerDuration, groupCount: prefs.groupCount
        }));
        this.preferencesAvailable = true;
      } catch (_) {
        this.preferencesAvailable = false;
      }
    }

    delay(callback, duration) {
      const token = window.setTimeout(() => {
        this.timeouts.delete(token);
        if (!this.destroyed) callback();
      }, duration);
      this.timeouts.add(token);
      return token;
    }

    announce(message) {
      if (this.destroyed || !this.live) return;
      this.live.textContent = '';
      this.delay(() => { if (this.live) this.live.textContent = message; }, 20);
    }

    motionEnabled() {
      return this.state.preferences.motion && !(this.motionQuery && this.motionQuery.matches);
    }

    applyRootAttributes() {
      this.element.dataset.layout = this.state.preferences.layout;
      this.element.dataset.motion = this.motionEnabled() ? 'on' : 'off';
      this.element.dataset.tool = this.state.view;
    }

    updateContext(options, initial) {
      if (this.destroyed) return;
      const context = options || {};
      const oldSignature = JSON.stringify(this.state.students.map((row) => [row.id, row.classKey]));
      if (Object.prototype.hasOwnProperty.call(context, 'students')) this.state.students = sanitizeStudents(context.students);
      if (Object.prototype.hasOwnProperty.call(context, 'loading')) this.state.loading = !!context.loading;
      if (Object.prototype.hasOwnProperty.call(context, 'error')) this.state.error = cleanText(context.error, 500);
      if (Object.prototype.hasOwnProperty.call(context, 'offline')) this.state.offline = !!context.offline;
      const classes = new Map();
      this.state.students.forEach((row) => {
        if (!classes.has(row.classKey)) classes.set(row.classKey, { key: row.classKey, label: classLabel(row), count: 0 });
        classes.get(row.classKey).count += 1;
      });
      this.state.classes = [...classes.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
      const previousClass = this.state.selectedClass;
      if (!classes.has(previousClass)) this.state.selectedClass = this.state.classes.length === 1 ? this.state.classes[0].key : '';
      const newSignature = JSON.stringify(this.state.students.map((row) => [row.id, row.classKey]));
      if (oldSignature !== newSignature || previousClass !== this.state.selectedClass) {
        this.cancelPicker();
        const currentIds = new Set(this.classStudents().map((row) => row.id));
        this.state.exclusions = new Set([...this.state.exclusions].filter((id) => currentIds.has(id)));
        this.state.picker.used = new Set([...this.state.picker.used].filter((id) => currentIds.has(id)));
        this.state.picker.passed = new Set([...this.state.picker.passed].filter((id) => currentIds.has(id)));
        this.state.picker.history = this.state.picker.history.filter((id) => currentIds.has(id));
        if (!currentIds.has(this.state.picker.currentId)) this.state.picker.currentId = '';
        this.state.groups.results = [];
        this.state.groups.generated = false;
      }
      this.liveActivities?.syncClass();
      this.render();
      if (!initial && oldSignature && oldSignature !== newSignature) this.announce('Class list updated. Create new groups to use the current list.');
    }

    classStudents() {
      if (!this.state.selectedClass) return [];
      return this.state.students.filter((row) => row.classKey === this.state.selectedClass);
    }

    eligibleStudents() {
      return this.classStudents().filter((row) => !this.state.exclusions.has(row.id));
    }

    attendanceChanged() {
      this.cancelPicker();
      this.state.groups.results = [];
      this.state.groups.generated = false;
      const current = this.state.picker.currentId;
      if (current && !this.attendanceEligible('picker').some(({ id }) => id === current)) this.state.picker.currentId = '';
    }

    attendanceEligible(tool) {
      if (!this.liveActivities?.api) return this.eligibleStudents();
      if (this.state.offline) return [];
      const attendance = this.liveActivities.attendance;
      return this.eligibleStudents().filter((row) => attendance.get(row.id) === 'PRESENT' ||
        (tool === 'picker' && this.state.includeUnrecorded && attendance.get(row.id) === 'UNRECORDED'));
    }

    pickerOptions() {
      if (!this.liveActivities?.api) return '';
      return `${this.liveActivities.meetingMarkup()}
        <label class="ctk-check-row"><input type="checkbox" data-field="picker-repeat" data-focus="picker-repeat"${this.state.noRepeat ? ' checked' : ''}> Don’t pick twice</label>
        <label class="ctk-check-row"><input type="checkbox" data-field="picker-unrecorded" data-focus="picker-unrecorded"${this.state.includeUnrecorded ? ' checked' : ''}> Include students with unrecorded attendance</label>
        <p class="ctk-muted ctk-small">Students marked absent or excused are skipped.</p>`;
    }

    keepApartMarkup() {
      const students = this.attendanceEligible('groups');
      const s = this.state;
      const select = (label, field) => `<label class="ctk-field"><span class="ctk-label">${label}</span><select class="ctk-select" data-field="${field}" data-focus="${field}"><option value="">Choose a student</option>
        ${students.map((row) => `<option value="${escapeHtml(row.id)}"${s.apartDraft[field] === row.id ? ' selected' : ''}>${escapeHtml(row.name)}</option>`).join('')}</select></label>`;
      if (students.length < 2) return '';
      return `<details class="ctk-roster" data-apart${s.apartOpen ? ' open' : ''}><summary>Keep students apart <span class="ctk-badge">${s.keepApart.length}</span></summary>
        <div class="ctk-stack">${select('First student', 'apart-first')}${select('Second student', 'apart-second')}
        ${button('Keep apart', 'apart-add', { className: 'ctk-quiet' })}
        ${s.keepApart.map(([a, b], index) => `<div class="ctk-inline"><span>${escapeHtml(this.student(a)?.name)} and ${escapeHtml(this.student(b)?.name)}</span>${button('Remove', 'apart-remove', { data: { index }, label: 'Remove keep-apart rule' })}</div>`).join('')}</div></details>`;
    }

    student(id) {
      return this.state.students.find((row) => row.id === id);
    }

    remainingPicker() {
      return this.attendanceEligible('picker').filter((row) => !this.state.noRepeat || !this.state.picker.used.has(row.id));
    }

    selectedClassLabel() {
      const current = this.state.classes.find((item) => item.key === this.state.selectedClass);
      return current ? current.label : 'Choose a class';
    }

    // QuickPlay uses the same assigned class and attendance-aware live activity state.
    setActiveClass(key) {
      if (this.destroyed || this.state.offline) return false;
      const s = this.state, next = String(key || '');
      if (next && !s.classes.some(item => item.key === next)) return false;
      if (next === s.selectedClass) return true;
      s.selectedClass = next;
      this.liveActivities?.syncClass();
      s.keepApart = []; s.apartDraft = {}; s.apartOpen = false; s.includeUnrecorded = false;
      s.exclusions.clear(); s.groups.results = []; s.groups.generated = false;
      s.notice = ''; this.resetPicker(); this.render();
      this.announce(next ? this.selectedClassLabel() + '. ' + this.eligibleStudents().length + ' students included.' : 'Choose a class to begin.');
      return true;
    }

    activeSurface() {
      return this.overlay || this.content;
    }

    captureFocus() {
      const active = document.activeElement;
      if (!active || !this.activeSurface().contains(active) || !active.dataset.focus) return null;
      const selection = typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
      return { key: active.dataset.focus, selection };
    }

    restoreFocus(saved) {
      if (!saved) return;
      const target = [...this.activeSurface().querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === saved.key);
      if (!target || target.disabled) return;
      target.focus({ preventScroll: true });
      if (saved.selection && typeof target.setSelectionRange === 'function') {
        try { target.setSelectionRange(saved.selection[0], saved.selection[1]); } catch (_) { /* Number inputs have no selection. */ }
      }
    }

    render(focusKey) {
      if (this.destroyed) return;
      const apart = this.content.querySelector('[data-apart]');
      if (apart) this.state.apartOpen = apart.open;
      const saved = focusKey ? { key: focusKey } : this.captureFocus();
      if (this.canvasCleanup) this.canvasCleanup();
      this.canvasCleanup = null;
      this.applyRootAttributes();
      this.content.innerHTML = this.state.view === 'gallery' ? this.galleryMarkup() : this.workspaceMarkup();
      if (this.state.view === 'draw' && this.visible && !this.overlay) this.mountCanvas();
      this.updateTimerDOM();
      this.syncPresentation();
      this.restoreFocus(saved);
    }

    contextMarkup() {
      const s = this.state;
      let message = '';
      if (s.loading) message = 'Loading your class list…';
      else if (s.error) message = s.error;
      else if (!s.students.length) message = 'No students are available in your assigned classes yet. You can still use the other classroom tools.';
      else if (!s.selectedClass) message = 'Choose a class to use roster tools and open live activities.';
      else message = `${this.classStudents().length} students · ${this.eligibleStudents().length} included in this activity`;
      return `<div class="ctk-toolbar"><div class="ctk-context">
        <label class="ctk-field"><span class="ctk-label">Class for this activity</span>
          <select class="ctk-select" data-field="class" data-focus="class"${s.loading || !s.classes.length ? ' disabled' : ''}>
            <option value="">${s.loading ? 'Loading classes…' : 'Choose a class'}</option>
            ${s.classes.map((item) => `<option value="${escapeHtml(item.key)}"${s.selectedClass === item.key ? ' selected' : ''}>${escapeHtml(item.label)} (${item.count})</option>`).join('')}
          </select></label><p class="ctk-context-note ctk-muted">${escapeHtml(message)}</p></div>
        <div class="ctk-inline">${button(this.motionEnabled() ? 'Motion on' : 'Motion off', 'motion', { className: 'ctk-quiet', pressed: this.motionEnabled(), label: this.motionQuery && this.motionQuery.matches ? 'Reduced motion is enabled by your device' : 'Toggle decorative motion' })}</div>
      </div>${s.offline ? '<p class="ctk-notice">You are offline. These tools still work; your class list may not include recent changes.</p>' : ''}`;
    }

    galleryMarkup() {
      const s = this.state;
      const visibleTools = TOOLS.filter((tool) => (
        (s.category === 'all' || tool.category === s.category) &&
        (!s.favoritesOnly || s.preferences.pins.includes(tool.id)) &&
        (!s.search || `${tool.title} ${tool.description}`.toLowerCase().includes(s.search.toLowerCase()))
      ));
      return `<header class="ctk-hero"><div class="ctk-hero-copy"><span class="ctk-eyebrow">CLASSROOM TOOLKIT</span>
        <h2 class="ctk-title">Ready. <em>Set.</em> Teach.</h2><p class="ctk-subtitle">Small tools. Big classroom moments.</p>
        <div class="ctk-hero-actions">${button('Open Classroom View  ↗', 'classroom', { className: 'ctk-primary' })}
          ${button('Start with a timer', 'open', { className: 'ctk-quiet', data: { tool: 'timer' } })}</div></div>
        <div class="ctk-hero-art" aria-hidden="true"><div class="ctk-hero-tile" data-accent="one">${preview('timer')}</div><div class="ctk-hero-tile" data-accent="two">${preview('picker')}</div><div class="ctk-hero-tile" data-accent="four">${preview('score')}</div></div></header>
      ${this.contextMarkup()}
      <section class="ctk-catalogue" aria-label="Classroom tools"><div class="ctk-catalogue-head"><div><h3>Find your next classroom moment.</h3><p class="ctk-muted">Pick a tool. Make it yours.</p></div>
        <div class="ctk-inline">${button('★ Favorites', 'favorites', { className: 'ctk-quiet', pressed: s.favoritesOnly })}
          <label class="ctk-field ctk-view-switch"><span class="ctk-sr-only">Tool layout</span><select class="ctk-select" data-field="layout" data-focus="layout" aria-label="Tool layout">${[['auto', 'Auto layout'], ['grid', 'Grid view'], ['list', 'List view']].map(([value, name]) => `<option value="${value}"${s.preferences.layout === value ? ' selected' : ''}>${name}</option>`).join('')}</select></label></div></div>
        <div class="ctk-filters" aria-label="Tool categories">${CATEGORIES.map(([id, label]) => button(label, 'filter', { className: 'ctk-filter', data: { filter: id }, pressed: s.category === id })).join('')}</div>
        <div class="ctk-results-row"><p class="ctk-muted">${visibleTools.length} ${visibleTools.length === 1 ? 'tool' : 'tools'} ready to use</p><label class="ctk-search"><span class="ctk-sr-only">Find a tool</span><input class="ctk-input" type="search" data-field="search" data-focus="tool-search" value="${escapeHtml(s.search)}" placeholder="Find a tool…" maxlength="80"></label></div>
        <div class="ctk-grid">${visibleTools.map((tool) => this.cardMarkup(tool)).join('')}</div>
        ${!visibleTools.length ? `<div class="ctk-empty"><strong>${s.favoritesOnly ? 'Your favorites start here.' : 'No tools match yet.'}</strong><p>${s.favoritesOnly ? 'Tap the star on a tool to keep it close.' : 'Try another category or a shorter search.'}</p>${button('Show all tools', 'show-all', { className: 'ctk-primary' })}</div>` : ''}
      </section>
      <details class="ctk-roadmap"><summary>Explore what’s next <span class="ctk-badge">${PLANNED.length} planned tools</span></summary><p class="ctk-muted">A look at the toolkit roadmap. These tools are planned and cannot be opened yet.</p>
        <div class="ctk-roadmap-grid">${PLANNED.map(([title, category, description]) => `<article class="ctk-planned-card"><span class="ctk-badge">Planned</span><h4>${escapeHtml(title)}</h4><p>${escapeHtml(description)}</p><small>${escapeHtml(CATEGORIES.find((item) => item[0] === category)[1])}</small></article>`).join('')}</div></details>
      ${this.saveNoteMarkup()}`;
    }

    cardMarkup(tool) {
      const pinned = this.state.preferences.pins.includes(tool.id);
      return `<article class="ctk-card" data-accent="${tool.accent}" data-kind="${tool.category}">
        <button type="button" class="ctk-card-main" data-action="open" data-tool="${tool.id}" data-focus="open:${tool.id}" aria-label="Open ${escapeHtml(tool.title)}">
          <span class="ctk-preview" aria-hidden="true">${preview(tool.id)}</span><span class="ctk-card-copy"><span class="ctk-card-meta">${escapeHtml(tool.hint)}</span><span class="ctk-card-title">${escapeHtml(tool.title)}</span><span class="ctk-card-description">${escapeHtml(tool.description)}</span><span class="ctk-open">Open tool <span aria-hidden="true">↗</span></span></span></button>
        <button type="button" class="ctk-pin" data-action="pin" data-tool="${tool.id}" data-focus="pin:${tool.id}" aria-pressed="${pinned}" aria-label="${pinned ? 'Remove' : 'Add'} ${escapeHtml(tool.title)} ${pinned ? 'from' : 'to'} favorites">${pinned ? '★' : '☆'}</button></article>`;
    }

    saveNoteMarkup() {
      return `<p class="ctk-save-note ctk-muted">${this.preferencesAvailable ? 'Favorites and tool preferences are saved on this browser for your account.' : 'This browser could not save preferences; changes will last for this session.'} Class lists, lesson content, drawings, and scores stay in this session and clear when you sign out or reload.</p>`;
    }

    workspaceMarkup() {
      const tool = TOOLS.find((item) => item.id === this.state.view) || TOOLS[0];
      const bodies = {
        timer: () => this.timerMarkup(), groups: () => this.groupsMarkup(), picker: () => this.pickerMarkup(),
        agenda: () => this.agendaMarkup(), tasks: () => this.tasksMarkup(), mode: () => this.modeMarkup(),
        draw: () => this.drawMarkup(), score: () => this.scoreMarkup()
      };
      return `<section class="ctk-workspace" data-accent="${tool.accent}"><div class="ctk-workspace-head"><div class="ctk-workspace-nav">${button('← All tools', 'back', { className: 'ctk-back ctk-quiet' })}<span class="ctk-card-meta">${escapeHtml(CATEGORIES.find((item) => item[0] === tool.category)[1])}</span></div>
        <div class="ctk-workspace-title-row"><div><h2 class="ctk-tool-title" tabindex="-1" data-workspace-heading>${escapeHtml(tool.title)}</h2><p class="ctk-tool-description">${escapeHtml(tool.description)}</p></div>${button('Classroom View  ↗', 'classroom', { className: 'ctk-quiet' })}</div></div>
        ${this.contextMarkup()}${this.state.notice ? `<p class="ctk-notice" role="status">${escapeHtml(this.state.notice)}</p>` : ''}
        <div class="ctk-tool-body">${bodies[tool.id] ? bodies[tool.id]() : tool.id === 'tally' ? this.liveActivities.tallyMarkup(false) : this.liveActivities.markup(tool.id)}</div></section>${this.saveNoteMarkup()}`;
    }

    timerFaceMarkup(classroom) {
      const timer = this.state.timer;
      const value = this.timerValue();
      const progress = timer.mode === 'countdown' ? Math.min(1, value / (timer.duration * 1000)) : 1;
      return `<div class="ctk-timer-face${classroom ? ' ctk-classroom-timer-face' : ''}"><div class="ctk-timer-ring" data-timer-ring style="--ctk-progress:${progress}"><span class="ctk-eyebrow">${timer.mode === 'countdown' ? 'FOCUS TIME' : 'TIME ELAPSED'}</span><div class="ctk-timer-digits" data-timer-value role="timer" aria-live="off" aria-label="${timer.mode === 'countdown' ? 'Time remaining' : 'Time elapsed'}">${formatTime(value, timer.mode === 'stopwatch')}</div><span class="ctk-timer-status" data-timer-status>${this.timerStatus()}</span></div></div>`;
    }

    timerMarkup() {
      const timer = this.state.timer;
      const minutes = timer.customDraft.minutes === null ? Math.floor(timer.duration / 60) : timer.customDraft.minutes;
      const seconds = timer.customDraft.seconds === null ? timer.duration % 60 : timer.customDraft.seconds;
      return `<div class="ctk-tool-layout"><section class="ctk-panel ctk-timer-panel"><div class="ctk-segmented" aria-label="Timer type">${button('Countdown', 'timer-mode', { data: { mode: 'countdown' }, pressed: timer.mode === 'countdown' })}${button('Stopwatch', 'timer-mode', { data: { mode: 'stopwatch' }, pressed: timer.mode === 'stopwatch' })}</div>
        ${this.timerFaceMarkup(false)}<div class="ctk-actions">${button(timer.running ? 'Pause' : timer.finished ? 'Restart' : 'Start', 'timer-start', { className: 'ctk-primary' })}${button('Reset', 'timer-reset', { className: 'ctk-quiet' })}</div></section>
        <section class="ctk-panel ctk-stack"><div><h3 class="ctk-panel-title">Your classroom rhythm</h3><p class="ctk-muted">The clock keeps its place while you switch tools or return to the portal.</p></div>
        <div${timer.mode !== 'countdown' ? ' hidden' : ''}><span class="ctk-label">Quick start</span><div class="ctk-presets">${[60, 180, 300, 600, 900].map((seconds) => button(`${seconds / 60} min`, 'timer-preset', { data: { seconds }, pressed: timer.duration === seconds })).join('')}</div>
          <div class="ctk-inline"><label class="ctk-field"><span class="ctk-label">Minutes</span><input class="ctk-input" type="number" min="0" max="180" step="1" value="${escapeHtml(minutes)}" data-field="timer-minutes" data-focus="timer-minutes"></label><label class="ctk-field"><span class="ctk-label">Seconds</span><input class="ctk-input" type="number" min="0" max="59" step="1" value="${escapeHtml(seconds)}" data-field="timer-seconds" data-focus="timer-seconds"></label></div>
          ${button('Set duration', 'timer-apply', { className: 'ctk-quiet' })}</div>
        <label class="ctk-check-row"><input type="checkbox" data-field="timer-sound" data-focus="timer-sound"${timer.sound ? ' checked' : ''}> Play a gentle completion chime</label><p class="ctk-muted ctk-small">Sound is optional and stays off until you enable it. A countdown that finishes while this toolkit is hidden will not play a late chime.</p>
        <p class="ctk-notice" data-timer-message${timer.message ? '' : ' hidden'}>${escapeHtml(timer.message)}</p></section></div>`;
    }

    rosterMarkup() {
      const presentOnly = this.state.view === 'groups' && this.liveActivities?.api;
      const rows = this.classStudents().filter(row => !presentOnly || this.liveActivities.attendance.get(row.id) === 'PRESENT');
      const included = rows.filter(row => !this.state.exclusions.has(row.id)).length;
      if (presentOnly && !rows.length) return '';
      if (this.state.loading) return '<div class="ctk-empty"><strong>Loading your class list…</strong><p>You can use the other tools while the portal loads your assigned students.</p></div>';
      if (!this.state.selectedClass) return '<div class="ctk-empty"><strong>Choose a class to begin.</strong><p>Use the class selector above. Students from different classes will stay separate.</p></div>';
      if (!rows.length) return '<div class="ctk-empty"><strong>No students are available for this class.</strong><p>Your assigned student list will appear here when the portal has it.</p></div>';
      return `<details class="ctk-roster"${!included ? ' open' : ''}><summary>Activity participants <span class="ctk-badge">${included} of ${rows.length}</span></summary><p class="ctk-muted ctk-small">Uncheck anyone sitting out this activity. This does not change attendance.</p><div class="ctk-inline">${button('Include everyone', 'roster-all', { className: 'ctk-quiet' })}</div><div class="ctk-roster-list">${rows.map((row) => `<label class="ctk-roster-row"><input type="checkbox" data-field="roster-include" data-student="${escapeHtml(row.id)}" data-focus="include:${escapeHtml(row.id)}"${!this.state.exclusions.has(row.id) ? ' checked' : ''}><span>${escapeHtml(row.name)}</span></label>`).join('')}</div></details>`;
    }

    groupSizeMarkup() {
      const size = this.state.groups.size || 4;
      return `<label class="ctk-field"><span class="ctk-label">Target team size</span><select class="ctk-select" data-field="group-size" data-focus="group-size">${[3, 4, 5].map((option) =>
        `<option value="${option}"${option === size ? ' selected' : ''}>${option} students</option>`).join('')}</select></label>`;
    }

    groupReadiness(count) {
      const liveRoster = this.liveActivities;
      if (!liveRoster?.api) return '';
      if (!this.state.selectedClass) return 'Select a class to load its attendance.';
      if (this.state.offline) return 'Reconnect to load current attendance.';
      if (liveRoster.loadError) return 'Attendance could not be refreshed. Try again.';
      if (!liveRoster.roster) return 'Loading current attendance…';
      if (!liveRoster.roster.meetings.length) return 'This class has no assigned meeting.';
      if (!liveRoster.meeting) return 'Select a class meeting to load its register.';
      if (!count) return liveRoster.roster.rows.some(row => row.attendance === 'PRESENT')
        ? 'Include at least two present students under Activity participants.'
        : 'No students are marked present for this meeting. Record attendance, then refresh here.';
      if (count < 2) return 'Include one more present student to make a pair.';
      if (this.state.groups.mode === 'teams' && count === 2) return 'Choose Pairs to group the two present students.';
      return '';
    }

    groupRegister(count) {
      if (!this.liveActivities?.api) return '';
      const live = this.liveActivities;
      const message = this.groupReadiness(count);
      return `<div class="ctk-group-register">${live.meetingMarkup()}
        <div class="ctk-inline"><strong>${count} ready to group</strong>
          ${button('Refresh attendance', 'groups-refresh', { className: 'ctk-quiet', disabled: !this.state.selectedClass || this.state.offline })}</div>
        ${message ? `<p class="ctk-muted" role="status">${escapeHtml(message)}</p>` : ''}</div>`;
    }

    pickerMark() {
      return this.liveActivities?.api ? '<span class="cla-wheel" aria-hidden="true"></span>' : '<span class="ctk-picker-mark" aria-hidden="true">✦</span>';
    }

    groupsMarkup() {
      const s = this.state;
      const eligible = this.attendanceEligible('groups');
      return `<div class="ctk-tool-layout"><section class="ctk-panel ctk-stack"><div><h3 class="ctk-panel-title">Group setup</h3><p class="ctk-muted">${this.liveActivities?.api ? 'Only students marked present are grouped. Team sizes differ by at most one.' : 'Every included student appears once. Team sizes differ by at most one.'}</p></div>${this.groupRegister(eligible.length)}<label class="ctk-field"><span class="ctk-label">Create</span><select class="ctk-select" data-field="group-mode" data-focus="group-mode"><option value="teams"${s.groups.mode === 'teams' ? ' selected' : ''}>Teams</option><option value="pairs"${s.groups.mode === 'pairs' ? ' selected' : ''}>Pairs</option></select></label>
        ${s.groups.mode === 'teams' && this.liveActivities?.api ? this.groupSizeMarkup() : s.groups.mode === 'teams' ? `<label class="ctk-field"><span class="ctk-label">Number of teams</span><input type="number" class="ctk-input" min="1" max="30" step="1" data-field="group-count" data-focus="group-count" value="${s.preferences.groupCount}"></label>` : '<p class="ctk-muted">An odd class size leaves one group of three, so nobody is left alone.</p>'}
        ${button(s.groups.generated ? 'Shuffle again  ↻' : 'Make groups  ↻', 'groups-make', { className: 'ctk-primary', disabled: !eligible.length || s.loading || Boolean(this.groupReadiness(eligible.length)) })}
        ${this.liveActivities?.api ? this.keepApartMarkup() : ''}${this.rosterMarkup()}</section><section class="ctk-panel"><div class="ctk-inline ctk-results-heading"><h3 class="ctk-panel-title">Your groups</h3>${s.groups.generated ? `<span class="ctk-badge">${s.groups.results.length} groups · ${eligible.length} students</span>` : ''}</div>
        ${s.groups.results.length ? `<div class="ctk-group-grid">${s.groups.results.map((ids, index) => `<section class="ctk-group-card" data-accent="${['one', 'two', 'three', 'four'][index % 4]}"><h4>${s.groups.mode === 'pairs' ? (ids.length === 3 ? 'Trio' : 'Pair') : 'Team'} ${index + 1}<span>${ids.length}</span></h4><div class="ctk-name-chips">${ids.map((id) => this.student(id)).filter(Boolean).map((row) => `<span class="ctk-name-chip" data-student="${escapeHtml(row.id)}">${escapeHtml(row.name)}</span>`).join('')}</div></section>`).join('')}</div>` : '<div class="ctk-empty"><div class="ctk-empty-art" aria-hidden="true">↔</div><strong>Your teams will appear here</strong><p>Choose Teams or Pairs, then select Make groups.</p></div>'}</section></div>`;
    }

    pickerMarkup() {
      const picker = this.state.picker;
      const current = this.student(picker.currentId);
      const remaining = this.remainingPicker();
      const total = this.attendanceEligible('picker').length;
      return `<div class="ctk-tool-layout"><section class="ctk-panel ctk-picker-stage"><span class="ctk-eyebrow">EVERYONE GETS A TURN</span><div class="ctk-picker-card" data-busy="${picker.busy}">${this.pickerMark()}<strong class="ctk-picker-name" data-picker-name data-student="${escapeHtml(current ? current.id : '')}">${escapeHtml(current ? current.name : remaining.length ? 'Who’s next?' : total ? 'Everyone had a turn!' : 'Ready when you are.')}</strong><span class="ctk-picker-count" data-picker-count>${remaining.length} of ${total} names remaining</span></div>
        <div class="ctk-actions">${button(this.liveActivities?.api ? 'Spin the wheel' : current ? 'Pick next name  ↻' : 'Pick a name  ↻', 'picker-pick', { className: 'ctk-primary', disabled: !remaining.length || picker.busy || this.state.loading })}${button('Pass & pick next', 'picker-pass', { className: 'ctk-quiet', disabled: !current || !remaining.some((row) => row.id !== current.id) || picker.busy })}</div>${button('Start a new round', 'picker-reset', { className: 'ctk-quiet', disabled: !picker.used.size && !picker.busy })}
        ${total && !remaining.length ? '<p class="ctk-notice">Round complete. Start a new round when you are ready to include everyone again.</p>' : ''}</section>
        <section class="ctk-panel ctk-stack"><div><h3 class="ctk-panel-title">A fair chance to contribute</h3><p class="ctk-muted">${this.liveActivities?.api ? 'Use the class register to choose who can be called on.' : 'Each student is picked once per round. Passing moves to another name and keeps the passed student out for this round.'}</p></div>${this.pickerOptions()}${this.rosterMarkup()}
        ${picker.history.length ? `<div><h4 class="ctk-label">This round</h4><ol class="ctk-picked-list">${picker.history.slice().reverse().map((id) => this.student(id)).filter(Boolean).map((row) => `<li>${escapeHtml(row.name)}${picker.passed.has(row.id) ? '<span class="ctk-badge">Passed</span>' : ''}</li>`).join('')}</ol></div>` : ''}</section></div>`;
    }

    agendaMarkup() {
      const agenda = this.state.agenda;
      const totalMinutes = agenda.steps.reduce((sum, step) => sum + step.minutes, 0);
      return `<section class="ctk-panel ctk-stack"><div class="ctk-inline ctk-results-heading"><div><h3 class="ctk-panel-title">Give the lesson a clear path.</h3><p class="ctk-muted">Add your steps, then choose the one your class is working on.</p></div><span class="ctk-badge" data-agenda-total>${agenda.steps.length} steps${totalMinutes ? ` · ${totalMinutes} min` : ''}</span></div>
        ${agenda.steps.length ? `<ol class="ctk-agenda-list">${agenda.steps.map((step, index) => `<li class="ctk-agenda-step" data-current="${agenda.currentId === step.id}"><button type="button" class="ctk-step-number" data-action="agenda-current" data-id="${step.id}" data-focus="agenda-current:${step.id}" aria-pressed="${agenda.currentId === step.id}" aria-label="Set step ${index + 1} as current">${index + 1}</button><label class="ctk-field ctk-agenda-name"><span class="ctk-sr-only">Step ${index + 1} name</span><input class="ctk-input" data-field="agenda-title" data-id="${step.id}" data-focus="agenda-title:${step.id}" value="${escapeHtml(step.title)}" placeholder="What happens next?" maxlength="180"></label><label class="ctk-field ctk-agenda-minutes"><span class="ctk-label">Minutes</span><input class="ctk-input" type="number" min="0" max="180" step="1" data-field="agenda-minutes" data-id="${step.id}" data-focus="agenda-minutes:${step.id}" value="${step.minutes}"></label><div class="ctk-step-controls">${button('↑', 'agenda-move', { className: 'ctk-icon-button ctk-quiet', data: { id: step.id, direction: -1 }, disabled: index === 0, label: `Move step ${index + 1} up` })}${button('↓', 'agenda-move', { className: 'ctk-icon-button ctk-quiet', data: { id: step.id, direction: 1 }, disabled: index === agenda.steps.length - 1, label: `Move step ${index + 1} down` })}${button('×', 'agenda-remove', { className: 'ctk-icon-button ctk-quiet', data: { id: step.id }, label: `Remove step ${index + 1}` })}</div>${agenda.currentId === step.id ? '<span class="ctk-current-label">Now</span>' : ''}</li>`).join('')}</ol>` : '<div class="ctk-empty"><div class="ctk-empty-art" aria-hidden="true">1 → 2 → 3</div><strong>Your lesson, at a glance.</strong><p>Add a warm-up, an activity, or a reflection to begin.</p></div>'}
        <div class="ctk-actions">${button('+ Add lesson step', 'agenda-add', { className: 'ctk-primary', disabled: agenda.steps.length >= 15 })}${button('Next step →', 'agenda-next', { className: 'ctk-quiet', disabled: !agenda.steps.length || agenda.currentId === agenda.steps[agenda.steps.length - 1].id })}</div><p class="ctk-muted ctk-small">Use Lesson Agenda to project your lesson steps separately in Classroom View.</p></section>`;
    }

    taskPreviewMarkup(classroom) {
      const task = this.state.tasks;
      const lines = task.body.split('\n').map((line) => line.trim()).filter(Boolean);
      return `
        <span class="ctk-eyebrow">${task.template === 'exit' ? 'BEFORE YOU GO' : task.template === 'checklist' ? 'YOUR NEXT STEPS' : 'LET’S GET STARTED'}</span><h3 class="ctk-task-heading">${escapeHtml(task.title || 'Today’s task')}</h3>
        ${lines.length ? `<${task.template === 'checklist' ? 'ol' : 'ul'} class="ctk-task-list" data-template="${task.template}">${lines.map((line, index) => `<li class="ctk-task-item" data-complete="${task.checked.has(index)}">${task.template === 'checklist' ? `<button type="button" class="ctk-task-check" data-action="task-check" data-index="${index}" data-focus="task-check:${index}" aria-pressed="${task.checked.has(index)}" aria-label="${task.checked.has(index) ? 'Mark incomplete' : 'Complete'}: ${escapeHtml(line)}">${task.checked.has(index) ? '✓' : index + 1}</button>` : '<span class="ctk-task-dot" aria-hidden="true">•</span>'}<span>${escapeHtml(line)}</span></li>`).join('')}</${task.template === 'checklist' ? 'ol' : 'ul'}>` : `<p class="ctk-task-placeholder">${classroom ? 'Ready for our next classroom moment.' : 'Write your prompt or activity steps to see the student view here.'}</p>`}
        ${task.early ? `<div class="ctk-early-finish"><strong>Finished early?</strong><p>${escapeHtml(task.early)}</p></div>` : ''}`;
    }

    tasksMarkup() {
      const task = this.state.tasks;
      return `<div class="ctk-tool-layout"><section class="ctk-panel ctk-task-editor ctk-stack"><div><h3 class="ctk-panel-title">A clear invitation to learn</h3><p class="ctk-muted">Choose a format and make it your own. Switching formats keeps your writing.</p></div><div class="ctk-segmented">${[['do-now', 'Do now'], ['checklist', 'Checklist'], ['exit', '3–2–1 exit']].map(([id, title]) => button(title, 'task-template', { data: { template: id }, pressed: task.template === id })).join('')}</div>
        <label class="ctk-field"><span class="ctk-label">Board title</span><input class="ctk-input" data-field="task-title" data-focus="task-title" maxlength="180" value="${escapeHtml(task.title)}" placeholder="What are we working on?"></label>
        <label class="ctk-field"><span class="ctk-label">${task.template === 'do-now' ? 'Warm-up prompt' : task.template === 'exit' ? 'Exit prompts' : 'Activity steps'} · one per line</span><textarea class="ctk-input ctk-textarea" rows="6" data-field="task-body" data-focus="task-body" maxlength="2000" placeholder="Write your instructions here…">${escapeHtml(task.body)}</textarea></label>
        <label class="ctk-field"><span class="ctk-label">Finished early?</span><textarea class="ctk-input ctk-textarea" rows="2" data-field="task-early" data-focus="task-early" maxlength="600" placeholder="An optional extension or quiet activity">${escapeHtml(task.early)}</textarea></label>
        ${button('Show in Classroom View  ↗', 'classroom', { className: 'ctk-primary' })}</section><section class="ctk-panel ctk-task-preview" data-task-preview aria-label="Student-facing task preview">${this.taskPreviewMarkup(false)}</section></div>`;
    }

    modeMarkup() {
      const selected = MODES[this.state.workMode];
      return `<section class="ctk-panel ctk-stack"><div><h3 class="ctk-panel-title">One clear cue for everyone.</h3><p class="ctk-muted">Choose the voice level for the next activity. Every mode uses a symbol and words as well as color.</p></div><div class="ctk-modes">${Object.entries(MODES).map(([id, mode]) => `<button type="button" class="ctk-mode-card" data-action="mode-set" data-mode="${id}" data-focus="mode-set:${id}" aria-pressed="${id === this.state.workMode}"><span class="ctk-mode-icon" aria-hidden="true">${mode.icon}</span><strong>${mode.title}</strong><span>${mode.text}</span>${id === this.state.workMode ? '<small>✓ Current mode</small>' : '<small>Select mode</small>'}</button>`).join('')}</div><div class="ctk-workmode-stage" data-mode="${this.state.workMode}"><span class="ctk-mode-icon" aria-hidden="true">${selected.icon}</span><div><h3>${selected.title}</h3><p>${selected.text}</p></div></div><div class="ctk-actions">${button('Show in Classroom View  ↗', 'classroom', { className: 'ctk-primary' })}</div></section>`;
    }

    drawMarkup() {
      const drawing = this.state.drawing;
      return `<section class="ctk-panel ctk-stack"><div class="ctk-inline ctk-results-heading"><div><h3 class="ctk-panel-title">Make your thinking visible.</h3><p class="ctk-muted">Draw with a mouse, finger, or stylus. Your sketch stays here while you switch tools.</p></div></div><div class="ctk-draw-tools"><div class="ctk-inline" aria-label="Pen colors">${DRAW_COLORS.map(([name, color]) => `<button type="button" class="ctk-color" style="--ctk-swatch:${color}" data-action="draw-color" data-color="${color}" data-focus="draw-color:${color}" aria-pressed="${!drawing.eraser && drawing.color === color}" aria-label="${name} pen">${!drawing.eraser && drawing.color === color ? '✓' : ''}</button>`).join('')}</div><div class="ctk-inline">${button('Eraser', 'draw-eraser', { className: 'ctk-quiet', pressed: drawing.eraser })}${button('Undo stroke', 'draw-undo', { className: 'ctk-quiet', disabled: !drawing.strokes.length })}${button('Clear board', 'draw-clear', { className: 'ctk-quiet', disabled: !drawing.strokes.length })}</div></div><div class="ctk-canvas-wrap"><canvas class="ctk-canvas" tabindex="0" data-focus="drawing-board" aria-label="Drawing board. Use a mouse, finger, or stylus to draw. Keyboard users can use the Task Board for written instructions."></canvas></div><p class="ctk-muted ctk-small">Sketches stay in this session. Clearing the board can be undone until you draw again.</p></section>`;
    }

    scoreMarkup() {
      const score = this.state.score;
      return `<section class="ctk-panel ctk-stack"><div class="ctk-inline ctk-results-heading"><div><h3 class="ctk-panel-title">Every little win counts.</h3><p class="ctk-muted">Name your teams, add points, and celebrate the effort.</p></div>${button('+ Add team', 'score-team-add', { className: 'ctk-quiet', disabled: score.teams.length >= 6 })}</div><div class="ctk-score-grid">${score.teams.map((team, index) => `<section class="ctk-score-card" data-accent="${['one', 'two', 'three', 'four'][index % 4]}"><label class="ctk-field"><span class="ctk-sr-only">Team ${index + 1} name</span><input class="ctk-input ctk-team-name" value="${escapeHtml(team.name)}" maxlength="70" data-field="score-name" data-team="${team.id}" data-focus="score-name:${team.id}" aria-label="Team ${index + 1} name"></label><strong class="ctk-score-value" data-score="${team.id}">${team.points}</strong><div class="ctk-score-controls">${button('−', 'score-add', { className: 'ctk-score-minus', data: { team: team.id, delta: -1 }, label: `Subtract a point from ${team.name || `Team ${index + 1}`}` })}${button('+', 'score-add', { className: 'ctk-score-plus', data: { team: team.id, delta: 1 }, label: `Add a point to ${team.name || `Team ${index + 1}`}` })}</div>${score.teams.length > 2 ? button('Remove team', 'score-team-remove', { className: 'ctk-quiet ctk-small', data: { team: team.id } }) : ''}</section>`).join('')}</div>
        <div class="ctk-actions">${button('Celebrate  ✦', 'score-celebrate', { className: 'ctk-primary' })}${button('Undo last point', 'score-undo', { className: 'ctk-quiet', disabled: !score.history.length })}${button('Reset points', 'score-reset', { className: 'ctk-quiet', disabled: !score.teams.some((team) => team.points !== 0) })}</div>
        <div class="ctk-celebration" data-celebration data-active="${!!score.celebration}"${!score.celebration ? ' hidden' : ''}><strong>${escapeHtml(score.celebration)}</strong><div class="ctk-confetti" aria-hidden="true">${Array.from({ length: 12 }, (_, index) => `<i style="--ctk-confetti-index:${index}"></i>`).join('')}</div></div></section>`;
    }

    handleClick(event) {
      const control = event.target.closest('[data-action]');
      if (!control || !this.element.contains(control) || control.disabled || this.destroyed) return;
      if (this.overlay && !this.overlay.contains(control)) return;
      const action = control.dataset.action;
      if (action.startsWith('cla-')) { void this.liveActivities?.act(action.slice(4), control.dataset); return; }
      const s = this.state;
      switch (action) {
        case 'open':
          if (!TOOLS.some((tool) => tool.id === control.dataset.tool)) return;
          this.cancelPicker();
          s.notice = '';
          this.liveActivities?.resetPrivateReview();
          s.view = control.dataset.tool;
          this.render();
          this.content.querySelector('[data-workspace-heading]')?.focus({ preventScroll: true });
          break;
        case 'back': {
          const previous = s.view;
          this.cancelPicker();
          this.liveActivities?.resetPrivateReview();
          s.view = 'gallery';
          s.notice = '';
          this.render(`open:${previous}`);
          break;
        }
        case 'filter':
          if (!CATEGORIES.some(([id]) => id === control.dataset.filter)) return;
          s.category = control.dataset.filter;
          this.render();
          break;
        case 'favorites': s.favoritesOnly = !s.favoritesOnly; this.render(); break;
        case 'show-all':
          s.category = 'all'; s.favoritesOnly = false; s.search = '';
          this.render('tool-search');
          break;
        case 'pin': {
          const id = control.dataset.tool;
          if (!TOOLS.some((tool) => tool.id === id)) return;
          s.preferences.pins = s.preferences.pins.includes(id)
            ? s.preferences.pins.filter((item) => item !== id) : [...s.preferences.pins, id];
          this.savePreferences();
          this.render();
          this.announce(s.preferences.pins.includes(id) ? 'Added to favorites.' : 'Removed from favorites.');
          break;
        }
        case 'motion':
          if (this.motionQuery && this.motionQuery.matches) {
            s.preferences.motion = false;
            this.announce('Reduced motion is enabled by your device. Decorative motion stays off.');
          } else s.preferences.motion = !s.preferences.motion;
          this.savePreferences();
          if (!this.motionEnabled()) this.cancelPicker();
          this.render();
          break;
        case 'classroom': this.openPresentation(); break;
        case 'classroom-exit': this.closePresentation(); break;
        case 'classroom-edit': {
          const tool = this.presentationTool;
          this.closePresentation();
          if (TOOLS.some((item) => item.id === tool)) {
            s.view = tool;
            this.render();
            this.content.querySelector('[data-workspace-heading]')?.focus({ preventScroll: true });
          }
          break;
        }
        case 'timer-start': this.toggleTimer(); break;
        case 'timer-reset': this.resetTimer(); break;
        case 'timer-preset': this.setDuration(Number(control.dataset.seconds)); break;
        case 'timer-apply': this.applyCustomDuration(); break;
        case 'timer-mode': this.setTimerMode(control.dataset.mode); break;
        case 'apart-add': {
          const pair = [s.apartDraft['apart-first'], s.apartDraft['apart-second']].sort();
          if (pair[0] && pair[1] && pair[0] !== pair[1] && !s.keepApart.some(([a, b]) => a === pair[0] && b === pair[1])) {
            s.keepApart.push(pair);
            s.apartDraft = {};
            this.attendanceChanged();
          }
          this.render();
          break;
        }
        case 'apart-remove':
          s.keepApart.splice(Number(control.dataset.index), 1);
          this.attendanceChanged(); this.render();
          break;
        case 'groups-refresh':
          if (this.liveActivities?.api) void this.liveActivities.refresh('roster');
          break;
        case 'groups-make': this.makeGroups(); break;
        case 'roster-all':
          s.exclusions.clear();
          s.groups.results = []; s.groups.generated = false;
          this.cancelPicker();
          this.render();
          this.announce('Everyone in this class is included in the activity.');
          break;
        case 'picker-pick': this.pickName(false); break;
        case 'picker-pass': this.pickName(true); break;
        case 'picker-reset':
          this.resetPicker(); this.render('picker-pick:');
          this.announce('New round started. All included students are available.');
          break;
        case 'agenda-add': this.addAgendaStep(); break;
        case 'agenda-current':
          if (!s.agenda.steps.some((step) => step.id === control.dataset.id)) return;
          s.agenda.currentId = control.dataset.id;
          this.render();
          this.announce('Current lesson step updated.');
          break;
        case 'agenda-next': {
          const index = s.agenda.steps.findIndex((step) => step.id === s.agenda.currentId);
          if (s.agenda.steps[index + 1]) {
            s.agenda.currentId = s.agenda.steps[index + 1].id;
            this.render();
            this.announce(`Next step: ${s.agenda.steps[index + 1].title || `Step ${index + 2}`}.`);
          }
          break;
        }
        case 'agenda-move': this.moveAgendaStep(control.dataset.id, Number(control.dataset.direction)); break;
        case 'agenda-remove': this.removeAgendaStep(control.dataset.id); break;
        case 'task-template': this.setTaskTemplate(control.dataset.template); break;
        case 'task-check': {
          const index = Number(control.dataset.index);
          if (!Number.isInteger(index) || index < 0) return;
          if (s.tasks.checked.has(index)) s.tasks.checked.delete(index);
          else s.tasks.checked.add(index);
          this.updateTaskPreview();
          this.syncPresentation();
          const scope = this.overlay || this.content;
          [...scope.querySelectorAll('[data-action="task-check"]')].find((node) => Number(node.dataset.index) === index)?.focus({ preventScroll: true });
          this.announce(s.tasks.checked.has(index) ? 'Task step complete.' : 'Task step marked incomplete.');
          break;
        }
        case 'mode-set':
          if (!MODES[control.dataset.mode]) return;
          s.workMode = control.dataset.mode;
          this.render();
          this.announce(`${MODES[s.workMode].title}. ${MODES[s.workMode].text}`);
          break;
        case 'draw-color':
          if (!DRAW_COLORS.some(([, color]) => color === control.dataset.color)) return;
          s.drawing.color = control.dataset.color; s.drawing.eraser = false;
          this.render();
          break;
        case 'draw-eraser': s.drawing.eraser = !s.drawing.eraser; this.render(); break;
        case 'draw-undo':
          if (this.clearedDrawing) {
            s.drawing.strokes = this.clearedDrawing; this.clearedDrawing = null;
          } else s.drawing.strokes.pop();
          this.render();
          this.announce('Last drawing action undone.');
          break;
        case 'draw-clear':
          if (!s.drawing.strokes.length) return;
          this.clearedDrawing = s.drawing.strokes;
          s.drawing.strokes = [];
          this.render();
          this.activeSurface().querySelector('[data-action="draw-undo"]')?.removeAttribute('disabled');
          this.announce('Board cleared. Use Undo stroke to restore it.');
          break;
        case 'score-add': this.addScore(control.dataset.team, Number(control.dataset.delta)); break;
        case 'score-undo': this.undoScore(); break;
        case 'score-reset': this.resetScores(); break;
        case 'score-team-add':
          if (s.score.teams.length >= 6) return;
          this.sequence += 1;
          s.score.teams.push({ id: `new-team-${this.sequence}`, name: `Team ${s.score.teams.length + 1}`, points: 0 });
          this.render(`score-name:new-team-${this.sequence}`);
          break;
        case 'score-team-remove':
          if (s.score.teams.length <= 2) return;
          s.score.teams = s.score.teams.filter((team) => team.id !== control.dataset.team);
          s.score.history = s.score.history.filter((item) => !item.changes.some((change) => change.id === control.dataset.team));
          this.render('score-team-add:');
          break;
        case 'score-celebrate': this.celebrate(); break;
        default: break;
      }
    }

    handleInput(event) {
      const target = event.target;
      if (!target.dataset || this.destroyed) return;
      if (this.overlay && !this.overlay.contains(target)) return;
      if (target.dataset.claField) { this.liveActivities?.edit(target.dataset.claField, target.value); return; }
      const field = target.dataset.field;
      if (field === 'search') {
        this.state.search = target.value.slice(0, 80);
        this.render();
      } else if (field === 'timer-minutes' || field === 'timer-seconds') {
        // Draft duration fields must survive presentation updates without
        // changing the running clock until Set duration is explicitly used.
        this.state.timer.customDraft[field.slice(6)] = target.value.slice(0, 32);
      } else if (field === 'task-title' || field === 'task-body' || field === 'task-early') {
        const key = field.slice(5);
        this.state.tasks[key] = target.value.slice(0, key === 'title' ? 180 : key === 'early' ? 600 : MAX_TEXT);
        if (key === 'body') this.state.tasks.checked.clear();
        this.updateTaskPreview();
        this.syncPresentation();
      } else if (field === 'agenda-title') {
        const step = this.state.agenda.steps.find((item) => item.id === target.dataset.id);
        if (step) step.title = target.value.slice(0, 180);
        this.syncPresentation();
      } else if (field === 'score-name') {
        const team = this.state.score.teams.find((item) => item.id === target.dataset.team);
        if (team) {
          team.name = target.value.slice(0, 70);
          const card = target.closest('.ctk-score-card');
          card.querySelector('[data-delta="1"]')?.setAttribute('aria-label', `Add a point to ${team.name || 'this team'}`);
          card.querySelector('[data-delta="-1"]')?.setAttribute('aria-label', `Subtract a point from ${team.name || 'this team'}`);
        }
      }
    }

    handleChange(event) {
      const target = event.target;
      if (!target.dataset || this.destroyed) return;
      if (this.overlay && !this.overlay.contains(target)) return;
      const s = this.state;
      if (target.dataset.claField) { this.liveActivities?.edit(target.dataset.claField, target.value); return; }
      switch (target.dataset.field) {
        case 'cla-meeting': this.liveActivities?.setMeeting(target.value); break;
        case 'picker-repeat':
          s.noRepeat = target.checked; this.cancelPicker(); this.render(); break;
        case 'picker-unrecorded':
          s.includeUnrecorded = target.checked; this.cancelPicker(); this.render(); break;
        case 'apart-first': case 'apart-second':
          s.apartDraft[target.dataset.field] = target.value; break;
        case 'group-size':
          s.groups.size = Number(target.value);
          this.attendanceChanged(); this.render();
          break;
        case 'class':
          if (target.value && !s.classes.some((item) => item.key === target.value)) return;
          s.selectedClass = target.value;
          this.liveActivities?.syncClass();
          s.keepApart = []; s.apartDraft = {}; s.apartOpen = false; s.includeUnrecorded = false;
          s.exclusions.clear();
          s.groups.results = []; s.groups.generated = false;
          s.notice = '';
          this.resetPicker();
          this.render();
          this.announce(`${this.selectedClassLabel()}. ${this.eligibleStudents().length} students included.`);
          break;
        case 'layout':
          if (!['auto', 'grid', 'list'].includes(target.value)) return;
          s.preferences.layout = target.value;
          this.savePreferences(); this.render();
          break;
        case 'group-mode':
          if (!['teams', 'pairs'].includes(target.value)) return;
          s.groups.mode = target.value;
          s.groups.results = []; s.groups.generated = false;
          s.notice = ''; this.render();
          break;
        case 'group-count': {
          const count = Number(target.value);
          if (!Number.isInteger(count) || count < 1 || count > 30) {
            target.setCustomValidity('Choose between 1 and 30 teams.');
            target.reportValidity();
            return;
          }
          target.setCustomValidity('');
          s.preferences.groupCount = count;
          // Keep the current DOM in place: this change may be a blur immediately
          // before the teacher's click on Make groups.
          this.savePreferences();
          // The hidden editor shares this setting with Classroom View. Update
          // only that field so exiting preserves every other unfinished draft.
          if (this.overlay) {
            const editorCount = this.content.querySelector('[data-field="group-count"]');
            if (editorCount) { editorCount.value = String(count); editorCount.setCustomValidity(''); }
          }
          break;
        }
        case 'roster-include':
          if (!this.classStudents().some((row) => row.id === target.dataset.student)) return;
          if (target.checked) s.exclusions.delete(target.dataset.student);
          else s.exclusions.add(target.dataset.student);
          s.groups.results = []; s.groups.generated = false;
          this.cancelPicker();
          if (s.exclusions.has(s.picker.currentId)) s.picker.currentId = '';
          this.render();
          this.content.querySelector('.ctk-roster')?.setAttribute('open', '');
          this.announce(`${this.eligibleStudents().length} students included in this activity. Attendance has not changed.`);
          break;
        case 'timer-sound':
          s.timer.sound = target.checked;
          if (target.checked) this.ensureAudio();
          else this.stopAudio(false);
          break;
        case 'agenda-minutes': {
          const step = s.agenda.steps.find((item) => item.id === target.dataset.id);
          const minutes = Number(target.value);
          if (!step) return;
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 180) {
            target.setCustomValidity('Choose 0 to 180 minutes.'); target.reportValidity(); return;
          }
          target.setCustomValidity('');
          step.minutes = minutes;
          const total = s.agenda.steps.reduce((sum, item) => sum + item.minutes, 0);
          const summary = this.content.querySelector('[data-agenda-total]');
          if (summary) summary.textContent = `${s.agenda.steps.length} steps${total ? ` · ${total} min` : ''}`;
          this.syncPresentation();
          break;
        }
        default: break;
      }
    }

    timerValue(now) {
      const timer = this.state.timer;
      const timestamp = now || Date.now();
      if (timer.mode === 'stopwatch') return timer.elapsed + (timer.running ? Math.max(0, timestamp - timer.startedAt) : 0);
      return timer.running ? Math.max(0, timer.deadline - timestamp) : timer.remaining;
    }

    timerStatus() {
      const timer = this.state.timer;
      if (timer.running) return timer.mode === 'countdown' ? 'Time to focus' : 'On the clock';
      if (timer.finished) return 'Time’s up · well done';
      if (timer.mode === 'stopwatch') return timer.elapsed ? 'Paused' : 'Ready when you are';
      return timer.remaining < timer.duration * 1000 ? 'Paused' : 'Ready when you are';
    }

    settleTimer(allowAudio) {
      const timer = this.state.timer;
      if (timer.mode !== 'countdown' || !timer.running || Date.now() < timer.deadline) return;
      const lateness = Date.now() - timer.deadline;
      timer.running = false;
      timer.remaining = 0;
      timer.finished = true;
      this.announce('Timer complete. Time’s up.');
      if (allowAudio && this.visible && lateness < 2000 && timer.sound) this.playChime();
    }

    updateTimerDOM() {
      if (this.destroyed) return;
      this.settleTimer(this.visible);
      const timer = this.state.timer;
      const value = this.timerValue();
      this.element.querySelectorAll('[data-timer-value]').forEach((node) => {
        const label = formatTime(value, timer.mode === 'stopwatch');
        if (node.textContent !== label) node.textContent = label;
        node.dataset.longTime = String(label.length > 5);
      });
      this.element.querySelectorAll('[data-timer-ring]').forEach((node) => node.style.setProperty('--ctk-progress', String(timer.mode === 'countdown' ? Math.min(1, value / (timer.duration * 1000)) : 1)));
      this.element.querySelectorAll('[data-timer-status]').forEach((node) => { node.textContent = this.timerStatus(); });
      this.element.querySelectorAll('[data-action="timer-start"]').forEach((node) => { node.textContent = timer.running ? 'Pause' : timer.finished ? 'Restart' : 'Start'; });
      this.element.querySelectorAll('[data-timer-message]').forEach((node) => { node.textContent = timer.message; node.hidden = !timer.message; });
    }

    startTicker() {
      if (this.ticker || this.destroyed || !this.visible) return;
      this.ticker = window.setInterval(() => {
        this.updateTimerDOM();
        this.liveActivities?.tick();
      }, 250);
      this.updateTimerDOM();
    }

    toggleTimer() {
      this.settleTimer(false);
      const timer = this.state.timer;
      const now = Date.now();
      if (timer.running) {
        if (timer.mode === 'countdown') timer.remaining = Math.max(0, timer.deadline - now);
        else timer.elapsed += Math.max(0, now - timer.startedAt);
        timer.running = false;
        this.announce('Timer paused.');
      } else {
        if (timer.mode === 'countdown') {
          if (timer.remaining <= 0) timer.remaining = timer.duration * 1000;
          timer.deadline = now + timer.remaining;
        } else timer.startedAt = now;
        timer.running = true;
        timer.finished = false;
        if (timer.sound) this.ensureAudio();
        this.announce(timer.mode === 'countdown' ? 'Countdown started.' : 'Stopwatch started.');
      }
      timer.message = '';
      this.updateTimerDOM();
    }

    resetTimer() {
      const timer = this.state.timer;
      timer.running = false; timer.finished = false; timer.elapsed = 0;
      timer.remaining = timer.duration * 1000; timer.deadline = 0; timer.startedAt = 0; timer.message = '';
      this.stopAudio(false);
      this.updateTimerDOM();
      this.announce('Timer reset.');
    }

    setTimerMode(mode) {
      if (!['countdown', 'stopwatch'].includes(mode) || mode === this.state.timer.mode) return;
      const timer = this.state.timer;
      if (timer.running) {
        if (timer.mode === 'countdown') timer.remaining = this.timerValue();
        else timer.elapsed = this.timerValue();
      }
      timer.mode = mode; timer.running = false; timer.finished = false; timer.message = '';
      this.render();
      this.announce(mode === 'countdown' ? 'Countdown selected.' : 'Stopwatch selected.');
    }

    setDuration(seconds) {
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10800) return;
      const timer = this.state.timer;
      timer.mode = 'countdown'; timer.duration = seconds; timer.remaining = seconds * 1000;
      timer.running = false; timer.finished = false; timer.deadline = 0; timer.message = '';
      timer.customDraft = { minutes: null, seconds: null };
      this.state.preferences.timerDuration = seconds;
      this.savePreferences();
      this.stopAudio(false);
      this.render();
      this.announce(`Countdown set to ${formatTime(seconds * 1000, false)}.`);
    }

    applyCustomDuration() {
      const minuteField = this.activeSurface().querySelector('[data-field="timer-minutes"]');
      const secondField = this.activeSurface().querySelector('[data-field="timer-seconds"]');
      if (!minuteField || !secondField) return;
      const minutes = Number(minuteField.value);
      const seconds = Number(secondField.value);
      if (!minuteField.value.trim() || !secondField.value.trim() || !Number.isInteger(minutes) || !Number.isInteger(seconds) || minutes < 0 || minutes > 180 || seconds < 0 || seconds > 59 || minutes * 60 + seconds < 1 || minutes * 60 + seconds > 10800) {
        this.state.timer.message = 'Set a duration from 1 second to 180 minutes. Seconds must be between 0 and 59.';
        this.updateTimerDOM(); this.announce(this.state.timer.message); return;
      }
      this.setDuration(minutes * 60 + seconds);
    }

    ensureAudio() {
      if (!this.visible || this.destroyed || !this.state.timer.sound) return;
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) throw new Error('Audio is not supported');
        if (!this.audio || this.audio.state === 'closed') this.audio = new AudioContextClass();
        if (this.audio.state === 'suspended') {
          const audio = this.audio;
          audio.resume().catch(() => {
            if (this.destroyed || this.audio !== audio) return;
            this.state.timer.message = 'Sound is unavailable in this browser. The visual timer will still work.';
            this.updateTimerDOM();
          });
        }
      } catch (_) {
        this.state.timer.sound = false;
        this.state.timer.message = 'Sound is unavailable in this browser. The visual timer will still work.';
        this.element.querySelectorAll('[data-field="timer-sound"]').forEach((node) => { node.checked = false; });
        this.updateTimerDOM();
      }
    }

    playChime() {
      const audio = this.audio;
      if (!audio || audio.state !== 'running' || !this.visible || this.destroyed) return;
      try {
        [660, 880].forEach((frequency, index) => {
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          const start = audio.currentTime + index * 0.18;
          oscillator.type = 'sine'; oscillator.frequency.value = frequency;
          gain.gain.setValueAtTime(0, start);
          gain.gain.linearRampToValueAtTime(0.12, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
          oscillator.connect(gain); gain.connect(audio.destination);
          this.audioNodes.push(oscillator);
          oscillator.onended = () => {
            oscillator.disconnect(); gain.disconnect();
            this.audioNodes = this.audioNodes.filter((node) => node !== oscillator);
          };
          oscillator.start(start); oscillator.stop(start + 0.4);
        });
      } catch (_) { /* A visual completion remains available if audio closes mid-chime. */ }
    }

    stopAudio(close) {
      this.audioNodes.forEach((node) => { try { node.stop(); } catch (_) { /* Already stopped. */ } });
      this.audioNodes = [];
      if (!this.audio) return;
      try {
        if (close) {
          const audio = this.audio;
          this.audio = null;
          audio.close().catch(() => {});
        } else if (this.audio.state === 'running') this.audio.suspend().catch(() => {});
      } catch (_) { this.audio = null; }
    }

    makeGroups() {
      const eligible = this.attendanceEligible('groups');
      if (!eligible.length || this.state.loading) return;
      const groups = this.state.groups;
      const countField = this.activeSurface().querySelector('[data-field="group-count"]');
      if (countField && !countField.checkValidity()) { countField.reportValidity(); return; }
      if (groups.mode === 'pairs' && eligible.length < 2) {
        this.state.notice = 'Include at least two students to make a pair.';
        this.render(); return;
      }
      const size = groups.size || 4;
      const count = groups.mode === 'pairs'
        ? Math.max(1, Math.floor(eligible.length / 2))
        : this.liveActivities?.api
          ? Math.max(Math.ceil(eligible.length / 5), Math.min(Math.round(eligible.length / size), Math.floor(eligible.length / 3)))
          : Math.min(this.state.preferences.groupCount, eligible.length);
      const ids = shuffle(eligible).map((row) => row.id);
      let result = this.liveActivities?.api ? live.balancedGroups(ids, count, this.state.keepApart)
        : Array.from({ length: count }, (_, i) => ids.filter((_, index) => index % count === i));
      if (!result && this.liveActivities?.api && groups.mode === 'teams') {
        const alternatives = [];
        for (let n = Math.ceil(ids.length / 5); n <= Math.floor(ids.length / 3); n++) {
          if (n !== count) alternatives.push(n);
        }
        alternatives.sort((a, b) => Math.abs(ids.length / a - size) - Math.abs(ids.length / b - size));
        for (const n of alternatives) {
          result = live.balancedGroups(ids, n, this.state.keepApart);
          if (result) break;
        }
      }
      if (!result || (this.liveActivities?.api && groups.mode === 'teams' && ids.length < 3)) {
        groups.results = []; groups.generated = false;
        this.state.notice = ids.length < 3 && groups.mode === 'teams'
          ? 'Three present students are needed for a team. Choose pairs if two are present.'
          : 'Could not find balanced groups that meet the keep-apart rules. Adjust the target size or remove a rule.';
        this.render();
        return;
      }
      groups.results = result;
      groups.generated = true;
      this.state.notice = !this.liveActivities?.api && groups.mode === 'teams' && this.state.preferences.groupCount > eligible.length
        ? `Created ${count} ${count === 1 ? 'team' : 'teams'} so no team is empty.` : '';
      this.render();
      this.announce(`${result.length} ${groups.mode === 'pairs' ? 'pairs or small groups' : 'teams'} created for ${eligible.length} students.`);
    }

    cancelPicker() {
      this.pickerGeneration += 1;
      if (this.pickerTimers) this.pickerTimers.forEach((token) => {
        window.clearTimeout(token); this.timeouts.delete(token);
      });
      this.pickerTimers = new Set();
      if (this.state) this.state.picker.busy = false;
    }

    resetPicker() {
      this.cancelPicker();
      this.state.picker = { used: new Set(), passed: new Set(), currentId: '', history: [], busy: false };
    }

    pickName(passCurrent) {
      const picker = this.state.picker;
      const remaining = this.remainingPicker();
      const candidates = passCurrent ? remaining.filter((row) => row.id !== picker.currentId) : remaining;
      if (!candidates.length || picker.busy || this.state.loading || !this.visible) return;
      if (passCurrent && picker.currentId) picker.passed.add(picker.currentId);
      this.cancelPicker();
      const generation = this.pickerGeneration;
      const selected = candidates[Math.floor(Math.random() * candidates.length)];
      picker.busy = true;
      this.render();
      const finish = () => {
        if (this.destroyed || !this.visible || generation !== this.pickerGeneration) return;
        if (!this.remainingPicker().some((row) => row.id === selected.id)) { this.cancelPicker(); this.render(); return; }
        picker.currentId = selected.id;
        picker.used.add(selected.id);
        picker.history.push(selected.id);
        if (picker.history.length > 500) picker.history.shift();
        picker.busy = false;
        this.render(this.remainingPicker().length ? 'picker-pick:' : 'picker-reset:');
        this.announce(`${selected.name} selected. ${this.remainingPicker().length} names remaining this round.`);
      };
      if (!this.motionEnabled()) { finish(); return; }
      [0, 85, 170, 270, 390].forEach((wait, index) => {
        const token = this.delay(() => {
          if (generation !== this.pickerGeneration || !this.visible) return;
          const name = this.activeSurface().querySelector('[data-picker-name]');
          if (name) { name.textContent = candidates[index % candidates.length].name; name.dataset.student = ''; }
        }, wait);
        this.pickerTimers.add(token);
      });
      this.pickerTimers.add(this.delay(finish, 560));
    }

    addAgendaStep() {
      const agenda = this.state.agenda;
      if (agenda.steps.length >= 15) return;
      const id = `step-${++this.sequence}`;
      agenda.steps.push({ id, title: '', minutes: 5 });
      if (!agenda.currentId) agenda.currentId = id;
      this.render(`agenda-title:${id}`);
      this.announce('Lesson step added.');
    }

    moveAgendaStep(id, direction) {
      if (![1, -1].includes(direction)) return;
      const steps = this.state.agenda.steps;
      const from = steps.findIndex((step) => step.id === id);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= steps.length) return;
      [steps[from], steps[to]] = [steps[to], steps[from]];
      this.render();
      this.announce(`Lesson step moved to position ${to + 1}.`);
    }

    removeAgendaStep(id) {
      const agenda = this.state.agenda;
      const index = agenda.steps.findIndex((step) => step.id === id);
      if (index < 0) return;
      agenda.steps.splice(index, 1);
      if (agenda.currentId === id) agenda.currentId = agenda.steps[index]?.id || agenda.steps[index - 1]?.id || '';
      this.render(agenda.steps[index] ? `agenda-title:${agenda.steps[index].id}` : 'agenda-add:');
      this.announce('Lesson step removed.');
    }

    setTaskTemplate(template) {
      if (!['do-now', 'checklist', 'exit'].includes(template)) return;
      const task = this.state.tasks;
      const titles = { 'do-now': 'Do now', checklist: 'Activity steps', exit: 'Before you go' };
      if (!task.title.trim() || Object.values(titles).includes(task.title)) task.title = titles[template];
      if (!task.body.trim() && template === 'exit') task.body = '3 things you learned\n2 connections you made\n1 question you still have';
      task.template = template;
      task.checked.clear();
      this.render();
    }

    updateTaskPreview() {
      const previewNode = this.content.querySelector('[data-task-preview]');
      if (previewNode) previewNode.innerHTML = this.taskPreviewMarkup(false);
    }

    addScore(id, delta) {
      if (![1, -1].includes(delta)) return;
      const score = this.state.score;
      const team = score.teams.find((item) => item.id === id);
      if (!team || team.points + delta < -99 || team.points + delta > 999) return;
      score.history.push({ changes: [{ id, points: team.points }] });
      if (score.history.length > 100) score.history.shift();
      team.points += delta;
      score.celebration = '';
      this.render();
      this.announce(`${team.name || 'Team'}: ${team.points} ${team.points === 1 ? 'point' : 'points'}.`);
    }

    undoScore() {
      const score = this.state.score;
      const last = score.history.pop();
      if (!last) return;
      last.changes.forEach((change) => {
        const team = score.teams.find((item) => item.id === change.id);
        if (team) team.points = change.points;
      });
      score.celebration = '';
      this.render(); this.announce('Last score change undone.');
    }

    resetScores() {
      const score = this.state.score;
      score.history.push({ changes: score.teams.map((team) => ({ id: team.id, points: team.points })) });
      score.teams.forEach((team) => { team.points = 0; });
      score.celebration = '';
      this.render(); this.announce('Scores reset to zero. You can undo this reset.');
    }

    celebrate() {
      const score = this.state.score;
      const maximum = Math.max(...score.teams.map((team) => team.points));
      const leaders = score.teams.filter((team) => team.points === maximum);
      score.celebration = leaders.length === 1
        ? `A big cheer for ${leaders[0].name.trim() || 'your team'}!`
        : 'A big cheer for everyone!';
      this.render();
      this.announce(score.celebration);
      if (this.celebrationTimer) {
        window.clearTimeout(this.celebrationTimer); this.timeouts.delete(this.celebrationTimer);
      }
      this.celebrationTimer = this.delay(() => {
        this.state.score.celebration = '';
        this.element.querySelectorAll('[data-celebration]').forEach((celebration) => {
          celebration.hidden = true; celebration.dataset.active = 'false';
        });
      }, 2800);
    }

    mountCanvas() {
      const surface = this.activeSurface();
      const canvas = surface.querySelector('.ctk-canvas');
      if (!canvas || !canvas.getContext) return;
      const context = canvas.getContext('2d');
      if (!context) return;
      let width = 0;
      let height = 0;
      let activePointer = null;
      let activeStroke = null;
      let resizeFrame = 0;
      let removed = false;
      const drawing = this.state.drawing;
      const paintStroke = (stroke) => {
        if (!stroke.points.length) return;
        context.save();
        context.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over';
        context.strokeStyle = stroke.color;
        context.fillStyle = stroke.color;
        context.lineWidth = stroke.width * Math.min(width, height);
        context.lineCap = 'round'; context.lineJoin = 'round';
        if (stroke.points.length === 1) {
          const point = stroke.points[0];
          context.beginPath(); context.arc(point.x * width, point.y * height, context.lineWidth / 2, 0, Math.PI * 2); context.fill();
        } else {
          context.beginPath();
          context.moveTo(stroke.points[0].x * width, stroke.points[0].y * height);
          stroke.points.slice(1).forEach((point) => context.lineTo(point.x * width, point.y * height));
          context.stroke();
        }
        context.restore();
      };
      const paint = () => {
        context.clearRect(0, 0, width, height);
        drawing.strokes.forEach(paintStroke);
        if (activeStroke) paintStroke(activeStroke);
      };
      const resize = () => {
        if (removed || this.destroyed) return;
        const bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        width = bounds.width; height = bounds.height;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        paint();
      };
      const pointFor = (event) => {
        const bounds = canvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
          y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
        };
      };
      const updateControls = () => {
        const undo = surface.querySelector('[data-action="draw-undo"]');
        const clear = surface.querySelector('[data-action="draw-clear"]');
        if (undo) undo.disabled = !drawing.strokes.length && !this.clearedDrawing;
        if (clear) clear.disabled = !drawing.strokes.length;
      };
      const finish = () => {
        if (activeStroke && activeStroke.points.length) {
          drawing.strokes.push(activeStroke);
          if (drawing.strokes.length > 500) drawing.strokes.shift();
          this.clearedDrawing = null;
        }
        activeStroke = null;
        if (activePointer !== null) {
          try { canvas.releasePointerCapture(activePointer); } catch (_) { /* Pointer may already have ended. */ }
        }
        activePointer = null;
        updateControls();
      };
      const down = (event) => {
        if (event.button !== 0 || activePointer !== null || !this.visible || surface !== this.activeSurface() || !canvas.isConnected) return;
        event.preventDefault();
        if (!width || !height) resize();
        if (!width || !height) return;
        canvas.focus({ preventScroll: true });
        activePointer = event.pointerId;
        activeStroke = {
          color: drawing.color, eraser: drawing.eraser,
          width: (drawing.eraser ? 24 : 3.5) / Math.min(width, height),
          points: [pointFor(event)]
        };
        try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* Drawing also works without pointer capture. */ }
        paint();
      };
      const move = (event) => {
        if (event.pointerId !== activePointer || !activeStroke) return;
        event.preventDefault();
        const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
        (events.length ? events : [event]).forEach((sample) => {
          const point = pointFor(sample);
          const previous = activeStroke.points[activeStroke.points.length - 1];
          if (activeStroke.points.length < 8000 && Math.hypot(point.x - previous.x, point.y - previous.y) > 0.001) activeStroke.points.push(point);
        });
        paint();
      };
      const up = (event) => {
        if (event.pointerId !== activePointer) return;
        finish();
      };
      const keyboard = (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (this.clearedDrawing) { drawing.strokes = this.clearedDrawing; this.clearedDrawing = null; }
          else drawing.strokes.pop();
          paint(); updateControls(); this.announce('Last drawing action undone.');
        }
      };
      canvas.addEventListener('pointerdown', down);
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
      canvas.addEventListener('lostpointercapture', up);
      canvas.addEventListener('keydown', keyboard);
      const resizeHandler = () => {
        window.cancelAnimationFrame(resizeFrame);
        resizeFrame = window.requestAnimationFrame(resize);
      };
      const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resizeHandler) : null;
      if (observer) observer.observe(canvas);
      else window.addEventListener('resize', resizeHandler);
      resize(); updateControls();
      this.canvasCleanup = () => {
        if (removed) return;
        finish(); removed = true;
        canvas.removeEventListener('pointerdown', down);
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        canvas.removeEventListener('pointercancel', up);
        canvas.removeEventListener('lostpointercapture', up);
        canvas.removeEventListener('keydown', keyboard);
        window.cancelAnimationFrame(resizeFrame);
        if (observer) observer.disconnect();
        else window.removeEventListener('resize', resizeHandler);
      };
    }

    presentationModeMarkup() {
      const mode = MODES[this.state.workMode];
      return `<div class="ctk-workmode-stage" data-mode="${this.state.workMode}"><span class="ctk-mode-icon" aria-hidden="true">${mode.icon}</span><div><span class="ctk-eyebrow">OUR WORK MODE</span><h3>${mode.title}</h3><p>${mode.text}</p></div></div>`;
    }

    presentationModeControls() {
      return `<div class="ctk-mode-switch ctk-inline" aria-label="Classroom work mode">${Object.entries(MODES).map(([id, mode]) => button(mode.short, 'mode-set', { className: 'ctk-quiet', data: { mode: id }, pressed: this.state.workMode === id })).join('')}</div>`;
    }

    presentationTimerMarkup() {
      return `${this.timerFaceMarkup(true)}<div class="ctk-actions">${button(this.state.timer.running ? 'Pause' : 'Start', 'timer-start', { className: 'ctk-primary' })}${button('Reset', 'timer-reset', { className: 'ctk-quiet' })}</div>`;
    }

    presentationRosterMessage() {
      if (this.state.loading) return 'Your class list is loading. Other classroom tools are ready to use.';
      if (this.state.error) return 'Your class list could not be loaded. Exit Classroom View and use Refresh to try again.';
      if (!this.state.selectedClass) return 'Choose a class in Edit tool to begin.';
      if (!(this.liveActivities?.api ? this.attendanceEligible(this.presentationTool) : this.eligibleStudents()).length) return 'No participants are included. Choose participants in Edit tool to begin.';
      return '';
    }

    presentationToolMarkup() {
      const s = this.state;
      switch (this.presentationTool) {
        case 'timer':
          return `<section class="ctk-presentation-timer"><div class="ctk-segmented" aria-label="Timer type">${button('Countdown', 'timer-mode', { data: { mode: 'countdown' }, pressed: s.timer.mode === 'countdown' })}${button('Stopwatch', 'timer-mode', { data: { mode: 'stopwatch' }, pressed: s.timer.mode === 'stopwatch' })}</div>${this.presentationTimerMarkup()}${s.timer.mode === 'countdown' ? `<div class="ctk-presets" aria-label="Quick timer durations">${[60, 180, 300, 600, 900].map((seconds) => button(`${seconds / 60} min`, 'timer-preset', { data: { seconds }, pressed: s.timer.duration === seconds })).join('')}</div>` : ''}</section>`;
        case 'groups': {
          const eligible = this.attendanceEligible('groups');
          const message = this.liveActivities?.api ? '' : this.presentationRosterMessage();
          return `<section class="ctk-presentation-groups">${this.groupRegister(eligible.length)}<div class="ctk-presentation-controls"><label class="ctk-field"><span class="ctk-label">Create</span><select class="ctk-select" data-field="group-mode" data-focus="group-mode"><option value="teams"${s.groups.mode === 'teams' ? ' selected' : ''}>Teams</option><option value="pairs"${s.groups.mode === 'pairs' ? ' selected' : ''}>Pairs</option></select></label>${s.groups.mode === 'teams' && this.liveActivities?.api ? this.groupSizeMarkup() : s.groups.mode === 'teams' ? `<label class="ctk-field"><span class="ctk-label">Number of teams</span><input type="number" class="ctk-input" min="1" max="30" step="1" data-field="group-count" data-focus="group-count" value="${s.preferences.groupCount}"></label>` : ''}${button(s.groups.generated ? 'Shuffle again  ↻' : 'Make groups  ↻', 'groups-make', { className: 'ctk-primary', disabled: !eligible.length || s.loading || Boolean(this.groupReadiness(eligible.length)) })}${s.groups.generated ? `<span class="ctk-badge">${s.groups.results.length} groups · ${eligible.length} students</span>` : ''}</div>${message ? `<p class="ctk-notice">${escapeHtml(message)}</p>` : ''}${s.notice ? `<p class="ctk-notice" role="status">${escapeHtml(s.notice)}</p>` : ''}${s.groups.results.length ? `<div class="ctk-group-grid">${s.groups.results.map((ids, index) => `<section class="ctk-group-card" data-accent="${['one', 'two', 'three', 'four'][index % 4]}"><h4>${s.groups.mode === 'pairs' ? (ids.length === 3 ? 'Trio' : 'Pair') : 'Team'} ${index + 1}<span>${ids.length}</span></h4><div class="ctk-name-chips">${ids.map((id) => this.student(id)).filter(Boolean).map((row) => `<span class="ctk-name-chip" data-student="${escapeHtml(row.id)}">${escapeHtml(row.name)}</span>`).join('')}</div></section>`).join('')}</div>` : `<div class="ctk-empty"><div class="ctk-empty-art" aria-hidden="true">↔</div><strong>Your teams will appear here</strong><p>${message ? 'Your groups will appear here.' : 'Choose teams or pairs, then make your groups.'}</p></div>`}</section>`;
        }
        case 'picker': {
          const picker = s.picker;
          const current = this.student(picker.currentId);
          const remaining = this.remainingPicker();
          const total = this.attendanceEligible('picker').length;
          const message = this.presentationRosterMessage();
          return `<section class="ctk-picker-stage"><span class="ctk-eyebrow">EVERYONE GETS A TURN</span><div class="ctk-picker-card" data-busy="${picker.busy}">${this.pickerMark()}<strong class="ctk-picker-name" data-picker-name data-student="${escapeHtml(current ? current.id : '')}">${escapeHtml(current ? current.name : remaining.length ? 'Who’s next?' : total ? 'Everyone had a turn!' : 'Ready when you are.')}</strong><span class="ctk-picker-count" data-picker-count>${remaining.length} of ${total} names remaining</span></div><div class="ctk-actions">${button(this.liveActivities?.api ? 'Spin the wheel' : current ? 'Pick next name  ↻' : 'Pick a name  ↻', 'picker-pick', { className: 'ctk-primary', disabled: !remaining.length || picker.busy || s.loading })}${button('Pass & pick next', 'picker-pass', { className: 'ctk-quiet', disabled: !current || !remaining.some((row) => row.id !== current.id) || picker.busy })}${button('Start a new round', 'picker-reset', { className: 'ctk-quiet', disabled: !picker.used.size && !picker.busy })}</div>${message ? `<p class="ctk-notice">${escapeHtml(message)}</p>` : total && !remaining.length ? '<p class="ctk-notice">Round complete. Start a new round when you are ready to include everyone again.</p>' : ''}</section>`;
        }
        case 'agenda': {
          const agenda = s.agenda;
          return `<section class="ctk-presentation-agenda">${agenda.steps.length ? `<ol class="ctk-agenda-display-list">${agenda.steps.map((step, index) => `<li class="ctk-agenda-display-step" data-current="${agenda.currentId === step.id}"><button type="button" class="ctk-step-number" data-action="agenda-current" data-id="${step.id}" data-focus="agenda-current:${step.id}" aria-pressed="${agenda.currentId === step.id}" aria-label="Set step ${index + 1} as current">${index + 1}</button><div><h3>${escapeHtml(step.title || `Step ${index + 1}`)}</h3>${step.minutes ? `<small>${step.minutes} min</small>` : ''}</div>${agenda.currentId === step.id ? '<span class="ctk-current-label">Now</span>' : ''}</li>`).join('')}</ol><div class="ctk-actions">${button('Next step →', 'agenda-next', { className: 'ctk-primary', disabled: agenda.currentId === agenda.steps[agenda.steps.length - 1].id })}</div>` : `<div class="ctk-empty"><div class="ctk-empty-art" aria-hidden="true">1 → 2 → 3</div><strong>Your lesson, at a glance.</strong><p>Add your lesson steps in Edit tool, then show them here.</p>${button('Edit lesson agenda', 'classroom-edit', { className: 'ctk-primary', focus: 'classroom-edit:agenda-empty' })}</div>`}</section>`;
        }
        case 'mode':
          return `<section class="ctk-presentation-mode">${this.presentationModeMarkup()}${this.presentationModeControls()}</section>`;
        case 'draw':
          return this.drawMarkup();
        case 'score': {
          const score = s.score;
          return `<section class="ctk-presentation-score"><div class="ctk-score-grid">${score.teams.map((team, index) => `<section class="ctk-score-card" data-accent="${['one', 'two', 'three', 'four'][index % 4]}"><h3 class="ctk-team-name">${escapeHtml(team.name || `Team ${index + 1}`)}</h3><strong class="ctk-score-value" data-score="${team.id}">${team.points}</strong><div class="ctk-score-controls">${button('−', 'score-add', { className: 'ctk-score-minus', data: { team: team.id, delta: -1 }, label: `Subtract a point from ${team.name || `Team ${index + 1}`}` })}${button('+', 'score-add', { className: 'ctk-score-plus', data: { team: team.id, delta: 1 }, label: `Add a point to ${team.name || `Team ${index + 1}`}` })}</div></section>`).join('')}</div><div class="ctk-actions">${button('Celebrate  ✦', 'score-celebrate', { className: 'ctk-primary' })}${button('Undo last point', 'score-undo', { className: 'ctk-quiet', disabled: !score.history.length })}${button('Reset points', 'score-reset', { className: 'ctk-quiet', disabled: !score.teams.some((team) => team.points !== 0) })}</div><div class="ctk-celebration" data-celebration data-active="${!!score.celebration}"${!score.celebration ? ' hidden' : ''}><strong>${escapeHtml(score.celebration)}</strong><div class="ctk-confetti" aria-hidden="true">${Array.from({ length: 12 }, (_, index) => `<i style="--ctk-confetti-index:${index}"></i>`).join('')}</div></div></section>`;
        }
        case 'tasks': return this.taskPreviewMarkup(true);
        case 'tally': return this.liveActivities.tallyMarkup(true);
        default: return this.liveActivities?.markup(this.presentationTool, true) || '';
      }
    }

    openPresentation() {
      if (this.overlay || this.destroyed || !this.visible) return;
      const wasPicking = this.state.picker.busy;
      this.cancelPicker();
      const wasReviewing = this.liveActivities?.reviewOpen;
      this.liveActivities?.resetPrivateReview();
      if (wasPicking || wasReviewing) this.render();
      if (this.canvasCleanup) { this.canvasCleanup(); this.canvasCleanup = null; }
      this.presentationFocus = document.activeElement;
      this.presentationTool = TOOLS.some((tool) => tool.id === this.state.view) ? this.state.view : 'tasks';
      // iPadOS native fullscreen reserves a downward swipe for exiting. Drawing
      // and scrolling must not dismiss the classroom, so use the browser's modal
      // top layer (a viewport-sized focus view) on Apple touch devices instead.
      const nav = window.navigator || {};
      const appleTouch = /iPad|iPhone|iPod/i.test(nav.userAgent || '') ||
        (/Mac/i.test(`${nav.platform || ''} ${nav.userAgent || ''}`) && Number(nav.maxTouchPoints) > 1);
      const dialog = appleTouch ? document.createElement('dialog') : null;
      const overlay = dialog && typeof dialog.showModal === 'function' ? dialog : document.createElement('section');
      if (overlay === dialog) {
        Object.assign(overlay.style, { margin: '0', border: '0', maxWidth: 'none', maxHeight: 'none' });
        overlay.addEventListener('cancel', (event) => {
          event.preventDefault();
          if (this.overlay === overlay) this.closePresentation();
        });
      }
      overlay.className = 'ctk-classroom';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'ctk-classroom-title');
      overlay.tabIndex = -1;
      overlay.dataset.presentationMode = 'focus';
      overlay.innerHTML = `<header class="ctk-classroom-top"><div class="ctk-classroom-heading"><span class="ctk-eyebrow">CLASSROOM VIEW · FOCUS</span><h2 id="ctk-classroom-title"></h2><p class="ctk-classroom-context ctk-muted ctk-small"></p></div><div class="ctk-inline ctk-classroom-header-actions"><span class="ctk-sr-only" aria-live="polite" data-classroom-status>Esc or Exit to close</span>${button('Edit tool', 'classroom-edit', { className: 'ctk-quiet' })}${button('Exit  ×', 'classroom-exit', { className: 'ctk-quiet', label: 'Exit Classroom View' })}</div></header><div class="ctk-classroom-grid"><section class="ctk-classroom-primary" data-classroom-primary data-focus="classroom-primary" tabindex="0"></section></div>`;
      this.overlay = overlay;
      this.content.inert = true;
      this.content.setAttribute('aria-hidden', 'true');
      this.element.appendChild(overlay);
      if (overlay === dialog) {
        try { overlay.showModal(); } catch (_) {
          // Older or restricted browsers still get the existing fixed focus view.
          overlay.setAttribute('open', '');
        }
      }
      this.syncPresentation();
      overlay.querySelector('[data-action="classroom-exit"]').focus({ preventScroll: true });
      if (!appleTouch && typeof overlay.requestFullscreen === 'function') {
        try {
          const request = overlay.requestFullscreen();
          if (request && typeof request.then === 'function') request.then(() => {
            if (!this.destroyed && this.overlay === overlay) this.fullscreenOwned = document.fullscreenElement === overlay;
          }).catch(() => {
            if (!this.destroyed && this.overlay === overlay) overlay.querySelector('[data-classroom-status]').textContent = 'Presentation view · Exit to close';
          });
        } catch (_) {
          overlay.querySelector('[data-classroom-status]').textContent = 'Presentation view · Exit to close';
        }
      }
      this.announce(`${TOOLS.find((tool) => tool.id === this.presentationTool).title} opened in Focus Mode. Exit to choose another tool.`);
    }

    syncPresentation() {
      if (!this.overlay) return;
      const saved = this.captureFocus();
      if (this.canvasCleanup) { this.canvasCleanup(); this.canvasCleanup = null; }
      const tool = TOOLS.find((item) => item.id === this.presentationTool) || TOOLS.find((item) => item.id === 'tasks');
      this.presentationTool = tool.id;
      this.overlay.dataset.presentationTool = tool.id;
      this.overlay.dataset.accent = tool.accent;
      this.overlay.querySelector('#ctk-classroom-title').textContent = tool.title;
      this.overlay.querySelector('.ctk-classroom-context').textContent = this.state.selectedClass
        ? this.selectedClassLabel() : 'Focused classroom display';
      const primary = this.overlay.querySelector('[data-classroom-primary]');
      primary.className = `ctk-classroom-primary${tool.id === 'tasks' ? ' ctk-classroom-task ctk-task-preview' : ''}`;
      primary.toggleAttribute('data-classroom-task', tool.id === 'tasks');
      primary.setAttribute('aria-label', `${tool.title} classroom activity`);
      primary.innerHTML = this.presentationToolMarkup();
      if (tool.id === 'draw' && this.visible) this.mountCanvas();
      this.updateTimerDOM();
      this.restoreFocus(saved);
    }

    closePresentation() {
      if (!this.overlay) return;
      const overlay = this.overlay;
      const focusKey = this.presentationFocus?.dataset?.focus;
      this.cancelPicker();
      if (this.canvasCleanup) { this.canvasCleanup(); this.canvasCleanup = null; }
      this.overlay = null;
      this.presentationTool = null;
      this.fullscreenOwned = false;
      if (document.fullscreenElement === overlay && document.exitFullscreen) {
        try { const result = document.exitFullscreen(); if (result && result.catch) result.catch(() => {}); } catch (_) { /* Browser already left fullscreen. */ }
      }
      if (overlay.open && typeof overlay.close === 'function') overlay.close();
      overlay.remove();
      this.content.inert = false;
      this.content.removeAttribute('aria-hidden');
      if (!this.destroyed && this.visible) {
        // A shuffle may have been interrupted while opening or leaving Focus Mode. Always
        // reconcile the editor so its old busy controls cannot survive exit.
        this.render(focusKey);
        const launcher = focusKey && [...this.content.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === focusKey && !node.disabled);
        (launcher || this.content.querySelector('[data-action="classroom"]'))?.focus({ preventScroll: true });
      }
      this.presentationFocus = null;
    }

    handleFullscreenChange() {
      if (this.overlay && this.fullscreenOwned && document.fullscreenElement !== this.overlay) this.closePresentation();
    }

    handleKeyDown(event) {
      if (!this.overlay || this.destroyed) return;
      if (event.key === 'Escape') {
        event.preventDefault(); this.closePresentation(); return;
      }
      if (event.key !== 'Tab') return;
      const controls = [...this.overlay.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter((node) => !node.hidden && node.getClientRects().length);
      if (!controls.length) { event.preventDefault(); this.overlay.focus(); return; }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !this.overlay.contains(active))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (active === last || !this.overlay.contains(active))) { event.preventDefault(); first.focus(); }
    }

    setVisible(visible) {
      if (this.destroyed) return;
      const next = !!visible;
      if (next === this.visible) return;
      if (!next) {
        this.liveActivities?.resetPrivateReview();
        this.visible = false;
        this.closePresentation();
        this.cancelPicker();
        if (this.ticker) window.clearInterval(this.ticker);
        this.ticker = null;
        this.stopAudio(false);
        if (this.canvasCleanup) this.canvasCleanup();
        this.canvasCleanup = null;
        this.state.score.celebration = '';
        if (this.celebrationTimer) {
          window.clearTimeout(this.celebrationTimer); this.timeouts.delete(this.celebrationTimer);
          this.celebrationTimer = null;
        }
      } else {
        // Settle hidden deadlines before resuming, so returning never triggers a late sound.
        this.settleTimer(false);
        this.visible = true;
        this.render();
        this.startTicker();
        if (this.state.timer.sound && this.state.timer.running) this.ensureAudio();
      }
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      window.AttendigoQuickPlayStaging?.resetPrivate?.();
      this.liveActivities?.resetPrivateReview();
      this.visible = false;
      this.closePresentation();
      this.cancelPicker();
      if (this.ticker) window.clearInterval(this.ticker);
      this.ticker = null;
      this.timeouts.forEach((token) => window.clearTimeout(token));
      this.timeouts.clear();
      if (this.canvasCleanup) this.canvasCleanup();
      this.canvasCleanup = null;
      this.stopAudio(true);
      this.element.removeEventListener('click', this.onClick);
      this.element.removeEventListener('input', this.onInput);
      this.element.removeEventListener('change', this.onChange);
      document.removeEventListener('keydown', this.onKeyDown);
      document.removeEventListener('fullscreenchange', this.onFullscreenChange);
      if (this.motionQuery) {
        if (this.motionQuery.removeEventListener) this.motionQuery.removeEventListener('change', this.onMotionChange);
        else if (this.motionQuery.removeListener) this.motionQuery.removeListener(this.onMotionChange);
      }
      this.element.replaceChildren();
      this.element.classList.remove('ctk-shell');
      delete this.element.dataset.layout;
      delete this.element.dataset.motion;
      delete this.element.dataset.tool;
      this.state = null;
      this.clearedDrawing = null;
      this.content = null;
      this.live = null;
      this.identity = '';
    }
  }

  window.AttendigoClassroomToolkit = Object.freeze({
    mount(options) {
      const context = options || {};
      const identity = identityFor(context.user);
      if (!context.element || context.element.nodeType !== 1 || !identity) {
        if (instance) { instance.destroy(); instance = null; }
        return false;
      }
      if (instance && instance.identity === identity && instance.element === context.element) {
        instance.updateContext(context);
        return true;
      }
      if (instance) instance.destroy();
      instance = new Toolkit(context, identity);
      return true;
    },
    updateContext(options) {
      if (!instance) return false;
      const context = options || {};
      if (Object.prototype.hasOwnProperty.call(context, 'user')) {
        const identity = identityFor(context.user);
        if (!identity) { instance.destroy(); instance = null; return false; }
        if (identity !== instance.identity) {
          const element = instance.element;
          const visible = instance.visible;
          instance.destroy();
          instance = new Toolkit({ ...context, element, students: context.students || [] }, identity);
          instance.setVisible(visible);
          return true;
        }
      }
      instance.updateContext(context);
      return true;
    },
    getSelectedClass() {
      if (!instance || instance.destroyed || !instance.state?.selectedClass || instance.state.offline) return null;
      const [grade, section] = JSON.parse(instance.state.selectedClass);
      return grade && section ? { grade, section, label: instance.selectedClassLabel() } : null;
    },
    getAvailableClasses() {
      if (!instance || instance.destroyed || instance.state.offline) return [];
      return instance.state.classes.map(({key,label,count}) => ({key,label,count}));
    },
    selectClass(key) { return Boolean(instance && !instance.destroyed && instance.setActiveClass(key)); },
    setVisible(visible) { if (instance) instance.setVisible(visible); },
    destroy() { if (instance) { instance.destroy(); instance = null; } }
  });
})();
