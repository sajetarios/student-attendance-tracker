'use strict';

// Review artifact only. Reads immutable Git objects; never packages the index,
// worktree, installed dependencies, credentials, or live storage directories.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');

const HOLD = 'REVIEW ONLY: do not deploy, merge, or promote this candidate without separate approval and completed release/recovery gates.';
const REQUIRED = [
  'package.json','package-lock.json','server.js','scripts/attendigo-start.js',
  'scripts/db-migrate.js','scripts/migrate.js','scripts/legacy-migration-ledger.json',
  'scripts/verified-database-backup.js','public/index.html','public/sw.js',
  'templates/Attendigo_SF2_Master.xlsx',
  'templates/School Form 2 (SF2) Daily Attendance Report of Learners.xlsx'
];
const EXCLUDED_DIRECTORIES = new Set([
  '.git','node_modules','storage','student-photos','uploads','private','secrets',
  'credentials','database-backups','db-backups','backups','coverage','test-results',
  'playwright-report','screenshots','.cache','tmp','temp','dist','release','releases',
  'review-release','review-releases','staging-v0.8.2'
]);

function exclusionReason(name) {
  const parts = name.split('/');
  const base = parts.at(-1);
  if (parts.some(part=>EXCLUDED_DIRECTORIES.has(part.toLowerCase()))) return 'private, generated, dependency, or runtime directory';
  if (/^\.env(?:\.|$)/i.test(base) && !['.env.example','.env.local.example'].includes(name)) return 'environment credentials';
  if (/^(?:\.npmrc|\.netrc|\.pgpass|\.pg_service\.conf|\.DS_Store|Thumbs\.db)$/i.test(base)) return 'local credentials or machine settings';
  if (/\.(?:pem|key|p12|pfx|dump|backup|bak|attbk|log|zip|tgz|tar(?:\.gz)?|sql\.gz)$/i.test(base)) return 'credential, backup, log, or generated archive';
  if (parts.some(part=>/(?:^|[-_])evidence$/.test(part)) && /\.(?:png|jpe?g|webp|gif|avif|svg|mp4|webm)$/i.test(base)) return 'evidence media';
  return null;
}

function gitEnvironment() {
  const env = {...process.env, GIT_TERMINAL_PROMPT:'0'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  return env;
}
function git(repo,args,{input,allowFailure=false}={}) {
  const result = spawnSync('git',['-C',repo,...args],{env:gitEnvironment(),input,maxBuffer:256*1024*1024});
  if (result.error || (!allowFailure && result.status!==0)) throw new Error('Git source inspection failed: '+args[0]);
  return result;
}
function ref(repo,value) {
  if (typeof value!=='string'||!value||value.startsWith('-')||/[\0\r\n]/.test(value)) throw new Error('Invalid Git source reference.');
  return git(repo,['rev-parse','--verify','--end-of-options',value+'^{commit}']).stdout.toString('utf8').trim();
}
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value,null,2)+'\n');

function readEntries(repo,commit) {
  return git(repo,['ls-tree','-r','-z','--full-tree',commit]).stdout.toString('utf8').split('\0').filter(Boolean).map(record=>{
    const match=record.match(/^(\d{6}) (\w+) ([a-f0-9]{40,64})\t([\s\S]+)$/);
    if (!match) throw new Error('Unrecognized committed tree entry.');
    const [,mode,type,objectId,name]=match;
    if (name.startsWith('/')||name.includes('\\')||/[\0\r\n\uFFFD]/.test(name)||name.split('/').some(part=>part==='.'||part==='..'||!part)) throw new Error('Unsafe committed path.');
    return {path:name,mode,type,objectId};
  });
}
function readBlobs(repo,entries) {
  const ids=[...new Set(entries.map(entry=>entry.objectId))];
  const output=git(repo,['cat-file','--batch'],{input:ids.join('\n')+'\n'}).stdout;
  let offset=0;
  const blobs=new Map();
  for (const id of ids) {
    const end=output.indexOf(10,offset);
    if (end<0) throw new Error('Incomplete Git blob response.');
    const match=output.subarray(offset,end).toString('ascii').match(/^([a-f0-9]+) blob (\d+)$/);
    if (!match||match[1]!==id) throw new Error('Unexpected Git blob response.');
    const size=Number(match[2]);
    offset=end+1;
    if (!Number.isSafeInteger(size)||offset+size>=output.length||output[offset+size]!==10) throw new Error('Truncated Git blob response.');
    blobs.set(id,output.subarray(offset,offset+size));
    offset+=size+1;
  }
  if (offset!==output.length) throw new Error('Unexpected trailing Git blob response.');
  return blobs;
}

