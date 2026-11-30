'use strict';

// Verify an explicit, already-built release without installing dependencies or
// touching an existing school database. Use test-local-postgres.js to supply
// the disposable loopback attendigo_test cluster used only for CREATE DATABASE.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { fork, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');

const runFile = promisify(execFile);
const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.join(ROOT, 'docs', 'evidence', 'release-verification.json');
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 512 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const elapsed = start => Math.round((performance.now() - start) * 1000) / 1000;
const inside = (root, filename) => filename === root || filename.startsWith(root + path.sep);

function safeRelative(value) {
  assert.equal(typeof value, 'string', 'Archive and manifest paths must be strings.');
  const name = value.replace(/^\.\//, '').replace(/\/$/, '');
  assert.ok(name && !/[\\\x00-\x1f\x7f]/.test(name) && !path.posix.isAbsolute(name) && !/^[A-Za-z]:/.test(name), 'Unsafe archive or manifest path.');
  assert.ok(name.split('/').every(part => part && part !== '.' && part !== '..'), 'Archive traversal or empty path component rejected.');
  return name;
}

function tarNumber(block, offset, length) {
  assert.ok(block.subarray(offset, offset + length).every(byte => byte < 128), 'Binary tar numeric headers are unsupported.');
  const text = block.subarray(offset, offset + length).toString('ascii').replace(/\0.*$/, '').trim();
  assert.ok(!text || /^[0-7]+$/.test(text), 'Unsupported numeric tar header.');
  const value = text ? Number.parseInt(text, 8) : 0;
  assert.ok(Number.isSafeInteger(value) && value >= 0, 'Invalid numeric tar header.');
  return value;
}

function paxFields(buffer) {
  const fields = {};
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(32, offset);
    assert.ok(space > offset, 'Malformed PAX record.');
    const lengthText = buffer.subarray(offset, space).toString('ascii');
    assert.match(lengthText, /^\d+$/, 'Malformed PAX record length.');
    const length = Number(lengthText), end = offset + length;
    assert.ok(Number.isSafeInteger(length) && end > space + 1 && end <= buffer.length && buffer[end - 1] === 10, 'Malformed PAX record boundary.');
    const text = buffer.subarray(space + 1, end - 1).toString('utf8'), equals = text.indexOf('=');
    assert.ok(equals > 0, 'Malformed PAX key/value.');
    fields[text.slice(0, equals)] = text.slice(equals + 1);
    offset = end;
  }
  return fields;
}

