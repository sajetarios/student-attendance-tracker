'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {registerParentReview}=require('../sf9-parent-review');
const base='/api/parent/children/:studentId/grades';
function harness(){
 const routes={},calls=[];
 const pool={query:async(sql,params)=>{calls.push({sql,params});return {rows:[],rowCount:0};}};
 registerParentReview({get:(p,...h)=>routes['GET '+p]=h.at(-1),post:(p,...h)=>routes['POST '+p]=h.at(-1)},pool,[]);
 const res={code:200,set(){return this;},json(data){this.data=data;return this;},status(code){this.code=code;return this;},sendStatus(code){this.code=code;return this;}};
 return {routes,calls,res,req:{auth:{schoolId:'school',userId:'parent'},params:{studentId:'student',reportId:'00000000-0000-0000-0000-000000000001'}}};
}
test('parent history retains latest reports and only the same linked guardian acknowledged versions',async()=>{
 const {routes,calls,res,req}=harness();
 await routes['GET '+base](req,res);
 const {sql,params}=calls[0];
 assert.deepEqual(params,['school','parent','student']);
 assert.match(sql,/r.school_id=\$1 AND l.parent_user_id=\$2 AND r.student_id=\$3 AND l.status='APPROVED'/);
 assert.match(sql,/newer.version>r.version/);
 assert.match(sql,/OR EXISTS\(SELECT FROM sf9_parent_receipts WHERE report_id=r.id AND parent_id=\$2\)/);
 assert.match(sql,/AS current/);
});
test('acknowledgment remains restricted to the latest authorized report and never creates an older receipt',async()=>{
 const {routes,calls,res,req}=harness();
 await routes['POST '+base+'/:reportId/acknowledge'](req,res);
 assert.equal(res.code,409);
 assert.match(calls[0].sql,/r.id=\$4 AND \(NOT EXISTS/);
 assert.match(calls[0].sql,/l.status='APPROVED'/);
 assert.match(calls[0].sql,/DO UPDATE SET acknowledged_at=sf9_parent_receipts.acknowledged_at/);
 assert.deepEqual(calls[0].params,['school','parent','student',req.params.reportId]);
});
