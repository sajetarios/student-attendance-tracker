'use strict';
// Builds the complete unified AttendiGo Cloudflare Workers Free bundle.
// Precomputes static CSP hashes, service worker release ID, help governance
// inventory, migration 124/125 evidence, and role-gated HTML at build time so
// runtime never performs local disk I/O or spawns native binaries.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const { bundle } = require('./bundle.cjs');

const root = path.join(__dirname, '..');

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function computeStaticCspScriptHashes(publicDir) {
  const hashes = new Set();
  for (const file of fs.readdirSync(publicDir).sort()) {
    if (!file.endsWith('.html')) continue;
    const html = fs.readFileSync(path.join(publicDir, file), 'utf8');
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = re.exec(html))) {
      if (!/\bsrc\s*=/i.test(match[1]) && match[2].trim()) {
        const digest = crypto.createHash('sha256').update(match[2], 'utf8').digest('base64');
        hashes.add("'sha256-" + digest + "'");
      }
    }
  }
  return [...hashes].sort().join(' ');
}

function buildStaticMetaSource() {
  const hashes = computeStaticCspScriptHashes(path.join(root, 'public'));
  assert.ok(hashes.includes("'sha256-"), 'Expected precomputed inline script hashes from public/*.html');
  const enforcedCsp = [
    "default-src 'self'",
    `script-src 'self' blob: ${hashes}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
  ].join('; ');
  const reportOnlyCsp = [
    "default-src 'self'",
    `script-src 'self' blob: ${hashes}`,
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
  ].join('; ');
  const swText = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
  const swRelease = swText.match(/const CACHE = "([^"]+)"/)?.[1] || null;
  assert.ok(swRelease, 'Expected service worker CACHE release identifier');
  return 'export default ' + JSON.stringify({
    hashes,
    enforcedCsp,
    reportOnlyCsp,
    swRelease
  }) + ';\n';
}

function buildMigrationManifestSource() {
  const migDir = path.join(root, 'migrations');
  const names = [
    '124_production_function_search_paths.sql',
    '125_privileged_authenticator.sql'
  ];
  const entries = names.map(name => {
    const raw = fs.readFileSync(path.join(migDir, name), 'utf8').replace(/\r\n/g, '\n');
    return { name, raw, hash: sha256(raw) };
  });
  return [
    "'use strict';",
    'const MIGRATIONS = ' + JSON.stringify(entries) + ';',
    'async function readMigrationSet() { return MIGRATIONS; }',
    'module.exports = { readMigrationSet };'
  ].join('\n');
}

function buildPrecomputedHelpGovernanceSource() {
  // Execute the original help-governance module once at build time in Node to
  // compute exact file digests and anchor validations without runtime fs calls.
  const hg = require(path.join(root, 'help-governance.js'));
  const orig = fs.readFileSync(path.join(root, 'help-governance.js'), 'utf8').replace(/\r\n/g, '\n');
  const marker = 'const defaultPolicy=';
  const idx = orig.indexOf(marker);
  assert.ok(idx > 0, 'Review help-governance.js structure before building');
  const precomputed = hg.snapshot(hg.defaultPolicy());
  return [
    "'use strict';",
    'const catalog = { revision: ' + JSON.stringify(precomputed.revision) + ' };',
    'const baseline = { topics: ' + JSON.stringify(require(path.join(root, 'help-reviewed-manifest.json')).topics) + ' };',
    'const inventory = ' + JSON.stringify(hg.inventory) + ';',
    'const candidateMenus = ' + JSON.stringify(precomputed.candidateMenus) + ';',
    orig.slice(idx)
  ].join('\n');
}

function buildServerJobsSource() {
  const s = fs.readFileSync(path.join(root, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(
    sha256(s),
    '0da4c8eef4257d90ca186cd37bc3d72f7e5079c276c3b6db39df033eb112e61e',
    'Review server.js changes before updating Worker build'
  );
  function fn(name) {
    const start = s.indexOf('async function ' + name + '(');
    const end = s.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, 'Missing server job: ' + name);
    return s.slice(start, end + 2);
  }
  return [
    "'use strict';",
    'module.exports = pool => {',
    fn('processDueTeacherReturns'),
    fn('pruneExpiredSessionsAndLimits'),
    'return { processDueTeacherReturns, pruneExpiredSessionsAndLimits };',
    '};'
  ].join('\n');
}

function buildExpressAppSource() {
  let src = fs.readFileSync(path.join(root, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(
    sha256(src),
    '0da4c8eef4257d90ca186cd37bc3d72f7e5079c276c3b6db39df033eb112e61e',
    'Review server.js changes before updating Worker build'
  );
  const end = src.indexOf('async function start() {');
  assert.ok(end > 0);
  src = src.slice(0, end);

  function swap(from, to) {
    assert.equal(src.split(from).length, 2, 'server.js changed around: ' + from);
    src = src.replace(from, () => to);
  }

  swap("require('dotenv').config();", '');
  swap('installProcessFaultGuards(console);', '');
  swap("const { runMigrations } = require('./scripts/migrate');", '');
  swap("const supabasePrimary = primaryDatabaseMode() === 'supabase';", '');
  swap(
    'const pool = handleIdleClientErrors(new Pool(primaryPoolOptions(configuredPrimaryPool(), { supabasePrimary })));',
    "const pool = require('./cloudflare-free/request-pool.mjs').pool;"
  );
  const hashes = computeStaticCspScriptHashes(path.join(root, 'public'));
  swap(
    "const STATIC_CSP_SCRIPT_HASHES = computeStaticCspScriptHashes(path.join(__dirname, 'public'));",
    'const STATIC_CSP_SCRIPT_HASHES = ' + JSON.stringify(hashes) + ';'
  );
  // Cloudflare Edge natively compresses responses; skip Node zlib CPU overhead.
  swap(
    "const { createCompressionMiddleware } = require('./http-compression');\napp.use(createCompressionMiddleware());",
    ''
  );
  // Embed private role-gated HTML documents directly so they never reside in public static assets.
  const principalHtml = fs.readFileSync(path.join(root, 'public', 'principal.html'), 'utf8');
  const adminSdoHtml = fs.readFileSync(path.join(root, 'public', 'admin-sdo-coordination.html'), 'utf8');
  swap(
    "  return res.sendFile(path.join(__dirname,'public','principal.html'));",
    "  return res.type('text/html; charset=utf-8').send(" + JSON.stringify(principalHtml) + ');'
  );
  swap(
    "  return res.sendFile(path.join(__dirname,'public','admin-sdo-coordination.html'));",
    "  return res.type('text/html; charset=utf-8').send(" + JSON.stringify(adminSdoHtml) + ');'
  );

  // Strip express.static and Node filesystem-only vendor/redirect handlers (served by Workers Assets).
  const staticStart = src.indexOf('app.use(loginMedia.redirect);');
  const api404 = src.indexOf("app.use('/api', (_req, res) => res.status(404)");
  assert.ok(staticStart > 0 && api404 > staticStart, 'Review static block boundaries in server.js');
  src = src.slice(0, staticStart) + src.slice(api404);

  assert.ok(!src.includes('app.listen('), 'Unexpected app.listen in Worker bundle');
  return src + '\nmodule.exports = app;\n';
}

function singleBatchTransform(name, start, end, body, expectedHash) {
  const s = fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(sha256(s), expectedHash, 'Review single-batch job source: ' + name);
  const i = s.indexOf(start);
  const j = s.indexOf(end, i);
  assert.ok(i >= 0 && j > i, 'Review one-shot adapter bounds: ' + name);
  const out = s.slice(0, i) + body + s.slice(j);
  assert.ok(!out.includes('setInterval('), 'Unexpected timer in ' + name);
  return out;
}

function buildSystemReliabilitySource() {
  const swRelease = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8')
    .match(/const CACHE = "([^"]+)"/)?.[1] || null;
  let src = fs.readFileSync(path.join(root, 'system-reliability.js'), 'utf8').replace(/\r\n/g, '\n');
  const target = "try { release=fs.readFileSync(path.join(__dirname,'public/sw.js'),'utf8').match(/const CACHE = \"([^\"]+)\"/)?.[1] || null; } catch {}";
  assert.equal(src.split(target).length, 2, 'Review system-reliability.js releaseInfo');
  src = src.replace(target, () => 'release = ' + JSON.stringify(swRelease) + ';');
  return src;
}

function buildQuickPlaySource() {
  let src = fs.readFileSync(path.join(root, 'quickplay-staging-routes.js'), 'utf8').replace(/\r\n/g, '\n');
  const timerBlock = '  const cleanupTimer=setInterval(cleanup,60*60*1000);\n  cleanupTimer.unref?.();';
  assert.equal(src.split(timerBlock).length, 2, 'Review QuickPlay cleanup timer');
  // Cleanup runs in attendigo-jobs.mjs hourly cron instead of a dangling isolate timer.
  src = src.replace(timerBlock, () => '  void cleanup;');
  return src;
}

function buildSf2RoutesSource() {
  let src = fs.readFileSync(path.join(root, 'sf2-routes.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(
    sha256(src),
    '562c9078e0a5270600b14fafd773d654b4bf974581792d58d6b0e673e45a2b15',
    'Review sf2-routes.js changes before updating Worker build'
  );
  const marker = "      if (err.code === 'UNSAFE_REPORT_PATH') return res.status(400).json({ error: 'Invalid stored report path.' });";
  assert.equal(src.split(marker).length, 2, 'Review sf2-routes.js legacy download catch');
  src = src.replace(
    marker,
    () => "      if (err.code === 'LEGACY_RENDER_STORAGE') { res.setHeader('X-Attendigo-Legacy-Render', '1'); return res.status(503).json({ error: 'Legacy workbook storage is unavailable.' }); }\n" + marker
  );
  return src;
}

function build(options = {}) {
  const authSecurityPath = path.join(root, 'auth-security.js');
  const requestLimiterPath = path.join(root, 'request-limiter.js');
  const authObjectPath = path.join(__dirname, 'auth-object.mjs');
  const migratePath = path.join(root, 'scripts', 'migrate.js');

  return bundle({
    entryPoints: [path.join(__dirname, 'attendigo-worker.mjs')],
    minify: true,
    conditions: ['workerd', 'worker'],
    alias: { depd: require.resolve('depd/lib/browser') },
    define: {
      __dirname: JSON.stringify('/bundle'),
      __filename: JSON.stringify('/bundle/server.js')
    },
    external: ['cloudflare:node', 'cloudflare:workers', 'cloudflare:sockets'],
    ...options,
    plugins: [
      ...(options.plugins || []),
      {
        name: 'attendigo-unified-worker',
        setup(b) {
          // Virtual precomputed static metadata (CSP hashes, sw.js release).
          b.onResolve({ filter: /^attendigo:static-meta$/ }, () => ({ path: 'static-meta.mjs', namespace: 'attendigo' }));
          b.onLoad({ filter: /^static-meta\.mjs$/, namespace: 'attendigo' }, () => ({
            contents: buildStaticMetaSource(),
            loader: 'js',
            resolveDir: root
          }));

          // Virtual Express application compiled from server.js (without startup/static/listen).
          b.onResolve({ filter: /^attendigo:express-app$/ }, () => ({ path: 'express-app.cjs', namespace: 'attendigo' }));
          b.onLoad({ filter: /^express-app\.cjs$/, namespace: 'attendigo' }, () => ({
            contents: buildExpressAppSource(),
            loader: 'js',
            resolveDir: root
          }));

          // Virtual server job functions for scheduled cron handler.
          b.onResolve({ filter: /^attendigo:server-jobs$/ }, () => ({ path: 'server-jobs.cjs', namespace: 'attendigo' }));
          b.onLoad({ filter: /^server-jobs\.cjs$/, namespace: 'attendigo' }, () => ({
            contents: buildServerJobsSource(),
            loader: 'js',
            resolveDir: root
          }));

          // Route Express password hash/verify calls through PasswordEngine DO.
          // PasswordEngine itself (auth-object.mjs) keeps the real scrypt auth-security.js.
          b.onResolve({ filter: /^\.\/auth-security(?:\.js)?$/ }, args => {
            if (path.resolve(args.importer) === authObjectPath) {
              return { path: authSecurityPath };
            }
            return { path: path.join(__dirname, 'worker-auth-security.mjs') };
          });
          b.onResolve({ filter: /^\.\.\/auth-security(?:\.js)?$/ }, args => {
            if (path.resolve(args.importer) === authObjectPath) {
              return { path: authSecurityPath };
            }
            return { path: path.join(__dirname, 'worker-auth-security.mjs') };
          });

          // Route all Express IP/account rate limiters through LoginBudget DO.
          b.onResolve({ filter: /^\.\/request-limiter(?:\.js)?$/ }, () => ({
            path: path.join(__dirname, 'worker-request-limiter.mjs')
          }));
          b.onResolve({ filter: /^\.\.\/request-limiter(?:\.js)?$/ }, () => ({
            path: path.join(__dirname, 'worker-request-limiter.mjs')
          }));

          // Precomputed migration 124/125 evidence (zero runtime fs.readdir).
          b.onLoad({ filter: new RegExp('^' + migratePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({
            contents: buildMigrationManifestSource(),
            loader: 'js',
            resolveDir: root
          }));

          // Precomputed help-governance inventory (zero runtime fs.readFileSync).
          b.onLoad({ filter: /[/\\]help-governance\.js$/ }, () => ({
            contents: buildPrecomputedHelpGovernanceSource(),
            loader: 'js',
            resolveDir: root
          }));

          // Precomputed sw.js release string for system-reliability.js.
          b.onLoad({ filter: /[/\\]system-reliability\.js$/ }, () => ({
            contents: buildSystemReliabilitySource(),
            loader: 'js',
            resolveDir: root
          }));

          // Remove isolate-scoped setInterval from quickplay-staging-routes.js.
          b.onLoad({ filter: /[/\\]quickplay-staging-routes\.js$/ }, () => ({
            contents: buildQuickPlaySource(),
            loader: 'js',
            resolveDir: root
          }));

          // Tag legacy Render-disk-only SF2 downloads for read-only fallback.
          b.onLoad({ filter: /[/\\]sf2-routes\.js$/ }, () => ({
            contents: buildSf2RoutesSource(),
            loader: 'js',
            resolveDir: root
          }));
          // sf2-master-export.js runs top-level require.resolve('jszip', ...) which does not exist in Workers;
          // its routes (/api/sf2/export, POST /api/sf2/submissions) are intercepted by render-fallback.mjs.
          b.onLoad({ filter: /[/\\]sf2-master-export\.js$/ }, ({ path: p }) => {
            const lookup = "require(require.resolve('jszip',{paths:[require.resolve('exceljs')]}))";
            const src = fs.readFileSync(p, 'utf8');
            assert.equal(src.split(lookup).length, 2, 'Review sf2-master-export.js JSZip import');
            return {
              contents: src.replace(lookup, () => 'null'),
              loader: 'js',
              resolveDir: root
            };
          });
          b.onLoad({ filter: /[/\\]private-report-files\.js$/ }, () => ({
            contents: [
              "'use strict';",
              "const path = require('node:path');",
              "async function readLegacyReport() { throw Object.assign(new Error('Legacy workbook storage requires Render origin.'), { code: 'LEGACY_RENDER_STORAGE' }); }",
              "function attachmentName(value) { return path.basename(String(value || 'submitted-sf2.xlsx')).replace(/[^\\x20-\\x7e]|[\"\\\\]/g, '_').slice(0, 200); }",
              'module.exports = { readLegacyReport, attachmentName };'
            ].join('\n'),
            loader: 'js',
            resolveDir: root
          }));

          // Convert sms-service.js and parent-web-push.js into one-shot batch ticks (no setInterval).
          b.onLoad({ filter: /[/\\]sms-service\.js$/ }, () => ({
            contents: singleBatchTransform(
              'sms-service.js',
              ' const observed=providerReady',
              '\n}\nmodule.exports',
              ' return {tick};',
              '19f7335a80a8d36a65823754c3b50646347c15e159dbee5a18efaab743b6363e'
            ),
            loader: 'js',
            resolveDir: root
          }));
          b.onLoad({ filter: /[/\\]parent-web-push\.js$/ }, () => ({
            contents: singleBatchTransform(
              'parent-web-push.js',
              " const observed=require('./maintenance')",
              '\n}\nmodule.exports',
              ' return {tick:processBatch};',
              'e37130720777975886191712eda9f696436990a4dd8e78c4dc42070df343b6fc'
            ),
            loader: 'js',
            resolveDir: root
          }));

          // Fail-closed stubs for the 5 native/heavy binary dependencies whose 15 routes
          // are intercepted by render-fallback.mjs before Express.
          b.onResolve(
            { filter: /^(@napi-rs\/canvas|@aws-sdk\/client-s3|exceljs|@stackline\/xlsx|pdfjs-dist(?:\/.*)?)$/ },
            args => ({ path: args.path, namespace: 'render-only-dep' })
          );
          b.onLoad({ filter: /.*/, namespace: 'render-only-dep' }, args => ({
            contents: [
              'const unavailable = new Proxy(function(){ throw Object.assign(new Error("Requires Render fallback: ' + args.path + '"), { status: 503 }); }, {',
              '  get(_t, prop){ if (prop === "__esModule") return false; if (prop === "default") return unavailable; return unavailable; }',
              '});',
              'export default unavailable;'
            ].join('\n'),
            loader: 'js'
          }));
        }
      }
    ]
  });
}

module.exports = { build, computeStaticCspScriptHashes };

if (require.main === module) {
  build().then(result => {
    const code = result.outputFiles[0].text;
    const rawBytes = Buffer.byteLength(code);
    const gzBytes = gzipSync(code, { level: 9 }).length;
    assert.ok(gzBytes < 2.5 * 1024 * 1024, 'Worker gzip size exceeds safe Workers Free headroom: ' + gzBytes);
    const outArg = process.argv.indexOf('--out');
    if (outArg >= 0 && process.argv[outArg + 1]) {
      const target = path.resolve(process.argv[outArg + 1]);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, code);
      console.error(`Built unified Worker: raw=${(rawBytes / 1024 / 1024).toFixed(2)} MiB, gzip=${(gzBytes / 1024 / 1024).toFixed(2)} MiB (${gzBytes} bytes) -> ${target}`);
    } else {
      process.stdout.write(code);
    }
  }).catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
