const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({args:['--no-sandbox']});
try{for(const width of [375,768,1366])for(const theme of ['light','dark']){
const p=await b.newPage({viewport:{width,height:850}});await p.setContent('<html data-theme="'+theme+'"><section id="leaveApprovals"><div id="msg"></div><div id="body"></div></section></html>');
for(const file of ['principal-dashboard.css','leave-approval-inbox.css'])await p.addStyleTag({path:'public/'+file});await p.addStyleTag({path:'public/app-dialog.css'});await p.addScriptTag({path:'public/app-dialog.js'});await p.addScriptTag({path:'public/leave-approval-inbox.js'});
await p.evaluate(()=>window.AttendigoLeaveInbox.render({user:{role:'PRINCIPAL'},body:document.querySelector('#body'),message:document.querySelector('#msg'),action:async(_,fn)=>fn(),call:async(path,method,data)=>{
if(method==='POST'){window.decision=data;return {}}
if(path.endsWith('coverage'))return {coverage:[]};if(path.endsWith('documents'))return {documents:[{documentId:'fixture',originalFilename:'existing.pdf'}]};
return {requests:[{requestId:'fixture',staffName:'Test applicant',staffRole:'TEACHER',headName:'Test reviewer',headRecommendation:'FORWARD',headNote:'Reviewed coverage',headReviewedAt:'2026-12-01T03:00Z',startDate:'2026-12-04',endDate:'2026-12-04',leaveSession:'AM',status:'PENDING_ADMIN',actions:{recordOfficialDecision:true}}]};}}));
const card=p.locator('article');assert.equal(await card.locator('input,select,textarea').count(),0);assert.match(await card.innerText(),/Test reviewer.*Recommended/);await card.getByText('Supporting documents').click();assert.match(await card.getByRole('link').getAttribute('href'),/documents\/fixture/);
for(const [label,decision] of [['Approve','APPROVE'],['Disapprove','REJECT']]){await card.getByRole('button',{name:label+' leave',exact:true}).click();const dialog=p.getByRole('dialog');assert.match(await dialog.innerText(),new RegExp(label+' the leave application for Test applicant'));await dialog.getByRole('button',{name:label+' leave',exact:true}).click();await p.waitForFunction(value=>window.decision?.decision===value,decision);assert.deepEqual(await p.evaluate(()=>window.decision),{decision});}
assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
console.log(width,theme,'passed');await p.close();}}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})