// Parse and validate every entry before writing any extracted bytes. Links are
// installed last, so an archive cannot redirect a later file write via a link.
function parseTar(buffer) {
  const entries = [], names = new Set();
  let offset = 0, globalPax = {}, nextPax = {}, longName, longLink, ended = false;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512); offset += 512;
    if (header.every(byte => byte === 0)) {
      assert.ok(buffer.subarray(offset).every(byte => byte === 0), 'Unexpected data after the tar end marker.');
      ended = true; break;
    }
    const expected = tarNumber(header, 148, 8);
    let actual = 0;
    for (let i = 0; i < header.length; i++) actual += i >= 148 && i < 156 ? 32 : header[i];
    assert.equal(actual, expected, 'Tar header checksum mismatch.');
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/, '');
    const type = String.fromCharCode(header[156] || 48);
    let size = tarNumber(header, 124, 12);
    const extension = ['x', 'g', 'L', 'K'].includes(type);
    const pax = { ...globalPax, ...nextPax };
    if (!extension && pax.size !== undefined) {
      assert.match(pax.size, /^\d+$/, 'Invalid PAX file size.'); size = Number(pax.size);
    }
    assert.ok(Number.isSafeInteger(size) && size >= 0 && size <= (extension ? 65536 : MAX_FILE_BYTES), 'Archive entry exceeds its bounded extraction size.');
    assert.ok(offset + size <= buffer.length, 'Truncated tar entry.');
    const data = buffer.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 'x' || type === 'g') {
      const values = paxFields(data);
      assert.ok(!Object.keys(values).some(key => key.startsWith('GNU.sparse')), 'Sparse tar entries are unsupported.');
      if (type === 'g') globalPax = { ...globalPax, ...values }; else nextPax = values;
      continue;
    }
    if (type === 'L' || type === 'K') {
      const value = data.toString('utf8').replace(/\0.*$/, '');
      if (type === 'L') longName = value; else longLink = value;
      continue;
    }
    assert.ok(['0', '5', '2', '1'].includes(type), `Unsupported tar entry type: ${type}`);
    const prefix = field(345, 155);
    const name = safeRelative(pax.path || longName || (prefix ? prefix + '/' : '') + field(0, 100));
    assert.ok(!names.has(name), 'Duplicate tar paths are not allowed.'); names.add(name);
    const link = pax.linkpath || longLink || field(157, 100);
    if (type !== '0') assert.equal(size, 0, 'Non-file tar entry contains unexpected data.');
    entries.push({ name, type, size, mode: tarNumber(header, 100, 8), data, link });
    assert.ok(entries.length <= 50000, 'Archive contains too many entries.');
    nextPax = {}; longName = undefined; longLink = undefined;
  }
  assert.ok(ended && entries.length, 'Tar archive has no complete end marker or entries.');
  const roots = new Set(entries.map(entry => entry.name.split('/')[0]));
  assert.equal(roots.size, 1, 'Release archive must have one top-level directory.');
  const rootName = [...roots][0];
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  assert.match(rootName, /^attendigo-[A-Za-z0-9][A-Za-z0-9._+-]*$/, 'Unexpected release root name.');
  assert.ok(entries.some(entry => entry.name === rootName && entry.type === '5'), 'Release root must be a directory.');
  for (const entry of entries) {
    for (let parent = path.posix.dirname(entry.name); parent !== '.'; parent = path.posix.dirname(parent)) {
      const existing = byName.get(parent);
      assert.ok(!existing || existing.type === '5', 'Archive file or link cannot be a parent directory.');
    }
    if (entry.type === '1' || entry.type === '2') {
      assert.ok(entry.name.startsWith(rootName + '/node_modules/'), 'Source files may not be links.');
      assert.ok(entry.link && !/[\\\x00-\x1f\x7f]/.test(entry.link) && !path.posix.isAbsolute(entry.link) && !/^[A-Za-z]:/.test(entry.link), 'Unsafe archive link.');
      const target = entry.type === '1' ? path.posix.normalize(entry.link) : path.posix.normalize(path.posix.join(path.posix.dirname(entry.name), entry.link));
      assert.ok(target.startsWith(rootName + '/node_modules/'), 'Archive link escapes bundled dependencies.');
      assert.equal(byName.get(target)?.type, '0', 'Archive links must point directly to bundled regular files.');
      entry.target = target;
    }
  }
  return { entries, rootName };
}

