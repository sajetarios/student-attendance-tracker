'use strict';
// Only used by the disposable PostgreSQL + synthetic-account browser test.
// Never capture production user screens or modify application data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const viewports = [
  ['small-phone', 320, 568], ['iphone', 375, 812], ['android', 390, 844],
  ['phone-landscape', 844, 390], ['tablet', 768, 1024],
  ['ipad', 820, 1180], ['tablet-landscape', 1180, 820], ['desktop', 1440, 900]
];

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(150);
}

// Measure visible, in-flow field owners. Explicit scrolling tables, nav
// drawers, tooltips, fixed/sticky elements and intentional overlays are not
// classified as accidental sibling overlap.
async function geometry(page, modal = false) {
  return page.evaluate(modal => {
    const root = modal ? document.querySelector('.app-dialog-card') : document;
    const issues = [];
    if (!root) return { issues: ['Dialog did not render'], width: innerWidth };
    const visible = el => {
      if (!el || el.closest('[hidden],[aria-hidden="true"]')) return false;
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility === 'visible' && r.width > 0 && r.height > 0;
    };
    const inFlow = el => visible(el) && /^(static|relative)$/.test(getComputedStyle(el).position);
    const rect = el => el.getBoundingClientRect();
    const name = el => el.id || el.getAttribute('name') || el.tagName.toLowerCase();
    const overlap = (a,b) => Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 &&
      Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2;
    const bounded = (el, parent) => {
      const a=rect(el), b=rect(parent);
      return a.left>=b.left-2 && a.right<=b.right+2;
    };
    const grids = root.querySelectorAll('.form-grid,.field-grid,.filter-grid,.parent-form,.app-dialog-fields');
    let checkedFields = 0, checkedGrids = 0;
    for (const grid of grids) {
      if (!visible(grid) || !['grid','flex','inline-grid','inline-flex'].includes(getComputedStyle(grid).display)) continue;
      const children = [...grid.children].filter(el => el.matches('label,.field-group,.form-field,.app-dialog-field') && inFlow(el));
      if (!children.length) continue;
      checkedGrids++;
      for (let i=0;i<children.length;i++) {
        const a=children[i];
        if (!bounded(a,grid)) issues.push('Field owner outside grid: '+name(a));
        for(let j=i+1;j<children.length;j++) {
          if(overlap(rect(a),rect(children[j]))) issues.push('Field owner overlap: '+name(a)+' / '+name(children[j]));
        }
      }
    }
    const owners = root.querySelectorAll('.field-group,.form-field,.app-dialog-field');
    for (const owner of owners) {
      if (!visible(owner)) continue;
      const fields = [...owner.children].filter(el => el.matches('input:not([type=checkbox],[type=radio],[type=hidden],[type=range],[type=color],[type=button],[type=submit],[type=reset],[type=image]),select,textarea') && inFlow(el));
      for (const field of fields) {
        checkedFields++;
        if(!bounded(field,owner)) issues.push('Control outside field owner: '+name(field));
      }
      for(let i=0;i<fields.length;i++) for(let j=i+1;j<fields.length;j++) {
        if(overlap(rect(fields[i]),rect(fields[j]))) issues.push('Control overlap: '+name(fields[i])+' / '+name(fields[j]));
      }
    }
    if(modal) {
      const card=rect(root);
      if(card.left < -2 || card.right > innerWidth+2 || card.top < -2 || card.bottom > innerHeight+2) issues.push('Dialog card outside viewport');
      for (const button of root.querySelectorAll('.app-dialog-actions button')) {
        if (visible(button) && !bounded(button,root)) issues.push('Dialog action outside card: '+name(button));
      }
    } else if(document.documentElement.scrollWidth>innerWidth+1) {
      issues.push('Document overflow: '+document.documentElement.scrollWidth+' > '+innerWidth);
    }
    return { width:innerWidth,height:innerHeight,checkedFields,checkedGrids,issues };
  },modal);
}

