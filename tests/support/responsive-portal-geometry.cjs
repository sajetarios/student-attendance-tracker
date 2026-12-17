'use strict';
// Only used by the disposable PostgreSQL + synthetic-account browser test.
// Never capture production user screens or modify application data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const viewports = [
  ['small-phone', 320, 568], ['iphone', 375, 812], ['android', 390, 844],
  ['phone-landscape', 844, 390], ['tablet', 768, 1024],
  ['ipad', 820, 1180], ['tablet-landscape', 1180, 820], ['desktop', 1440, 900],
  ['large-phone',430,932], ['small-laptop',1024,768], ['laptop',1280,800], ['wide',1920,1080]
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
          const cancel=page.locator('.app-dialog-actions .app-dialog-button-secondary');
          if(engine==='firefox') {
            // Check pointer actionability, then verify keyboard cancellation
            // and focus inside the real modal before it removes itself.
            await cancel.click({trial:true});
            await cancel.focus();
            assert.ok(await cancel.evaluate(button=>document.activeElement===button));
            await page.keyboard.press('Enter');
          } else await cancel.click();
          await page.locator('.app-dialog-card').waitFor({state:'hidden'});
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

/* Exercise the real Leave Request dialog, not a synthetic AppDialog.
   All accounts and records in this test are disposable; never submit. */
async function auditLeaveRequest(page,engine) {
  const original=page.viewportSize();
  const dir=path.join(process.env.ATTENDIGO_UI_ARTIFACT_DIR || 'test-artifacts/responsive-layout',engine,'TEACHER','leave-request');
  fs.mkdirSync(dir,{recursive:true});
  const report=[];
  const failures=[];
  const dialog=page.locator('#staffLeaveDialog');
  await page.locator('#staffLeaveNav').waitFor({state:'attached',timeout:15000});
  await page.locator('#staffLeaveNav').evaluate(button=>button.click());
  await dialog.waitFor({state:'visible',timeout:15000});
  try {
    const form=dialog.locator('#leaveNewForm');
    await form.waitFor({state:'attached',timeout:15000});
    await dialog.locator('.leave-start-application > summary').click();
    await form.waitFor({state:'visible',timeout:15000});
    const dates=form.locator('fieldset').first();
    for(const [label,width,height] of [['iphone',375,812],['ipad-portrait',820,1180],['ipad-split-view',1000,800],['ipad-landscape',1180,820],['desktop',1440,900]]) {
      await page.setViewportSize({width,height});
      for(const populated of [false,true]){
        await form.locator('[name=startDate]').fill(populated?'2026-12-01':'');
        await form.locator('[name=endDate]').fill(populated?'2026-12-01':'');
        await dates.scrollIntoViewIfNeeded();
        await settle(page);
        const row=await dates.evaluate(group=>{
          const issues=[];
          const grid=group.querySelector('.leave-field-grid');
          const controls=[...group.querySelectorAll('input[type=date],select')];
          if(!grid||controls.length!==4)return{issues:['Expected four native controls in actual Leave Request grid'],controlCount:controls.length};
          const bounds=el=>el.getBoundingClientRect();
          const describe=el=>({name:el.name,x:bounds(el).x,y:bounds(el).y,width:bounds(el).width,height:bounds(el).height});
          const contained=(child,parent)=>{const a=bounds(child),b=bounds(parent);return a.left>=b.left-1&&a.right<=b.right+1&&a.top>=b.top-1&&a.bottom<=b.bottom+1;};
          for(const c of controls){
            if(!contained(c,c.closest('label')))issues.push(c.name+' overflows label');
            if(!contained(c,grid)||!contained(c,group))issues.push(c.name+' overflows leave fieldset');
            if(bounds(c).height<44)issues.push(c.name+' smaller than touch target');
          }
          for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
            const a=bounds(controls[i]),b=bounds(controls[j]);
            if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)issues.push(controls[i].name+' overlaps '+controls[j].name);
          }
          const dialog=group.closest('dialog'),body=dialog.querySelector('.leave-body');
          if(body.scrollWidth>body.clientWidth+1)issues.push('Leave dialog horizontal overflow');
          const help=group.querySelector('.leave-help');
          if(help&&bounds(help).width<bounds(grid).width-2)issues.push('Half-day guidance is not full width');
          return{issues,controlCount:controls.length,controls:controls.map(describe),viewport:innerWidth,gridWidth:bounds(grid).width};
        });
        const name=label+(populated?'-filled':'-empty');
        report.push({name,...row});
        if(row.issues.length)failures.push(name+': '+row.issues.join('; '));
        await page.screenshot({path:path.join(dir,name+'.png'),animations:'disabled',scale:'css',timeout:10000});
        fs.writeFileSync(path.join(dir,'geometry.json'),JSON.stringify(report,null,2));
      }
    }
  } finally {
    if(original)await page.setViewportSize(original);
    if(await dialog.isVisible())await dialog.evaluate(el=>el.close());
  }
  assert.deepEqual(failures,[],engine+' real Leave Request form geometry failures');
  console.log(engine+' actual authenticated Leave Request: '+report.length+' empty/filled states passed');
}
module.exports.auditLeaveRequest=auditLeaveRequest;
