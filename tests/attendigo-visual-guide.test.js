'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const catalog=require('../public/attendigo-help-topics');
const {providerConfig}=require('../help-ai-routes');
const {assertCachedAsset}=require('./support/asset-contract');
const html=fs.readFileSync('public/portal.html','utf8');
const client=fs.readFileSync('public/attendigo-help-guide.js','utf8');
const toolkit=fs.readFileSync('public/classroom-toolkit.js','utf8');
const reviewedManifest=require('../help-reviewed-manifest.json');

test('live guide plans are authorized and use real UI anchors',()=>{
  assert.equal(catalog.tourPlan('form48-admin','TEACHER').length,0);
  assert.equal(catalog.tourPlan('lunch-qr-presenter','STUDENT').length,0);
  assert.equal(catalog.tourPlan('dtr','TEACHER')[0].nav,'myGateAttendanceNav');
  const standalone={PRINCIPAL:'principal.html',PARENT:'parent-portal.html',STUDENT:'student-portal.html'};
  for(const topic of catalog.topics) for(const role of topic.roles) for(const step of catalog.tourPlan(topic.id,role)){
    const page=standalone[role]?fs.readFileSync('public/'+standalone[role],'utf8'):html;
    if(step.selector?.match(/^#[a-zA-Z0-9_-]+$/)){
      const id=step.selector.slice(1);
      if(topic.workflow){
        const reviewed=reviewedManifest.workflowReviews[topic.id];
        const entry=reviewed?.[2]?.find(([anchor])=>anchor===id);
        assert.ok(entry&&entry[1],topic.id+' lacks reviewed anchor '+id);
        const [source,tag]=entry[1];
        const content=source==='page'?page:fs.readFileSync(source,'utf8');
        if(source!=='page')assert.ok(reviewed[3].some(([file])=>file===source),source+' not bound to workflow review');
        assert.equal(content.split(tag).length-1,1,topic.id+' '+id+' must resolve to one reviewed control');
        const normalizedTag=tag.replace(/\s*=\s*/g,'=');
        assert.ok(normalizedTag.includes('id="'+id+'"')||normalizedTag.includes(".id='"+id+"'"),id);
      }else assert.ok(page.includes('id="'+id+'"'),step.selector);
    }
    if(step.selector && !step.selector.match(/^#[a-zA-Z0-9_-]+$/)){
      const reviewed=reviewedManifest.workflowReviews[topic.id];
      const entry=reviewed?.[2]?.find(([selector])=>selector===step.selector);
      assert.ok(entry?.[1]&&reviewed[3].some(([file])=>file===entry[1][0]),topic.id+' lacks reviewed selector '+step.selector);
    }
    if(step.selector?.includes('data-tool=')){
      const id=step.selector.match(/data-tool="([^"]+)"/)[1];
      assert.ok(toolkit.includes("id: '"+id+"'"),id);
      assert.ok(toolkit.includes('ctk-card-main'));
    }
    assert.ok(!step.action&&!step.value&&!step.url);
  }
  assert.equal(catalog.match('how to use group maker','TEACHER')?.id,'classroom-groups');
  assert.equal(catalog.match('record my lunch out','TEACHER')?.id,'lunch-self');
  assert.match(client,/Guide me on my screen/);
  assert.match(client,/presentationWatch/);
  assert.match(client,/renderTour/);
  assert.doesNotMatch(client,/target\.click\(/);
});
test('Cloudflare configuration is explicitly enabled; no paid fallback and no secrets in public config',()=>{
  assert.equal(providerConfig({}),null);
  const env={ATTENDIGO_HELP_AI_PROVIDER:'cloudflare',ATTENDIGO_CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),ATTENDIGO_CLOUDFLARE_AI_TOKEN:'test-placeholder'};
  assert.equal(providerConfig(env).provider,'cloudflare');
  assert.equal(providerConfig({...env,ATTENDIGO_CLOUDFLARE_AI_TOKEN:'',ATTENDIGO_HELP_AI_API_KEY:'legacy'}),null);
  assert.equal(providerConfig({...env,ATTENDIGO_HELP_CLOUDFLARE_MODEL:'../../unexpected'}),null);
  assert.equal(providerConfig({ATTENDIGO_HELP_AI_API_KEY:'legacy'}).provider,'openai');
});

test('SF1 is a read-only multi-control tour for authorized roles',()=>{
 for(const role of ['TEACHER','SCHOOL_ADMIN']){
  const plan=catalog.tourPlan('sf1-import',role);
  assert.equal(plan[0].nav,'studentsNav');
  assert.deepEqual(plan.slice(1).map(s=>s.selector),['#bulkImportStudentsButton','#studentImportFormat','#studentImportFile','#studentImportSummary','#studentImportSf1Cards','#confirmStudentImport']);
  assert.ok(plan.every(step=>!step.action&&!step.value&&!step.url));
 }
 for(const role of ['DEPARTMENT_HEAD','STUDENT','PARENT','GATE_KEEPER'])assert.equal(catalog.tourPlan('sf1-import',role).length,0);
 assert.equal(catalog.match('How to import student','TEACHER')?.id,'sf1-import');
 assert.doesNotMatch(client,/attendigoHelpScreenLauncher/);
 assert.match(client,/attendigoHelpTourEntry/);
 assert.match(client,/restoreOfflinePolicy/);
 assert.match(client,/attendigo:offline-authorization-expired/);
 assert.match(client,/tour !== active \|\| tour\.index !== selectedStep/);
 assert.match(client,/const modal=topic\.dialog\?\$\(topic\.dialog\):sf1TourDialog\(topic\)/);
 assert.match(client,/const expectedDialog=tourDialog\(tour\.topic\)/);
 assert.match(client,/const host = expectedDialog \|\| document\.body/);
 assert.match(client,/dialog!==expectedDialog/);
 assert.match(client,/foreignDialog\) \{ finishTour\(false\); return; \}/);
 assertCachedAsset(html,fs.readFileSync('public/sw.js','utf8'),'attendigo-help-guide.js',{minimumVersion:9});
 assert.doesNotMatch(client,/target\.click\(/);
});
