'use strict';

const { pathToFileURL } = require('node:url');
const { chromium } = require(require.resolve('playwright', {
  paths: [process.cwd(), process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES].filter(Boolean)
}));

async function launchBrowser() {
  let executablePath = process.env.CHROMIUM_PATH;
  let args = ['--no-sandbox'];
  if (process.env.ATTENDIGO_CHROMIUM_RUNTIME) {
    const { default: runtime } = await import(pathToFileURL(process.env.ATTENDIGO_CHROMIUM_RUNTIME).href);
    executablePath = await runtime.executablePath();
    args = runtime.args;
  }
  return chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args });
}

module.exports = { launchBrowser };
