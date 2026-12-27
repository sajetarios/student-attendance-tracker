// Node 22+. Run in a trusted terminal from the migration branch.
// Scope a temporary token to this account only, with Account SSL and
// Certificates Write and Hyperdrive Write. Never pass a token on the command line.
// Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the process environment.
// First run without flags to verify the bundled root. Pass --apply to upload
// and enable only that root. No Worker, database, route or R2 access is needed.
import {X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const pin='80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA';
const name='attendigo-supabase-root-2021';
export function root(){
  const cert=new X509Certificate(readFileSync(new URL('../certs/supabase-prod-ca-2021.crt',import.meta.url)));
  if(!cert.ca||cert.fingerprint256!==pin||Date.now()<Date.parse(cert.validFrom)||
    Date.now()>=Date.parse(cert.validTo))throw Error('Invalid or expired CA');
  return cert.toString();
}
function pinned(item){
  const blocks=item.certificates?.match(/-----BEGIN CERTIFICATE-----/g);
  return item.ca===true&&blocks?.length===1&&new X509Certificate(item.certificates).fingerprint256===pin;
}
export async function enable(env,send=fetch){
  const account=env.CLOUDFLARE_ACCOUNT_ID,token=env.CLOUDFLARE_API_TOKEN;
  if(!/^[0-9a-f]{32}$/.test(account||'')||!token)throw Error('Missing account ID or token');
  const pem=root();
  async function call(path,body){
    const response=await send('https://api.cloudflare.com/client/v4/accounts/'+account+path,{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined
    });
    if(!response.ok)throw Error('Cloudflare HTTP '+response.status);
    const json=await response.json();
    if(!json.success||!json.result)throw Error('Cloudflare request failed');
    return json;
  }
  let match;
  for(let page=1;page<=100;page++){
    const list=await call('/mtls_certificates?page='+page+'&per_page=20');
    for(const item of list.result){
      if(!item.ca&&item.name!==name)continue;
      if(!/^[a-f0-9-]{32,36}$/i.test(item.id))throw Error('Invalid ID');
      const details=item.certificates?item:(await call('/mtls_certificates/'+item.id)).result;
      if(pinned(details))match=details;
      else if(item.name===name)throw Error('Certificate name collision');
    }
    if(page>=(list.result_info?.total_pages??1))break;
    if(page===100)throw Error('Incomplete certificate list');
  }
  if(!match)match=(await call('/mtls_certificates',{name,ca:true,certificates:pem})).result;
  if(!match.ca||!/^[a-f0-9-]{32,36}$/i.test(match.id))throw Error('Unexpected CA response');
  const uploaded=match.certificates?match:(await call('/mtls_certificates/'+match.id)).result;
  if(uploaded.id!==match.id||!pinned(uploaded))throw Error('Uploaded certificate differs from expected root');
  const result=await call('/hyperdrive/mtls/bind',{mtls_certificate_id:match.id,enabled:true});
  return result.result.binding_status;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    root();
    console.log('Pinned Supabase CA verified locally.');
    if(process.argv.length===3&&process.argv[2]==='--apply'){
      const state=await enable(process.env);
      console.log(state==='pending_deployment'?'Certificate deployment pending.':'Check Verify full in the Hyperdrive dashboard.');
    }else console.log('No Cloudflare changes requested.');
  }catch{console.error('CA setup incomplete. Verify token scope, account, certificate list and deployment status.');process.exitCode=1}
}
