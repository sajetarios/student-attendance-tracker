'use strict';
const {manilaDate}=require('./staff-lunch-routes');
const textOk=(v,n=140)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=n;
const dateOk=v=>v==null||(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v);
const timeOk=v=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);

function registerSchedulingConfigRoutes(app,pool,auth){
  const {authenticateSchoolClient,requireSchoolRoles}=auth;
  const admin=requireSchoolRoles('SCHOOL_ADMIN');
  const reader=requireSchoolRoles('SCHOOL_ADMIN','DEPARTMENT_HEAD','TEACHER');

  app.get('/api/scheduling-config/operating-days',authenticateSchoolClient,reader,async(req,res)=>{
    try{
      const r=await pool.query('SELECT weekday,is_operating_day AS "isOperatingDay" FROM school_operating_days WHERE school_id=$1 ORDER BY weekday',[req.auth.schoolId]);
      res.json({days:r.rows});
    }catch(e){console.error(e.message);res.status(500).json({error:'Could not load operating days.'});}
  });
  app.put('/api/scheduling-config/operating-days',authenticateSchoolClient,admin,async(req,res)=>{
    const days=req.body?.days;
    if(!Array.isArray(days)||days.length!==7||new Set(days.map(x=>Number(x?.weekday))).size!==7||
      days.some(x=>!Number.isInteger(Number(x?.weekday))||Number(x.weekday)<0||Number(x.weekday)>6||typeof x.isOperatingDay!=='boolean'))
      return res.status(400).json({error:'Provide one operating-day setting for every day, Monday through Sunday.'});
    if(!days.some(x=>x.isOperatingDay===true))
      return res.status(400).json({error:'At least one school operating day must remain enabled.'});
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      for(const d of days) await c.query(
        `INSERT INTO school_operating_days(school_id,weekday,is_operating_day,updated_at,updated_by_user_id)
         VALUES($1,$2,$3,NOW(),$4) ON CONFLICT(school_id,weekday) DO UPDATE
         SET is_operating_day=EXCLUDED.is_operating_day,updated_at=NOW(),updated_by_user_id=EXCLUDED.updated_by_user_id`,
        [req.auth.schoolId,Number(d.weekday),d.isOperatingDay,req.auth.userId]);
      await c.query('COMMIT');
      const r=await c.query('SELECT weekday,is_operating_day AS "isOperatingDay" FROM school_operating_days WHERE school_id=$1 ORDER BY weekday',[req.auth.schoolId]);
      res.json({days:r.rows});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});console.error(e.message);res.status(500).json({error:'Could not save operating days.'});}
    finally{c.release();}
  });
  app.get('/api/scheduling-config/templates',authenticateSchoolClient,reader,async(req,res)=>{
    try{
      const r=await pool.query(
        `SELECT t.template_id AS "templateId",t.template_name AS name,t.shift_code AS "shiftCode",t.active,
          to_char(t.effective_from,'YYYY-MM-DD') AS "effectiveFrom",to_char(t.effective_to,'YYYY-MM-DD') AS "effectiveTo",
          COALESCE(json_agg(json_build_object('templatePeriodId',p.template_period_id,'order',p.period_order,
            'label',p.period_label,'startTime',to_char(p.start_time,'HH24:MI'),'endTime',to_char(p.end_time,'HH24:MI'),
            'blockType',p.block_type) ORDER BY p.period_order) FILTER(WHERE p.template_period_id IS NOT NULL),'[]'::json) AS periods
         FROM timetable_templates t LEFT JOIN timetable_template_periods p
          ON p.school_id=t.school_id AND p.template_id=t.template_id
         WHERE t.school_id=$1 GROUP BY t.template_id ORDER BY t.active DESC,t.template_name`,
        [req.auth.schoolId]);
      res.json({templates:r.rows});
    }catch(e){console.error(e.message);res.status(500).json({error:'Could not load timetable templates.'});}
  });
  app.post('/api/scheduling-config/templates',authenticateSchoolClient,admin,async(req,res)=>{
    const {name,shiftCode='REGULAR',effectiveFrom=null,effectiveTo=null,periods}=req.body||{};
    const shifts=['REGULAR','MORNING','AFTERNOON','EVENING','WEEKEND','CUSTOM'];
    const blocks=['CLASS','BREAK','LUNCH','HOMEROOM','ADVISORY','OTHER'];
    if(!textOk(name,100)||!shifts.includes(String(shiftCode).toUpperCase())||!dateOk(effectiveFrom)||!dateOk(effectiveTo)||
      (effectiveFrom&&effectiveTo&&effectiveTo<effectiveFrom)||!Array.isArray(periods)||!periods.length||periods.length>100||
      periods.some((p,i)=>!textOk(p?.label,80)||!timeOk(p?.startTime)||!timeOk(p?.endTime)||p.endTime<=p.startTime||
        !Number.isInteger(Number(p?.order??i+1))||!blocks.includes(String(p?.blockType||'CLASS').toUpperCase())))
      return res.status(400).json({error:'Provide a valid template name, date range, and ordered time blocks.'});
    const orders=periods.map((p,i)=>Number(p.order??i+1));
    if(new Set(orders).size!==orders.length) return res.status(400).json({error:'Each time block must have a unique order number.'});
    const chronological=[...periods].sort((a,b)=>a.startTime.localeCompare(b.startTime));
    for(let i=1;i<chronological.length;i++){
      if(chronological[i].startTime<chronological[i-1].endTime)
        return res.status(400).json({error:'Timetable blocks cannot overlap. Check the start and end times.'});
    }
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      const t=await c.query(
        `INSERT INTO timetable_templates(school_id,template_name,shift_code,effective_from,effective_to,created_by_user_id)
         VALUES($1,$2,$3,$4::date,$5::date,$6)
         RETURNING template_id AS "templateId",template_name AS name,shift_code AS "shiftCode",active`,
        [req.auth.schoolId,name.trim(),String(shiftCode).toUpperCase(),effectiveFrom,effectiveTo,req.auth.userId]);
      for(let i=0;i<periods.length;i++){
        const p=periods[i];
        await c.query(
          `INSERT INTO timetable_template_periods(school_id,template_id,period_order,period_label,start_time,end_time,block_type)
           VALUES($1,$2,$3,$4,$5::time,$6::time,$7)`,
          [req.auth.schoolId,t.rows[0].templateId,Number(p.order??i+1),p.label.trim(),p.startTime,p.endTime,String(p.blockType||'CLASS').toUpperCase()]);
      }
      await c.query('COMMIT');res.status(201).json({template:t.rows[0]});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});console.error(e.message);res.status(e.code==='23505'?409:400).json({error:e.code==='23505'?'Period order is duplicated in this template.':'Could not create timetable template.'});}
    finally{c.release();}
  });
  // Existing class schedules store their own times; editing a template never rewrites them.
  const { logSecurityError } = require('./auth-security');
  const UUID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  app.put('/api/scheduling-config/templates/:id',authenticateSchoolClient,admin,async(req,res)=>{
    if(!UUID_PARAM.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid template identifier.'});
    const {name,shiftCode,periods}=req.body||{};
    const normShift=String(shiftCode||'').toUpperCase();
    if(!textOk(name,100)||!['REGULAR','MORNING','AFTERNOON','EVENING','WEEKEND','CUSTOM'].includes(normShift)||
      !Array.isArray(periods)||!periods.length||periods.length>100||
      periods.some(p=>!textOk(p?.label,80)||!timeOk(p?.startTime)||!timeOk(p?.endTime)||p.endTime<=p.startTime||
      !['CLASS','BREAK','LUNCH','HOMEROOM','ADVISORY','OTHER'].includes(String(p?.blockType||'').toUpperCase())))
      return res.status(400).json({error:'Invalid template or time blocks.'});
    const ordered=[...periods].sort((a,b)=>a.startTime.localeCompare(b.startTime));
    if(ordered.some((p,i)=>i>0&&p.startTime<ordered[i-1].endTime))
      return res.status(400).json({error:'Template time blocks cannot overlap.'});
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      const updated=await c.query('UPDATE timetable_templates SET template_name=$3,shift_code=$4 WHERE school_id=$1 AND template_id=$2 AND active=TRUE RETURNING template_id',[req.auth.schoolId,req.params.id,name.trim(),normShift]);
      if(!updated.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Active template not found.'});}
      await c.query('DELETE FROM timetable_template_periods WHERE school_id=$1 AND template_id=$2',[req.auth.schoolId,req.params.id]);
      for(let i=0;i<ordered.length;i++){
        const p=ordered[i];
        await c.query('INSERT INTO timetable_template_periods(school_id,template_id,period_order,period_label,start_time,end_time,block_type) VALUES($1,$2,$3,$4,$5::time,$6::time,$7)',[req.auth.schoolId,req.params.id,i+1,p.label.trim(),p.startTime,p.endTime,String(p.blockType).toUpperCase()]);
      }
      await c.query('COMMIT');res.json({success:true});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});logSecurityError('Timetable template update failed',e);res.status(500).json({error:'Could not update template.'});}finally{c.release();}
  });
  // Archiving is reversible and never deletes timetable blocks or existing schedules.
  app.patch('/api/scheduling-config/templates/:id/archive',authenticateSchoolClient,admin,async(req,res)=>{
    if(!UUID_PARAM.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid template identifier.'});
    try{
      const result=await pool.query(
        'UPDATE timetable_templates SET active=FALSE WHERE school_id=$1 AND template_id=$2 AND active=TRUE RETURNING template_id',
        [req.auth.schoolId,req.params.id]);
      if(!result.rowCount) return res.status(404).json({error:'Active template not found.'});
      res.json({success:true,action:'archived'});
    }catch(e){logSecurityError('Timetable template archive failed',e);res.status(500).json({error:'Could not archive timetable template.'});}
  });

  app.patch('/api/scheduling-config/templates/:id/restore',authenticateSchoolClient,admin,async(req,res)=>{
    if(!UUID_PARAM.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid template identifier.'});
    try{
      const result=await pool.query(
        'UPDATE timetable_templates SET active=TRUE WHERE school_id=$1 AND template_id=$2 AND active=FALSE RETURNING template_id',
        [req.auth.schoolId,req.params.id]);
      if(!result.rowCount) return res.status(404).json({error:'Archived template not found.'});
      res.json({success:true,action:'restored'});
    }catch(e){logSecurityError('Timetable template restore failed',e);res.status(500).json({error:'Could not restore timetable template.'});}
  });

  // Delete is permanent and allowed only for unused templates. Referenced templates
  // must be archived instead so class schedules retain their historical references.
  app.delete('/api/scheduling-config/templates/:id',authenticateSchoolClient,admin,async(req,res)=>{
    if(!UUID_PARAM.test(String(req.params.id||'')))return res.status(400).json({error:'Invalid template identifier.'});
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      const existing=await c.query('SELECT template_id FROM timetable_templates WHERE school_id=$1 AND template_id=$2 FOR UPDATE',[req.auth.schoolId,req.params.id]);
      if(!existing.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Template not found.'});}
      const used=await c.query('SELECT 1 FROM class_periods WHERE school_id=$1 AND timetable_template_id=$2 LIMIT 1',[req.auth.schoolId,req.params.id]);
      if(used.rowCount){
        await c.query('ROLLBACK');
        return res.status(409).json({error:'This template is used by class schedules and cannot be permanently deleted. Archive it instead; archived templates can be restored.'});
      }
      await c.query('DELETE FROM timetable_template_periods WHERE school_id=$1 AND template_id=$2',[req.auth.schoolId,req.params.id]);
      await c.query('DELETE FROM timetable_templates WHERE school_id=$1 AND template_id=$2',[req.auth.schoolId,req.params.id]);
      await c.query('COMMIT');res.json({success:true,action:'deleted'});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});logSecurityError('Timetable template delete failed',e);res.status(500).json({error:'Could not delete template.'});}finally{c.release();}
  });
  app.get('/api/scheduling-config/calendar-exceptions',authenticateSchoolClient,reader,async(req,res)=>{
    const from=req.query.from||manilaDate(),to=req.query.to||from;
    if(!dateOk(from)||!dateOk(to)||!from||!to||to<from)return res.status(400).json({error:'Provide a valid date range.'});
    try{
      const r=await pool.query(
        `SELECT e.exception_id AS "exceptionId",to_char(e.calendar_date,'YYYY-MM-DD') AS date,e.title,
          e.exception_type AS type,e.notes,to_char(e.dismissal_time,'HH24:MI') AS "dismissalTime",
          to_char(e.resumption_time,'HH24:MI') AS "resumptionTime", to_char(e.suspension_time,'HH24:MI') AS "suspensionTime",e.memo_id AS "memoId",m.title AS "memoTitle",
          COALESCE(array_agg(ep.period_id) FILTER(WHERE ep.period_id IS NOT NULL),'{}') AS "periodIds",
          COALESCE(json_agg(json_build_object('periodId',p.period_id,'periodName',p.period_name,'gradeLevel',p.grade_level,'section',p.section)
            ORDER BY p.grade_level,p.section,p.start_time) FILTER(WHERE p.period_id IS NOT NULL),'[]'::json) AS schedules
         FROM school_calendar_exceptions e
         LEFT JOIN school_memoranda m ON m.school_id=e.school_id AND m.memo_id=e.memo_id
         LEFT JOIN school_calendar_exception_periods ep ON ep.school_id=e.school_id AND ep.exception_id=e.exception_id
         LEFT JOIN class_periods p ON p.school_id=ep.school_id AND p.period_id=ep.period_id
         WHERE e.school_id=$1 AND e.calendar_date BETWEEN $2::date AND $3::date
         GROUP BY e.exception_id,m.memo_id ORDER BY e.calendar_date`,
        [req.auth.schoolId,from,to]);res.json({exceptions:r.rows});
    }catch(e){console.error(e.message);res.status(500).json({error:'Could not load calendar exceptions.'});}
  });
  app.post('/api/scheduling-config/calendar-exceptions',authenticateSchoolClient,admin,async(req,res)=>{
    const {date,title,type,notes=null,dismissalTime=null,suspensionTime=null,memoId=null,periodIds=[],exceptionId=null}=req.body||{};
    const kind=String(type||'').toUpperCase(),allowed=['CLOSED','OPEN','SPECIAL_CLASS','SHORTENED_DAY','CLASS_SUSPENSION'];
    if((exceptionId!==null&&!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(exceptionId))||!dateOk(date)||!date||!textOk(title)||!allowed.includes(kind)||!Array.isArray(periodIds)||periodIds.length>200||(notes!=null&&(typeof notes!=='string'||notes.length>500))||
      (kind==='SHORTENED_DAY'?!timeOk(dismissalTime):Boolean(dismissalTime))||
      (kind==='CLASS_SUSPENSION'?(suspensionTime!=null&&suspensionTime!==''&&!timeOk(suspensionTime)||!memoId||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(memoId)) : Boolean(suspensionTime))||
      (memoId!=null&&memoId!==''&&!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(memoId))||
      (['OPEN','SPECIAL_CLASS'].includes(kind)&&!periodIds.length)||
      (!['OPEN','SPECIAL_CLASS'].includes(kind)&&periodIds.length))
      return res.status(400).json({error:'Choose a valid date and title. Additional operating and special-class days require selected schedules; shortened days require a dismissal time.'});
    const ids=[...new Set(periodIds)];
    if(ids.some(id=>typeof id!=='string'||!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(id))||ids.length!==periodIds.length)
      return res.status(400).json({error:'One or more selected class schedules are invalid.'});
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1::text), 16016)',[req.auth.schoolId]);
      const managed=await c.query(`SELECT 1 FROM school_memoranda m WHERE m.school_id=$1 AND m.suspension_scope IS NOT NULL AND (
        m.memo_id=$4::uuid OR EXISTS(SELECT 1 FROM school_calendar_exceptions e WHERE e.school_id=m.school_id AND e.memo_id=m.memo_id AND e.exception_id=$3::uuid)
        OR (m.suspension_scope IN ('LEARNERS','COMBINED') AND m.archived_at IS NULL AND $2::date BETWEEN m.effective_date AND LEAST(COALESCE(m.end_date,'infinity'::date),m.resumed_on-1))) LIMIT 1`,
        [req.auth.schoolId,date,exceptionId,memoId||null]);
      if(managed.rowCount){await c.query('ROLLBACK');return res.status(409).json({error:'The Principal manages this suspension through the original memorandum.'});}
      if(memoId){
        const memo=await c.query(`SELECT category,audience FROM school_memoranda
         WHERE school_id=$1 AND memo_id=$2 AND archived_at IS NULL
           AND effective_date<=$3::date AND (end_date IS NULL OR end_date>=$3::date)`,[req.auth.schoolId,memoId,date]);
        if(!memo.rowCount||(kind==='CLASS_SUSPENSION'&&
            (memo.rows[0].category!=='CLASS_SUSPENSION'||memo.rows[0].audience!=='ALL_USERS'))){
          await c.query('ROLLBACK');
          return res.status(409).json({error:'Choose an active Principal memorandum covering this date. Learner suspensions require an all-users Class Suspension notice.'});
        }
      }
      if(ids.length){
        const valid=await c.query('SELECT period_id FROM class_periods WHERE school_id=$1 AND active=TRUE AND period_id=ANY($2::uuid[]) AND (effective_from IS NULL OR effective_from<=$3::date) AND (effective_to IS NULL OR effective_to>=$3::date)',[req.auth.schoolId,ids,date]);
        if(valid.rowCount!==ids.length){await c.query('ROLLBACK');return res.status(400).json({error:'One or more selected schedules are inactive, outside their effective dates, or belong to another school.'});}
      }
      const saved=exceptionId
        ? await c.query(
          `UPDATE school_calendar_exceptions SET calendar_date=$3::date,title=$4,exception_type=$5,notes=$6,
             dismissal_time=$7::time,suspension_time=$8::time,memo_id=$9::uuid,updated_at=NOW()
           WHERE school_id=$1 AND exception_id=$2
           RETURNING exception_id AS "exceptionId",to_char(calendar_date,'YYYY-MM-DD') AS date,title,
            exception_type AS type,notes,to_char(dismissal_time,'HH24:MI') AS "dismissalTime"`,
          [req.auth.schoolId,exceptionId,date,title.trim(),kind,notes,dismissalTime,suspensionTime||null,memoId||null])
        : await c.query(
          `INSERT INTO school_calendar_exceptions(school_id,calendar_date,title,exception_type,notes,created_by_user_id,dismissal_time,suspension_time,memo_id)
           VALUES($1,$2::date,$3,$4,$5,$6,$7::time,$8::time,$9::uuid)
           ON CONFLICT(school_id,calendar_date) DO NOTHING
           RETURNING exception_id AS "exceptionId",to_char(calendar_date,'YYYY-MM-DD') AS date,title,
            exception_type AS type,notes,to_char(dismissal_time,'HH24:MI') AS "dismissalTime"`,
          [req.auth.schoolId,date,title.trim(),kind,notes,req.auth.userId,dismissalTime,suspensionTime||null,memoId||null]);
      if(!saved.rowCount){await c.query('ROLLBACK');return res.status(exceptionId?404:409).json({error:exceptionId?'Calendar exception not found.':'This date already has a school calendar exception. Edit the saved date instead of creating a competing record.'});}
      await c.query('DELETE FROM school_calendar_exception_periods WHERE school_id=$1 AND exception_id=$2',[req.auth.schoolId,saved.rows[0].exceptionId]);
      for(const id of ids) await c.query('INSERT INTO school_calendar_exception_periods(school_id,exception_id,period_id) VALUES($1,$2,$3)',[req.auth.schoolId,saved.rows[0].exceptionId,id]);
      await c.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
        VALUES($1,'SCHOOL',$2,'SAVE_CALENDAR_EXCEPTION','school_calendar_exception',$3,$4::jsonb)`,
        [req.auth.schoolId,req.auth.userId,saved.rows[0].exceptionId,JSON.stringify({date,kind,suspensionTime:suspensionTime||null,memoId:memoId||null})]);
      await c.query('COMMIT');res.status(201).json({exception:saved.rows[0]});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});console.error(e.message);res.status(e.code==='23505'?409:500).json({error:e.code==='23505'?'Another calendar exception already exists on that date.':'Could not save calendar exception.'});}
    finally{c.release();}
  });
  app.delete('/api/scheduling-config/calendar-exceptions/:exceptionId',authenticateSchoolClient,admin,async(req,res)=>{
    if(!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(req.params.exceptionId))
      return res.status(400).json({error:'Invalid calendar exception.'});
    const c=await pool.connect();
    try{
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1::text), 16016)',[req.auth.schoolId]);
      const r=await c.query('DELETE FROM school_calendar_exceptions WHERE school_id=$1 AND exception_id=$2 AND NOT EXISTS(SELECT 1 FROM school_memoranda m WHERE m.school_id=$1 AND m.memo_id=school_calendar_exceptions.memo_id AND m.suspension_scope IS NOT NULL) RETURNING exception_id,calendar_date,exception_type,memo_id',[req.auth.schoolId,req.params.exceptionId]);
      if(!r.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Calendar exception not found.'});}
      const row=r.rows[0];
      await c.query(`INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
        VALUES($1,'SCHOOL',$2,'DELETE_CALENDAR_EXCEPTION','school_calendar_exception',$3,$4::jsonb)`,
        [req.auth.schoolId,req.auth.userId,row.exception_id,JSON.stringify({date:row.calendar_date,type:row.exception_type,memoId:row.memo_id})]);
      await c.query('COMMIT');res.json({ok:true});
    }catch(e){await c.query('ROLLBACK').catch(()=>{});console.error(e.message);res.status(500).json({error:'Could not delete calendar exception.'});}
    finally{c.release();}
  });
}
module.exports={registerSchedulingConfigRoutes};
