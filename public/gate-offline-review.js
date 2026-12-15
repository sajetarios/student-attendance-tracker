(()=>{'use strict';
const $=id=>document.getElementById(id), host=$('offlineReviewRows');
async function api(path,options={}){
 const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',
  headers:{...(options.body?{'Content-Type':'application/json'}:{})}});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(data.error||'Request failed; School Admin access required.');
 return data;
}
function text(tag,value){const e=document.createElement(tag);e.textContent=value??'';return e;}
const query=new URLSearchParams(location.search);
const open=item=>['REVIEW_REQUIRED','INVALID_BADGE'].includes(item.status);
const day=$('reviewDay'), pendingTab=$('reviewPending'), historyTab=$('reviewHistory');
const format=(value,options)=>new Date(value).toLocaleString('en-US',{timeZone:'Asia/Manila',...options});
const date=value=>format(value+'T00:00:00+08:00',{dateStyle:'medium'});
const time=value=>format(value,{timeStyle:'medium'});
let records=[],pendingOnly=null,sequence=0;
function show(pending){
 pendingOnly=pending;
 pendingTab.setAttribute('aria-pressed',String(pending));
 historyTab.setAttribute('aria-pressed',String(!pending));
 host.replaceChildren();
 const items=records.filter(item=>open(item)===pending&&(!day.value||day.value===item.deviceSchoolDate));
 $('offlineReviewSummaryMeta').textContent='Manila time · '+items.length+' shown'+(records.length===250?' · Limited to 250 scans, pending first':'');
 if(!items.length){
  const empty=text('div','');empty.className='empty-state';
  empty.append(text('h2',pending?'No offline scans to review':'No completed reviews'),
   text('p',day.value?'Try another scan date.':'Only synchronized gate scans appear here.'));
  host.append(empty);
 }
 for(const item of items){
   const card=text('article','');card.className='surface-card section-card';
   const staff=item.subjectKind==='STAFF', name=staff?item.staffName:null;
   const movement=({TIME_IN:'Time-in',TIME_OUT:'Time-out'})[item.direction];
   const heading=text('div','');heading.className='scan-heading';
   const avatar=text('span',name?name.trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase():staff?'S':'L');
   avatar.className='scan-avatar';avatar.setAttribute('aria-hidden','true');
   if(name){
    const img=new Image();img.loading='lazy';img.alt='';img.referrerPolicy='no-referrer';
    img.onerror=()=>img.remove();
    img.src='/api/gate/offline/review/'+encodeURIComponent(item.eventId)+'/photo';
    avatar.append(img);
   }
   const title=text('div','');title.append(text('h2',name||(staff?'Staff scan':'Learner scan')),
    text('small',movement?movement+' · Recorded automatically':'Direction unverified'));
   const status=text('strong',({CLOSED_REVIEWED:'Reviewed',DISMISSED:'Dismissed',INVALID_BADGE:'Invalid badge',REVIEW_REQUIRED:'Needs review'})[item.status]||'Unknown');
   status.className='scan-status '+(pending?'pending':item.status==='DISMISSED'?'dismissed':'reviewed');
   heading.append(avatar,title,status);
   const fields=text('dl','');
   const field=(key,value)=>{const pair=text('div','');pair.append(text('dt',key),text('dd',value));fields.append(pair);};
   field('Scan date',date(item.deviceSchoolDate));
   field('Device time',time(item.deviceTime));
   field('Received',format(item.serverReceivedAt,{dateStyle:'medium',timeStyle:'medium'}));
   if(staff)field('Verified DTR slots',item.sameDateVerifiedSlots??'—');
   card.append(heading,fields);
   const promoted=String(item.reason).startsWith('VERIFIED_GATE_RECORDED:');
   const summary=promoted?(movement?movement+' recorded using the signed device time.':'No matching verified movement found. Check the attendance log.'):item.reason;
   const result=text('p',summary);if(movement)result.className='verified-result';
   card.append(result);
   if(item.clockWarning)card.append(text('p',item.clockWarning));
   if(item.reviewNote)card.append(text('p','Review note · '+item.reviewNote));
   const details=text('details','');
   details.append(text('summary','Scan details'),text('p','Gatekeeper · '+item.gatekeeper),
    text('p','Reference · '+(item.subjectReference||'Unknown / inactive')),text('p','Scan ID · '+item.eventId));
   if(promoted)details.append(text('p',item.reason));
   if(staff)details.append(text('p','Compare verified attendance with the logbook. Avoid duplicate punches. Use the authorized missing-scan workflow for missing DTR slots.'));
   card.append(details);
   if(['REVIEW_REQUIRED','INVALID_BADGE'].includes(item.status)){
    const label=text('label','Review explanation (required; does not generate attendance)');
    const note=document.createElement('input');note.maxLength=500;note.placeholder='Why you are closing this observation';
    label.append(note);card.append(label);
    const actions=document.createElement('div');actions.className='review-actions';card.append(actions);
    for(const choice of [['CLOSED_REVIEWED','Mark reviewed'],['DISMISSED','Dismiss observation']]){
     const button=text('button',choice[1]);button.className='outline-button';
     button.addEventListener('click',async()=>{
      if(note.value.trim().length<8)return $('offlineReviewMessage').textContent='Enter a review explanation of at least 8 characters.';
      if(button.disabled)return;
      button.disabled=true;
      if(!await window.AppDialog.confirm(choice[1]+'? No attendance record will be created.',{title:'Review offline observation',confirmText:choice[1]})){button.disabled=false;return;}
      try{
       await api('/api/gate/offline/review/'+encodeURIComponent(item.eventId),
        {method:'POST',body:JSON.stringify({status:choice[0],note:note.value.trim()})});
       document.dispatchEvent(new Event('attendigo:offline-review-completed'));
       await load();
      }catch(e){$('offlineReviewMessage').textContent=e.message;button.disabled=false;}
     });actions.append(button);
    }
   }
   host.append(card);
  }
}
async function load(){
 const current=++sequence;
 $('offlineReviewRefresh').disabled=true;
 records=[];host.replaceChildren();
 pendingTab.disabled=historyTab.disabled=day.disabled=true;
 const previous=day.value;
 day.replaceChildren(new Option('All dates',''));
 $('offlineReviewMessage').textContent='Loading reviews…';
 try{
  const observation=query.get('observation');
  const result=await api('/api/gate/offline/review'+(observation?'?observation='+encodeURIComponent(observation):''));
  if(current!==sequence)return;
  if(!Array.isArray(result.items))throw Error('The review records could not be verified.');
  records=result.items;
  const pending=records.filter(open).length;
  $('offlineReviewSummaryCount').textContent=pending===250?'250+':String(pending);
  $('offlineReviewFilterNote').hidden=!observation;
  for(const value of [...new Set(records.map(item=>item.deviceSchoolDate))].sort().reverse()){
   day.add(new Option(date(value),value,false,value===previous));
  }
  $('offlineReviewMessage').textContent='';
  show(observation?pending>0:(pendingOnly??(query.get('review')==='PENDING'||pending>0)));
  pendingTab.disabled=historyTab.disabled=day.disabled=false;
 }catch(e){
  if(current!==sequence)return;
  $('offlineReviewMessage').textContent=navigator.onLine?e.message:'Connect to the internet to review synchronized scans.';
  $('offlineReviewSummaryCount').textContent='—';
  $('offlineReviewSummaryMeta').textContent='Unable to load observations.';
 }finally{if(current===sequence)$('offlineReviewRefresh').disabled=false;}
}
pendingTab.onclick=()=>show(true);
historyTab.onclick=()=>show(false);
day.onchange=()=>show(pendingOnly);
$('offlineReviewRefresh').addEventListener('click',load);
document.addEventListener('attendigo:offline-reviews-open',load);
})();
