'use strict';
(() => {
  function element(tag,text,cls){
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  }
  function chart(title,rows,unit,description,choose){
    const card=element('section',null,'pi-card'),bars=element('div',null,'pi-bars');
    card.append(element('h4',title),element('p',description));
    const max=unit==='%'?100:Math.max(1,...rows.map(r=>r.value||0));
    for(const row of rows){
      const label=row.value==null?'—':row.value+unit;
      const col=element('button',null,'pi-col');
      col.type='button';
      col.title=row.info;
      col.setAttribute('aria-label',row.info);
      const track=element('span',null,'pi-track'),bar=element('i');
      bar.style.height=(100*(row.value||0)/max)+'%';
      track.append(bar);
      col.append(element('strong',label),track,element('span',row.date.slice(5)));
      col.addEventListener('click',()=>choose(row.date));
      bars.append(col);
    }
    card.append(bars);
    requestAnimationFrame(()=>{bars.scrollLeft=bars.scrollWidth;});
    return card;
  }
  function scale(title,note,rows,empty){
    const card=element('section',null,'pi-card');
    card.append(element('h4',title),element('p',note));
    if(!rows.length)card.append(element('p',empty));
    for(const row of rows){
      const rowEl=element(row.action?'button':'div',null,'pi-scale');
      if(row.action){rowEl.type='button';rowEl.addEventListener('click',row.action);}
      const bar=element('progress');bar.max=100;bar.value=row.value;bar.setAttribute('aria-label',row.name);
      rowEl.append(element('span',row.name),element('strong',row.label),bar);card.append(rowEl);
    }
    return card;
  }
  function list(title,summary,rows,isPrivate=false){
    const details=element('details',null,'pi-card'+(isPrivate?' pi-private':''));
    details.append(element('summary',title),element('p',summary));
    if(rows.length){
      const items=element('ul');
      for(const [name,detail] of rows){
        const item=element('li');
        item.append(element('strong',name),element('span',detail));items.append(item);
      }
      details.append(items);
    }
    return details;
  }
  window.renderPrincipalInsights=function(root,data,chooseDate,chooseDepartment){
    const {daily,weekly,registers,risk,grades,year}=data;
    const head=element('header'),grid=element('div',null,'pi-grid');
    head.append(element('small','WEEKLY EXECUTIVE SUMMARY · '+weekly.from+' to '+weekly.through),
      element('h3','Attendance and learning'),element('p',weekly.text));
    const count=registers.missing.length;
    const needs=list('Unsubmitted registers · '+(registers.total?count+' of '+registers.total:'No classes due'),
      'Ended classes on '+data.date+'. Ask the teacher to finalize the register. A reopened register appears here until resubmitted.',
      registers.missing.map(r=>[r.grade+' · '+r.section+' · '+r.subject,r.end+' · '+(r.teacher||'Confirm staffing')+' · '+(r.department||'Unassigned')]));
    const follow=list('Absence risk · '+(risk?risk.items.length+(risk.items.length===1?' learner':' learners'):'Unavailable'),
      risk?'Review with advisers. At least three confirmed full-day SF2 absences in up to 30 completed school days through '+risk.through+'. Department follows the adviser. Conflicting presence is excluded.':
      'An active year and completed school days are needed for this report.',
      risk?risk.items.map(r=>[r.name,r.grade+' · '+r.section+' · '+r.absences+' of '+r.days+' days absent']):[],true);
    grid.append(needs,follow);
    grid.append(chart('Learner attendance',daily.map(d=>{
      const total=d.present+d.absent;
      return {date:d.date,value:total?Math.round(100*d.present/total):null,
        info:d.date+(total?' · '+d.present+' present or late, '+d.absent+' absent':' · No comparable class marks')};
    }),'%','Present or late among finalized class marks. Excused and conflicting marks are excluded. Select a day to review.',chooseDate));
    grid.append(chart('Teacher attendance',daily.map(d=>({
      date:d.date,value:d.verified,info:d.date+' · '+(d.verified||0)+' with verified DTR entries, '+(d.pending||0)+' with pending entries'
    })),'','Teachers with at least one verified DTR entry. A missing scan does not establish absence.',chooseDate));
    grid.append(scale('Department comparison','Finalized registers out of classes due on '+data.date+'. Select a department to focus the report.',
      registers.departments.map(d=>({name:d.name,label:d.submitted+' / '+d.total,value:100*d.submitted/d.total,
        action:d.departmentId?()=>chooseDepartment(d.departmentId):null})),'No ended classes to compare.'));
    grid.append(scale('Academic performance',year?'Mean of submitted JHS subject grades · '+year+'. Each term may have different coverage.':'No active school year.',
      grades.map(r=>({name:'Term '+r.term+' · '+r.entries+(r.entries===1?' grade':' grades'),label:r.mean.toFixed(1),value:r.mean})),'No submitted grades to compare.'));
    root.replaceChildren(head,grid);
  };
})();
