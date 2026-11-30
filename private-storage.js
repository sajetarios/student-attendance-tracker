'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { STUDENT_PHOTO_ROOT, TEACHER_PHOTO_ROOT } = require('./storage-paths');

async function writeDurableFile(filename, bytes) {
  const handle = await fs.open(filename, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  // Persist the directory entry where the OS supports directory fsync.
  let directory;
  try { directory = await fs.open(path.dirname(filename), 'r'); await directory.sync(); }
  catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM', 'EACCES'].includes(error.code)) throw error; }
  finally { await directory?.close(); }
}

async function storePhoto({ pool, schoolId, actorId, entityId, kind, buffer, mime, ext, adviserId }) {
  if (!['student', 'teacher'].includes(kind)) throw new Error('Invalid photo entity.');
  const learner = kind === 'student';
  const root = learner ? STUDENT_PHOTO_ROOT : TEACHER_PHOTO_ROOT;
  const client = await pool.connect();
  let newPath;
  let previous;
  let commitAttempted = false;
  try {
    await client.query('BEGIN');
    const params = [schoolId, entityId];
    let scope = '';
    if (learner && adviserId) {
      params.push(adviserId);
      scope = ` AND EXISTS(SELECT 1 FROM class_adviser_assignments ca WHERE ca.school_id=s.school_id AND ca.adviser_user_id=$3 AND ca.grade_level=s.grade_level AND ca.section=s.section)`;
    }
    const found = await client.query(learner
      ? `SELECT s.photo_path AS previous FROM students s WHERE s.school_id=$1 AND s.student_id=$2 AND s.active=TRUE${scope} FOR UPDATE OF s`
      : `SELECT teacher_photo_path AS previous FROM school_users WHERE school_id=$1 AND user_id=$2 AND role='TEACHER' FOR UPDATE`, params);
    if (!found.rowCount) { const error = new Error('Record not found in your authorized school or section.'); error.status = 404; throw error; }
    previous = found.rows[0].previous;
    const schoolDir = path.join(root, schoolId);
    await fs.mkdir(schoolDir, { recursive: true, mode: 0o700 });
    const filename = `${randomUUID()}${ext}`;
    newPath = path.join(schoolDir, filename);
    await writeDurableFile(newPath, buffer);
    const relative = `${schoolId}/${filename}`;
    await client.query(learner
      ? 'UPDATE students SET photo_path=$3,updated_at=NOW() WHERE school_id=$1 AND student_id=$2'
      : 'UPDATE school_users SET teacher_photo_path=$3,updated_at=NOW() WHERE school_id=$1 AND user_id=$2', [schoolId, entityId, relative]);
    await client.query(
      `INSERT INTO audit_logs(school_id,actor_type,actor_user_id,action,entity_type,entity_id,details)
       VALUES($1,'SCHOOL',$2,$3,$4,$5,$6::jsonb)`,
      [schoolId, actorId, learner ? 'SCHOOL_UPLOAD_STUDENT_PHOTO' : 'SCHOOL_UPLOAD_TEACHER_PHOTO', learner ? 'student' : 'school_user', entityId, JSON.stringify({ mimeType: mime, bytes: buffer.length })]
    );
    commitAttempted = true;
    await client.query('COMMIT');
    // Old bytes are removed only after the new path and audit are committed.
    if (previous) {
      const oldPath = path.resolve(root, previous);
      if (oldPath.startsWith(path.resolve(root, schoolId) + path.sep)) await fs.unlink(oldPath).catch(() => {});
    }
    return relative;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    // A lost COMMIT response is ambiguous: keep the new file in case it is now
    // referenced. An orphan is recoverable; deleting a committed photo is not.
    if (newPath && !commitAttempted) await fs.unlink(newPath).catch(() => {});
    throw error;
  } finally { client.release(); }
}

module.exports = { writeDurableFile, storePhoto };
