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

async function toDataURL(text, opts) {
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
module.exports = {toDataURL};
