'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const policy = require('../public/workspace-policy');

test('older Android browsers retain the same destinations and access restrictions', () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext('delete Object.hasOwn', context);
  vm.runInContext(fs.readFileSync(require.resolve('../public/workspace-policy'), 'utf8'), context);
  const legacy = context.window.AttendigoWorkspacePolicy;
  const routes = {
    TEACHER: '/portal.html', SCHOOL_ADMIN: '/portal.html', SUPER_ADMIN: '/portal.html',
    GATE_KEEPER: '/portal.html', DEPARTMENT_HEAD: '/portal.html',
    PRINCIPAL: '/principal.html', STUDENT: '/student-portal.html', PARENT: '/parent-portal.html'
  };
  for (const [role, route] of Object.entries(routes)) {
    assert.equal(legacy.destinationForRole(role), route);
    for (const offline of [true, false]) {
      const options = { offline, features: { planner: false } };
      assert.deepEqual([...legacy.allowedViews({ role }, options)], policy.allowedViews({ role }, options));
    }
  }
  assert.deepEqual([...legacy.rolesForOperation('classQr.present')], ['TEACHER']);
  for (const key of ['constructor', '__proto__', 'toString', 'UNKNOWN']) {
    assert.equal(legacy.destinationForRole(key), null);
    assert.deepEqual([...legacy.allowedViews({ role: key })], []);
    assert.throws(() => legacy.rolesForOperation(key), /Undeclared operation/);
  }
});
