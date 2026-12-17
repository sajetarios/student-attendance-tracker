'use strict';
(() => {
  let sequence=0, selected=null, expanded=false, initialized=false;
  const byId=id=>document.getElementById(id);
  function node(tag,text,cls){
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  }
  function button(label,action,primary=false){
    const b=node('button',label,primary?'primary-button':'outline-button');
    b.type='button';b.addEventListener('click',action);
    return b;
  }
  function field(form,label,name,choices,max){
    const wrapper=node('label',label);
    const control=node(choices?'select':'input');
    control.name=name;control.required=true;
    if(choices){
      control.add(new Option('Choose…',''));
      for(const choice of choices)control.add(new Option(choice.name||choice,choice.id||choice));
    }else control.maxLength=max;
    wrapper.append(control);form.append(wrapper);
    return control;
  }

  window.loadSchoolSetup=async function loadSchoolSetup(ctx,notice=''){
    const {api,go,offline,branding}=ctx;
    const root=byId('schoolSetupWizard');
    if(!root)return;
    const current=++sequence;
    root.hidden=false;
    root.replaceChildren(node('p','Checking saved school settings…'));
    const refresh=()=>loadSchoolSetup(ctx);
    let data;
    try {
      if(offline())throw Error('offline');
      data=await api('/api/admin/onboarding');
    }catch{
      if(current===sequence)root.replaceChildren(node('p','Connect to check school setup. Progress is unavailable.'),button('Check again',refresh));
      return;
    }
    if(current!==sequence)return;
    if(!initialized){expanded=data.done<4;initialized=true;}
    if(selected==null)selected=data.ready?data.steps.length-1:data.steps.findIndex(s=>!s.complete);
    const show=i=>{
      selected=i;expanded=true;render();
      root.querySelector('[aria-current="step"]')?.scrollIntoView({block:'nearest'});
      root.querySelector('h4')?.focus();
    };
    function catalog(kind){
      const subject=kind==='subjects', form=node('form',null,'setup-fields');
      form.method='post';
      if(subject)field(form,'Department','departmentId',data.departments);
      else field(form,'Grade','gradeLevel',data.grades);
      field(form,subject?'Subject name':'Section name',subject?'subjectName':'section',null,subject?120:100);
      const submit=node('button',subject?'Add subject':'Register section','primary-button');
      submit.type='submit';
      const message=node('p');message.setAttribute('role','status');
      form.append(submit,message);
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        if(submit.disabled)return;
        submit.disabled=true;
        const payload=Object.fromEntries(new FormData(form));
        try {
          if(offline())throw Error('Reconnect to save school settings.');
          const save=()=>api('/api/'+kind,{method:'POST',body:JSON.stringify(payload)});
          try{await save();}catch(error){
            if(subject||!error.similarSections?.length)throw error;
            if(!await window.AppDialog.confirm('Similar sections already exist ('+error.similarSections.join(', ')+'). Register '+payload.section+' as a separate section?'))return;
            payload.confirmSimilar=true;
            await save();
          }
          if(current===sequence)await loadSchoolSetup(ctx,subject?'Subject saved.':'Section registered.');
        } catch(error) {
          message.textContent=error.isNetworkError||error.status>=500?'Save could not be confirmed. Check your settings before retrying.':error.message;
        } finally {submit.disabled=false;}
      });
      return form;
    }
    function render(){
      const head=node('div',null,'setup-head'),summary=node('div');
      const progress=node('progress');progress.max=data.steps.length;progress.value=data.done;progress.setAttribute('aria-label','Completed setup steps');
      summary.append(node('h3',data.ready?'School setup complete':'School setup'),node('p',data.done+' of '+data.steps.length+' steps complete · '+data.percent+'%'),progress);
      const toggle=button(expanded?'Collapse':data.ready?'Review setup':'Continue setup',()=>{expanded=!expanded;render();root.querySelector('.setup-head button').focus();},!expanded);
      toggle.setAttribute('aria-expanded',String(expanded));
      head.append(summary,toggle);root.replaceChildren(head);
      if(!expanded)return;
      const layout=node('div',null,'setup-layout'),list=node('nav'),body=node('div',null,'setup-detail');
      list.setAttribute('aria-label','School setup steps');
      data.steps.forEach((step,i)=>{
        const b=button((i+1)+'. '+step.title,()=>show(i));
        if(selected===i)b.setAttribute('aria-current','step');
        if(step.complete)b.append(node('span','✓','setup-tick'));
        b.setAttribute('aria-label',b.textContent+(step.complete?', complete':', incomplete'));
        list.append(b);
      });
      const step=data.steps[selected],title=node('h4',step.title);
      title.tabIndex=-1;
      body.append(node('small','Step '+(selected+1)+' of '+data.steps.length+' · '+(step.complete?'Verified':'Needs attention')),title);
      if(notice){const status=node('p',notice);status.setAttribute('role','status');body.append(status);notice='';}
      if(step.missing.length){
        const missing=node('ul');
        step.missing.forEach(item=>missing.append(node('li',item)));body.append(missing);
      }
      const link=(label,destination)=>body.append(button(label,()=>go(destination)));
      switch(selected){
        case 0:
          body.append(node('p',data.school.name+' · '+data.school.code),node('p',data.school.logo?'School logo saved.':'Default branding is in use. A custom logo is optional.'));
          if(branding)link('Edit school identity','schoolBranding');
          break;
        case 1:
          body.append(node('p','Active year · '+(data.school.year||'None')+'. Set class periods, operating days and exceptions in Bell & calendar settings.'));
          link('School years','academic');link('Bell & calendar settings','settings');break;
        case 2:
          body.append(node('p','Create departments first. Give each team a Department Head and add teachers with the Subject Teacher designation.'));
          link('Departments','departments');
          body.append(node('p',data.grades.join(' · ')),catalog('sections'));break;
        case 3:
          body.append(node('p','Add the Department Head and subject teachers. Check their roles before sharing access.'));
          link('Staff accounts','accounts');break;
        case 5:
          body.append(node('p','Verify each guardian privately before approving a link. One active link confirms setup only.'));
          link('Parent accounts','parents');break;
        case 6:
          body.append(node('p','Use your shared subject catalog and section registry. Add one at a time. An exact match to an archived section reactivates it.'));
          if(data.departments.length)body.append(catalog('subjects'));else link('Create department','departments');
          body.append(node('p','Department Heads create classes, assign teachers and resolve open assignments.'));
          link('Staffing queue','schedules');break;
        case 4:
          body.append(node('p','Add learners or import SF1, then check their grade and section in the active school year.'));
          link('Student roster','students');link('Years & enrollment','academic');break;
        case 7:
          body.append(node('p','Set learner gate rules, choose the missing scan policy and confirm school working hours for Form 48.'));
          link('Gate arrival rules','settings');link('Missing scans','policy');link('Working hours','hours');break;
        case 8:
          link('Gatekeeper accounts','accounts');
          verify('device','Confirm camera access, scan a practice badge in a test environment and check offline readiness on the gate device.');break;
        case 9:
          link('Parent accounts','parents');
          verify('notifications','Check the approval inbox. Review parent portal alerts with the school and confirm which recipients should receive updates. This review sends no messages.');break;
        case 10:{
          link('Staff accounts','accounts');
          const mfa=node('a','Manage two-step sign-in');mfa.href='/account-authenticator.html';body.append(mfa);
          verify('security','Check privileged roles, sign out unused devices and store recovery codes securely.');break;
        }
        case 11:
          body.append(node('p',data.ready?'All configuration checks passed. Test a class and a gate scan with your team before opening day.':'Select a step below to resolve each remaining issue.'));
          data.steps.slice(0,-1).forEach((step,i)=>{if(!step.complete)linkToStep(i,step.title);});
          if(!data.ready&&data.steps.slice(0,-1).every(s=>s.complete))linkToStep(6,'Review teaching assignments');
          break;
      }
      function verify(key,description){
        body.append(node('p',description),node('small','Administrator confirmation. This records a review and does not change access or device settings.'));
        const result=node('p');result.setAttribute('role','status');
        const save=button('I reviewed this step',async()=>{
          save.disabled=true;
          try{
            if(offline())throw Error('Reconnect to record this review.');
            await api('/api/admin/onboarding/verify',{method:'POST',body:JSON.stringify({step:key,confirmed:true})});
            await loadSchoolSetup(ctx,'Review recorded.');
          }catch(error){result.textContent=error.message;save.disabled=false;}
        });
        if(!step.complete)body.append(save,result);
      }
      function linkToStep(i,label){body.append(button(label,()=>show(i)));}
      const foot=node('div',null,'setup-foot');
      if(selected>0)foot.append(button('Back',()=>show(selected-1)));
      foot.append(button('Check again',refresh,selected===data.steps.length-1));
      if(selected<data.steps.length-1)foot.append(button('Next step',()=>show(selected+1),true));
      body.append(foot);layout.append(list,body);root.append(layout);
    }
    render();
  };
})();
