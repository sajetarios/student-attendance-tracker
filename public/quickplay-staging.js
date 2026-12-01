/* QuickPlay staging pilot: teacher-led, no uploads or database writes. */
(function(){
'use strict';
const labels={wheel:'Mystery Wheel',sprint:'Team Sprint',vote:'This or That',detective:'Word Detective'};
const prompts=['Explain an idea in 20 seconds.','Share an example from this lesson.','Summarize the topic in five words.','Ask a partner a useful question.','Name a common misconception.','Connect this lesson to daily life.'];
const st={game:'wheel',challenge:'',scores:[0,0],votes:[0,0],round:1,secret:'',reveal:0};
const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const css=document.createElement('style');
css.textContent='.qp-dialog{border:0;border-radius:20px;width:min(820px,calc(100vw - 20px));max-height:95dvh;padding:0;color:#1b3552;background:white;box-shadow:0 24px 80px #10274b66;overflow:auto}.qp-dialog::backdrop{background:#102c4dbb}.qp-wrap{padding:clamp(18px,4vw,32px);display:grid;gap:18px}.qp-head{display:flex;justify-content:space-between;align-items:start;gap:10px}.qp-head h2{font-size:clamp(22px,4vw,34px);margin:4px 0}.qp-head small{color:#586da3;font-weight:800;letter-spacing:.08em}.qp-actions{display:flex;flex-wrap:wrap;gap:9px}.qp-btn{min-height:45px;border:1px solid #c9d5e9;background:white;border-radius:12px;padding:10px 14px;color:#213a60;font:inherit;font-weight:700;cursor:pointer}.qp-btn:focus-visible{outline:3px solid #407acc}.qp-btn[aria-pressed=true],.qp-primary{background:#3453a6;color:white;border-color:#3453a6}.qp-btn:disabled{opacity:.5}.qp-stage{display:grid;gap:20px;padding:clamp(16px,4vw,28px);background:linear-gradient(135deg,#ecf3ff,#fff7e9);border:1px solid #dae4f4;border-radius:18px}.qp-stage h3{margin:0}.qp-stage p{line-height:1.5;margin:0;color:#51637c}.qp-display{text-align:center;font-size:clamp(25px,5vw,46px);font-weight:850;line-height:1.4;overflow-wrap:anywhere}.qp-scores{display:grid;grid-template-columns:1fr 1fr;gap:12px}.qp-score{display:grid;gap:8px;justify-items:center;background:white;padding:18px;border-radius:16px}.qp-score strong{font-size:56px}.qp-input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #c1cee0;border-radius:10px;font:inherit}.qp-dialog:fullscreen{width:100%;max-height:none;border-radius:0}@media(prefers-reduced-motion:no-preference){.qp-display{transition:transform .2s ease}}';
document.head.append(css);
const dialog=document.createElement('dialog');dialog.className='qp-dialog';dialog.setAttribute('aria-label','QuickPlay Game Arena');document.body.append(dialog);
let projected=false;
function btn(label,action,id,primary){return '<button class="qp-btn'+(primary?' qp-primary':'')+'" type="button" data-qp="'+action+'"'+(id==null?'':' data-id="'+esc(id)+'"')+'>'+esc(label)+'</button>';}
function render(){
let stage='';
if(st.game==='wheel'){
stage='<h3>Mystery Wheel</h3><p>Spin and discuss a ready-made challenge about the current lesson.</p><div class="qp-display" aria-live="polite">'+esc(st.challenge||'✦ Ready for a surprise?')+'</div>'+btn('Spin challenge ↻','spin',null,true);
}else if(st.game==='sprint'){
stage='<h3>Team Sprint · Round '+st.round+'</h3><p>Ask questions verbally and award points for thoughtful responses. No question bank needed.</p><div class="qp-scores">'+st.scores.map((v,i)=>'<div class="qp-score"><b>Team '+(i+1)+'</b><strong>'+v+'</strong>'+btn('+1 point','point',i,true)+'</div>').join('')+'</div><div class="qp-actions">'+btn('Next round','round',null,true)+btn('Reset','scores-reset')+'</div>';
}else if(st.game==='vote'){
stage='<h3>This or That</h3><p>Ask two alternatives orally. Students raise hands; the teacher counts by tapping the choices.</p><div class="qp-scores">'+st.votes.map((v,i)=>'<div class="qp-score"><b>Choice '+(i?'B':'A')+'</b><strong>'+v+'</strong>'+btn('+1 vote','vote',i,true)+'</div>').join('')+'</div>'+btn('New vote','votes-reset');
}else{
const chars=Array.from(st.secret.toUpperCase());
stage='<h3>Word Detective</h3><p>Reveal a lesson keyword one letter at a time.</p>'
+(projected?'':'<label><b>Teacher-only word or phrase</b><input class="qp-input" data-qp-secret maxlength="40" value="'+esc(st.secret)+'" placeholder="Enter a lesson keyword" autocomplete="off"></label>')
+'<div class="qp-display" aria-live="polite">'+esc(st.secret?chars.map((ch,i)=>ch===' '?'  ':i<st.reveal?ch:'□').join(' '):'Enter a mystery word')+'</div>'
+'<div class="qp-actions">'+btn('Reveal letter','reveal',null,true)+btn('Hide letters','hide')+'</div>';
}
const nav=Object.entries(labels).map(([k,v])=>'<button class="qp-btn'+(st.game===k?' qp-primary':'')+'" data-qp="game" data-id="'+k+'" aria-pressed="'+(st.game===k)+'">'+esc(v)+'</button>').join('');
dialog.innerHTML='<div class="qp-wrap"><header class="qp-head"><div><small>ATTENDIGO · STAGING QUICKPLAY</small><h2>⚡ '+esc(labels[st.game])+'</h2><p>Teacher-led pilot · No PDF uploads or database storage</p></div>'+btn('Close','close')+'</header><nav class="qp-actions">'+nav+'</nav><section class="qp-stage">'+stage+'</section><div class="qp-actions">'+btn(projected?'Exit Classroom View':'Classroom View ↗','present',null,true)+'</div></div>';
}
dialog.addEventListener('click',ev=>{
const el=ev.target.closest('[data-qp]');if(!el)return;
const action=el.dataset.qp,id=el.dataset.id;
if(action==='close'){if(document.fullscreenElement===dialog)document.exitFullscreen().catch(()=>{});dialog.close();return;}
if(action==='game'&&Object.hasOwn(labels,id)){st.game=id;projected=false;}
if(action==='spin'){const a=prompts.filter(p=>p!==st.challenge);st.challenge=a[Math.floor(Math.random()*a.length)];}
if(action==='point'&&['0','1'].includes(id))st.scores[+id]++;
if(action==='round')st.round++;
if(action==='scores-reset'){st.scores=[0,0];st.round=1;}
if(action==='vote'&&['0','1'].includes(id))st.votes[+id]++;
if(action==='votes-reset')st.votes=[0,0];
if(action==='reveal')st.reveal=Math.min(st.secret.length,st.reveal+1);
if(action==='hide')st.reveal=0;
if(action==='present'){projected=!projected;if(projected&&dialog.requestFullscreen)dialog.requestFullscreen().catch(()=>{});else if(document.fullscreenElement===dialog)document.exitFullscreen().catch(()=>{});}
render();
});
dialog.addEventListener('input',ev=>{if(ev.target.matches('[data-qp-secret]')){st.secret=ev.target.value.slice(0,40);st.reveal=0;}});
dialog.addEventListener('change',ev=>{if(ev.target.matches('[data-qp-secret]'))render();});
dialog.addEventListener('close',()=>{projected=false;});
function mount(){
const grid=document.querySelector('.ctk-shell .ctk-grid');if(!grid||grid.querySelector('.qp-card'))return;
const card=document.createElement('article');card.className='ctk-card qp-card';card.dataset.accent='one';card.dataset.kind='engage';
card.innerHTML='<button class="ctk-card-main" type="button" aria-label="Open QuickPlay Game Arena"><span class="ctk-preview" aria-hidden="true"><span style="font-size:40px">✦ ⚡ ✦</span></span><span class="ctk-card-copy"><span class="ctk-card-meta">No questionnaire needed</span><span class="ctk-card-title">QuickPlay Game Arena</span><span class="ctk-card-description">Four teacher-led games ready to play.</span><span class="ctk-open">Open games ↗</span></span></button>';
card.querySelector('button').addEventListener('click',ev=>{ev.stopPropagation();projected=false;render();dialog.showModal();});grid.append(card);
}
new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});mount();
})();