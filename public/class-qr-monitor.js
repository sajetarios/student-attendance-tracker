(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let selected = null;
  let pendingRefresh = null;
  let hasLoaded = false;
  let latest;
  const followup=document.createElement('section');
  followup.className='surface-card section-card';followup.hidden=true;
  const heading=document.createElement('h2');heading.textContent='Attendance follow-up';followup.append(heading);
  const description=document.createElement('p');description.textContent='Ended classes awaiting register finalization. Missing marks are not absences.';followup.append(description);
  const followupRows=document.createElement('div');followup.append(followupRows);
  $('classRows').closest('table').parentElement.parentElement.before(followup);
  const filter = $('classQrAttendanceFilter');
  function setMessage(text, state = "info") {
    const message = $("message");
    message.textContent = text;
    message.dataset.state = state;
  }
  const now = () => Date.now();
  const isActive = session => Boolean(session && !session.closedAt &&
    now() >= Date.parse(session.startsAt) && now() < Date.parse(session.closesAt));
  const isOpen = session => Boolean(session && !session.closedAt && now() < Date.parse(session.closesAt));

  async function api(url, options = {}) {
    const response = await fetch(url, {cache:'no-store', ...options,
      headers: options.body ? {'Content-Type':'application/json'} : {}});
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      location.replace('/portal-login.html');
      throw Error('Your school session has expired.');
    }
    if (!response.ok) throw Error(data.error || 'Could not load attendance monitoring.');
    return data;
  }

  function cell(row, text, strong = false) {
    const td = document.createElement('td');
    if (strong) {
      const node = document.createElement('strong');
      node.textContent = String(text);
      td.append(node);
    } else td.textContent = String(text);
    row.append(td);
    return td;
  }
  function sessionStatus(session) {
    if (!session) return 'No QR session';
    if (session.closedAt) return 'Closed';
    if (isActive(session)) return 'Active';
    if (now() < Date.parse(session.startsAt)) return 'Not started';
    return 'Window ended';
  }
  function displayTime(value) {
   const text=String(value??'').trim();
   const match=/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text);
   if(match){
    const hour=Number(match[1]),minute=Number(match[2]);
    if(hour>23||minute>59)return '—';
    return (hour%12||12)+':'+match[2]+' '+(hour<12?'AM':'PM');
   }
   if(!text)return '—';
   const date=new Date(value);
   return Number.isFinite(date.getTime())?date.toLocaleTimeString('en-US',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',hour12:true}):'—';
  }
  function addRow(tbody, item, session) {
    const row = document.createElement('tr');
    row.dataset.periodId=String(item.periodId);row.tabIndex=-1;
    const title = (item.subjectName || 'Class') + ' · ' +
      String(item.gradeLevel || '') + ' ' + String(item.section || '');
    const classCell = cell(row, item.subjectName || 'Class', true);
    const section = document.createElement('small');
    section.className = 'class-qr-section';
    section.textContent = [item.gradeLevel, item.section].filter(Boolean).join(' ');
    classCell.append(section);
    cell(row, displayTime(item.startTime) + ' – ' + displayTime(item.endTime));
    const statusText = sessionStatus(session);
    const status = cell(row, '');
    status.classList.add('status');
    const badge = document.createElement('span');
    badge.className = 'class-qr-status';
    badge.dataset.state = statusText === 'Active' ? 'active' : statusText === 'No QR session' ? 'none' : statusText === 'Not started' ? 'pending' : 'closed';
    badge.textContent = statusText;
    status.append(badge);
    if (item.registerStatus) {
      const register = document.createElement('small');
      register.className = 'class-qr-section';
      register.textContent = {
        FINALIZED: 'Register finalized', PENDING: 'Register awaiting finalization', NOT_DUE: 'Register not due'
      }[item.registerStatus];
      status.append(register);
    }
    if (item.unassigned) {
      const assignment = document.createElement('small');
      assignment.className = 'class-qr-section';
      assignment.textContent = 'No assigned teacher';
      classCell.append(assignment);
    }
    cell(row, session ? session.checkedIn : '—');
    cell(row, session ? (session.present + ' / ' + session.late) : '—');
    const actions = document.createElement('td');
    if (isOpen(session)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Emergency close';
      button.setAttribute('aria-label', 'Emergency close for ' + title);
      button.addEventListener('click', () => {
        selected = {sessionId:session.sessionId, title};
        $('overrideTitle').textContent = 'Emergency close · ' + title;
        $('overrideDetails').textContent = 'This action ends the QR session for ' + title + '.';
        $('overrideReason').value = '';
        $('overridePanel').hidden = false;
        $('overrideReason').focus();
        $('overridePanel').scrollIntoView({block:'nearest',behavior:'smooth'});
      });
      actions.append(button);
    } else actions.textContent = '—';
    row.append(actions);
    tbody.append(row);
  }

  function refresh() {
    if (!pendingRefresh) pendingRefresh = loadMonitoring().finally(() => { pendingRefresh = null; });
    return pendingRefresh;
  }
  async function loadMonitoring() {
    const localRefresh = $('refresh');
    if (localRefresh) localRefresh.disabled = true;
    setMessage('Refreshing QR activity…');
    try {
      const [schedule,monitor] = await Promise.all([
        api('/api/class-qr/today'),api('/api/class-qr/monitor')
      ]);
      const classes = Array.isArray(schedule.classes) ? schedule.classes : [];
      const sessions = Array.isArray(monitor.sessions) ? monitor.sessions : [];
      if (schedule.date !== monitor.date) throw new Error('The school day changed. Refresh for the current day.');
      latest = { classes, sessions };
      renderRows();
      renderFollowup();
      const today = new Date(schedule.date + 'T12:00:00+08:00');
      const dateLabel = $('schoolDate');
      if (dateLabel) dateLabel.textContent = today.toLocaleDateString('en-PH',
        {timeZone:'Asia/Manila',weekday:'long',month:'long',day:'numeric',year:'numeric'}) + ' · Philippine time';
      $('scheduledCount').textContent = String(classes.length);
      $('sessionCount').textContent = String(sessions.length);
      $('activeCount').textContent = String(sessions.filter(isActive).length);
      $('checkinCount').textContent = String(sessions.reduce((sum,s) => sum + (Number(s.checkedIn)||0),0));
      hasLoaded = true;
      setMessage('Updated at ' + new Date().toLocaleTimeString('en-PH', {timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',hour12:true}), 'success');
      return true;
    } catch (error) {
      followup.hidden=true;
      setMessage('Could not refresh QR activity. ' + (hasLoaded ? 'Showing last retrieved records. ' : '') + error.message, 'error');
      return false;
    } finally {
      if (localRefresh) localRefresh.disabled = false;
    }
  }
  function renderFollowup(){
    if(!latest)return;
    followup.hidden=false;
    const pending=latest.classes.filter(item=>item.registerStatus==='PENDING');
    followupRows.replaceChildren(...pending.map(item=>{
      const button=document.createElement('button');button.type='button';button.className='secondary';
      button.textContent=[item.subjectName,item.gradeLevel,item.section,displayTime(item.endTime),item.unassigned?'Unassigned teacher':'Awaiting finalization'].filter(Boolean).join(' · ');
      button.onclick=()=>{
        if(filter){filter.value='PENDING';filter.dispatchEvent(new Event('change'));}
        else renderRows();
        const row=[...$('classRows').rows].find(r=>r.dataset.periodId===String(item.periodId));
        if(row){row.focus({preventScroll:true});row.scrollIntoView({block:'center'});}
      };
      const line=document.createElement('p');line.append(button);return line;
    }));
    if(!pending.length)followupRows.textContent='No ended registers awaiting finalization in the current school-day reading.';
  }
  function renderRows() {
    if (!latest) return;
    const { classes, sessions } = latest;
    const selectedFilter = filter?.value;
    const byPeriod = new Map(sessions.map(session => [String(session.periodId), session]));
    const seen = new Set(classes.map(item => String(item.periodId)));
    const rows = classes.filter(item => {
      if (!selectedFilter || selectedFilter === 'SCHEDULED') return true;
      if (selectedFilter === 'UNASSIGNED') return item.unassigned;
      return item.registerStatus === selectedFilter;
    }).map(item => [item, byPeriod.get(String(item.periodId))]);
    if (!selectedFilter) {
      // Preserve QR history when a timetable changes after check-ins.
      for (const session of sessions) {
        if (!seen.has(String(session.periodId))) {
          rows.push([{ ...session, startTime: session.startsAt, endTime: session.closesAt }, session]);
        }
      }
    }
    const tbody = $('classRows');
    const hasActions = rows.some(([, session]) => isOpen(session));
    const table = tbody.closest('table');
    if (table) table.dataset.hasActions = String(hasActions);
    tbody.replaceChildren();
    for (const [item, session] of rows) addRow(tbody, item, session);
    if (!rows.length) {
      const row = document.createElement('tr');
      const td = cell(row, selectedFilter ? 'No classes match this filter.' : 'No scheduled classes or QR sessions for today.');
      td.colSpan = $('classQrMonitorView') && !hasActions ? 5 : 6;
      td.className = 'empty';
      tbody.append(row);
    }
  }

  function readFilter() {
    if (!filter) return;
    filter.value = new URLSearchParams(location.search).get('attendance') || '';
    if (filter.selectedIndex === -1) filter.value = '';
  }

  filter?.addEventListener('change', () => {
    const url = new URL(location.href);
    if (filter.value) url.searchParams.set('attendance', filter.value);
    else url.searchParams.delete('attendance');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    renderRows();
  });

  $('refresh')?.addEventListener('click',refresh);
  $('overrideCancel').addEventListener('click', () => {
    selected = null;
    $('overridePanel').hidden = true;
  });
  $('overrideForm').addEventListener('submit',async event => {
    event.preventDefault();
    if (!selected) return;
    const reason = $('overrideReason').value.trim();
    if (reason.length < 12 || reason.length > 500) {
      setMessage('An emergency reason of 12–500 characters is required.', 'error');
      return;
    }
    $('overrideConfirm').disabled = true;
    try {
      await api('/api/class-qr/admin-override/sessions/' +
        encodeURIComponent(selected.sessionId) + '/close',
        {method:'POST',body:JSON.stringify({reason})});
      selected = null;
      $('overridePanel').hidden = true;
      // A refresh started before the close may contain pre-close state.
      // Complete it first, then retrieve the server-confirmed post-close state.
      if (pendingRefresh) await pendingRefresh;
      const refreshed = await refresh();
      setMessage(refreshed ? 'Emergency close saved with an administrator audit record.' : 'Emergency close saved with an administrator audit record. QR activity could not be refreshed; use the workspace Refresh button.', refreshed ? 'success' : 'error');
    } catch (error) {
      setMessage(error.message, 'error');
    } finally {
      $('overrideConfirm').disabled = false;
    }
  });

  const embedded = Boolean($('classQrMonitorView'));
  let authorized = false;
  document.addEventListener('attendigo:class-qr-monitor-open', () => {
    readFilter();
    if (embedded && authorized && !$('classQrMonitorView').hidden) refresh();
  });
  // The existing workspace Refresh control is the single refresh entry point.
  document.addEventListener('attendigo:dashboard-refresh', event => {
    if (!embedded || !authorized || $('classQrMonitorView').hidden || !Array.isArray(event.detail?.tasks)) return;
    event.detail.tasks.push(refresh().then(ok => { if (!ok) throw Error($('message').textContent); }));
  });
  (async () => {
    try {
      const user = embedded ? await window.attendigoStaffIdentity : (await api('/api/auth/me')).user;
      if (user?.role !== 'SCHOOL_ADMIN') {
        if (!embedded) location.replace('/portal.html');
        return;
      }
      if (!embedded) {
        // Existing bookmarks now open the same feature inside the Admin workspace.
        location.replace('/portal.html?view=classQrMonitor');
        return;
      }
      authorized = true;
      readFilter();
      $('monitorPage').hidden = false;
      if (!$('classQrMonitorView').hidden) await refresh();
    } catch (error) {
      // Fail closed on authorization errors; never reveal restricted controls.
      if (embedded) {
        if (!$('classQrMonitorView').hidden) $('message').textContent = error.message;
      } else $('message').textContent = error.message;
    }
  })();
})();
