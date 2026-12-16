'use strict';

// Keep only fixed worker names and counters. Never copy payloads or errors into diagnostics.
const processes = new WeakMap();
function workers(pool) {
  if (!processes.has(pool)) processes.set(pool, new Map());
  return processes.get(pool);
}
function watch(pool, name, interval, task, clock = Date.now) {
  const state = {name, interval, started: null, finished: null, failed: null, failures: 0, recovered: 0};
  workers(pool).set(name, state);
  return async function observed(...args) {
    state.started = clock();
    const fail = () => { state.failed = clock(); state.failures++; };
    try {
      const result = await task(...args);
      if(result?.recovered)state.recovered+=result.recovered;
      if (result?.failed) fail();
      else if (!result?.skipped) {
        state.failures = 0;
      }
      return result;
    } catch (error) {
      fail();
      throw error;
    } finally {
      state.finished = clock();
    }
  };
}
function workerReport(pool, now) {
  return [...workers(pool).values()].map(s => {
    const overdue = now - (s.finished ?? s.started ?? now) > Math.max(3 * s.interval, 300000);
    return {...s, status: overdue ? 'STALLED' : s.failures ? 'FAILED' : s.finished == null ? 'STARTING' : 'OBSERVED'};
  });
}

const DAY = 86400000;
function forecast(history, bytes, at) {
  const points = (history || []).filter(p => p.at > at - 30 * DAY && p.at < at && Number.isFinite(p.bytes));
  // Keep the first reading in each 24-hour bucket, including through process restarts.
  if (!points.length || at - points.at(-1).at >= DAY) points.push({at, bytes});
  const days = (at - points[0].at) / DAY;
  const daily = days >= 2 ? Math.round((bytes - points[0].bytes) / days) : null;
  return {points, bytes, daily, projected: daily == null ? null : Math.max(0, bytes + 30 * daily)};
}

// Carry a frozen preceding-release baseline across restarts. Inactive windows neither
// confirm nor clear a regression. Two populated windows are required for an alert.
function compareRelease(previous, commit, metrics, at) {
  if (!commit) return {status:'UNKNOWN'};
  const same = previous?.commit === commit;
  const recent = (previous?.samples || []).filter(s => s.at >= at - DAY && s.at <= at);
  const base = same ? previous.base : recent.length >= 2 ? {
    commit:previous.commit,
    latency:recent.reduce((n,s)=>n+s.latency,0)/recent.length,
    errors:recent.reduce((n,s)=>n+s.errors,0)/recent.length
  } : null;
  const result = {commit, base, samples:same ? recent : [], streak:same ? previous.streak : 0, status:base?'WAITING':'LEARNING'};
  if (metrics.requests < 10) return result;
  const point = {at, latency:metrics.averageApiMs, errors:metrics.errors/metrics.requests};
  result.samples = [...result.samples,point].slice(-12);
  if (!base) return result;
  const slow = point.latency >= Math.max(500, base.latency * 2);
  const failing = metrics.errors >= 3 && point.errors >= base.errors + 0.05;
  result.streak = slow || failing ? result.streak + 1 : 0;
  result.status = result.streak >= 2 ? 'REGRESSION' : result.streak ? 'WATCH' : 'STABLE';
  return result;
}

async function maintenanceSample({db,pool,previous,report,at,commit,backup,observe}) {
  const jobs = workerReport(pool,at);
  const old = previous?.report?.maintenance;
  const size = await db.query('SELECT pg_database_size(current_database()) AS bytes');
  const growth = forecast(old?.growth?.points,Number(size.rows[0].bytes),at);
  const release = compareRelease(old?.release,commit,report.application,at);
  const incident = (key,description,active,category='DIAGNOSTICS') =>
    observe(db,{key,category,severity:'HIGH',description},active);
  for (const job of jobs) {
    const key = 'worker-' + job.name.toLowerCase().replace(/ /g,'-');
    const problem = ['FAILED','STALLED'].includes(job.status);
    const before = old?.jobs?.find(x=>x.name===job.name);
    if (problem || (job.status==='OBSERVED' && (!before || before.status!=='OBSERVED'))) {
      await incident(key, job.name+' failed or missed its expected run. Check the worker and its queue.', problem);
    }
  }
  if (['REGRESSION','STABLE'].includes(release.status)) {
    await incident('deployment-regression','API latency or error rate increased in two samples compared with the previous release. Review deployment and traffic changes.',release.status==='REGRESSION','APPLICATION');
  }
  if (['STALE','NOT_VERIFIED','OBSERVED'].includes(backup.status)) {
    await incident('backup-evidence-gap','No complete encrypted backup, readback and recovery drill was verified in the past 36 hours.',backup.status!=='OBSERVED');
  }
  return {jobs,growth,release,backup:backup.status};
}
module.exports = {watch,workerReport,forecast,compareRelease,maintenanceSample};
