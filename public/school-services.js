/* Online, authenticated actions. No data cache, password persistence or background sends. */
(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 const node=(tag,text,cls)=>{
  const e=document.createElement(tag);
  if(text!=null)e.textContent=text;
  if(cls)e.className=cls;
  return e;
 };
 const date=v=>v?new Date(v).toLocaleString('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}):'Unavailable';
 const peso=s=>s==null?'Unavailable':'₱'+String(s).replace(/\B(?=(\d{3})+(?!\d))/g,',');
 const key=()=>crypto.randomUUID();
 const button=(label,click)=>{
  const b=node('button',label,'outline-button'); b.type='button';b.addEventListener('click',click);return b;
 };
 const input=(name,label,type,values,opts={})=>{
  const l=node('label',label),field=node(values?'select':'input');
  if(values)for(const choice of values)field.add(new Option(choice.label??choice,choice.id??choice));
  else field.type=type;
  Object.assign(field,{name,required:true,...opts});l.append(field);return l;
 };
 const section=(root,label)=>{
  const d=node('details');d.append(node('summary',label));root.append(d);return d;
 };
 async function request(path,body){
  const res=await fetch('/api/'+path,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(20000),
   ...(body?{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})});
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data)throw Error(data?.error||'Reconnect and sign in again. Refresh to check the latest records.');
  return data;
 }
 function message(error){return error.name==='TypeError'||error.name==='TimeoutError'?'Connection interrupted. Refresh to check for saved changes before retrying.':error.message;}
 function form(root,label,fields,save){
  const f=node('form'),submit=node('button',label,'primary-button'),note=node('p');
  f.method='post';submit.type='submit';note.setAttribute('role','status');
  f.append(...fields,submit,note);root.append(f);
  f.addEventListener('submit',async e=>{
   e.preventDefault();if(submit.disabled)return;
   submit.disabled=true;note.textContent='Checking…';
   const data=Object.fromEntries(new FormData(f));
   if(f.elements.currentPassword)f.elements.currentPassword.value='';
   try{await save(data);note.textContent='Done.';}
   catch(error){note.textContent=message(error);}
   finally{submit.disabled=false;}
  });
  return f;
 }
 function download(name,contents,type){
  const url=URL.createObjectURL(new Blob([contents],{type}));
  const a=node('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
 }
 let closePrintCopy;
 function printRecord(title,lines){
  closePrintCopy?.();
  const dialog=document.querySelector('dialog.ag-service[open]');
  if(!dialog)return;
  const sheet=node('article',null,'ag-print');sheet.append(node('h1','Attendigo'),node('h2',title));
  for(const text of lines)sheet.append(node('p',text));
  sheet.append(node('small','Internal record only. This document is not an official tax receipt.'));
  // The system print sheet can capture content after print() returns on mobile.
  // Keep one private copy alive, never the surrounding account or payment forms.
  const copy=window.open('','_blank');
  const status=dialog.querySelector('[role="status"]');
  function clear(){
   dialog.removeEventListener('close',clear);
   window.removeEventListener('pagehide',clear);
   window.removeEventListener('afterprint',clear);
   sheet.remove();
   if(copy&&!copy.closed)copy.close();
   if(closePrintCopy===clear)closePrintCopy=null;
  }
  closePrintCopy=clear;
  dialog.addEventListener('close',clear,{once:true});
  window.addEventListener('pagehide',clear,{once:true});
  if(!copy){
   // Pop-up blocking must not prevent printing from the current page.
   document.body.append(sheet);
   window.addEventListener('afterprint',clear,{once:true});
   try{window.print();}
   catch{clear();status.textContent='Allow pop-ups for Attendigo and try printing again.';}
   return;
  }
  copy.opener=null;
  const doc=copy.document;
  doc.documentElement.lang='en';
  doc.title='Attendigo — '+title;
  const viewport=node('meta');viewport.name='viewport';viewport.content='width=device-width,initial-scale=1';
  doc.head.append(viewport,node('style',`
   :root{color-scheme:light}
   body{margin:0;color:#142539;background:#f0f5f8;font:16px/1.45 system-ui,sans-serif}
   article,nav{max-width:45rem;margin:auto;padding:1.25rem;background:white;overflow-wrap:anywhere}
   nav{display:flex;gap:.65rem;flex-wrap:wrap;border-bottom:1px solid #ddd}
   button{font:inherit;background:#105c70;color:white;border:0;border-radius:10px;min-height:44px;padding:.5rem 1rem;cursor:pointer}
   h1{color:#105c70;font-size:1.25rem;margin:0}h2{margin:.3rem 0 1rem}
   p{margin:.55rem 0;font-variant-numeric:tabular-nums;break-inside:avoid}
   small{display:block;margin-top:1.5rem;border-top:1px solid #cad5da;padding-top:.6rem}
   @page{margin:14mm}
   @media print{nav{display:none}body{background:white;font-size:11pt}article{max-width:none;padding:0}}
  `));
  const bar=node('nav'),print=()=>{if(!copy.closed){copy.focus();copy.print();}};
  bar.append(button('Print / Save PDF',print),button('Close',clear));
  doc.body.append(bar,sheet);
  status.textContent='Print preview opened. Use Print / Save PDF in the preview to try again.';
  copy.requestAnimationFrame(()=>copy.requestAnimationFrame(print));
 }
 function showDialog(title,render){
  const d=node('dialog',null,'ag-service'),head=node('header'),body=node('div'),note=node('p');
  d.setAttribute('aria-labelledby','agServiceTitle');
  const heading=node('h2',title);heading.id='agServiceTitle';
  head.append(heading,button('Close',()=>d.close()));
  note.setAttribute('role','status');d.append(head,note,body);document.body.append(d);
  d.addEventListener('close',()=>{d.replaceChildren();d.remove();},{once:true});
  window.addEventListener('pagehide',()=>d.close(),{once:true});
  d.showModal();
  let seq=0;
  async function load(status=''){
   const current=++seq;
   body.replaceChildren();note.textContent='Checking live records…';
   const content=node('div');
   try{
    await render(content,load);
    if(current!==seq||!d.open)return;
    note.textContent=status;body.replaceChildren(content);
   }catch(error){
    if(current!==seq||!d.open)return;
    note.textContent=[status,message(error)].join(' ');
    body.replaceChildren(button('Check again',()=>load(status)));
   }
  }
  load();
 }
 function attach(user,container,close){
  const platform=user.role==='SUPER_ADMIN',base=platform?'platform/self':'self';
  const reviewer=platform||user.role==='SCHOOL_ADMIN';
  const actions=node('div',null,'ag-service-links');
  actions.append(button('Support tickets',()=>{
   close();
   showDialog('Help & service history',async(root,load)=>{
    const data=await request(base+'/support');
    root.append(node('p',platform?'Across schools · recent requests':reviewer?'Your school · recent requests':'Your recent requests'),
     node('p','Choose a topic and an issue. Keep passwords, names and personal records private.'));
    if(!platform){
     const id=key();
     form(root,'Create ticket',[input('topic','Topic',null,data.topics),input('priority','Priority',null,data.priorities),
      input('reply','Issue',null,data.replies.Open.slice(0,5))],async values=>{
       await request(base+'/support',{...values,id,revision:0,status:'Open'});
       await load('Created ticket '+id);
      });
    }
    root.append(node('h3','Recent tickets'));
    if(!data.tickets.length)root.append(node('p','No tickets yet. You can also start a walkthrough in Ask Attendigo.'));
    for(const t of data.tickets){
     const group=section(root,[t.school_name,t.topic,t.priority,t.status].filter(Boolean).join(' · '));
     group.append(node('small','Reference '+t.ticket_id));
     for(const item of t.thread)group.append(node('p',date(item.at)+' · '+item.role.replaceAll('_',' ')+' — '+item.reply));
     const choices=reviewer?Object.entries(data.replies).flatMap(([state,list])=>list.map(text=>({label:state+' · '+text,id:state+'|'+text}))):
      data.replies.Open.slice(-2).map(text=>({label:text,id:'Open|'+text}));
     form(group,'Reply',[input('reply','Update',null,choices)],async values=>{
      const [status,reply]=values.reply.split('|');
      await request(base+'/support',{id:t.ticket_id,status,reply,revision:t.revision});
      await load('Reply saved.');
     });
    }
    root.append(node('h3','Service history'),node('p','Past 30 days and scheduled maintenance · Philippine time'));
    for(const w of data.windows)root.append(node('p',w.service+' maintenance · '+date(w.starts_at)+' – '+date(w.ends_at)));
    for(const i of data.incidents)root.append(node('p','Application incident · '+date(i.first_seen)+' · '+(i.resolved_at?'Resolved '+date(i.resolved_at):'Open')));
    if(!data.windows.length&&!data.incidents.length)root.append(node('p','No maintenance or application incidents reported here.'));
    if(platform){
     const group=section(root,'Post an in-app maintenance window'),id=key();
     group.append(node('p','Shown to all schools in Help & service history. Enter your device’s local times. No messages are sent.'));
     form(group,'Post window',[input('service','Service',null,data.services),input('start','Start','datetime-local'),input('end','End','datetime-local')],async v=>{
      await request(base+'/maintenance',{service:v.service,start:new Date(v.start).toISOString(),end:new Date(v.end).toISOString(),id});
      await load('Maintenance window posted.');
     });
    }
   });
  }),button('Signed-in devices',()=>{
   close();
   showDialog('Your sessions',async(root,load)=>{
    const data=await request(base+'/sessions');
    root.append(node('p','Revoke online access on other devices. A disconnected device may retain offline access until its signed authorization expires. Pending records stay on that device.'));
    const link=node('a','Set up or replace an authenticator');link.href='/account-authenticator.html';
    link.addEventListener('click',event=>{
     if(!window.AttendigoAuthenticator)return;
     event.preventDefault();
     link.closest('dialog').close();
     window.AttendigoAuthenticator.open($('attendigoHelpLauncher'));
    });
    root.append(link);
    for(const s of data.sessions){
     const box=node('article');
     box.append(node('strong',s.current?'This session':'Other session · '+s.id.slice(0,8)),
      node('p','Signed in '+date(s.created_at)+' · Last active '+date(s.last_seen_at||s.created_at)+' · Expires '+date(s.expires_at)));
     if(s.recognized_browser){
      box.append(node('p','Recognized · '+s.recognized_browser));
      form(box,'Remove recognition',[],async()=>{
       await request(base+'/sessions/recognize',{id:s.id,device:null});
       await load('Recognition removed. To block access, end the session.');
      });
     }else if(s.current){
      const trust=section(box,'Recognize this browser');
      trust.append(node('p','Only mark a device you trust. This label lasts for this session. Sign-in and authenticator requirements stay the same.'));
      form(trust,'Recognize device',[input('device','Device',null,data.devices)],async v=>{
       await request(base+'/sessions/recognize',{id:s.id,device:v.device});await load('Browser recognized.');
      });
     }
     if(!s.current){
      const group=section(box,'End this session');
      form(group,'Confirm sign-out',[],async()=>{await request(base+'/sessions/revoke',{id:s.id});await load('Session revoked.');});
     }
     root.append(box);
    }
   });
  }));
  container.append(actions);
 }
 window.AttendigoServices={attach};
 function plans(user){
  if(user?.role!=='SUPER_ADMIN'||!$('platformPlansSchool'))return;
  const school=$('platformPlansSchool');
  const open=button('Billing & school records',()=>{
   const id=school.value;if(!id)return;
   const path='platform/schools/'+encodeURIComponent(id)+'/ledger';
   showDialog('Billing & school records',async(root,load)=>{
    const {profile:p,invoices,payments,history,readyPercent}=await request(path);
    root.append(node('h3',p.school_name),node('p',(p.archived_at?'Archived':p.active?'Active':'Inactive')+' · '+p.students+' active learners · '+p.staff+' active staff'),
     node('p','Setup '+(readyPercent==null?'unavailable':readyPercent+'%')+' · Accepted attendance events in the past 7 days '+p.latest+' · Previous week '+p.previous),
     node('p','Saved monthly rate '+peso(p.rate)+' · Internal records only. No payment is collected and no notice is sent.'));
    if(+p.rate>0){
     const group=section(root,'Create internal invoice'),invoice=key();
     const f=form(group,'Create invoice',[input('months','Months','number',null,{min:1,max:12,value:1}),
      input('due','Due date','date')],async v=>{
       await request(path+'/invoice',{id:invoice,rate:p.rate,due:v.due,months:Number(v.months)});
       await load('Invoice saved.');
      });
     const total=node('output');
     const preview=()=>{const n=f.elements.months.valueAsNumber;
      total.textContent=Number.isInteger(n)&&n>=1&&n<=12?'Total '+peso((BigInt(p.rate.replace('.',''))*BigInt(n)).toString().padStart(3,'0').replace(/(..)$/,'.$1')):'';};
     f.append(total);f.addEventListener('input',preview);preview();
    }else root.append(node('p','Save a positive monthly price on the school plan to generate invoices.'));
    root.append(node('h3','Invoices & payments'));
    if(!invoices.length)root.append(node('p','No invoices recorded.'));
    for(const i of invoices){
     const group=section(root,'Due '+i.due_on+' · '+peso(i.amount_php)+' · Balance '+peso(i.balance));
     const lines=[p.school_name,'Invoice '+i.invoice_id,'Issued '+date(i.issued_at),'Due '+i.due_on,'Months '+i.months,'Total '+peso(i.amount_php),'Outstanding '+peso(i.balance)];
     group.append(node('p',lines.slice(1,3).join(' · ')),button('Print invoice / PDF',()=>printRecord('Internal invoice',lines)));
     for(const r of payments.filter(r=>r.invoice_id===i.invoice_id)){
      const details=[p.school_name,'Invoice '+i.invoice_id,'Payment '+r.payment_id,'Reference '+r.reference,'Recorded '+date(r.recorded_at),'Paid '+peso(r.paid_php)];
      group.append(node('p',details.slice(3).join(' · ')),button('Print acknowledgment / PDF',()=>printRecord('Payment acknowledgment',details)));
     }
     if(+i.balance>0){
      const pay=section(group,'Record received payment'),payment=key();
      form(pay,'Record payment',[input('amount','Amount received (₱)','number',null,{min:'0.01',max:i.balance,step:'0.01'}),
       input('reference','Payment reference','text',null,{maxLength:48,minLength:3})],async v=>{
        await request(path+'/payment',{...v,id:payment,invoice:i.invoice_id});
        await load('Payment recorded.');
       });
     }
    }
    function csv(){
     const rows=[['Type','Invoice','Date','PHP','Balance PHP','Reference'],
      ...invoices.map(i=>['Invoice',i.invoice_id,i.issued_at,i.amount_php,i.balance,'']),
      ...payments.map(r=>['Payment',r.invoice_id,r.recorded_at,r.paid_php,'',r.reference])];
     download('Attendigo-ledger.csv',rows.map(row=>row.map(cell=>'"'+String(cell).replaceAll('"','""')+'"').join(',')).join('\r\n'),'text/csv');
    }
    root.append(button('Download ledger CSV',csv),button('Print ledger / PDF',()=>printRecord('School ledger',[p.school_name,
     ...invoices.map(i=>'Invoice '+i.invoice_id+' · '+peso(i.amount_php)+' · Balance '+peso(i.balance)),
     ...payments.map(r=>date(r.recorded_at)+' · '+r.reference+' · Paid '+peso(r.paid_php))])));
    const verify=()=>[input('code','Confirm school code','text'),input('currentPassword','Current Super Admin password','password',null,{autocomplete:'current-password'})];
    const exportGroup=section(root,'Export school data');
    exportGroup.append(node('p','Store exports securely. Enrollment includes names. Academic records include E-Class grades. Attendance includes events and manual marks for one school day.'));
    const ex=form(exportGroup,'Download JSON',[input('kind','Record set',null,['configuration','enrollment','academic','attendance']),
     input('day','School day','date'),...verify()],async v=>{
      const result=await request(path+'/export',v);
      download('Attendigo-'+v.kind+'.json',JSON.stringify(result),'application/json');
      await load('Export prepared. Check your downloads.');
     });
    const toggle=()=>{ex.elements.day.disabled=ex.elements.day.parentElement.hidden=ex.elements.kind.value!=='attendance';};
    ex.elements.kind.addEventListener('change',toggle);toggle();
    const retention=section(root,'Retention & archive');
    retention.append(node('p','Protected through '+(p.retain_until||'no configured date')+'. Holds can only be extended. Expiry never deletes records. Deactivate in Schools before archiving.'));
    form(retention,'Apply retention',[input('until','Protect through','date'),
     input('action','Action',null,p.active?['Protect records']:['Protect records','Archive and protect']),...verify()],async v=>{
      await request(path+'/retain',{...v,archive:v.action==='Archive and protect'});await load('Retention updated.');
     });
    const log=section(root,'Recent export, renewal and account history');
    if(!history.length)log.append(node('p','No matching audit entries.'));
    for(const h of history)log.append(node('p',date(h.created_at)+' · '+h.action.toLowerCase().replaceAll('_',' ')+' '+(h.kind||'')));
   });
  });
  $('platformPlansSchool').parentElement.append(open);
  function sync(){open.disabled=school.disabled||!school.value;}
  school.addEventListener('change',sync);
  new MutationObserver(sync).observe(school,{childList:true,attributes:true});sync();
  const overview=section($('platformOverviewHeading').closest('.platform-welcome').parentElement,'Revenue & outstanding balances');
  overview.className='ag-summary surface-card';
  const output=node('div');overview.append(output);
  async function refresh(){
   output.textContent='Reading recorded payments…';
   try{
    const data=await request('platform/financial-summary');
    output.replaceChildren(...[['Registered schools',data.registered],['Active schools',data.active],['Active learners',data.learners],['Active staff',data.staff],
     ['Recorded this month',peso(data.monthly)],['Recorded this year',peso(data.annual)],['Outstanding',peso(data.balance)]].map(([label,value])=>{
      const box=node('article');box.append(node('small',label),node('strong',value));return box;
     }));
   }catch(error){output.textContent=message(error);}
  }
  overview.addEventListener('toggle',()=>{if(overview.open)refresh();});
  overview.append(button('Refresh payments',refresh));
 }
 window.attendigoStaffIdentity?.then(plans);
})();
