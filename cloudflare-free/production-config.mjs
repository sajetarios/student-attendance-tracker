// Generates the complete production Workers Free configuration for attendigo-api.
// Never embeds secrets, tokens, or database URLs. Preserves existing Hyperdrive
// AUTH_DB binding and SQLite Durable Objects (PasswordEngine, LoginBudget).
import { pathToFileURL } from 'node:url';

export const RUN_WORKER_FIRST_PATHS = Object.freeze([
  '/api/*',
  '/health',
  '/',
  '/index.html',
  '/portal-login.html',
  '/force-password-change.html',
  '/parent-register.html',
  '/platform-setup.html',
  '/portal.html',
  '/student-portal.html',
  '/parent-portal.html',
  '/principal.html',
  '/admin-sdo-coordination.html',
  '/staff-lunch-checkin.html',
  '/media/*'
]);

export function productionConfig({
  hyperdriveId,
  main = './dist/attendigo-worker.mjs',
  assetsDir = './dist/assets',
  appOrigin = 'https://attendigo.tech',
  wwwHostname = 'www.attendigo.tech',
  renderFallbackOrigin = 'https://student-attendance-tracker-jmp4.onrender.com',
  publicRoutes = false,
  zoneName = 'attendigo.tech',
  authEnabled = false,
  apiEnabled = false,
  jobOwner = 'render',
  outboxOwner = 'render',
  enableCron = false,
  maintenance = false,
  requirePrivilegedMfa = false,
  enableMfaEnrollment = true,
  enableClassQrPinCheckin = true,
  databaseStorageLimitBytes = '1073741824',
  parentPushVapidSubject = 'https://attendigo.tech'
} = {}) {
  if (typeof hyperdriveId !== 'string' || !/^[a-f0-9]{32}$/.test(hyperdriveId)) {
    throw new Error('Expected a 32-hex Hyperdrive configuration ID');
  }
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(appOrigin)) {
    throw new Error('Expected an exact HTTPS APP_ORIGIN');
  }
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(renderFallbackOrigin) || renderFallbackOrigin === appOrigin) {
    throw new Error('Expected a distinct HTTPS RENDER_FALLBACK_ORIGIN');
  }
  if (!['render', 'cloudflare'].includes(jobOwner) || !['render', 'cloudflare'].includes(outboxOwner)) {
    throw new Error('JOB_OWNER and OUTBOX_OWNER must be render or cloudflare');
  }

  const config = {
    name: 'attendigo-api',
    main,
    compatibility_date: '2026-12-01',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: false,
    preview_urls: false,
    assets: {
      directory: assetsDir,
      binding: 'ASSETS',
      run_worker_first: [...RUN_WORKER_FIRST_PATHS],
      html_handling: 'none'
    },
    routes: publicRoutes
      ? [
          { pattern: `${zoneName}/*`, zone_name: zoneName },
          { pattern: `${wwwHostname}/*`, zone_name: zoneName }
        ]
      : [],
    hyperdrive: [{ binding: 'AUTH_DB', id: hyperdriveId }],
    durable_objects: {
      bindings: [
        { name: 'PASSWORD_ENGINE', class_name: 'PasswordEngine' },
        { name: 'LOGIN_BUDGET', class_name: 'LoginBudget' }
      ]
    },
    migrations: [
      { tag: 'attendigo-auth-v1', new_sqlite_classes: ['PasswordEngine', 'LoginBudget'] }
    ],
    vars: {
      APP_ORIGIN: appOrigin,
      WWW_HOSTNAME: wwwHostname,
      RENDER_FALLBACK_ORIGIN: renderFallbackOrigin,
      MAINTENANCE: maintenance ? 'true' : 'false',
      AUTH_ENABLED: authEnabled ? 'true' : 'false',
      API_ENABLED: apiEnabled ? 'true' : 'false',
      JOB_OWNER: jobOwner,
      OUTBOX_OWNER: outboxOwner,
      ATTENDIGO_PRIMARY_DATABASE: 'supabase',
      ATTENDIGO_MIGRATION_MODE: 'off',
      ATTENDIGO_REQUIRE_PRIVILEGED_MFA: requirePrivilegedMfa ? 'true' : 'false',
      ATTENDIGO_ENABLE_MFA_ENROLLMENT: enableMfaEnrollment ? 'true' : 'false',
      ENABLE_CLASS_QR_PIN_CHECKIN: enableClassQrPinCheckin ? 'true' : 'false',
      DATABASE_STORAGE_LIMIT_BYTES: String(databaseStorageLimitBytes),
      PARENT_PUSH_VAPID_SUBJECT: parentPushVapidSubject,
      PUBLIC_BASE_URL: appOrigin
    }
  };

  if (enableCron) {
    config.triggers = { crons: ['* * * * *'] };
  }
  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publicMode = process.argv.includes('--public');
  const cronMode = process.argv.includes('--cron');
  const cfg = productionConfig({
    hyperdriveId: process.env.ATTENDIGO_HYPERDRIVE_ID,
    publicRoutes: publicMode,
    authEnabled: publicMode,
    apiEnabled: publicMode,
    enableCron: cronMode,
    jobOwner: cronMode ? 'cloudflare' : 'render',
    outboxOwner: cronMode ? 'cloudflare' : 'render'
  });
  process.stdout.write(JSON.stringify(cfg, null, 2) + '\n');
}
