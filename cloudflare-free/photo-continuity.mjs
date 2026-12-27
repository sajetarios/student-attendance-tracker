// Operator-only check. Require a complete, cross-school view. Never return a
// path, subject identifier or image. An incomplete check cannot clear cutover.
const sql = `
SELECT
  NOT row_security_active('students'::regclass)
  AND NOT row_security_active('school_users'::regclass)
  AND NOT row_security_active('official_profile_photos'::regclass) AS complete_view,
  NOT EXISTS (
    SELECT 1 FROM students s
    WHERE s.photo_path IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM official_profile_photos p
      WHERE p.school_id=s.school_id AND p.subject_kind='STUDENT'
        AND p.subject_id=s.student_id::text AND octet_length(p.image_data)>0
    )
  ) AS students_covered,
  NOT EXISTS (
    SELECT 1 FROM school_users u
    WHERE u.teacher_photo_path IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM official_profile_photos p
      WHERE p.school_id=u.school_id AND p.subject_kind='STAFF'
        AND p.subject_id=u.user_id::text AND octet_length(p.image_data)>0
    )
  ) AS staff_covered`;

export async function checkPhotoContinuity(pool) {
  try {
    const {rows}=await pool.query({text:sql,query_timeout:5000});
    if(rows.length!==1||rows[0].complete_view!==true)return {verified:false};
    const {students_covered,staff_covered}=rows[0];
    if(typeof students_covered!=='boolean'||typeof staff_covered!=='boolean')return {verified:false};
    return {verified:students_covered&&staff_covered,studentsCovered:students_covered,staffCovered:staff_covered};
  }catch{return {verified:false}}
}