// POSIX ustar, fixed ownership/timestamp, sorted regular files. No external tar
// dependency or worktree attributes can substitute or omit committed bytes.
function tarEntry(name,bytes,mode,mtime) {
  let short=name,prefix='';
  if (Buffer.byteLength(short)>100) {
    const splits=[...name.matchAll(/\//g)].map(match=>match.index).reverse();
    const split=splits.find(index=>Buffer.byteLength(name.slice(0,index))<=155 && Buffer.byteLength(name.slice(index+1))<=100);
    if (split===undefined) throw new Error('Committed path is too long for the portable source archive.');
    prefix=name.slice(0,split);short=name.slice(split+1);
  }
  const header=Buffer.alloc(512);
  const write=(value,offset,length)=>{if(Buffer.byteLength(value)>length)throw new Error('Archive header overflow.');header.write(value,offset,length,'utf8');};
  const octal=(value,offset,length)=>write(value.toString(8).padStart(length-1,'0')+'\0',offset,length);
  write(short,0,100);octal(mode,100,8);octal(0,108,8);octal(0,116,8);
  octal(bytes.length,124,12);octal(mtime,136,12);
  header.fill(32,148,156);write('0',156,1);write('ustar\0',257,6);write('00',263,2);write(prefix,345,155);
  const checksum=header.reduce((sum,byte)=>sum+byte,0);
  write(checksum.toString(8).padStart(6,'0')+'\0 ',148,8);
  return [header,bytes,Buffer.alloc((512-bytes.length%512)%512)];
}

async function buildReviewRelease({repo=process.cwd(),sourceRef='HEAD',baseRef='origin/fix/render-login-landing',outputDir}={}) {
  if (!outputDir) throw new Error('An explicit --output-dir is required.');
  repo=path.resolve(repo);outputDir=path.resolve(outputDir);
  const sourceCommit=ref(repo,sourceRef),baseCommit=ref(repo,baseRef);
  if (git(repo,['merge-base','--is-ancestor',baseCommit,sourceCommit],{allowFailure:true}).status!==0) throw new Error('The selected source does not contain the resolved base. Reconcile the target branch before packaging.');
  const sourceTree=git(repo,['rev-parse',sourceCommit+'^{tree}']).stdout.toString('utf8').trim();
  const timestamp=Number(git(repo,['show','-s','--format=%ct',sourceCommit]).stdout.toString('ascii').trim());
  if (!Number.isSafeInteger(timestamp)||timestamp<0) throw new Error('Invalid source commit timestamp.');
  const all=readEntries(repo,sourceCommit),excluded=new Map(),entries=[];
  for (const entry of all) {
    const reason=exclusionReason(entry.path);
    if (reason) {excluded.set(reason,(excluded.get(reason)||0)+1);continue;}
    if (entry.type!=='blob'||!['100644','100755'].includes(entry.mode)) throw new Error('Source archives require regular files; unsupported committed entry: '+entry.path);
    if (['REVIEW-RELEASE.json','SOURCE-MANIFEST.json'].includes(entry.path)) throw new Error('Committed source uses a reserved release metadata filename.');
    entries.push(entry);
  }
  entries.sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
  for (const required of REQUIRED) if (!entries.some(entry=>entry.path===required)) throw new Error('Required source file is missing: '+required);
  const blobs=readBlobs(repo,entries);
  const content=name=>blobs.get(entries.find(entry=>entry.path===name).objectId);
  const pkg=JSON.parse(content('package.json'));
  const lock=JSON.parse(content('package-lock.json'));
  if (pkg.version!==lock.packages?.['']?.version||pkg.name!==lock.packages?.['']?.name) throw new Error('Committed package and lockfile root identities do not match.');
  const declaration=content('scripts/migrate.js').toString('utf8').match(/const REQUIRED_MIGRATIONS\s*=\s*\[([\s\S]*?)\];/);
  if (!declaration) throw new Error('Cannot verify the committed migration inventory.');
  const migrations=[...declaration[1].matchAll(/'([0-9]{3}_[a-z0-9_]+\.sql)'/g)].map(match=>match[1]);
  const actual=entries.filter(entry=>/^migrations\/[^/]+\.sql$/.test(entry.path)).map(entry=>entry.path.slice('migrations/'.length));
  if (!migrations.length||JSON.stringify(migrations)!==JSON.stringify(actual)) throw new Error('Committed migration files do not exactly match the required chain.');
  const files=entries.map(entry=>({path:entry.path,gitMode:entry.mode,gitObject:entry.objectId,bytes:blobs.get(entry.objectId).length,sha256:sha256(blobs.get(entry.objectId))}));
  const manifest=json({formatVersion:1,sourceCommit,sourceTree,files});
  const metadata={formatVersion:1,status:'REVIEW_ONLY',hold:HOLD,packageName:pkg.name,packageVersion:pkg.version,
    sourceCommit,sourceTree,baseRef,baseCommit,sourceCommitTime:new Date(timestamp*1000).toISOString(),
    sourceManifestSha256:sha256(manifest),sourceFileCount:files.length,migrationFileCount:migrations.length,
    sourceOnly:true,dependenciesIncluded:false,workingTreeAndIndexIgnored:true,
    exclusions:[...excluded].map(([reason,count])=>({reason,count})),
    installation:'Install lockfile dependencies separately with npm ci --omit=dev. Supply private configuration and storage separately. No deployment is authorized by this archive.'};
  const prefix='attendigo-review-'+sourceCommit.slice(0,12);
  const members=entries.map(entry=>({name:entry.path,bytes:blobs.get(entry.objectId),mode:entry.mode==='100755'?0o755:0o644}));
  members.push({name:'REVIEW-RELEASE.json',bytes:json(metadata),mode:0o644},{name:'SOURCE-MANIFEST.json',bytes:manifest,mode:0o644});
  members.sort((a,b)=>Buffer.compare(Buffer.from(a.name),Buffer.from(b.name)));
  const tar=Buffer.concat([...members.flatMap(member=>tarEntry(prefix+'/'+member.name,member.bytes,member.mode,timestamp)),Buffer.alloc(1024)]);
  const archive=gzipSync(tar,{level:9});
  const archiveFile=prefix+'.tar.gz',archiveSha256=sha256(archive);
  const summary={...metadata,archiveFile,archiveSha256,archiveBytes:archive.length};
  const outputs=[{name:archiveFile,bytes:archive},{name:archiveFile+'.sha256',bytes:Buffer.from(archiveSha256+'  '+archiveFile+'\n')},{name:prefix+'.json',bytes:json(summary)}];
  await fs.mkdir(outputDir,{recursive:true});
  const created=[];
  try {
    for (const output of outputs) {
      const file=path.join(outputDir,output.name),handle=await fs.open(file,'wx',0o644);
      created.push(file);
      try {await handle.writeFile(output.bytes);} finally {await handle.close();}
    }
  } catch(error) {await Promise.all(created.map(file=>fs.rm(file,{force:true})));throw error;}
  return {status:metadata.status,hold:HOLD,sourceCommit,sourceTree,baseRef,baseCommit,archiveFile:path.join(outputDir,archiveFile),archiveSha256,archiveBytes:archive.length,sourceFileCount:files.length,migrationFileCount:migrations.length,metadataFile:path.join(outputDir,prefix+'.json')};
}

async function main() {
  const options={};
  const names={'--source-ref':'sourceRef','--base-ref':'baseRef','--output-dir':'outputDir'};
  for (let index=2;index<process.argv.length;index+=2) {
    const name=names[process.argv[index]],value=process.argv[index+1];
    if(!name||!value||options[name])throw new Error('Usage: node scripts/build-review-release.js --output-dir DIR [--source-ref COMMIT] [--base-ref BASE]');
    options[name]=value;
  }
  console.log(JSON.stringify(await buildReviewRelease(options),null,2));
}
if (require.main===module) main().catch(error=>{console.error('[Review release] '+error.message);process.exitCode=1;});
module.exports={buildReviewRelease,exclusionReason};
