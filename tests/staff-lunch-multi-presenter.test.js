'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const routes=fs.readFileSync('staff-lunch-routes.js','utf8');
const redemption=fs.readFileSync('staff-lunch-redemption.js','utf8');
const migration=fs.readFileSync('migrations/053_multi_department_lunch_presenters.sql','utf8');
const client=fs.readFileSync('public/staff-lunch-ui.js','utf8');
const html=fs.readFileSync('public/portal.html','utf8');
const original=fs.readFileSync('migrations/051_staff_smart_attendance_foundation.sql','utf8');

test('per-teacher unique active lunch grants allow simultaneous presenters',()=>{
 assert.match(migration,/DROP INDEX IF EXISTS staff_lunch_one_active_presenter_per_slot/);
 assert.match(migration,/\(school_id,school_date,dtr_slot,presenter_user_id\)/);
 assert.match(migration,/WHERE revoked_at IS NULL/);
});
test('Admin has read-only visibility, Heads see own department, teachers receive only own grant status',()=>{
 assert.match(routes,/isCurrentPresenter:enabled&&presenters\.some/);
 assert.match(routes,/\['SCHOOL_ADMIN','DEPARTMENT_HEAD'\]\.includes\(req\.auth\.role\)\?\{presenterUserId:.*?,presenters\}/);
 assert.match(routes,/AND a\.department_id=u\.department_id/);
 assert.match(routes,/admin\?null:departmentId/);
});
test("presenter grants do not revoke other presenters' authorization",()=>{
 assert.match(routes,/presenter_user_id=\$4 AND revoked_at IS NULL FOR UPDATE/);
 const grant=routes.slice(routes.indexOf("app.put('/api/staff-attendance/lunch/presenter'"),routes.indexOf("app.delete('/api/staff-attendance/lunch/presenter'"));
 assert.doesNotMatch(grant,/UPDATE staff_lunch_presenter_assignments SET revoked_at/);
});
test('rotating a challenge preserves a short overlap and presenter revocation remains scoped',()=>{
 const issue=routes.slice(routes.indexOf("app.post('/api/staff-attendance/lunch/challenges'"),routes.indexOf("app.post('/api/staff-attendance/lunch/redeem'"));
 assert.match(issue,/MIN_ROTATION_MS/);
 assert.match(issue,/presenter_user_id=\$4 ORDER BY issued_at DESC LIMIT 1/);
 const successful=issue.slice(issue.indexOf('// At most one new QR every 20 seconds'));
 assert.doesNotMatch(successful,/UPDATE staff_attendance_challenges SET revoked_at/);
 assert.match(issue,/if\(!presence\.verified\)\{[\s\S]*?UPDATE staff_attendance_challenges SET revoked_at/);
});
test('revocation targets one assigned presenter and preserves audit',()=>{
 const revoke=routes.slice(routes.indexOf("app.delete('/api/staff-attendance/lunch/presenter'"),routes.indexOf("app.post('/api/staff-attendance/lunch/challenges'"));
 assert.match(revoke,/presenter_user_id=\$4 AND revoked_at IS NULL/);
 assert.match(revoke,/LUNCH_PRESENTER_REVOKED/);
 assert.match(revoke,/req.body\?\.presenterUserId/);
});
test('verified staff DTR remains unique across all presenter QRs',()=>{
 assert.match(original,/CREATE UNIQUE INDEX staff_dtr_one_verified_slot_per_day/);
 assert.match(redemption,/ON CONFLICT DO NOTHING RETURNING event_id,occurred_at/);
});
test('admin screen filters presenters by department and supports multiple selection',()=>{
 assert.match(html,/id="staffLunchDepartment"/);
 assert.match(html,/id="staffLunchTeacher" class="staff-lunch-teacher-options"/);
 assert.match(html,/id="staffLunchTeacherCount"[^>]*aria-live="polite"/);
 assert.match(client,/checkbox\.type='checkbox'/);
 assert.match(client,/const ids=selectedTeacherIds\(\)/);
 assert.match(client,/input\.checked=false/);
 assert.match(client,/teacherSelect\?\.addEventListener\('change',updateSelectionCount\)/);
 assert.doesNotMatch(client,/selectedOptions|Ctrl\/Command/);
 assert.match(client,/presenterUserId:presenter.presenterUserId/);
});
