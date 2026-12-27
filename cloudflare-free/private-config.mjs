// Only the configuration identifier belongs here. Credentials stay in Hyperdrive.
import {pathToFileURL} from 'node:url';
export function privateConfig(id){
  if(typeof id!=='string'||!/^([a-f0-9]{32})$/.test(id))throw Error('Expected a Hyperdrive configuration ID');
  return {
    name:'attendigo-api',
    main:'production-health.mjs',
    compatibility_date:'2026-12-01',
    compatibility_flags:['nodejs_compat'],
    workers_dev:false,preview_urls:false,routes:[],
    vars:{MAINTENANCE:'false'},
    hyperdrive:[{binding:'AUTH_DB',id}]
  };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify(privateConfig(process.env.ATTENDIGO_HYPERDRIVE_ID),null,2)+'\n');
