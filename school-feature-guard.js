'use strict';
// Entitlement checks are server-side; unassigned legacy schools retain rollout access
// with an explicit auditable response marker so coverage gaps remain visible.
const loggedLegacySchools = new Set();
function requireSchoolFeature(pool, feature) {
 return async (req,res,next) => {
  if(!req.auth?.schoolId)return res.status(401).json({error:'School authentication required.'});
  try {
   const r=await pool.query(`SELECT p.features,ss.overrides,ss.status,ss.ends_at
     FROM school_subscriptions ss JOIN platform_plans p ON p.plan_id=ss.plan_id
     WHERE ss.school_id=$1`,[req.auth.schoolId]);
   if(!r.rowCount){
    if(typeof res.setHeader==='function')res.setHeader('X-Attendigo-Feature-Mode','legacy-unassigned');
    if(!loggedLegacySchools.has(req.auth.schoolId)){
     if(loggedLegacySchools.size>500)loggedLegacySchools.clear();
     loggedLegacySchools.add(req.auth.schoolId);
     console.warn('Feature guard legacy rollout pass-through (no subscription row):',req.auth.schoolId,feature);
    }
    return next(); // Existing schools must not be locked out during rollout.
   }
   const row=r.rows[0];
   if(typeof res.setHeader==='function')res.setHeader('X-Attendigo-Feature-Mode','subscription');
   const allowed=Object.hasOwn(row.overrides,feature)?row.overrides[feature]:row.features[feature];
   if(allowed!==true)return res.status(403).json({error:'This feature is not included in your school subscription.',feature});
   if(['EXPIRED','SUSPENDED'].includes(row.status)||(row.ends_at && new Date(row.ends_at).getTime()<=Date.now()))
    return res.status(403).json({error:'This subscription needs renewal before this feature can be used.',feature});
   return next();
  }catch(err){console.error('Feature access check:',err.message);return res.status(503).json({error:'Feature access temporarily unavailable.'});}
 };
}
module.exports={requireSchoolFeature};
