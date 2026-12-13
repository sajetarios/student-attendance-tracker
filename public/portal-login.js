(() => {
  const form = document.getElementById('loginForm');
  const schoolMode = document.getElementById('schoolMode');
  const platformMode = document.getElementById('platformMode');
  const studentMode = document.getElementById('studentMode');
  const usernameLabel = document.getElementById('usernameLabel');
  const schoolCodeGroup = document.getElementById('schoolCodeGroup');
  const schoolCode = document.getElementById('schoolCode');
  const schoolCodeHint = document.getElementById('schoolCodeHint');
  const schoolCodeHelp = 'Enter your school code even when your browser fills in your password.';
  function clearSchoolCodeError() {
    schoolCode.removeAttribute('aria-invalid');
    schoolCodeHint.textContent = schoolCodeHelp;
    schoolCodeHint.classList.remove('error');
  }
  schoolCode.addEventListener('input', () => {
    if (schoolCode.value.trim()) clearSchoolCodeError();
  });
  const accountTypeHint = document.getElementById('accountTypeHint');
  const feedback = document.getElementById('loginFeedback');
  const button = document.getElementById('signInButton');
  const factorGroup = document.getElementById('loginFactorGroup');
  const factorInput = document.getElementById('loginFactor');
  function resetFactor() {
    if (!factorGroup || !factorInput) return;
    factorGroup.hidden = true;
    factorInput.value = '';
  }
  document.getElementById('username').addEventListener('input', resetFactor);
  schoolCode.addEventListener('input', resetFactor);
  let mode = 'school';
  let signingIn = false;
  const switchButton=document.createElement('button');
  switchButton.type='button';
  switchButton.textContent='Sign out current account and switch';
  switchButton.style.cssText='display:none;margin:12px auto;padding:10px 16px;border-radius:10px;cursor:pointer;';
  feedback.insertAdjacentElement('afterend',switchButton);
  switchButton.addEventListener('click',async()=>{
    switchButton.disabled=true;
    try{
      const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw Error('Could not sign out the previous account.');
      try{await window.AttendigoOfflineLifecycle?.signOut?.();}catch{}
      window.AttendigoOfflineAccount?.clear();
      sessionStorage.removeItem('schoolAttendance.accessToken');
      sessionStorage.removeItem('schoolAttendance.user');
      sessionStorage.removeItem('schoolAttendance.expiresAt');
      feedback.textContent='Previous account signed out. Enter the new account credentials and sign in.';
      switchButton.style.display='none';
    }catch(error){feedback.textContent=error.message;}
    finally{switchButton.disabled=false;}
  });

  const setMode = next => {
    mode = next;
    resetFactor();
    const isSchool = mode === 'school';
    const isStudent = mode === 'student';
    schoolMode.classList.toggle('active', isSchool);
    studentMode?.classList.toggle('active', isStudent);
    platformMode.classList.toggle('active', mode === 'platform');
    schoolMode.setAttribute('aria-pressed', String(isSchool));
    studentMode?.setAttribute('aria-pressed', String(isStudent));
    platformMode.setAttribute('aria-pressed', String(mode === 'platform'));
    schoolCodeGroup.hidden = mode === 'platform';
    schoolCode.disabled = mode === 'platform';
    schoolCode.setAttribute('aria-hidden', String(mode === 'platform'));
    document.getElementById('schoolAdminRecoveryLink').hidden = mode !== 'school';
    document.getElementById('parentRegistrationLink').hidden = !isSchool;
    document.getElementById('schoolAdminRecoveryForm').hidden = true;
    form.hidden = false;
    if (document.getElementById('firstPlatformSetupLink')) document.getElementById('firstPlatformSetupLink').hidden = mode !== 'platform';
    schoolCode.required = mode !== 'platform';
    clearSchoolCodeError();
    const usernameInput = document.getElementById('username');
    usernameInput.placeholder = isStudent ? 'Student ID (e.g. 26-00089 or 2600089)' : 'Enter your username';
    usernameInput.setAttribute('aria-label', isStudent ? 'Student ID or username' : 'Username');
    if (usernameLabel) { const nameText = usernameLabel.querySelector('span'); if (nameText) nameText.textContent = isStudent ? 'Student ID / username' : 'Username'; else usernameLabel.textContent = isStudent ? 'Student ID / username' : 'Username'; }
    if (accountTypeHint) accountTypeHint.textContent = isStudent
      ? 'Use your school-issued student ID or username.'
      : mode === 'platform'
        ? 'Super Admin: enter your platform username and password. School code is not required.'
        : 'For school staff and approved parents or guardians.';
    feedback.textContent = '';
    feedback.className = 'form-feedback';
    switchButton.style.display='none';
  };

  schoolMode.addEventListener('click', () => setMode('school'));
  studentMode?.addEventListener('click', () => setMode('student'));
  platformMode.addEventListener('click', () => {
    setMode('platform');
    document.getElementById('username').focus();
  });
  const loginParams=new URLSearchParams(window.location.search);
  // Lunch QR sign-in continuation stays in the fragment (never in query
  // parameters, cookie, localStorage, or analytics). Erase it immediately.
  const lunchContinuation=(()=>{
    const fragment=new URLSearchParams(window.location.hash.slice(1));
    window.history.replaceState(null,'',window.location.pathname+window.location.search);
    const id=String(fragment.get('lunchId')||'');
    const token=String(fragment.get('lunchToken')||'');
    if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
       !/^[a-zA-Z0-9_-]{43}$/.test(token))return null;
    return '/staff-lunch-checkin.html#'+new URLSearchParams({id,token}).toString();
  })();
  const isLunchStaff=role=>['TEACHER','DEPARTMENT_HEAD','SCHOOL_ADMIN'].includes(role);

  if(loginParams.get('mode')==='platform')setMode('platform');
  if(loginParams.get('mode')==='student')setMode('student');

  function openRecovery(prefillCode = '') {
    if (mode !== 'school') return;
    form.hidden = true;
    recoveryForm.hidden = false;
    document.getElementById('recoverSchoolCode').value = schoolCode.value.trim();
    document.getElementById('recoverUsername').value = document.getElementById('username').value.trim();
    if (prefillCode) document.getElementById('recoverCode').value = prefillCode;
    recoveryFeedback.textContent = '';
    document.getElementById(prefillCode ? 'recoverNewPassword' : 'recoverCode').focus();
  }
  const looksLikeRecoveryCode = value => /^[A-F0-9]{6}(?:[-\\s]?[A-F0-9]{6}){3}$/i.test(value.trim());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (signingIn || button.disabled) return;
    feedback.textContent = '';
    feedback.className = 'form-feedback';
    switchButton.style.display='none';
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    // A Super Admin recovery code is NOT a sign-in password.
    // Never submit a recovery-looking code to /login; failed attempts lock the account.
    if (mode === 'school' && looksLikeRecoveryCode(password)) {
      openRecovery(password.trim());
      const recFeedback = document.getElementById('recoveryFeedback');
      if (recFeedback) {
        recFeedback.className = 'form-feedback';
        recFeedback.textContent = 'This is a recovery code, not a temporary login password. Use it below to set a new password; a valid recovery also clears the temporary lock.';
      }
      return;
    }
    const payload = mode !== 'platform'
      ? { schoolCode: schoolCode.value.trim(), username, password }
      : { username, password };
    if (factorGroup && !factorGroup.hidden && factorInput) payload.factor = factorInput.value;
    if (mode !== 'platform' && !payload.schoolCode) {
      // Password managers often restore username/password but not the tenant code.
      schoolCode.setAttribute('aria-invalid', 'true');
      schoolCodeHint.textContent = 'Enter your school code to sign in.';
      schoolCodeHint.classList.add('error');
      feedback.textContent = 'School code is required for this account type.';
      feedback.className = 'form-feedback error';
      schoolCode.focus();
      return;
    }
    if (!username || !password) {
      feedback.textContent = 'Enter your username and password.';
      feedback.className = 'form-feedback error';
      document.getElementById(!username ? 'username' : 'password').focus();
      return;
    }

    signingIn = true;
    button.disabled = true;
    button.querySelector('span:first-child').textContent = 'Signing in…';
    try {
      const endpoint = mode === 'school' ? '/api/auth/school/login' : mode === 'student' ? '/api/auth/student/login' : '/api/auth/platform/login';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Attendigo-Cookie-Auth': '1' },
        cache: 'no-store',
        credentials: 'same-origin',
        body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (data.mfaRequired && (response.status === 202 || response.status === 401)) {
        if (!factorGroup || !factorInput) throw Error('Reload the sign-in page to enter your second factor.');
        factorInput.value = '';
        factorGroup.hidden = false;
        feedback.className = response.status === 401 ? 'form-feedback error' : 'form-feedback';
        feedback.textContent = data.error || 'Enter an authenticator or unused recovery code to finish signing in.';
        factorInput.focus();
        return;
      }
      if (!response.ok){
        if(response.status===409 && data.accountSwitchRequired) switchButton.style.display='block';
        const error = new Error(data.error || `Sign-in failed (${response.status}).`);
        if ([423, 429].includes(response.status)) {
          const seconds = Number(response.headers.get('Retry-After'));
          if (Number.isFinite(seconds) && seconds > 0) error.retryAfter = Math.ceil(seconds);
        }
        throw error;
      }
      if ((!data.cookieAuthenticated && !data.accessToken) || !data.user) throw new Error('The server returned an incomplete sign-in response.');

      // Browser sessions rely on HttpOnly __Host- cookies; never persist raw Bearer tokens in Web Storage.
      const destination = window.AttendanceLoginRouting?.destinationForRole(data.user.role);
      if (!destination) throw new Error(`This account has an unsupported role (${data.user.role || 'unknown'}). Please contact the school administrator.`);

      // Replace any prior account session only after the new credentials succeed.
      sessionStorage.removeItem('schoolAttendance.accessToken');
      sessionStorage.setItem('schoolAttendance.user', JSON.stringify(data.user));
      sessionStorage.setItem('schoolAttendance.expiresAt', data.expiresAt || '');
      window.AttendigoOfflineAccount?.record(data.user,data.expiresAt);
      if (mode === 'school' && data.user.mustChangePassword) {
        window.location.assign('/force-password-change.html');
        return;
      }
      const returnTo=loginParams.get('returnTo');
      if(mode==='student'&&data.user.role==='STUDENT'&&returnTo){
        try{
          const target=new URL(returnTo,window.location.origin);
          if(target.origin===window.location.origin&&target.pathname==='/class-qr-checkin.html'){
            window.location.assign(target.pathname+target.search);
            return;
          }
        }catch{}
      }
      if(lunchContinuation && isLunchStaff(data.user.role)) {
        window.location.replace(lunchContinuation);
        return;
      }
      // Open the native dashboard immediately after server authentication.
      // Offline authorization and encrypted snapshots prepare automatically
      // in the background inside the authenticated dashboard without blocking login.
      window.location.assign(destination);
    } catch (error) {
      const locked = mode === 'school' && /temporarily locked/i.test(error.message || '');
      feedback.textContent = locked
        ? 'Account temporarily locked after incorrect passwords. School Administrators can use a valid Super Admin recovery code through the recovery option below to reset their password and clear this lock; other users must wait for the lock to expire.'
        : (error.message || 'Unable to sign in. Check the local server connection.');
      if (error.retryAfter) {
        const minutes = Math.floor(error.retryAfter / 60);
        const seconds = error.retryAfter % 60;
        feedback.textContent += ` Retry after ${minutes ? minutes + 'm ' : ''}${seconds}s.`;
      }
      feedback.className = 'form-feedback error';
    } finally {
      signingIn = false;
      if (factorInput) factorInput.value = '';
      button.disabled = false;
      button.querySelector('span:first-child').textContent = 'Sign in';
    }
  });

  const recoveryForm=document.getElementById('schoolAdminRecoveryForm');
  const recoveryFeedback=document.getElementById('recoveryFeedback');
  document.getElementById('openSchoolAdminRecovery').addEventListener('click',()=>openRecovery());
  document.getElementById('cancelSchoolAdminRecovery').addEventListener('click',()=>{
    recoveryForm.hidden=true;form.hidden=false;recoveryForm.reset();
    recoveryFeedback.textContent='';
  });
  recoveryForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const submit=document.getElementById('recoverSubmit');
    if(submit.disabled)return;
    const payload={
      schoolCode:document.getElementById('recoverSchoolCode').value.trim(),
      username:document.getElementById('recoverUsername').value.trim(),
      recoveryCode:document.getElementById('recoverCode').value.trim(),
      newPassword:document.getElementById('recoverNewPassword').value,
      confirmPassword:document.getElementById('recoverConfirmPassword').value
    };
    if(payload.newPassword!==payload.confirmPassword){recoveryFeedback.className='form-feedback error';recoveryFeedback.textContent='New passwords do not match.';return;}
    submit.disabled=true;recoveryFeedback.className='form-feedback';recoveryFeedback.textContent='Checking recovery code…';
    try{
      const response=await fetch('/api/auth/school/recover-admin',{method:'POST',
        headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(payload)});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(data.error||'Password recovery failed.');
      recoveryForm.reset();recoveryForm.hidden=true;form.hidden=false;
      schoolCode.value=payload.schoolCode;document.getElementById('username').value=payload.username;
      feedback.className='form-feedback success';
      feedback.textContent='Password reset successful. Sign in with your new School Admin password.';
    }catch(error){recoveryFeedback.className='form-feedback error';recoveryFeedback.textContent=error.message;}
    finally{submit.disabled=false;document.getElementById('recoverNewPassword').value='';document.getElementById('recoverConfirmPassword').value='';}
  });

  // Only auto-restore an existing student session when student mode was requested.
  if(loginParams.get('mode')==='student'){
    fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'}).then(async response=>{
      if(!response.ok)return;
      const data=await response.json();
      window.AttendigoOfflineAccount?.record(data.user,data.expiresAt);
      if(data.user?.role!=='STUDENT'||data.user.mustChangePassword)return;
      const returnTo=loginParams.get('returnTo');
      if(returnTo){
        const target=new URL(returnTo,location.origin);
        if(target.origin===location.origin&&target.pathname==='/class-qr-checkin.html'){
          location.replace(target.pathname+target.search);return;
        }
      }
      location.replace('/student-portal.html');
    }).catch(()=>{});
  }
  const OFFLINE_ROLES = ['SCHOOL_ADMIN','DEPARTMENT_HEAD','PRINCIPAL','TEACHER','GATE_KEEPER','PARENT','STUDENT'];
  async function tryRestoreVerifiedOfflinePortal() {
    if (loginParams.has('switch') || loginParams.has('mode') || loginParams.has('returnTo') || lunchContinuation) return false;
    const store = window.AttendigoOfflineAuthorizationStore;
    const policy = window.AttendigoOfflineDashboardPolicy;
    const routing = window.AttendanceLoginRouting;
    if (!store?.authorize) return false;
    const matches = [];
    for (const role of OFFLINE_ROLES) {
      try {
        const claims = await store.authorize(role);
        const route = policy?.routeForRole?.(role) || routing?.destinationForRole?.(role);
        if (claims && claims.role === role && route) matches.push({ claims, route });
      } catch {}
    }
    if (matches.length !== 1) return false;
    window.location.replace(matches[0].route);
    return true;
  }

  // A normal visit to the sign-in URL from a new tab should restore the
  // server-verified browser session. When offline or the server is unreachable,
  // restore a uniquely verified signed device lease directly into its canonical
  // native portal route (never into an alternative offline dashboard).
  if ((!loginParams.has('mode') && !loginParams.has('switch') && !loginParams.has('returnTo')) || lunchContinuation) {
    if (navigator.onLine === false) {
      void tryRestoreVerifiedOfflinePortal().then(restored => {
        if (!restored && !feedback.textContent) {
          feedback.textContent = 'You are currently offline. Connect to the internet to sign in.';
          feedback.className = 'form-feedback';
        }
      });
    } else {
      fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
        .then(async response => {
          if (response.status >= 500) {
            await tryRestoreVerifiedOfflinePortal();
            return;
          }
          if (!response.ok) return;
          const data = await response.json();
          window.AttendigoOfflineAccount?.record(data.user,data.expiresAt);
          if (!data?.user || data.user.mustChangePassword) {
            if (data?.user?.mustChangePassword) {
              location.replace(String(data.user.role || '').toUpperCase() === 'STUDENT' ? '/student-portal.html' : '/force-password-change.html');
            }
            return;
          }
          const destination = window.AttendanceLoginRouting?.destinationForRole(data.user.role);
          if(lunchContinuation && isLunchStaff(data.user.role)) {
            location.replace(lunchContinuation);
            return;
          }
          if(lunchContinuation)return; // Never auto-open a staff QR as another account role.
          if (destination) location.replace(destination);
        })
        .catch(() => {
          void tryRestoreVerifiedOfflinePortal().then(restored => {
            if (!restored && navigator.onLine === false && !feedback.textContent) {
              feedback.textContent = 'You are currently offline. Connect to the internet to sign in.';
              feedback.className = 'form-feedback';
            }
          });
        });
    }
  }

  
  // Service-worker registration is owned by attendigo-install.js. On this
  // page it runs after idle time or explicit installation, never twice at
  // startup. The authenticated dashboard prepares offline access independently.

  // Fail closed: only enable the submit button after the POST-based JavaScript
  // handler and recovery listeners are registered. If JavaScript fails or is
  // blocked, a native GET login is never possible.
  button.disabled = false;
  if (feedback.textContent === 'Preparing secure sign-in…') feedback.textContent = '';
})();
