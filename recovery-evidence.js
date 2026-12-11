'use strict';

const { singleFlight } = require('./db-connection-reliability');

const REPOSITORY = 'sajetarios/student-attendance-tracker';
const API = 'https://api.github.com/repos/' + REPOSITORY + '/actions/';
const PRODUCTION_SERVICE = 'srv-dbq25k6k1f9s73dd36i0';
const VERIFIED_BRANCHES = new Set(['main', 'fix/render-login-landing', 'release/production-assurance-20261209']);
const FAILURE_CONCLUSIONS = new Set(['failure', 'timed_out', 'action_required']);
const STEPS = [
  'Run encrypted production backup & offsite upload',
  'Independently retrieve and verify encrypted offsite archive',
  'Restore encrypted archive into isolated attendigo_restore_test database',
  'Reconcile restored public records to the exported source snapshot',
  'Verify aggregate integrity, SF2 SHA-256 checksums, and academic subject reconciliation (no PII)',
  'Verify migration lineage on the restored copy'
];

function trustedRunMetadata(run) {
  return Number.isSafeInteger(run?.id) && run.id > 0 && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 &&
    run.head_repository?.full_name === REPOSITORY && run.status === 'completed' && Number.isFinite(Date.parse(run.run_started_at));
}

function trustedRun(run) {
  return trustedRunMetadata(run) && VERIFIED_BRANCHES.has(run.head_branch) && ['schedule', 'workflow_dispatch'].includes(run.event);
}

function trustedBackupRun(run) {
  return trustedRun(run) || (trustedRunMetadata(run) && run.event === 'push' &&
    run.head_branch === 'ops/verify-production-recovery-20261212');
}

function completedDrill(run, jobs, checkedAt) {
  for (const job of jobs) {
    if (job.status !== 'completed' || job.conclusion !== 'success' || !Array.isArray(job.steps)) continue;
    const steps = STEPS.map(name => job.steps.find(step => step.name === name && step.conclusion === 'success'));
    if (!steps.every(Boolean)) continue;
    const times = [Date.parse(steps[0].completed_at), Date.parse(steps[1].started_at), Date.parse(steps.at(-1).completed_at)];
    if (!times.every(Number.isFinite) || times[0] < Date.parse(run.run_started_at) || times[1] < times[0] || times[2] < times[1] || times[2] > checkedAt) continue;
    return { runId: run.id, lastSuccessfulBackup: new Date(times[0]).toISOString(), lastRestoreTest: new Date(times[2]).toISOString(),
      drillSeconds: Math.ceil((times[2] - times[1]) / 1000), scope: 'Application public schema' };
  }
  return null;
}

