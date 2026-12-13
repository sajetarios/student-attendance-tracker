// Render runs npm install before serving public/. Verify each complete MP4 before publishing.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const media = path.join(__dirname, '..', 'public', 'media');
fs.mkdirSync(media, { recursive: true });
for (const [orientation, count, digest] of [
  ['Landscape', 14, 'c2a9b666e6e29d134766d2052c8460a0aa98516bf0c4b775b7456845a032a9a7'],
  ['Portrait', 17, '87e31a181551f64c371cf6499f05d06dc01d9ecb705a2b35ee19eaac1630a92c']
]) {
  const name = 'Attendigo-4K-' + orientation + '.mp4';
  const target = path.join(media, name);
  const tmp = target + '.' + process.pid + '.tmp';
  const hash = createHash('sha256');
  try {
    for (let i = 0; i < count; i++) {
      const part = name + '.' + String(i).padStart(2, '0');
      const bytes = fs.readFileSync(path.join(__dirname, '..', 'media-source', part));
      hash.update(bytes);
      fs.writeFileSync(tmp, bytes, { flag: i ? 'a' : 'wx' });
    }
    if (hash.digest('hex') !== digest) throw new Error('Checksum mismatch for ' + name);
    fs.renameSync(tmp, target);
    console.log('Verified ' + name);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
