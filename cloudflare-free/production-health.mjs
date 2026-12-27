// Production entry for a privately bound Worker. Never proxy, migrate, or issue writes.
import {Client} from 'pg';
import {handle} from './backend.mjs';

export async function checkDatabase(binding,Driver=Client){
  const connectionString=binding?.connectionString;
  if(!connectionString)throw Error('Database binding unavailable');
  const client=new Driver({connectionString,connectionTimeoutMillis:3500,query_timeout:5000});
  client.on('error',()=>console.error('Database connection interrupted'));
  try{
    await client.connect();
    const result=await client.query({text:'SELECT 1',rowMode:'array',query_timeout:5000});
    if(result.rows?.[0]?.[0]!==1)throw Error('Database check failed');
  }finally{await client.end()}
}

export default {
  async fetch(request,env){
    return handle(request,{maintenance:env.MAINTENANCE!=='false',probe:()=>checkDatabase(env.AUTH_DB)});
  }
};
