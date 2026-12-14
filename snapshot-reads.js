'use strict';
// Only identical in-flight SELECTs share work. Never retain permissions, tokens
// or learner data between completed requests, or share mutable result objects.
function snapshotReads(pool){
 const pending=new Map();
 return async function read(sql,params){
  const key=JSON.stringify([sql,params]);
  let task=pending.get(key);
  if(!task){
   task=Promise.resolve().then(()=>pool.query(sql,params)).then(result=>result.rows)
    .finally(()=>pending.delete(key));
   pending.set(key,task);
  }
  return {rows:structuredClone(await task)};
 };
}
module.exports={snapshotReads};
