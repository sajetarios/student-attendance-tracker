'use strict';
async function isolatedBurst(origin, shards, count) {
 const {spawn}=require('node:child_process');
 const {createInterface}=require('node:readline');
 const clients=shards.map(()=>spawn('python3',['-I',require.resolve('./department-lunch-http-worker.py')],{stdio:['pipe','pipe','inherit']}));
 try{
  const ready=clients.map(()=>Promise.withResolvers());
  const results=Promise.all(clients.map((child,i)=>new Promise((resolve,reject)=>{
   let result;
   child.on('error',reject);
   child.stdin.on('error',reject);
   const lines=createInterface({input:child.stdout});
   lines.on('line',line=>{
    if(line==='ready')ready[i].resolve();
    else try{result=JSON.parse(line);}catch(error){reject(error);}
   });
   child.once('close',code=>{
    if(code!==0||!Array.isArray(result)||result.length!==shards[i].length)return reject(new Error('Missing cold HTTP results'));
    resolve(result);
   });
   child.stdin.write(JSON.stringify({origin,scans:shards[i]})+'\n');
  })));
  await Promise.race([results,Promise.all(ready.map(s=>s.promise))]);
  const startAt=Date.now()+50;
  clients.forEach(c=>c.stdin.end(startAt+'\n'));
  const rows=await results;
  return Array.from({length:count},(_,i)=>rows[i%rows.length][Math.floor(i/rows.length)]);
 } finally {
  clients.forEach(c=>{if(c.exitCode===null)c.kill();});
 }
}
module.exports={isolatedBurst};
