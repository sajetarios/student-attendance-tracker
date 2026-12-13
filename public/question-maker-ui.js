window.attendigoStaffIdentity.then(user=>{
  'use strict';
  if(user?.role!=='TEACHER')return;
  const $=id=>document.getElementById(id),panel=$('teacherQuestionMaker');
  if(!panel)return;
  panel.hidden=false;
  let status=null,questions=[],busy=false;
  const notice=(message,error=false)=>{const el=$('questionMakerStatus');el.textContent=message;el.className='inline-feedback'+(error?' error':'');};
  function update(){
    const pdf=$('questionMakerMode').value==='pdf';
    $('questionMakerTopicWrap').hidden=pdf;
    $('questionMakerPdfWrap').hidden=!pdf;
    $('questionMakerGenerate').disabled=busy||!status?.aiEnabled||!navigator.onLine||(pdf&&!status?.pdfSupported)||!$('questionMakerConsent').checked;
    $('questionMakerLoadPack').disabled=busy||!status?.packs?.length;
    $('questionMakerCopy').disabled=busy||!questions.length||!$('questionMakerApproved').checked;
  }
  async function api(path,body){
    const r=await fetch(path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});
    const result=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(result.error||'Question Maker request failed.');
    return result;
  }
  async function load(){
    if(busy)return;
    try{
      status=await api('/api/teacher/question-maker/status');
      $('questionMakerPack').replaceChildren(new Option('Choose a starter pack',''),...status.packs.map(pack=>new Option(pack.title,pack.id)));
      notice(status.aiEnabled?(status.pdfSupported?'AI is available for topics and supported PDFs.':'AI is available for topics only.'):'AI is not enabled. Choose a starter pack.');
    }catch(e){notice(e.message,true);}
    finally{update();}
  }
  function clear(){
    questions=[];$('questionMakerResults').replaceChildren();$('questionMakerReview').hidden=true;$('questionMakerApproved').checked=false;update();
  }
  function render(data){
    questions=data;
    const root=$('questionMakerResults');root.replaceChildren();
    questions.forEach((q,index)=>{
      const card=document.createElement('article');card.className='surface-card section-card';
      const heading=document.createElement('h4');heading.textContent=(index+1)+'. '+q.prompt;
      const list=document.createElement('ol');list.type='A';
      for(const choice of q.choices){const item=document.createElement('li');item.textContent=choice;list.append(item);}
      const answer=document.createElement('p');answer.textContent='Answer: '+String.fromCharCode(65+q.correctIndex)+' · '+q.choices[q.correctIndex];
      const explanation=document.createElement('p');explanation.textContent=q.explanation||'';
      card.append(heading,list,answer,explanation);root.append(card);
    });
    $('questionMakerReview').hidden=false;$('questionMakerApproved').checked=false;update();
  }
  function readFile(file){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');
      reader.onerror=()=>reject(Error('Could not read the PDF.'));
      reader.readAsDataURL(file);
    });
  }
  panel.addEventListener('toggle',()=>{
    if(panel.open&&!status)load();
    if(!panel.open){$('questionMakerPdf').value='';$('questionMakerConsent').checked=false;update();}
  });
  window.addEventListener('online',()=>{if(panel.open)load();});
  window.addEventListener('offline',update);
  ['questionMakerMode','questionMakerConsent','questionMakerApproved'].forEach(id=>$(id).addEventListener('change',update));
  $('questionMakerLoadPack').addEventListener('click',()=>{
    const pack=status?.packs?.find(p=>p.id===$('questionMakerPack').value);
    if(!pack){notice('Select a ready-made question set.',true);return;}
    render(pack.questions);notice('Starter pack loaded. Review the answers before use.');
  });
  $('questionMakerClear').addEventListener('click',clear);
  $('questionMakerCopy').addEventListener('click',async()=>{
    if(!$('questionMakerApproved').checked||!questions.length)return;
    const text=questions.map((q,i)=>[(i+1)+'. '+q.prompt,...q.choices.map((c,j)=>String.fromCharCode(65+j)+'. '+c),'Answer: '+String.fromCharCode(65+q.correctIndex),q.explanation].join('\n')).join('\n\n');
    try{await navigator.clipboard.writeText(text);notice('Reviewed questions copied.');}
    catch{notice('Clipboard unavailable. Select and copy the displayed questions manually.',true);}
  });
  $('questionMakerForm').addEventListener('submit',async e=>{
    e.preventDefault();
    if(busy||!status?.aiEnabled||!$('questionMakerConsent').checked||!navigator.onLine)return;
    const pdf=$('questionMakerMode').value==='pdf';
    if(pdf&&!status.pdfSupported){notice('No configured provider supports PDF generation.',true);return;}
    const count=Number($('questionMakerCount').value),body={count,confirmedPublic:true};
    const file=$('questionMakerPdf').files[0];
    if(pdf&&(!file||!file.name.toLowerCase().endsWith('.pdf')||file.size>status.maxPdfBytes)){notice('Choose a valid PDF of 3 MB or less.',true);return;}
    if(!pdf&&$('questionMakerTopic').value.trim().length<3){notice('Enter a lesson topic.',true);return;}
    busy=true;clear();update();notice('Generating a draft. Review the result before sharing.');
    try{
      if(pdf){body.filename='lesson.pdf';body.pdfBase64=await readFile(file);}
      else body.topic=$('questionMakerTopic').value.trim();
      const result=await api('/api/teacher/question-maker/'+(pdf?'from-pdf':'generate'),body);
      render(result.questions);notice('Draft ready for teacher review.');
    }catch(error){notice(error.message,true);}
    finally{busy=false;delete body.pdfBase64;$('questionMakerPdf').value='';$('questionMakerConsent').checked=false;update();}
  });
  update();
}).catch(()=>{});
