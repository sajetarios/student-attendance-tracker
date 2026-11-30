const $ = id => document.getElementById(id);
const Local = window.AttendanceStore;
let db, qrScanner=null, scanLoop=false, profile=null, syncTask=null, retryTimer=null, retryDelay=15000;
let serverReachable=null, legacyDb=null, savingPunch=false, rosterLimit=80;
const photoJobs=[];let photoActive=0;
let settings={url:location.origin,token:""};
function makeUuid(){
 if(globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
 if(!globalThis.crypto?.getRandomValues)throw new Error("This browser cannot generate secure attendance identifiers. Use a current browser.");
 const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes,value=>value.toString(16).padStart(2,"0")).join("");
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
let deviceId="";
function all(name){return Local.all(db,name);}
function put(name,value){return Local.put(db,name,value);}
function todayManila(){return Local.schoolDate();}
function feedback(id,msg,type=""){const el=$(id);el.textContent=msg;el.className="feedback "+type;}
function connection(){
 const e=$("connection");
 e.textContent=serverReachable===true?"School server connected":serverReachable===false?"School server unavailable · local queue":"Checking school server…";
 e.className="status "+(serverReachable===true?"online":"offline");
}
function api(){return settings.url;}
function headers(){return {"Content-Type":"application/json","Authorization":"Bearer "+settings.token};}
async function requestJson(path,options={}){
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),15000);
 try{
  const r=await fetch(api()+path,{...options,headers:headers(),cache:"no-store",signal:controller.signal});
  serverReachable=true;connection();
  const data=await r.json().catch(()=>({}));
  if(!r.ok){const e=new Error(data.error||"School server returned "+r.status);e.status=r.status;throw e;}
  return data;
 }catch(e){if(!e.status){serverReachable=false;connection();}throw e;}
 finally{clearTimeout(timer);}
}
function needsConnection(id){
 if(profile&&settings.token&&db)return false;
 feedback(id,"Pair this device with the school server first. Existing local records are preserved.","error");return true;
}
async function verifyProfile(){
 const context=await requestJson("/api/client-context");
 const key=Local.profileKey(api(),context);
 if(!profile||profile.key!==key)throw new Error("These credentials belong to another school or account. Pair the correct device connection before synchronizing.");
 return context;
}
async function setProfile(context){
 const key=Local.profileKey(settings.url,context);
 const nextProfile={...context,key,serverUrl:settings.url,verifiedAt:new Date().toISOString()};
 const nextDb=await Local.open("attendigo-"+encodeURIComponent(key));
 try{await Local.put(nextDb,"meta",{...nextProfile,key:"profile"});localStorage.setItem("attendance_profile",JSON.stringify(nextProfile));}
 catch(e){nextDb.close();throw e;}
 if(db)db.close();
 profile=nextProfile;db=nextDb;
 $("pairedSchool").textContent=`${profile.schoolName||"School"} · ${profile.role||"Authorized device"}`;
 const gate=["DEVICE","GATE_KEEPER"].includes(profile.role);
 const admin=profile.role==="SCHOOL_ADMIN";
 document.querySelector('[data-tab="dashboard"]').hidden=!admin;
 document.querySelector('[data-tab="students"]').hidden=gate;
 document.querySelector('[data-tab="periods"]').hidden=gate;
 $("schoolScheduleSettings").hidden=!admin;
 $("scope").querySelector('[value="CLASS"]').disabled=gate;
 $("scope").querySelector('[value="SCHOOL"]').disabled=profile.role==="TEACHER";
 if(gate)$("scope").value="SCHOOL";
 if(profile.role==="TEACHER")$("scope").value="CLASS";
 $("periodWrap").hidden=$("scope").value!=="CLASS";
 tab("attendance");
}
async function saveConnection(){
 if(syncTask||savingPunch)return feedback("connectionFeedback","Wait for the current synchronization to finish before changing the connection.","error");
 $("saveSettings").disabled=true;
 const previous=settings;
 try{
  const url=new URL($("apiUrl").value.trim()||location.origin);
  if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=="/")throw new Error("Use the school server origin, for example https://attendance.school.test or http://localhost:3000.");
  if(location.protocol==="https:"&&url.protocol!=="https:")throw new Error("A secure attendance page requires an HTTPS school server.");
  const token=$("apiToken").value.trim();if(!token)throw new Error("Enter a valid device or account token.");
  settings={url:url.origin,token};
  const context=await requestJson("/api/client-context");
  await setProfile(context);
  localStorage.setItem("attendance_api_url",settings.url);
  sessionStorage.setItem("attendance_api_token",settings.token);
  localStorage.removeItem("attendance_api_token");
  if(context.role==="DEVICE"&&$("rememberDevice").checked)localStorage.setItem("attendance_device_token",settings.token);
  else localStorage.removeItem("attendance_device_token");
  feedback("connectionFeedback","Paired with "+(context.schoolName||"your school")+". "+(context.role==="DEVICE"&&$("rememberDevice").checked?"Device credential is remembered on this trusted browser.":"The credential will be cleared when this browser session ends."),"success");
  await Promise.all([render(),renderPeriods(),renderStudentRoster()]);
  await refreshRoster();await refreshPeriods();refreshSchoolSettings();refreshDashboard();syncNow();
 }catch(e){settings=previous;feedback("connectionFeedback",e.message,"error");}
 finally{$("saveSettings").disabled=false;}
}
function scheduleRetry(){
 clearTimeout(retryTimer);
 if(!profile||!settings.token)return;
 retryTimer=setTimeout(()=>syncNow(false),retryDelay);
 retryDelay=Math.min(retryDelay*2,300000);
}
function tab(name){document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===name));document.querySelectorAll(".tab-panel").forEach(p=>p.hidden=p.id!==name);}
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>tab(b.dataset.tab));
$("scope").onchange=()=>{$("periodWrap").hidden=$("scope").value!=="CLASS";};
async function refreshDashboard(){
 if(!profile||profile.role!=="SCHOOL_ADMIN"||!settings.token)return;
 try{
  const d=await requestJson("/api/admin/dashboard");
  $("adminStudents").textContent=d.students.active;
  $("adminArrivals").textContent=d.today.school_arrivals;
  $("adminLate").textContent=d.today.late_arrivals;
  $("adminClasses").textContent=d.today.class_checkins;
  $("adminSmsPending").textContent=(d.sms.PENDING||0)+(d.sms.SENDING||0);
  $("adminSmsFailed").textContent=d.sms.FAILED||0;
  $("adminRecent").innerHTML="";
  (d.recent||[]).forEach(e=>{
   const tr=document.createElement("tr");
   [e.fullName,new Date(e.occurredAt).toLocaleTimeString("en-PH",{timeZone:"Asia/Manila",hour:"numeric",minute:"2-digit"}),e.scope,e.eventType.replace("_"," "),e.syncStatus+(e.late?" · LATE":"")].forEach(v=>{const td=document.createElement("td");td.textContent=v;tr.append(td);});
   $("adminRecent").append(tr);
  });
  feedback("dashboardFeedback","Dashboard refreshed from local server.","success");
 }catch(e){feedback("dashboardFeedback",e.message,"error");}
}
async function render(){
 if(!db)return;
 const [events,counts]=await Promise.all([Local.recent(db),Local.stats(db,todayManila())]);
 $("countToday").textContent=counts.today;
 $("countPending").textContent=counts.PENDING;
 $("countReview").textContent=counts.REJECTED+counts.DUPLICATE;
 $("records").innerHTML="";
 if(!events.length){$("records").innerHTML='<tr><td colspan="5">No punches yet.</td></tr>';return;}
 for(const e of events.slice(0,40)){
  const tr=document.createElement("tr"), vals=[e.studentId,new Date(e.occurredAt).toLocaleTimeString("en-PH",{timeZone:"Asia/Manila",hour:"numeric",minute:"2-digit"}),e.attendanceScope,e.eventType.replace("_"," ")];
  vals.forEach(v=>{const td=document.createElement("td");td.textContent=v;tr.append(td);});
  const td=document.createElement("td"),pill=document.createElement("span");pill.className="pill "+(e.syncStatus==="SYNCED"?"synced":"");pill.textContent=e.syncStatus;td.append(pill);if(e.serverResult?.reason){const reason=document.createElement("small");reason.className="queue-reason";reason.textContent=e.serverResult.reason;td.append(reason);}tr.append(td);$("records").append(tr);
 }
}
async function refreshRoster(){
 if(!db||!profile||!settings.token)return;
 const currentDb=db,currentKey=profile.key;
 try{
  await verifyProfile();
  const data=await requestJson("/api/students");
  if(db!==currentDb||profile.key!==currentKey)return;
  if(!Array.isArray(data.students))throw new Error("The server returned an invalid roster. The previous roster is preserved.");
  const cached=new Map((await all("students")).map(s=>[s.studentId,s]));
  const students=data.students.map(s=>({studentId:s.studentId,fullName:s.fullName,gradeLevel:s.gradeLevel,section:s.section,qrToken:s.qrToken,photoUrl:s.photoUrl||null,photoDataUrl:cached.get(s.studentId)?.photoUrl===s.photoUrl?cached.get(s.studentId)?.photoDataUrl||null:null,qrDataUrl:cached.get(s.studentId)?.qrToken===s.qrToken?cached.get(s.studentId)?.qrDataUrl:null}));
  await Local.replaceAll(db,"students",students);
  await put("meta",{key:"rosterUpdated",value:new Date().toISOString()});
  await renderStudentRoster(students);
  feedback("studentFeedback",`Roster refreshed: ${students.length} active students. Cached data is limited to attendance and identification fields.`,"success");
 }catch(e){feedback("studentFeedback","Roster refresh failed; the previous cache is preserved. "+e.message,"error");}
}
async function studentPhoto(student){
 if(student.photoDataUrl||!student.photoUrl)return student.photoDataUrl||null;
 if(!student.photoUrl.startsWith("/api/students/"))return null;
 const currentDb=db,currentKey=profile?.key;
 try{
  const response=await fetch(api()+student.photoUrl,{headers:headers(),cache:"no-store"});
  if(!response.ok)return null;
  const blob=await response.blob();if(blob.size>5242880||!["image/png","image/jpeg","image/webp"].includes(blob.type))return null;
  const data=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>resolve(null);reader.readAsDataURL(blob);});
  if(data&&db===currentDb&&profile?.key===currentKey){const saved=await Local.get(currentDb,"students",student.studentId);if(saved?.photoUrl===student.photoUrl)await Local.put(currentDb,"students",{...saved,photoDataUrl:data});student.photoDataUrl=data;return data;}
 }catch{}
 return null;
}
function requestPhoto(student,image){
 photoJobs.push(async()=>{const data=await studentPhoto(student);if(data&&image.isConnected)image.src=data;});
 function run(){while(photoActive<3&&photoJobs.length){photoActive++;photoJobs.shift()().finally(()=>{photoActive--;run();});}}
 run();
}
async function renderStudentRoster(list){
 if(!db)return;
 const students=list||await all("students"), host=$("studentRoster");host.innerHTML="";
 const grade=$("qrGradeFilter")?.value||"ALL";
 const search=($("studentSearch")?.value||"").trim().toLocaleLowerCase();
 const filtered=students.filter(s=>(grade==="ALL"||s.gradeLevel===grade)&&[s.studentId,s.fullName,s.section].some(value=>String(value||"").toLocaleLowerCase().includes(search))).sort((a,b)=>a.fullName.localeCompare(b.fullName));
 if(!filtered.length){host.innerHTML='<p class="hint">No students found for this filter. Register a student or refresh the roster.</p>';return;}
 filtered.slice(0,rosterLimit).forEach(s=>{
  const row=document.createElement("article");row.className="student-row";
  const photo=document.createElement("img");photo.className="student-roster-photo";photo.alt="";photo.src=s.photoDataUrl||"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='32' fill='%23e8eef4'/%3E%3Ccircle cx='32' cy='24' r='11' fill='%2395a6b6'/%3E%3Cpath d='M10 60c2-14 10-21 22-21s20 7 22 21' fill='%2395a6b6'/%3E%3C/svg%3E";
  const details=document.createElement("div");details.className="student-details";
  const name=document.createElement("strong");name.textContent=s.fullName;
  const meta=document.createElement("span");meta.textContent=`${s.studentId} · ${s.gradeLevel} · ${s.section}`;
  details.append(name,meta);
  const actions=document.createElement("div");actions.className="student-actions";
  const preview=document.createElement("button");preview.className="secondary";preview.textContent="View / print ID";preview.onclick=()=>printStudentCard(s);
  const download=document.createElement("button");download.className="secondary";download.textContent="Download QR";download.onclick=()=>downloadStudentQr(s);
  actions.append(preview,download);row.append(photo,details,actions);host.append(row);if(!s.photoDataUrl&&s.photoUrl)requestPhoto(s,photo);
 });
 if(filtered.length>rosterLimit){const more=document.createElement("button");more.className="secondary";more.textContent=`Show more (${rosterLimit} of ${filtered.length})`;more.onclick=()=>{rosterLimit+=80;renderStudentRoster();};host.append(more);}
}
async function getStudentQr(student){
 const currentDb=db,currentKey=profile?.key;
 if(student.qrDataUrl)return student.qrDataUrl;
 const data=await requestJson("/api/students/"+encodeURIComponent(student.studentId)+"/qr");
 if(db!==currentDb||profile?.key!==currentKey)throw new Error("The school connection changed. Select this student again before printing.");
 if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data.qrDataUrl||""))throw new Error("The server returned an invalid QR image.");
 const saved=await Local.get(currentDb,"students",student.studentId);await Local.put(currentDb,"students",{...saved,...student,photoDataUrl:saved?.photoDataUrl||student.photoDataUrl,qrDataUrl:data.qrDataUrl});
 return data.qrDataUrl;
}
function cardMarkup(s,qr){
 const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 return `<article class="print-card"><div class="card-school">${esc(profile?.schoolName||"AttendiGo")}<br><small>STUDENT IDENTIFICATION</small></div><div class="card-body">${/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s.photoDataUrl||"")?`<img class="student-photo" src="${esc(s.photoDataUrl)}" alt="Student photo">`:""}<div><h2>${esc(s.fullName)}</h2><p><b>Student ID:</b> ${esc(s.studentId)}</p><p><b>Grade:</b> ${esc(s.gradeLevel)}</p><p><b>Section:</b> ${esc(s.section)}</p></div><img src="${qr}" alt="Student QR code"></div><div class="card-footer">Present this QR code at the school attendance entrance.</div></article>`;
}
function openPrintWindow(cards){
 const w=window.open("","_blank");if(!w){feedback("studentFeedback","Allow pop-ups for this school attendance site to print ID cards.","error");return;}
 w.document.write(`<!doctype html><html><head><title>AttendiGo Student QR ID Cards</title><style>body{font-family:Arial,sans-serif;margin:18px;display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.print-card{border:1.5px solid #23476b;border-radius:12px;overflow:hidden;break-inside:avoid;min-height:205px}.card-school{background:#12345a;color:white;padding:12px;font-weight:bold;font-size:13px;letter-spacing:.04em}.card-school small{font-weight:normal;font-size:10px}.card-body{display:flex;justify-content:space-between;align-items:center;padding:12px;gap:8px}.card-body h2{font-size:15px;margin:0 0 10px}.card-body p{font-size:11px;margin:5px 0}.card-body img{width:92px;height:92px;object-fit:contain}.card-body img.student-photo{border-radius:8px;object-fit:cover}.card-footer{border-top:1px solid #ddd;padding:8px 12px;font-size:9px;color:#536579}@media print{body{margin:8mm}.print-card{page-break-inside:avoid}}</style></head><body>${cards.join("")}<script>window.onload=()=>setTimeout(()=>window.print(),400)<\/script></body></html>`);
 w.document.close();
}
async function printStudentCard(student){
 if(needsConnection("studentFeedback"))return;
 const currentKey=profile.key;
 try{await studentPhoto(student);if(profile.key!==currentKey)throw new Error("The school connection changed. Select this student again before printing.");const qr=await getStudentQr(student);if(profile.key!==currentKey)throw new Error("The school connection changed. Select this student again before printing.");openPrintWindow([cardMarkup(student,qr)]);}catch(e){feedback("studentFeedback",e.message,"error");}
}
async function downloadStudentQr(student){
 if(needsConnection("studentFeedback"))return;
 try{const qr=await getStudentQr(student);const a=document.createElement("a");a.href=qr;a.download=`${student.studentId}-QR.png`;a.click();}catch(e){feedback("studentFeedback",e.message,"error");}
}
async function printFilteredCards(){
 if(needsConnection("studentFeedback"))return;
 const currentKey=profile.key;
 const grade=$("qrGradeFilter").value, students=(await all("students")).filter(s=>grade==="ALL"||s.gradeLevel===grade);
 if(!students.length)return feedback("studentFeedback","No students available for this grade filter.","error");
 feedback("studentFeedback",`Generating ${students.length} QR ID card(s)…`);
 try{const cards=[];for(const student of students){await studentPhoto(student);if(profile.key!==currentKey)throw new Error("The school connection changed. Select the students again before printing.");const qr=await getStudentQr(student);if(profile.key!==currentKey)throw new Error("The school connection changed. Select the students again before printing.");cards.push(cardMarkup(student,qr));}openPrintWindow(cards);feedback("studentFeedback",`${students.length} QR ID card(s) prepared for printing.`,"success");}
 catch(e){feedback("studentFeedback",e.message,"error");}
}
async function refreshSchoolSettings(){
 if(!profile||profile.role!=="SCHOOL_ADMIN"||!settings.token)return;
 try{const data=await requestJson("/api/settings");if(data.schoolStartTime)$("schoolStartTime").value=data.schoolStartTime;$("schoolGraceMinutes").value=data.schoolGraceMinutes??0;$("officialSchoolId").value=data.officialSchoolId||"";$("schoolYear").value=data.schoolYear||"";}
 catch(e){console.warn(e);}
}
async function saveSchoolSettings(){
 if(needsConnection("feedback"))return;
 try{await requestJson("/api/settings",{method:"PUT",body:JSON.stringify({schoolStartTime:$("schoolStartTime").value,schoolGraceMinutes:Number($("schoolGraceMinutes").value||0),officialSchoolId:$("officialSchoolId").value.trim(),schoolYear:$("schoolYear").value.trim()})});feedback("feedback","School settings saved. Arrival calculations and official SF2 exports use these settings.","success");}
 catch(e){feedback("feedback",e.message,"error");}
}
async function refreshPeriods(){
 if(!db||!profile||!settings.token||["DEVICE","GATE_KEEPER"].includes(profile.role))return;
 const currentDb=db,currentKey=profile.key;
 try{const data=await requestJson("/api/periods");if(db!==currentDb||profile.key!==currentKey)return;if(!Array.isArray(data.periods))throw new Error("Invalid period list");await Local.replaceAll(db,"periods",data.periods);await renderPeriods();}
 catch(e){feedback("periodFeedback","Could not refresh periods. Cached periods are preserved. "+e.message,"error");}
}
async function renderPeriods(){
 if(!db)return;
 const periods=await all("periods"), select=$("periodId"), old=select.value;
 select.innerHTML='<option value="">Select a period</option>';
 periods.sort((a,b)=>a.startTime.localeCompare(b.startTime)).forEach(p=>{const o=document.createElement("option");o.value=p.periodId;o.textContent=`${p.periodName} · ${p.gradeLevel}${p.section?" / "+p.section:""} · ${p.startTime}`;select.append(o);});
 if(old)select.value=old;
 $("periodList").innerHTML="";
 periods.forEach(p=>{const d=document.createElement("div");d.className="period-item";d.textContent=`${p.periodName} — ${p.gradeLevel}${p.section?" / "+p.section:""} — ${p.subjectName||"No subject"} — ${p.startTime} to ${p.endTime} — ${p.graceMinutes} min grace`; $("periodList").append(d);});
}
async function punch(type){
 if(savingPunch||needsConnection("feedback"))return;
 savingPunch=true;$("recordButton").disabled=true;$("punchOutButton").disabled=true;
 try{
  const raw=$("studentId").value.trim(), studentId=await resolveQrValue(raw), scope=$("scope").value, periodId=scope==="CLASS"?$("periodId").value:null;
  if(!studentId)throw new Error("Enter a known student ID or scan a student QR code.");
  if(scope==="CLASS"&&!periodId)throw new Error("Select a class period first.");
  const student=await Local.get(db,"students",studentId);
  if(!student)throw new Error("Student is not in this device's cached roster. Refresh the roster from the school server or ask the administrator to register the student.");
  const now=new Date();
  const event={eventId:makeUuid(),deviceId,studentId,attendanceScope:scope,periodId,eventType:type,occurredAt:now.toISOString(),schoolDate:todayManila(),metadata:{deviceId,source:"pwa"}};
  const result=await Local.enqueue(db,event);$("studentId").value="";
  feedback("feedback",result.added?`${student.fullName}: ${type.replace("_"," ")} saved on this device; awaiting server acceptance.`:`This ${type.replace("_"," ")} was already saved on this device (${result.event.syncStatus}).`,result.added?"success":"");
  await render();syncNow(false);
 }catch(e){feedback("feedback",Local.storageMessage(e),"error");}
 finally{savingPunch=false;$("recordButton").disabled=false;$("punchOutButton").disabled=false;}
}
function syncNow(showEmpty=true){
 if(syncTask)return syncTask;
 if(!db||!profile||!settings.token){if(showEmpty)feedback("feedback","Pair this device with the school server before synchronizing.");return Promise.resolve();}
 clearTimeout(retryTimer);
 $("syncButton").disabled=true;
 const currentDb=db;
 syncTask=(async()=>{
  const pending=await Local.pending(currentDb);
  if(!pending.length){if(showEmpty)feedback("feedback","No pending punches to sync.","success");return;}
  try{
   await verifyProfile();
   const run=Local.synchronizer({pending:async()=>await Local.pending(currentDb),send:events=>requestJson("/api/sync/events",{method:"POST",body:JSON.stringify({events})}),save:(events,results)=>Local.acknowledge(currentDb,events,results),onProgress:()=>render().catch(()=>{})});
   const result=await run();retryDelay=15000;
   feedback("feedback",`${result.accepted} attendance record(s) accepted. ${result.review} record(s) need review; see the status and reason below.`,result.review?"":"success");
  }catch(e){
   feedback("feedback","Synchronization did not complete. Saved punches remain on this device. "+e.message,"error");
   if(![400,401,403,409,413,415,422].includes(e.status))scheduleRetry();
  }
  await render();
 })().catch(e=>feedback("feedback","Could not read the local queue. "+e.message,"error")).finally(()=>{syncTask=null;$("syncButton").disabled=false;});
 return syncTask;
}
async function registerStudent(){
 if(needsConnection("studentFeedback"))return;
 const payload={studentId:$("newStudentId").value.trim(),lrn:$("lrn").value.trim()||null,fullName:$("fullName").value.trim(),gradeLevel:$("grade").value,section:$("section").value.trim(),parentName:$("parentName").value.trim()||null,parentMobile:$("parentMobile").value.trim()};
 try{await requestJson("/api/students",{method:"POST",body:JSON.stringify(payload)});feedback("studentFeedback","Student registered. Refreshing the offline roster.","success");await refreshRoster();}
 catch(e){feedback("studentFeedback",e.message,"error");}
}
async function savePeriod(){
 if(needsConnection("periodFeedback"))return;
 const payload={periodName:$("periodName").value.trim(),subjectName:$("subjectName").value.trim()||null,gradeLevel:$("periodGrade").value,section:$("periodSection").value.trim()||null,startTime:$("startTime").value,endTime:$("endTime").value,graceMinutes:Number($("graceMinutes").value||0)};
 try{await requestJson("/api/periods",{method:"POST",body:JSON.stringify(payload)});feedback("periodFeedback","Class period saved.","success");await refreshPeriods();}
 catch(e){feedback("periodFeedback",e.message,"error");}
}
async function resolveQrValue(raw){
 const value=String(raw||"").trim();
 if(value.startsWith("JHS:")){const token=value.slice(4);const students=await all("students");const student=students.find(s=>s.qrToken===token);return student?.studentId||"";}
 return value;
}
async function scan(){
 const reader=$("qr-reader");
 if(!window.Html5Qrcode){feedback("feedback","QR scanner library did not load. Check /vendor/html5-qrcode.min.js.","error");return;}
 if(!navigator.mediaDevices?.getUserMedia){feedback("feedback","Camera access is unavailable in this browser. Use HTTPS or enter the Student ID manually.","error");return;}
 try{
  reader.hidden=false;
  if(!qrScanner)qrScanner=new Html5Qrcode("qr-reader",{verbose:true,formatsToSupport:[Html5QrcodeSupportedFormats.QR_CODE],experimentalFeatures:{useBarCodeDetectorIfSupported:false}});
  scanLoop=true;
  feedback("feedback","Starting camera. Allow permission, then center the QR code in the preview.","success");
  const cameras=await Html5Qrcode.getCameras();
  if(!cameras||!cameras.length)throw new Error("No camera was detected. Check that your webcam is connected and not being used by another app.");
  const preferred=cameras.find(c=>/back|rear|environment/i.test(c.label))||cameras[0];
  const config={fps:15,qrbox:(viewfinderWidth,viewfinderHeight)=>{
    const side=Math.floor(Math.min(viewfinderWidth,viewfinderHeight)*0.82);
    return {width:Math.max(180,side),height:Math.max(180,side)};
  },aspectRatio:1.0,disableFlip:false};
  await qrScanner.start(preferred.id,config,async decodedText=>{
   if(!scanLoop)return;
   scanLoop=false;
   feedback("feedback","QR detected. Looking up the student…","success");
   try{await qrScanner.stop();}catch{}
   reader.hidden=true;
   const studentId=await resolveQrValue(decodedText);
   if(!studentId){feedback("feedback","QR detected, but its contents do not match a student in this device's cached roster. Refresh the roster while connected to the school server.","error");return;}
   $("studentId").value=studentId;
   const students=await all("students");const student=students.find(s=>s.studentId===studentId);
   feedback("feedback",`QR recognized: ${student?.fullName||studentId} (${studentId}). Tap Time in or Time out.`,"success");
  },decodeError=>{
   // Decoder reports frequent frame misses while searching; keep scanning without flooding the UI.
  });
  feedback("feedback",`Camera active (${preferred.label||"default camera"}). Hold the QR code steady inside the large square.`,"success");
 }catch(e){scanLoop=false;try{if(qrScanner?.isScanning)await qrScanner.stop();}catch{}reader.hidden=true;feedback("feedback","Could not scan: "+(e.message||e)+". Check camera permission and try another camera if available.","error");}
}
async function stopScan(){scanLoop=false;if(qrScanner){try{if(qrScanner.isScanning)await qrScanner.stop();}catch{}try{await qrScanner.clear();}catch{}}$("qr-reader").hidden=true;}
async function exportBackup(legacy=false){
 try{
  const source=legacy?legacyDb:db;if(!source)throw new Error("No local records are available.");
  const payload={version:1,profileKey:legacy?"legacy-unassigned":profile.key,createdAt:new Date().toISOString(),events:await Local.all(source,"events")};
  const encrypted=await Local.encryptBackup(payload,$("backupPassphrase").value);
  const url=URL.createObjectURL(new Blob([JSON.stringify(encrypted)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=`attendigo-${legacy?"legacy-":""}${todayManila()}.backup.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  feedback("backupFeedback",`Encrypted backup prepared with ${payload.events.length} records. Keep its passphrase separately; it cannot be recovered.`,"success");
 }catch(e){feedback("backupFeedback",e.message,"error");}
}
async function restoreBackup(file){
 try{
  if(!db||!profile)throw new Error("Pair the original school and account before restoring a backup.");
  if(!file||file.size>75000000)throw new Error("Choose an AttendiGo backup file smaller than 75 MB.");
  const payload=await Local.decryptBackup(JSON.parse(await file.text()),$("backupPassphrase").value);
  if(payload.profileKey==="legacy-unassigned"){
   await verifyProfile();
   if(!confirm(`This backup predates school binding. Restore its attendance into ${profile.schoolName||"this school"} only if this is the original school and credential. Existing records will be preserved. Continue?`))return;
   payload.profileKey=profile.key;
  }
  const events=Local.validateBackup(payload,profile.key);
  const count=await Local.restoreEvents(db,events);await render();
  feedback("backupFeedback",`${count} records restored. Existing records were preserved; restored records will be verified by the server on synchronization.`,"success");
 }catch(e){feedback("backupFeedback",e.message,"error");}
 finally{$("restoreFile").value="";}
}
async function assignLegacy(){
 if(!profile||!db)return feedback("backupFeedback","Pair the original school and credential first.","error");
 try{
  await verifyProfile();
  const events=(await Local.all(legacyDb,"events")).filter(e=>e.syncStatus==="PENDING");
  if(!events.length)return feedback("backupFeedback","No pending legacy attendance remains to assign.");
  if(!confirm(`Assign ${events.length} legacy attendance records to ${profile.schoolName||"this school"}? Continue only if these records were made for this school with this credential. The original legacy store will be preserved.`))return;
  Local.validateBackup({version:1,profileKey:profile.key,events},profile.key);
  const count=await Local.restoreEvents(db,events);
  await Local.put(legacyDb,"meta",{key:"assignedProfile",profileKey:profile.key});
  feedback("backupFeedback",`${count} legacy records copied into this school's queue. Original legacy records are preserved.`,"success");await render();
 }catch(e){feedback("backupFeedback",e.message,"error");}
}
function bindAction(id,action){$(id).onclick=async()=>{const b=$(id);if(b.disabled)return;b.disabled=true;try{await action();}finally{b.disabled=false;}};}
async function init(){
 deviceId=localStorage.getItem("attendance_device_id");
 if(!deviceId){deviceId=makeUuid();localStorage.setItem("attendance_device_id",deviceId);}
 $("deviceShort").textContent=deviceId.slice(0,8);
 settings.url=localStorage.getItem("attendance_api_url")||location.origin;
 const legacyToken=localStorage.getItem("attendance_api_token");
 if(legacyToken){sessionStorage.setItem("attendance_api_token",legacyToken);localStorage.removeItem("attendance_api_token");}
 settings.token=sessionStorage.getItem("attendance_api_token")||localStorage.getItem("attendance_device_token")||"";
 $("apiUrl").value=settings.url;$("apiToken").value=settings.token;$("rememberDevice").checked=Boolean(localStorage.getItem("attendance_device_token"));
 try{const saved=JSON.parse(localStorage.getItem("attendance_profile")||"null");if(saved&&saved.serverUrl===settings.url&&settings.token)await setProfile(saved);}catch{feedback("connectionFeedback","Saved connection metadata is unavailable. Pair this device again; previous records remain stored.","error");}
 $("recordButton").onclick=()=>punch("TIME_IN");$("punchOutButton").onclick=()=>punch("TIME_OUT");$("scanButton").onclick=scan;$("syncButton").onclick=()=>syncNow();
 bindAction("registerStudent",registerStudent);bindAction("savePeriod",savePeriod);bindAction("saveSchoolSettings",saveSchoolSettings);bindAction("refreshDashboard",refreshDashboard);bindAction("refreshStudents",refreshRoster);$("qrGradeFilter").onchange=()=>{rosterLimit=80;renderStudentRoster();};$("studentSearch").oninput=()=>{rosterLimit=80;renderStudentRoster();};bindAction("printGradeCards",printFilteredCards);
 $("saveSettings").onclick=saveConnection;
 $("exportBackup").onclick=()=>exportBackup();$("exportLegacy").onclick=()=>exportBackup(true);$("assignLegacy").onclick=assignLegacy;
 $("restoreBackup").onclick=()=>$("restoreFile").click();$("restoreFile").onchange=()=>restoreBackup($("restoreFile").files[0]);
 window.addEventListener("online",()=>{serverReachable=null;connection();refreshRoster();refreshPeriods();refreshSchoolSettings();refreshDashboard();syncNow(false);});
 window.addEventListener("offline",()=>{serverReachable=null;connection();syncNow(false);});
 window.addEventListener("pagehide",()=>{stopScan();clearTimeout(retryTimer);});
 if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js").catch(()=>feedback("connectionFeedback","Offline page caching could not be enabled. Use HTTPS or localhost.","error"));
 if(navigator.storage?.persist){try{const granted=await navigator.storage.persist();$("storageStatus").textContent=granted?"Persistent local storage is enabled. Keep encrypted backups for device loss or browser-data deletion.":"The browser may reclaim local storage. Synchronize regularly and keep an encrypted backup.";}catch{$("storageStatus").textContent="Storage persistence could not be checked. Keep an encrypted backup.";}}
 legacyDb=await Local.open("school-attendance-local");
 const legacyEvents=await Local.all(legacyDb,"events");
 if(legacyEvents.length){$("legacyNotice").hidden=false;$("legacyCount").textContent=legacyEvents.length;}
 connection();await render();await renderPeriods();await renderStudentRoster();
 if(profile){refreshRoster();refreshPeriods();refreshSchoolSettings();refreshDashboard();syncNow(false);}
 else feedback("connectionFeedback","Pair this device with its school before recording. Any legacy records are preserved for review and encrypted export.");
 tab("attendance");
}
init().catch(e=>feedback("feedback","Initialization failed; attendance is not being saved. "+e.message,"error"));
