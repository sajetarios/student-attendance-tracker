'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {checkEnvironment}=require('../scripts/lunch-qr-acceptance');
const {checkedSettings}=require('../scripts/production-backup-recovery-gate');
const key=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'der'}).toString('base64');
const env={ATTENDIGO_ACCEPTANCE_ONLY:'1',ATTENDIGO_PRIMARY_DATABASE:'render',DATABASE_URL:'postgres://acceptance:synthetic@acceptance-db:5432/attendigo_lunch_acceptance',ACCEPTANCE_TEST_PASSWORD:'SyntheticOnly-12345678',ACCEPTANCE_LATITUDE:'6.9',ACCEPTANCE_LONGITUDE:'126.2',ACCEPTANCE_AM_IN:'07:00',ACCEPTANCE_AM_OUT:'12:00',ACCEPTANCE_PM_IN:'13:00',ACCEPTANCE_PM_OUT:'16:00',ATTENDIGO_OFFLINE_SIGNING_KEY:key};
test('acceptance accepts only explicitly isolated local test DB and valid schedule',()=>{
  assert.equal(checkEnvironment(env).hours.AM_OUT,'12:00');
  for(const change of [{ATTENDIGO_ACCEPTANCE_ONLY:'0'},{DATABASE_URL:'postgres://acceptance:test@remote.example/attendigo_lunch_acceptance'},{DATABASE_URL:'postgres://acceptance:test@localhost/postgres'},{SUPABASE_DATABASE_URL:'present'},{ACCEPTANCE_PM_IN:'11:00'},{ACCEPTANCE_LATITUDE:''},{ATTENDIGO_OFFLINE_SIGNING_KEY:''}])assert.throws(()=>checkEnvironment({...env,...change}));
});
const recovery={ATTENDIGO_PRIMARY_DATABASE:'supabase',SUPABASE_DATABASE_URL:'postgres://postgres:synthetic@db.phnsdwinavsvhfuwltkw.supabase.co:5432/postgres',ATTENDIGO_BACKUP_KEY_BASE64:Buffer.alloc(32,42).toString('base64'),ATTENDIGO_BACKUP_APPROVED_HOST:'backup.example.org',ATTENDIGO_BACKUP_SIGNED_PUT_URL:'https://backup.example.org/date.attbk?put=signed',ATTENDIGO_BACKUP_SIGNED_GET_URL:'https://backup.example.org/date.attbk?get=signed',ATTENDIGO_RESTORE_TEST_DATABASE_URL:'postgres://acceptance:test@localhost:5432/attendigo_restore_test'};
test('backup gate refuses wrong source, remote restore, mismatched object or unapproved storage',()=>{
  assert.ok(checkedSettings(recovery).readUrl);
  for(const change of [{ATTENDIGO_PRIMARY_DATABASE:'render'},{SUPABASE_DATABASE_URL:'postgres://postgres:fake@other.example/postgres'},{ATTENDIGO_RESTORE_TEST_DATABASE_URL:'postgres://postgres:fake@remote.example/attendigo_restore_test'},{ATTENDIGO_RESTORE_TEST_DATABASE_URL:'postgres://postgres:fake@localhost/postgres'},{ATTENDIGO_BACKUP_SIGNED_GET_URL:'https://backup.example.org/different.attbk?get=signed'},{ATTENDIGO_BACKUP_SIGNED_PUT_URL:'http://backup.example.org/date.attbk?put=signed'},{ATTENDIGO_BACKUP_KEY_BASE64:'abc'}])assert.throws(()=>checkedSettings({...recovery,...change}));
});
