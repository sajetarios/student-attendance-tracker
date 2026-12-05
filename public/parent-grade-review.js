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
   const response=await fetch(path,{cache:'no-store'});
   if(!response.ok)throw Error();
   const {reports}=await response.json();
   if(ticket!==sequence||child.value!==id)return;
   panel.replaceChildren();
   if(!reports.length)panel.textContent='The adviser has not shared grades for this child yet.';
   for(const report of reports){
    const section=document.createElement('section');
    section.append(element('h3',report.year+' · Term '+report.term+' · Version '+report.version),element('p',report.current===false?'Previously acknowledged report':'Current submitted subject grades'));
    const list=document.createElement('ul');
    for(const row of report.grades)list.append(element('li',row.subject+' · '+row.grade));
    section.append(list);
    if(report.remark)section.append(element('p','Adviser comment: '+report.remark));
    const status=element('p','');status.setAttribute('role','status');section.append(status);
    const receipt=date=>'You acknowledged these grades on '+new Date(date).toLocaleString('en-PH',{timeZone:'Asia/Manila'})+'.';
    if(report.acknowledged)status.textContent=receipt(report.acknowledged);
    else if(report.current!==false){
     const action=element('button','I have reviewed these grades');action.className='primary-button';section.append(action);
     action.onclick=async()=>{
      action.disabled=true;
      try{
       const r=await fetch(path+'/'+encodeURIComponent(report.id)+'/acknowledge',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
       const result=await r.json();
       if(!r.ok)throw Error(result.error||'Could not save your acknowledgement.');
       if(ticket!==sequence||child.value!==id)return;
       status.textContent=receipt(result.acknowledged);action.remove();
      }catch(e){status.textContent=e.message;action.disabled=false;}
     };
    }
    panel.append(section);
   }
  }catch{if(ticket===sequence)panel.textContent='Could not load grades. Check your connection and refresh.';}
 }
 child.addEventListener('attendigo:parent-child-loaded',refresh);
 child.addEventListener('change',refresh);
 window.addEventListener('online',refresh);
 refresh();
})();
