(() => {
 const child=document.getElementById('parentChildSelect');
 const panel=document.getElementById('parentGradeReview');
 const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
 let sequence=0;
 async function refresh(){
  const ticket=++sequence,id=child.value;
  panel.replaceChildren();
  if(!id)return;
  const path='/api/parent/children/'+encodeURIComponent(id)+'/grades';
  panel.textContent='Loading grade reports…';
  try{
   const response=await fetch(path,{credentials:'same-origin',cache:'no-store'});
   if(response.status===401){location.replace('/portal-login.html');return;}
   const payload=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(payload.error||'Could not load grades.');
   const reports=Array.isArray(payload.reports)?payload.reports:[];
   if(ticket!==sequence||child.value!==id)return;
   panel.replaceChildren();
   if(!reports.length)panel.textContent='The adviser has not shared grades for this child yet.';
   for(const report of reports){
    const section=document.createElement('section');
    section.className='parent-grade-report-card';
    section.append(element('h3',report.year+' · Term '+report.term+' · Version '+report.version),element('p',report.current===false?'Previously acknowledged report (read-only history)':'Current submitted subject grades'));
    const tableWrap=document.createElement('div');
    tableWrap.className='table-scroll';
    const tbl=document.createElement('table');
    tbl.className='parent-grade-table';
    const thead=tbl.createTHead().insertRow();
    for(const heading of ['Learning area','Grade','Remarks']){
     const th=element('th',heading);th.scope='col';thead.append(th);
    }
    const tbody=tbl.createTBody();
    for(const row of report.grades){
     const tr=tbody.insertRow();
     tr.insertCell().textContent=row.subject;
     const gCell=tr.insertCell();
     const numeric=Number(row.grade);
     gCell.textContent=Number.isFinite(numeric)?String(numeric):'—';
     tr.insertCell().textContent=Number.isFinite(numeric)?(numeric>=75?'Passed':'Did not meet expectations'):'Pending';
    }
    tableWrap.append(tbl);
    section.append(tableWrap);
    if(report.remark)section.append(element('p','Adviser comment: '+report.remark));
    const status=element('p','');status.setAttribute('role','status');section.append(status);
    const receipt=date=>'Confirmed · You acknowledged these grades on '+new Date(date).toLocaleString('en-PH',{timeZone:'Asia/Manila'})+'.';
    if(report.acknowledged)status.textContent=receipt(report.acknowledged);
    else if(report.current!==false){
     const action=element('button','I have reviewed these grades');action.className='primary-button';section.append(action);
     action.onclick=async()=>{
      if(navigator.onLine===false){status.textContent='Unable to save acknowledgement while offline. Reconnect and retry.';return;}
      action.disabled=true;
      try{
       const r=await fetch(path+'/'+encodeURIComponent(report.id)+'/acknowledge',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});
       if(r.status===401){location.replace('/portal-login.html');return;}
       const result=await r.json().catch(()=>({}));
       if(!r.ok)throw Error(result.error||'Could not save your acknowledgement.');
       if(ticket!==sequence||child.value!==id)return;
       status.textContent=receipt(result.acknowledged);action.remove();
      }catch(e){status.textContent=e.message||'Could not save your acknowledgement. Reconnect and retry.';action.disabled=false;}
     };
    }
    panel.append(section);
   }
  }catch{if(ticket===sequence)panel.textContent=navigator.onLine===false?'Grades require an online connection to verify the latest school report. Reconnect and refresh.':'Could not load grades. Check your connection and refresh.';}
 }
 child.addEventListener('attendigo:parent-child-loaded',refresh);
 child.addEventListener('change',refresh);
 window.addEventListener('online',refresh);
 refresh();
})();
