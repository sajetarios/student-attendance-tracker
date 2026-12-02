(()=>{'use strict';
 const allowed=['TEACHER','DEPARTMENT_HEAD'];let host,list,feedback,loading=false,active=false,expanded=false,lastSignature='';
 const make=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
 const labels={PENDING:'Awaiting response',ACCEPTED:'Accepted',DECLINED:'Declined — reassign',EXPIRED:'No response — review class',CANCELLED:'Cancelled',UNAVAILABLE:'Unavailable — reassign'};
 const clock=value=>{const [h,m]=String(value).split(':').map(Number);return (h%12||12)+':'+String(m).padStart(2,'0')+(h>=12?' PM':' AM');};
 async function request(url,options={}){const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...options});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Coverage requests are unavailable.');return d;}
 function button(text,cls,action){const b=make('button',text,cls);b.type='button';b.addEventListener('click',action);return b;}
 function build(){
  if(host)return true;
  const anchor=document.querySelector('#schoolWorkspace .view-heading');if(!anchor)return false;
  host=make('section',null,'surface-card class-coverage-requests');host.id='classCoverageRequests';host.hidden=true;host.setAttribute('aria-label','Class coverage requests');
  const heading=make('div',null,'class-cover-heading');
  const copy=make('div');copy.append(make('h3','Class coverage requests'),make('p','Confirm your availability before the class starts.'));
  heading.append(copy,button('Refresh','outline-button',()=>void refresh(true)));
  list=make('div',null,'class-cover-list');feedback=make('p',null,'class-cover-feedback');feedback.setAttribute('role','status');
  host.append(heading,feedback,list);anchor.after(host);return true;
 }
 async function refresh(force=false){
  if(loading||!build())return;loading=true;
  try{
   const user=window.__attendigoVerifiedSession?.user;
   if(!user||!allowed.includes(user.role)){host.hidden=true;return;}
   const data=await request('/api/class-coverage/requests');active=true;
   const offers=(data.offers||[]),pending=offers.filter(o=>o.status==='PENDING');
   const show=expanded?offers:offers.filter(o=>o.status==='PENDING'||(!o.canRespond&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(o.status)));
   host.hidden=!show.length&&!expanded;
   const signature=JSON.stringify([show,expanded]);if(signature===lastSignature&&!force)return;lastSignature=signature;
   list.replaceChildren();
   if(!show.length)list.append(make('p','No coverage requests to respond to.'));
   for(const o of show){
    const row=make('article',null,'class-cover-row'),copy=make('div',null,'class-cover-copy');
    copy.append(make('strong',[o.gradeLevel,o.section,o.periodName].filter(Boolean).join(' · ')),
     make('span',o.classDate+' · '+clock(o.startTime)+'–'+clock(o.endTime)),
     make('span',o.canRespond?'Cover for '+o.originalName+' · From '+o.headName:'Requested teacher: '+o.substituteName));
    const status=make('span',labels[o.status]||o.status,'class-cover-status');status.dataset.status=o.status;copy.append(status);row.append(copy);
    if(o.canRespond&&o.status==='PENDING'){
     const actions=make('div',null,'class-cover-actions');
     const respond=async decision=>{
      for(const b of actions.querySelectorAll('button'))b.disabled=true;
      try{
       const d=await request('/api/class-coverage/requests/'+encodeURIComponent(o.offerId)+'/respond',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})});
       feedback.textContent=d.status==='ACCEPTED'?'Coverage accepted. Refresh your teaching schedule to see the class.':(labels[d.status]||'Response recorded.');
       expanded=true;document.dispatchEvent(new Event('attendigo:requests-changed'));await refresh(true);
      }catch(e){feedback.textContent=e.message;for(const b of actions.querySelectorAll('button'))b.disabled=false;}
     };
     actions.append(button('Accept coverage','primary-button',()=>void respond('ACCEPT')),button('Decline','outline-button',()=>void respond('DECLINE')));row.append(actions);
    }else if(!o.canRespond&&['DECLINED','EXPIRED','UNAVAILABLE'].includes(o.status)){
     const actions=make('div',null,'class-cover-actions');
     actions.append(button('Review coverage','outline-button',()=>{
      if(o.source==='OB')document.querySelector('.nav-item[data-view="officialBusiness"]')?.click();
      else document.getElementById('staffLeaveReviewNav')?.click();
     }));row.append(actions);
    }
    list.append(row);
   }
   if(pending.length)host.querySelector('h3').textContent='Class coverage requests ('+pending.length+' pending)';
   else host.querySelector('h3').textContent='Class coverage requests';
   if(!expanded&&offers.length>show.length)list.append(button('View recent responses','outline-button',()=>{expanded=true;void refresh(true);}));
  }catch(e){if(expanded||active){host.hidden=false;feedback.textContent=e.message;}}
  finally{loading=false;}
 }
 window.AttendigoCoverageRequests={open(){expanded=true;if(build()){host.hidden=false;host.scrollIntoView({block:'start',behavior:'smooth'});void refresh(true);}}};
 const tick=()=>{if(!document.hidden&&navigator.onLine)void refresh();};
 setInterval(tick,30000);
 document.addEventListener('visibilitychange',tick);window.addEventListener('online',tick);
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',tick);else tick();
 // Portal session verification may complete after DOMContentLoaded.
 setTimeout(tick,1500);setTimeout(tick,5000);
})();