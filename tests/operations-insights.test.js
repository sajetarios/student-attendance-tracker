'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {watch,workerReport,compareRelease,forecast}=require('../maintenance');
const {readiness,registerOnboarding}=require('../school-onboarding');
const {registers,executiveSummary,lastWeek,registerInsights}=require('../principal-insights');
const day=86400000;

test('worker exceptions and stalls remain visible until a successful tick without exposing the exception',async()=>{
  const pool={};
  let clock=0,fail=true;
  const run=watch(pool,'Cloud sync',15000,async()=>{
    if(fail)throw Error('private payload');
    return {recovered:1};
  },()=>clock);
  await assert.rejects(run);
  assert.equal(workerReport(pool,1)[0].status,'FAILED');
  assert.ok(!JSON.stringify(workerReport(pool,1)).includes('private'));
  clock=600000;
  assert.equal(workerReport(pool,clock)[0].status,'STALLED');
  fail=false;await run();
  assert.equal(workerReport(pool,clock)[0].status,'OBSERVED');
  assert.equal(workerReport(pool,clock)[0].recovered,1);
});

test('growth projection requires two elapsed days and is bounded across restarts',()=>{
  const a=forecast([],100,0);
  assert.equal(forecast(a.points,120,day).projected,null);
  assert.equal(forecast(a.points,120,day*2).projected,420);
  assert.equal(forecast(a.points,120,day*31).projected,null);
});

test('regression needs a prior release baseline and repeated populated samples',()=>{
  const base={requests:50,errors:0,averageApiMs:120};
  const a=compareRelease(null,'A',base,0);
  const b=compareRelease(a,'A',base,300000);
  const slow={...base,averageApiMs:700};
  const c=compareRelease(b,'B',slow,600000);
  assert.equal(c.status,'WATCH');
  const idle=compareRelease(c,'B',{requests:0},900000);
  assert.equal(idle.status,'WAITING');
  const d=compareRelease(idle,'B',slow,1200000);
  assert.equal(d.status,'REGRESSION');
  assert.equal(compareRelease(d,'B',base,1500000).status,'STABLE');
});

test('setup cannot certify a partial schedule, empty hours, or uncovered section',()=>{
  const valid={grades:['Grade 8'],linked:true,gatekeeper:true,device_review:true,notification_review:true,secure_admin:true,security_review:true,name:'Test',code:'T',dates:true,operating:true,timetable:true,departments:[{}],teacher:true,head:true,
    subjects:true,sections:true,enrollment:true,unknown_sections:0,classes:true,unstaffed:0,unscheduled:0,uncovered:0,
    arrival:true,policy:true,hours:{workdays:[1],regularHours:{AM_IN:'07:00',AM_OUT:'12:00',PM_IN:'13:00',PM_OUT:'16:00'}}};
  assert.equal(readiness(valid).percent,100);
  for(const failure of [{hours:{}},{uncovered:1},{unstaffed:1},{unknown_sections:1},{head:false},{dates:false},{linked:false},{device_review:false},{security_review:false},{notification_review:false}]){
    const result=readiness({...valid,...failure});
    assert.equal(result.steps.length,12);
    assert.equal(result.ready,false);
    assert.ok(result.percent<100);
    assert.ok(result.steps[11].missing.length);
  }
});

test('only eligible ended registers can enter the review list',()=>{
  const period={subject:'Test',department:'Test',effectiveStartTime:'08:00',effectiveEndTime:'09:00'};
  const rows=[period,{...period,submitted:true},{...period,adjustmentType:'CANCEL'},
    {...period,calendarException:{type:'CLASS_SUSPENSION'}},{...period,calendarException:{type:'SHORTENED_DAY',dismissalTime:'08:30'}},
    {...period,hasPeriodDays:true,scheduledWeekday:false}];
  const report=registers(rows,'2026-12-15');
  assert.equal(report.missing.length,1);
  assert.equal(report.departments[0].submitted,1);
  assert.equal(report.total,2);
});

test('completed Monday through Sunday summary is stable across the week and never invents missing marks',()=>{
  const week=lastWeek('2026-12-14');
  assert.deepEqual(week,{from:'2026-12-07',through:'2026-12-13'});
  assert.deepEqual(lastWeek('2026-12-20'),week);
  assert.match(executiveSummary([],week).text,/No comparable/);
  const rows=[{date:'2026-12-02',present:4,absent:0},{date:'2026-12-07',present:3,absent:1,submitted:1}];
  assert.match(executiveSummary(rows,week).text,/75%.*25 percentage points lower/);
});

test('role guards and connection failures protect both new reads',async()=>{
  const pool={query:async()=>{throw Error('sensitive detail');}};
  for(const [register,role] of [[registerOnboarding,'SCHOOL_ADMIN'],[registerInsights,'PRINCIPAL']]){
    const authenticateSchoolClient=()=>{};
    let handler;
    const app={get(url,auth,boundary,fn){assert.equal(auth,authenticateSchoolClient);assert.equal(boundary,role);handler=fn;}};
    register(app,pool,{authenticateSchoolClient,requireSchoolRoles:r=>r});
    const res={set(){},status(code){this.code=code;return this;},json(data){this.body=data;}};
    await handler({query:{},auth:{schoolId:'test'}},res);
    assert.equal(res.code,503);
    assert.doesNotMatch(res.body.error,/sensitive/);
  }
});
