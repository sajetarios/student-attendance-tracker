'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=p=>fs.readFileSync(p,'utf8');
test('monitor links authorized absence to the original request and uses dated emergency coverage',()=>{
 const routes=read('department-routes.js'),ui=read('public/portal.js'),server=read('server.js');
 assert.match(routes,/coverageRequestId/);assert.match(routes,/staff_leave_requests r/);assert.match(routes,/staff_official_business_requests o/);
 assert.match(ui,/data-coverage-request/);assert.match(ui,/openRequest\(row.coverageRequestId,true\)/);
 assert.match(server,/COVERAGE_REQUEST_OWNED/);assert.match(server,/source==='coverage-monitor'[\s\S]*?INSERT INTO schedule_day_adjustments/);
});
test('response is scoped to the assigned teacher, preserves attendance and reopens declined OB coverage',()=>{
 const routes=read('notification-routes.js'),migration=read('migrations/114_unified_class_coverage.sql');
 assert.match(migration,/coverage_ack_publish/);assert.match(migration,/AWAITING_ACCEPTANCE/);
 assert.match(routes,/n.recipient_id=\$2 AND n.notification_id=\$3/);
 assert.match(routes,/a.teacher_user_id=\$2 AND a.adjustment_type='SUBSTITUTE'/);
 for(const name of ['attendance_events','manual_attendance_marks','class_qr_sessions','class_attendance_finalizations'])assert.ok(routes.includes(name));
 assert.match(routes,/status='NEEDS_COVERAGE'/);
 assert.match(read('scripts/migrate.js'),/114_unified_class_coverage.sql/);
 assert.match(read('public/universal-notifications.js'),/Accept cover/);
});
