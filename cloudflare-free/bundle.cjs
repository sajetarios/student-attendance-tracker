// Local build only. No deployment, bindings, credentials or migrations.
const esbuild=require('esbuild');
const path=require('node:path');
function bundle(options) {
  return esbuild.build({
    ...options,
    bundle:true,platform:'node',format:'esm',write:false,
    banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}
  });
}
module.exports={bundle};
if(require.main===module){
  bundle({entryPoints:[path.join(__dirname,'session.mjs')],external:['qrcode']})
    .then(({outputFiles})=>process.stdout.write(outputFiles[0].text))
    .catch(()=>{process.exitCode=1});
}
