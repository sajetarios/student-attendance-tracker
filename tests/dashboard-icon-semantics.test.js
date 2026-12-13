'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/dashboard-icons.js'), 'utf8');

function iconHost(name) {
  let markup = '', writes = 0;
  return {
    dataset: name ? { uiIcon: name } : {},
    classList: { contains: () => false },
    closest: () => null,
    querySelector: selector => selector === '.ui-icon' && markup.includes('class="ui-icon"') ? {} : null,
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; writes++; },
    get writes() { return writes; }
  };
}

function load(role, entries = [], annotations = []) {
  const callbacks = new Map(), styles = new Map();
  const nodes = entries.map(({ id, dataset = {}, icon }) => ({
    id, dataset, glyph: icon || iconHost(),
    querySelector(selector) { return selector === ':scope > .nav-icon' ? this.glyph : null; }
  }));
  const document = {
    readyState: 'loading',
    head: { append: node => styles.set(node.id || 'controls', node.textContent) },
    body: { insertAdjacentHTML() {} },
    createElement: () => ({}),
    getElementById: id => styles.has(id) ? { id } : null,
    addEventListener: (event, callback) => callbacks.set(event, callback),
    querySelector: selector => selector === '.portal-layout' ? { dataset: { attendigoRole: role } } : null,
    querySelectorAll: selector => selector === '.sidebar .nav-item,.sidebar .nav-group-toggle' ? nodes
      : selector === '[data-ui-icon]' ? [...nodes.map(node => node.glyph), ...annotations].filter(node => node.dataset.uiIcon) : []
  };
  const context = { window: {}, document, MutationObserver: class { observe() {} } };
  vm.runInNewContext(source, context);
  return { icons: context.window.DashboardIcons, nodes, styles, init: () => callbacks.get('DOMContentLoaded')() };
}

test('attendance and review features keep distinct meanings across staff roles', () => {
  const entries = [
    { id: 'obDepartmentReviewNav' },
    { id: 'staffLeaveReviewNav' },
    { id: 'missingScanHeadNav' },
    { dataset: { view: 'myGateAttendance' } },
    { id: 'sf2Nav', dataset: { view: 'sf2' } },
    { id: 'schedulesNav', dataset: { view: 'schedules' } },
    { dataset: { navGroup: 'requests' } }
  ];
  for (const role of ['SCHOOL_ADMIN', 'DEPARTMENT_HEAD', 'TEACHER', 'GATE_KEEPER', 'SUPER_ADMIN']) {
    const { icons, nodes } = load(role, entries);
    icons.render();
    assert.deepEqual(nodes.map(node => node.glyph.dataset.iconName), [
      'briefcase-review', 'calendar-check', 'scan-alert', 'timecard',
      'attendance-register', 'timetable', 'inbox'
    ], role);
    const writes = nodes.map(node => node.glyph.writes);
    icons.render();
    assert.deepEqual(nodes.map(node => node.glyph.writes), writes, 'Repeated observation does not rewrite icons');
  }
});

test('contextual groups and explicit annotations preserve their purpose', () => {
  const department = load('DEPARTMENT_HEAD', [{ dataset: { navGroup: 'operations' } }]);
  department.icons.render();
  assert.equal(department.nodes[0].glyph.dataset.iconName, 'inbox');
  const admin = load('SCHOOL_ADMIN', [{ dataset: { navGroup: 'operations' } }]);
  admin.icons.render();
  assert.equal(admin.nodes[0].glyph.dataset.iconName, 'settings');
  const explicit = iconHost('timecard');
  const { icons } = load('TEACHER', [{ id: 'schedulesNav', icon: explicit }]);
  icons.render();
  assert.equal(explicit.dataset.iconName, 'timecard');
  assert.equal(icons.html('coverage'), icons.html('teacher-coverage'));
});

test('Parent Management verified accounts keep a verification icon, separate from gate records', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../public/parent-admin.html'), 'utf8');
  assert.match(markup, /class="stat-symbol green"[^>]*>[^<]*<\/span><div><strong id="statVerified"/);
  const { styles, init } = load('SCHOOL_ADMIN');
  init();
  const css = styles.get('ag-object-art');
  const rule = name => {
    const start = css.indexOf('[data-icon-name="' + name + '"]');
    return css.slice(start, css.indexOf('}', start));
  };
  assert.ok(rule('check').includes('.parent-stat .stat-symbol.green:not([data-icon-name])'));
  assert.ok(rule('gate-entry').includes('[data-metric="gate"] .student-summary-icon'));
  assert.ok(!rule('gate-entry').includes('.parent-stat'));
});

test('semantic objects have accessible vector fallbacks and self-contained glass artwork', () => {
  const names = ['gate-entry', 'briefcase-review', 'teacher-coverage', 'timetable',
    'megaphone', 'notices', 'scan-alert', 'calendar-check', 'timecard',
    'learner-calendar', 'attendance-register'];
  const { icons, styles, init } = load('DEPARTMENT_HEAD');
  init();
  const css = styles.get('ag-object-art');
  for (const name of names) {
    const fallback = icons.html(name);
    assert.notEqual(fallback, icons.html('grid'), name + ' must not silently fall back to a grid');
    assert.match(fallback, /aria-hidden="true" focusable="false"/);
    const start = css.indexOf('[data-icon-name="' + name + '"]');
    assert.ok(start >= 0, name + ' has glass artwork');
    const rule = css.slice(start, css.indexOf('}', start));
    const artwork = decodeURIComponent(rule.match(/data:image\/svg\+xml,([^"]+)"/)[1]);
    const defined = new Set([...artwork.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
    for (const reference of artwork.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(defined.has(reference[1]), name + ' paint reference ' + reference[1]);
    }
  }
  assert.match(css, /forced-colors: none/, 'Forced colors keep readable vector fallbacks');
  assert.match(css, /\.learner-metric:has\(#learnerMonthDays\) \.teacher-v3-metric-icon:not\(\[data-icon-name\]\)/);
});
