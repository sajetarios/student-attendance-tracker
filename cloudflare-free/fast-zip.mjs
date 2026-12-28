// Lightweight PKZIP builder backed by native C++ node:zlib deflateRawSync.
// Reuses pre-deflated static template bytes + precomputed CRC32 so Workers Free
// only compresses the 1-3 modified XML entries (~0.5-1.5 ms CPU total).
import { deflateRawSync, crc32 as nativeCrc32 } from 'node:zlib';
import { Buffer } from 'node:buffer';

let CRC_TABLE = null;
export function crc32(buf) {
  if (typeof nativeCrc32 === 'function') {
    return nativeCrc32(buf) >>> 0;
  }
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a standard DEFLATE ZIP Buffer from entries:
 * Each entry has:
 *  - name: string (UTF-8 path inside archive)
 *  - data?: Buffer | Uint8Array | string (uncompressed payload to deflate now)
 *  - compressed?: Buffer (pre-deflated raw bytes, skips deflateRawSync)
 *  - crc?: number (precomputed CRC32 when compressed is supplied)
 *  - uncompressedSize?: number (when compressed is supplied)
 */
export function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    let compressed;
    let checksum;
    let rawSize;

    if (entry.compressed) {
      compressed = Buffer.isBuffer(entry.compressed) ? entry.compressed : Buffer.from(entry.compressed);
      checksum = entry.crc >>> 0;
      rawSize = entry.uncompressedSize >>> 0;
    } else {
      const raw = Buffer.isBuffer(entry.data)
        ? entry.data
        : typeof entry.data === 'string'
          ? Buffer.from(entry.data, 'utf8')
          : Buffer.from(entry.data);
      rawSize = raw.length;
      checksum = crc32(raw);
      compressed = deflateRawSync(raw, { level: 1 });
    }

    const compSize = compressed.length;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4);         // version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8);          // method 8 = DEFLATE
    localHeader.writeUInt16LE(0, 10);         // mod time
    localHeader.writeUInt16LE(0x5421, 12);    // mod date (2022-01-01)
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compSize, 18);
    localHeader.writeUInt32LE(rawSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE(20, 4);         // version made by
    centralHeader.writeUInt16LE(20, 6);         // version needed
    centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 filename flag
    centralHeader.writeUInt16LE(8, 10);         // method 8 = DEFLATE
    centralHeader.writeUInt16LE(0, 12);         // mod time
    centralHeader.writeUInt16LE(0x5421, 14);    // mod date
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compSize, 20);
    centralHeader.writeUInt32LE(rawSize, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);         // extra len
    centralHeader.writeUInt16LE(0, 32);         // comment len
    centralHeader.writeUInt16LE(0, 34);         // disk start
    centralHeader.writeUInt16LE(0, 36);         // internal attrs
    centralHeader.writeUInt32LE(0, 38);         // external attrs
    centralHeader.writeUInt32LE(offset, 42);    // local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + compSize;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}
