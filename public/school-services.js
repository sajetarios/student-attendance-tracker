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
 // Numeric amounts come from PostgreSQL as exact decimal strings. Keep sums in centavos.
 const centavos=value=>{
  const [whole,fraction='']=String(value).split('.');
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
 };
 const money=value=>peso((value/100n).toString()+'.'+String(value%100n).padStart(2,'0'));
 const calendar=(value,fields={day:'numeric',month:'short',year:'numeric'})=>
  new Date(value).toLocaleDateString('en-GB',{timeZone:'Asia/Manila',...fields});
 const clock=value=>new Date(value).toLocaleTimeString('en-US',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'})+' PHT';
 const documentNo=(prefix,at,id)=>prefix+'-'+calendar(at,{year:'numeric'})+'-'+id.padStart(6,'0');
 const invoiceNo=i=>documentNo('INV',i.issued_at,i.invoice_no);
 const paymentNo=r=>documentNo('ACK',r.recorded_at,r.payment_no);
 function coverage(i){
  if(!i.billing_start)return i.months+(i.months===1?' month':' months')+' · Dates not recorded';
  const start=new Date(i.billing_start+'T00:00:00Z'),end=new Date(start);
  end.setUTCMonth(start.getUTCMonth()+i.months-1);
  const month=d=>calendar(d,{month:'short',year:'numeric'});
  return month(start)+(i.months===1?'':' – '+month(end));
 }
 const paymentState=(billed,outstanding)=>outstanding===0n?'Paid':billed===outstanding?'Unpaid':'Partially paid';
 function billingDocument(profile,invoices,payments,invoice,payment){
  const title=payment?'Payment acknowledgment':invoice?'Invoice':'School ledger';
  const issued=payment?payment.recorded_at:invoice?invoice.issued_at:profile.as_of;
  const number=payment?paymentNo(payment):invoice?invoiceNo(invoice):'All transactions';
  const selected=invoice?[invoice]:invoices;
  const billed=selected.reduce((sum,i)=>sum+centavos(i.amount_php),0n);
  const balance=selected.reduce((sum,i)=>sum+centavos(i.balance),0n);
  const state=selected.length?paymentState(billed,balance):'No activity';
  const box=(cls,...items)=>{
   const div=node('div',null,cls);div.append(...items);return div;
  };
  const field=(label,value)=>box('bd-field',node('span',label,'bd-label'),node('strong',value));
  const row=(label,value)=>box('bd-pair',node('span',label),node('strong',value));
  const sheet=node('article',null,'ag-print');
  const logo=node('img');logo.alt='Attendigo';logo.width=172;logo.height=37;
  const identity=box('bd-brand',logo);
  const mast=box('bd-top',identity,field(payment?'Acknowledgment number':invoice?'Invoice number':'Statement scope',number));
  const heading=box('bd-title',node('h1',title),node('span',payment?'Payment recorded':state,'bd-status'));
  const account=box('bd-account',field(invoice&&!payment?'Billed to':'School',profile.school_name),
   field(payment?'Recorded on':invoice?'Issued on':'Statement date',calendar(issued)+(invoice?' · '+clock(issued):'')));
  sheet.append(mast,heading,account);
  function table(columns,label){
   const grid=node('table'),head=grid.createTHead().insertRow();
   grid.setAttribute('aria-label',label);
   for(const [name,width] of columns){
    const th=node('th',name);th.scope='col';th.style.width=width+'%';head.append(th);
   }
   const body=grid.createTBody();sheet.append(grid);
   return (...values)=>{
    const tr=body.insertRow();
    values.forEach((value,index)=>{
     const td=tr.insertCell();td.dataset.label=columns[index][0];td.append(value);
    });
   };
  }
  if(payment){
   sheet.append(box('bd-received',field('Payment received',money(centavos(payment.paid_php))),
    field('Payment reference',payment.reference)));
   const add=table([['Applied to',36],['Billing period',38],['Applied amount',26]],'Payment allocation');
   add(box('bd-description',node('strong',invoiceNo(invoice)),node('span',state)),coverage(invoice),money(centavos(payment.paid_php)));
  }else if(invoice){
   sheet.append(box('bd-period',field('Billing period',coverage(invoice)),field('Due date',calendar(invoice.due_on))));
   const add=table([['Description',40],['Months',14],['Monthly rate',23],['Amount',23]],'Subscription charge');
   add(box('bd-description',node('strong','Attendigo'),node('span','School subscription')),
    String(invoice.months),money(centavos(invoice.monthly_php)),money(billed));
  }else{
   const byId=new Map(invoices.map(i=>[i.invoice_id,i]));
   const events=[
    ...invoices.map(i=>({at:i.issued_at,number:invoiceNo(i),note:coverage(i),amount:centavos(i.amount_php)})),
    ...payments.map(r=>({at:r.recorded_at,number:paymentNo(r),note:invoiceNo(byId.get(r.invoice_id))+' · Ref '+r.reference,amount:-centavos(r.paid_php)}))
   ];
   // Entries recorded in the same millisecond show charges first.
   events.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||Number(a.amount<0n)-Number(b.amount<0n)||a.number.localeCompare(b.number));
   sheet.append(box('bd-period',field('Activity',invoices.length+' invoice'+(invoices.length===1?'':'s')+' · '+payments.length+' payment'+(payments.length===1?'':'s')),
    field('Outstanding',money(balance))));
   if(events.length){
    const add=table([['Date',17],['Transaction',29],['Charge',18],['Payment',18],['Balance',18]],'School account activity in Philippine pesos');
    let running=0n;
    for(const event of events){
     running+=event.amount;
     add(box('bd-description',node('div',calendar(event.at)),node('span',clock(event.at))),
      box('bd-description',node('strong',event.number),node('span',event.note)),
      event.amount>0n?money(event.amount):'—',event.amount<0n?money(-event.amount):'—',money(running));
    }
   }else sheet.append(node('p','No invoices or payments recorded for this school.'));
  }
  const totals=box('bd-totals',row(invoice?'Invoice total':'Total billed',money(billed)),
   row(invoice?'Payments to date':'Total payments',money(billed-balance)),row('Outstanding',money(balance)));
  const foot=box('bd-footer',node('strong','Attendigo'),node('span','Internal record only. This document is not an official tax receipt.'));
  const stamp=box('bd-stamp',node('strong',invoice?'Invoice balance':'Account balance'),
   node('span','As of '+calendar(profile.as_of)+' · '+clock(profile.as_of)),node('span','Philippine pesos (PHP)'));
  sheet.append(box('bd-ending',box('bd-summary',stamp,totals),foot));
  return {sheet,title,logo};
 }
 let closePrintCopy;
 function printRecord({title,sheet,logo}){
  closePrintCopy?.();
  const dialog=document.querySelector('dialog.ag-service[open]');
  if(!dialog)return;
  const styles=node('style',`
   @page{margin:15mm 14mm}
   article.ag-print{box-sizing:border-box;color-scheme:light;background:#fff;color:#172f50;
    font:14px/1.46 "Inter","Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums;
    text-align:left;letter-spacing:normal;overflow-wrap:anywhere;padding:0;margin:0;
    print-color-adjust:exact;-webkit-print-color-adjust:exact}
   .ag-print *{box-sizing:border-box;min-width:0}
   .ag-print strong{font-weight:700}
   .ag-print .bd-top,.ag-print .bd-title,.ag-print .bd-account,.ag-print .bd-period,
   .ag-print .bd-received,.ag-print .bd-summary,.ag-print .bd-footer,.ag-print .bd-pair{
    display:flex;align-items:center;justify-content:space-between;gap:16px;break-inside:avoid}
   .ag-print .bd-top{border-top:5px solid #041e56;padding:23px 0 24px;position:relative}
   .ag-print .bd-top:before{content:"";position:absolute;right:0;top:-5px;width:24%;border-top:5px solid #00a896}
   .ag-print .bd-brand{font-size:24px;font-weight:700;color:#041e56}
   .ag-print .bd-brand img{display:block;max-width:100%;height:auto}
   .ag-print .bd-title{border-bottom:1px solid #c9d6df;padding:12px 0 18px}
   article.ag-print h1{font:700 30px/1.16 "Inter","Segoe UI",Arial,sans-serif;letter-spacing:-.8px;color:#041e56;margin:0}
   .ag-print .bd-status{font-weight:bold;font-size:12px;border:1px solid #98d8ce;border-radius:24px;
    color:#006258;background:#e7faf6;padding:5px 13px;text-align:center}
   .ag-print .bd-field{display:grid;gap:4px}
   .ag-print .bd-field:last-child{text-align:right;flex-shrink:0;max-width:48%}
   .ag-print .bd-label{display:block;text-transform:uppercase;font-size:10.5px;font-weight:bold;letter-spacing:1.2px;color:#50657c}
   .ag-print .bd-top strong{font-size:16px;color:#041e56}
   .ag-print .bd-account{align-items:start;padding:23px 0}
   .ag-print .bd-account .bd-field:first-child strong{font-size:18px;line-height:1.32}
   .ag-print .bd-received,.ag-print .bd-period{border-left:4px solid #00a896;background:#eff7f9;padding:15px 18px}
   .ag-print .bd-received .bd-field:first-child strong{font-size:26px;color:#006258}
   .ag-print table{table-layout:fixed;width:100%;border-collapse:collapse;margin:28px 0 0;font:inherit;color:inherit}
   .ag-print thead{display:table-header-group}
   .ag-print tr,.ag-print .bd-ending{break-inside:avoid}
   .ag-print tbody tr:last-child,.ag-print table{break-after:avoid}
   .ag-print th,.ag-print td{padding:12px 7px;font-size:12.5px;text-align:right;vertical-align:top;border:0;border-bottom:1px solid #d6e0ea}
   .ag-print th{background:#edf1f7;color:#041e56;font-size:12px;font-weight:700;border-top:2px solid #041e56}
   .ag-print tr>:first-child,.ag-print tr>:nth-child(2):nth-last-child(4){text-align:left}
   .ag-print td:last-child{font-weight:700}
   .ag-print .bd-description,.ag-print .bd-stamp{display:grid;gap:3px}
   .ag-print .bd-description span,.ag-print .bd-stamp span,.ag-print .bd-footer{color:#4e6078;font-size:11.5px}
   .ag-print .bd-summary{align-items:start;padding:24px 0 34px}
   .ag-print .bd-stamp{padding-top:5px}
   .ag-print .bd-totals{width:48%}
   .ag-print .bd-pair{padding:5px 10px;font-size:13px}
   .ag-print .bd-pair strong{text-align:right}
   .ag-print .bd-pair:last-child{margin-top:7px;padding:11px 10px;border-top:2px solid #00a896;
    background:#e7faf6;color:#005c54;font-size:16px;font-weight:700}
   .ag-print .bd-footer{padding-top:15px;border-top:1px solid #bccad9;align-items:baseline}
   .ag-print .bd-footer strong{color:#041e56;font-size:14px}
   @media screen{
    article.ag-print{max-width:820px;margin:auto;padding:32px 42px}
   }
   @media screen and (max-width:630px){
    article.ag-print{padding:16px}
    article.ag-print h1{font-size:24px}
    .ag-print .bd-brand img{width:134px}
    .ag-print .bd-top,.ag-print .bd-title,.ag-print .bd-account,.ag-print .bd-period,
    .ag-print .bd-received,.ag-print .bd-summary,.ag-print .bd-footer{flex-direction:column;align-items:start;gap:12px}
    .ag-print .bd-field:last-child{max-width:100%;text-align:left}
    .ag-print .bd-totals{width:100%}
    .ag-print table,.ag-print tbody,.ag-print tr{display:block}
    .ag-print thead{position:absolute;clip-path:inset(50%);width:1px;overflow:hidden}
    .ag-print tr{padding:8px 0;border-top:2px solid #041e56}
    .ag-print tbody tr>td{display:flex;justify-content:space-between;gap:10px;text-align:right;padding:6px 0}
    .ag-print td:before{content:attr(data-label);font-weight:700;text-align:left}
   }
  `);
  // The system print sheet can capture content after print() returns on mobile.
  // Keep one private copy alive, never the surrounding account or payment forms.
  const copy=window.open('','_blank');
  const status=dialog.querySelector('[role="status"]');
  function whenReady(target,print){
   // Fetch the public logo from the portal. An isolated about:blank window
   // cannot reliably make its own asset requests on every browser.
   async function loadLogo(){
    const res=await fetch('/assets/attendigo-login-4k.svg',{signal:AbortSignal.timeout(2300)});
    if(!res.ok)throw Error();
    const blob=await res.blob();
    logo.src=await new Promise((resolve,reject)=>{
     const reader=new FileReader();
     reader.onload=()=>resolve(reader.result);
     reader.onerror=reject;
     reader.readAsDataURL(blob);
    });
    await logo.decode();
   }
   // Keep the print controls available even when the logo is unreachable.
   let timer;
   Promise.race([loadLogo(),new Promise((_,reject)=>{timer=setTimeout(reject,2400);})])
    .catch(()=>logo.replaceWith(node('strong','Attendigo')))
    .finally(()=>{
     clearTimeout(timer);
     if(!target.closed&&sheet.isConnected)target.requestAnimationFrame(()=>target.requestAnimationFrame(()=>{
      if(!target.closed&&sheet.isConnected)print();
     }));
    });
  }
  function clear(){
   dialog.removeEventListener('close',clear);
   window.removeEventListener('pagehide',clear);
   window.removeEventListener('afterprint',clear);
   sheet.remove();styles.remove();
   if(copy&&!copy.closed)copy.close();
   if(closePrintCopy===clear)closePrintCopy=null;
  }
  closePrintCopy=clear;
  dialog.addEventListener('close',clear,{once:true});
  window.addEventListener('pagehide',clear,{once:true});
  if(!copy){
   // Pop-up blocking must not prevent printing from the current page.
   document.head.append(styles);document.body.append(sheet);
   window.addEventListener('afterprint',clear,{once:true});
   whenReady(window,()=>{
    try{window.print();}
    catch{clear();status.textContent='Allow pop-ups for Attendigo and try printing again.';}
   });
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
   nav{display:flex;gap:10px;flex-wrap:wrap;max-width:820px;margin:auto;box-sizing:border-box;padding:16px 0}
   button{font:inherit;font-weight:600;background:#041e56;color:white;border:0;border-radius:10px;min-height:44px;padding:8px 16px;cursor:pointer}
   button:last-child{background:white;color:#041e56}
   @media(max-width:850px){nav{padding:12px}}
   @media print{nav{display:none}body{background:white}}
  `),styles);
  const bar=node('nav'),print=()=>{if(!copy.closed){copy.focus();copy.print();}};
  bar.append(button('Print / Save PDF',print),button('Close',clear));
  doc.body.append(bar,sheet);
  status.textContent='Print preview opened. Use Print / Save PDF in the preview to try again.';
  whenReady(copy,print);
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
  const billingTitle='Billing & Subscriptions',dataTitle='School Data Management';
  const billing=button(billingTitle,()=>{
   const id=school.value;if(!id)return;
   const path='platform/schools/'+encodeURIComponent(id)+'/ledger';
   showDialog(billingTitle,async(root,load)=>{
    const {profile:p,invoices,payments,history,readyPercent}=await request(path);
    root.append(node('h3',p.school_name),node('p',(p.archived_at?'Archived':p.active?'Active':'Inactive')+' · '+p.students+' active learners · '+p.staff+' active staff'),
     node('p','Setup '+(readyPercent==null?'unavailable':readyPercent+'%')+' · Accepted attendance events in the past 7 days '+p.latest+' · Previous week '+p.previous),
     node('p','Saved monthly rate '+peso(p.rate)+' · Internal records only. No payment is collected and no notice is sent.'));
    const renew=section(root,'Subscription renewals');
    renew.append(node('p',(p.status||'No subscription status')+' · '+(p.ends_at?'Ends '+calendar(p.ends_at):'No end date set')),
     button('Edit subscription',()=>{
      const end=$('platformPlansEnd');
      if(!end||end.disabled||school.value!==id||school.disabled){
       renew.append(node('p','Close this window and refresh the school selection.'));
       return;
      }
      root.closest('dialog').close();
      end.focus();end.scrollIntoView({block:'center'});
     }));
    for(const h of history.filter(h=>h.action==='PLATFORM_UPDATE_SUBSCRIPTION'))
     renew.append(node('p','Subscription updated · '+date(h.created_at)));
    const print=(invoice,payment)=>printRecord(billingDocument(p,invoices,payments,invoice,payment));
    if(+p.rate>0){
     const group=section(root,'Create internal invoice'),invoice=key();
     const f=form(group,'Create invoice',[
      input('billingStart','First billing month','month',null,{min:'2000-01',max:'2099-12',placeholder:'YYYY-MM',pattern:'20[0-9]{2}-(0[1-9]|1[0-2])'}),
      input('months','Months','number',null,{min:1,max:12,value:1}),
      input('due','Due date','date')],async v=>{
       await request(path+'/invoice',{id:invoice,rate:p.rate,billingStart:v.billingStart,due:v.due,months:Number(v.months)});
       await load('Invoice saved.');
      });
     const total=node('output');
     const preview=()=>{const n=f.elements.months.valueAsNumber;
      const first=f.elements.billingStart;
      const period=first.validity.valid&&first.value?coverage({billing_start:first.value+'-01',months:n})+' · ':'';
      total.textContent=Number.isInteger(n)&&n>=1&&n<=12?period+'Total '+money(centavos(p.rate)*BigInt(n)):'';};
     f.append(total);f.addEventListener('input',preview);preview();
    }else root.append(node('p','Save a positive monthly price on the school plan to generate invoices.'));
    root.append(node('h3','Invoices & payments'));
    if(!invoices.length)root.append(node('p','No invoices recorded.'));
    for(const i of invoices){
     const state=paymentState(centavos(i.amount_php),centavos(i.balance));
     const group=section(root,invoiceNo(i)+' · '+state+' · Due '+calendar(i.due_on)+' · Balance '+peso(i.balance));
     group.append(node('p','Issued '+date(i.issued_at)+' · '+coverage(i)+' · Total '+peso(i.amount_php)),
      button('Print invoice / PDF',()=>print(i)));
     for(const r of payments.filter(r=>r.invoice_id===i.invoice_id)){
      group.append(node('p',paymentNo(r)+' · Reference '+r.reference+' · Recorded '+date(r.recorded_at)+' · Paid '+peso(r.paid_php)),
       button('Print acknowledgment / PDF',()=>print(i,r)));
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
     const byId=new Map(invoices.map(i=>[i.invoice_id,i]));
     const rows=[['Type','Invoice','Date','PHP','Balance PHP','Reference','Invoice number','Acknowledgment number','Billing start','Months','Due date'],
      ...invoices.map(i=>['Invoice',i.invoice_id,i.issued_at,i.amount_php,i.balance,'',invoiceNo(i),'',i.billing_start||'',i.months,i.due_on]),
      ...payments.map(r=>['Payment',r.invoice_id,r.recorded_at,r.paid_php,'',r.reference,invoiceNo(byId.get(r.invoice_id)),paymentNo(r),'','',''])];
     download('Attendigo-ledger.csv',rows.map(row=>row.map(cell=>'"'+String(cell).replaceAll('"','""')+'"').join(',')).join('\r\n'),'text/csv');
    }
    const ledger=section(root,'School ledger');
    ledger.open=true;
    ledger.append(button('Download ledger CSV',csv),button('Print ledger / PDF',()=>print()));
   });
  });
  const records=button(dataTitle,()=>{
   const id=school.value;if(!id)return;
   const base='platform/schools/'+encodeURIComponent(id),path=base+'/ledger';
   showDialog(dataTitle,async(root,load)=>{
    const {profile:p,history,archived}=await request(base+'/records');
    root.append(node('h3',p.school_name+' · '+p.school_code),
     node('p',(p.active?'Active':'Inactive')+(p.archived_at?' · Archived '+date(p.archived_at):'')+
      ' · '+(p.retain_until?'Protected through '+calendar(p.retain_until):'No retention date set')));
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
    const retention=section(root,'Data retention');
    retention.append(node('p','Protected through '+(p.retain_until||'no configured date')+'. Holds can only be extended. Expiry never deletes records. Deactivate in Schools before archiving.'));
    form(retention,'Apply retention',[input('until','Protect through','date'),
     input('action','Action',null,p.active||p.archived_at?['Protect records']:['Protect records','Archive and protect']),...verify()],async v=>{
      await request(path+'/retain',{...v,archive:v.action==='Archive and protect'});await load('Retention updated.');
     });
    const archive=section(root,'Archived schools · '+archived.length);
    archive.append(node('p',archived.length?'All schools · Select a school in the plan editor to manage its records.':'No archived schools.'));
    for(const item of archived)archive.append(node('p',item.school_name+' · '+item.school_code+' · '+date(item.archived_at)));
    const exports=section(root,'Export history'),changes=section(root,'Retention & account history');
    const labels={RETAIN_SCHOOL:'Retention updated',ARCHIVE_SCHOOL:'School archived',PLATFORM_UPDATE_SCHOOL_STATUS:'School status changed'};
    for(const h of history){
     const exported=h.action==='SCHOOL_EXPORT';
     (exported?exports:changes).append(node('p',date(h.created_at)+' · '+(exported?h.kind||'School export':labels[h.action]||h.action)));
    }
    for(const group of [exports,changes])group.append(node('small',(group.childElementCount===1?'No matching entries in the latest 50 school data actions.':'Based on the latest 50 school data actions.')));
   });
  });
  const choices=node('div',null,'ag-school-tools');
  for(const [control,hint] of [[billing,'Invoices, payments, ledger and renewals'],[records,'Exports, retention, archives and history']]){
   const card=node('div');
   control.setAttribute('aria-haspopup','dialog');
   card.append(control,node('small',hint));choices.append(card);
  }
  school.parentElement.after(choices);
  function sync(){billing.disabled=records.disabled=school.disabled||!school.value;}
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
