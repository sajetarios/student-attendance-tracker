'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {buildReviewRelease}=require('../scripts/build-review-release');

function command(cwd,bin,args) {
  const result=spawnSync(bin,args,{cwd,encoding:'utf8',env:{...process.env,GIT_AUTHOR_NAME:'Review Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Review Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'}});
  assert.equal(result.status,0,result.stderr||result.error?.message);
  return result.stdout.trim();
}
async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'attendigo-release-test-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const repo=path.join(directory,'source');await fs.mkdir(repo);
  const write=async(name,value)=>{await fs.mkdir(path.dirname(path.join(repo,name)),{recursive:true});await fs.writeFile(path.join(repo,name),value);};
  const pkg={name:'school-attendance-pwa',version:'0.8.2',private:true};
  await write('package.json',JSON.stringify(pkg));
  await write('package-lock.json',JSON.stringify({lockfileVersion:3,packages:{'':pkg}}));
  for(const name of ['server.js','scripts/attendigo-start.js','scripts/db-migrate.js','scripts/verified-database-backup.js','public/index.html','public/sw.js','templates/Attendigo_SF2_Master.xlsx','templates/School Form 2 (SF2) Daily Attendance Report of Learners.xlsx'])await write(name,'Synthetic committed content: '+name+'\n');
  await write('scripts/legacy-migration-ledger.json','{}\n');
  await write('scripts/migrate.js',"const REQUIRED_MIGRATIONS = ['001_fixture.sql', '002_fixture.sql'];\n");
  await write('migrations/001_fixture.sql','-- synthetic first migration\n');
  await write('migrations/002_fixture.sql','-- synthetic second migration\n');
  await write('.env.example','DATABASE_URL=\n');
  await write('.env.local.example','LOCAL_POSTGRES_PASSWORD=REPLACE_WITH_RANDOM_PASSWORD\n');
  await write('public/assets/required-local-icon.png','synthetic local asset');
  await write('scripts/executable.sh','#!/bin/sh\nexit 0\n');await fs.chmod(path.join(repo,'scripts/executable.sh'),0o755);
  for(const name of ['.env','.env.production','credentials/secret.json','storage/student-photos/private.png','node_modules/example/index.js','docs/evidence/screen.png','attendigo-live-evidence/screen.webp','screenshots/review.jpg','database-backups/archive.attbk','private.key','synthetic.log'])await write(name,'SYNTHETIC_EXCLUDED_PRIVATE_CONTENT');
  command(repo,'git',['init','-q']);command(repo,'git',['add','--all']);
  command(repo,'git',['-c','core.hooksPath=/dev/null','commit','-qm','Synthetic packaging fixture']);
  const base=command(repo,'git',['rev-parse','HEAD']);
  return {directory,repo,write,base,commit(){command(repo,'git',['add','--all']);command(repo,'git',['-c','core.hooksPath=/dev/null','commit','-qm','Synthetic packaging fixture revision']);return command(repo,'git',['rev-parse','HEAD']);}};
}

