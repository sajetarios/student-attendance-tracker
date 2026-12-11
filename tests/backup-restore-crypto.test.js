'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {parseDb,postgresEnv,encryptArchive,decryptArchive}=require('../scripts/verified-database-backup');
test('encrypted backup round-trip verifies content without writing plaintext externally',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-backup-test-'));
 const secret=crypto.randomBytes(32);
 try{
  const original=crypto.randomBytes(16000),plain=path.join(dir,'source.dump');
  const encrypted=path.join(dir,'backup.attbk'),recovered=path.join(dir,'recovered.dump');
  await fs.writeFile(plain,original);
  await encryptArchive(plain,encrypted,secret);
  const raw=await fs.readFile(encrypted);
  assert.equal(raw.includes(original.subarray(0,32)),false);
  await decryptArchive(encrypted,recovered,secret);
  assert.deepEqual(await fs.readFile(recovered),original);
  await fs.unlink(recovered);
  raw[raw.length-19]^=0xff;
  await fs.writeFile(encrypted,raw);
  await assert.rejects(decryptArchive(encrypted,recovered,secret),/authenticate|Unsupported state|decrypt/i);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('backup target parser accepts only explicit Postgres URLs and controls password exposure',()=>{
 assert.throws(()=>parseDb('https://untrusted.example/data'),/PostgreSQL URL/);
 assert.throws(()=>parseDb('postgres://dbhost'),/Incomplete PostgreSQL/);
 const u=parseDb('postgres://teacher:%23secret@localhost:5432/school_attendance_test');
 const env=postgresEnv(u);
 assert.equal(env.PGHOST,'localhost');
 assert.equal(env.PGPASSWORD,'#secret');
 assert.equal(env.PGSSLMODE,'disable');
});

test('independent backup readback compares exact bytes and rejects unrelated destinations, corruption and overwrite',async()=>{
 const {readbackArchive,checkedReadbackUrls}=require('../scripts/verified-database-backup');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-readback-'));
 const bytes=crypto.randomBytes(4096),source=path.join(dir,'source.attbk'),destination=path.join(dir,'received.attbk');
 const putUrl='https://private-storage.example/backup/unique.attbk?signature=put';
 const getUrl='https://private-storage.example/backup/unique.attbk?signature=get';
 try{
  await fs.writeFile(source,bytes);
  assert.throws(()=>checkedReadbackUrls(putUrl,'https://other.example/backup/unique.attbk?signature=get'),/same independent object/);
  assert.throws(()=>checkedReadbackUrls(putUrl,'https://private-storage.example/backup/other.attbk?signature=get'),/same independent object/);
  const base={source,destination,putUrl,getUrl};
  await assert.rejects(readbackArchive({...base,fetcher:async()=>new Response(Buffer.alloc(bytes.length))}),/checksum mismatch/);
  await assert.rejects(fs.stat(destination),{code:'ENOENT'});
  await assert.rejects(readbackArchive({...base,fetcher:async()=>new Response(Buffer.alloc(bytes.length+1))}),/exceeds/);
  const verified=await readbackArchive({...base,fetcher:async(url,options)=>{
   assert.equal(url,getUrl);assert.equal(options.redirect,'error');
   return new Response(bytes);
  }});
  assert.equal(verified.status,'OFFSITE_READBACK_VERIFIED');
  assert.deepEqual(await fs.readFile(destination),bytes);
  await assert.rejects(readbackArchive({...base,fetcher:async()=>new Response(bytes)}),{code:'EEXIST'});
  assert.deepEqual(await fs.readFile(destination),bytes);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('source and restored record reconciliation refuses missing, changed or additional tables',async()=>{
 const {reconcileRestoredRecords}=require('../scripts/verified-database-backup');
 const manifest={version:1,schema:'public',capturedAt:'2026-12-11T19:00:00Z',tables:{attendance_events:'12',sf2_submissions:'2'}};
 let counts={attendance_events:'12',sf2_submissions:'2'};
 const pool={query:async sql=>sql.includes('pg_tables')
  ? {rows:Object.keys(counts).map(tablename=>({tablename}))}
  : {rows:[{count:counts[sql.match(/public\."([^"]+)"$/)[1]]}]}};
 const result=await reconcileRestoredRecords(pool,manifest);
 assert.equal(result.status,'SOURCE_SNAPSHOT_RECONCILED');assert.equal(result.tables,2);
 counts.attendance_events='11';
 await assert.rejects(reconcileRestoredRecords(pool,manifest),/differ.*1 tables/);
 counts={attendance_events:'12',sf2_submissions:'2',unexpected_records:'1'};
 await assert.rejects(reconcileRestoredRecords(pool,manifest),/differ.*1 tables/);
 counts={attendance_events:'12'};
 await assert.rejects(reconcileRestoredRecords(pool,manifest),/differ.*1 tables/);
 await assert.rejects(reconcileRestoredRecords(pool,{...manifest,version:2}),/Valid source snapshot/);
});

test('reconciled backup exports one read-only snapshot for the dump and counts, and aborts safely',async()=>{
 const {backupWithReconciliation}=require('../scripts/verified-database-backup');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-snapshot-'));
 const calls=[],destination=path.join(dir,'counts.json');
 let failDump=false,released=0,ended=0;
 const client={release(){released++;},async query(sql){
  calls.push(sql);
  if(sql.includes('pg_export_snapshot'))return {rows:[{snapshot:'00000003-0000008A-1'}]};
  if(sql.includes('pg_tables'))return {rows:[{tablename:'attendance_events'}]};
  if(sql.startsWith('SELECT count'))return {rows:[{count:'7'}]};
  return {rows:[]};
 }};
 class FixturePool {async connect(){return client;}async end(){ended++;}}
 const options={env:{PGHOST:'localhost',PGPORT:'5432',PGDATABASE:'synthetic',PGSSLMODE:'disable'},
  archive:path.join(dir,'dump'),manifestPath:destination,PoolClass:FixturePool,
  async run(_bin,args){calls.push('dump');assert.ok(args.includes('--snapshot=00000003-0000008A-1'));
   if(failDump)throw Error('synthetic dump failure');}};
 try{
  const result=await backupWithReconciliation(options);
  assert.equal(result.tables,1);
  assert.deepEqual(JSON.parse(await fs.readFile(destination,'utf8')).tables,{attendance_events:'7'});
  assert.equal(calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(calls.indexOf('dump')<calls.indexOf('COMMIT'));
  assert.ok(calls.findIndex(sql=>sql.startsWith('SELECT count'))<calls.indexOf('COMMIT'));
  assert.equal(released,1);assert.equal(ended,1);
  failDump=true;calls.length=0;await fs.unlink(destination);
  await assert.rejects(backupWithReconciliation(options),/synthetic dump failure/);
  assert.ok(calls.includes('ROLLBACK'));assert.equal(calls.includes('COMMIT'),false);
  await assert.rejects(fs.stat(destination),{code:'ENOENT'});
  assert.equal(released,2);assert.equal(ended,2);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
