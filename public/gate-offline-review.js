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
async function load(){
 $('offlineReviewRefresh').disabled=true;
 try{
  const observation=new URLSearchParams(location.search).get('observation');
  const result=await api('/api/gate/offline/review'+(observation?'?observation='+encodeURIComponent(observation):''));host.replaceChildren();
  if(!Array.isArray(result.items))throw Error('The review records could not be verified.');
  const pendingItems=result.items.filter(item=>['REVIEW_REQUIRED','INVALID_BADGE'].includes(item.status));
  const pendingOnly=new URLSearchParams(location.search).get('review')==='PENDING';
  const items=pendingOnly?pendingItems:result.items;
  const pending=pendingItems.length;
  $('offlineReviewFilterNote').hidden=!pendingOnly;
  $('offlineReviewSummaryCount').textContent=pending===250?'250+':String(pending);
  $('offlineReviewSummaryLabel').textContent=pending===1?'Pending observation':'Pending observations';
  $('offlineReviewSummaryMeta').textContent=items.length+' synchronized observation'+(items.length===1?'':'s');
  $('offlineReviewMessage').textContent='';
  if(!items.length){
   const empty=document.createElement('div');empty.className='empty-state';
   const icon=text('span','✓');icon.className='empty-icon';icon.setAttribute('aria-hidden','true');
   empty.append(icon,text('h2','No offline scans to review'),
    text('p','Synchronized Gatekeeper observations that require a School Admin review will appear here.'));
   host.append(empty);return;
  }
  for(const item of items){
   const card=document.createElement('article');
   card.append(text('h2',item.subjectKind+' observation · '+item.status));
   const meta=document.createElement('p');meta.className='meta';
   for(const label of ['Reference: '+(item.subjectReference||'Unknown / inactive'),
    'Original Manila date: '+(item.deviceSchoolDate||'Unknown'),
    'Device claimed time (Manila): '+new Date(item.deviceTime).toLocaleString('en-PH',{timeZone:'Asia/Manila'}),
    'Server received (Manila): '+new Date(item.serverReceivedAt).toLocaleString('en-PH',{timeZone:'Asia/Manila'}),
    'Direction: unverified',
    ...(item.subjectKind==='STAFF'?['Verified DTR slots on original date: '+Number(item.sameDateVerifiedSlots||0)]:[]),
    'Gatekeeper: '+item.gatekeeper]){
    const span=text('span',label);meta.append(span);
   }
   card.className='surface-card section-card';
   card.append(meta,text('p',item.reason),text('small',item.reviewNote||''));
   if(item.clockWarning)card.append(text('p',item.clockWarning));
   if(item.subjectKind==='STAFF'&&Number(item.sameDateVerifiedSlots||0)>0)card.append(text('p','Compare verified online attendance with the logbook; do not create duplicate punches. If a DTR slot is missing, use the authorized missing-scan workflow.'));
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
 }catch(e){$('offlineReviewMessage').textContent=e.message;$('offlineReviewSummaryCount').textContent='—';$('offlineReviewSummaryMeta').textContent='Unable to load observations.';}
 finally{$('offlineReviewRefresh').disabled=false;}
}
$('offlineReviewRefresh').addEventListener('click',load);
document.addEventListener('attendigo:offline-reviews-open',load);
})();
