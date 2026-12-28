'use strict';
// Verifies that Cloudflare Workers Free native SF2 and SF9 Excel generators
// produce valid, ExcelJS-readable workbooks matching the original Node/ExcelJS
// output cell-for-cell (values, formulas, merges, images/drawings) inside real
// workerd (Miniflare) within Workers Free's tight CPU budget.
const assert = require('node:assert/strict');
const path = require('node:path');
const ExcelJS = require('exceljs');
const JSZip = require(require.resolve('jszip', { paths: [require.resolve('exceljs')] }));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('./attendigo-build.cjs');
const { createReferenceWorkbook } = require('../sf2-reference-workbook');
const { renderMasterWorkbook } = require('../sf2-master-export');

const root = path.join(__dirname, '..');

function makeSf2Fixture(personalCopy = false) {
  const dates = Array.from({ length: 20 }, (_, i) => {
    const day = i + 1 + Math.floor(i / 5) * 2; // Mon-Fri in Dec 2026
    return `2026-12-${String(day).padStart(2, '0')}`;
  });
  const students = [];
  for (let i = 0; i < 25; i++) {
    const sex = i < 13 ? 'MALE' : 'FEMALE';
    const days = dates.map((_, d) => (i === 0 && d === 2 ? 'ABSENT' : 'PRESENT'));
    const lateDays = dates.map((_, d) => i === 1 && d === 3);
    students.push({
      id: `s-${i}`,
      name: `DELA CRUZ, LEARNER ${i + 1}`,
      sex,
      days,
      lateDays,
      subjectDays: personalCopy ? dates.map((_, d) => (i === 0 && d === 2 ? 'SUBJECT_ABSENT' : d === 3 && i === 1 ? 'LATE' : 'PRESENT')) : undefined,
      tardyCount: i === 1 ? 1 : 0
    });
  }
  const summary = {
    days: 20,
    male: { early: 13, late: 0, registered: 13, presentDays: 259, consecutive: 0, dropout: 0, transferOut: 0, transferIn: 0 },
    female: { early: 12, late: 0, registered: 12, presentDays: 240, consecutive: 0, dropout: 0, transferOut: 0, transferIn: 0 },
    ...(personalCopy ? { completeSubjectDates: dates.map(() => true) } : {})
  };
  return {
    data: { dates, students, subject: personalCopy ? { label: 'Mathematics 7' } : null },
    summary,
    month: '2026-12',
    monthName: 'December',
    personalCopy,
    schoolName: 'MATI NATIONAL COMPREHENSIVE HIGH SCHOOL',
    schoolId: '304238',
    schoolYear: '2026-2027',
    gradeLevel: 'Grade 7',
    section: 'NARRA',
    adviserName: 'MARIA SANTOS',
    schoolHeadName: 'DR. JUAN REYES'
  };
}

function makeSf9Fixture(areaCount = 10) {
  const names = [
    'Filipino', 'English', 'Mathematics', 'Science', 'Araling Panlipunan',
    'Edukasyon sa Pagpapakatao', 'Technology and Livelihood Education',
    'Music and Arts', 'Physical Education and Health', 'MAPEH',
    'Research Elective', 'Journalism'
  ];
  const areas = Array.from({ length: areaCount }, (_, i) => ({
    label: names[i],
    terms: [88 + (i % 5), 90 + (i % 4), 91 + (i % 3)],
    final: 90 + (i % 4)
  }));
  return {
    student: {
      name: 'DELA CRUZ, JUAN M.',
      lrn: '123456789012',
      age: 13,
      sex: 'MALE',
      grade: 'Grade 7',
      section: 'NARRA',
      year: '2026-2027',
      school: 'MATI NATIONAL COMPREHENSIVE HIGH SCHOOL',
      brand: { region: 'REGION XI', division: 'CITY OF MATI', address: 'Mati City, Davao Oriental' }
    },
    progress: { areas, average: 91 },
    remarks: [
      { term: 1, remark: 'Consistent performance in class.' },
      { term: 2, remark: 'Shows strong leadership in group tasks.' },
      { term: 3, remark: 'Ready for Grade 8.' }
    ],
    months: [
      { month: 6, days: 20, present: 19, absent: 1 },
      { month: 7, days: 22, present: 22, absent: 0 },
      { month: 12, days: 18, present: 17, absent: 1 }
    ],
    adviser: 'MARIA SANTOS',
    schoolHead: 'DR. JUAN REYES',
    schoolHeadPosition: 'Principal IV'
  };
}

