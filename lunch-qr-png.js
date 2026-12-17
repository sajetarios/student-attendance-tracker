'use strict';
// Keep QR encoding and mask selection in qrcode. The default PNG writer
// filters a full RGBA photo per request. The lunch symbol has only two colors.
const QRCode = require('qrcode');
const {crc32, deflateSync} = require('node:zlib');

function chunk(type, bytes) {
  const part = Buffer.alloc(12 + bytes.length);
  part.writeUInt32BE(bytes.length, 0);
  part.write(type, 4, 'ascii');
  bytes.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, part.length-4)), part.length-4);
  return part;
}

async function encode(text, opts) {
  if (typeof crc32 !== 'function' || opts.width !== 360 || opts.margin !== 2 || opts.color) {
    return QRCode.toDataURL(text, opts);
  }
  const {size, data} = QRCode.create(text, opts).modules;
  const width = opts.width;
  const scale = width / (size + 2 * opts.margin);
  const edge = scale * opts.margin;
  // Mirror qrcode's module boundaries, including fractional scales.
  const map = Array.from({length:width}, (_, i) =>
    i < edge || i >= width-edge ? -1 : Math.floor((i-edge)/scale));
  const stride = width / 8 + 1;
  const pixels = Buffer.alloc(stride * width, 255);
  for (let y=0; y<width; y++) {
    const start = y * stride;
    if (y && map[y] === map[y-1]) {
      pixels.copy(pixels, start, start-stride, start);
      continue;
    }
    pixels[start] = 0; // PNG filter None
    if (map[y] < 0) continue;
    for (let x=0; x<width; x++) {
      if (map[x] >= 0 && data[map[y]*size+map[x]]) {
        pixels[start+1+(x>>3)] &= ~(128 >> (x&7));
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width,0);
  header.writeUInt32BE(width,4);
  header[8] = 1; // one bit, grayscale
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
    chunk('IDAT',deflateSync(pixels,{level:3})), chunk('IEND',Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}
const {availableParallelism}=require('node:os');
const {performance}=require('node:perf_hooks');
const { Worker, parentPort, workerData, isMainThread } = require('node:worker_threads');
if(!isMainThread&&workerData==='lunch-qr'){
  parentPort.on('message',async({text,opts})=>{
    try{parentPort.postMessage(await encode(text,opts));}
    catch{parentPort.postMessage(null);}
  });
}
// Keep one background encoder for overlapping QR rotations. No token cache.
// Only one request can occupy it. Requests never wait in a worker queue.
let encoder, pending, idle, lastRequest=-Infinity;
function retireAfterIdle(worker){
  worker.unref();
  idle=setTimeout(()=>{if(!pending)release(worker,null);},30000);
  idle.unref();
}
function release(worker,value){
  if(encoder!==worker)return;
  const complete=pending;
  pending=null;
  if(!value){
    clearTimeout(idle);
    encoder=null;
    void worker.terminate();
  }else{
    retireAfterIdle(worker);
  }
  complete?.(value);
}
async function toDataURL(text,opts){
  if(!isMainThread || pending || !availableParallelism || availableParallelism()<2)return encode(text,opts);
  const now=performance.now(),recent=now-lastRequest<2000;
  lastRequest=now;
  // A lone presenter does not pay startup or memory costs for a worker.
  if(!encoder&&!recent)return encode(text,opts);
  if(!encoder){
    try{
      const worker=new Worker(__filename,{workerData:'lunch-qr',env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:24}});
      encoder=worker;
      worker.on('message',value=>release(worker,value));
      worker.on('error',()=>release(worker,null));
      worker.on('exit',()=>release(worker,null));
      retireAfterIdle(worker);
    }catch{}
    return encode(text,opts);
  }
  clearTimeout(idle);
  const worker=encoder;
  const result=await new Promise(resolve=>{
    const timeout=setTimeout(()=>release(worker,null),120);
    pending=value=>{clearTimeout(timeout);resolve(value);};
    try{worker.ref();worker.postMessage({text,opts});}catch{release(worker,null);}
  });
  return result||encode(text,opts);
}
module.exports={toDataURL};