async function applyBaseline(page, css) {
  await page.evaluate(css => {
    const link = [...document.querySelectorAll('link[rel=stylesheet]')].find(el => new URL(el.href).pathname==='/attendigo-form-overlap-guard.css');
    if (!link || !link.sheet) throw Error('Cannot locate the shared layout stylesheet');
    const style=document.createElement('style');
    style.id='attendigo-layout-baseline-fixture';
    style.textContent=css;
    link.after(style);
    link.sheet.disabled=true;
  },css);
}
async function restoreCandidate(page) {
  await page.evaluate(() => {
    const link = [...document.querySelectorAll('link[rel=stylesheet]')].find(el => new URL(el.href).pathname==='/attendigo-form-overlap-guard.css');
    if(link?.sheet) link.sheet.disabled=false;
    document.getElementById('attendigo-layout-baseline-fixture')?.remove();
  });
}

async function auditAuthenticatedPortal(page, role, engine) {
  const original=page.viewportSize();
  const dir=path.join(process.env.ATTENDIGO_UI_ARTIFACT_DIR || 'test-artifacts/responsive-layout',engine,role);
  fs.mkdirSync(dir,{recursive:true});
  const baseline=process.env.ATTENDIGO_UI_BASELINE_CSS ? fs.readFileSync(process.env.ATTENDIGO_UI_BASELINE_CSS,'utf8') : null;
  const report=[];
  const saveReport=()=>fs.writeFileSync(path.join(dir,'geometry.json'),JSON.stringify({role,engine,report},null,2));
  const failures=[];
  async function capture(label, modal=false) {
    const row={label,modal};
    report.push(row);
    try {
      if(baseline!==null) {
        await applyBaseline(page,baseline);
        try {
          await settle(page);
          row.before=await geometry(page,modal);
          await page.screenshot({path:path.join(dir,label+'-before.png'),animations:'disabled',scale:'css',timeout:10000});
        } finally { await restoreCandidate(page); }
      }
      await settle(page);
      row.after=await geometry(page,modal);
      await page.screenshot({path:path.join(dir,label+'-after.png'),animations:'disabled',scale:'css',timeout:10000});
      if(row.after.issues.length) failures.push(label+': '+row.after.issues.join('; '));
    } finally { saveReport(); }
  }
  try {
    for(const [label,width,height] of viewports) {
      await page.setViewportSize({width,height});
      await capture(label);
      // Run the actual reusable dialog in the authenticated interface without
      // submitting any application action or changing any school records.
      if(label==='android'||label==='tablet-landscape') {
        await page.evaluate(() => {
          window.__layoutAuditDialog = window.AppDialog.form('Synthetic UI regression fixture. No school data will be changed.',[
            {name:'auditDate',label:'Date of attendance',inputType:'date',defaultValue:'2026-11-24'},
            {name:'auditDepartment',label:'Department or program with a longer title',selectOptions:['Special Program in Journalism and Communication'],defaultValue:'Special Program in Journalism and Communication'},
            {name:'auditReason',label:'Explanation',inputType:'textarea',defaultValue:''}
          ],{title:'Responsive field review',confirmText:'Save review',cancelText:'Cancel'});
        });
        await page.locator('.app-dialog-card').waitFor({state:'visible'});
        try {
          await capture(label+'-dialog',true);
          await page.locator('.app-dialog-input[name=auditDepartment]').selectOption('Special Program in Journalism and Communication');
        } finally {
          await page.locator('.app-dialog-actions .app-dialog-button-secondary').click();
          assert.equal(await page.evaluate(()=>window.__layoutAuditDialog),null,'audit dialog must cancel without saving');
        }
      }
    }
  } finally {
    await restoreCandidate(page);
    if(original) await page.setViewportSize(original);
    saveReport();
  }
  assert.deepEqual(failures,[],role+' '+engine+' responsive geometry failures');
  console.log(role+' '+engine+' authenticated responsive geometry: '+report.length+' states passed');
}
module.exports={auditAuthenticatedPortal};
