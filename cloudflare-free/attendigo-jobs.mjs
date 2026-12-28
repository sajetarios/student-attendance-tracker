// Complete scheduled maintenance & outbox runner for Cloudflare Workers Free.
// Single-owner gated by env.JOB_OWNER === 'cloudflare' (and env.OUTBOX_OWNER === 'cloudflare'
// for SMS/Push/CloudSync outboxes). Never run concurrently with Render background workers.
import { Pool } from 'pg';
import serverJobs from 'attendigo:server-jobs';
import suspension from '../suspension-policy.js';
import insights from '../principal-insights.js';
import deletionBackups from '../platform-school-deletion-routes.js';
import coverage from '../coverage-acknowledgment.js';
import sms from '../sms-service.js';
import push from '../parent-web-push.js';
import sync from '../cloud-sync-routes.js';
import { withAuthDb, pool } from './request-pool.mjs';

async function cleanupExpiredQuickPlaySessions(db) {
  await db.query(
    "DELETE FROM quickplay_live_sessions WHERE session_id IN (SELECT session_id FROM quickplay_live_sessions WHERE expires_at<now()-interval '1 day' ORDER BY expires_at LIMIT 250)"
  );
}

export async function runAttendigoScheduled(event, env, Driver = Pool) {
  if (env?.JOB_OWNER !== 'cloudflare' || env?.MAINTENANCE !== 'false') return { skipped: true };
  if (event?.cron !== '* * * * *' || !Number.isSafeInteger(event?.scheduledTime)) {
    throw new Error('Invalid schedule');
  }
  event.noRetry?.();
  const time = new Date(event.scheduledTime);
  const completed = [];
  const failed = [];

  await withAuthDb(env, Driver, async () => {
    const server = serverJobs(pool);
    const tasks = [
      ['teacher-returns', () => server.processDueTeacherReturns()]
    ];

    if (time.getUTCMinutes() === 0) {
      tasks.push(
        ['session-cleanup', () => server.pruneExpiredSessionsAndLimits()],
        ['backup-retention', () => deletionBackups.purgeExpiredSchoolDeletionBackups(pool)],
        ['weekly-insights', () => insights.publishWeekly(pool)],
        ['provisional-coverage', () => coverage.reconcilePendingProvisionalCoverage(pool)],
        ['quickplay-cleanup', () => cleanupExpiredQuickPlaySessions(pool)]
      );
      // 16:00 UTC === 00:00 Asia/Manila
      if (time.getUTCHours() === 16) {
        tasks.push(['suspension-refresh', () => suspension.refreshIndefinite(pool)]);
      }
    }

    if (env.OUTBOX_OWNER === 'cloudflare') {
      if (sms.providerReady(env)) {
        tasks.push(['sms-outbox', () => sms.startSmsWorker(pool, { env }).tick()]);
      }
      if (push.vapidConfig(env)) {
        tasks.push(['parent-push-outbox', () => push.startParentPushWorker(pool, { env }).tick()]);
      }
      if (sync.cloudSyncConfigured(env)) {
        tasks.push(['cloud-sync-outbox', () => sync.processCloudSyncOutbox(pool)]);
      }
    }

    for (const [name, run] of tasks) {
      try {
        const result = await run();
        if (result?.failed) failed.push(name);
        else completed.push(name);
      } catch {
        failed.push(name);
      }
    }
  });

  if (failed.length) {
    console.error('Scheduled tasks incomplete:', failed.join(','));
    throw new Error('Scheduled work incomplete');
  }
  return { skipped: false, completed };
}
