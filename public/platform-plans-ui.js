window.attendigoStaffIdentity.then(user => {
  'use strict';
  const $ = id => document.getElementById(id);
  if (user?.role !== 'SUPER_ADMIN' || !$('platformSchoolPlanForm')) return;

  const featureGroups = [
    ['Students & attendance', {
      student_management: 'Student management',
      manual_attendance: 'Manual attendance',
      qr_attendance: 'QR attendance',
      offline_sync: 'Offline attendance sync'
    }],
    ['Teaching & schedules', { timetable: 'Timetable', planner: 'Teacher planner' }],
    ['Communication', { parent_portal: 'Parent portal', sms_notifications: 'Text message notifications' }],
    ['Reporting & branding', { advanced_analytics: 'Advanced reports', custom_branding: 'School branding' }]
  ];
  const starterFeatures = new Set([
    'student_management', 'manual_attendance', 'qr_attendance', 'offline_sync',
    'timetable', 'planner', 'parent_portal'
  ]);
  const statuses = {
    TRIAL: ['Trial', 'The school is trying out this plan.'],
    ACTIVE: ['Active', 'The school can use the tools included in its settings.'],
    GRACE: ['Grace period', 'The school keeps access while its renewal is pending.'],
    EXPIRED: ['Expired', 'Some tools, including text messages and the teacher planner, are turned off.'],
    SUSPENDED: ['Suspended', 'Some tools, including text messages and the teacher planner, are turned off.']
  };
  const school = $('platformPlansSchool');
  const schoolSettings = $('platformSchoolPlanSettings');
  const schoolForm = $('platformSchoolPlanForm');
  const plan = $('platformPlansPlan');
  const status = $('platformPlansStatus');
  const end = $('platformPlansEnd');
  const features = $('platformPlansFeatures');
  const refresh = $('platformPlansRefresh');
  const template = $('platformTemplateSelect');
  const templateForm = $('platformTemplateForm');
  const templateFeatures = $('platformTemplateFeatures');
  const templateCode = $('platformTemplateCode');
  const templateName = $('platformTemplateName');
  const templatePrice = $('platformTemplatePrice');
  const templateStudents = $('platformTemplateStudents');
  const templateSms = $('platformTemplateSms');
  const templateActive = $('platformTemplateActive');
  const dateValue = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila', dateStyle: 'short' });
  const readableDate = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' });
  const dateTime = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
  const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 2 });
  let plans = [], subscriptions = [], schools = [];
  let selectedSchool = '', selectedTemplate = '', ready = false, busy = false;
  let schoolChanged = false, templateChanged = false;
  const draftOverrides = new Map();
  let featurePlan = '';
  let summaryRequest = 0;
  const renewalQueue=element('section','','surface-card section-card');
  renewalQueue.append(element('h3','Renewal follow-up'),element('p','Active schools ending within 14 days or already ended. This list does not change access or send payment demands.'));
  const renewalRows=element('div','Loading renewal records…');renewalQueue.append(renewalRows);
  $('platformSubscriptionCounters').after(renewalQueue);

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function feedback(id, text, error = false) {
    const node = $(id);
    node.textContent = text;
    node.classList.toggle('error', error);
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      cache: 'no-store',
      headers: options.body ? { 'Content-Type': 'application/json' } : {}
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(result.error || 'The request failed. Please try again.');
    return result;
  }

  function setBusy(value) {
    busy = value;
    refresh.disabled = busy;
    school.disabled = template.disabled = busy || !ready;
    schoolSettings.inert = templateForm.inert = busy || !ready;
    $('platformPlansSave').disabled = busy || !ready || !plans.some(item => item.planId === plan.value && item.active);
    $('platformTemplateSave').disabled = busy || !ready;
  }

  async function loadSummary() {
    const request = ++summaryRequest;
    const counters = $('platformSubscriptionCounters');
    const history = $('platformSubscriptionHistory');
    try {
      const data = await api('/api/platform/subscriptions/summary');
      if (request !== summaryRequest) return;
      const metrics = [
        ['assignedSchools', 'Schools with a plan'],
        ['trials', 'On trial'],
        ['activeSubscriptions', 'Marked active'],
        ['renewingSoon', 'Ending in 14 days'],
        ['needsAttention', 'Expired or suspended'],
        ['configuredMrrPhp', 'Active plan MRR (not cash)']
      ];
      counters.replaceChildren(...metrics.map(([key, label]) => {
        const group = element('div');
        group.append(element('dt', label), element('dd', key==='configuredMrrPhp'&&Number.isFinite(data.summary[key])?money.format(data.summary[key]):String(data.summary[key] ?? '—')));
        return group;
      }));
      $('platformSubscriptionStatus').textContent = '';
      const rows=data.renewals||[];
      renewalRows.replaceChildren(...rows.map(item=>{
        const row=element('div','','platform-feature-row');
        row.append(element('span',item.schoolName+' · '+item.planName+' · '+(statuses[item.status]?.[0]||item.status)+' · '+readableDate.format(new Date(item.endsAt))));
        const open=element('button','Open subscription','secondary-button');open.type='button';
        open.onclick=()=>{if(!ready||busy)return;if(!schools.some(s=>s.schoolId===item.schoolId))return;school.value=item.schoolId;school.dispatchEvent(new Event('change'));school.focus();school.scrollIntoView({block:'nearest'});};
        row.append(open);return row;
      }));
      if(!rows.length)renewalRows.textContent='No subscriptions require renewal follow-up.';
      else if(rows.length===100)renewalRows.append(element('p','Showing the first 100 renewal records.'));
      
      if (!data.history?.length) {
        history.textContent = 'No subscription changes yet.';
        return;
      }
      const table = element('table');
      const header = table.createTHead().insertRow();
      for (const label of ['Date (Philippine time)', 'School', 'Changed by', 'Plan', 'Status']) {
        const cell = element('th', label);
        cell.scope = 'col';
        header.append(cell);
      }
      const body = table.createTBody();
      for (const entry of data.history) {
        const row = body.insertRow();
        const changedPlan = plans.find(item => item.planId === entry.details?.planId);
        for (const value of [
          dateTime.format(new Date(entry.createdAt)), entry.schoolName || 'Deleted school',
          entry.actorName || 'Super Admin', changedPlan?.name || '—',
          statuses[entry.details?.status]?.[0] || 'Updated'
        ]) row.insertCell().textContent = value;
      }
      history.replaceChildren(table);
    } catch {
      if (request !== summaryRequest) return;
      counters.replaceChildren();
      $('platformSubscriptionStatus').textContent = 'Subscription totals are unavailable. Select Refresh to try again.';
      history.textContent = 'Change history is unavailable.';
      renewalRows.textContent='Renewal records unavailable. Select Refresh to retry.';
    }
  }

  function renderFeatureGroups(root, renderControl) {
    root.replaceChildren(...featureGroups.map(([group, labels]) => {
      const fieldset = element('fieldset', '', 'platform-feature-group');
      fieldset.append(element('legend', group));
      for (const [key, label] of Object.entries(labels)) fieldset.append(renderControl(key, label));
      return fieldset;
    }));
  }

  function readOverrides() {
    return Object.fromEntries([...features.querySelectorAll('select[data-feature]')]
      .filter(input => input.value !== '').map(input => [input.dataset.feature, input.value === 'true']));
  }

  function updateFeatureCount() {
    const count = Object.keys(readOverrides()).length;
    $('platformFeatureCount').textContent = count ? '(' + count + ' custom)' : '(uses plan defaults)';
  }

  function renderFeatures() {
    featurePlan = plan.value;
    const currentPlan = plans.find(item => item.planId === featurePlan);
    $('platformSchoolFeatures').hidden = !currentPlan;
    if (!currentPlan) {
      features.replaceChildren();
      return;
    }
    const overrides = draftOverrides.get(featurePlan) || {};
    renderFeatureGroups(features, (key, label) => {
      const wrapper = element('label', '', 'platform-feature-choice');
      const select = element('select');
      const included = currentPlan.features?.[key] === true;
      select.dataset.feature = key;
      select.append(new Option(included ? 'Use plan · Allowed' : 'Use plan · Restricted', ''),
        new Option('Allow for this school', 'true'), new Option('Restrict for this school', 'false'));
      select.value = Object.hasOwn(overrides, key) ? String(overrides[key]) : '';
      wrapper.append(element('span', label), select);
      return wrapper;
    });
    updateFeatureCount();
  }

  function updateStatusHint() {
    const chosen = plans.find(item => item.planId === plan.value);
    const saved = subscriptions.find(item => item.schoolId === selectedSchool);
    $('platformPlanStatusHint').textContent = chosen && !chosen.active
      ? 'This plan is unavailable for assignment. Choose an available plan to save changes.'
      : chosen && saved && chosen.planId !== saved.planId
        ? 'The new plan starts with its own feature defaults. Review feature access before saving.'
        : statuses[status.value]?.[1] || '';
  }

  function fillPlanChoices(value, savedPlan) {
    const choices = plans.filter(item => item.active || item.planId === savedPlan || item.planId === value);
    plan.replaceChildren(new Option('Select a plan', ''), ...choices.map(item => new Option(
      item.name + (item.active ? ' · ' + money.format(Number(item.monthlyPricePhp)) + '/month' : ' · Unavailable'),
      item.planId
    )));
    plan.value = value;
  }

  function fillSchool() {
    const current = subscriptions.find(item => item.schoolId === selectedSchool);
    const currentPlan = plans.find(item => item.planId === current?.planId);
    schoolSettings.hidden = !selectedSchool;
    draftOverrides.clear();
    if (current) draftOverrides.set(current.planId, current.overrides || {});
    fillPlanChoices(currentPlan?.planId || '', current?.planId);
    status.value = current?.status || 'TRIAL';
    $('planStart').value=current?.startsAt?dateValue.format(new Date(current.startsAt)):'';
    $('planRate').value=current?.agreedPrice??'';
    $('planDiscount').value=current?.discount??'0';
    end.value = current?.endsAt ? dateValue.format(new Date(current.endsAt)) : '';
    const pastEnd = current?.endsAt && Date.parse(current.endsAt) <= Date.now();
    $('platformCurrentPlan').textContent = current
      ? 'Current plan: ' + (currentPlan?.name || 'Unavailable') + ' · ' + (statuses[current.status]?.[0] || current.status) +
        (current.endsAt ? ' · ' + (pastEnd ? 'Ended ' : 'Ends ') + readableDate.format(new Date(current.endsAt)) : ' · No end date')
      : 'No plan assigned. This school keeps its existing access until you save a plan.';
    schoolChanged = false;
    $('platformSchoolFeatures').open = false;
    renderFeatures();
    updateStatusHint();
  }

  function fillTemplate() {
    const current = plans.find(item => item.planId === selectedTemplate);
    $('platformTemplateCodeField').hidden = !!current;
    templateCode.disabled = !!current;
    templateCode.value = current?.code || '';
    templateName.value = current?.name || '';
    templatePrice.value = current?.monthlyPricePhp ?? 0;
    templateStudents.value = current?.limits?.students ?? 2000;
    templateSms.value = current?.limits?.sms_monthly ?? 0;
    $('platformTemplateActiveField').hidden = !current;
    templateActive.value = String(current?.active ?? true);
    renderFeatureGroups(templateFeatures, (key, label) => {
      const row = element('label', '', 'platform-feature-row');
      const check = element('input');
      check.type = 'checkbox';
      check.dataset.planFeature = key;
      check.checked = current ? current.features?.[key] === true : starterFeatures.has(key);
      row.append(element('span', label, 'platform-feature-name'), check);
      return row;
    });
    templateChanged = false;
  }

  function fillTemplateChoices() {
    template.replaceChildren(new Option('Create a new plan', ''),
      ...plans.map(item => new Option(item.name + (item.active ? '' : ' · Unavailable'), item.planId)));
    template.value = selectedTemplate;
  }

  async function load() {
    if (busy) return;
    setBusy(true);
    feedback('platformPlansLoadStatus', 'Loading schools and plans…');
    try {
      const [data, directory] = await Promise.all([api('/api/platform/plans'), api('/api/platform/schools')]);
      plans = data.plans;
      subscriptions = data.subscriptions;
      schools = directory.schools;
      selectedSchool = schools.some(item => item.schoolId === selectedSchool) ? selectedSchool : '';
      selectedTemplate = plans.some(item => item.planId === selectedTemplate) ? selectedTemplate : '';
      school.replaceChildren(new Option('Select a school', ''), ...schools.map(item => new Option(
        item.schoolName + ' · ' + item.schoolCode, item.schoolId
      )));
      school.value = selectedSchool;
      fillSchool();
      fillTemplateChoices();
      fillTemplate();
      feedback('platformPlansLoadStatus', schools.length ? '' : 'Add a school before assigning a plan.');
      ready = true;
    } catch {
      feedback('platformPlansLoadStatus', 'Could not load schools and plans. Check your connection and select Refresh.', true);
    } finally {
      setBusy(false);
    }
    void loadSummary();
  }

  async function discardChanges() {
    return window.AppDialog.confirm('Discard the changes you haven’t saved?', {
      title: 'Unsaved changes', confirmText: 'Discard changes'
    });
  }

  school.addEventListener('change', async () => {
    const next = school.value;
    if (schoolChanged) {
      school.value = selectedSchool;
      if (!await discardChanges()) return;
    }
    selectedSchool = school.value = next;
    fillSchool();
    feedback('platformPlansFeedback', '');
    setBusy(false);
  });

  template.addEventListener('change', async () => {
    const next = template.value;
    if (templateChanged) {
      template.value = selectedTemplate;
      if (!await discardChanges()) return;
    }
    selectedTemplate = template.value = next;
    fillTemplate();
    feedback('platformTemplateFeedback', '');
  });

  schoolForm.addEventListener('change', () => { schoolChanged = true; });
  templateForm.addEventListener('input', event => {
    if (event.target !== template) templateChanged = true;
  });
  plan.addEventListener('change', () => {
    draftOverrides.set(featurePlan, readOverrides());
    renderFeatures();
    updateStatusHint();
    setBusy(false);
  });
  status.addEventListener('change', updateStatusHint);
  features.addEventListener('change', updateFeatureCount);
  refresh.addEventListener('click', async () => {
    if ((schoolChanged || templateChanged) && !await discardChanges()) return;
    feedback('platformPlansFeedback', '');
    feedback('platformTemplateFeedback', '');
    await load();
  });

  schoolForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || $('platformPlansSave').disabled) return;
    const schoolName = schools.find(item => item.schoolId === selectedSchool)?.schoolName;
    const currentPlan = plans.find(item => item.planId === plan.value);
    const savedStart = subscriptions.find(item => item.schoolId === selectedSchool)?.startsAt;
    const sameStart = savedStart && dateValue.format(new Date(savedStart)) === $('planStart').value;
    const payload = {
      startsAt:sameStart?savedStart:$('planStart').value?new Date($('planStart').value+'T00:00:00+08:00').toISOString():null,
      agreedPrice:$('planRate').value||null,discount:$('planDiscount').value||'0',
      planId: plan.value, status: status.value, overrides: readOverrides(),
      endsAt: end.value ? new Date(end.value + 'T23:59:59+08:00').toISOString() : null
    };
    if (payload.endsAt && Date.parse(payload.endsAt) <= Date.now()) {
      feedback('platformPlansFeedback', 'Choose a future end date or clear the date.', true);
      end.focus();
      return;
    }
    setBusy(true);
    try {
      const confirmation = 'Save ' + currentPlan.name + ' for ' + schoolName + ' as ' +
        statuses[payload.status][0].toLowerCase() + (payload.endsAt ? ', ending ' +
        readableDate.format(new Date(payload.endsAt)) : ', with no end date') + '?';
      if (!await window.AppDialog.confirm(confirmation, { title: 'Save school settings', confirmText: 'Save settings' })) return;
      const url = '/api/platform/schools/' + encodeURIComponent(selectedSchool);
      await api(url + '/subscription', { method: 'PUT', body: JSON.stringify(payload) });
      subscriptions = subscriptions.filter(item => item.schoolId !== selectedSchool);
      subscriptions.push({ ...payload, schoolId: selectedSchool });
      fillSchool();
      feedback('platformPlansFeedback', 'Settings saved for ' + schoolName + '. Checking feature access…');
      void loadSummary();
      try {
        const effective = await api(url + '/effective-features');
        if (!effective.configured) throw Error('Subscription settings are unavailable.');
        const smsEnabled = effective.features?.sms_notifications === true;
        const smsRestricted = !smsEnabled && payload.overrides.sms_notifications === true;
        feedback('platformPlansFeedback', 'Settings saved for ' + schoolName + '. Text messages are ' +
          (smsEnabled ? 'available.' : 'unavailable.') +
          (smsRestricted ? ' Check the subscription status and end date.' : ''));
      } catch {
        feedback('platformPlansFeedback', 'Settings saved for ' + schoolName + '. Feature access could not be verified.');
      }
    } catch (error) {
      feedback('platformPlansFeedback', error instanceof TypeError
        ? 'Could not confirm the save. Reconnect and refresh to check the school’s settings.'
        : 'Could not save the school settings. ' + error.message, true);
    } finally {
      setBusy(false);
      $('platformPlansSave').focus();
    }
  });

  templateForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !ready) return;
    const editing = !!selectedTemplate;
    const payload = {
      code: templateCode.value.trim(), name: templateName.value.trim(), monthlyPricePhp: Number(templatePrice.value),
      limits: { students: Number(templateStudents.value), sms_monthly: Number(templateSms.value) },
      features: Object.fromEntries([...templateFeatures.querySelectorAll('input[data-plan-feature]')]
        .map(input => [input.dataset.planFeature, input.checked])),
      active: templateActive.value === 'true'
    };
    if (payload.name.length < 2 || !Object.values(payload.limits).every(Number.isSafeInteger)) {
      feedback('platformTemplateFeedback', 'Enter a plan name and valid limits.', true);
      return;
    }
    setBusy(true);
    try {
      const question = editing ? 'Save changes to ' + payload.name + '? Schools using this template may be affected.'
        : 'Create the ' + payload.name + ' plan template?';
      if (!await window.AppDialog.confirm(question, { title: 'Save plan template', confirmText: 'Save template' })) return;
      const result = await api(editing ? '/api/platform/plans/' + encodeURIComponent(selectedTemplate) : '/api/platform/plans',
        { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(payload) });
      if (!editing) selectedTemplate = result.planId;
      plans = plans.filter(item => item.planId !== selectedTemplate);
      plans.push({ ...payload, planId: selectedTemplate });
      fillTemplateChoices();
      fillTemplate();
      if (schoolChanged) {
        draftOverrides.set(featurePlan, readOverrides());
        fillPlanChoices(plan.value, subscriptions.find(item => item.schoolId === selectedSchool)?.planId);
        renderFeatures();
        updateStatusHint();
      } else fillSchool();
      feedback('platformTemplateFeedback', 'Plan template saved.');
    } catch (error) {
      feedback('platformTemplateFeedback', error instanceof TypeError
        ? 'Could not confirm the save. Reconnect and refresh to check the plan template.'
        : 'Could not save the plan template. ' + error.message, true);
    } finally {
      setBusy(false);
      $('platformTemplateSave').focus();
    }
  });

  // The existing erase workflow remains in the school directory.
  const backupsSection = element('details', '', 'surface-card section-card platform-disclosure');
  const backupsHeading = element('summary', 'Deleted-school recovery snapshots');
  const backupsInfo = element('p', 'Recovery snapshots are automatically erased 30 days after deletion. Erase now is irreversible and also removes the saved student and attendance data.');
  const backupsRefresh = element('button', 'Refresh deleted schools', 'secondary-button');
  backupsRefresh.type = 'button';
  const backupsList = element('div', '', 'table-scroll');
  const backupsFeedback = element('p', '', 'inline-feedback');
  backupsFeedback.setAttribute('role', 'status');
  backupsSection.append(backupsHeading, backupsInfo, backupsRefresh, backupsList, backupsFeedback);
  $('platformSchoolDirectory').append(backupsSection);

  async function eraseBackup(item, button) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const approved = await window.AppDialog.confirm(
        'Permanently erase the recovery snapshot for ' + item.schoolName + ' (' + item.schoolCode + ')? This cannot be undone.',
        { title: 'Erase recovery snapshot', confirmText: 'Continue', variant: 'danger' }
      );
      if (!approved) return;
      const phrase = 'ERASE ' + item.schoolCode;
      const confirmation = await window.AppDialog.form(
        'Type ' + phrase + ' exactly to permanently erase ' + item.rowCount + ' backed-up rows.',
        [
          { name: 'confirmationPhrase', label: 'Confirmation phrase', required: true, validate: value => value === phrase ? true : 'Type exactly ' + phrase },
          { name: 'currentPassword', label: 'Current Super Admin password', inputType: 'password', required: true, maxLength: 256 }
        ],
        { title: 'Final confirmation', variant: 'danger', confirmText: 'Permanently erase' }
      );
      if (confirmation?.confirmationPhrase !== phrase) return;
      await api('/api/platform/deleted-school-backups/' + encodeURIComponent(item.backupId),
        { method: 'DELETE', body: JSON.stringify(confirmation) });
      backupsFeedback.textContent = 'Recovery snapshot for ' + item.schoolCode + ' permanently erased.';
      await loadDeletedSchoolBackups();
    } catch (error) {
      await window.AppDialog.alert(error.message, { title: 'Unable to erase snapshot' });
    } finally {
      button.disabled = false;
    }
  }

  async function loadDeletedSchoolBackups() {
    if (backupsRefresh.disabled) return;
    backupsRefresh.disabled = true;
    backupsList.textContent = 'Loading recovery snapshots…';
    try {
      const result = await api('/api/platform/deleted-school-backups');
      if (!result.backups?.length) {
        backupsList.textContent = 'No recovery snapshots awaiting erasure.';
        return;
      }
      const table = element('table');
      const header = table.createTHead().insertRow();
      for (const label of ['Deleted school', 'Deleted on', 'Automatic erasure', 'Saved rows', 'Action']) {
        const cell = element('th', label);
        cell.scope = 'col';
        header.append(cell);
      }
      const body = table.createTBody();
      for (const item of result.backups) {
        const row = body.insertRow();
        const values = [item.schoolName + ' (' + item.schoolCode + ')',
          dateTime.format(new Date(item.deletedAt)), dateTime.format(new Date(item.eraseAt)), String(item.rowCount)];
        for (const value of values) row.insertCell().textContent = value;
        const button = element('button', 'Erase now', 'secondary-button');
        button.type = 'button';
        button.addEventListener('click', () => eraseBackup(item, button));
        row.insertCell().append(button);
      }
      backupsList.replaceChildren(table);
    } catch (error) {
      backupsList.textContent = 'Could not load recovery snapshots: ' + error.message;
    } finally {
      backupsRefresh.disabled = false;
    }
  }

  backupsSection.addEventListener('toggle', () => {
    if (backupsSection.open) void loadDeletedSchoolBackups();
  });
  backupsRefresh.addEventListener('click', loadDeletedSchoolBackups);

  document.querySelectorAll('a[data-platform-view]').forEach(link => {
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const destination = [...document.querySelectorAll('.side-nav a[data-view]')]
        .find(item => item.dataset.view === link.dataset.platformView);
      if (!destination) return;
      event.preventDefault();
      destination.click();
      $('adminModuleTitle').focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  });

  void load();
});
