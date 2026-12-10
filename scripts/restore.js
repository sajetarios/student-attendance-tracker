'use strict';
require('dotenv').config();
const { restoreBackup } = require('./backup-tools');

async function main() {
  const input = process.argv[2];
  if (!input || process.argv.length !== 3) throw new Error('Usage: node scripts/restore.js <encrypted-backup-directory>');
  if (!process.env.RESTORE_DATABASE_URL || !process.env.RESTORE_STORAGE_DIR) throw new Error('Set RESTORE_DATABASE_URL to a new empty database and RESTORE_STORAGE_DIR to a new directory.');
  const result = await restoreBackup({
    databaseUrl: process.env.RESTORE_DATABASE_URL,
    storageRoot: process.env.RESTORE_STORAGE_DIR,
    input, passphrase: process.env.ATTENDIGO_BACKUP_PASSPHRASE,
    confirmDatabase: process.env.CONFIRM_RESTORE_DATABASE,
    maintenance: process.env.ATTENDIGO_MAINTENANCE === 'YES'
  });
  console.log(`Restore verified: database ${result.databaseName}, ${result.restoredFiles} file(s), storage ${result.storageRoot}. All restored sessions and device credentials were revoked. Point the stopped application at these destinations, run the migration check, sign in again, re-pair attendance devices, and verify a stored report before reopening.`);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
