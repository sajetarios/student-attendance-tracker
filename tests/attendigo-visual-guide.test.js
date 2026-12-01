'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const catalog=require('../public/attendigo-help-topics');
const {providerConfig}=require('../help-ai-routes');
const html=fs.readFileSync('public/portal.html','utf8');
const client=fs.readFileSync('public/attendigo-help-guide.js','utf8');
const toolkit=fs.readFileSync('public/classroom-toolkit.js','utf8');

test('live guide plans are authorized and use real UI anchors',()=>{
  assert.equal(catalog.tourPlan('form48-admin','TEACHER').length,0);
  assert.equal(catalog.tourPlan('lunch-qr-presenter','STUDENT').length,0);
  assert.equal(catalog.tourPlan('dtr','TEACHER')[0].nav,'myGateAttendanceNav');
  for(const topic of catalog.topics) for(const role of topic.roles) for(const step of catalog.tourPlan(topic.id,role)){
    if(step.selector?.match(/^#[a-zA-Z0-9]+$/)) assert.ok(html.includes('id="'+step.selector.slice(1)+'"'),step.selector);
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

test('permanent screen-guide entries do not depend on an AI reply or chat question',()=>{
 const css=fs.readFileSync('public/attendigo-help.css','utf8');
 const admin=fs.readFileSync('public/platform-help-center.js','utf8');
 assert.match(client,/id="attendigoHelpTourEntry"/);
 assert.match(client,/attendigoHelpScreenLauncher/);
 assert.match(client,/function availableTours\(\)/);
 assert.match(client,/topicActive\(topic\)&&allowedMenu\(topic\)/);
 assert.match(client,/function showTourPicker\(\)/);
 assert.match(client,/Unable to verify guides for this release/);
 assert.doesNotMatch(client,/AbortSignal\.timeout/);
 assert.match(css,/\.ah-tour-picker\[hidden\]/);
 assert.match(admin,/identity\?\.role!=='SUPER_ADMIN'/);
 assert.match(admin,/platformHelpTourEntry/);
 assert.match(admin,/Guide me on my screen/);
});
