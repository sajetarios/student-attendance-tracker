'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const files = [];
function visit(directory) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    if (item.name.startsWith('.') || ['node_modules', 'storage', 'vendor', 'dist'].includes(item.name)) continue;
    const filename = path.join(directory, item.name);
    if (item.isDirectory()) visit(filename);
    else if (item.isFile() && item.name.endsWith('.js')) files.push(filename);
  }
}
for (const item of fs.readdirSync(root, { withFileTypes: true })) if (item.isFile() && item.name.endsWith('.js')) files.push(path.join(root, item.name));
for (const folder of ['scripts', 'public', 'tests']) visit(path.join(root, folder));
for (const filename of files) execFileSync(process.execPath, ['--check', filename], { stdio: 'pipe' });
console.log(`Syntax verified for ${files.length} application, browser, tool, and test files.`);
