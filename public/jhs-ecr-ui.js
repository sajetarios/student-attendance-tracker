'use strict';
async function mountEcr(){
 const controls=document.querySelector('#ecrControls'),work=document.querySelector('#ecrWork'),msg=document.querySelector('#ecrMessage');
 const style=document.createElement('link');
 style.rel='stylesheet';style.href='/jhs-ecr-register.css?v=2';document.head.append(style);
 const token=sessionStorage.getItem('schoolAttendance.accessToken');
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
 function field(parent,title,node){const label=el('label',title);label.append(node);parent.append(label);return node;}
 function select(parent,title,options){const s=el('select');for(const [i,t] of options.entries()){const o=el('option',t);o.value=i;s.append(o);}return field(parent,title,s);}
 function button(parent,title,fn){const b=el('button',title);b.className='outline-button';parent.append(b);b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){msg.textContent=e.message;}finally{b.disabled=false;}};return b;}
 async function api(path,body){const r=await fetch('/api/jhs-ecr/'+path,{method:body?'POST':'GET',cache:'no-store',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});const j=await r.json();if(!r.ok)throw Error(j.error||'Unable to open this record.');return j;}
 function input(type,value){const n=el('input');n.type=type;n.value=value??'';return n;}
 function table(labels){const t=el('table'),h=t.createTHead().insertRow();for(const label of labels)h.append(el('th',label));work.append(t);return t.createTBody();}
 try{
 const {classes,year,components,head}=await api('classes');
 if(!year||!classes.length){msg.textContent='No active school year or assigned Junior High School classes.';return;}
 controls.append(el('strong',year.label),el('br'));
 const modes=head?['JHS grading rules']:[...(classes.some(c=>c.teaches)?['My Class Records']:[]),...(classes.some(c=>c.advises)?['My Advisory Class']:[])];
 const mode=select(controls,'Workspace',modes),area=el('span');controls.append(area);
 const term=select(controls,'Grading period',['Term 1','Term 2','Term 3']);
 let sequence=0,dirty=false;
 function discard(){return !dirty||confirm('Discard unsaved assessment changes?');}
 function guard(control,action){
  let previous=control.value;
  control.onchange=()=>{if(!discard()){control.value=previous;return;}dirty=false;previous=control.value;action();};
 }
 window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
 function choose(){
  area.replaceChildren();
  const advisory=modes[mode.value]==='My Advisory Class';
  const list=classes.filter(c=>head||(advisory?c.advises:c.teaches));
  const names=[...new Set(list.map(c=>[c.grade,c.section,...(advisory?[]:[c.subject])].join(' · ')))];
  const pick=select(area,advisory?'Advisory section':'Assigned subject',names);
  async function load(){
   const seq=++sequence;work.hidden=true;work.replaceChildren();msg.textContent='Loading…';
   const rows=list.filter(c=>[c.grade,c.section,...(advisory?[]:[c.subject])].join(' · ')===names[pick.value]);
   const key=c=>({year:year.id,grade:c.grade,section:c.section,subject:c.subject,dept:c.dept,term:Number(term.value)+1});
   try{
   const records=await Promise.all(rows.map(c=>api('record?'+new URLSearchParams(key(c)))));
   if(seq!==sequence)return;
   work.hidden=false;msg.textContent='';
   const r=records[0],base=key(rows[0]);
   if(advisory){
    work.append(el('h2','Subject submissions'));
    for(const [i,c] of rows.entries())work.append(el('p',c.subject+' · '+(records[i].submitted?'Submitted':'Awaiting grades')));
    const body=table(['Learner',...rows.map(c=>c.subject)]);
    for(const s of r.roster){const tr=body.insertRow();tr.insertCell().textContent=s.name;for(const record of records)tr.insertCell().textContent=record.submitted?.[s.id]??'—';}
    return;
   }
   const heading=el('header');heading.className='ecr-subject';
   const identity=el('div');identity.append(el('p',base.grade+' · '+base.section+' · Term '+base.term),el('h2',base.subject));
   heading.append(identity);
   if(r.submitted){const status=el('strong','✓ Submitted');status.className='ecr-state';heading.append(status);}
   work.append(heading);
   if(r.weights){
    const distribution=el('div');distribution.className='ecr-weights';
    ['Written / oral work','Performance tasks','Examinations'].forEach((name,i)=>{
     const item=el('div');item.append(el('span',name),el('strong',r.weights[i]+'%'));distribution.append(item);
    });work.append(distribution);
   }else work.append(el('p','Grading weights await confirmation. Scores can be saved.'));
   const labels=['Written or oral works','Product or performance tasks','Examinations'];
   if(head){
    if(!r.weights&&year.start===2026){const fields=labels.map(l=>field(work,l,input('number','')));
     work.append(el('p','For subjects using two summative tests and a term examination with a 30%, 30%, 40% examination split. Confirm against the subject’s grading guidance.'));
     button(work,'Confirm subject weights',async()=>{await api('record',{...base,weights:fields.map(f=>Number(f.value))});await load();});
    }return;
   }
   function classSheet(container){
    const panel=el('div');panel.className='grade-sheet';panel.append(el('h3','Whole-class grade sheet'));
    const scroll=el('div');scroll.style.overflowX='auto';scroll.tabIndex=0;
    const activities=r.activities.slice().sort((a,b)=>a.kind-b.kind);
    const body=table(['Learner',...activities.map(a=>a.title+' / '+a.max),'Written total','Performance total','Written points','Performance points','Exam points','Initial grade','Term grade']);
    scroll.append(body.parentElement);panel.append(scroll);container.append(panel);
    for(const learner of r.roster){
     const tr=body.insertRow(),d=r.details?.[learner.id];
     const totals=[0,1].map(kind=>{
      const items=activities.filter(a=>a.kind===kind);
      if(!items.length||items.some(a=>!Object.hasOwn(a.scores,learner.id)))return 'Pending';
      return items.reduce((n,a)=>n+a.scores[learner.id],0)+' / '+items.reduce((n,a)=>n+a.max,0);
     });
     const values=[learner.name,...activities.map(a=>a.scores[learner.id]??'Pending'),...totals,...[0,1,2].map(i=>d?d.points[i].toFixed(2):'—'),d?d.initialGrade.toFixed(2):'—',r.submitted?.[learner.id]??d?.grade??'Incomplete'];
     for(const v of values)tr.insertCell().textContent=v;
    }
   }
   if(r.submitted){
    const results=el('section');results.className='ecr-results';
    results.append(el('h3','Submitted grades'));
    for(const learner of r.roster){
     const detail=el('details'),line=el('summary');
     const grade=r.submitted[learner.id];
     line.append(el('strong',learner.name),el('b',grade??'—'));
     const affordance=el('span','⌄');affordance.setAttribute('aria-hidden','true');line.append(affordance);
     detail.append(line);
     const body=table(['Assessment','Score']);
     detail.append(body.parentElement);
     for(const a of r.activities){const tr=body.insertRow();tr.insertCell().textContent=a.title;tr.insertCell().textContent=(a.scores[learner.id]??'—')+' / '+a.max;}
     results.append(detail);
    }
    work.append(results);
    const all=el('details');all.className='ecr-comparison';all.append(el('summary','Compare assessments across the class'));work.append(all);
    classSheet(all);return;
   }
   const form=el('div');
   const summary=el('div');
   work.append(form,summary);
   const missing=components.filter((_,i)=>!r.activities.some(a=>a.kind===i));
   const gaps=r.activities.filter(a=>r.roster.some(s=>!Object.hasOwn(a.scores,s.id)));
   const reasons=[];
   if(missing.length)reasons.push('Add an assessment for '+missing.join(', ')+'.');
   if(gaps.length)reasons.push('Enter missing learner scores in '+gaps.map(a=>a.title).join(', ')+'.');
   if(!r.roster.length)reasons.push('No learners are enrolled in this class.');
   if(!r.weights)reasons.push('Grading weights await confirmation.');
   function overview(){
    form.replaceChildren();summary.replaceChildren();dirty=false;
    const nav=el('nav');nav.className='record-nav';nav.setAttribute('aria-label','Class record views');
    const assessmentPane=el('div'),sheetPane=el('div'),termPane=el('div');
    assessmentPane.className='assessment-grid';termPane.className='term-pane';
    const panes=[assessmentPane,sheetPane,termPane];
    const views=['Assessments','Grade sheet','Term grades'];
    const switches=views.map((label,index)=>{
     const b=el('button',label);b.type='button';b.className='outline-button';
     b.onclick=()=>panes.forEach((pane,i)=>{pane.hidden=i!==index;switches[i].setAttribute('aria-pressed',String(i===index));});
     nav.append(b);return b;
    });
    summary.append(nav,...panes);classSheet(sheetPane);switches[0].click();
    const groups=['Written or oral work','Performance tasks','Examinations'].map((name,i)=>{
     const group=el('section');group.className='assessment-section';
     const heading=el('div');heading.className='assessment-heading';
     heading.append(el('h3',name));
     if(i<2)button(heading,i===0?'＋ Add written work':'＋ Add task',()=>edit(i));
     group.append(heading);assessmentPane.append(group);return group;
    });
    components.forEach((name,kind)=>{
     const group=groups[Math.min(kind,2)];
     const saved=r.activities.filter(a=>a.kind===kind);
     if(!saved.length){
      if(kind<2){group.append(el('p','No assessments yet.'));return;}
      const row=el('div');row.className='assessment-entry';row.append(el('strong',name));
      button(row,'＋ Add',()=>edit(kind)).setAttribute('aria-label','Add '+name);
      group.append(row);return;
     }
     for(const a of saved){
      const pending=r.roster.filter(s=>!Object.hasOwn(a.scores,s.id));
      const row=el('div');row.className='assessment-entry';
      const info=el('div');info.append(el('strong',a.title));
      const count=pending.length;
      info.append(el('small',(kind>=2?name+' · ':'')+a.max+' points · '+(count?count+' missing '+(count===1?'score':'scores'):'Scores saved')));
      for(const learner of pending){
       const note=a.followUp?.[learner.id];
       if(note)info.append(el('p',learner.name+' · '+(note.status==='makeup'?'Make-up scheduled · '+note.date:'Awaiting submission')));
      }
      row.append(info);button(row,'Edit',()=>edit(kind,a)).setAttribute('aria-label','Edit '+a.title);
      group.append(row);
     }
    });
    termPane.append(el('h3','Term grades'));
    for(const reason of reasons)termPane.append(el('p',reason));
    const t=table(['Learner','Saved term grade']);termPane.append(t.parentElement);
    for(const s of r.roster){const tr=t.insertRow();tr.insertCell().textContent=s.name;tr.insertCell().textContent=r.grades[s.id]??'Incomplete';}
    const submit=button(termPane,'Submit term grades',async()=>{if(!confirm('Submit saved term grades to the class adviser and close this record for editing?'))return;await api('record',{...base,revision:r.revision,submit:true});await load();});
    submit.disabled=!!reasons.length||r.roster.some(s=>r.grades[s.id]==null);
    if(submit.disabled){submit.style.opacity='.48';submit.style.cursor='default';}
   }
   function edit(kind,a){
    summary.replaceChildren();form.replaceChildren();msg.textContent='';
    form.append(el('h3',a?'Edit '+a.title:'New assessment'),el('p',components[kind]));
    const title=field(form,'Assessment name',input('text',a?.title));title.placeholder=kind===0?'Example: Quiz 2 – Identifying Bias':'Enter a title';
    const category=select(form,'Component',components);category.value=kind;
    for(const o of category.options)o.disabled=Number(o.value)>=2&&r.activities.some(x=>x.kind===Number(o.value)&&x.id!==a?.id);
    const max=field(form,'Highest possible score',input('number',a?.max));
    const t=table(['Learner','Score']);form.append(t.parentElement);
    const scores=new Map();
    const followUps=new Map();
    for(const s of r.roster){
     const tr=t.insertRow();tr.insertCell().textContent=s.name;
     const cell=tr.insertCell();
     const n=input('number',a?.scores[s.id]);n.min=0;n.setAttribute('aria-label',s.name+' score');cell.append(n);scores.set(s.id,n);
     const note=a?.followUp?.[s.id];
     const box=el('div');cell.append(box);
     const status=select(box,'Follow-up',['Choose if needed','Awaiting submission','Make-up scheduled']);
     status.value=note?.status==='makeup'?2:note?.status==='awaiting'?1:0;
     const date=field(box,'Make-up date',input('date',note?.date));
     function update(){
      box.hidden=n.value!=='';
      date.parentElement.style.display=status.value==='2'?'inline-grid':'none';
     }
     n.oninput=status.onchange=update;update();
     followUps.set(s.id,{status,date});
    }
    form.oninput=()=>{dirty=true;};
    const id=a?.id||crypto.randomUUID();
    button(form,a?'Save changes':'Save new assessment',async()=>{
     const followUp=Object.create(null);
     for(const [learner,{status,date}] of followUps){
      if(scores.get(learner).value!==''||status.value==='0')continue;
      if(status.value==='2'&&!date.value){date.focus();throw Error('Choose the make-up date before saving.');}
      followUp[learner]=status.value==='2'?{status:'makeup',date:date.value}:{status:'awaiting'};
     }
     await api('record',{...base,revision:r.revision,activity:{id,followUp,title:title.value,kind:Number(category.value),max:Number(max.value),scores:Object.fromEntries([...scores].filter(([,n])=>n.value!=='').map(([id,n])=>[id,Number(n.value)]))}});
     dirty=false;await load();if(!msg.textContent)msg.textContent='Saved '+title.value+'.';
    });
    button(form,'Back to assessments',()=>{if(discard())overview();});
    title.focus();
   }
   overview();
   }catch(e){if(seq===sequence)msg.textContent=e.message;}
  }
  guard(pick,load);guard(term,load);load();
 }
 guard(mode,choose);choose();
 }catch(e){msg.textContent=e.message;}
}
let ecrMounted=false;
function openEcr(){
 if(ecrMounted)return;
 ecrMounted=true;
 document.querySelector('#ecrMessage').textContent='Loading class records…';
 mountEcr();
}
document.addEventListener('attendigo:open-ecr',openEcr);
if(document.getElementById('ecrView')?.hidden===false)openEcr();
