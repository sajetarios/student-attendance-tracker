'use strict';
/* Compact, accessible week grid and non-modal class details. */
(function () {
  const daysOfWeek=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const palettes=['violet','blue','mint','amber','pink','indigo'];
  let current=null,tooltip=null,pinned=false,hoverTimer=null,closeTimer=null,lastTrigger=null,gridController=null;
  function escape(value) {
    return String(value==null?'':value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  function hash(value) {
    let n=0; for(const char of String(value||'')) n=(n*31+char.charCodeAt(0))|0;
    return Math.abs(n)%palettes.length;
  }
  function rawClock(value) {return String(value||'—').slice(0,5);}
  function clock(value) {const m=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(rawClock(value));if(!m)return '—';const h=Number(m[1]);return (h%12||12)+':'+m[2]+(h>=12?' PM':' AM');}
  // Regular slots are display anchors only; the effective time remains authoritative.
  function slotKey(entry) {return rawClock(entry.regularStartTime||entry.startTime)+'|'+rawClock(entry.regularEndTime||entry.endTime);}
  function timeChanged(entry) {return !!entry.adjustment && !entry.cancelled && !!entry.regularStartTime && !!entry.regularEndTime && slotKey(entry)!==rawClock(entry.startTime)+'|'+rawClock(entry.endTime);}
  function adjustmentStatus(entry,today) {return entry.date<today?'Past':entry.date===today?'Active':'Upcoming';}
  function label(entry) {return entry.subjectName||entry.periodName||'Class';}
  function asLongDate(value) {
    const time=new Date(value+'T12:00:00Z');
    return Number.isNaN(time.getTime())?value:time.toLocaleDateString('en-PH',{weekday:'long',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  }
  function close(returnFocus) {
    clearTimeout(hoverTimer);clearTimeout(closeTimer);
    if(!tooltip||tooltip.hidden)return;
    tooltip.hidden=true;
    tooltip.setAttribute('aria-hidden','true');
    if(lastTrigger)lastTrigger.setAttribute('aria-expanded','false');
    if(returnFocus && lastTrigger && document.contains(lastTrigger))lastTrigger.focus({preventScroll:true});
    lastTrigger=null;current=null;pinned=false;
  }
  function ensurePanel() {
    if(tooltip)return tooltip;
    tooltip=document.createElement('div');
    tooltip.id='timetableClassDetails';
    tooltip.className='tt-detail-popover';
    tooltip.hidden=true;
    tooltip.setAttribute('role','dialog');
    tooltip.setAttribute('aria-modal','false');
    tooltip.setAttribute('aria-hidden','true');
    tooltip.setAttribute('aria-labelledby','ttDetailTitle');
    tooltip.innerHTML='<div class="tt-detail-inner"></div>';
    document.body.appendChild(tooltip);
    tooltip.addEventListener('pointerenter',()=>clearTimeout(closeTimer));
    tooltip.addEventListener('pointerleave',()=>{if(!pinned)closeTimer=setTimeout(()=>close(false),180);});
    tooltip.addEventListener('click',event=>{
      if(event.target.closest('[data-tt-close]')) {close(true);return;}
      const recurringAction=event.target.closest('[data-edit-period], [data-delete-period]');
      if(recurringAction && current) close(false);
      const action=event.target.closest('[data-tt-adjust]');
      if(action && current && current.config.onAdjust){
        const entry=current.entry, callback=current.config.onAdjust;
        close(false); callback(entry.periodId,entry.date);
      }
      const addTeacher=event.target.closest('[data-tt-add-teacher]');
      if(addTeacher && current && current.config.onAddTeacher){
        const callback=current.config.onAddTeacher;
        close(false);
        callback();
        return;
      }
      const assign=event.target.closest('[data-tt-assign]');
      if(assign && current && current.config.onAssign){
        const teacher=tooltip.querySelector('[data-tt-teacher]')?.value;
        if(!teacher){tooltip.querySelector('[data-tt-error]').textContent='Choose a teacher first.';return;}
        const config=current.config,periodId=current.entry.periodId;
        assign.disabled=true;
        Promise.resolve(config.onAssign(periodId,teacher)).then(()=>{
          close(false);
        }).catch(error=>{
          assign.disabled=false;
          if(tooltip && !tooltip.hidden)tooltip.querySelector('[data-tt-error]').textContent=error?.message||'Could not assign this class.';
        });
      }
    });
    document.addEventListener('pointerdown',e=>{
      if(!tooltip||tooltip.hidden)return;
      if(tooltip.contains(e.target)||e.target.closest('[data-tt-class]'))return;
      close(false);
    },true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape' && tooltip && !tooltip.hidden){e.preventDefault();close(true);}});
    window.addEventListener('resize',()=>close(false));
    window.addEventListener('scroll',event=>{if(!tooltip?.contains(event.target))close(false);},true);
    return tooltip;
  }
  function place(anchor) {
    const panel=ensurePanel();
    panel.style.visibility='hidden';panel.hidden=false;
    const rect=anchor.getBoundingClientRect();
    const width=Math.min(340,window.innerWidth-22);
    panel.style.width=width+'px';
    const bounds=panel.getBoundingClientRect();
    const x=Math.max(11,Math.min(window.innerWidth-width-11,rect.right+12+width<window.innerWidth?rect.right+10:rect.left-width-10));
    const y=Math.max(12,Math.min(window.innerHeight-bounds.height-12,rect.top-6));
    panel.style.left=x+'px';panel.style.top=y+'px';
    panel.style.visibility='';
  }
  function open(button,config,persist) {
    const index=Number(button.dataset.ttClass);
    const entry=config.entries[index];
    if(!entry)return;
    if(pinned && lastTrigger===button && persist){close(false);return;}
    clearTimeout(closeTimer);clearTimeout(hoverTimer);
    if(lastTrigger && lastTrigger!==button)lastTrigger.setAttribute('aria-expanded','false');
    pinned=!!persist;lastTrigger=button;current={entry,config};
    button.setAttribute('aria-expanded','true');
    const tag=entry.cancelled?'Cancelled':entry.adjustment?(entry.adjustment.type==='SUBSTITUTE'?'Teacher cover':entry.adjustment.type==='REPLACE'?'Subject replacement':adjustmentStatus(entry,config.today)+' temporary adjustment'):'Regular class';
    const items=[
      ['Teacher',entry.cancelled?'No class today':entry.assignedTeacherName||'Not assigned'],
      ['Class',String(entry.gradeLevel||'—')+' · '+String(entry.section||'All sections')],
      [timeChanged(entry)?'Adjusted time':'Time',clock(entry.startTime)+'–'+clock(entry.endTime)],
      ...(timeChanged(entry)?[['Regular time',clock(entry.regularStartTime)+'–'+clock(entry.regularEndTime)]]:[]),
      ['Room',entry.classroom||'Not set'],
      ['Weekdays',(entry.weekdays||[]).map(day=>daysOfWeek[Number(day)]?.slice(0,3)).filter(Boolean).join(', ')||daysOfWeek[entry.dayIndex]],
      ['Schedule block',entry.periodName||'Not specified'],
      ['Date',asLongDate(entry.date)]
    ];
    const catLabel=entry.subjectCategory==='LEARNING_INTERVENTION'?'Learning Intervention':entry.subjectCategory==='GUIDANCE_PROGRAM'?'Guidance Program':'';
    if(catLabel) items.splice(1,0,['Classification',catLabel]);
    if(entry.teacherScheduleView) {
      // Ownership can overlap: a teacher may teach a subject in their own
      // advisory section. Never let the period type override either role.
      const labels=Array.isArray(entry.relationshipLabels)?entry.relationshipLabels
        .filter(value=>value!=='Advisory / Homeroom activity'):[];
      if(entry.temporaryCover) labels.unshift('Temporary cover');
      items.splice(catLabel?3:2,0,
        ['Your role',labels.join(' + ')||'Assigned teaching timetable'],
        ['Period type',entry.isAdvisoryActivity?'Advisory / Homeroom':'Regular subject period']);
    }
    const detailIcons={Teacher:'user',Class:'users',Classification:'book','Your role':'book','Period type':'calendar',Time:'clock','Adjusted time':'clock','Regular time':'clock',Room:'pin',Weekdays:'calendar','Schedule block':'book',Date:'calendar'};
    const rows=items.map(item=>'<div class="tt-detail-row"><dt><span data-ui-icon="'+detailIcons[item[0]]+'"></span>'+escape(item[0])+'</dt><dd>'+escape(item[1])+'</dd></div>').join('');
    const extra=entry.adjustment ? '<div class="tt-detail-change"><strong>'+escape(tag)+'</strong><span>'+
      escape((entry.adjustment.reason||'').replaceAll('_',' '))+
      (entry.adjustment.notes?' · '+escape(entry.adjustment.notes):'')+'</span></div>' : '';
    const management=entry.canEdit ?
      '<div class="tt-recurring-actions">'+
      '<button type="button" class="tt-detail-action" data-edit-period="'+escape(entry.periodId)+'">Edit regular</button>'+
      (entry.date>=config.today ? '<button type="button" class="tt-detail-action" data-tt-adjust>Change this date</button>' : '')+
      '<button type="button" class="tt-detail-action tt-action-danger" data-delete-period="'+escape(entry.periodId)+'">Delete</button></div>' : '';
    const assignChoices=!entry.assignedTeacherName && !entry.cancelled && entry.canEdit
      ? (entry.eligibleTeachers?.length
        ? '<div class="tt-quick-assign"><label for="ttQuickTeacher">Assign teacher</label><select id="ttQuickTeacher" data-tt-teacher><option value="">Choose Subject Teacher</option>'+
          entry.eligibleTeachers.map(t=>'<option value="'+escape(t.userId)+'">'+escape(t.displayName)+'</option>').join('')+
          '</select><button type="button" data-tt-assign class="tt-detail-action">Assign</button></div>'
        : '<div class="tt-quick-assign"><p>No active Subject Teachers are available in this department.</p>'+
          (config.onAddTeacher?'<button type="button" data-tt-add-teacher class="tt-detail-action">＋ Add Subject Teacher</button>':'')+'</div>')
      : '';
    ensurePanel().querySelector('.tt-detail-inner').innerHTML=
      '<header class="tt-detail-header"><span class="tt-detail-title-icon" data-ui-icon="book"></span><div><h3 id="ttDetailTitle">'+escape(label(entry))+
      '</h3><span class="tt-detail-kind">'+escape(catLabel?catLabel+' · '+tag:tag)+'</span></div><button type="button" data-tt-close class="tt-detail-close" aria-label="Close class details">×</button></header>'+
      '<dl class="tt-detail-list">'+rows+'</dl>'+extra+assignChoices+
      '<div class="tt-detail-footer"><span class="tt-detail-tip">Saved timetable details</span>'+management+'</div>'+
      '<p data-tt-error class="tt-detail-error" role="status"></p>';
    tooltip.setAttribute('aria-hidden','false');place(button);
    if(persist)tooltip.querySelector('[data-tt-close]')?.focus({preventScroll:true});
  }
  function render(config) {
    const host=config.host;
    if(!host)return;
    close(false);
    if(gridController)gridController.abort();
    gridController=new AbortController();
    const entries=config.entries||[],days=config.days||[],weekdayDates=config.weekdayDates||{};
    const keys=[...new Set(entries.map(slotKey))].sort((a,b)=>{
      const [s1,e1]=a.split('|'),[s2,e2]=b.split('|');
      return s1.localeCompare(s2)||e1.localeCompare(e2);
    });
    if(!keys.length) {
      host.innerHTML='<div class="tt-empty"><strong>No classes for the selected week.</strong><span>Try another section or choose a different week.</span></div>';
      return;
    }
    const indexed=new Map();entries.forEach((e,i)=>{
      const id=e.dayIndex+'|'+slotKey(e);
      if(!indexed.has(id))indexed.set(id,[]);
      indexed.get(id).push({...e,index:i});
    });
    const isToday=day=>!!config.today&&weekdayDates[day]===config.today;
    const heading=days.map(day=>'<th scope="col"'+(isToday(day)?' class="tt-today" aria-current="date"':'')+'><span>'+escape(daysOfWeek[day].slice(0,3))+'</span><small>'+escape((weekdayDates[day]||'').slice(5))+(isToday(day)?' · Today':'')+'</small></th>').join('');
    const rows=keys.map(key=>{
      const [start,end]=key.split('|');
      return '<tr><th scope="row" class="tt-time"><strong>'+escape(clock(start))+'</strong><span>'+escape(clock(end))+'</span></th>'+days.map(day=>{
        const matches=indexed.get(day+'|'+key)||[];
        return '<td class="tt-class-cell'+(isToday(day)?' tt-today-cell':'')+'">'+(matches.length?matches.map(e=>{
          const kind=e.cancelled?'cancelled':e.adjustment?'adjusted':
            e.teacherScheduleView?(e.isMySubjectClass&&e.isMyAdvisorySection?'teacher-both':
              e.isMyAdvisorySection?'my-advisory':e.isMySubjectClass?'teacher-class':'teacher-related'):
            palettes[hash(e.subjectName||e.periodName)];
          const subject=label(e);
          const section=String(e.gradeLevel||'—')+' · '+String(e.section||'All sections');
          const catPill=e.subjectCategory==='LEARNING_INTERVENTION'
            ?'<span class="subject-category-pill" data-category="LEARNING_INTERVENTION">Learning Intervention</span>'
            :e.subjectCategory==='GUIDANCE_PROGRAM'
            ?'<span class="subject-category-pill" data-category="GUIDANCE_PROGRAM">Guidance Program</span>':'';
          const roles=e.teacherScheduleView?[
            e.isMySubjectClass?['My subject class','subject']:null,
            e.isMyAdvisorySection?['My advisory section','advisory']:null
          ].filter(Boolean):[];
          // Keep the full independent roles in the accessible label and detail
          // popover, but only a single caption on each visual timetable card.
          const caption=e.temporaryCover?'Temporary cover':e.isMySubjectClass&&e.isMyAdvisorySection?'My advisory class':
            e.isMySubjectClass?'My subject class':
            e.isMyAdvisorySection?'My advisory section':'Assigned class';
          const roleMarkup=e.teacherScheduleView
            ?'<span class="tt-subject-relation tt-compact-relation">'+escape(caption)+'</span>':'';
          const accessibleRoles=roles.map(role=>role[0]).join(' · ');
          return '<button type="button" class="tt-subject tt-tone-'+kind+'" data-tt-class="'+e.index+
            '" aria-haspopup="dialog" aria-expanded="false" aria-label="'+escape(subject+
            (e.subjectCategory==='LEARNING_INTERVENTION'?' (Learning Intervention)':e.subjectCategory==='GUIDANCE_PROGRAM'?' (Guidance Program)':'')+
            ' · '+section+(accessibleRoles?' · '+accessibleRoles:'')+(e.isAdvisoryActivity?' · Advisory or Homeroom period':'')+
            ' · '+clock(e.startTime)+' to '+clock(e.endTime)+' · '+(e.assignedTeacherName||'Unassigned'))+'">'+
            '<span class="tt-subject-name">'+escape(subject)+'</span>'+
            catPill+
            '<span class="tt-subject-section">'+escape(section)+'</span>'+
            roleMarkup+
            (e.adjustment?'<span class="tt-adjustment-caption">'+escape(adjustmentStatus(e,config.today)+' change')+'</span>':'')+
            (timeChanged(e)?'<span class="tt-adjustment-time">'+escape(clock(e.startTime)+'–'+clock(e.endTime))+'</span>':'')+'</button>';
        }).join(''):'<span class="tt-no-class" aria-label="No class">—</span>')+'</td>';
      }).join('')+'</tr>';
    }).join('');
    host.classList.add('tt-grid-host');
    host.innerHTML='<div class="tt-grid-scroll" role="region" aria-label="Weekly timetable, scroll horizontally" tabindex="0"><table class="tt-grid" style="--tt-day-count:'+days.length+'" aria-label="Weekly class timetable"><thead><tr><th scope="col" class="tt-time-heading">Regular time</th>'+heading+
      '</tr></thead><tbody>'+rows+'</tbody></table></div>'+
      '<div class="tt-grid-legend">'+(entries.some(e=>e.teacherScheduleView) ?
      '<span><i class="tt-legend-both"></i>My advisory class (also teaches)</span><span><i class="tt-legend-teaching"></i>My subject class</span><span><i class="tt-legend-advisory"></i>Advisory section only</span>' :
      '<span><i class="tt-legend-class"></i>Regular class</span>')+
      '<span><i class="tt-legend-adjusted"></i>Date-specific change (card shows actual time)</span><span><i class="tt-legend-cancelled"></i>Cancelled</span>'+
      '<span class="tt-grid-hint">Tap or click a subject for details and authorized actions</span></div>';
    // Bind once per render; clearing the board also clears previous handlers.
    host.addEventListener('click',e=>{
      const button=e.target.closest('[data-tt-class]');
      if(button&&host.contains(button)){
        if(longPressTriggered && button===longPressButton){longPressTriggered=false;return;}
        open(button,config,true);
      }
    },{signal:gridController.signal});
    // A long press is an optional touch shortcut, never the only way to access actions.
    let longPressTimer=null,longPressButton=null,longPressTriggered=false;
    const stopPress=()=>{if(longPressTimer!==null)clearTimeout(longPressTimer);longPressTimer=null;};
    host.addEventListener('pointerdown',e=>{
      const button=e.target.closest('[data-tt-class]');
      if(!button||!host.contains(button)||e.pointerType==='mouse')return;
      longPressButton=button;longPressTriggered=false;stopPress();
      longPressTimer=setTimeout(()=>{longPressTimer=null;longPressTriggered=true;open(button,config,true);},550);
    },{signal:gridController.signal});
    host.addEventListener('pointerup',stopPress,{signal:gridController.signal});
    host.addEventListener('pointercancel',stopPress,{signal:gridController.signal});
    host.addEventListener('pointermove',e=>{if(e.buttons)stopPress();},{signal:gridController.signal});
    host.addEventListener('pointerover',e=>{
      if(!window.matchMedia('(hover:hover) and (pointer:fine)').matches)return;
      const button=e.target.closest('[data-tt-class]');
      if(!button||!host.contains(button)||pinned)return;
      clearTimeout(hoverTimer);clearTimeout(closeTimer);
      hoverTimer=setTimeout(()=>open(button,config,false),320);
    },{signal:gridController.signal});
    host.addEventListener('pointerout',e=>{
      if(!e.target.closest('[data-tt-class]')||pinned)return;
      clearTimeout(hoverTimer);
      closeTimer=setTimeout(()=>close(false),220);
    },{signal:gridController.signal});
    host.addEventListener('focusin',e=>{
      const button=e.target.closest('[data-tt-class]');
      if(button && !pinned)open(button,config,false);
    },{signal:gridController.signal});
  }
  window.TimetableGrid={render,close};
})();
