'use strict';
require('dotenv').config();
const path = require('node:path');
const { createBackup } = require('./backup-tools');

async function main() {
  const output = process.argv[2];
  if (!output || process.argv.length !== 3) throw new Error('Usage: node scripts/backup.js <new-backup-directory>');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const result = await createBackup({
    databaseUrl: process.env.DATABASE_URL,
    storageRoot: process.env.STORAGE_DIR || path.join(__dirname, '..', 'storage'),
    output, passphrase: process.env.ATTENDIGO_BACKUP_PASSPHRASE,
    maintenance: process.env.ATTENDIGO_MAINTENANCE === 'YES'
  });
  console.log(`Encrypted backup complete: ${result.output}. ${result.files} file(s), including the database. A successful restore drill is required before treating this backup as verified.`);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
