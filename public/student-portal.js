(() => {
  const tokenKey = 'schoolAttendance.accessToken';
  const userKey = 'schoolAttendance.user';
  const token = null;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  let currentUser = null;
  let profile = null;
  let toastTimer = null;

  function toTitleWord(word) {
    const clean = String(word || '');
    if (!clean) return '';
    if (/^[IVXLCDM]{2,}$/.test(clean) || /^(Jr\.?|Sr\.?)$/i.test(clean)) {
      return clean.length <= 3 && /^jr\.?$/i.test(clean) ? 'Jr.' : /^sr\.?$/i.test(clean) ? 'Sr.' : clean;
    }
    return clean.split(/(-|')/).map(part => {
      if (part === '-' || part === "'") return part;
      return part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase();
    }).join('');
  }
  function titleCaseIfCaps(value) {
    const raw = String(value || '').trim().replace(/\s+/g, ' ');
    if (!raw) return '';
    const isAllCaps = raw === raw.toLocaleUpperCase() && raw !== raw.toLocaleLowerCase();
    if (!isAllCaps) return raw;
    return raw.split(' ').map(toTitleWord).join(' ');
  }
  function formatNaturalName(fullName) {
    const raw = String(fullName || '').trim().replace(/\s+/g, ' ');
    if (!raw) return 'Student';
    const comma = raw.indexOf(',');
    if (comma > 0) {
      const surname = titleCaseIfCaps(raw.slice(0, comma));
      const given = titleCaseIfCaps(raw.slice(comma + 1));
      if (surname && given) return `${given} ${surname}`;
    }
    return titleCaseIfCaps(raw);
  }
  function formatGreetingName(fullName) {
    const raw = String(fullName || '').trim().replace(/\s+/g, ' ');
    if (!raw) return 'Student';
    const comma = raw.indexOf(',');
    let given = comma > 0 ? raw.slice(comma + 1).trim() : raw.split(' ')[0];
    given = titleCaseIfCaps(given);
    // Trim a trailing single-letter middle initial (e.g. "Juan M." -> "Juan") for a friendly greeting.
    const parts = given.split(' ').filter(Boolean);
    if (parts.length > 1 && /^[A-Za-z]\.?$/.test(parts[parts.length - 1])) {
      parts.pop();
    }
    return parts.join(' ') || formatNaturalName(raw);
  }

  function showToast(message) {
    const toast = $('studentToast');
    if (!toast || !message) return;
    toast.textContent = String(message);
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3800);
  }

  function clearSession() {
    window.AttendigoOfflineAccount?.clear();
    window.StudentQrOffline?.disable();
    window.AttendigoClassroomLive?.stopStudent();
    sessionStorage.removeItem(tokenKey);
    sessionStorage.removeItem(userKey);
    sessionStorage.removeItem('schoolAttendance.expiresAt');
  }
  async function resumePendingClassQr() {
    try {
      const raw = sessionStorage.getItem('schoolAttendance.pendingClassQr');
      if (!raw || !window.StudentClassQrScanner?.resume) return;
      const link = new URL(raw, location.origin);
      if (link.origin !== location.origin || link.pathname !== '/class-qr-checkin.html') return;
      if (await window.StudentClassQrScanner.resume(link.href)) sessionStorage.removeItem('schoolAttendance.pendingClassQr');
    } catch {}
  }
  async function api(url, options = {}) {
    const headers = new Headers(options.headers || {});
    // Student identity is exclusively determined by the HttpOnly cookie.
    if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const response = await fetch(url, {...options, headers, cache: 'no-store'});
    if (response.status === 401) { try { await window.AttendigoOfflineLifecycle?.revokeAll?.(); } catch {} clearSession(); location.replace('/portal-login.html'); throw new Error('Your session expired. Please sign in again.'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  function formatDate(value) {
    const clean = String(value || '').slice(0, 10);
    const [y,m,d] = clean.split('-').map(Number);
    if (!y || !m || !d) return clean || '—';
    return new Date(y, m - 1, d).toLocaleDateString('en-PH', {year:'numeric',month:'short',day:'numeric'});
  }
  function formatTime(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('en-PH', {timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'});
  }
  let attendanceRecords = [];
  let historyPage = 0;
  let historySource = {};
  const HISTORY_DAYS_PER_PAGE = 5;
  const dayKey = record => String(record.schoolDate || '').slice(0,10);
  const subjectKey = record => String(record.subjectName || record.periodName || 'Class period').trim() || 'Class period';
  function eventLabel(record) {
    const type=String(record.eventType || '').toUpperCase();
    return type==='TIME_IN'?'Time in':type==='TIME_OUT'?'Time out':type.replaceAll('_',' ').toLowerCase()||'Attendance event';
  }
  function groupAttendance(records) {
    const days = new Map();
    for (const record of records) {
      const date=dayKey(record);
      if(!days.has(date))days.set(date,new Map());
      const groups=days.get(date);
      const gate=record.scope==='SCHOOL';
      const name=gate?'School gate':subjectKey(record);
      const key=(gate?'SCHOOL:':'CLASS:')+name;
      if(!groups.has(key))groups.set(key,{name,gate,records:[]});
      groups.get(key).records.push(record);
    }
    return [...days].sort(([a],[b])=>b.localeCompare(a)).map(([date,groups])=>({
      date,groups:[...groups.values()].sort((a,b)=>Number(a.gate)-Number(b.gate)||a.name.localeCompare(b.name)).map(group=>({
        ...group,records:[...group.records].sort((a,b)=>String(b.occurredAt||'').localeCompare(String(a.occurredAt||'')))
      }))
    }));
  }
  function filterAttendance(records, {search='',scope='ALL',subject='ALL',date='LATEST',range,late=false}={}) {
    const latest=records.map(dayKey).filter(Boolean).sort().at(-1);
    return records.filter(record=>{
      if (date === 'RANGE') {
        if (!range || range.error || dayKey(record) < range.start || dayKey(record) > range.end) return false;
      } else if (date !== 'ALL' && dayKey(record) !== (date === 'LATEST' ? latest : date)) return false;
      if(scope!=='ALL' && record.scope!==scope)return false;
      if(late&&!record.late)return false;
      if(subject!=='ALL' && (record.scope!=='CLASS'||subjectKey(record)!==subject))return false;
      const terms=[record.schoolDate,formatDate(record.schoolDate),formatTime(record.occurredAt),record.scope==='SCHOOL'?'school gate':'subject class',record.subjectName,record.periodName,record.eventType,eventLabel(record),record.late?'late':'accepted',record.late?'late':'present',record.status||'',record.syncStatus||''].join(' ').toLocaleLowerCase();
      return terms.includes(search.trim().toLocaleLowerCase());
    });
  }
  function updateHistoryFilters(){
    const date=$('studentAttendanceDate'),subject=$('studentAttendanceSubject');
    if(!date||!subject)return;
    const previousDate=date.value||'LATEST',previousSubject=subject.value||'ALL';
    const dates=[...new Set(attendanceRecords.map(dayKey).filter(Boolean))].sort().reverse();
    const subjects=[...new Set(attendanceRecords.filter(r=>r.scope==='CLASS').map(subjectKey))].sort((a,b)=>a.localeCompare(b));
    date.replaceChildren(new Option('Latest recorded day','LATEST'),new Option('All recent dates','ALL'),new Option('Custom range','RANGE'),...dates.map(d=>new Option(formatDate(d),d)));
    date.value=['LATEST','ALL','RANGE',...dates].includes(previousDate)?previousDate:'LATEST';
    subject.replaceChildren(new Option('All subjects','ALL'),...subjects.map(name=>new Option(name,name)));
    subject.value=['ALL',...subjects].includes(previousSubject)?previousSubject:'ALL';
  }
  function statusMeta(record) {
    const raw = String(record.status || record.syncStatus || '').toUpperCase();
    if (raw === 'ABSENT') return { label: 'Absent', cls: 'is-absent' };
    if (raw === 'EXCUSED') return { label: 'Excused', cls: 'is-excused' };
    if (raw === 'PENDING') return { label: 'Pending', cls: 'is-pending' };
    if (raw === 'CANCELLED' || raw === 'CANCELED') return { label: 'Cancelled', cls: 'is-cancelled' };
    if (record.late || raw === 'LATE') return { label: 'Late', cls: 'is-late' };
    return { label: 'Present', cls: '' };
  }
  function relativeDayTag(isoDate) {
    try {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
      if (isoDate === today) return 'Today';
      const y = new Date(Date.now() - 86400000);
      const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(y);
      if (isoDate === yesterday) return 'Yesterday';
    } catch {}
    return '';
  }
  function updateFilterCountBadge() {
    const badge = $('studentFilterActiveCount');
    if (!badge) return;
    let active = 0;
    if (($('studentAttendanceScopeFilter')?.value || 'ALL') !== 'ALL') active++;
    if (($('studentAttendanceSubject')?.value || 'ALL') !== 'ALL') active++;
    if ($('studentLateFilter')?.checked) active++;
    badge.textContent = String(active);
    badge.hidden = active === 0;
  }
  const classIconSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>';
  const gateIconSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16"/><path d="M2 21h20M9 9h6M9 13h6"/></svg>';
  const chevronSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

  function renderAttendance() {
    const scopeEl=$('studentAttendanceScopeFilter'), subject=$('studentAttendanceSubject');
    if(!scopeEl||!subject)return;
    const scope=scopeEl.value||'ALL';
    subject.disabled=scope==='SCHOOL';
    if(subject.disabled)subject.value='ALL';
    updateFilterCountBadge();
    const date = $('studentAttendanceDate').value || 'LATEST';
    const range = window.AttendigoInsights?.historyDateFilter('student', date);
    const records=filterAttendance(attendanceRecords,{search:$('studentAttendanceSearch')?.value||'',scope,subject:subject.value||'ALL',date,range,late:$('studentLateFilter')?.checked===true});
    window.AttendigoInsights?.drawHistory('studentActivityInsight', records, formatDate, {
      ...historySource, dateError: range?.error
    });
    const days=groupAttendance(records);
    const totalPages=Math.max(1,Math.ceil(days.length/HISTORY_DAYS_PER_PAGE));
    historyPage=Math.min(historyPage,totalPages-1);
    const visible=days.slice(historyPage*HISTORY_DAYS_PER_PAGE,(historyPage+1)*HISTORY_DAYS_PER_PAGE);
    const host=$('studentAttendanceRows');
    if(!host)return;
    if (range?.error) {
      host.replaceChildren();
      $('studentAttendancePages').hidden = true;
      $('studentAttendanceDayStats').hidden = true;
      $('studentAttendanceVisibleCount').textContent = '';
      return;
    }
    const opened=new Set([...host.querySelectorAll('details[open]')].map(node=>node.dataset.historyKey));
    host.innerHTML=visible.length?visible.map(day=>{
      const count=day.groups.reduce((sum,g)=>sum+g.records.length,0);
      const tag=relativeDayTag(day.date);
      return `<section class="student-history-day"><h3><span class="student-history-day-left">${esc(formatDate(day.date))}${tag?`<span class="student-history-day-tag">${esc(tag)}</span>`:''}</span><span>${count} accepted event${count===1?'':'s'}</span></h3><div class="student-history-groups">${day.groups.map(group=>{
        const late=group.records.filter(r=>r.late).length;
        const primaryStatus=late?{label:late>1?late+' late':'Late',cls:'is-late'}:statusMeta(group.records[0]);
        const key=JSON.stringify([day.date,group.gate,group.name]);
        const latestTime=formatTime(group.records[0].occurredAt);
        const areaCategory=!group.gate?group.records[0]?.subjectCategory:null;
        const areaLabel=group.gate?'School gate':areaCategory==='LEARNING_INTERVENTION'?'Learning Intervention':areaCategory==='GUIDANCE_PROGRAM'?'Guidance Program':'Class';
        return `<details class="student-history-group" data-area="${group.gate?'gate':'class'}" data-history-key="${esc(key)}"${opened.has(key)?' open':''}><summary><span class="student-history-kind-icon" aria-hidden="true">${group.gate?gateIconSvg:classIconSvg}</span><div class="student-history-name"><div class="student-history-title-line"><strong>${esc(group.name)}</strong><span class="student-area-pill"${areaCategory==='LEARNING_INTERVENTION'||areaCategory==='GUIDANCE_PROGRAM'?` data-category="${esc(areaCategory)}"`:''}>${esc(areaLabel)}</span></div><small>${group.records.length} record${group.records.length===1?'':'s'} · ${esc(latestTime)}</small></div><span class="student-history-time">${esc(latestTime)}</span><span class="student-history-status${primaryStatus.cls?' '+primaryStatus.cls:''}">${esc(primaryStatus.label)}</span><span class="student-history-chevron" aria-hidden="true">${chevronSvg}</span></summary><ul class="student-history-events">${group.records.map(r=>{const st=statusMeta(r);return `<li><div><strong>${esc(eventLabel(r))}</strong>${r.periodName&&r.periodName!==group.name?`<small>${esc(r.periodName)}</small>`:''}</div><span class="student-history-event-time">${esc(formatTime(r.occurredAt))}</span><span class="student-status-pill student-history-event-status${st.cls?' '+st.cls:''}">${esc(st.label)}</span></li>`;}).join('')}</ul></details>`;
      }).join('')}</div></section>`;
    }).join(''):`<div class="student-history-empty"><span class="student-history-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg></span><strong>${attendanceRecords.length?'No matching records':'No attendance records yet'}</strong><p>${attendanceRecords.length?'Try clearing your search or choosing another date or attendance area.':'Verified school gate and class attendance records will appear here once recorded.'}</p>${attendanceRecords.length?'<button type="button" class="outline-button student-history-reset" data-reset-history>Clear filters</button>':''}</div>`;
    if($('studentAttendanceDayStats'))$('studentAttendanceDayStats').hidden=!records.length;
    if($('studentHistoryClassCount'))$('studentHistoryClassCount').textContent=String(days.reduce((sum,day)=>sum+day.groups.filter(g=>!g.gate).length,0));
    if($('studentHistoryLateCount'))$('studentHistoryLateCount').textContent=String(records.filter(r=>r.late).length);
    if($('studentHistoryGateCount'))$('studentHistoryGateCount').textContent=String(records.filter(r=>r.scope==='SCHOOL').length);
    if($('studentAttendancePages'))$('studentAttendancePages').hidden=totalPages<=1;
    if($('studentHistoryPrevious'))$('studentHistoryPrevious').disabled=historyPage===0;
    if($('studentHistoryNext'))$('studentHistoryNext').disabled=historyPage>=totalPages-1;
    if($('studentHistoryPageLabel'))$('studentHistoryPageLabel').textContent='Page '+(historyPage+1)+' of '+totalPages;
    const count=$('studentAttendanceVisibleCount');
    if(count)count.textContent=records.length?'Showing '+visible.reduce((sum,day)=>sum+day.groups.reduce((n,g)=>n+g.records.length,0),0)+' of '+records.length+' matching accepted events':'';
  }

  function updateSummaryMetrics({cached = false, snapshotDate} = {}) {
    const total = attendanceRecords.length;
    const classCount = attendanceRecords.filter(record => record.scope === 'CLASS').length;
    const gateCount = attendanceRecords.filter(record => record.scope === 'SCHOOL').length;
    const lateCount = attendanceRecords.filter(record => Boolean(record.late)).length;
    if ($('studentRecordCount')) $('studentRecordCount').textContent = String(total);
    if ($('studentSubjectCount')) $('studentSubjectCount').textContent = String(classCount);
    if ($('studentGateCount')) $('studentGateCount').textContent = String(gateCount);
    if ($('studentLateCount')) $('studentLateCount').textContent = String(lateCount);
    const period = $('studentAttendanceSource');
    if (period) {
      const dates = attendanceRecords.map(dayKey).filter(Boolean).sort();
      const start = dates[0], end = dates.at(-1);
      const range = !total ? 'No accepted records returned'
        : start === end ? formatDate(end) : formatDate(start) + ' – ' + formatDate(end);
      period.textContent = cached ? range + ' · Cached' + (snapshotDate ? ' on ' + formatDate(snapshotDate) : '')
        : range + (total ? ' · Up to 200 accepted records' : '');

    }
  }

  let attendanceRequest = 0;
  async function loadAttendance() {
    const request = ++attendanceRequest;
    let result;
    try {
      result = await api('/api/student/attendance');
      if (!Array.isArray(result.attendance)) throw Error('Attendance history could not be verified.');
    } catch (error) {
      if (request !== attendanceRequest) return;
      const source = $('studentAttendanceSource');
      if (source) source.textContent = attendanceRecords.length ? 'Last loaded records · Update unavailable' : 'Attendance records unavailable';
      historySource = {};
      if ($('studentActivityInsight')) $('studentActivityInsight').hidden = true;
      throw error;
    }
    if (request !== attendanceRequest) return;
    attendanceRecords = result.attendance;
    historySource = {checkedAt: Date.now()};
    updateSummaryMetrics();
    updateHistoryFilters();
    renderAttendance();
  }

  function syncMenuAvatar() {
    const main = $('userAvatar')?.querySelector?.('img');
    const menu = $('studentMenuAvatar')?.querySelector?.('img');
    if (main && menu && main.src) menu.src = main.src;
  }

  function mountStudentPhoto() {
    try {
      window.ProfilePhotos?.mountSelf({token,role:'STUDENT',studentId:currentUser.studentId,container:'#studentProfilePhoto',displayName:currentUser.displayName});
      const widget=$('studentProfilePhoto')?.querySelector?.('.my-photo-widget');
      const note=widget?.querySelector?.('.my-photo-copy p');
      if(note)note.textContent='New photos require School Admin approval.';
      const button=widget?.querySelector?.('.my-photo-copy button');
      if(button)button.textContent='Request photo change';
    } catch {}
  }

  function applyIdentityDisplay({ fullName, schoolName, studentId, gradeLevel, section }) {
    const greetingName = formatGreetingName(fullName || currentUser?.displayName || 'Student');
    const naturalFullName = formatNaturalName(fullName || currentUser?.displayName || 'Student');
    const cleanSchool = schoolName || currentUser?.schoolName || 'STUDENT PORTAL';
    const gradeSection = [gradeLevel, section].filter(Boolean).join(' · ');

    if ($('studentSchoolLabel')) $('studentSchoolLabel').textContent = cleanSchool;
    if ($('studentWelcome')) $('studentWelcome').textContent = `Welcome, ${greetingName}`;
    if ($('studentProfileName')) $('studentProfileName').textContent = naturalFullName;
    if ($('studentIdValue')) $('studentIdValue').textContent = studentId || '—';
    if ($('studentGradeValue')) $('studentGradeValue').textContent = gradeLevel || '—';
    if ($('studentSectionValue')) $('studentSectionValue').textContent = section || '—';
    if ($('studentSchoolDetailValue')) $('studentSchoolDetailValue').textContent = titleCaseIfCaps(cleanSchool);

    const headerPill = $('studentHeaderGradeSection');
    if (headerPill) {
      headerPill.textContent = gradeSection;
      headerPill.hidden = !gradeSection;
    }
    if ($('studentMenuName')) $('studentMenuName').textContent = naturalFullName;
    if ($('studentMenuTriggerName')) $('studentMenuTriggerName').textContent = greetingName;
    if ($('studentMenuMeta')) {
      $('studentMenuMeta').textContent = [gradeSection, studentId ? 'ID ' + studentId : ''].filter(Boolean).join(' · ') || 'Student Portal';
    }
  }

  async function loadProfile() {
    const data = await api('/api/student/profile');
    profile = data.student;
    applyIdentityDisplay({
      fullName: profile.fullName,
      schoolName: data.school?.schoolName,
      studentId: profile.studentId,
      gradeLevel: profile.gradeLevel,
      section: profile.section
    });
    const membership = await api('/api/special-programs/mine');
    const current = (membership.students || []).find(item => item.studentId === profile.studentId);
    if ($('studentSpecialProgramValue')) {
      $('studentSpecialProgramValue').textContent = current?.programCode
        ? current.programCode + ' — ' + current.programName : 'Not assigned for the active school year';
    }
  }

  function updateConnectivityIndicators(explicitOnline) {
    const online = typeof explicitOnline === 'boolean'
      ? explicitOnline
      : (window.AttendigoConnectivity ? window.AttendigoConnectivity.isOnline() : (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
    const badge = $('studentQrModeBadge');
    if (badge) {
      if (badge.dataset) badge.dataset.mode = online ? 'online' : 'offline';
      const label = badge.querySelector?.('span');
      if (label) label.textContent = online ? 'Online ready' : 'Offline';
    }
  }

  function syncPendingQueueVisuals() {
    const pending = Math.max(0, Number($('studentQrPendingCount')?.textContent) || 0);
    const review = Math.max(0, Number($('studentQrReviewCount')?.textContent) || 0);
    const totalPending = pending + review;
    if ($('studentQrPendingPill')) $('studentQrPendingPill').hidden = pending === 0;
    if ($('studentQrReviewPill')) $('studentQrReviewPill').hidden = review === 0;
    const panel = $('studentQrQueuePanel');
    if (panel?.dataset) panel.dataset.hasPending = totalPending > 0 ? 'true' : 'false';
    const summaryCard = $('studentPendingSummaryCard');
    if (summaryCard) {
      summaryCard.hidden = totalPending === 0;
      if ($('studentPendingSummaryCount')) $('studentPendingSummaryCount').textContent = String(totalPending);
    }
    const historyNote = $('studentPendingHistoryNote');
    if (historyNote) {
      historyNote.hidden = totalPending === 0;
      const text = $('studentPendingHistoryText');
      if (text && totalPending > 0) {
        text.textContent = `${totalPending} local scan${totalPending === 1 ? '' : 's'} waiting for server verification. Pending scans are separate from verified attendance.`;
      }
    }
  }

  function showCheckinConfirmation(detail = {}) {
    const banner = $('studentQrConfirmation');
    if (!banner) return;
    const title = $('studentQrConfirmationTitle');
    const sub = $('studentQrConfirmationDetail');
    banner.classList?.toggle('is-pending', Boolean(detail.pending));
    if (detail.needsReview) {
      if (title) title.textContent = 'Scan needs teacher review';
      if (sub) sub.textContent = detail.message || 'The saved scan needs your teacher to review it before attendance can be confirmed.';
    } else if (detail.pending) {
      if (title) title.textContent = 'Scan saved for sync';
      if (sub) sub.textContent = detail.message || 'Saved securely on this device. Will sync automatically when reconnected.';
    } else if (detail.alreadyRecorded) {
      if (title) title.textContent = 'Attendance already recorded';
      if (sub) sub.textContent = detail.message || 'Your check-in for this class is already on file — duplicate prevented.';
    } else {
      if (title) title.textContent = detail.status ? `Attendance confirmed (${detail.status})` : 'Attendance confirmed';
      if (sub) sub.textContent = detail.message || `Recorded at ${formatTime(new Date().toISOString())}`;
    }
    banner.hidden = false;
  }

  function closeAccountMenu() {
    const trigger = $('studentAccountTrigger');
    const dropdown = $('accountDropdown');
    if (dropdown) dropdown.hidden = true;
    trigger?.setAttribute?.('aria-expanded', 'false');
  }

  function setupInteractiveControls() {
    const trigger = $('studentAccountTrigger');
    const dropdown = $('accountDropdown');
    if (trigger && dropdown) {
      trigger.addEventListener?.('click', event => {
        event?.stopPropagation?.();
        const opening = dropdown.hidden;
        dropdown.hidden = !opening;
        trigger.setAttribute?.('aria-expanded', String(opening));
      });
      const closeWhenOutside = event => {
        if (!dropdown.hidden && !event?.target?.closest?.('.student-account-menu')) closeAccountMenu();
      };
      document.addEventListener?.('click', closeWhenOutside);
      document.addEventListener?.('focusin', closeWhenOutside);
      document.addEventListener?.('keydown', event => {
        if (event?.key === 'Escape' && !dropdown.hidden) {
          closeAccountMenu();
          trigger.focus?.();
        }
      });
    }

    const filterToggle = $('studentHistoryFilterToggle');
    const advancedFilters = $('studentHistoryAdvancedFilters');
    if (filterToggle && advancedFilters) {
      filterToggle.addEventListener('click', () => {
        const open = advancedFilters.classList.toggle('is-open');
        filterToggle.setAttribute('aria-expanded', String(open));
      });
    }

    $('studentAttendanceRows')?.addEventListener('click', event => {
      if (!event.target.closest?.('[data-reset-history]')) return;
      if ($('studentAttendanceDate')) $('studentAttendanceDate').value = 'ALL';
      if ($('studentAttendanceScopeFilter')) $('studentAttendanceScopeFilter').value = 'ALL';
      if ($('studentAttendanceSubject')) $('studentAttendanceSubject').value = 'ALL';
      if ($('studentAttendanceSearch')) $('studentAttendanceSearch').value = '';
      if ($('studentLateFilter')) $('studentLateFilter').checked = false;
      historyPage = 0;
      renderAttendance();
    });

    const scanButton = $('studentScanQr');
    const scannerCard = $('studentQrScannerCard');
    const scannerHeading = $('studentScannerHeading');
    let scanTrigger = scanButton;
    scanButton?.addEventListener('click', () => {
      scanTrigger = scanButton;
      if (scannerCard && !scannerCard.hidden) {
        scannerHeading?.focus({ preventScroll: true });
        scannerHeading?.scrollIntoView({ block: 'start' });
      }
    });
    $('studentQrStop')?.addEventListener('click', () => {
      if (scannerCard?.hidden) scanTrigger?.focus();
    });
    $('studentBottomScanBtn')?.addEventListener('click', event => {
      if (scanButton && !scanButton.disabled) {
        scanButton.click();
        scanTrigger = event.currentTarget;
      } else {
        $('studentQrEntryTitle')?.scrollIntoView?.({ block: 'start' });
      }
    });

    const navLinks = typeof document.querySelectorAll === 'function' ? [...document.querySelectorAll('[data-student-nav]')] : [];
    for (const link of navLinks) {
      link.addEventListener('click', () => {
        const key = link.dataset.studentNav;
        for (const other of navLinks) {
          if (other.dataset.studentNav === key) other.setAttribute('aria-current', 'page');
          else other.removeAttribute('aria-current');
        }
      });
    }

    if (typeof MutationObserver === 'function') {
      const avatarNode = $('userAvatar');
      if (avatarNode) {
        new MutationObserver(syncMenuAvatar).observe(avatarNode, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      }
      for (const id of ['studentQrPendingCount', 'studentQrReviewCount']) {
        const node = $(id);
        if (node) new MutationObserver(syncPendingQueueVisuals).observe(node, { childList: true, characterData: true, subtree: true });
      }
    }

    window.addEventListener('online', () => updateConnectivityIndicators(true));
    window.addEventListener('offline', () => updateConnectivityIndicators(false));
    window.addEventListener('attendigo:connectivity-changed', event => {
      updateConnectivityIndicators(typeof event?.detail?.online === 'boolean' ? event.detail.online : undefined);
    });
    window.addEventListener('attendigo:live-activities-updated', event => {
      const count = Number(event?.detail?.activeCount || 0);
      if ($('studentLiveNowBadge')) $('studentLiveNowBadge').hidden = count === 0;
      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.student-nav-live-dot').forEach(dot => { dot.hidden = count === 0; });
      }
    });
    updateConnectivityIndicators();
    syncPendingQueueVisuals();
  }

  async function refresh() {
    const btn = $('studentRefresh');
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    closeAccountMenu();
    $('studentAccountTrigger')?.focus?.();
    document.dispatchEvent(new Event('attendigo:requests-changed'));
    try {
      await Promise.all([loadProfile(), !currentUser?.mustChangePassword ? loadAttendance() : Promise.resolve()]);
      if ($('studentPortalFeedback')) $('studentPortalFeedback').textContent = '';
      showToast('Student portal refreshed.');
    } catch (error) {
      if ($('studentPortalFeedback')) $('studentPortalFeedback').textContent = error.message;
      showToast(error.message || 'Could not refresh right now.');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  $('studentPasswordForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const saveBtn = $('studentSavePassword');
    if (saveBtn.disabled) return;
    const feedback = $('studentPasswordFeedback');
    const currentPassword = $('studentCurrentPassword').value;
    const newPassword = $('studentNewPassword').value;
    if (newPassword !== $('studentConfirmPassword').value) { feedback.textContent = 'The new passwords do not match.'; return; }
    if (newPassword.length < 12) { feedback.textContent = 'Use at least 12 characters for your new password.'; return; }
    const originalLabel = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    try {
      await api('/api/student/change-password', {method:'POST',body:JSON.stringify({currentPassword,newPassword})});
      currentUser.mustChangePassword = false;
      try { sessionStorage.setItem(userKey, JSON.stringify(currentUser)); } catch {}
      $('studentPasswordRequired').hidden = true;
      $('studentAttendanceSummary').hidden = false;
      $('studentAttendanceCard').hidden = false;
      window.StudentClassQrScanner?.enable(currentUser);
      void resumePendingClassQr();
      window.AttendigoClassroomLive?.mountStudent($('studentLiveActivity'), api);
      try {
        window.__attendigoVerifiedSession = { user: currentUser };
        void window.AttendigoOfflineLifecycle?.provisionAndSnapshot?.(currentUser);
      } catch {}
      $('studentPasswordForm').reset();
      feedback.textContent = 'Password changed successfully.';
      showToast('Password updated. Welcome to Attendigo!');
      await loadAttendance();
    } catch (error) { feedback.textContent = error.message; }
    finally { saveBtn.disabled = false; saveBtn.textContent = originalLabel; }
  });

  window.addEventListener('student-class-attendance-recorded', event => {
    const detail = event?.detail || {};
    showCheckinConfirmation(detail);
    if (!detail.pending) {
      showToast(detail.alreadyRecorded ? 'Attendance already recorded for this class.' : 'Class attendance confirmed!');
      void loadAttendance().catch(error => { if ($('studentPortalFeedback')) $('studentPortalFeedback').textContent = error.message; });
    } else {
      showToast(detail.needsReview ? 'Saved scan needs teacher review.' : 'Offline scan saved — will sync automatically.');
    }
    syncPendingQueueVisuals();
  });

  const resetHistory = () => { historyPage = 0; renderAttendance(); };
  $('studentAttendanceSearch')?.addEventListener('input', resetHistory);
  for (const id of ['studentAttendanceScopeFilter','studentAttendanceDate','studentAttendanceSubject','studentLateFilter','studentHistoryFrom','studentHistoryTo']) $(id)?.addEventListener('change', resetHistory);
  document.querySelectorAll?.('[data-student-history-metric]').forEach(link => {
    link.addEventListener('click', () => {
      const metric = link.dataset.studentHistoryMetric;
      $('studentAttendanceDate').value = 'ALL';
      $('studentAttendanceScopeFilter').value = ['CLASS','SCHOOL'].includes(metric) ? metric : 'ALL';
      $('studentAttendanceSubject').value = 'ALL';
      $('studentAttendanceSearch').value = '';
      $('studentLateFilter').checked = metric === 'LATE';
      const showAdvanced = ['LATE', 'CLASS', 'SCHOOL'].includes(metric);
      $('studentHistoryAdvancedFilters')?.classList.toggle('is-open', showAdvanced);
      $('studentHistoryFilterToggle')?.setAttribute('aria-expanded', String(showAdvanced));
      resetHistory();
    });
  });
  $('studentHistoryPrevious')?.addEventListener('click', () => { historyPage = Math.max(0, historyPage - 1); renderAttendance(); });
  $('studentHistoryNext')?.addEventListener('click', () => { historyPage++; renderAttendance(); });
  $('studentRefresh')?.addEventListener('click', refresh);
  $('studentLogout')?.addEventListener('click', async () => {
    const btn = $('studentLogout');
    if (btn.disabled) return;
    btn.disabled = true;
    try { await window.AttendigoOfflineLifecycle?.signOut?.(); } catch {}
    try { await api('/api/auth/logout', {method:'POST'}); } catch {}
    clearSession(); location.replace('/portal-login.html');
  });

  function hydrateFromOfflineContext(ctx) {
    const studentData = ctx?.snapshot?.data?.student || {};
    const school = ctx?.snapshot?.data?.school || {};
    const prof = studentData.profile || {};
    currentUser = ctx.user;
    profile = prof;
    applyIdentityDisplay({
      fullName: prof.fullName,
      schoolName: school.schoolName,
      studentId: prof.studentId || currentUser?.studentId,
      gradeLevel: prof.gradeLevel,
      section: prof.section
    });
    if ($('studentSpecialProgramValue')) {
      $('studentSpecialProgramValue').textContent = prof.specialProgramCode
        ? prof.specialProgramCode + ' — ' + prof.specialProgramName
        : 'Cached offline (reconnect for live details)';
    }
    $('studentPasswordRequired').hidden = true;
    $('studentAttendanceSummary').hidden = false;
    $('studentAttendanceCard').hidden = false;
    attendanceRecords = Array.isArray(studentData.recentAttendance) ? studentData.recentAttendance : [];
    historySource = {cached:true, snapshotDate:ctx.snapshot?.serverDate};
    updateSummaryMetrics(historySource);
    updateHistoryFilters();
    renderAttendance();
    if (window.StudentClassQrScanner) window.StudentClassQrScanner.enable(currentUser);
    void resumePendingClassQr();
    updateConnectivityIndicators();
    syncPendingQueueVisuals();
    document.querySelector?.('.student-page')?.removeAttribute('data-loading');
    $('studentPortalFeedback').textContent = ctx.snapshot
      ? 'Offline mode — showing cached attendance records. Offline class QR scans save securely on this device.'
      : 'Offline mode — reconnect once to download your cached attendance records.';
  }

  async function init() {
    setupInteractiveControls();
    let me;
    try {
      me = await api('/api/auth/me');
    } catch (error) {
      if (window.AttendigoInlineOffline?.hydrateNative) {
        const ctx = await window.AttendigoInlineOffline.hydrateNative();
        if (ctx && ctx.claims?.role === 'STUDENT') {
          hydrateFromOfflineContext(ctx);
          return;
        }
      }
      throw error;
    }
    window.AttendigoOfflineAccount?.record(me.user,me.expiresAt);
    if (me.user.role !== 'STUDENT') {
      const dest = window.AttendanceLoginRouting?.destinationForRole?.(me.user.role)
        || (me.user.role === 'PARENT' ? '/parent-portal.html' : me.user.role === 'PRINCIPAL' ? '/principal.html' : '/portal.html');
      location.replace(dest);
      return;
    }
    currentUser = me.user;
    mountStudentPhoto();
    // The class scanner depends on the verified session only, not on unrelated dashboard data.
    $('studentAttendanceSummary').hidden = Boolean(currentUser.mustChangePassword);
    $('studentAttendanceCard').hidden = Boolean(currentUser.mustChangePassword);
    $('studentPasswordRequired').hidden = !currentUser.mustChangePassword;
    if (!currentUser.mustChangePassword) {
      window.AttendigoClassroomLive?.mountStudent($('studentLiveActivity'), api);
      if (window.StudentClassQrScanner) { window.StudentClassQrScanner.enable(currentUser); void resumePendingClassQr(); }
      else $('studentQrReady').textContent = 'Scanner could not load. Reload this page to try again.';
    } else $('studentQrReady').textContent = 'Change your initial password below to use classroom QR attendance.';
    window.dispatchEvent(new CustomEvent('attendigo:help-identity-ready',{detail:{user:currentUser}}));
    try {
      sessionStorage.setItem(userKey, JSON.stringify(currentUser));
    } catch {}
    // Load the rest of the dashboard independently so an unavailable profile does not hide the scanner.
    const tasks = [loadProfile()];
    if (!currentUser.mustChangePassword) {
      $('studentActivityInsight').hidden = false;
      window.AttendigoInsights?.watch('studentActivityInsight', () => {
        if (!$('studentAttendanceCard')?.contains(document.activeElement)) return loadAttendance();
      }, {visibilityTarget: 'studentAttendanceCard'});
      tasks.push(loadAttendance());
    }
    const results = await Promise.allSettled(tasks);
    document.querySelector?.('.student-page')?.removeAttribute('data-loading');
    const failed = results.find(result => result.status === 'rejected');
    if (failed) $('studentPortalFeedback').textContent = failed.reason?.message || 'Some dashboard information could not be loaded.';
  }

  window.addEventListener('attendigo:connectivity-restored', () => {
    updateConnectivityIndicators();
    if (!currentUser || currentUser.mustChangePassword) return;
    void window.AttendigoOffline?.sync?.();
    void Promise.allSettled([loadProfile(), loadAttendance()]).then(() => {
      if ($('studentPortalFeedback')) $('studentPortalFeedback').textContent = '';
      syncPendingQueueVisuals();
    });
  });

  init().catch(error => {
    document.querySelector?.('.student-page')?.removeAttribute('data-loading');
    if ($('studentPortalFeedback')) $('studentPortalFeedback').textContent = error.message || 'Could not load the Student Portal.';
  });
})();
