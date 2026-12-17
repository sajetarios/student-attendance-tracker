'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(require('node:path').resolve(__dirname,'..',file),'utf8');
const source = read('public/universal-notifications.js');
const route = source.slice(source.indexOf('  function weeklyTarget'), source.indexOf('  let detail'));
const open = source.slice(source.indexOf('  let openingItem'), source.indexOf('  function actionStatus'));
const item = {notificationId:'1', actionUrl:'/principal.html#schoolInsights',
  title:'Weekly summary · 2026-12-07 to 2026-12-13'};
function setup(role='PRINCIPAL', online=true, api=()=>new Promise(()=>{})){
  const events=[];
  const fields={
    principalOverviewNav:{click(){fields.overviewPanel.hidden=false;}},
    overviewPanel:{hidden:true,contains:node=>node===fields.schoolInsights},
    schoolInsights:{focus(){events.push('focus');},scrollIntoView(){events.push('scroll');}},
    reportDate:{min:'2025-12-17',max:'2026-12-17',dispatchEvent(e){events.push(e.type);}},
    departmentFilter:{value:'math'}
  };
  const context={user:{role},navigator:{onLine:online},Event,api,modal:null,
    document:{getElementById:id=>fields[id]},closePanel(){},refresh(){},
    showDetails(){events.push('details');}};
  const handler=vm.runInNewContext(route+open+'\nopenItem',context);
  return {handler,fields,events};
}
test('weekly notification opens school-wide insights immediately despite a pending read receipt',async()=>{
  const {handler,fields,events}=setup();
  const pending=handler(item);
  assert.equal(fields.overviewPanel.hidden,false);
  assert.equal(fields.departmentFilter.value,'');
  assert.equal(fields.reportDate.value,'2026-12-17');
  assert.deepEqual(events,['change','focus','scroll']);
  await pending;
});
test('older summary selects following Monday even if marking read fails',async()=>{
  const {handler,fields}=setup('PRINCIPAL',true,async()=>{throw Error('offline');});
  await handler({...item,title:'Weekly summary · 2026-11-30 to 2026-12-06'});
  assert.equal(fields.reportDate.value,'2026-12-07');
});
test('missing, offline, unauthorized and invalid targets leave notification readable',async()=>{
  for(const [role,online,missing,title] of [['TEACHER',true],['PRINCIPAL',false],
    ['PRINCIPAL',true,true],['PRINCIPAL',true,false,'Weekly summary · 2026-12-07 to 2026-12-15'],
    ['PRINCIPAL',true,false,'Weekly summary · 2024-12-02 to 2024-12-08']]){
    const {handler,fields,events}=setup(role,online);
    if(missing)delete fields.schoolInsights;
    await handler({...item,title:title||item.title});
    assert.deepEqual(events,['details']);
    assert.equal(fields.departmentFilter.value,'math');
  }
});
test('publisher, principal shell and cached asset agree',()=>{
  assert.ok(read('principal-insights.js').includes(item.actionUrl));
  const html=read('public/principal.html');
  assert.match(html,/id="principalOverviewNav"/);
  assert.match(html,/id="schoolInsights"/);
  require('./support/asset-contract').assertCachedAsset(html,read('public/sw.js'),'universal-notifications.js',{minimumVersion:20});
});