async function extractRelease(artifact, directory) {
  const stat = await fs.stat(artifact);
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= MAX_ARCHIVE_BYTES, 'Choose a release tar.gz smaller than 256 MiB.');
  const sidecar = (await fs.readFile(artifact + '.sha256', 'utf8')).trim();
  const match = sidecar.match(/^([a-fA-F0-9]{64})[ \t]+\*?([^\r\n]+)$/);
  assert.ok(match && match[2].trim() === path.basename(artifact), 'SHA256 sidecar must name this exact archive.');
  const compressed = await fs.readFile(artifact), checksum = sha256(compressed);
  assert.equal(checksum, match[1].toLowerCase(), 'Release SHA256 does not match its sidecar.');
  const { entries, rootName } = parseTar(zlib.gunzipSync(compressed, { maxOutputLength: MAX_EXPANDED_BYTES }));
  for (const entry of entries.filter(item => item.type === '5')) await fs.mkdir(path.join(directory, entry.name), { recursive: true, mode: 0o700 });
  for (const entry of entries.filter(item => item.type === '0')) {
    const destination = path.join(directory, entry.name);
    assert.ok(inside(directory, destination), 'Extraction path escaped its temporary directory.');
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await fs.writeFile(destination, entry.data, { flag: 'wx', mode: entry.mode & 0o111 ? 0o700 : 0o600 });
  }
  for (const entry of entries.filter(item => ['1', '2'].includes(item.type))) {
    const destination = path.join(directory, entry.name), target = path.join(directory, entry.target);
    assert.ok((await fs.lstat(target)).isFile(), 'Archive link target is not a regular file.');
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    if (entry.type === '1') await fs.link(target, destination); else await fs.symlink(entry.link, destination);
    assert.ok(inside(path.join(directory, rootName, 'node_modules'), await fs.realpath(destination)), 'Extracted link escaped bundled dependencies.');
  }
  return { directory: path.join(directory, rootName), rootName, sha256: checksum, bytes: compressed.length,
    entries: entries.map(({ data, ...entry }) => ({ ...entry, relative: entry.name.slice(rootName.length + 1) })) };
}

async function validateRelease(release) {
  const root = release.directory;
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'release-manifest.json'), 'utf8'));
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(release.rootName, `attendigo-${pkg.version}`);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.dependenciesBundled, true);
  assert.equal(manifest.credentialsOrSchoolDataBundled, false);
  assert.ok(manifest.sourceHashes && typeof manifest.sourceHashes === 'object' && !Array.isArray(manifest.sourceHashes), 'Release manifest lacks source hashes.');
  const sourceFiles = new Set(), dependencies = new Set();
  for (const entry of release.entries) {
    const file = entry.relative; if (!file) continue;
    const parts = file.split('/');
    assert.ok(!parts.includes('.git'), 'Release contains Git history.');
    assert.ok(!parts.some(part => /^\.env(?:\.|$)/.test(part)) || file === '.env.example', 'Release contains a private environment file.');
    assert.ok(!['storage', 'student-photos', 'teacher-photos', 'sf2', 'uploads', 'backups', 'database-backups', 'db-backups', 'private', 'secrets', 'credentials', 'dist', '.artifacts', '.cache'].includes(parts[0]), 'Release contains live storage or generated build data.');
    assert.ok(!/(?:^|\/)node_modules\/(?:playwright(?:-core|-test)?|@playwright\/[^/]+)(?:\/|$)/.test(file), 'Release contains development Playwright dependencies.');
    if (entry.type === '0' && !file.startsWith('node_modules/') && file !== 'release-manifest.json') sourceFiles.add(file);
    if (entry.type === '0' && /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(file)) dependencies.add(file.slice(0, -'/package.json'.length));
  }
  for (const [file, checksum] of Object.entries(manifest.sourceHashes)) {
    assert.equal(safeRelative(file), file, 'Manifest path is not canonical.');
    assert.ok(!file.startsWith('node_modules/') && file !== 'release-manifest.json' && sourceFiles.has(file), 'Manifest entry is not an extracted source file.');
    assert.match(checksum, /^[a-f0-9]{64}$/);
    assert.equal(sha256(await fs.readFile(path.join(root, file))), checksum, `Source hash mismatch: ${file}`);
    sourceFiles.delete(file);
  }
  assert.equal(sourceFiles.size, 0, 'Extracted source files are missing from the release manifest.');
  assert.ok(lock.packages && dependencies.size > 0, 'Bundled production dependencies are missing.');
  for (const dependency of dependencies) {
    const expected = lock.packages[dependency];
    assert.ok(expected && expected.dev !== true, `Development or unlocked dependency bundled: ${dependency}`);
    const installed = JSON.parse(await fs.readFile(path.join(root, dependency, 'package.json'), 'utf8'));
    assert.equal(installed.version, expected.version, `Bundled dependency version mismatch: ${dependency}`);
  }
  for (const [dependency, definition] of Object.entries(lock.packages)) {
    if (!dependency.startsWith('node_modules/')) continue;
    if (definition.dev === true) assert.ok(!dependencies.has(dependency), `Development dependency bundled: ${dependency}`);
    else if (!definition.optional) assert.ok(dependencies.has(dependency), `Production dependency missing: ${dependency}`);
  }
  const bundleRequire = createRequire(path.join(root, 'package.json'));
  const direct = {};
  for (const name of Object.keys(pkg.dependencies || {})) {
    const resolved = await fs.realpath(bundleRequire.resolve(name));
    assert.ok(inside(path.join(root, 'node_modules'), resolved), `Dependency resolved outside the release: ${name}`);
    direct[name] = path.relative(root, resolved).split(path.sep).join('/');
  }
  return { manifest, pkg, bundleRequire, sourceFileCount: Object.keys(manifest.sourceHashes).length, dependencyCount: dependencies.size, directDependencies: direct };
}

