const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../public/portal.js'), 'utf8');
const between = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
test('offline primary Gatekeeper control actually starts the native camera and preserves manual fallback', async () => {
  const handler = between("  $('studentScannerToggle').addEventListener('click', async () => {", "    if (user.role !== 'TEACHER' ||");
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, value: 'BOTH', addEventListener(_, fn) { this.click = fn; } });
    return elements.get(id);
  };
  let starts = 0, controls = 0, stops = 0, fail = false;
  const ctx = { $: get, user: { role: 'GATE_KEEPER' }, attendanceSubmissionPending: false, studentQrScanner: null,
    gateCameraStarting: false, gateScannerIsOffline: () => true, activeScanScope: null, activeScanPeriodId: null, gateScanType: null,
    ensureNativeGateOfflineControls: () => { controls++; },
    startStudentScanner: async () => { starts++; if (fail) throw Error('Camera blocked'); },
    stopStudentScanner: async () => { stops++; } };
  vm.runInNewContext(handler + '\n});', ctx);
  await get('studentScannerToggle').click();
  assert.equal(starts, 1);
  assert.equal(controls, 1);
  assert.equal(get('studentScannerPanel').hidden, false);
  assert.equal(ctx.gateCameraStarting, false);
  fail = true;
  await get('studentScannerToggle').click();
  assert.equal(stops, 1);
  assert.match(get('studentScanFeedback').textContent, /Camera blocked/);
  assert.equal(get('studentScannerPanel').hidden, false);
  assert.equal(ctx.gateCameraStarting, false);
});
test('offline camera uses direct rear-camera constraints, not server provisioning', () => {
  const start = between('  async function startStudentScanner() {', '  async function stopStudentScanner() {');
  assert.match(start, /studentQrScanner\.start\(\{ facingMode: 'environment' \}/);
  assert.match(start, /gateScannerIsOffline\(\)/);
  const stop = between('  async function stopStudentScanner() {', '  async function resolveGateOfflineDirectory() {');
  assert.match(stop, /hidden = !\(user\?\.role === 'GATE_KEEPER' && gateScannerIsOffline\(\)\)/);
});
test('offline decode retains verified queue and suppresses consecutive duplicate camera frames', () => {
  const decode = between('  async function onStudentQrDecoded(decodedText) {', '    if (teacherMatch && isGateKeeper) {');
  assert.match(decode, /offlineGateDecodePending \|\| offlineGateVerificationOpen/);
  assert.match(decode, /offlineGateLastBadge===badgeKey&&scanTime-offlineGateLastSeenAt<3000/);
  assert.match(decode, /await recordNativeOfflineGateObservation\(raw\)/);
  const record = between('  async function recordNativeOfflineGateObservation(rawBadge) {', '  function ensureNativeGateOfflineControls() {');
  assert.match(record, /enqueueForVerifiedClaims/);
  assert.match(record, /Offline authorization has expired/);
});