test('review archive is reproducible from committed bytes, preserves required assets and excludes private/generated files',async t=>{
  const f=await fixture(t);
  await f.write('server.js','module.exports = "committed revision";\n');
  const source=f.commit();
  await f.write('server.js','UNCOMMITTED CONTENT MUST NOT SHIP');
  await f.write('untracked-secret.txt','UNTRACKED CONTENT MUST NOT SHIP');
  const options={repo:f.repo,sourceRef:'HEAD',baseRef:f.base};
  const first=await buildReviewRelease({...options,outputDir:path.join(f.directory,'one')});
  const second=await buildReviewRelease({...options,outputDir:path.join(f.directory,'two')});
  assert.equal(first.archiveSha256,second.archiveSha256);
  assert.deepEqual(await fs.readFile(first.archiveFile),await fs.readFile(second.archiveFile));
  assert.equal(first.sourceCommit,source);
  assert.equal(first.sourceTree,command(f.repo,'git',['rev-parse','HEAD^{tree}']));
  const extracted=path.join(f.directory,'extracted');await fs.mkdir(extracted);
  command(extracted,'tar',['-xzf',first.archiveFile]);
  const root=path.join(extracted,'attendigo-review-'+source.slice(0,12));
  const meta=JSON.parse(await fs.readFile(path.join(root,'REVIEW-RELEASE.json')));
  const manifestBytes=await fs.readFile(path.join(root,'SOURCE-MANIFEST.json'));
  const manifest=JSON.parse(manifestBytes);
  assert.equal(meta.status,'REVIEW_ONLY');assert.match(meta.hold,/do not deploy, merge, or promote/);
  assert.equal(meta.sourceOnly,true);assert.equal(meta.dependenciesIncluded,false);assert.equal(meta.packageVersion,'0.8.2');
  assert.equal(meta.sourceManifestSha256,crypto.createHash('sha256').update(manifestBytes).digest('hex'));
  assert.equal(await fs.readFile(path.join(root,'server.js'),'utf8'),'module.exports = "committed revision";\n');
  for(const file of manifest.files){const bytes=await fs.readFile(path.join(root,file.path));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),file.sha256);}
  for(const name of ['.env.example','.env.local.example','public/assets/required-local-icon.png','templates/Attendigo_SF2_Master.xlsx','templates/School Form 2 (SF2) Daily Attendance Report of Learners.xlsx','migrations/001_fixture.sql','migrations/002_fixture.sql'])assert.ok(manifest.files.some(file=>file.path===name),name);
  for(const name of ['.env','.env.production','credentials/secret.json','storage/student-photos/private.png','node_modules/example/index.js','docs/evidence/screen.png','attendigo-live-evidence/screen.webp','screenshots/review.jpg','database-backups/archive.attbk','private.key','synthetic.log','untracked-secret.txt'])await assert.rejects(fs.stat(path.join(root,name)),{code:'ENOENT'});
  assert.equal((await fs.stat(path.join(root,'scripts/executable.sh'))).mode&0o777,0o755);
  const checksum=await fs.readFile(first.archiveFile+'.sha256','utf8');assert.equal(checksum,first.archiveSha256+'  '+path.basename(first.archiveFile)+'\n');
  await assert.rejects(buildReviewRelease({...options,outputDir:path.join(f.directory,'one')}),{code:'EEXIST'});
  assert.equal(crypto.createHash('sha256').update(await fs.readFile(first.archiveFile)).digest('hex'),first.archiveSha256);
});

test('review packaging rejects incomplete migration chains and required template omissions',async t=>{
  const f=await fixture(t);await fs.rm(path.join(f.repo,'migrations/002_fixture.sql'));f.commit();
  await assert.rejects(buildReviewRelease({repo:f.repo,baseRef:f.base,outputDir:path.join(f.directory,'missing-migration')}),/migration files do not exactly match/);
  await f.write('migrations/002_fixture.sql','-- restored fixture\n');await fs.rm(path.join(f.repo,'templates/Attendigo_SF2_Master.xlsx'));f.commit();
  await assert.rejects(buildReviewRelease({repo:f.repo,baseRef:f.base,outputDir:path.join(f.directory,'missing-template')}),/Required source file is missing/);
});

test('review packaging rejects symlinks and a source that does not contain its declared base',async t=>{
  const f=await fixture(t);await fs.symlink('/outside/private-file',path.join(f.repo,'public','unsafe-link'));const next=f.commit();
  await assert.rejects(buildReviewRelease({repo:f.repo,baseRef:f.base,outputDir:path.join(f.directory,'symlink')}),/require regular files/);
  await assert.rejects(buildReviewRelease({repo:f.repo,sourceRef:f.base,baseRef:next,outputDir:path.join(f.directory,'wrong-base')}),/does not contain the resolved base/);
});
