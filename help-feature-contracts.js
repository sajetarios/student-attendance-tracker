'use strict';
// Explicit, fail-closed feature scopes. Keep each guide's authorization dependencies.
// New scopes require a reviewed manifest entry; never auto-approve changed guidance.
function uniqueSlice(source,start,end){const a=source.indexOf(start);if(a<0||source.indexOf(start,a+start.length)>=0)return null;const b=source.indexOf(end,a+start.length);return b<0?null:source.slice(a,b);}
function matchingLines(source,pattern){const lines=source.split('\n').filter(line=>pattern.test(line));return lines.length?lines.join('\n'):null;}
function toolkitMethod(source,name){
 const [header]=source.match(new RegExp(`^    ${name}\\([^\\n]*\\) \\{`,'m'))||[];
 return header?uniqueSlice(source,header,'\n    }\n'):null;
}
const toolkitScopes={
 'classroom-toolkit':['contextMarkup'],
 'classroom-timer':['timerFaceMarkup','timerMarkup','toggleTimer','resetTimer'],
 'classroom-groups':['contextMarkup','rosterMarkup','groupRegister','groupReadiness','groupSizeMarkup','groupsMarkup','makeGroups'],
 'classroom-picker':['contextMarkup','rosterMarkup','pickerMark','pickerMarkup','remainingPicker','resetPicker','pickName']
};
function scopedSource(topicId,file,source){
 if(source==null)return source;
 const text=String(source);
 if(file==='public/classroom-toolkit.js'&&Object.hasOwn(toolkitScopes,topicId)){
  const parts=['render','galleryMarkup','cardMarkup','workspaceMarkup',...toolkitScopes[topicId]].map(name=>toolkitMethod(text,name));
  const toolId=topicId.slice('classroom-'.length);
  if(toolId!=='toolkit')parts.push(matchingLines(text,new RegExp(`^\\s*\\{ id: '${toolId}',`)));
  return parts.every(Boolean)?JSON.stringify(parts):null;
 }
 if(file==='server.js'){
  if(topicId==='schedule')return uniqueSlice(text,"app.get('/api/periods',", "app.patch('/api/periods/:periodId',");
  if(topicId==='teacher-assignment')return uniqueSlice(text,"app.post('/api/periods/bulk-assignments',", "app.post('/api/periods/:periodId/assignments',");
 }
 if(file==='public/portal.js'&&topicId==='password'){
  return uniqueSlice(text,"  $('accountMenuButton').addEventListener('click',", "  $('downloadStudentTemplate')?.addEventListener('click',");
 }
 if(topicId==='student-qr-confirm'&&file==='class-qr-routes.js'){
  // The staff schedule, monitoring and emergency-close routes do not implement student check-in.
  const staffRoutes=uniqueSlice(text," app.get('/api/class-qr/today'", " app.post('/api/class-qr/sessions/:id/manual'");
  return staffRoutes===null?null:text.replace(staffRoutes,'');
 }
 if(topicId!=='sf1-import')return source;
 let parts;
 if(file==='public/portal.html'){
  parts=[matchingLines(text,/id="studentsNav"|id="studentManagementHeader"/),uniqueSlice(text,'              <div id="studentImportModal"','              <div id="studentBatchModal"')];
 }else if(file==='public/portal.js'){
  parts=[uniqueSlice(text,'  function teacherHas(designation) {','  function classroomToolkitOwner() {'),uniqueSlice(text,'    // Keep the entry point discoverable for every teacher.','    if ($(\'studentStatusFilterWrap\'))'),uniqueSlice(text,'  function prepareStudentImportAdvisoryScope() {','  function availableStudentBatchSections() {'),matchingLines(text,/studentsNav|adviserAssignments|teacherDesignations/)];
 }else if(file==='public/attendigo-help-topics.js'){
  parts=[uniqueSlice(text,'  {\n    "id": "sf1-import",','  {\n    "id": "section",'),matchingLines(text,/^\s*'sf1-import': \[\[/),uniqueSlice(text,'  function normalize(input) {','  // Approved UI anchors only.'),uniqueSlice(text,'  function tourPlan(id, role) {','  // Stable content revision')];
 }else if(file==='role-permissions.js'){
  return text.replace(/'schedules\.[a-z.]+',\s*/g,'');
 }else if(file==='auth-middleware.js'){
  const platformAuth=uniqueSlice(text,'  async function authenticatePlatform(','  function requirePlatformAdmin(');
  return platformAuth===null?null:text.replace(platformAuth,'');
 }else return source;
 return parts.every(part=>part!=null)?JSON.stringify(parts):null;
}
module.exports={scopedSource,toolkitMethod};