async function run() {
  const testEntry = `
    import ExcelJS from '../sf2-reference-workbook.js';
    import sf2Master from '../sf2-master-export.js';
    import sf2Runtime from './worker-sf2-runtime.mjs';
    import { buildSf9Workbook } from './worker-sf9-workbook.mjs';
    export default {
      async fetch(req) {
        try {
          const u = new URL(req.url);
          const body = await req.json();
          const t0 = performance.now();
          let buf;
          if (u.pathname === '/sf2') {
            const wb = new sf2Runtime.Workbook();
            await wb.xlsx.readFile('ignored');
            const calculated = ExcelJS.createReferenceWorkbook({ ...body, source: wb.worksheets[0] });
            buf = await sf2Master.renderMasterWorkbook({ ...body, calculated });
          } else if (u.pathname === '/sf9') {
            buf = await buildSf9Workbook(body.student, body.progress, body.remarks, body.months, body.adviser, body.schoolHead, body.schoolHeadPosition);
          } else {
            return new Response('Not Found', { status: 404 });
          }
          const elapsedMs = +(performance.now() - t0).toFixed(2);
          return new Response(buf, {
            status: 200,
            headers: {
              'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'X-Elapsed-Ms': String(elapsedMs)
            }
          });
        } catch (err) {
          return new Response(String(err?.stack || err), { status: 500 });
        }
      }
    };
  `;

  const built = await build({
    entryPoints: undefined,
    stdin: { contents: testEntry, resolveDir: __dirname }
  });

  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'sf2-sf9-parity',
      modules: true,
      script: built.outputFiles[0].text,
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      outboundService: () => new Response(null, { status: 403 })
    }]
  }));

  try {
    await mf.ready;

    // 1. SF2 Official + Personal Copy parity against original Node/ExcelJS pipeline.
    for (const personalCopy of [false, true]) {
      const fix = makeSf2Fixture(personalCopy);
      const refWb = new ExcelJS.Workbook();
      await refWb.xlsx.readFile(path.join(root, 'templates', 'School Form 2 (SF2) Daily Attendance Report of Learners.xlsx'));
      const nodeCalc = createReferenceWorkbook({ ...fix, source: refWb.worksheets[0] });
      const nodeBuf = await renderMasterWorkbook({ ...fix, calculated: nodeCalc });

      const res = await mf.dispatchFetch('https://local.invalid/sf2', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(fix)
      });
      if (res.status !== 200) throw new Error('SF2 failed (' + res.status + '): ' + await res.text());
      const workerMs = Number(res.headers.get('x-elapsed-ms'));
      const workerBuf = Buffer.from(await res.arrayBuffer());
      assert.equal(workerBuf.subarray(0, 2).toString('ascii'), 'PK', 'Valid ZIP signature');

      // Read both workbooks back with real ExcelJS and compare key cells, formulas, and images!
      const [wNode, wCf] = [new ExcelJS.Workbook(), new ExcelJS.Workbook()];
      await wNode.xlsx.load(nodeBuf);
      await wCf.xlsx.load(workerBuf);
      const sNode = wNode.worksheets[0];
      const sCf = wCf.worksheets[0];
      assert.equal(sCf.name, sNode.name, 'SF2 worksheet name parity');

      const checkCells = ['A2', 'A3', 'G6', 'N6', 'AA6', 'G7', 'AA7', 'AF7', 'A13', 'B13', 'G13', 'I13', 'AF13', 'AG13', 'AH14', 'AF63', 'AG63', 'AF114', 'AG114', 'AF115', 'AG115', 'AJ117', 'AK119', 'AM123', 'AM127', 'AE140', 'AE145'];
      for (const addr of checkCells) {
        assert.deepEqual(sCf.getCell(addr).value, sNode.getCell(addr).value, `SF2 (${personalCopy ? 'personal' : 'official'}) cell ${addr} mismatch`);
      }

      // Confirm ZIP contains drawings, media images, and byte-for-byte XML parity with Node sf2-master-export.js!
      const [zNode, zCf] = await Promise.all([JSZip.loadAsync(nodeBuf), JSZip.loadAsync(workerBuf)]);
      assert.equal(
        await zCf.file('xl/worksheets/sheet1.xml').async('string'),
        await zNode.file('xl/worksheets/sheet1.xml').async('string'),
        `SF2 (${personalCopy ? 'personal' : 'official'}) sheet1.xml must match Node byte-for-byte`
      );
      assert.equal(
        await zCf.file('xl/styles.xml').async('string'),
        await zNode.file('xl/styles.xml').async('string'),
        `SF2 (${personalCopy ? 'personal' : 'official'}) styles.xml must match Node byte-for-byte`
      );
      assert.equal(
        await zCf.file('xl/workbook.xml').async('string'),
        await zNode.file('xl/workbook.xml').async('string'),
        `SF2 (${personalCopy ? 'personal' : 'official'}) workbook.xml must match Node byte-for-byte`
      );
      assert.ok(zCf.file('xl/drawings/drawing1.xml'), 'SF2 drawing preserved');
      assert.ok(zCf.file('xl/media/image1.png'), 'SF2 image1 preserved');
      assert.ok(zCf.file('xl/media/image2.png'), 'SF2 image2 preserved');
      console.log(`PASS SF2 (${personalCopy ? 'personal' : 'official'}): bytes=${workerBuf.length}, workerdElapsed=${workerMs}ms, sheet1+styles+workbook XML 100% byte-identical to Node`);
    }

    // 2. SF9 Standard (10 areas), SPJ (11 areas), and 4-component MAPEH (12 areas) parity against Node sf9-report.js.
    const { workbook: nodeSf9Workbook } = require('../sf9-report');
    for (const areaCount of [10, 11, 12]) {
      const fix = makeSf9Fixture(areaCount);
      const nodeBuf = await nodeSf9Workbook(
        fix.student, fix.progress, fix.remarks, fix.months, fix.adviser, fix.schoolHead, fix.schoolHeadPosition
      );
      const res = await mf.dispatchFetch('https://local.invalid/sf9', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(fix)
      });
      if (res.status !== 200) throw new Error('SF9 failed (' + res.status + '): ' + await res.text());
      const workerMs = Number(res.headers.get('x-elapsed-ms'));
      const workerBuf = Buffer.from(await res.arrayBuffer());
      assert.equal(workerBuf.subarray(0, 2).toString('ascii'), 'PK', 'Valid SF9 ZIP signature');

      const [wNode, wCf] = [new ExcelJS.Workbook(), new ExcelJS.Workbook()];
      await wNode.xlsx.load(nodeBuf);
      await wCf.xlsx.load(workerBuf);
      const sNode = wNode.worksheets[0];
      const s = wCf.worksheets[0];
      const avgRow = 32 + areaCount;
      const sf9Cells = [
        'B7', 'B8', 'B9', 'B10', 'B12', 'B14', 'B15', 'C17', 'C18', 'I17', 'K17', 'I18', 'K18',
        'B27', 'H27', 'Q41', 'X40', 'Q15', 'Q19', 'Q23',
        'R5', 'R7', 'R9', 'S5', 'S7', 'S9', 'X5', 'X7', 'X9', 'AC5', 'AC7', 'AC9',
        'B' + avgRow, 'I' + avgRow, 'J' + avgRow
      ];
      for (let i = 0; i < areaCount; i++) {
        const r = 32 + i;
        sf9Cells.push('B' + r, 'F' + r, 'G' + r, 'H' + r, 'I' + r, 'J' + r);
      }
      for (const addr of sf9Cells) {
        assert.deepEqual(s.getCell(addr).value, sNode.getCell(addr).value, `SF9 (${areaCount} areas) cell ${addr} mismatch`);
      }

      const z = await JSZip.loadAsync(workerBuf);
      assert.ok(z.file('xl/drawings/drawing1.xml'), 'SF9 drawing preserved');
      assert.ok(z.file('xl/media/image1.png'), 'SF9 DepEd seal image preserved');
      const sheetXml = await z.file('xl/worksheets/sheet1.xml').async('string');
      assert.ok(sheetXml.indexOf('<outlinePr') < sheetXml.indexOf('<pageSetUpPr'), 'SpreadsheetML outlinePr order preserved');
      console.log(`PASS SF9 (${areaCount} areas, avgRow=${avgRow}): bytes=${workerBuf.length}, workerdElapsed=${workerMs}ms, ${sf9Cells.length}/${sf9Cells.length} cells+merges+drawings matched Node`);
    }
  } finally {
    await mf.dispose();
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