function assertTestTarget() {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL is required; use the disposable test-local-postgres.js wrapper.');
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && decodeURIComponent(url.pathname.slice(1)) === 'attendigo_test' && process.env.NODE_ENV === 'test', 'Release verification requires a loopback attendigo_test database under NODE_ENV=test.');
  return url;
}

function runtimeEnvironment(databaseUrl, storage) {
  const env = { PATH: process.env.PATH || '', NODE_ENV: 'test', FORCE_HTTPS: 'false', TRUST_PROXY: 'false', HOST: '127.0.0.1', PORT: '0',
    DATABASE_URL: databaseUrl, STORAGE_DIR: storage, PG_POOL_MAX: '4', NODE_PATH: '', NODE_OPTIONS: '', TZ: 'UTC' };
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[name]) env[name] = process.env[name];
  return env;
}

function moduleAudit(bundleRoot) {
  const modules = Object.keys(require.cache).filter(file => file !== __filename);
  return { loadedModuleCount: modules.length, externalModules: modules.filter(file => !inside(bundleRoot, file)) };
}

async function serveExtracted(bundleRoot) {
  assert.ok(typeof process.send === 'function', 'The extracted-server mode is an internal IPC child.');
  const bundleRequire = createRequire(path.join(bundleRoot, 'package.json'));
  const { start } = bundleRequire('./server');
  const { createPool } = bundleRequire('./db');
  const runtime = await start({ pool: createPool(), host: '127.0.0.1', port: 0 });
  let closing;
  const stop = () => closing ||= runtime.close({ force: true }).then(() => { if (process.connected) process.disconnect(); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop().catch(() => { process.exitCode = 1; }));
  process.on('message', message => {
    if (message?.type === 'shutdown') stop().catch(() => { process.exitCode = 1; });
    else if (message?.type === 'audit') process.send({ type: 'audit', ...moduleAudit(bundleRoot) });
  });
  process.send({ type: 'ready', base: `http://127.0.0.1:${runtime.server.address().port}`, ...moduleAudit(bundleRoot) });
}

function childMessage(child, type, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError); };
    const onMessage = message => { if (message?.type === type) { cleanup(); resolve(message); } else if (message?.type === 'error') { cleanup(); reject(new Error(message.error)); } };
    const onExit = () => { cleanup(); reject(new Error('Extracted server exited before the expected response.')); };
    const onError = error => { cleanup(); reject(error); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Extracted server ${type} timed out.`)); }, timeoutMs);
    child.on('message', onMessage); child.once('exit', onExit); child.once('error', onError);
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  if (child.connected) child.send({ type: 'shutdown' }); else child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 10000); force.unref();
  try { await exited; } finally { clearTimeout(force); }
}

async function exerciseApplication(release, validated, base, pool, report) {
  const schoolId = crypto.randomUUID(), adminId = crypto.randomUUID();
  const schoolCode = 'RELEASE-' + crypto.randomBytes(8).toString('hex');
  const schoolName = 'Synthetic release verification school';
  const password = 'Synthetic release ' + crypto.randomBytes(24).toString('base64url');
  const { hashPassword } = validated.bundleRequire('./auth-security');
  const hash = await hashPassword(password);
  await pool.query('INSERT INTO schools(school_id,school_code,school_name) VALUES($1,$2,$3)', [schoolId, schoolCode, schoolName]);
  await pool.query("INSERT INTO school_users(user_id,school_id,username,display_name,password_hash,role) VALUES($1,$2,'release-admin','Synthetic release administrator',$3,'SCHOOL_ADMIN')", [adminId, schoolId, hash]);
  report.fixture = { school: 'Synthetic release verification school', seededDirectly: ['One synthetic school', 'One administrator with an extracted-module password hash'], registeredByHttp: 0 };
  let token;
  async function request(route, { method = 'GET', body, authenticated = true, status = 200 } = {}) {
    assert.ok(route.startsWith('/') && !route.startsWith('//'), 'Verifier requests must stay on the loopback release server.');
    const start = performance.now();
    const response = await fetch(base + route, { method, redirect: 'error', headers: {
      ...(authenticated && token ? { Authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const buffer = Buffer.from(await response.arrayBuffer()), contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') && buffer.length ? JSON.parse(buffer.toString()) : undefined;
    report.httpRequests.push({ method, path: route, status: response.status, expectedStatus: status, bytes: buffer.length, durationMs: elapsed(start) });
    assert.equal(response.status, status, `${method} ${route} returned ${response.status}: ${data?.error || 'unexpected status'}`);
    return { response, buffer, data };
  }

  const health = await request('/health', { authenticated: false });
  assert.equal(health.data.ok, true); assert.equal(health.data.database, 'up'); assert.equal(health.data.build, validated.pkg.version);
  for (const [file, checksum] of Object.entries(validated.manifest.sourceHashes).filter(([file]) => file.startsWith('public/'))) {
    const route = '/' + file.slice('public/'.length).split('/').map(encodeURIComponent).join('/');
    const asset = await request(route, { authenticated: false });
    assert.equal(sha256(asset.buffer), checksum, `HTTP asset differs from the verified release source: ${file}`);
  }
  const entry = await request('/', { authenticated: false });
  assert.equal(sha256(entry.buffer), validated.manifest.sourceHashes['public/index.html']);
  const login = await request('/api/auth/school/login', { method: 'POST', authenticated: false, body: { schoolCode, username: 'release-admin', password } });
  token = login.data.accessToken; assert.ok(token); assert.equal(login.data.user.userId, adminId);
  const me = await request('/api/auth/me'); assert.equal(me.data.user.schoolId, schoolId);
  const context = await request('/api/client-context'); assert.equal(context.data.principalId, adminId);
  const studentId = 'RELEASE-LEARNER', learnerName = 'Synthetic release learner', gradeLevel = 'Grade 7', section = 'RELEASE';
  const learner = await request('/api/students', { method: 'POST', status: 201, body: { studentId, fullName: learnerName, gradeLevel, section, parentName: 'Synthetic guardian', parentMobile: '09000000000' } });
  assert.equal(learner.data.student.studentId, studentId);
  report.fixture.registeredByHttp = 1;
  const roster = await request('/api/students'); assert.equal(roster.data.students.length, 1);
  const qr = await request(`/api/students/${studentId}/qr`); assert.match(qr.data.qrDataUrl, /^data:image\/png;base64,/);
  await request(`/api/sf2/students/${studentId}/sex`, { method: 'PATCH', body: { sex: 'MALE' } });
  const now = new Date(), previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const month = previousMonth.toISOString().slice(0, 7), year = previousMonth.getUTCFullYear(), schoolYear = `${year}-${year + 1}`;
  await request('/api/settings', { method: 'PUT', body: { schoolStartTime: '07:30', schoolGraceMinutes: 5, officialSchoolId: '123456', schoolYear } });
  const settings = await request('/api/settings'); assert.equal(settings.data.officialSchoolId, '123456'); assert.equal(settings.data.schoolYear, schoolYear);
  const period = await request('/api/periods', { method: 'POST', status: 201, body: { periodName: 'Synthetic verification period', subjectName: 'Synthetic subject', gradeLevel, section, startTime: '07:30', endTime: '08:30', graceMinutes: 5 } });
  const periodId = period.data.period.periodId;
  const calendar = await request(`/api/calendar?month=${month}`), dates = calendar.data.instructionalDates;
  assert.ok(Array.isArray(dates) && dates.length > 0 && dates.length <= 25);
  const gate = { eventId: crypto.randomUUID(), studentId, deviceId: 'RELEASE-VERIFIER', attendanceScope: 'SCHOOL', eventType: 'TIME_IN', occurredAt: `${dates[0]}T07:15:00+08:00`, schoolDate: dates[0], metadata: { source: 'release-verification' } };
  const first = await request('/api/sync/events', { method: 'POST', body: { events: [gate] } });
  assert.equal(first.data.results[0].status, 'ACCEPTED');
  const replay = await request('/api/sync/events', { method: 'POST', body: { events: [gate] } });
  assert.equal(replay.data.results[0].status, 'ALREADY_SYNCED');
  const classEvents = dates.map(date => ({ ...gate, eventId: crypto.randomUUID(), attendanceScope: 'CLASS', periodId, occurredAt: `${date}T07:30:00+08:00`, schoolDate: date }));
  const attendance = await request('/api/sync/events', { method: 'POST', body: { events: classEvents } });
  assert.equal(attendance.data.results.length, dates.length); assert.ok(attendance.data.results.every(event => event.status === 'ACCEPTED'));
  const counts = (await pool.query('SELECT (SELECT COUNT(*)::int FROM attendance_events WHERE event_id=$1) AS attendance, (SELECT COUNT(*)::int FROM sms_outbox WHERE event_id=$1) AS notifications', [gate.eventId])).rows[0];
  assert.deepEqual(counts, { attendance: 1, notifications: 1 });
  const reportQuery = new URLSearchParams({ month, gradeLevel, section, mode: 'OFFICIAL' }).toString();
  const preview = await request('/api/sf2/preview?' + reportQuery);
  assert.equal(preview.data.summary.pending, 0); assert.equal(preview.data.summary.present, dates.length);
  const exported = await request('/api/sf2/export?' + reportQuery);
  assert.match(exported.response.headers.get('content-type'), /spreadsheetml/);
  const ExcelJS = validated.bundleRequire('exceljs'), workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(exported.buffer);
  const sheet = workbook.worksheets[0]; assert.ok(sheet);
  assert.equal(sheet.getCell('C6').value, '123456'); assert.equal(sheet.getCell('K6').value, schoolYear);
  assert.equal(sheet.getCell('C8').value, schoolName); assert.equal(sheet.getCell('B14').value, learnerName);
  for (let index = 0; index < dates.length; index++) assert.equal(sheet.getCell(35, 4 + index).value, 1);
  report.behavior = { authenticatedAdministrator: true, registeredLearners: 1, generatedQrImage: true, gateEvent: { accepted: 1, exactReplay: 'ALREADY_SYNCED', storedRows: counts.attendance, queuedNotifications: counts.notifications }, classAttendance: { month, accepted: dates.length }, officialSf2: { exported: true, bytes: exported.buffer.length, sha256: sha256(exported.buffer), schoolIdHeader: '123456', schoolYear, verifiedLearnerRows: 1, verifiedPresentDays: dates.length }, externalServicesCalled: false, smsDelivery: 'Not attempted; the worker is not started.' };
}

async function main() {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/verify-release.js /absolute/path/attendigo-<version>.tar.gz');
  const artifact = path.resolve(process.argv[2]); assert.ok(artifact.endsWith('.tar.gz'), 'An explicit .tar.gz artifact argument is required.');
  const testTarget = assertTestTarget();
  const report = { schemaVersion: 1, startedAt: new Date().toISOString(), status: 'running', artifact: { path: artifact }, environment: { node: process.version, platform: process.platform, architecture: process.arch, mode: 'HTTP loopback test; isolated synthetic PostgreSQL database' }, checks: [], httpRequests: [], cleanup: {}, limitations: ['SHA256 sidecars detect artifact changes but are not a publisher signature.', 'This smoke verification uses a fresh synthetic school, not a production migration or restore.', 'HTTP loopback does not verify production TLS, school LAN networking, physical cameras, printers, or SMS delivery.', 'The archive includes source tests for review, but development browser dependencies must not be bundled.'] };
  report.verifier = { path: 'scripts/verify-release.js', sha256: sha256(await fs.readFile(__filename)) };
  let temporary, release, validated, admin, pool, child, database, databaseCreated = false, failure;
  let childOutput = '';
  const interrupted = signal => { failure ||= new Error(`Verification interrupted by ${signal}.`); child?.kill('SIGTERM'); };
  const onInt = () => interrupted('SIGINT'), onTerm = () => interrupted('SIGTERM');
  process.once('SIGINT', onInt); process.once('SIGTERM', onTerm);
  const checkInterrupted = () => { if (failure) throw failure; };
  const cleanError = error => String(error?.message || error).replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[database URL omitted]');
  try {
    temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'attendigo-release-verify-')); await fs.chmod(temporary, 0o700);
    release = await extractRelease(artifact, temporary); checkInterrupted();
    report.artifact = { path: artifact, sha256: release.sha256, bytes: release.bytes, root: release.rootName };
    report.checks.push({ name: 'sha256_sidecar_and_safe_extraction', ok: true, archiveEntries: release.entries.length });
    validated = await validateRelease(release); checkInterrupted();
    report.manifest = { version: validated.manifest.version, sourceCommit: validated.manifest.sourceCommit, sourceWorkingTreeModified: validated.manifest.sourceWorkingTreeModified, sourceFileCount: validated.sourceFileCount };
    report.checks.push({ name: 'manifest_sources_and_forbidden_artifact_paths', ok: true, sourceFilesVerified: validated.sourceFileCount });
    report.dependencies = { installedProductionPackages: validated.dependencyCount, directResolutions: validated.directDependencies, installedDuringVerification: false };
    report.checks.push({ name: 'bundled_production_dependencies_only', ok: true });
    const { Client, Pool } = validated.bundleRequire('pg');
    admin = new Client({ connectionString: testTarget.toString(), connectionTimeoutMillis: 3000, statement_timeout: 30000 }); await admin.connect();
    const targetInfo = (await admin.query('SELECT current_database() AS database, current_setting(\'server_version\') AS version')).rows[0];
    assert.equal(targetInfo.database, 'attendigo_test');
    database = 'attendigo_release_verify_' + crypto.randomBytes(12).toString('hex');
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0 ENCODING 'UTF8'`); databaseCreated = true;
    const databaseUrl = new URL(testTarget); databaseUrl.pathname = '/' + database;
    pool = new Pool({ connectionString: databaseUrl.toString(), max: 2, connectionTimeoutMillis: 3000, statement_timeout: 30000 });
    pool.on('error', () => {});
    const initial = await pool.query("SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema='public'");
    assert.equal(initial.rows[0].count, 0);
    report.database = { createdDatabase: database, serverVersion: targetInfo.version, initiallyEmptyPublicTables: true, originalTestDatabaseModified: false };
    const storage = path.join(temporary, 'private-storage'); await fs.mkdir(storage, { mode: 0o700 });
    const env = runtimeEnvironment(databaseUrl.toString(), storage);
    child = fork(__filename, ['--serve-extracted', release.directory], { cwd: release.directory, execArgv: [], env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { childOutput = (childOutput + data).slice(-20000); });
    const ready = await childMessage(child, 'ready'); assert.deepEqual(ready.externalModules, []); checkInterrupted();
    const migrations = await pool.query('SELECT migration_name,checksum FROM schema_migrations ORDER BY migration_name');
    report.migrations = migrations.rows;
    report.checks.push({ name: 'extracted_startup_and_empty_database_migrations', ok: true, migrationsApplied: migrations.rowCount });
    await exerciseApplication(release, validated, ready.base, pool, report); checkInterrupted();
    report.checks.push({ name: 'actual_http_auth_roster_attendance_replay_and_official_sf2', ok: true });
    const diagnostic = await runFile(process.execPath, ['scripts/diagnose.js'], { cwd: release.directory, env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
    report.diagnostics = JSON.parse(diagnostic.stdout); assert.equal(report.diagnostics.ok, true);
    report.checks.push({ name: 'extracted_diagnostic_command', ok: true });
    const audited = childMessage(child, 'audit'); child.send({ type: 'audit' });
    const serverAudit = await audited; assert.deepEqual(serverAudit.externalModules, []);
    const driverAudit = moduleAudit(release.directory); assert.deepEqual(driverAudit.externalModules, []);
    report.dependencies.serverLoadedModuleCount = serverAudit.loadedModuleCount;
    report.dependencies.driverLoadedModuleCount = driverAudit.loadedModuleCount;
    report.checks.push({ name: 'runtime_module_resolution_stays_in_extracted_release', ok: true });
    report.status = 'passed';
  } catch (error) { failure = error; report.status = 'failed'; report.error = cleanError(error); }
  finally {
    try { await stopChild(child); report.cleanup.serverStopped = child ? true : null; }
    catch (error) { report.cleanup.serverStopped = false; report.cleanup.serverError = cleanError(error); failure ||= error; }
    try { await pool?.end(); report.cleanup.applicationPoolClosed = pool ? true : null; }
    catch (error) { report.cleanup.applicationPoolClosed = false; failure ||= error; }
    if (databaseCreated) {
      try { await admin.query(`DROP DATABASE "${database}"`); report.cleanup.ownedDatabaseDropped = true; }
      catch (error) { report.cleanup.ownedDatabaseDropped = false; report.cleanup.databaseError = cleanError(error); failure ||= error; }
    } else report.cleanup.ownedDatabaseDropped = null;
    await admin?.end().catch(error => { failure ||= error; });
    if (temporary) {
      try { await fs.rm(temporary, { recursive: true, force: true }); report.cleanup.ownedTemporaryDirectoryRemoved = true; }
      catch (error) { report.cleanup.ownedTemporaryDirectoryRemoved = false; report.cleanup.directoryError = cleanError(error); failure ||= error; }
    }
    process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
    if (failure) { report.status = 'failed'; report.error ||= cleanError(failure); report.serverOutput = cleanError(childOutput); }
    report.completedAt = new Date().toISOString();
    await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
    const reportTemp = OUTPUT + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(reportTemp, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await fs.rename(reportTemp, OUTPUT);
  }
  console.log(JSON.stringify({ status: report.status, artifact: report.artifact, evidence: OUTPUT, httpRequests: report.httpRequests.length, cleanup: report.cleanup }, null, 2));
  if (failure) throw new Error(report.error);
}

if (require.main === module) {
  const task = process.argv[2] === '--serve-extracted' ? serveExtracted(path.resolve(process.argv[3] || '.')) : main();
  task.catch(error => {
    const message = String(error.message || error).replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[database URL omitted]');
    if (typeof process.send === 'function') process.send({ type: 'error', error: message });
    console.error('Release verification failed:', message); process.exitCode = 1;
  });
}
module.exports = { safeRelative, parseTar, extractRelease, validateRelease };
