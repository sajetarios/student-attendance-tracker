'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('login assistance keeps accessible controls in the correct account modes', () => {
  const html = read('public/portal-login.html');
  const css = read('public/attendigo-login-refinement.css');
  const js = read('public/portal-login.js');
  for (const id of ['schoolAdminRecoveryLink', 'openSchoolAdminRecovery', 'schoolAdminRecoveryForm',
    'parentRegistrationLink', 'firstPlatformSetupLink']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /class="login-assistance" role="group" aria-label="Account assistance"/);
  assert.match(html, /href="\/parent-register\.html"/);
  assert.match(html, /href="\/platform-setup\.html"/);
  assert.match(html, /class="login-security-note"[\s\S]*?<svg[^>]*aria-hidden="true"/);
  assert.match(html, /<span>Recover school admin access<\/span>\s*<svg/);
  assert.match(html, /<span>Create parent account<\/span>\s*<svg/);
  assert.match(html, /attendigo-install-cta/);
  assert.match(js, /getElementById\('schoolAdminRecoveryLink'\)\.hidden = mode !== 'school'/);
  assert.match(js, /getElementById\('parentRegistrationLink'\)\.hidden = !isSchool/);
  assert.match(js, /getElementById\('firstPlatformSetupLink'\).*hidden = mode !== 'platform'/);
  assert.match(css, /\.login-shell \[hidden\]\s*\{\s*display:\s*none !important/);
  assert.match(css, /\.login-assistance-action\s*\{[^}]*min-height:\s*44px/);
});

test('primary account choices precede credentials and platform access and installation follow the form', () => {
  const html = read('public/portal-login.html');
  const picker = html.match(/<div class="login-mode"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.match(picker, /Staff &amp; guardians/);
  assert.match(picker, />Students</);
  assert.doesNotMatch(picker, /platformMode/);
  assert.ok(html.indexOf('id="platformMode"') > html.indexOf('id="signInButton"'));
  assert.ok(html.indexOf('attendigo-install-cta') > html.indexOf('id="signInButton"'));
});

test('the offline cache uses the current login styles and motion respects credential entry', () => {
  const html = read('public/portal-login.html');
  const styles = read('public/attendigo-login-refinement.css');
  const motion = read('public/attendigo-login-motion.css');
  const requiredAssets = read('public/sw.js').split('const SHELL')[0];
  for (const name of ['refinement', 'motion']) {
    const asset = html.match(new RegExp('href="(/attendigo-login-' + name + '\\.css\\?v=\\d+)"'))?.[1];
    assert.ok(asset && requiredAssets.includes(JSON.stringify(asset)));
  }
  assert.match(html, /class="login-motion" aria-hidden="true"/);
  assert.match(html, /class="login-motion-control">\s*<input type="checkbox" aria-label="Pause QR animation">/);
  assert.match(motion, /@media \(prefers-reduced-motion: no-preference\)/);
  assert.equal((motion.match(/animation:[^;]*\binfinite;/g) || []).length, 3);
  assert.match(motion, /:has\(:is\(#loginForm, #schoolAdminRecoveryForm\):focus-within, \.login-motion-control input:checked\)[^{}]*\{\s*animation-play-state: paused;/);
  assert.doesNotMatch(motion, /#signInButton/);
  for (const rule of styles.matchAll(/\.login-panel \.primary-button[^{]*\{([^}]*)\}/g)) {
    assert.doesNotMatch(rule[1], /\b(transform|animation):/);
  }
});
