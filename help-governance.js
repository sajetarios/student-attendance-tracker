'use strict';
// Release-bound, read-only help catalog. Source changes are review candidates,
// not AI-generated instructions. No school, learner, or attendance data is read.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const catalog=require('./public/attendigo-help-topics');
const baseline=require('./help-reviewed-manifest.json');
const {scopedSource,toolkitMethod}=require('./help-feature-contracts');
const COMMON=["public/attendigo-help-topics.js","public/portal.html","public/portal.js","role-permissions.js","auth-middleware.js","public/attendigo-unified-navigation.js"];
const DEPENDENCIES={
  "class-attendance": [
    "public/manual-folio.js"
  ],
  "gate-scan": [
    "staff-gate-dtr-routes.js"
  ],
  "gatekeeper-scan": [
    "staff-gate-dtr-routes.js"
  ],
  "dtr": [
    "staff-gate-dtr-routes.js",
    "public/form48-report.js"
  ],
  "form48-admin": [
    "staff-gate-dtr-routes.js",
    "public/form48-bulk-ui.js",
    "public/form48-report.js"
  ],
  "official-business": [
    "public/staff-ob-ui.js"
  ],
  "leave": [
    "public/staff-leave-ui.js"
  ],
  "leave-approvals": [
    "public/staff-leave-ui.js",
    "public/leave-approval-inbox.js"
  ],
  "leave-credits": [
    "public/staff-leave-ui.js"
  ],
  "sf1-import": [
    "sf1-import-routes.js", "help-feature-contracts.js", "public/workspace-policy.js"
  ],
  "section": [
    "sf1-import-routes.js"
  ],
  "monitor-class-registers": ["class-qr-routes.js", "public/class-qr-monitor.js", "public/workspace-policy.js"],
  "collect-sf2": ["sf2-routes.js", "public/workspace-policy.js"],
  "sf2": [
    "sf2-routes.js"
  ],
  "schedule": [
    "public/schedule-workspace-ui.js"
  ],
  "schedule-create": [
    "public/schedule-workspace-ui.js"
  ],
  "teacher-assignment": [
    "public/schedule-workspace-ui.js"
  ],
  "student-account": [
    "public/student-portal-accounts.js"
  ],
  "guardian": [
    "public/guardian-ui.js"
  ],
  "password": [
    "public/session-guard.js"
  ],
  "navigation": [],
  "technical": [
    "public/offline-lifecycle.js"
  ],
  "school-settings": [
    "public/schedule-workspace-ui.js"
  ],
  "classroom-toolkit": [
    "public/classroom-toolkit.js",
    "public/classroom-live-activities.js"
  ],
  "classroom-timer": [
    "public/classroom-toolkit.js"
  ],
  "classroom-groups": [
    "public/classroom-toolkit.js",
    "public/classroom-live-activities.js"
  ],
  "classroom-picker": [
    "public/classroom-toolkit.js",
    "public/classroom-live-activities.js"
  ],
  "lunch-qr-presenter": [
    "public/staff-lunch-ui.js",
    "staff-lunch-routes.js"
  ],
  "lunch-self": [
    "public/staff-lunch-ui.js",
    "staff-lunch-routes.js",
    "staff-lunch-presenter-self.js"
  ]
};
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
function readSource(file){try{return fs.readFileSync(path.join(__dirname,file));}catch{return null;}}
function blobHash(data){return data?crypto.createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex'):null;}
const workspacePages={PRINCIPAL:'principal.html',PARENT:'parent-portal.html',STUDENT:'student-portal.html'};
function describeWorkspace(topic,{workspaceSources,workspaceEngine}){
 const role=topic.roles[0];
 const page=workspaceSources.get(workspacePages[role]||'portal.html');
 const steps=catalog.tourPlan(topic.id,role);
 const anchors=steps.map(step=>{
  const id=step.nav||/^#([a-zA-Z0-9_-]+)$/.exec(step.selector)?.[1];
  if(!id||!/^[a-zA-Z0-9_-]+$/.test(id))return null;
  const matches=page.match(new RegExp('<[^<>]+\\bid="'+id+'"[^<>]*>','g'));
  return matches?.length===1?matches[0]:null;
 });
 const valid=topic.roles.length===1&&steps.length>1&&anchors.every(Boolean)&&workspaceEngine.every(([,sha])=>sha);
 const fingerprint=hash(JSON.stringify([topic,steps,anchors,workspaceEngine]));
 const reviewed=valid&&baseline.workspaceReviews?.[topic.id]===fingerprint;
 return {...topic,fingerprint,valid,reviewed,changed:reviewed?[]:['workspace-contract']};
}
function anchorsValid(topic,{html,leave,toolkit}){
 if(topic.nav&&!html.includes('id="'+topic.nav+'"')&&!leave.includes("id='"+topic.nav+"'"))return false;
 for(const role of topic.roles)for(const step of catalog.tourPlan(topic.id,role)){
  if(!step.selector)continue;
  const simple=/^#([a-zA-Z0-9_-]+)$/.exec(step.selector);
  if(simple){if(!html.includes('id="'+simple[1]+'"'))return false;continue;}
  const card=/^#classroomToolkit \.ctk-card-main\[data-tool="([a-z-]+)"\]$/.exec(step.selector);
  if(!card||!toolkit.includes("id: '"+card[1]+"'")||!toolkit.includes('ctk-card-main'))return false;
 }
 return true;
}

const toolkitFile='public/classroom-toolkit.js';
const toolkitClassSelector='#classroomToolkit [data-field="class"]';
const toolkitClass=[toolkitFile,'data-field="class" data-focus="class"'];
const toolkitCard=tool=>[toolkitFile,`{ id: '${tool}',`];
const WORKFLOW_CONTRACTS={
  'password': {
    files: ['public/portal.js','account-routes.js','public/portal-login.js','school-admin-recovery-routes.js'], dynamic: {}
  },
  'technical': {
    files: ['public/attendance-sync-center.js','public/offline-lifecycle.js','public/offline-attendance.js','public/offline-authorization-store.js','offline-sync-routes.js'],
    dynamic: {
      attendanceSyncDialog: 'public/attendance-sync-center.js',
      ascClose: 'public/attendance-sync-center.js',
      ascNetwork: 'public/attendance-sync-center.js',
      ascRefresh: 'public/attendance-sync-center.js',
      ascQueueList: 'public/attendance-sync-center.js',
      ascSyncNow: 'public/attendance-sync-center.js'
    }
  },
  'classroom-toolkit': {
    files: [toolkitFile], dynamic: {},
    selectors: {
      '#classroomToolkit .ctk-catalogue': [toolkitFile,'<section class="ctk-catalogue" aria-label="Classroom tools">'],
      [toolkitClassSelector]: toolkitClass
    }
  },
  'classroom-timer': {
    files: [toolkitFile], dynamic: {},
    selectors: {
      '#classroomToolkit .ctk-card-main[data-tool="timer"]': toolkitCard('timer'),
      '#classroomToolkit .ctk-timer-panel [aria-label="Timer type"]': [toolkitFile,'<div class="ctk-segmented" aria-label="Timer type">','timerMarkup'],
      '#classroomToolkit .ctk-timer-panel [data-action="timer-start"]': [toolkitFile,"timer.finished ? 'Restart' : 'Start', 'timer-start'"]
    }
  },
  'classroom-groups': {
    files: [toolkitFile,'public/classroom-live-activities.js','classroom-activity-routes.js'], dynamic: {},
    selectors: {
      '#classroomToolkit .ctk-card-main[data-tool="groups"]': toolkitCard('groups'),
      [toolkitClassSelector]: toolkitClass,
      '#classroomToolkit .ctk-workspace [data-field="group-mode"]': [toolkitFile,'data-field="group-mode" data-focus="group-mode"><option','groupsMarkup'],
      '#classroomToolkit .ctk-workspace [data-action="groups-make"]': [toolkitFile,"'Make groups  ↻', 'groups-make'",'groupsMarkup']
    }
  },
  'classroom-picker': {
    files: [toolkitFile,'public/classroom-live-activities.js','classroom-activity-routes.js'], dynamic: {},
    selectors: {
      '#classroomToolkit .ctk-card-main[data-tool="picker"]': toolkitCard('picker'),
      [toolkitClassSelector]: toolkitClass,
      '#classroomToolkit .ctk-workspace [data-action="picker-pick"]': [toolkitFile,"'Pick a name  ↻', 'picker-pick', { className: 'ctk-primary', disabled: !remaining.length || picker.busy || this.state.loading"],
      '#classroomToolkit .ctk-workspace [data-action="picker-reset"]': [toolkitFile,"'Start a new round', 'picker-reset'",'pickerMarkup']
    }
  },
  'section': {
    files: ['public/portal.js', 'student-management-routes.js'],
    dynamic: {}
  },
  'schedule': {
    files: ['public/schedule-workspace-ui.js', 'public/timetable-grid.js', 'server.js'],
    dynamic: {}
  },
  'teacher-assignment': {
    files: ['public/schedule-workspace-ui.js', 'server.js'],
    dynamic: {
      scheduleAssignmentShortcut: 'public/schedule-workspace-ui.js',
      teacherAssignmentOverlay: 'public/schedule-workspace-ui.js',
      teacherAssignmentClose: 'public/schedule-workspace-ui.js',
      teacherAssignmentClasses: 'public/schedule-workspace-ui.js',
      teacherAssignmentTeacher: 'public/schedule-workspace-ui.js',
      teacherAssignmentSave: 'public/schedule-workspace-ui.js'
    }
  },
  'guardian': {
    files: ['public/guardian-ui.js', 'guardian-routes.js'],
    dynamic: {
      guardianStudentDialog: 'public/guardian-ui.js',
      guardianDialogClose: 'public/guardian-ui.js',
      guardianContacts: 'public/guardian-ui.js',
      guardianRequestTab: 'public/guardian-ui.js',
      guardianChangeForm: 'public/guardian-ui.js'
    }
  },
  'leave-credits': {
    files: ['public/staff-leave-ui.js', 'staff-leave-routes.js'],
    dynamic: {
      staffLeaveNav: 'public/staff-leave-ui.js',
      staffLeaveDialog: 'public/staff-leave-ui.js',
      leaveClose: 'public/staff-leave-ui.js',
      leaveBody: 'public/staff-leave-ui.js'
    }
  },
  'form48-admin': {
    files: ['public/form48-report.js', 'public/form48-bulk-ui.js', 'staff-gate-dtr-routes.js', 'form48-review-routes.js'],
    dynamic: {}
  },
  'student-account': {
    files: ['public/student-portal-accounts.js', 'student-portal-account-routes.js', 'public/portal.js'],
    dynamic: {adminStudentAccountsLink: 'public/portal.js'}
  },
  'official-business': {
    files: ['public/staff-ob-ui.js', 'staff-ob-routes.js', 'public/locator-slip-ui.js', 'public/portal.js'],
    dynamic: {obNew: 'public/staff-ob-ui.js', obForm: 'public/staff-ob-ui.js', obList: 'public/staff-ob-ui.js'}
  },
  'school-admin-personal-ob': {
    files: ['public/staff-ob-ui.js', 'staff-ob-routes.js', 'public/portal.js'],
    dynamic: {obNew: 'public/staff-ob-ui.js', obForm: 'public/staff-ob-ui.js', obList: 'public/staff-ob-ui.js'}
  },
  'platform-reliability': {
    files: ['public/portal.js', 'public/platform-reliability.js', 'system-reliability.js', 'public/platform-resources.js', 'resource-management.js', 'resource-providers.js', 'resource-usage.js'],
    dynamic: {
      platformReliabilityNav: 'public/portal.js',
      platformReliabilityFiltersToggle: 'public/platform-reliability.js'
    }
  },
  'platform-schools': {
    files: ['public/portal.js', 'platform-routes.js'],
    dynamic: {platformSchoolsNav: 'public/portal.js'}
  },
  'school-settings': {
    files: ['public/schedule-workspace-ui.js', 'public/portal.js', 'flexible-schedule-routes.js'],
    dynamic: {scheduleSettingsTab: 'public/schedule-workspace-ui.js'}
  },
  'school-admin-staffing': {
    files: ['public/schedule-workspace-ui.js', 'public/portal.js', 'public/app-dialog.js', 'class-qr-routes.js', 'server.js'],
    dynamic: {}
  },
  'schedule-create': {
    files: ['public/schedule-workspace-ui.js', 'public/portal.js', 'server.js'],
    dynamic: {}
  },
  "class-attendance": {
    "files": [
      "public/manual-folio.js",
      "manual-attendance-routes.js",
      "class-finalization-routes.js",
      "class-qr-routes.js",
      "offline-sync-routes.js"
    ],
    "dynamic": {}
  },
  "monitor-class-registers": {
    "files": [
      "class-qr-routes.js",
      "public/class-qr-monitor.js"
    ],
    "dynamic": {}
  },
  "gatekeeper-scan": {
    "files": [
      "public/portal.js",
      "public/gate-offline.js",
      "public/gate-offline.html",
      "public/offline-authorization-store.js",
      "public/offline-attendance.js",
      "staff-gate-dtr-routes.js",
      "gate-offline-routes.js",
      "offline-sync-routes.js"
    ],
    "dynamic": {}
  },
  "principal-leave-decision": {
    "files": [
      "public/principal-dashboard.js",
      "public/leave-approval-inbox.js",
      "staff-leave-routes.js",
      "staff-leave-inbox-routes.js",
      "staff-leave-policy.js"
    ],
    "dynamic": {}
  },
  "principal-ob-decision": {
    "files": [
      "public/principal-dashboard.js",
      "staff-ob-routes.js",
      "principal-class-impact-routes.js",
      "public/locator-slip-ui.js"
    ],
    "dynamic": {}
  },
  "teacher-ecr-assessments": {
    "files": [
      "public/jhs-ecr-ui.js",
      "jhs-ecr.js",
      "public/jhs-grade-policy.js",
      "public/subject-classification.js",
      "offline-receipt.js"
    ],
    "dynamic": {
      "ecrGuideClass": "public/jhs-ecr-ui.js",
      "ecrGuideTerm": "public/jhs-ecr-ui.js",
      "ecrGuideAssessmentTab": "public/jhs-ecr-ui.js",
      "ecrGuideAddWritten": "public/jhs-ecr-ui.js",
      "ecrGuideSaveAssessment": "public/jhs-ecr-ui.js",
      "ecrGuideGradeSheetTab": "public/jhs-ecr-ui.js",
      "ecrGuideTermGradesTab": "public/jhs-ecr-ui.js",
      "ecrGuideSubmit": "public/jhs-ecr-ui.js"
    }
  },
  "dh-grading-rules": {
    "files": [
      "public/jhs-ecr-ui.js",
      "jhs-ecr.js",
      "public/jhs-grade-policy.js"
    ],
    "dynamic": {
      "ecrGuideClass": "public/jhs-ecr-ui.js",
      "ecrGuideTerm": "public/jhs-ecr-ui.js",
      "ecrGuideRuleChoice": "public/jhs-ecr-ui.js",
      "ecrGuideApplyRule": "public/jhs-ecr-ui.js"
    }
  },
  "teacher-sf9-report": {
    "files": [
      "public/jhs-ecr-ui.js",
      "sf9-report.js",
      "sf9-tuvera.js",
      "jhs-ecr.js",
      "public/jhs-grade-policy.js"
    ],
    "dynamic": {
      "sf9GuideClass": "public/jhs-ecr-ui.js",
      "sf9GuideLearner": "public/jhs-ecr-ui.js",
      "sf9GuideActions": "public/jhs-ecr-ui.js",
      "sf9GuideSharing": "public/jhs-ecr-ui.js"
    }
  },
  "dtr": {
    "files": [
      "staff-gate-dtr-routes.js",
      "public/form48-report.js",
      "public/portal.js"
    ],
    "dynamic": {}
  },
  "gate-scan": {
    "files": [
      "staff-gate-dtr-routes.js",
      "public/portal.js"
    ],
    "dynamic": {}
  },
  "sf2": {
    "files": [
      "sf2-routes.js",
      "public/portal.js"
    ],
    "dynamic": {}
  },
  "collect-sf2": {
    "files": [
      "sf2-routes.js",
      "public/portal.js"
    ],
    "dynamic": {}
  },
  "lunch-qr-presenter": {
    "files": [
      "public/staff-lunch-ui.js",
      "staff-lunch-routes.js",
      "staff-lunch-hybrid.js",
      "staff-lunch-presenter-self.js"
    ],
    "dynamic": {}
  },
  "lunch-self": {
    "files": [
      "public/staff-lunch-ui.js",
      "staff-lunch-routes.js",
      "staff-lunch-hybrid.js",
      "staff-lunch-presenter-self.js"
    ],
    "dynamic": {}
  },
  "lunch-qr-scan": {
    "files": [
      "public/staff-lunch-ui.js",
      "public/staff-lunch-checkin.js",
      "public/staff-lunch-checkin.html",
      "public/offline-authorization-store.js",
      "public/offline-attendance.js",
      "staff-lunch-routes.js",
      "staff-lunch-hybrid.js",
      "staff-lunch-redemption.js",
      "staff-lunch-offline.js"
    ],
    "dynamic": {}
  },
  "student-qr-confirm": {
    "files": [
      "public/student-portal.js",
      "public/student-qr-scanner.js",
      "public/student-qr-offline.js",
      "public/student-qr-offline-page.js",
      "public/class-qr-checkin.html",
      "public/offline-qr-client.js",
      "public/offline-authorization-store.js",
      "public/offline-attendance.js",
      "class-qr-routes.js",
      "offline-sync-routes.js"
    ],
    "dynamic": {}
  },
  "parent-grade-acknowledgement": {
    "files": [
      "public/parent-portal.js",
      "public/parent-grade-review.js",
      "sf9-report.js",
      "parent-routes.js"
    ],
    "dynamic": {}
  },
  "leave": {
    "files": [
      "public/staff-leave-ui.js",
      "public/leave-approval-inbox.js",
      "staff-leave-routes.js",
      "staff-leave-inbox-routes.js",
      "staff-leave-policy.js"
    ],
    "dynamic": {
      "staffLeaveNav": "public/staff-leave-ui.js",
      "staffLeaveDialog": "public/staff-leave-ui.js",
      "leaveClose": "public/staff-leave-ui.js",
      "leaveBody": "public/staff-leave-ui.js"
    }
  },
  "leave-approvals": {
    "files": [
      "public/staff-leave-ui.js",
      "public/leave-approval-inbox.js",
      "staff-leave-routes.js",
      "staff-leave-inbox-routes.js",
      "staff-leave-policy.js"
    ],
    "dynamic": {
      "staffLeaveReviewNav": "public/staff-leave-ui.js",
      "staffLeaveDialog": "public/staff-leave-ui.js",
      "leaveClose": "public/staff-leave-ui.js",
      "leaveBody": "public/staff-leave-ui.js"
    }
  },
  "admin-leave-records": {
    "files": [
      "public/staff-leave-ui.js",
      "public/leave-approval-inbox.js",
      "staff-leave-routes.js",
      "staff-leave-inbox-routes.js",
      "staff-leave-policy.js"
    ],
    "dynamic": {
      "staffLeaveNav": "public/staff-leave-ui.js",
      "staffLeaveDialog": "public/staff-leave-ui.js",
      "leaveClose": "public/staff-leave-ui.js",
      "leaveBody": "public/staff-leave-ui.js"
    }
  }
};
const workflowCommon=["public/workspace-policy.js","public/attendigo-unified-navigation.js"];
function workflowAnchor(page,id,contract){
 const selector=contract.selectors?.[id];
 if(selector){
  const [file,marker,method]=selector;
  const source=String(readSource(file)||'');
  const scope=method?toolkitMethod(source,method):source;
  return contract.files.includes(file)&&scope?.split(marker).length===2?selector:null;
 }
 if(!/^[a-zA-Z0-9_-]+$/.test(id))return null;
 const tags=source=>[...source.matchAll(new RegExp('<[^<>]+\\bid="'+id+'"[^<>]*>','g'))].map(m=>m[0]);
 const direct=tags(page);
 if(direct.length)return direct.length===1?['page',direct[0]]:null;
 const file=contract.dynamic[id];
 if(!file||!contract.files.includes(file))return null;
 const source=String(readSource(file)||'');
 const dynamic=[...tags(source),...source.split('\n').filter(line=>new RegExp('\\.id\\s*=\\s*[\'"]'+id+'[\'"]').test(line)).map(line=>line.trim())];
 return dynamic.length===1?[file,dynamic[0]]:null;
}
function describeWorkflow(topic,{workspaceSources,workspaceEngine}){
 const contract=WORKFLOW_CONTRACTS[topic.id]||{files:[],dynamic:{}};
 const files=[...new Set([...workflowCommon,...contract.files])].sort();
 const digests=files.map(file=>{
  const source=readSource(file);
  const scoped=scopedSource(topic.id,file,source?.toString('utf8'));
  return [file,scoped==null?null:blobHash(Buffer.from(scoped,'utf8'))];
 });
 const plans=topic.roles.map(role=>[role,catalog.tourPlan(topic.id,role)]);
 const pages=new Set(topic.roles.map(role=>workspacePages[role]||'portal.html'));
 const page=workspaceSources.get([...pages][0])||'';
 const ids=[...new Set([...plans.flatMap(([,steps])=>steps.map(step=>step.nav||/^#([a-zA-Z0-9_-]+)$/.exec(step.selector)?.[1]||step.selector)),...[topic.dialog,topic.dialogClose,topic.followView&&topic.followView+'View'].filter(Boolean)])];
 const anchors=ids.map(id=>[id,id?workflowAnchor(page,id,contract):null]);
 const evidence=[topic,plans,anchors,digests,workspaceEngine];
 const valid=Boolean(contract.files.length&&pages.size===1&&topic.roles.length&&plans.every(([,steps])=>steps.length>1)&&anchors.every(([,anchor])=>anchor)&&digests.every(([,sha])=>sha)&&workspaceEngine.every(([,sha])=>sha));
 const fingerprint=hash(JSON.stringify(evidence));
 const reviewed=valid&&JSON.stringify(baseline.workflowReviews?.[topic.id])===JSON.stringify(evidence);
 return {...topic,fingerprint,valid,reviewed,changed:reviewed?[]:['workflow-contract']};
}

function describeTopic(topic,context){
 if(topic.workflow)return describeWorkflow(topic,context);
 if(topic.workspace)return describeWorkspace(topic,context);
 const deps=DEPENDENCIES[topic.id];
 const files=[...new Set([...COMMON,...(deps||[])])].sort();
 const reviewFiles=baseline.scopedTopics?.[topic.id]?.files||baseline.files;
 const digests=files.map(file=>{const source=context.sources.get(file);const scoped=scopedSource(topic.id,file,source?.toString('utf8'));return [file,scoped==null?null:blobHash(Buffer.from(scoped,'utf8'))];});
 const valid=Boolean(deps&&digests.every(([,sha])=>sha)&&anchorsValid(topic,context));
 const fingerprint=hash(JSON.stringify([topic,digests]));
 const changed=digests.filter(([file,sha])=>!sha||reviewFiles[file]!==sha).map(([file])=>file);
 return {id:topic.id,title:topic.title,roles:topic.roles,nav:topic.nav,steps:topic.steps,note:topic.note,fingerprint,valid,changed,reviewed:valid&&baseline.topics.includes(topic.id)&&changed.length===0};
}
let helpInventory;
function getHelpInventory(){
 if(helpInventory)return helpInventory;
 // Verify shipped guide sources on first use and reuse the result for this release process.
 const sources=new Map([...new Set([...COMMON,...Object.values(DEPENDENCIES).flat()])].map(file=>[file,readSource(file)]));
 const html=String(sources.get('public/portal.html')||'');
 const context={
  sources,html,
  leave:String(sources.get('public/staff-leave-ui.js')||''),
  toolkit:String(sources.get('public/classroom-toolkit.js')||''),
  workspaceSources:new Map(['portal.html',...Object.values(workspacePages)].map(file=>[file,String(readSource('public/'+file)||'')])),
  workspaceEngine:['public/attendigo-help-guide.js','help-ai-routes.js','auth-middleware.js','role-permissions.js']
   .map(file=>[file,blobHash(readSource(file))])
 };
 const inventory=catalog.topics.map(topic=>describeTopic(topic,context));
 const knownNav=new Set(inventory.map(t=>t.nav).filter(Boolean));
 const candidateMenus=[...html.matchAll(/<a\b[^>]*\bid="([a-zA-Z0-9_-]+Nav)"[^>]*\bdata-view="([^"]+)"[^>]*>/g)]
  .filter(m=>!knownNav.has(m[1])).map(m=>({id:m[1],view:m[2]}));
 helpInventory={inventory,candidateMenus};
 return helpInventory;
}
const defaultPolicy=()=>({mode:'hybrid',aiEnabled:true,provider:'cloudflare',model:'',dailyLimit:100,retired:{},approved:{}});
function statusFor(topic,policy){
 if(policy.retired[topic.id])return 'retired';
 if(!topic.valid)return 'invalid';
 if(policy.approved[topic.id]===topic.fingerprint)return 'active';
 if(policy.mode==='manual')return 'review';
 return topic.reviewed?'active':'review';
}
function snapshot(policy){
 const {inventory,candidateMenus}=getHelpInventory();
 const topics=inventory.map(t=>({...t,status:statusFor(t,policy)}));
 return {revision:catalog.revision,topics,candidateMenus,archived:baseline.topics.filter(id=>!inventory.some(t=>t.id===id))};
}
function validateSettings(body){
 if(!['hybrid','manual','automatic'].includes(body?.mode)||typeof body.aiEnabled!=='boolean'||!['cloudflare','openai','none'].includes(body.provider)||!Number.isSafeInteger(body.dailyLimit)||body.dailyLimit<1||body.dailyLimit>500)return null;
 const model=String(body.model||'').trim();
 if(model&&body.provider==='cloudflare'&&!['@cf/meta/llama-3.1-8b-instruct-fp8-fast','@cf/meta/llama-3.2-3b-instruct'].includes(model))return null;
 if(model&&body.provider==='openai'&&!/^gpt-[a-zA-Z0-9._-]{1,80}$/.test(model))return null;
 if(body.provider==='none'&&model)return null;
 return {mode:body.mode,aiEnabled:body.aiEnabled,provider:body.provider,model,dailyLimit:body.dailyLimit};
}
function applyChange(policy,body){
 if(body?.action==='settings'){const settings=validateSettings(body);return settings?{...policy,...settings}:null;}
 const topic=getHelpInventory().inventory.find(t=>t.id===body?.topicId);
 if(!topic||body.fingerprint!==topic.fingerprint)return null;
 const next={...policy,retired:{...policy.retired},approved:{...policy.approved}};
 if(body.action==='retire'){next.retired[topic.id]=true;delete next.approved[topic.id];}
 else if(body.action==='approve'&&topic.valid&&body.reviewed===true){delete next.retired[topic.id];next.approved[topic.id]=topic.fingerprint;}
 else if(body.action==='restore'){delete next.retired[topic.id];delete next.approved[topic.id];}
 else return null;
 return next;
}
function createHelpGovernance(pool){
 async function read(){
  const row=(await pool.query('SELECT version,policy FROM platform_help_governance WHERE singleton=TRUE')).rows[0];
  if(!row)throw Error('Help policy unavailable');
  return {version:Number(row.version),policy:{...defaultPolicy(),...row.policy}};
 }
 async function reserve(limit){
  const q=await pool.query("INSERT INTO platform_help_ai_daily(day,attempts) VALUES((NOW() AT TIME ZONE 'UTC')::date,1) ON CONFLICT(day) DO UPDATE SET attempts=platform_help_ai_daily.attempts+1 WHERE platform_help_ai_daily.attempts<$1 RETURNING attempts",[limit]);
  return q.rowCount===1;
 }
 async function usage(){
  const q=await pool.query("SELECT attempts FROM platform_help_ai_daily WHERE day=(NOW() AT TIME ZONE 'UTC')::date");
  return Number(q.rows[0]?.attempts||0);
 }
 async function staff(role){
  const {version,policy}=await read();
  const {inventory}=getHelpInventory();
  return {version,policy,revision:catalog.revision,activeIds:inventory.filter(t=>t.roles.includes(role)&&statusFor(t,policy)==='active').map(t=>t.id)};
 }
 function register(app,{authenticatePlatform,requirePlatformAdmin},providerConfig){
  const guard=[authenticatePlatform,requirePlatformAdmin];
  app.get('/api/platform/help-center',...guard,async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   try{
    const {version,policy}=await read();
    const history=await pool.query('SELECT action,topic_id,actor_id,created_at FROM platform_help_audit ORDER BY id DESC LIMIT 30');
    const config=policy.aiEnabled?providerConfig(process.env,policy):null;
    return res.json({version,policy:{mode:policy.mode,aiEnabled:policy.aiEnabled,provider:policy.provider,model:policy.model,dailyLimit:policy.dailyLimit},...snapshot(policy),usage:await usage(),providerConfigured:Boolean(config),history:history.rows});
   }catch{return res.status(503).json({error:'Help governance is unavailable.'});}
  });
  app.put('/api/platform/help-center',...guard,async(req,res)=>{
   res.set('Cache-Control','no-store, private');
   try{
    const {version,policy}=await read();
    if(req.body?.version!==version)return res.status(409).json({error:'Settings changed. Refresh and review again.'});
    const next=applyChange(policy,req.body);
    if(!next)return res.status(400).json({error:'Invalid or unverified help change. Refresh and review current guide.'});
    const updated=await pool.query(`WITH changed AS (
       UPDATE platform_help_governance SET policy=$1::jsonb,version=version+1,updated_at=NOW()
       WHERE singleton=TRUE AND version=$2 RETURNING version
     ), audit AS (
       INSERT INTO platform_help_audit(action,topic_id,actor_id,policy_version)
       SELECT $3,$4,$5,version FROM changed RETURNING id
     ) SELECT version FROM changed`,[JSON.stringify(next),version,req.body.action,req.body.topicId||null,String(req.auth.userId)]);
    if(!updated.rowCount)return res.status(409).json({error:'Settings changed. Refresh and review again.'});
    return res.json({ok:true,version:Number(updated.rows[0].version)});
   }catch{return res.status(503).json({error:'Could not save help governance settings.'});}
  });
 }
 return {read,reserve,staff,register};
}
module.exports={createHelpGovernance,defaultPolicy,statusFor,snapshot,applyChange,get inventory(){return getHelpInventory().inventory;},validateSettings};
