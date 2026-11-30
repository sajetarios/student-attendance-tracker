'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

async function main() {
  const root = path.resolve(__dirname, '..');
  const version = require('../package.json').version;
  const release = `attendigo-${version}`;
  const output = path.join(root, 'dist');
  const stage = path.join(root, '.artifacts', release);
  await fs.mkdir(output, { recursive: true });
  await fs.rm(stage, { recursive: true, force: true });
  await fs.mkdir(stage, { recursive: true });
  execFileSync(process.execPath, [path.join(__dirname, 'check.js')], { cwd: root, stdio: 'inherit' });
  const allowedDirs = new Set(['public', 'scripts', 'migrations', 'templates', 'docs', 'tests', 'legacy', '.github']);
  const allowedFiles = new Set(['package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', '.env.example', 'render.yaml', 'install-server-route.ps1']);
  const sourceHashes = {};
  async function copy(source, destination) {
    const stat = await fs.lstat(source);
    if (stat.isSymbolicLink()) throw new Error('Source release cannot contain symlinks.');
    if (stat.isDirectory()) {
      await fs.mkdir(destination, { recursive: true });
      for (const name of await fs.readdir(source)) await copy(path.join(source, name), path.join(destination, name));
    } else {
      const relative = path.relative(root, source).split(path.sep).join('/');
      // Visual QA captures remain in the source review. They are not runtime
      // resources and are not copied into the distributable application.
      if (relative.startsWith('docs/evidence/') && /\.(png|jpe?g|webp)$/i.test(relative)) return;
      // Artifact attestation is generated after packaging and must not embed a
      // stale result (or try to contain this archive's own final SHA256).
      if (relative === 'docs/evidence/release-verification.json') return;
      await fs.copyFile(source, destination);
      sourceHashes[relative] = createHash('sha256').update(await fs.readFile(source)).digest('hex');
    }
  }
  for (const item of await fs.readdir(root, { withFileTypes: true })) {
    if ((item.isDirectory() && allowedDirs.has(item.name)) || (item.isFile() && (allowedFiles.has(item.name) || item.name.endsWith('.js')))) await copy(path.join(root, item.name), path.join(stage, item.name));
  }
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: stage, stdio: 'inherit' });
  const manifest = {
    version, createdAt: new Date().toISOString(), nodeUsedForBuild: process.version,
    releaseScope: 'MAIN-BASELINE DRAFT: not an upgrade for the 105/106-migration feature branches; identify the deployed branch before rollout.',
    testedBaseline: { branch: 'main', commit: '8f7625fc022f5a040cc1d595cd87fb7e33294142', migrationHistory: '001 through 008 from that baseline' },
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    sourceWorkingTreeModified: Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: root, encoding: 'utf8' }).trim()),
    runtimeRequirements: ['Node.js 22 or 24', 'PostgreSQL 16 or 17', 'Private persistent storage', 'Trusted HTTPS for school LAN browsers'],
    dependenciesBundled: true, credentialsOrSchoolDataBundled: false, sourceHashes
  };
  await fs.writeFile(path.join(stage, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const artifact = path.join(output, `${release}-main-baseline.tar.gz`);
  execFileSync('tar', ['-czf', artifact, '-C', path.dirname(stage), release], { stdio: 'inherit' });
  const checksum = createHash('sha256').update(await fs.readFile(artifact)).digest('hex');
  await fs.writeFile(`${artifact}.sha256`, `${checksum}  ${path.basename(artifact)}\n`);
  console.log(JSON.stringify({ artifact, sha256: checksum, bytes: (await fs.stat(artifact)).size, stage }, null, 2));
}
main().catch(error => { console.error('Release packaging failed:', error.message); process.exitCode = 1; });
