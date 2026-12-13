'use strict';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function problem(message,status=400){return Object.assign(new Error(message),{policyStatus:status});}
function readPolicy(headers){
 const scope=headers['x-suspension-scope']||'LEARNERS';
 const arrangement=headers['x-work-arrangement']||'SUSPENDED';
 const essential=[...new Set(String(headers['x-essential-personnel']||'').split(',').filter(Boolean))];
 const supersedes=headers['x-replaces-memo']||null;
 if(!['LEARNERS','PERSONNEL','COMBINED'].includes(scope)||!['SUSPENDED','REMOTE'].includes(arrangement)||
   essential.length>200||!essential.every(id=>UUID.test(id))||(supersedes&&!UUID.test(supersedes))||
   (scope==='LEARNERS'&&(essential.length||arrangement==='REMOTE')))throw problem('Choose a valid scope, work arrangement and essential personnel.');
 return {scope,arrangement,essential,supersedes};
}
const lockSchool=(db,school)=>db.query('SELECT pg_advisory_xact_lock(hashtext($1::text),16016)',[school]);
async function project(db,school,id){
 return db.query(`INSERT INTO school_calendar_exceptions(school_id,calendar_date,title,exception_type,notes,created_by_user_id,suspension_time,memo_id,updated_at,resumption_time)
 SELECT m.school_id,d::date,left(m.title,140),'CLASS_SUSPENSION',left(m.summary,500),m.published_by,CASE WHEN d::date=m.effective_date THEN m.suspension_start END,m.memo_id,m.published_at,CASE WHEN d::date=m.resumed_on THEN m.resumed_at_time END
 FROM school_memoranda m CROSS JOIN LATERAL generate_series(m.effective_date,
 LEAST(COALESCE(m.end_date,GREATEST(m.effective_date,(NOW() AT TIME ZONE 'Asia/Manila')::date)+366),m.resumed_on-CASE WHEN m.resumed_at_time IS NULL THEN 1 ELSE 0 END),interval '1 day') d
 WHERE m.school_id=$1 AND m.memo_id=$2 AND m.suspension_scope IN ('LEARNERS','COMBINED') AND m.archived_at IS NULL
 ON CONFLICT(school_id,calendar_date) DO NOTHING`,[school,id]);
}
async function refreshIndefinite(pool){
 const rows=await pool.query("SELECT school_id,memo_id FROM school_memoranda WHERE suspension_scope IN ('LEARNERS','COMBINED') AND end_date IS NULL AND (resumed_on IS NULL OR resumed_on>=(NOW() AT TIME ZONE 'Asia/Manila')::date) AND archived_at IS NULL");
 for(const row of rows.rows){
  const c=await pool.connect();
  try{await c.query('BEGIN');await lockSchool(c,row.school_id);await project(c,row.school_id,row.memo_id);await c.query('COMMIT');}
  catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
 }
}
async function endPolicy(db,school,actor,id,date,reason,time=null){
 const result=await db.query(`UPDATE school_memoranda SET resumed_on=$3::date,resumed_at_time=$4::time
 WHERE school_id=$1 AND memo_id=$2 AND suspension_scope IS NOT NULL AND archived_at IS NULL AND resumed_on IS NULL
 AND (end_date IS NULL OR end_date >= $3::date-1)
 AND ($4::time IS NULL OR suspension_start IS NULL OR effective_date < $3::date OR $4::time>suspension_start)
 AND (($3::date+$4::time)>(NOW() AT TIME ZONE 'Asia/Manila') OR $3::date>(NOW() AT TIME ZONE 'Asia/Manila')::date OR
 ($3::date=(NOW() AT TIME ZONE 'Asia/Manila')::date AND (effective_date>$3::date OR
 (effective_date=$3::date AND suspension_start>(NOW() AT TIME ZONE 'Asia/Manila')::time))))
 RETURNING title,audience`,[school,id,date,time]);
 if(!result.rowCount)throw problem('Select an active directive and a prospective resumption date. For today, choose a resumption time that is still ahead.',409);
 await db.query('DELETE FROM school_calendar_exceptions WHERE school_id=$1 AND memo_id=$2 AND calendar_date>=($3::date+CASE WHEN $4::time IS NULL THEN 0 ELSE 1 END)',[school,id,date,time]);
 if(time)await db.query('UPDATE school_calendar_exceptions SET resumption_time=$4 WHERE school_id=$1 AND memo_id=$2 AND calendar_date=$3',[school,id,date,time]);
 await db.query(`INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action,detail)
 VALUES($1,$2,$3,'RESUMPTION',jsonb_build_object('effectiveOn',$4::text,'reason',$5::text,'time',$6::text))`,[school,id,actor,date,reason,time]);
 return result.rows[0];
}
async function planPolicy(db,school,date,end,cutoff,p){
 if(p.essential.length){
  const staff=await db.query("SELECT user_id FROM school_users WHERE school_id=$1 AND active AND role<>'PARENT' AND user_id=ANY($2::uuid[])",[school,p.essential]);
  if(staff.rowCount!==p.essential.length)throw problem('Select active personnel from this school.');
 }
 const clash=await db.query(`SELECT 1 FROM school_memoranda WHERE school_id=$1 AND suspension_scope IS NOT NULL
 AND archived_at IS NULL AND ($5::uuid IS NULL OR memo_id<>$5::uuid) AND effective_date<=COALESCE($3::date,'infinity'::date)
 AND LEAST(COALESCE(end_date,'infinity'::date),resumed_on-CASE WHEN resumed_at_time IS NULL THEN 1 ELSE 0 END)>=$2::date AND (suspension_scope=$4 OR suspension_scope='COMBINED' OR $4='COMBINED')
 UNION ALL SELECT 1 FROM school_calendar_exceptions WHERE school_id=$1 AND $4<>'PERSONNEL'
 AND exception_type<>'CLOSED' AND ($5::uuid IS NULL OR memo_id IS DISTINCT FROM $5::uuid) AND calendar_date BETWEEN $2::date AND COALESCE($3::date,'infinity'::date) LIMIT 1`,[school,date,end||null,p.scope,p.excludeMemo||null]);
 if(clash.rowCount)throw problem('Another directive or calendar exception covers this period. Amend the existing directive or adjust the dates.',409);
 const result=await db.query(`SELECT
 (SELECT count(*)::int FROM school_users WHERE school_id=$1 AND active AND role<>'PARENT' AND NOT(user_id=ANY($2::uuid[]))) AS personnel,
 (SELECT count(DISTINCT cp.period_id)::int FROM class_periods cp
 CROSS JOIN generate_series($3::date,COALESCE($4::date,$3::date+6),interval '1 day') d
 LEFT JOIN schedule_day_adjustments adj ON adj.school_id=cp.school_id AND adj.period_id=cp.period_id AND adj.school_date=d::date
 WHERE cp.school_id=$1 AND cp.active AND (cp.effective_to IS NULL OR cp.effective_to>=d::date)
 AND (cp.effective_from IS NULL OR cp.effective_from<=d::date) AND COALESCE(adj.adjustment_type,'')<>'CANCEL'
 AND ($5::time IS NULL OR d::date>$3::date OR COALESCE(adj.end_time,cp.end_time)>$5::time)
 AND (adj.adjustment_id IS NOT NULL OR EXISTS(SELECT 1 FROM class_period_days pd WHERE pd.school_id=$1 AND pd.period_id=cp.period_id AND pd.weekday=EXTRACT(DOW FROM d)))
 AND NOT EXISTS(SELECT 1 FROM school_calendar_exceptions e WHERE e.school_id=$1 AND e.calendar_date=d::date AND e.exception_type='CLOSED')) AS periods`,
 [school,p.essential,date,end||null,cutoff||null]);
 return {personnel:p.scope==='LEARNERS'?0:result.rows[0].personnel,periods:p.scope==='PERSONNEL'?0:result.rows[0].periods};
}
// A correction is a Principal-authorized repair of an incorrectly recorded directive,
 // not a new publication or prospective resumption. Caller holds the school transaction lock.
 async function correctPolicy(db,school,actor,id,input){
  const found=await db.query(`SELECT m.title,m.audience,m.suspension_scope AS scope,m.work_arrangement AS arrangement,
   to_char(m.effective_date,'YYYY-MM-DD') AS date,to_char(m.end_date,'YYYY-MM-DD') AS "endDate",
   to_char(m.suspension_start,'HH24:MI') AS cutoff,m.essential_ids AS essential,
   m.archived_at,m.resumed_on,
   (SELECT a.audit_id::text FROM school_memo_audit a WHERE a.school_id=m.school_id AND a.memo_id=m.memo_id
    AND a.action='RECONCILED' AND a.detail->>'kind'='SUSPENSION_CORRECTION'
    ORDER BY a.created_at DESC,a.audit_id DESC LIMIT 1) AS revision
   FROM school_memoranda m WHERE m.school_id=$1 AND m.memo_id=$2 AND m.category='CLASS_SUSPENSION' FOR UPDATE OF m`,[school,id]);
  const old=found.rows[0];
  if(!old||old.archived_at)throw problem('Published suspension not found in this school.',404);
  if(old.resumed_on)throw problem('This suspension has already been lifted. Its recorded resumption must be preserved; use the existing review process.',409);
  if((old.revision||null)!==input.expectedRevision)throw problem('The directive was corrected by another session. Refresh the memorandum and try again.',409);
  if(input.scope!=='PERSONNEL'&&old.audience!=='ALL_USERS')throw problem('A learner suspension must be issued to all school users. Use an appropriately addressed directive.',409);
  const before={scope:old.scope,arrangement:old.arrangement,date:old.date,endDate:old.endDate,cutoff:old.cutoff,essential:[...(old.essential||[])].sort()};
  const after={scope:input.scope,arrangement:input.scope==='LEARNERS'?null:input.arrangement,date:input.date,endDate:input.endDate,cutoff:input.cutoff,essential:[...input.essential].sort()};
  const classChanged=(before.scope==='PERSONNEL')!==(after.scope==='PERSONNEL')||
   before.date!==after.date||before.endDate!==after.endDate||before.cutoff!==after.cutoff;
  if(classChanged){
   const linked=await db.query('SELECT 1 FROM schedule_day_adjustments WHERE school_id=$1 AND memo_id=$2 LIMIT 1',[school,id]);
   if(linked.rowCount)throw problem('This memorandum has individual class schedule changes. Resolve those linked adjustments before correcting the learner schedule.',409);
  }
  await planPolicy(db,school,after.date,after.endDate,after.cutoff,{scope:after.scope,essential:after.essential,excludeMemo:id});
  const previousCalendar=await db.query(`SELECT calendar_date::text AS date,to_char(suspension_time,'HH24:MI') AS cutoff
    FROM school_calendar_exceptions WHERE school_id=$1 AND memo_id=$2 AND exception_type='CLASS_SUSPENSION' ORDER BY calendar_date`,[school,id]);
  const changed=JSON.stringify(before)!==JSON.stringify(after);
  if(changed)await db.query(`UPDATE school_memoranda SET suspension_scope=$3,work_arrangement=$4,
    effective_date=$5::date,end_date=$6::date,suspension_start=$7::time,essential_ids=$8::uuid[]
    WHERE school_id=$1 AND memo_id=$2`,[school,id,after.scope,after.arrangement,after.date,after.endDate,after.cutoff,after.essential]);
  const removed=await db.query(`DELETE FROM school_calendar_exceptions WHERE school_id=$1 AND memo_id=$2
    AND exception_type='CLASS_SUSPENSION' AND ($3='PERSONNEL' OR calendar_date<$4::date OR ($5::date IS NOT NULL AND calendar_date>$5::date))`,[school,id,after.scope,after.date,after.endDate]);
  const updated=await db.query(`UPDATE school_calendar_exceptions SET suspension_time=CASE WHEN calendar_date=$4::date THEN $3::time ELSE NULL END,updated_at=NOW()
    WHERE school_id=$1 AND memo_id=$2 AND exception_type='CLASS_SUSPENSION' AND suspension_time IS DISTINCT FROM (CASE WHEN calendar_date=$4::date THEN $3::time ELSE NULL END)`,[school,id,after.cutoff,after.date]);
  const projected=await project(db,school,id);
  if(!changed&&!removed.rowCount&&!updated.rowCount&&!projected.rowCount)return {alreadyCurrent:true,title:old.title};
  const audit=await db.query(`INSERT INTO school_memo_audit(school_id,memo_id,actor_user_id,action,detail)
   VALUES($1,$2,$3,'RECONCILED',$4::jsonb) RETURNING audit_id::text AS revision`,[school,id,actor,JSON.stringify({
    kind:'SUSPENSION_CORRECTION',reason:input.reason,before,after,previousCalendar:previousCalendar.rows,
    removedCalendar:removed.rowCount,updatedCalendar:updated.rowCount,addedCalendar:projected.rowCount
   })]);
  return {title:old.title,revision:audit.rows[0].revision,after,alreadyCurrent:false};
 }
 module.exports={readPolicy,endPolicy,project,planPolicy,lockSchool,refreshIndefinite,problem,correctPolicy};
