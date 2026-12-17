/* Attendigo universal inbox — intentionally no service-worker/private-record persistence. */
(async () => {
  'use strict';
  const tokenKey = 'schoolAttendance.accessToken';
  let token;try{token=sessionStorage.getItem(tokenKey);}catch{}
  // An HttpOnly browser cookie is authoritative, including after browser restarts.
  // Never trust a cached role when choosing a notification inbox.
  let verified;
  let useBearer = false;
  try {
    let response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401 && token) {
      response = await fetch('/api/auth/me', {
        credentials: 'same-origin', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
      });
      useBearer = response.ok;
    }
    if (!response.ok) return;
    verified = await response.json();
  } catch { return; }
  const user = verified?.user;
  if (!user) return;
  const anchor = document.querySelector('.topbar-right') ||
    document.querySelector('.student-actions') || document.querySelector('.parent-head') || (user.role==='PRINCIPAL'?document.querySelector('.top-actions'):null);
  if (!anchor) return;
  const inbox = user.role === 'PRINCIPAL' ? document.getElementById('principalInbox') : null;
  const inboxPage = inbox?.closest('#notificationsPanel');
  const base = user.role === 'SUPER_ADMIN' ? '/api/platform/notifications' : '/api/notifications';
  const shell = document.createElement('div');
  shell.className = 'universal-notifications';
  shell.innerHTML = '<button type="button" class="universal-bell" aria-label="Notifications" title="Notifications" aria-expanded="false" aria-controls="universalNotificationPanel">' +
    '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path stroke-linejoin="round" stroke-linecap="round" d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/></svg>' +
    '<span class="universal-bell-count" hidden></span></button>' +
    '<section id="universalNotificationPanel" class="universal-panel" aria-label="Notifications" hidden>' +
    '<div class="universal-panel-head"><div><strong>Notifications</strong><small>Requests, decisions and updates</small></div>' +
    '<button type="button" class="universal-refresh" aria-label="Refresh notifications" title="Refresh">↻</button></div>' +
    '<div class="universal-preview" role="status" aria-live="polite">Loading notifications…</div>' +
    '<p class="universal-feedback" role="status" aria-live="polite"></p>' +
    '<div class="universal-panel-actions"><button type="button" class="universal-read-all">Mark all read</button><button type="button" class="universal-delete-read">Delete read</button><button type="button" class="universal-view-all">View all</button></div>' +
    '</section>';
  if(anchor.querySelector('.universal-notifications'))return;
  anchor.prepend(shell);
  const live=document.createElement('div');live.setAttribute('role','status');live.setAttribute('aria-live','polite');live.style.cssText='position:fixed;bottom:20px;right:16px;z-index:9998;max-width:calc(100vw - 32px);padding:12px 16px;border-radius:12px;background:#174f91;color:#fff;box-shadow:0 4px 16px #0003;pointer-events:none';live.hidden=true;document.body.append(live);
  let liveTimer,initialized=false,lastSignature='',queuedRefresh=false;
  const bell = shell.querySelector('.universal-bell');
  const badge = shell.querySelector('.universal-bell-count');
  const panel = shell.querySelector('.universal-panel');
  const preview = shell.querySelector('.universal-preview');
  const panelStatus = shell.querySelector('.universal-feedback');
  let unread = 0, data = [], busy = false, removing = false, currentFilter = 'ALL', currentQuery = '', nextOffset = null;
  let modal = null, modalList = null, modalStatus = null;
  const text = (tag, cls, content) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    item.textContent = content ?? '';
    return item;
  };
  function updateCount(count) {
    unread = Math.max(0, Number(count) || 0);
    badge.hidden = unread === 0;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    bell.setAttribute('aria-label', unread ? unread + ' unread notifications' : 'Notifications');
  }
  async function api(path = '', options = {}, validator = null) {
    const headers = new Headers(options.headers || {});
    headers.delete('Authorization');
    if (validator?.tag) headers.set('If-None-Match', validator.tag);
    if (useBearer) {
      const key = sessionStorage.getItem(tokenKey);
      if (!key) throw Error('Your session has ended. Sign in to view notifications.');
      headers.set('Authorization', 'Bearer ' + key);
    }
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),12000);
    let res;try{res=await fetch(base+path,{...options,credentials:'same-origin',headers,cache:'no-store',signal:controller.signal});}finally{clearTimeout(timeout);}
    if (res.status === 304 && validator?.tag) return null;
    if (validator && res.ok) validator.tag = res.headers?.get?.('etag') || '';
    const value = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(res.status === 401 ? 'Session expired. Sign in again.' : value.error || 'Unable to load notifications.');
    return value;
  }
  const fmt = iso => {
    if (!iso) return '';
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) : '';
  };
  // Compact list timestamps; full date and year remain available in details and the title tooltip.
  const fmtShort = iso => {
    if (!iso) return '';
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return '';
    const day = date.toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
    const time = date.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});
    return day + ' · ' + time;
  };
  const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function isPendingCoverageOffer(item) {
    return item?.requestType === 'COVERAGE_ACK' && item.status === 'PENDING' &&
      user.role === 'TEACHER' && UUID_RE.test(String(item.requestId || ''));
  }
  async function respondCoverageOffer(item, decision, buttons, statusTarget) {
    const controls = Array.from(buttons || []);
    controls.forEach(b => { b.disabled = true; });
    try {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (useBearer) {
        const key = sessionStorage.getItem(tokenKey);
        if (!key) throw Error('Your session has ended. Sign in again to respond.');
        headers.set('Authorization', 'Bearer ' + key);
      }
      const res = await fetch('/api/class-coverage/requests/' + encodeURIComponent(item.requestId) + '/respond', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers,
        body: JSON.stringify({ decision })
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(res.status === 401 ? 'Session expired. Sign in again.' : out.error || 'Could not save coverage response.');
      const message = out.status === 'ACCEPTED'
        ? 'Confirmed coverage. Your teaching schedule has been updated.'
        : out.status === 'PROVISIONAL_ACCEPTED'
          ? 'Accepted — awaiting official approval. Your teaching schedule will update automatically once official approval is recorded.'
          : out.status === 'DECLINED'
            ? 'Coverage declined. Your Department Head has been notified.'
            : out.status === 'EXPIRED'
              ? 'This coverage request expired before class started.'
              : out.status === 'UNAVAILABLE'
                ? 'This coverage slot is no longer available. Your Department Head has been notified.'
                : 'Coverage response recorded.';
      if (statusTarget) statusTarget.textContent = message;
      else actionStatus(message);
      document.dispatchEvent(new Event('attendigo:requests-changed'));
      await refresh(false);
      return out;
    } catch (error) {
      if (statusTarget) statusTarget.textContent = error.message;
      else actionStatus(error.message);
      controls.forEach(b => { b.disabled = false; });
      return null;
    }
  }
  function isSchoolMemo(item) {
    return item?.requestType==='MEMORANDUM'&&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(item.requestId||''));
  }
  function statusText(item){
    const status=String(item.status||'');
    if(String(item.requestType||'').toUpperCase()==='LEAVE')return ({PENDING_HEAD:'Awaiting Department Head Recommendation',PENDING_ADMIN:'Awaiting Principal Approval',PENDING_EXTERNAL:'Awaiting Official Approval',REJECTED:'Disapproved',DECLINED_HEAD:'Declined by Department Head',CANCELLED:'Withdrawn'}[status]||status.replace(/_/g,' '));
    if(String(item.requestType||'').toUpperCase()==='COVERAGE_ACK')return ({PENDING:'Awaiting teacher response',PROVISIONAL_ACCEPTED:'Accepted — awaiting official approval',ACCEPTED:'Confirmed coverage',DECLINED:'Declined — replacement needed',UNAVAILABLE:'Unavailable — replacement needed',EXPIRED:'Expired',CANCELLED:'Cancelled'}[status]||status.replace(/_/g,' '));
    return status.replace(/_/g,' ');
  }
  // The principal dashboard uses sections, not the portal's data-view tabs.
  function weeklyTarget(item) {
    if (user.role !== 'PRINCIPAL' || navigator.onLine === false) return null;
    const nav = document.getElementById('principalOverviewNav');
    const panel = document.getElementById('overviewPanel');
    const host = document.getElementById('schoolInsights');
    const date = document.getElementById('reportDate');
    const department = document.getElementById('departmentFilter');
    if (!nav || nav.disabled || nav.hidden || !host || !panel?.contains(host) || host.hidden ||
        !date?.max || !department) return null;
    // Existing notifications store the covered period in their title. The API
    // summarizes the completed Monday–Sunday week BEFORE the selected date.
    const match = /^Weekly summary · (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(item.title);
    if (!match) return null;
    const start = new Date(match[1] + 'T00:00:00Z');
    const day = n => new Date(start.getTime() + n * 86400000).toISOString().slice(0,10);
    if (start.getUTCDay() !== 1 || day(0) !== match[1] || day(6) !== match[2]) return null;
    const selected = date.max < day(14) ? date.max : day(7);
    if (selected < day(7) || selected < date.min) return null;
    return {kind:'weeklyInsights', nav, panel, host, date, department, selected};
  }
  function openWeekly(target) {
    const {nav, panel, host, date, department, selected} = target;
    nav.click();
    if (panel.hidden) return false;
    date.value = selected;
    department.value = '';
    date.dispatchEvent(new Event('change', {bubbles:true}));
    host.tabIndex = -1;
    host.focus({preventScroll:true});
    host.scrollIntoView({block:'center'});
    return true;
  }
  function destination(item){
    if (item.actionUrl === '/principal.html#schoolInsights') return weeklyTarget(item);
    if(item.requestType==='CLASS_COVERAGE'&&item.status==='AWAITING_ACCEPTANCE')return null;
    if(item.requestType==='COVERAGE' && user.role==='DEPARTMENT_HEAD' && ['ACCEPTED','DECLINED','NEEDS_COVERAGE'].includes(item.status))return 'coverageMonitor';
    if(isSchoolMemo(item))return 'memo';
    if(item.requestType==='COVERAGE_ACK'&&['TEACHER','DEPARTMENT_HEAD'].includes(user.role))return 'coverageAck';
    if(item.requestType==='COVERAGE'&&user.role==='DEPARTMENT_HEAD'){
      const link=String(item.actionUrl||'');
      if(link.includes('leaveManagement')||/\bleave\b/i.test(String(item.title||'')+' '+String(item.body||'')))return 'coverageLeaveHead';
      if(link.includes('officialBusiness')||/\bofficial business\b|\bob\b/i.test(String(item.title||'')+' '+String(item.body||'')))return 'staffObOwn';
      return 'coverageAck';
    }
    if(['STAFF_OB','OFFICIAL_BUSINESS'].includes(item.requestType)&&user.role==='PRINCIPAL')return 'staffObPrincipal';
    if(['STAFF_OB','OFFICIAL_BUSINESS'].includes(item.requestType)&&['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(user.role))return 'staffObOwn';
    if(item.requestType==='GATE_EXCEPTION')return 'gateReview';
    if(item.requestType==='MISSING_SCAN'&&['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN','PRINCIPAL'].includes(user.role))return 'missingScan';
    if(item.requestType==='LUNCH_QR_REVIEW'){
      if(item.category==='APPROVAL'&&user.role==='DEPARTMENT_HEAD')return 'lunchReviewHead';
      if(item.category==='APPROVAL'&&user.role==='PRINCIPAL')return 'lunchReviewPrincipal';
      if(item.category==='REQUEST'&&['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(user.role))return 'lunchReviewOwn';
      return null;
    }
    if(item.requestType==='DEPARTMENT_LOCATION'&&user.role==='SCHOOL_ADMIN')return null;
    if(item.requestType==='DEPARTMENT_LOCATION'&&user.role==='DEPARTMENT_HEAD')return 'locationHead';
    if(user.role==='SCHOOL_ADMIN'&&item.category==='APPROVAL'&&item.requestType==='Profile photo')return 'photo';
    if(user.role==='SCHOOL_ADMIN'&&item.requestType==='Guardian verification')return 'parents';
    if(user.role==='SCHOOL_ADMIN'&&item.requestType==='Special-program')return 'specialAdmin';
    if(user.role==='TEACHER'&&item.requestType==='Special-program')return 'specialTeacher';
    const link=String(item.actionUrl||'');
    if(!/^\/(?:portal|student-portal|parent-portal|principal)\.html(?:#[A-Za-z0-9_-]+|\?view=[A-Za-z0-9_-]+)?$/.test(link))return null;
    const target=new URL(link,location.origin);
    const expected=user.role==='STUDENT'?'/student-portal.html':user.role==='PARENT'?'/parent-portal.html':user.role==='PRINCIPAL'?'/principal.html':'/portal.html';
    return target.pathname===expected?target:null;
  }
  function navigate(item) {
    const dest=destination(item);if(!dest)return false;
    if (dest.kind === 'weeklyInsights') return openWeekly(dest);
    const click=id=>{const el=document.getElementById(id);if(!el||el.hidden)return false;el.click();return true;};
    const go=view=>{const nav=document.querySelector('.nav-item[data-view="'+view+'"]');if(nav&&!nav.hidden){nav.click();return true;}return false;};
    if(dest?.hash==='#leaveApprovals'&&user.role==='PRINCIPAL'){const tab=document.querySelector('[data-section="priorities"]');if(!tab)return false;window.AttendigoLeaveInbox?.focusRequest?.(item.requestId);tab.click();document.getElementById('principalLeaveQueueButton')?.click();document.getElementById('leaveApprovals')?.scrollIntoView({block:'start'});return true;}
    if(dest==='staffObPrincipal'){const tab=document.querySelector('[data-section="priorities"]');if(!tab)return false;tab.click();document.getElementById(['PENDING','PENDING_ADMIN'].includes(item.status)?'principalObPending':'principalObHistory')?.click();document.getElementById('principalObApprovalList')?.scrollIntoView({block:'start'});return true;}
    if(dest==='staffObOwn')return go(user.role==='SCHOOL_ADMIN'?'myGateAttendance':'officialBusiness');
    if(dest==='coverageLeaveHead')return click('staffLeaveReviewNav');
    if(dest==='lunchReviewHead'){if(!go('lunchQrAdmin'))return false;document.getElementById('staffLunchPendingList')?.scrollIntoView({block:'center'});document.getElementById('staffLunchPendingRefresh')?.click();return true;}
    if(dest==='lunchReviewPrincipal'){const tab=document.querySelector('[data-section="priorities"]'),panel=document.getElementById('principalLunchReview');if(!tab||!panel)return false;tab.click();document.querySelector('.principal-review-shortcuts [aria-controls="principalLunchReview"]')?.click();panel.open=true;panel.scrollIntoView({block:'center'});return true;}
    if(dest==='lunchReviewOwn')return go('myGateAttendance');
    if(dest==='locationHead'){if(!go('lunchQrAdmin'))return false;document.getElementById('staffLunchHeadLocationCard')?.scrollIntoView({block:'center'});return true;}
    if(dest==='coverageMonitor'){
      if(!go('dashboard'))return false;
      const card=document.getElementById('teacherCoverageCard');
      const toggle=document.querySelector('#departmentHeadOverview [data-dh-coverage]');
      if(!card || card.hidden || !toggle)return false;
      if(!card.classList.contains('dh-coverage-expanded'))toggle.click();
      document.getElementById('coverageMyDepartmentTab')?.click();
      document.getElementById('refreshTeacherCoverage')?.click();
      card.scrollIntoView({block:'start'});
      return true;
    }
    if(dest==='parents')return go('parents');
    if(dest==='specialAdmin'){const shortcut=document.getElementById('adminProgramRequestsShortcut');if(shortcut){shortcut.click();return true;}return click('academicAdminNav');}
    if(dest==='specialTeacher'){if(!go('students'))return false;document.getElementById('mySpecialRequestsRefresh')?.scrollIntoView({block:'center'});return true;}
    if(dest==='photo'){const shortcut=document.getElementById('adminPhotoRequestsShortcut');if(shortcut){shortcut.click();return true;}return false;}
    if(dest==='gateReview'){
      return Promise.resolve(window.AttendigoMissingScansReady).then(()=>window.AttendigoGateReviews?.open(item.requestId)||false);
    }
    if(dest==='missingScan'){
      if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(item.requestId||'')))return false;
      return Promise.resolve(window.AttendigoMissingScans||window.AttendigoMissingScansReady)
        .then(module=>module?.open?module.open(null,item.requestId):false);
    }
    if(dest==='coverageAck'){if(!window.AttendigoCoverageRequests?.open)return false;window.AttendigoCoverageRequests.open();return true;}
    if(dest==='memo'){if(!window.AttendigoSchoolMemos?.open)return false;window.AttendigoSchoolMemos?.open?.(item.requestId);return true;}
    const view=dest.searchParams.get('view')||dest.hash.slice(1);
    if(dest.pathname!==location.pathname){location.assign(dest.pathname+dest.search+dest.hash);return true;}
    if(!view)return false;
    if(view==='studentAccounts')return click('studentAccountsTab')||go('studentAccounts');
    if(view==='guardians'){if(window.AttendigoGuardian?.openApprovals&&user.role==='SCHOOL_ADMIN'){window.AttendigoGuardian.openApprovals();return true;}return go('students');}
    if(view==='leaveManagement'){
      const review=item.category==='APPROVAL'&&['SCHOOL_ADMIN','DEPARTMENT_HEAD'].includes(user.role);
      if(window.AttendigoStaffLeave?.openRequest&&item.requestId)return window.AttendigoStaffLeave.openRequest(item.requestId,review);
      if(review)return click(user.role==='SCHOOL_ADMIN'?'staffLeaveNav':'staffLeaveReviewNav');
      return click('staffLeaveNav');
    }
    if(view==='specialPrograms')return user.role==='SCHOOL_ADMIN'?click('academicAdminNav'):go('students');
    return go(view);
  }
  let detail = null;
  function showDetails(item) {
    if (!detail) {
      detail = document.createElement('div');
      detail.className = 'universal-detail';
      detail.setAttribute('role', 'dialog');
      detail.setAttribute('aria-modal', 'true');
      detail.setAttribute('aria-label', 'Notification details');
      document.body.append(detail);
      detail.addEventListener('click', e => { if (e.target === detail) detail.hidden = true; });
    }
    const card = text('section', 'universal-detail-card', '');
    const heading = text('h2', null, item.title);
    const message = text('p', null, item.body);
    const when = text('small', 'universal-detail-when', fmt(item.updatedAt || item.createdAt));
    card.append(heading, message);
    if (item.status) {
      const status = statusText(item);
      card.append(text('p', 'universal-detail-status', 'Status: ' + status));
    }
    if (item.requestId) card.append(text('p', 'universal-detail-ref', 'Request reference: ' + item.requestId));
    card.append(when);
    const feedbackNote = text('p', 'universal-route-warning', '');
    feedbackNote.setAttribute('role', 'status');
    feedbackNote.setAttribute('aria-live', 'polite');
    feedbackNote.hidden = true;
    card.append(feedbackNote);
    const actions = text('div', 'universal-detail-actions', '');
    if (isPendingCoverageOffer(item)) {
      const acceptBtn = text('button', 'primary universal-coverage-accept', 'Accept Coverage');
      acceptBtn.type = 'button';
      const declineBtn = text('button', 'universal-coverage-decline', 'Decline');
      declineBtn.type = 'button';
      const handleDecision = async decision => {
        feedbackNote.hidden = false;
        const out = await respondCoverageOffer(item, decision, [acceptBtn, declineBtn], feedbackNote);
        if (out) {
          item.status = out.status || item.status;
          acceptBtn.remove();
          declineBtn.remove();
        }
      };
      acceptBtn.addEventListener('click', () => void handleDecision('ACCEPT'));
      declineBtn.addEventListener('click', () => void handleDecision('DECLINE'));
      actions.append(acceptBtn, declineBtn);
    }
    const closeButton = text('button', null, 'Close');
    closeButton.type = 'button';
    closeButton.addEventListener('click', () => { detail.hidden = true; bell.focus(); });
    actions.append(closeButton);
    const awaitingCoverage=user.role==='TEACHER'&&item.requestType==='CLASS_COVERAGE'&&item.status==='AWAITING_ACCEPTANCE';
    if(awaitingCoverage){
      const feedback=text('p','universal-route-warning','');feedback.setAttribute('role','status');card.append(feedback);
      const controls=[];
      for(const [decision,label] of [['ACCEPT','Accept cover'],['DECLINE','Decline cover']]){
        const control=text('button',decision==='ACCEPT'?'primary':null,label);control.type='button';controls.push(control);
        control.addEventListener('click',async()=>{
          if(control.disabled)return;
          if(decision==='DECLINE'&&!await window.AppDialog.confirm('Decline this class coverage? Your Department Head will need to assign another teacher.',{title:'Decline coverage',confirmText:'Decline'}))return;
          controls.forEach(b=>b.disabled=true);
          try{const result=await api('/'+encodeURIComponent(item.notificationId)+'/coverage-response',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})});
            showDetails({...item,status:result.status});document.dispatchEvent(new Event('attendigo:requests-changed'));await refresh(false);
          }catch(error){feedback.textContent=error.message;controls.forEach(b=>b.disabled=false);}
        });actions.append(control);
      }
    }
    if (destination(item) && !awaitingCoverage) {
      const goto = text('button', isPendingCoverageOffer(item) ? '' : 'primary', isSchoolMemo(item)?'Read memorandum':item.requestType==='COVERAGE_ACK'?'Open coverage requests':'Open related module');
      goto.type = 'button';
      goto.addEventListener('click', async () => {
        if(goto.disabled)return;goto.disabled=true;
        try{if(await navigate(item)){detail.hidden=true;return;}
          throw Error('This module is unavailable for your current account.');
        }catch(e){feedbackNote.hidden=false;feedbackNote.textContent=e.message||'Unable to open the request.';}
        finally{goto.disabled=false;}
      });
      actions.append(goto);
    }
    const removeButton = text('button', 'universal-detail-delete', 'Delete');
    removeButton.type = 'button';
    removeButton.addEventListener('click', async () => {
      if (await deleteOne(item, removeButton)) { detail.hidden = true; bell.focus(); }
    });
    if(!awaitingCoverage && !isPendingCoverageOffer(item))actions.append(removeButton);
    card.append(actions);
    detail.replaceChildren(card);
    detail.hidden = false;
    const primaryCoverageAction = actions.querySelector('.universal-coverage-accept');
    if (primaryCoverageAction) primaryCoverageAction.focus();
    else closeButton.focus();
  }
  let openingItem=false;
  async function openItem(item) {
    if(openingItem)return;
    openingItem=true;
    closePanel();
    if (modal && !inbox) modal.hidden = true;
    try {
      const receipt = item.readAt ? null : api('/' + encodeURIComponent(item.notificationId) + '/read', {method: 'PATCH'}).catch(() => {});
      const weekly = item.actionUrl === '/principal.html#schoolInsights';
      if (!weekly) await receipt;
      // Direct navigation for recognized, role-scoped destinations. Keep informational
      // messages and unavailable or removed destinations readable as a safe fallback.
      let opened=false;
      try { opened=Boolean(await navigate(item)); } catch {}
      if(!opened)showDetails(item);
      if (weekly) {
        void Promise.resolve(receipt).then(() => refresh(false)).catch(() => {});
        return;
      }
      await refresh(false).catch(() => {});
    }finally{openingItem=false;}
  }
  function actionStatus(message) {
    const dest = modal && !modal.hidden ? modalStatus : panelStatus;
    if (dest) dest.textContent = message;
  }
  async function deleteOne(item, control) {
    if (removing) return false;
    removing = true;
    if (control) control.disabled = true;
    try {
      if (!await window.AppDialog.confirm('Delete this notification? This does not remove any related school records or decisions.',{title:'Delete notification',confirmText:'Delete',variant:'danger'})) return false;
      await api('/' + encodeURIComponent(item.notificationId) , { method: 'DELETE' });
      await refresh(false);
      actionStatus('Notification deleted.');
      return true;
    } catch (error) {
      actionStatus(error.message);
      return false;
    } finally {
      removing = false;
      if (control) control.disabled = false;
    }
  }
  async function deleteRead() {
    if (removing) return;
    removing = true;
    try {
      if (!await window.AppDialog.confirm('Delete all READ notifications from your inbox? Unread messages will be kept.',{title:'Delete read notifications',confirmText:'Delete read',variant:'danger'})) return;
      const result = await api('/delete-read', { method: 'POST' });
      await refresh(false);
      actionStatus(result.deleted ? result.deleted + ' read notification(s) deleted.' : 'No read notifications to delete.');
    } catch (error) {
      actionStatus(error.message);
    } finally { removing = false; }
  }
  function makeItem(item) {
    const actionableCoverage = isPendingCoverageOffer(item);
    const row = document.createElement('div');
    row.className = 'universal-notice-row' + (actionableCoverage ? ' is-coverage-pending' : '');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'universal-notice' + (!item.readAt ? ' is-unread' : '');
    const glyph = item.status === 'APPROVED' || item.status === 'ACCEPTED' || item.status === 'PROVISIONAL_ACCEPTED' ? '✓' :
      item.status === 'REJECTED' || item.status === 'DECLINED' || item.status === 'UNAVAILABLE' || item.status === 'EXPIRED' ? '!' :
      item.category === 'SYSTEM' ? '⚙' : item.category === 'APPROVAL' ? '⌛' : '●';
    button.append(text('span', 'universal-notice-icon', glyph));
    const content = text('span', 'universal-notice-content', '');
    content.append(
      text('strong', 'universal-notice-title', item.title),
      text('small', 'universal-notice-excerpt', item.body)
    );
    const meta = text('span', 'universal-notice-meta', '');
    // System events already state their action in the title; avoid repeating CREATED, etc.
    if (item.status && String(item.category || '').toUpperCase() !== 'SYSTEM')
      meta.append(text('span', 'universal-notice-tag', statusText(item)));
    const stamp = text('time', 'universal-notice-time', fmtShort(item.updatedAt || item.createdAt));
    stamp.dateTime = item.updatedAt || item.createdAt || '';
    stamp.title = fmt(item.updatedAt || item.createdAt);
    meta.append(stamp);
    content.append(meta);
    button.append(content);
    button.setAttribute('aria-label', 'View notification: ' + item.title);
    button.title = destination(item) ? 'Open related record' : 'Open notification';
    button.addEventListener('click', () => openItem(item));
    const removeButton = text('button', 'universal-delete', '✕');
    removeButton.type = 'button';
    removeButton.title = 'Delete notification';
    removeButton.setAttribute('aria-label', 'Delete notification: ' + item.title);
    removeButton.addEventListener('click', () => deleteOne(item, removeButton));
    const awaitingClassCoverage = user.role === 'TEACHER' && item.requestType === 'CLASS_COVERAGE' && item.status === 'AWAITING_ACCEPTANCE';
    row.append(button);
    if (!actionableCoverage && !awaitingClassCoverage) row.append(removeButton);
    if (actionableCoverage) {
      const inlineActions = document.createElement('div');
      inlineActions.className = 'universal-coverage-inline-actions';
      const acceptBtn = text('button', 'universal-coverage-accept', 'Accept Coverage');
      acceptBtn.type = 'button';
      const declineBtn = text('button', 'universal-coverage-decline', 'Decline');
      declineBtn.type = 'button';
      acceptBtn.addEventListener('click', () => void respondCoverageOffer(item, 'ACCEPT', [acceptBtn, declineBtn]));
      declineBtn.addEventListener('click', () => void respondCoverageOffer(item, 'DECLINE', [acceptBtn, declineBtn]));
      inlineActions.append(acceptBtn, declineBtn);
      row.append(inlineActions);
    }
    return row;
  }
  function fillList(root, items, emptyText) {
    root.replaceChildren();
    if (!items.length) root.append(text('p', 'universal-empty', emptyText));
    else items.forEach(item => root.append(makeItem(item)));
  }
  let notificationPollFailures = 0;
  let previousPage = null;
  let quietPolls = 0;
  let lastAttempt = 0;
  async function refresh(showError = true, automatic = false) {
    if(document.hidden||navigator.onLine===false){
      if(inbox && !inboxPage.hidden && navigator.onLine===false)modalStatus.textContent='Connect to refresh notifications.';
      return;
    }
    // A mobile resume often emits pageshow, focus and visibilitychange together.
    // Only automatic reads can be dropped. Changes and user actions still queue.
    if (automatic && (busy || Date.now() - lastAttempt < 2000)) return;
    if(busy){queuedRefresh=true;return;}
    if (!automatic) quietPolls = 0;
    lastAttempt = Date.now();
    busy = true;
    try {
      const params = new URLSearchParams({ limit: modal && !modal.hidden ? '25' : '6',
        filter: currentFilter, q: currentQuery });
      const path = '?' + params.toString();
      const validator = { path, tag: automatic && previousPage?.path === path ? previousPage.tag : '' };
      const result = await api(path, {}, validator);
      notificationPollFailures = 0;
      if (result === null) {
        quietPolls = Math.min(3, quietPolls + 1);
        return;
      }
      quietPolls = 0;
      const count=Number(result.unreadCount)||0;
      const signature=JSON.stringify([count,(result.notifications||[]).map(n=>[n.notificationId,n.updatedAt,n.readAt])]);
      if(initialized&&count>unread){live.textContent=(count-unread)+' new notification'+(count-unread===1?'':'s')+' · Open the bell to view.';live.hidden=false;clearTimeout(liveTimer);liveTimer=setTimeout(()=>{live.hidden=true;},5000);}
      if(signature!==lastSignature){document.dispatchEvent(new Event('attendigo:notifications-updated'));lastSignature=signature;}
      initialized=true;
      data = result.notifications || [];
      updateCount(result.unreadCount);
      nextOffset = result.nextOffset;
      if (!inbox) fillList(preview, data.slice(0, 6), 'You are all caught up.');
      if (modal && !modal.hidden) {
        if (inbox) {
          modal.querySelector('.universal-read-center').disabled = count === 0;
          modal.querySelector('.universal-delete-read-center').disabled = !data.length && !currentQuery && currentFilter === 'ALL';
        }
        fillList(modalList, data, inbox && currentFilter === 'ALL' && !currentQuery ? 'You are all caught up.' : 'No notifications match this filter.');
        modal.querySelector('.universal-load-more').hidden = nextOffset == null;
      }
      previousPage = validator;
    } catch (error) {
      previousPage = null;
      quietPolls = 0;
      notificationPollFailures = Math.min(3, notificationPollFailures + 1);
      if (showError || (inbox && !inboxPage.hidden)) {
        preview.textContent = error.message;
        if (modalStatus) modalStatus.textContent = error.message;
      }
    } finally { busy = false;if(queuedRefresh){queuedRefresh=false;void refresh(false);} }
  }
  async function more() {
    if (busy || nextOffset == null) return;
    busy = true;
    try {
      const params = new URLSearchParams({ limit: '25', filter: currentFilter, q: currentQuery, offset: String(nextOffset) });
      const result = await api('?' + params);
      data.push(...(result.notifications || []));
      updateCount(result.unreadCount);
      nextOffset = result.nextOffset;
      fillList(modalList, data, inbox && currentFilter === 'ALL' && !currentQuery ? 'You are all caught up.' : 'No notifications match this filter.');
      modal.querySelector('.universal-load-more').hidden = nextOffset == null;
    } catch (e) { modalStatus.textContent = e.message; }
    finally {
      busy = false;
      previousPage = null;
      if (queuedRefresh) { queuedRefresh = false; void refresh(false); }
    }
  }
  const closePanel = () => { panel.hidden = true; bell.setAttribute('aria-expanded', 'false'); };
  bell.addEventListener('click', () => {
    if (inbox) {
      document.querySelector('[data-section="notifications"]').click();
      document.getElementById('principalInboxHeading').focus();
      return;
    }
    panel.hidden = !panel.hidden;
    bell.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) refresh();
  });
  shell.querySelector('.universal-refresh').addEventListener('click', () => refresh());
  async function markAll() {
    try {
      await api('/read-all', { method: 'POST' });
      updateCount(0);
      await refresh();
    } catch (e) { actionStatus(e.message); }
  }
  shell.querySelector('.universal-read-all').addEventListener('click', markAll);
  shell.querySelector('.universal-delete-read').addEventListener('click', deleteRead);
  function makeCenter() {
    if (modal) return;
    modal = inboxPage || document.createElement('section');
    if (!inbox) {
      modal.className = 'universal-center';
      modal.hidden = true;
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-label', 'Notification center');
    }
    const content = inbox || modal;
    content.innerHTML = '<div class="universal-center-card"><div class="universal-center-head">' +
      '<div><h2>Notification Center</h2><p>Track your requests and decisions.</p></div>' +
      '<button class="universal-center-close" type="button" aria-label="Close notifications">✕</button></div>' +
      '<div class="universal-center-controls"><label>Search notifications<input class="universal-search" type="search" maxlength="100" placeholder="Search notifications"></label>' +
      '<label>Category<select class="universal-filter"><option value="ALL">All</option><option value="UNREAD">Unread</option><option value="REQUEST">Requests</option><option value="APPROVAL">Approvals</option><option value="SYSTEM">System updates</option></select></label></div>' +
      '<div class="universal-center-list"></div><p class="universal-center-status" role="status" aria-live="polite"></p>' +
      '<div class="universal-center-actions"><button type="button" class="universal-read-center">Mark all read</button>' +
      '<button type="button" class="universal-delete-read-center">Delete read</button>' +
      '<button type="button" class="universal-load-more" hidden>Load more</button></div></div>';
    if (inbox) {
      const card = inbox.querySelector('.universal-center-card');
      card.querySelector('.universal-center-head').remove();
      card.replaceWith(...card.childNodes);
    } else document.body.append(modal);
    modalList = modal.querySelector('.universal-center-list');
    modalStatus = modal.querySelector('.universal-center-status');
    modal.querySelector('.universal-center-close')?.addEventListener('click', closeCenter);
    if (!inbox) modal.addEventListener('click', event => { if (event.target === modal) closeCenter(); });
    modal.querySelector('.universal-filter').addEventListener('change', e => {
      currentFilter = e.target.value; refresh();
    });
    let searchTimer = null;
    modal.querySelector('.universal-search').addEventListener('input', e => {
      currentQuery = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => refresh(), 300);
    });
    modal.querySelector('.universal-read-center').addEventListener('click', markAll);
    modal.querySelector('.universal-delete-read-center').addEventListener('click', deleteRead);
    modal.querySelector('.universal-load-more').addEventListener('click', more);
  }
  function closeCenter() { if (modal) modal.hidden = true; bell.focus(); }
  shell.querySelector('.universal-view-all').addEventListener('click', () => {
    makeCenter();
    closePanel();
    modal.hidden = false;
    modalStatus.textContent = '';
    refresh();
    modal.querySelector('.universal-center-close').focus();
  });
  document.addEventListener('pointerdown', e => {
    if (!shell.contains(e.target) && !panel.hidden) closePanel();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { if (detail && !detail.hidden) { detail.hidden = true; bell.focus(); } else if (!inbox && modal && !modal.hidden) closeCenter(); else closePanel(); }
  });
  document.addEventListener('attendigo:requests-changed', () => refresh(false));
  const resume = () => refresh(false, true);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('online', () => { lastAttempt = 0; void resume(); });
  window.addEventListener('pageshow', resume);
  // Spread automatic polls across clients; never queue a poll behind an active
  // request. Manual refresh and request-change events remain immediate.
  function scheduleNotificationPoll() {
    const baseDelay = Math.min(60000, 10000 * (2 ** notificationPollFailures));
    // Slow down only after three identical polls with an empty, closed bell.
    const quiet = quietPolls >= 3 && unread === 0 && panel.hidden &&
      (!modal || modal.hidden) && (!inboxPage || inboxPage.hidden);
    const delay = Math.max(baseDelay, quiet ? 20000 : 0) + Math.floor(Math.random() * 2000);
    setTimeout(async () => {
      if (!document.hidden && navigator.onLine !== false && !busy) {
        await refresh(false, true);
      }
      scheduleNotificationPoll();
    }, delay);
  }
  if (inbox) {
    makeCenter();
    modalList.textContent = 'Loading notifications…';
    bell.removeAttribute('aria-expanded');
    bell.setAttribute('aria-controls', 'notificationsPanel');
    document.addEventListener('attendigo:principal-inbox-open', () => refresh());
  }
  scheduleNotificationPoll();
  refresh(false);
})();
