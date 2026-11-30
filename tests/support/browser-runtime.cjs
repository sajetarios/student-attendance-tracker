'use strict';

const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// Browser engines remain test-runtime dependencies. An explicit module/runtime
// override lets an isolated verification job use its already installed engine.
function loadPlaywright() {
  if (process.env.ATTENDIGO_PLAYWRIGHT_MODULE) return require(process.env.ATTENDIGO_PLAYWRIGHT_MODULE);
  try { return require('playwright'); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    try { return require('/tmp/pw/node_modules/playwright-core'); }
    catch { throw Error('Install Playwright for browser tests or set ATTENDIGO_PLAYWRIGHT_MODULE to its module path.'); }
  }
}

async function launchBrowser(engineName = 'chromium') {
  const playwright = loadPlaywright();
  if (engineName === 'webkit') return playwright.webkit.launch({ headless: true });
  let executablePath = process.env.CHROMIUM_PATH ||
    (process.env.CI !== 'true' && fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  let args = ['--no-sandbox', '--disable-dev-shm-usage'];
  if (process.env.ATTENDIGO_CHROMIUM_RUNTIME) {
    const { default: runtime } = await import(pathToFileURL(process.env.ATTENDIGO_CHROMIUM_RUNTIME).href);
    executablePath = await runtime.executablePath();
    args = runtime.args;
  }
  return playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args });
}

module.exports = { loadPlaywright, launchBrowser };
