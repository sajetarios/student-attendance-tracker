'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

function contained(root, filename) {
  const relative = path.relative(root, filename);
  return Boolean(relative) && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
function unsafePath() {
  return Object.assign(new Error('Invalid stored report path.'), { code: 'UNSAFE_REPORT_PATH' });
}
async function readLegacyReport(storageRoot, storedPath, baseDirectory) {
  if (typeof storedPath !== 'string' || !storedPath || storedPath.includes('\0')) throw unsafePath();
  const root = path.resolve(storageRoot);
  const filename = path.resolve(baseDirectory, storedPath);
  if (!contained(root, filename)) throw unsafePath();
  const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(filename)]);
  if (!contained(realRoot, realFile)) throw unsafePath();
  const handle = await fs.open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw unsafePath();
    return await handle.readFile();
  } finally { await handle.close(); }
}
function attachmentName(value) {
  return path.basename(String(value || 'submitted-sf2.xlsx')).replace(/[^\x20-\x7e]|["\\]/g, '_').slice(0, 200);
}
module.exports = { readLegacyReport, attachmentName };
