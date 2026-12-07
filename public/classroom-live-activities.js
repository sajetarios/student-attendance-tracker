(() => {
  'use strict';

  const titles = {
    pulse: 'Quick Multiple-Choice Pulse', parking: 'Question Parking Lot',
    flash: '2-Minute Flash Review', brain: 'Brain Break', cloud: 'Word Cloud',
    confidence: 'Confidence Poll'
  };
  const descriptions = {
    pulse: 'Ask one A/B/C/D question and reveal the class results.',
    parking: 'Collect anonymous questions to revisit with the class.',
    flash: 'Run a two-minute round of true/false or short-answer questions.',
    brain: 'Give the class a short stretch, breathing exercise, or screen break.',
    cloud: 'Share student ideas safely after private teacher review, or opt into live display.',
    confidence: 'Find out who needs more help before moving on.'
  };
  const teacherPath = '/api/teacher/classroom-toolkit';
  const studentPath = '/api/student/live-activities';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const id = () => window.crypto.randomUUID();
  const secondsLeft = (endsAt) => Math.max(0, Math.ceil((Date.parse(endsAt) - Date.now()) / 1000));
  const timer = (endsAt) => `<strong class="cla-clock" data-cla-clock="${esc(endsAt)}" role="timer">${secondsLeft(endsAt)} s</strong>`;
  const controls = (title, action, attrs = '', primary = false) => `<button type="button" class="ctk-button ${primary ? 'ctk-primary' : 'ctk-quiet'}" data-action="cla-${action}" ${attrs}>${esc(title)}</button>`;
  const input = (label, key, value = '', maxlength = 240) => `<label class="ctk-field"><span class="ctk-label">${esc(label)}</span><input class="ctk-input" type="text" data-cla-field="${key}" data-focus="cla:${key}" value="${esc(value)}" maxlength="${maxlength}"></label>`;
  const defaults = {
    parking: 'What would you like us to revisit?',
    confidence: 'How confident are you with today’s topic?'
  };
  const choices = ['A', 'B', 'C', 'D'];
  let studentCleanup = null;

  function bars(activity) {
    const counts = activity.counts || [];
    const total = counts.reduce((sum, count) => sum + count, 0);
    return `<ul class="cla-bars">${activity.choices.map((choice, i) => {
      const percent = total ? Math.round(100 * counts[i] / total) : 0;
      return `<li><span>${activity.kind === 'pulse' ? choices[i] + '. ' : ''}${esc(choice)}</span><strong>${counts[i] || 0}</strong><progress max="100" value="${percent}" aria-label="${esc(choice)} response percentage"></progress></li>`;
    }).join('')}</ul>`;
  }

  function cloud(responses, autoDisplay = false) {
    const words = new Map();
    for (const { answer, approved } of responses) {
      if (!approved) continue;
      const key = answer.toLocaleLowerCase().replace(/\s+/g, ' ');
      if (!words.has(key)) words.set(key, { answer, count: 0 });
      words.get(key).count += 1;
    }
    const ordered = [...words.values()].sort((a, b) => b.count - a.count || a.answer.localeCompare(b.answer)).slice(0, 60);
    const max = ordered[0]?.count || 1;
    return ordered.length
      ? `<ul class="cla-cloud" aria-label="Approved words">${ordered.map(({ answer, count }) =>
        `<li style="--cla-word-size:${(1 + 2 * count / max).toFixed(2)}rem"><span>${esc(answer)}</span><small aria-label="${count} responses">${count}</small></li>`).join('')}</ul>`
      : `<p class="cla-live-empty">${autoDisplay ? 'Listening for student ideas… Words will appear automatically.' : 'Waiting for teacher-approved words…'}</p>`;
  }

  const actions = { pulse: 'Vote now', confidence: 'Share confidence', cloud: 'Add a word', parking: 'Pin a question', brain: 'View break', flash: 'Join review' };
  const icons = { pulse: '▥', confidence: '◔', cloud: '☁', parking: '?', brain: '☀', flash: 'ϟ' };

  function questionBoard(questions, teacher = false) {
    function column(label, notes, empty) {
      const collapsible = label === 'Answered' && !teacher && window.matchMedia('(max-width:600px)').matches;
      const heading = `${label} <small>${notes.length}</small>`;
      return `<section>${collapsible ? `<details><summary>${heading}</summary>` : `<h4>${heading}</h4>`}${notes.map((note) => {
        const attrs = `data-kind="parking" data-response="${esc(note.id)}"`;
        return `<article class="cla-note"><p>${esc(note.answer)}</p>${teacher ? `<div class="ctk-inline">
          ${controls(note.approved ? 'Hide' : 'Publish', note.approved ? 'hide' : 'approve', attrs)}
          ${note.approved && !note.answered ? controls('Discuss now', 'discuss', attrs) : ''}
          ${!note.answered ? controls('Mark answered', 'answered', attrs) : ''}</div>` : ''}</article>`;
      }).join('') || `<p>${empty}</p>`}${collapsible ? '</details>' : ''}</section>`;
    }
    return `<div class="cla-board">${teacher && questions.some(q => !q.approved) ? column('For review', questions.filter(q => !q.approved), '') : ''}
      ${column('Up next', questions.filter(q => (!teacher || q.approved) && !q.answered), 'Published questions will appear here.')}
      ${column('Answered', questions.filter(q => (!teacher || q.approved) && q.answered), 'Questions move here after discussion.')}</div>`;
  }

  function responseRows(activity, projected) {
    const responses = (activity.responses || []).filter(response => response.approved);
    if (activity.kind === 'parking') return questionBoard(responses, !projected);
    if (projected && activity.kind === 'cloud') return cloud(responses, activity.displayMode === 'live');
    const visible = projected ? responses.filter((response) => response.approved) : responses;
    if (!visible.length) return '<p class="ctk-muted">No questions or words to display yet.</p>';
    return `<ul class="cla-response-list">${visible.map(({ id: responseId, answer, approved, answered }) => {
      const attrs = `data-kind="${activity.kind}" data-response="${esc(responseId)}"`;
      return `<li><span>${esc(answer)}${answered ? ' <small>Answered</small>' : ''}</span>
        ${projected ? '' : `<div class="ctk-inline">${controls(approved ? 'Hide' : 'Show', approved ? 'hide' : 'approve', attrs)}${activity.kind === 'parking' && !answered ? controls('Mark answered', 'answered', attrs) : ''}</div>`}</li>`;
    }).join('')}</ul>`;
  }

  function resultMarkup(activity, projected) {
    if (activity.kind === 'brain') return activity.open ? timer(activity.endsAt) : '<p>Break complete.</p>';
    if (['parking', 'cloud'].includes(activity.kind)) return responseRows(activity, projected);
    if (activity.kind === 'flash') {
      const reveal = activity.revealed ? `<p class="cla-reveal"><strong>Answer</strong> ${esc(activity.answer)}</p>` : '';
      const breakdown = activity.revealed && activity.choices ? bars(activity) : '';
      if (projected || !activity.revealed || activity.choices) return reveal + breakdown;
      const responses = activity.responses || [];
      const correct = responses.filter(({ answer }) => answer.toLocaleLowerCase() === activity.answer.toLocaleLowerCase()).length;
      return reveal + `<p>${correct} of ${responses.length} matched the answer</p>`;
    }
    if (activity.revealed || !activity.open) return bars(activity);
    if (activity.liveResults) return `<div class="cla-live-poll"><p class="cla-live-note">Live results · Updates automatically as students respond</p>${bars(activity)}</div>`;
    return '<p class="cla-live-empty">Votes are arriving. Results are hidden until you turn on Live results or close the poll.</p>';
  }

  class TeacherActivities {
    constructor(host, api) {
      this.host = host;
      this.api = api;
      this.activities = [];
      this.drafts = {};
      this.classKey = '';
      this.meeting = '';
      this.roster = null;
      this.waiting = false;
      this.requests = {};
      this.nextRosterRefresh = 0;
      this.nextActivityRefresh = 0;
      this.attendance = new Map();
      this.error = '';
      this.reviewOpen = false;
      this.reviewActivityId = '';
      this.privateResponses = null;
    }

    get tool() { return this.host.presentationTool || this.host.state.view; }

    get keys() {
      const [grade, section] = JSON.parse(this.classKey || '[]');
      return { grade, section };
    }

    syncClass() {
      const key = this.host.state.selectedClass;
      if (this.classKey === key) return;
      this.classKey = key;
      this.meeting = '';
      this.roster = null;
      this.activities = [];
      this.drafts = {};
      this.requests = {};
      this.error = '';
      this.reviewOpen = false;
      this.reviewActivityId = '';
      this.privateResponses = null;
      this.tallyIntent = null;
      this.nextRosterRefresh = 0;
      this.nextActivityRefresh = 0;
      this.attendance = new Map();
    }

    current(kind) { return this.activities.find((activity) => activity.kind === kind); }

    reviewTarget() {
      if (!this.reviewOpen || this.host.overlay || this.host.presentationTool || this.host.state.offline) return '';
      const current = this.current(this.host.state.view);
      return current && ['cloud', 'parking'].includes(current.kind) && current.id === this.reviewActivityId ? current.id : '';
    }

    resetPrivateReview() {
      if (this.reviewOpen || this.privateResponses !== null) {
        this.reviewOpen = false;
        this.reviewActivityId = '';
        this.privateResponses = null;
        // Discard any in-flight private response after changing class, tool or presentation.
        delete this.requests.activities;
      }
    }

    hydrate(path, data) {
      return this.api(teacherPath + path, data ? { method: 'POST', body: JSON.stringify(data) } : undefined);
    }

    tick() {
      if (!this.host.visible || this.host.destroyed) return;
      this.host.activeSurface().querySelectorAll('[data-cla-clock]').forEach((node) => {
        node.textContent = secondsLeft(node.dataset.claClock) + ' s';
      });
      if (this.reviewOpen && !this.reviewTarget()) this.resetPrivateReview();
      if (this.host.state.offline || document.hidden || !this.classKey || !this.api) return;
      if (Object.hasOwn(titles, this.tool) && Date.now() >= this.nextActivityRefresh) {
        this.nextActivityRefresh = Date.now() + 2000;
        void this.refresh('activities');
      }
      if (['picker', 'groups', 'tally'].includes(this.tool) && Date.now() >= this.nextRosterRefresh) {
        this.nextRosterRefresh = Date.now() + 12000;
        void this.refresh('roster');
      }
    }

    async refresh(resource) {
      if (!this.classKey || !this.api || this.host.state.offline || this.requests[resource]) return;
      const key = this.classKey;
      const meeting = this.meeting;
      const reviewActivity = resource === 'activities' ? this.reviewTarget() : '';
      const marker = {};
      this.requests[resource] = marker;
      let changed = false;
      try {
        const query = new URLSearchParams({ ...this.keys, ...(resource === 'roster' ? { meeting } : {}),
          ...(reviewActivity ? { reviewActivity } : {}) });
        const data = await this.hydrate('/' + resource + '?' + query);
        if (this.host.destroyed || this.classKey !== key || this.requests[resource] !== marker) return;
        if (resource === 'roster') {
          if (this.meeting !== meeting) return;
          changed = JSON.stringify(data) !== JSON.stringify(this.roster);
          const old = this.roster ? JSON.stringify(this.roster.rows.map((row) => [row.studentId, row.attendance])) : '';
          const next = JSON.stringify(data.rows.map((row) => [row.studentId, row.attendance]));
          this.roster = data;
          this.meeting = data.meeting || '';
          this.attendance = new Map(data.rows.map((row) => [row.studentId, row.attendance]));
          if (old !== next) this.host.attendanceChanged();
        } else {
          const next = data.activities.map(activity => ['cloud', 'parking'].includes(activity.kind)
            ? { ...activity, responses: (activity.responses || []).filter(response => response.approved) }
            : activity);
          const privateActivity = reviewActivity && reviewActivity === this.reviewTarget()
            ? data.activities.find(activity => activity.id === reviewActivity) : null;
          const privateResponses = privateActivity ? (privateActivity.responses || []).filter(response => !response.approved) : null;
          changed = JSON.stringify(next) !== JSON.stringify(this.activities) ||
            JSON.stringify(privateResponses) !== JSON.stringify(this.privateResponses);
          this.activities = next;
          this.privateResponses = privateResponses;
          if (this.reviewOpen && !this.reviewTarget()) this.resetPrivateReview();
        }
        if (this.error && this.error === this.loadError) {
          changed = true;
          this.error = '';
        }
        this.loadError = '';
      } catch (error) {
        if (this.classKey !== key || this.requests[resource] !== marker) return;
        changed = this.error !== error.message;
        this.loadError = this.error = error.message;
      } finally {
        if (this.requests[resource] === marker) delete this.requests[resource];
        if (changed && !this.host.destroyed && this.classKey === key && this.host.visible &&
          (resource === 'activities' ? Object.hasOwn(titles, this.tool) : ['picker','groups','tally'].includes(this.tool))) this.host.render();
      }
    }

    meetingMarkup() {
      if (!this.api) return '';
      if (!this.classKey) return '<p class="ctk-muted">Choose a class first.</p>';
      if (this.host.state.offline) return '<p class="ctk-muted">Reconnect to read current class attendance and save participation.</p>';
      if (this.error && !this.roster) return `<p class="ctk-notice" role="status">${esc(this.error)}</p>`;
      if (!this.roster) return '<p class="ctk-muted">Loading current attendance…</p>';
      if (!this.roster.meetings.length) return '<p class="ctk-muted">No assigned class meeting is available.</p>';
      return `<label class="ctk-field"><span class="ctk-label">Class meeting</span><select class="ctk-select" data-field="cla-meeting" data-focus="cla:meeting">
        <option value="" disabled${!this.meeting ? ' selected' : ''}>Choose a meeting</option>
        ${this.roster.meetings.map(({ id: meeting, label }) => `<option value="${esc(meeting)}"${this.meeting === meeting ? ' selected' : ''}>${esc(label)}</option>`).join('')}
      </select></label>`;
    }

    setMeeting(value) {
      if (!this.roster?.meetings.some(({ id: meeting }) => meeting === value) || value === this.meeting) return;
      this.meeting = value;
      this.roster = null;
      this.attendance = new Map();
      this.tallyIntent = null;
      delete this.requests.roster;
      this.host.attendanceChanged();
      this.host.resetPicker();
      this.host.render();
      void this.refresh('roster');
    }

    draft(kind) {
      return this.drafts[kind] ||= { prompt: defaults[kind] || '', responseLimit: '3', displayMode: 'review', liveResultsMode: 'live', exercise: 'stretch', seconds: '60', items: [{ mode: 'boolean', prompt: '', answer: 'True' }] };
    }

    edit(field, value) {
      const draft = this.draft(this.tool);
      if (!field.startsWith('flash:')) { draft[field] = value; return; }
      const [, index, key] = field.split(':');
      const item = draft.items[index];
      item[key] = value;
      if (key === 'mode') {
        item.answer = value === 'boolean' ? 'True' : '';
        this.host.render();
      }
    }

    editor(kind) {
      const draft = this.draft(kind);
      if (kind === 'brain') return `<label class="ctk-field"><span class="ctk-label">Activity</span><select class="ctk-select" data-cla-field="exercise" data-focus="cla:exercise">
        ${[['stretch','Gentle stretch'],['breathe','Slow breathing'],['reset','Look away from the screen']].map(([value,label]) => `<option value="${value}"${draft.exercise === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
        <label class="ctk-field"><span class="ctk-label">Duration</span><select class="ctk-select" data-cla-field="seconds" data-focus="cla:seconds">${[30,60,90,120].map((value) => `<option value="${value}"${Number(draft.seconds) === value ? ' selected' : ''}>${value} seconds</option>`).join('')}</select></label>`;
      if (kind === 'flash') return `${draft.items.map((item, index) => {
        const key = 'flash:' + index + ':';
        return `<fieldset class="cla-review-item"><legend>Question ${index + 1}</legend>
          ${input('Prompt', key + 'prompt', item.prompt)}
          <label class="ctk-field"><span class="ctk-label">Answer type</span><select class="ctk-select" data-cla-field="${key}mode" data-focus="cla:${key}mode">
            <option value="boolean"${item.mode === 'boolean' ? ' selected' : ''}>True / False</option><option value="short"${item.mode === 'short' ? ' selected' : ''}>Short answer</option></select></label>
          ${item.mode === 'boolean' ? `<label class="ctk-field"><span class="ctk-label">Correct answer</span><select class="ctk-select" data-cla-field="${key}answer" data-focus="cla:${key}answer">
            ${['True', 'False'].map((value) => `<option${item.answer === value ? ' selected' : ''}>${value}</option>`).join('')}</select></label>`
            : input('Correct answer', key + 'answer', item.answer, 100)}
          ${draft.items.length > 1 ? controls('Remove question', 'draft-remove', `data-index="${index}"`) : ''}</fieldset>`;
      }).join('')}${draft.items.length < 10 ? controls('Add another question', 'draft-add') : ''}`;
      return input('Prompt', 'prompt', draft.prompt)
        + (kind === 'cloud' ? `<label class="ctk-field"><span class="ctk-label">Responses per student</span>
          <select class="ctk-select" data-cla-field="responseLimit" data-focus="cla:responseLimit">
            ${[['1', '1 response'], ['3', 'Up to 3 responses (recommended)'], ['5', 'Up to 5 responses'], ['unlimited', 'Unlimited responses']].map(([value, label]) =>
              `<option value="${value}"${draft.responseLimit === value ? ' selected' : ''}>${label}</option>`).join('')}
          </select><small class="ctk-muted">One word or short phrase per submission. Repeated words from the same student are blocked.</small></label>
          <label class="ctk-field"><span class="ctk-label">How words appear in Classroom View</span>
          <select class="ctk-select" data-cla-field="displayMode" data-focus="cla:displayMode">
            <option value="review"${draft.displayMode === 'review' ? ' selected' : ''}>Review first (recommended)</option>
            <option value="live"${draft.displayMode === 'live' ? ' selected' : ''}>Auto-display (unreviewed)</option>
          </select><small class="ctk-muted">Review privately on a separate device while projecting. Auto-display publishes new words without screening.</small></label>` : '')
        + (['pulse', 'confidence'].includes(kind) ? `<label class="ctk-field"><span class="ctk-label">Classroom View results</span>
          <select class="ctk-select" data-cla-field="liveResultsMode" data-focus="cla:liveResultsMode">
            <option value="live"${draft.liveResultsMode === 'live' ? ' selected' : ''}>Show live responses</option>
            <option value="hidden"${draft.liveResultsMode === 'hidden' ? ' selected' : ''}>Hide results until close</option>
          </select></label>` : '')
        + (kind === 'pulse' ? choices.map((choice) => input('Choice ' + choice, choice, draft[choice], 120)).join('') : '');
    }

    presentationControls(kind, activity) {
      if (!activity || !['cloud', 'parking', 'pulse', 'confidence'].includes(kind)) return '';
      const attrs = `data-kind="${kind}"${this.waiting || this.host.state.offline ? ' disabled' : ''}`;
      const tools = [];
      if (activity.open && kind === 'cloud') {
        const auto = activity.displayMode === 'live';
        tools.push(`<span class="cla-presentation-status">${auto ? '● Live words' : '◉ Review first'}</span>`);
        if (auto) tools.push(controls('Pause auto-display', 'display-mode', attrs + ' data-mode="review"'));
      }
      if (activity.open && ['pulse', 'confidence'].includes(kind)) {
        const live = activity.liveResults;
        tools.push(`<span class="cla-presentation-status">${live ? '● Live results' : '◉ Results hidden'}</span>`);
        tools.push(controls(live ? 'Hide live results' : 'Show live results',
          'results-mode', attrs + ` data-mode="${live ? 'hidden' : 'live'}"`));
      }
      if (kind === 'cloud' || kind === 'parking') {
        const pending = Number(activity.pendingCount) || 0;
        tools.push(`<span class="cla-presentation-status">${pending} awaiting review</span>`);
        tools.push('<small class="ctk-muted">Review privately in the Teacher Portal on another device. Only published responses appear here.</small>');
      }
      if (!tools.length) return '';
      return `<div class="cla-presenter-controls" aria-label="Live activity display controls"><div class="cla-live-actions">${tools.join('')}</div></div>`;
    }

    privateReviewMarkup(kind, activity) {
      if (this.host.overlay || this.host.presentationTool || !['cloud', 'parking'].includes(kind)) return '';
      const attrs = `data-kind="${kind}"${this.waiting || this.host.state.offline ? ' disabled' : ''}`;
      const pending = Number(activity.pendingCount) || 0;
      const expanded = this.reviewTarget() === activity.id;
      const queue = this.privateResponses;
      const mode = kind === 'cloud' && activity.open ? `<div class="ctk-inline"><span class="cla-presentation-status">${activity.displayMode === 'live' ? 'Auto-display · unreviewed' : 'Review first'}</span>${controls(activity.displayMode === 'live' ? 'Pause auto-display' : 'Enable unreviewed auto-display', 'display-mode', attrs + ` data-mode="${activity.displayMode === 'live' ? 'review' : 'live'}"`)}</div>` : '';
      return `<aside class="cla-moderation" aria-label="Private teacher moderation">
        <div class="ctk-inline"><strong>Private moderation · ${pending} pending</strong>${controls(expanded ? 'Close private review' : 'Open private review', expanded ? 'review-close' : 'review-open', attrs)}</div>
        <p>Use a phone or a screen students cannot see. If you mirror this device, stop sharing before opening the queue.</p>${mode}
        ${expanded ? `<ul class="cla-moderation-list" data-cla-review-list>${queue === null ? '<li>Loading private submissions…</li>' : queue.map(({ id: responseId, answer }) =>
          `<li><span>${esc(answer)}</span><div class="ctk-inline"><small>Not displayed</small>${controls('Approve & publish', 'approve', attrs + ` data-response="${esc(responseId)}"`, true)}</div></li>`).join('') || '<li>No pending submissions.</li>'}</ul>` : ''}
        </aside>`;
    }

    markup(kind, projected = false) {
      if (this.reviewOpen && !this.reviewTarget()) this.resetPrivateReview();
      const activity = this.current(kind);
      if (!activity && projected) return '<p class="ctk-muted">Open this activity from Edit tool to display it here.</p>';
      if (!this.classKey) return '<p class="ctk-notice">Choose a class to open a Live Activity.</p>';
      const offline = this.host.state.offline;
      const attrs = `data-kind="${kind}"${this.waiting || offline ? ' disabled' : ''}`;
      const setup = projected || activity?.open ? '' : `<section class="ctk-panel ctk-stack">${this.editor(kind)}${controls(kind === 'brain' ? 'Start break' : 'Open for students', 'start', attrs, true)}</section>`;
      const feedback = projected ? '' : this.error || (offline ? 'Connect to the internet to sync Live Activities.' : '');
      if (!activity) return (feedback ? `<p class="ctk-notice" role="status">${esc(feedback)}</p>` : '') + setup;
      const discussing = projected && kind === 'parking' && activity.responses?.find(q => q.id === this.discussion && q.approved && !q.answered);
      if (discussing) return `<section class="ctk-panel cla-discussion"><small>Class discussion</small><h2>${esc(discussing.answer)}</h2>${controls('Mark answered', 'answered', attrs + ` data-response="${esc(discussing.id)}"`, true)}</section>`;
      const roundOpen = activity.open && !activity.revealed;
      const canReveal = kind === 'flash' && !activity.revealed;
      const action = projected || (!activity.open && !canReveal) ? '' : `<div class="ctk-inline">${canReveal ? controls('Reveal answer', 'reveal', attrs, true) : ''}
        ${kind === 'flash' && activity.open && activity.revealed && activity.hasNext ? controls('Next question', 'next', attrs, true) : ''}
        ${activity.open ? controls(kind === 'pulse' || kind === 'confidence' ? 'Close and reveal results' : 'End activity', 'close', attrs) : ''}</div>`;
      const teacherQuestion = !projected && kind === 'parking' && activity.open
        ? `<div class="ctk-stack">${input('Add a question', 'question', this.draft(kind).question)}${controls('Add question', 'add', attrs)}</div>` : '';
      const choiceList = activity.choices && roundOpen ? `<ol class="cla-choices">${activity.choices.map((choice, index) => `<li>${kind === 'pulse' ? choices[index] + '. ' : ''}${esc(choice)}</li>`).join('')}</ol>` : '';
      return `<section class="ctk-panel ctk-stack cla-stage">
        <div class="ctk-inline"><span class="ctk-badge">${activity.open ? 'Live' : 'Closed'}</span>
        ${kind === 'flash' ? `<span>Question ${activity.round + 1}</span>${activity.open ? timer(activity.endsAt) : ''}` : ''}
        ${kind === 'brain' ? '' : `<span>${activity.total} ${kind === 'parking' ? 'question' : 'response'}${activity.total === 1 ? '' : 's'}</span>`}
        ${!projected && !this.host.overlay && !this.host.presentationTool && activity.canDelete && !activity.open ? controls('Delete activity', 'delete', attrs + ` data-activity-id="${esc(activity.id)}"`) : ''}</div>
        <h3>${esc(activity.prompt)}</h3>${projected ? this.presentationControls(kind, activity) : this.privateReviewMarkup(kind, activity)}${choiceList}${resultMarkup(activity, projected)}${teacherQuestion}${action}
        ${feedback ? `<p class="ctk-notice" role="status">${esc(feedback)}</p>` : ''}</section>${setup}`;
    }

    tallyMarkup(projected) {
      if (projected) return '<p class="ctk-muted">Participation counts are private to the teacher. Open Edit tool to use the tally.</p>';
      const rows = new Map((this.roster?.rows || []).map((row) => [row.studentId, row]));
      return `<section class="ctk-panel ctk-stack">${this.meetingMarkup()}
        ${this.error ? `<p class="ctk-notice" role="status">${esc(this.error)}</p>` : ''}
        ${rows.size ? `<ul class="cla-response-list">${this.host.classStudents().filter(({ id: student }) => rows.has(student)).map(({ id: student, name }) => {
          const row = rows.get(student);
          const disabled = this.waiting || this.host.state.offline ? ' disabled' : '';
          const attrs = `data-student="${esc(student)}" data-focus="cla:tally:${esc(student)}"${disabled}`;
          return `<li><span>${esc(name)}</span><div class="ctk-inline"><strong aria-label="${row.count} contributions">${row.count}</strong>
            ${controls('+1', 'tally', attrs + ` aria-label="Add a contribution for ${esc(name)}"`, true)}
            ${row.lastId ? controls('Undo', 'undo', `data-student="${esc(student)}" data-operation="${esc(row.lastId)}"${disabled}`) : ''}</div></li>`;
        }).join('')}</ul>` : ''}</section>`;
    }

    async act(action, dataset) {
      if (action === 'review-open' || action === 'review-close') {
        if (this.host.overlay || this.host.presentationTool) return;
        const selected = this.current(dataset.kind);
        if (!selected || this.host.state.view !== selected.kind || !['cloud', 'parking'].includes(selected.kind)) return;
        this.resetPrivateReview();
        if (action === 'review-open' && !this.host.state.offline) {
          this.reviewOpen = true;
          this.reviewActivityId = selected.id;
          delete this.requests.activities;
        }
        this.host.render();
        await this.refresh('activities');
        return;
      }
      if (action === 'draft-add' || action === 'draft-remove') {
        const items = this.draft('flash').items;
        if (action === 'draft-add' && items.length < 10) items.push({ mode: 'boolean', prompt: '', answer: 'True' });
        if (action === 'draft-remove' && items.length > 1) items.splice(Number(dataset.index), 1);
        this.host.render();
        return;
      }
      if (this.waiting || !this.api || !this.classKey || this.host.state.offline) return;
      const key = this.classKey;
      const { kind, response, student, operation, mode } = dataset;
      const activity = this.current(kind);
      if ((this.host.overlay || this.host.presentationTool) &&
          (['approve', 'hide'].includes(action) || (action === 'display-mode' && mode === 'live'))) return;
      if (action === 'approve' && this.reviewTarget() !== activity?.id) return;
      if (action === 'delete') {
        if (this.host.overlay || this.host.presentationTool || this.host.state.view !== kind || !activity?.canDelete || activity.open || activity.id !== dataset.activityId) return;
        // A branded dialog is required; fail closed if the shared component has not loaded.
        if (!window.AppDialog) {
          this.error = 'Refresh the Teacher Portal before deleting an activity.';
          this.host.render();
          return;
        }
        this.waiting = true;
        let confirmed = false;
        try {
          confirmed = await window.AppDialog.confirm('Delete this activity? This cannot be undone.', {
            title: 'Delete activity', variant: 'danger', confirmText: 'Delete activity', cancelText: 'Cancel'
          });
        } catch (error) {
          this.error = 'The confirmation could not open. Please try again.';
          this.host.render();
        } finally {
          this.waiting = false;
        }
        const latest = this.current(kind);
        if (!confirmed || this.host.destroyed || this.classKey !== key || this.host.state.offline ||
            this.host.overlay || this.host.presentationTool || this.host.state.view !== kind ||
            latest?.id !== activity.id || latest.round !== activity.round || latest.open || !latest.canDelete) {
          if (!this.host.destroyed) this.host.render();
          return;
        }
      }
      if (action === 'discuss') {
        this.discussion = response;
        this.host.openPresentation();
        return;
      }
      const draft = kind ? this.draft(kind) : null;
      this.waiting = true;
      this.error = '';
      const focus = this.host.captureFocus();
      this.host.render();
      let resource = 'activities';
      try {
        if (action === 'start') {
          const data = { ...this.keys, kind, prompt: draft.prompt,
            items: kind === 'flash' ? draft.items : undefined, choices: choices.map((choice) => draft[choice]),
            exercise: draft.exercise, seconds: Number(draft.seconds),
            responseLimit: kind === 'cloud' ? (draft.responseLimit === 'unlimited' ? 'unlimited' : Number(draft.responseLimit)) : undefined,
            displayMode: kind === 'cloud' ? draft.displayMode : undefined,
            liveResults: ['pulse', 'confidence'].includes(kind) ? draft.liveResultsMode === 'live' : undefined };
          const intent = JSON.stringify(data);
          if (draft.startIntent !== intent) { draft.startIntent = intent; draft.startId = id(); }
          await this.hydrate('/activities', { ...data, operationId: draft.startId });
          delete draft.startIntent;
        } else if (action === 'tally' || action === 'undo') {
          resource = 'roster';
          const undo = action === 'undo';
          if (!undo && this.tallyIntent?.student !== student) this.tallyIntent = { student, id: id() };
          await this.hydrate('/participation', { ...this.keys, meeting: this.meeting, date: this.roster?.date, studentId: student,
            operationId: undo ? operation : this.tallyIntent.id, undo });
          if (!undo) this.tallyIntent = null;
        } else if (activity) {
          const answer = action === 'add' ? draft.question : undefined;
          if (action === 'add' && draft.questionIntent !== answer) {
            draft.questionIntent = answer; draft.questionId = id();
          }
          await this.hydrate('/activities/' + activity.id + '/action', {
            action, round: activity.round, responseId: response || draft.questionId, answer, mode
          });
          if (action === 'add') { draft.question = ''; delete draft.questionIntent; }
          if (action === 'delete' && key === this.classKey) {
            // Do not keep showing a deleted card while waiting for the authoritative refresh.
            delete this.requests.activities;
            this.activities = this.activities.filter(item => item.id !== activity.id);
            if (this.reviewActivityId === activity.id) this.resetPrivateReview();
          }
        }
      } catch (error) {
        if (key === this.classKey) this.error = error.message;
      } finally {
        this.waiting = false;
        if (key === this.classKey && !this.host.destroyed) {
          if (!this.error) {
            delete this.requests[resource];
            await this.refresh(resource);
          }
          this.host.render();
          this.host.restoreFocus(focus);
        }
      }
    }
  }

  function mountStudent(element, api) {
    if (!element || !element.hidden) return;
    element.hidden = false;
    const body = element.querySelector('[data-cla-student-body]');
    const status = element.querySelector('[data-cla-student-status]');
    const drafts = new Map();
    const recent = new Map();
    let signature = '';
    let stopped = false;
    let revision = 0;
    let pending = false;
    let loading = false;
    let activities = [];

    const banner = document.createElement('aside');
    banner.className = 'cla-announcement';
    banner.hidden = true;
    banner.setAttribute('aria-label', 'Live class activity');
    (document.querySelector('.student-header') || element).after(banner);
    const dialog = document.createElement('dialog');
    dialog.className = 'cla-dialog cla-student-card';
    dialog.setAttribute('aria-label', 'Live activity response');
    dialog.innerHTML = '<button type="button" class="ui-action" data-close>Close</button><div data-detail></div><p role="status" data-feedback></p>';
    element.append(dialog);
    const detail = dialog.querySelector('[data-detail]');
    const feedback = dialog.querySelector('[data-feedback]');
    let selected = '';
    let displayed = '';
    let detailHtml = '';
    const seen = new Set();
    function announced(key) {
      try { return seen.has(key) || sessionStorage.getItem('cla-seen:' + key); } catch { return seen.has(key); }
    }
    function updateBanner() {
      banner.classList.remove('cla-enter');
      if (document.getElementById('studentQrScannerCard')?.getClientRects().length || dialog.open) {
        banner.hidden = true;
        return;
      }
      let activity = activities.find(a => a.open && a.id === displayed);
      if (!activity) {
        activity = activities.find(a => a.open && !announced(a.id));
        displayed = activity?.id || '';
      }
      banner.hidden = !activity;
      if (!activity) return;
      const markup = `<span class="cla-symbol" aria-hidden="true">${icons[activity.kind] || '●'}</span><div><small>Live now · ${esc(document.getElementById('studentSchoolLabel')?.textContent || 'Student Portal')}</small>
        <strong>${esc(titles[activity.kind])}</strong><span>${esc(activity.teacherName)} · ${esc(activity.prompt)}</span></div>
        <button class="ui-action" data-open="${esc(activity.id)}">${actions[activity.kind]}</button><button class="ui-action" data-dismiss aria-label="Dismiss activity announcement">×</button>`;
      if (banner.dataset.signature !== markup) {
        banner.innerHTML = markup;
        banner.classList.remove('cla-enter');
        void banner.offsetWidth;
        banner.classList.add('cla-enter');
        banner.dataset.signature = markup;
        seen.add(activity.id);
        try { sessionStorage.setItem('cla-seen:' + activity.id, '1'); } catch {}
      }
    }

    const activityIcons = {
      pulse: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="12" width="4" height="8" rx="1"/><rect x="10" y="7" width="4" height="13" rx="1"/><rect x="17" y="4" width="4" height="16" rx="1"/></svg>',
      confidence: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 12 16 8"/><path d="M8 15h8"/></svg>',
      cloud: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>',
      parking: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
      brain: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>',
      flash: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>'
    };

    function activityDetail(activity) {
        const key = activity.id + ':' + activity.round;
        const isCloud = activity.kind === 'cloud';
        const cloudCount = Math.max(0, Number(activity.responseCount || 0));
        const cloudMax = activity.responseLimit === 'unlimited' ? Infinity : (Number(activity.responseLimit) || 1);
        const canRespond = activity.open && !activity.revealed && activity.kind !== 'brain' &&
          (activity.kind === 'parking' || (isCloud ? cloudCount < cloudMax : (!activity.submitted && !recent.get(key)?.saved)));
        const options = activity.choices;
        const form = !canRespond ? '' : options
          ? `<div class="cla-student-choices">${options.map((choice, index) => `<button type="button" class="ui-action ui-button-secondary" data-choice="${index}">${activity.kind === 'pulse' ? choices[index] + '. ' : ''}${esc(choice)}</button>`).join('')}</div>`
          : `<form class="cla-student-response"><label><span>${activity.kind === 'parking' ? 'Ask a question' : activity.kind === 'cloud' ? 'Your word or short phrase' : 'Your answer'}</span>
            <input name="answer" required maxlength="${activity.kind === 'parking' ? 240 : activity.kind === 'cloud' ? 48 : 100}" value="${esc(drafts.get(key))}"></label><button type="submit" class="ui-action ui-button-primary">${activity.kind === 'parking' ? 'Pin anonymously' : 'Submit'}</button></form>`;
        const publishedBars = activity.revealed && Array.isArray(activity.counts) && activity.choices ? bars(activity) : '';
        return `<article class="cla-student-activity" data-activity="${esc(key)}">
          <div class="cla-student-meta"><strong>${esc(titles[activity.kind])}</strong><span>${esc([activity.teacherName, activity.subjectName].filter(Boolean).join(' · '))}</span></div>
          <p class="cla-student-prompt">${esc(activity.prompt)}</p>
          ${activity.open && ['brain','flash'].includes(activity.kind) ? timer(activity.endsAt) : ''}
          ${activity.revealed && activity.answer ? `<p class="cla-reveal"><strong>Answer</strong> ${esc(activity.answer)}</p>` : ''}
          ${publishedBars}
          ${activity.kind === 'parking' ? '<p>Ask anonymously. Your teacher reviews each question before it appears on the class board.</p>' : ''}
          ${form}${activity.kind === 'parking' ? questionBoard(activity.questions || []) : ''}${isCloud ? `<p class="cla-received" aria-live="polite">
            ${cloudMax === Infinity ? `${cloudCount} idea${cloudCount === 1 ? '' : 's'} shared · Add another idea when ready`
              : `${cloudCount} of ${cloudMax} responses submitted${cloudCount >= cloudMax ? ' · Limit reached' : ` · ${cloudMax - cloudCount} remaining`}`}
          </p>` : (!canRespond && (activity.submitted || recent.get(key)?.saved)) ? '<p class="cla-received">Response received.</p>' : ''}</article>`;
    }

    function render() {
      const visibleActivities = activities.filter(a => a.open || a.revealed);
      const activeCount = visibleActivities.filter(a => a.open).length;
      try {
        window.dispatchEvent(new CustomEvent('attendigo:live-activities-updated', { detail: { activeCount, totalCount: visibleActivities.length } }));
      } catch {}
      const cards = visibleActivities.map(a => {
        const isDone = (a.submitted && a.kind !== 'cloud' && a.kind !== 'parking') || !a.open;
        const ctaLabel = a.revealed ? 'View results' : isDone ? 'View activity' : 'Join Activity';
        const iconMarkup = activityIcons[a.kind] || activityIcons.flash;
        const subjectBadge = a.subjectName ? `<span class="cla-subject-chip">${esc(a.subjectName)}</span>` : '';
        const statusChip = a.open
          ? '<span class="cla-live-chip"><i aria-hidden="true"></i>Live Now</span>'
          : '<span class="cla-subject-chip">Results Published</span>';
        return `<article class="cla-student-activity${a.open ? ' is-live' : ''}">
          <div class="cla-card-head">
            <span class="cla-card-icon" aria-hidden="true">${iconMarkup}</span>
            <div class="cla-card-title-block">
              <div class="cla-card-badges">${statusChip}${subjectBadge}</div>
              <strong>${esc(titles[a.kind] || 'Classroom Activity')}</strong>
              ${a.teacherName ? `<span class="cla-card-teacher">${esc(a.teacherName)}</span>` : ''}
            </div>
          </div>
          <p class="cla-card-prompt">${esc(a.prompt)}</p>
          <div class="cla-card-footer">
            ${a.open && ['brain','flash'].includes(a.kind) ? timer(a.endsAt) : '<span></span>'}
            <button type="button" class="cla-join-btn${isDone ? ' is-secondary' : ''}" data-open="${esc(a.id)}">${esc(ctaLabel)}</button>
          </div>
        </article>`;
      }).join('') || `<div class="cla-empty-state"><span class="cla-empty-icon" aria-hidden="true">${activityIcons.flash}</span><div><strong>No live activities right now</strong><span>When your teacher starts a poll, flash review, or word cloud, it will appear here automatically.</span></div></div>`;
      if (body.dataset.cards !== cards) { body.innerHTML = cards; body.dataset.cards = cards; }
      const activity = visibleActivities.find(a => a.id === selected);
      if (activity) {
        const markup = activityDetail(activity);
        if (detailHtml !== markup) {
          const focused = document.activeElement;
          const cursor = focused?.name === 'answer' ? focused.selectionStart : null;
          const choice = focused?.dataset?.choice;
          detail.innerHTML = markup;
          detailHtml = markup;
          if (cursor !== null) {
            const field = detail.querySelector('input');
            field?.focus({ preventScroll: true });
            field?.setSelectionRange(cursor, cursor);
          } else if (choice !== undefined) detail.querySelector(`[data-choice="${choice}"]`)?.focus();
        }
      } else if (dialog.open) dialog.close();
      updateBanner();
    }

    function openActivity(event) {
      if (event.target.closest('[data-dismiss]')) { displayed = ''; updateBanner(); return; }
      const button = event.target.closest('[data-open]');
      if (!button) return;
      selected = button.dataset.open;
      feedback.textContent = '';
      render();
      dialog.showModal();
      updateBanner();
    }

    async function refresh() {
      if (stopped || loading || pending || document.hidden) return;
      loading = true;
      const version = revision;
      try {
        const data = await api(studentPath);
        if (stopped || version !== revision) return;
        const next = JSON.stringify(data.activities);
        if (next !== signature) {
          signature = next;
          activities = data.activities;
          const current = new Set(activities.map(({ id: activity, round }) => activity + ':' + round));
          for (const entries of [drafts, recent]) for (const key of entries.keys()) if (!current.has(key)) entries.delete(key);
          render();
        }
        if (status.dataset.network) { status.textContent = ''; delete status.dataset.network; }
      } catch {
        if (stopped) return;
        status.textContent = 'Connect to the internet to check for live activities.';
        status.dataset.network = 'true';
      } finally { loading = false; }
    }

    async function submit(card, answer) {
      if (stopped || !card || pending) return;
      const value = answer.trim();
      if (!value) return;
      const key = card.dataset.activity;
      const [activity, round] = key.split(':');
      const attempt = recent.get(key);
      const responseId = attempt?.answer === value && !attempt.saved ? attempt.id : id();
      recent.set(key, { id: responseId, answer: value, saved: false });
      pending = true;
      revision += 1;
      const buttons = [...detail.querySelectorAll('button')];
      buttons.forEach((button) => { button.disabled = true; });
      try {
        const result = await api(studentPath + '/' + activity + '/response', {
          method: 'POST', body: JSON.stringify({ responseId, round: Number(round), answer: value })
        });
        if (stopped) return;
        const current = activities.find((item) => item.id === activity && item.round === Number(round));
        if (current?.kind === 'cloud') {
          current.responseCount = Number(result?.responseCount ?? (Number(current.responseCount || 0) + 1));
          current.submitted = current.responseCount > 0;
        }
        recent.get(key).saved = true;
        drafts.delete(key);
        feedback.textContent = current?.kind === 'parking' ? 'Question sent to your teacher for review.' : 'Response received.';
        render();
      } catch (error) {
        if (!stopped) feedback.textContent = error.message;
      } finally {
        pending = false;
        buttons.forEach((button) => { button.disabled = false; });
        void refresh();
      }
    }

    const listeners = new AbortController();
    const listenerOptions = { signal: listeners.signal };
    banner.addEventListener('click', openActivity, listenerOptions);
    body.addEventListener('click', openActivity, listenerOptions);
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close(), listenerOptions);
    dialog.addEventListener('close', () => { selected = ''; updateBanner(); }, listenerOptions);
    detail.addEventListener('input', (event) => {
      if (event.target.name === 'answer') drafts.set(event.target.closest('[data-activity]').dataset.activity, event.target.value);
    }, listenerOptions);
    detail.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit(event.target.closest('[data-activity]'), event.target.elements.answer.value);
    }, listenerOptions);
    detail.addEventListener('click', (event) => {
      const button = event.target.closest('[data-choice]');
      if (button) void submit(button.closest('[data-activity]'), button.dataset.choice);
    }, listenerOptions);
    window.addEventListener('online', refresh, listenerOptions);
    document.addEventListener('visibilitychange', refresh, listenerOptions);
    const clockTicker = window.setInterval(() => {
      updateBanner();
      detail.querySelectorAll('[data-cla-clock]').forEach((node) => { node.textContent = secondsLeft(node.dataset.claClock) + ' s'; });
    }, 1000);
    const activityTicker = window.setInterval(refresh, 3500);
    studentCleanup = () => {
      stopped = true;
      dialog.close(); dialog.remove(); banner.remove(); delete body.dataset.cards;
      element.hidden = true;
      body.replaceChildren();
      status.textContent = '';
      listeners.abort();
      window.clearInterval(clockTicker);
      window.clearInterval(activityTicker);
    };
    void refresh();
  }

  function balancedGroups(ids, count, rules) {
    const edges = new Map(ids.map((student) => [student, new Set()]));
    for (const [a, b] of rules) {
      if (!edges.has(a) || !edges.has(b)) continue;
      edges.get(a).add(b);
      edges.get(b).add(a);
    }
    const constrained = ids.filter((student) => edges.get(student).size)
      .sort((a, b) => edges.get(b).size - edges.get(a).size);
    const free = ids.filter((student) => !edges.get(student).size);
    const sizes = Array.from({ length: count }, (_, index) =>
      Math.floor(ids.length / count) + (index < ids.length % count ? 1 : 0));
    const groups = sizes.map(() => []);
    let budget = 30000;
    function assign(index) {
      if (index === constrained.length) return true;
      if (--budget <= 0) return false;
      const student = constrained[index];
      const neighbors = edges.get(student);
      const emptySizes = new Set();
      for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        if (group.length === sizes[i] || group.some((member) => neighbors.has(member))) continue;
        if (!group.length) {
          if (emptySizes.has(sizes[i])) continue;
          emptySizes.add(sizes[i]);
        }
        group.push(student);
        if (assign(index + 1)) return true;
        group.pop();
        if (budget <= 0) return false;
      }
      return false;
    }
    if (!assign(0)) return null;
    for (const student of free) {
      const index = groups.findIndex((group, i) => group.length < sizes[i]);
      groups[index].push(student);
    }
    return groups;
  }

  window.AttendigoClassroomLive = {
    tools: Object.keys(titles).map((kind, index) => ({
      id: kind, title: titles[kind], category: kind === 'brain' ? 'flow' : 'engage',
      accent: ['one', 'two', 'three', 'four'][index % 4], hint: descriptions[kind], description: descriptions[kind]
    })),
    TeacherActivities, mountStudent, balancedGroups,
    stopStudent() { studentCleanup?.(); studentCleanup = null; }
  };
})();