function createBackupEvidence({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const service = env.ATTENDIGO_RENDER_SERVICE_ID || env.RENDER_SERVICE_ID;
  if (env.ATTENDIGO_PRIMARY_DATABASE !== 'supabase' || service !== PRODUCTION_SERVICE) {
    return async () => ({ status: 'NOT_CONFIGURED', note: 'Production recovery evidence is available on the configured production service.' });
  }
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (env.ATTENDIGO_GITHUB_READ_TOKEN) headers.Authorization = 'Bearer ' + env.ATTENDIGO_GITHUB_READ_TOKEN;
  let cached;
  return singleFlight(async () => {
    const observedAt = now();
    if (cached && observedAt - cached.at < 5 * 60 * 1000) return cached.evidence;
    const checkedAt = new Date(observedAt).toISOString();
    const signal = AbortSignal.timeout(4500);
    async function get(relativePath) {
      const response = await fetchImpl(API + relativePath, { headers, signal, redirect: 'error' });
      if (!response.ok) throw Error('GitHub evidence unavailable.');
      return response.json();
    }
    let evidence;
    try {
      const result = await get('workflows/production-encrypted-backup.yml/runs?status=completed&per_page=20');
      const runs = result.workflow_runs.filter(trustedBackupRun).sort((a, b) => Date.parse(b.run_started_at) - Date.parse(a.run_started_at) || b.id - a.id);
      const latest = runs[0];
      let drill = null;
      for (const run of runs.filter(run => run.conclusion === 'success').slice(0, 4)) {
        const result = await get(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=20`);
        drill = completedDrill(run, result.jobs, observedAt);
        if (drill) break;
      }
      const failure = FAILURE_CONCLUSIONS.has(latest?.conclusion);
      const current = drill && drill.runId === latest?.id;
      const fresh = drill && observedAt - Date.parse(drill.lastRestoreTest) <= 36 * 60 * 60 * 1000;
      const status = failure ? 'REQUIRES_ATTENTION' : drill ? (fresh ? 'OBSERVED' : 'STALE') : 'NOT_VERIFIED';
      evidence = { ...drill, checkedAt, status, latestRunId: latest?.id ?? null, latestConclusion: latest?.conclusion ?? null,
        incidentActive: failure || (drill && !fresh) ? true : current && fresh ? false : null,
        note: drill ? 'Observed encrypted readback, source snapshot record reconciliation and isolated restore. The drill duration covers the application public schema. Retention, RPO and production service recovery time require separate evidence.' :
          'No completed workflow supplied all required readback and restore steps.' };
    } catch {
      evidence = { status: 'UNAVAILABLE', checkedAt, note: 'GitHub recovery evidence could not be checked.' };
    }
    cached = { at: observedAt, evidence };
    return evidence;
  });
}

function createMonitorEvidence({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const service = env.ATTENDIGO_RENDER_SERVICE_ID || env.RENDER_SERVICE_ID;
  if (env.ATTENDIGO_PRIMARY_DATABASE !== 'supabase' || service !== PRODUCTION_SERVICE) {
    return async () => ({ status: 'NOT_CONFIGURED' });
  }
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (env.ATTENDIGO_GITHUB_READ_TOKEN) headers.Authorization = 'Bearer ' + env.ATTENDIGO_GITHUB_READ_TOKEN;
  const maxAgeSeconds = 3 * 60 * 60;
  let cached;
  return singleFlight(async () => {
    const observedAt = now();
    if (cached && observedAt - cached.at < 5 * 60 * 1000) return cached.evidence;
    const checkedAt = new Date(observedAt).toISOString();
    let evidence;
    try {
      const response = await fetchImpl(API + 'workflows/production-health-monitor.yml/runs?per_page=20', {
        headers, signal: AbortSignal.timeout(4500), redirect: 'error'
      });
      if (!response.ok) throw Error('GitHub monitoring evidence unavailable.');
      const result = await response.json();
      const runs = result.workflow_runs.filter(run => trustedRun(run) && Date.parse(run.run_started_at) <= observedAt)
        .sort((a, b) => Date.parse(b.run_started_at) - Date.parse(a.run_started_at) || b.id - a.id);
      const latest = runs[0];
      const scheduled = runs.find(run => run.event === 'schedule');
      const successful = runs.find(run => run.conclusion === 'success');
      const ageSeconds = scheduled ? Math.floor((observedAt - Date.parse(scheduled.run_started_at)) / 1000) : null;
      const overdue = ageSeconds == null || ageSeconds > maxAgeSeconds;
      const failure = latest?.conclusion !== 'success' || scheduled?.conclusion !== 'success';
      evidence = { checkedAt, maxAgeSeconds, ageSeconds,
        status: overdue ? 'OVERDUE' : failure ? 'REQUIRES_ATTENTION' : 'OBSERVED',
        lastScheduledAt: scheduled?.run_started_at || null,
        lastSuccessfulMonitor: successful?.run_started_at || null,
        latestRunId: latest?.id ?? null, latestConclusion: latest?.conclusion ?? null,
        scheduledRunId: scheduled?.id ?? null, incidentActive: overdue || failure,
        note: 'Scheduled-job evidence is separate from live availability. A manual probe does not fill a missing scheduled interval. The application checks this evidence while running.' };
    } catch {
      evidence = { status: 'UNAVAILABLE', checkedAt, note: 'Monitoring schedule evidence could not be checked; no recovery is inferred.' };
    }
    cached = { at: observedAt, evidence };
    return evidence;
  });
}

module.exports = { createBackupEvidence, createMonitorEvidence };
