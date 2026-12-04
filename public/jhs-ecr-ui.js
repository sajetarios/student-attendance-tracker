'use strict';
(async()=>{
 const controls=document.querySelector('#controls'),work=document.querySelector('#work'),msg=document.querySelector('#message');
 const token=sessionStorage.getItem('schoolAttendance.accessToken');
 const el=(tag,text)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;return node;};
 function field(parent,title,node){const label=el('label',title);label.append(node);parent.append(label);return node;}
 function select(parent,title,options){const s=el('select');for(const [i,t] of options.entries()){const o=el('option',t);o.value=i;s.append(o);}return field(parent,title,s);}
 function button(parent,title,fn){const b=el('button',title);parent.append(b);b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){msg.textContent=e.message;}finally{b.disabled=false;}};return b;}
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
 let sequence=0;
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
   work.append(el('h2',rows[0].subject));
   const labels=['Written or oral works','Product or performance tasks','Examinations'];
   work.append(el('p',r.weights?labels.map((l,i)=>l+' '+r.weights[i]+'%').join(' · '):'Grading weights await confirmation. Scores can be saved.'));
   if(head){
    if(!r.weights&&year.start===2026){const fields=labels.map(l=>field(work,l,input('number','')));
     work.append(el('p','For subjects using two summative tests and a term examination with a 30%, 30%, 40% examination split. Confirm against the subject’s grading guidance.'));
     button(work,'Confirm subject weights',async()=>{await api('record',{...base,weights:fields.map(f=>Number(f.value))});await load();});
    }return;
   }
   if(r.submitted){msg.textContent='Term grades submitted.';const b=table(['Learner','Submitted grade']);for(const s of r.roster){const tr=b.insertRow();tr.insertCell().textContent=s.name;tr.insertCell().textContent=r.submitted[s.id]??'—';}return;}
   const activity=select(work,'Assessment',['Add an assessment',...r.activities.map(a=>a.title)]);
   const form=el('div');work.append(form);
   function edit(){
    form.replaceChildren();const a=r.activities[Number(activity.value)-1];
    const title=field(form,'Assessment name',input('text',a?.title));
    const kind=select(form,'Component',components);kind.value=a?.kind??0;
    const max=field(form,'Highest possible score',input('number',a?.max));
    const t=table(['Learner','Score','Saved term grade']);form.append(t.parentElement);
    const scores=new Map();for(const s of r.roster){const tr=t.insertRow();tr.insertCell().textContent=s.name;const n=input('number',a?.scores[s.id]);n.min=0;n.setAttribute('aria-label',s.name+' score');tr.insertCell().append(n);scores.set(s.id,n);tr.insertCell().textContent=r.grades[s.id]??'Incomplete';}
    button(form,'Save scores',async()=>{await api('record',{...base,revision:r.revision,activity:{id:a?.id||crypto.randomUUID(),title:title.value,kind:Number(kind.value),max:Number(max.value),scores:Object.fromEntries([...scores].filter(([,n])=>n.value!=='').map(([id,n])=>[id,Number(n.value)]))}});await load();msg.textContent='Scores saved.';});
    const submit=button(form,'Submit saved term grades',async()=>{if(!confirm('Submit saved term grades to the class adviser and close this record for editing?'))return;await api('record',{...base,revision:r.revision,submit:true});await load();});
    submit.disabled=!r.roster.length||r.roster.some(s=>r.grades[s.id]==null);
    form.oninput=()=>{submit.disabled=true;};
   }
   activity.onchange=edit;edit();
   }catch(e){if(seq===sequence)msg.textContent=e.message;}
  }
  pick.onchange=term.onchange=load;load();
 }
 mode.onchange=choose;choose();
 }catch(e){msg.textContent=e.message;}
})();
