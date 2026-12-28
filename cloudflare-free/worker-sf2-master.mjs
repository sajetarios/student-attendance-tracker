// Pre-compiled Cloudflare Workers Free SF2 Master Workbook renderer.
// Matches sf2-master-export.js cell-for-cell (values, formulas, styles, hidden
// rows/columns, evidence ledger, drawings, and images) with zero runtime XML
// regex scans (~1.5-2.5 ms CPU total inside workerd).
import { Buffer } from 'node:buffer';
import { buildZip } from './fast-zip.mjs';
import sf2Template from 'attendigo:sf2-template';
import { referenceDateSlots } from '../sf2-reference-workbook.js';

const STYLE_OFFSET = 259; // Original style count in the sanitized JUL master.

const COLS = [''];
for (let n = 1; n <= 104; n++) {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) {
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  }
  COLS.push(s);
}
const col = n => COLS[n];

const xml = s => {
  const str = String(s ?? '');
  if (!/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(str)) return str;
  return str
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};

const SLOTS_SET = new Set([
  ...Array.from({ length: 50 }, (_, i) => 13 + i),
  ...Array.from({ length: 50 }, (_, i) => 64 + i)
]);

function encode(v) {
  if (v == null) return { type: '', body: '' };
  if (typeof v === 'number' && Number.isFinite(v)) return { type: '', body: '<v>' + v + '</v>' };
  if (typeof v === 'object' && typeof v.formula === 'string') {
    const n = v.result;
    const kind = typeof n === 'string' ? 'str' : '';
    return { type: kind, body: '<f>' + xml(v.formula) + '</f>' + (n == null ? '' : '<v>' + xml(n) + '</v>') };
  }
  return { type: 'inlineStr', body: '<is><t xml:space="preserve">' + xml(v) + '</t></is>' };
}

let cachedStaticEntries = null;
let cachedWbOfficial = null;
let cachedWbPersonal = null;

function initStaticZipEntries() {
  if (cachedStaticEntries) return;
  cachedStaticEntries = sf2Template.staticEntries.map(e => ({
    name: e.name,
    compressed: Buffer.from(e.compressedB64, 'base64'),
    crc: e.crc,
    uncompressedSize: e.uncompressedSize
  }));
  cachedWbOfficial = {
    name: 'xl/workbook.xml',
    compressed: Buffer.from(sf2Template.workbookOfficial.compressedB64, 'base64'),
    crc: sf2Template.workbookOfficial.crc,
    uncompressedSize: sf2Template.workbookOfficial.uncompressedSize
  };
  cachedWbPersonal = {
    name: 'xl/workbook.xml',
    compressed: Buffer.from(sf2Template.workbookPersonal.compressedB64, 'base64'),
    crc: sf2Template.workbookPersonal.crc,
    uncompressedSize: sf2Template.workbookPersonal.uncompressedSize
  };
}

export const MASTER = '/bundle/templates/Attendigo_SF2_Master.xlsx';

export async function renderMasterWorkbook({
  calculated,
  data,
  summary,
  month,
  personalCopy = false,
  schoolName,
  schoolId,
  schoolYear,
  gradeLevel,
  section,
  adviserName,
  schoolHeadName
}) {
  initStaticZipEntries();

  const changes = new Map();
  const set = (address, value, shade = null, format = null) => changes.set(address, { value, shade, format });
  const source = calculated.worksheets[0];
  const read = address => {
    const c = source.getCell(address);
    return c.formula ? { formula: c.formula, result: c.result } : c.value;
  };
  const copy = address => set(address, read(address));
  const cache = (address, formula, result, format = null) => set(address, { formula, result }, null, format);
  const { slots } = referenceDateSlots(month, data.dates);
  const groups = [
    data.students.filter(x => String(x.sex).toUpperCase() === 'MALE'),
    data.students.filter(x => String(x.sex).toUpperCase() === 'FEMALE')
  ];

  set('G6', schoolId || null);
  set('N6', schoolYear || null);
  copy('AA6');
  set('G7', schoolName || null);
  set('AA7', String(gradeLevel || '').replace(/^Grade\s+/i, ''));
  set('AF7', section);

  if (personalCopy) {
    set('A2', 'Subject Attendance Report');
    set('A3', 'UNOFFICIAL — ' + (data.subject?.label || 'Selected subject') + ' — Not for official submission');
    set('G9', 'White blank = present | Gray = no record | X = absent (subject only)');
    set('T118', 'White blank: Present; Gray: no record (not absent); X: Absent; Upper half shaded: Late; E: Excused; —: No class; !: Review.');
    for (const a of ['AE139', 'AE140', 'AE142', 'AE144', 'AE145', 'AE146']) set(a, null);
    set('AE142', 'Subject teacher reference only');
    set('A117', 'SUBJECT REPORT GUIDE:');
    set('A118', '1. Only the selected subject is included. Not for official submission.');
    set('A119', '2. Present includes late arrivals; X and E are confirmed absences.');
    set('A120', '3. Class days follow the elapsed timetable and calendar; averages use fully recorded class days.');
    set('A130', 'Enrollment and movement figures come from the section records. Consecutive absences refer to this subject.');
    set('A132', 'No recorded complete class day: attendance averages and percentages are N/A.');
  } else {
    set('A2', 'SF2 Preparation Worksheet');
    set('A3', 'Supporting daily attendance record — Verify against the school’s LIS-issued SF2');
    set('AE139', 'Prepared for school verification');
    set('AE140', adviserName || null);
    set('AE145', schoolHeadName || null);
  }

  for (const address of ['AO6', 'AO9', 'AQ9', 'AO13', 'AO14', 'AP14', 'AO15', 'AP15', 'AO16', 'AP16', 'AO18', 'AP18']) {
    set(address, null);
  }
  for (let i = 0; i < 25; i++) {
    copy(col(7 + i) + '10');
    copy(col(7 + i) + '11');
  }

  const helper = new Map();
  const addHelper = (row, address, value) => {
    let arr = helper.get(row);
    if (!arr) {
      arr = [];
      helper.set(row, arr);
    }
    const v = encode(value);
    arr.push('<c r="' + address + '"' + (v.type ? ' t="' + v.type + '"' : '') + '>' + v.body + '</c>');
  };

  const active = new Set();
  const PERSONAL_CODES = {
    PRESENT: 'P',
    LATE: 'L',
    SUBJECT_ABSENT: 'X',
    EXCUSED: 'E',
    NO_RECORD: 'NR',
    NO_CLASS: '—',
    CONFLICT: '!',
    FUTURE: 'FUTURE'
  };

  for (let g = 0; g < 2; g++) {
    const start = g ? 64 : 13;
    const end = start + 49;
    const total = g ? 114 : 63;
    for (let i = 0; i < 50; i++) {
      const row = start + i;
      const learner = groups[g][i];
      if (learner) active.add(row);
      copy('A' + row);
      copy('B' + row);
      for (let slot = 0; slot < 25; slot++) {
        const d = slots[slot];
        const address = col(7 + slot) + row;
        if (!learner || d < 0) {
          set(address, null);
          continue;
        }
        const status = personalCopy ? (learner.subjectDays?.[d] || learner.days[d]) : learner.days[d];
        if (personalCopy) {
          const code = PERSONAL_CODES[status] || 'NR';
          addHelper(row, col(47 + slot) + row, code);
          set(
            address,
            code === 'P' || code === 'L' || code === 'NR' || code === 'FUTURE' ? null : code,
            code === 'L' ? 'late' : code === 'NR' || code === 'FUTURE' ? 'gray' : null
          );
        } else if (status === 'PRESENT' && learner.lateDays?.[d] === true) {
          set(address, null, 'late');
        } else {
          copy(address);
        }
      }
      const absence = read('AF' + row);
      if (personalCopy && absence && typeof absence === 'object') {
        cache('AF' + row, 'COUNTIF(AU' + row + ':BS' + row + ',"X")', absence.result);
      } else {
        copy('AF' + row);
      }
      const present = read('AG' + row);
      if (personalCopy && present && typeof present === 'object') {
        cache('AG' + row, 'COUNTIF(AU' + row + ':BS' + row + ',"P")+COUNTIF(AU' + row + ':BS' + row + ',"L")', present.result);
      } else {
        copy('AG' + row);
      }
      if (learner && !personalCopy) {
        const tardy = Array.isArray(learner.lateDays) ? learner.lateDays.filter(Boolean).length : 0;
        addHelper(row, 'BT' + row, tardy);
        set('AH' + row, tardy ? 'Tardy: ' + tardy : null);
      }
    }
    for (let slot = 0; slot < 25; slot++) {
      const address = col(7 + slot) + total;
      const v = read(address);
      const c = col(47 + slot);
      if (personalCopy && v && typeof v === 'object') {
        cache(address, 'COUNTIF(' + c + start + ':' + c + end + ',"P")+COUNTIF(' + c + start + ':' + c + end + ',"L")', v.result);
      } else {
        copy(address);
      }
    }
    copy('AF' + total);
    copy('AG' + total);
  }

  for (let slot = 0; slot < 25; slot++) copy(col(7 + slot) + '115');
  copy('AF115');
  copy('AG115');
  cache('AG117', 'AA6', read('AA6'), 'month');

  if (personalCopy) {
    const complete = summary?.completeSubjectDates || [];
    const days = complete.filter(Boolean).length;
    const classDates = data.subjectClassDates || complete;
    const classDays = classDates.filter(Boolean).length;
    const incomplete = days < classDays;
    const uncertain = data.subjectScheduleUncertain === true;
    set(
      'A128',
      incomplete || uncertain
        ? `Provisional: ${days} of ${classDays} class days fully recorded.${uncertain ? ' Schedule needs review.' : ''}`
        : null
    );
    for (let slot = 0; slot < 25; slot++) {
      const d = slots[slot];
      const hc = col(47 + slot);
      addHelper(114, hc + '114', d >= 0 && classDates[d] ? 1 : 0);
      addHelper(115, hc + '115', d >= 0 && complete[d] ? 1 : 0);
    }
    cache('AJ117', 'SUM(AU114:BS114)', classDays);
    for (const r of [119, 121, 123, 125, 127, 128, 130, 132, 134, 136]) {
      for (const [i, c] of ['AK', 'AL', 'AM'].entries()) {
        const v = read(c + r);
        if (r === 127) {
          const row = [63, 114, 115][i];
          const result = typeof v === 'object' ? v.result : v;
          cache(c + r, 'IFERROR(SUMPRODUCT(G' + row + ':AE' + row + ',AU115:BS115)/SUM(AU115:BS115),"N/A")', result, 'decimal');
        } else if (r === 125 || r === 128) {
          if (v && typeof v === 'object' && v.formula) cache(c + r, v.formula, v.result, 'percent');
          else set(c + r, v, null, 'percent');
        } else {
          copy(c + r);
        }
      }
    }
  } else {
    cache('AJ117', 'COUNT(G10:AE10)', data.dates.length);
    for (const r of [119, 121, 123, 125, 127, 128, 130, 132, 134, 136]) {
      for (const c of ['AK', 'AL', 'AM']) copy(c + r);
    }
  }

  // Use pre-parsed styles.xml blocks from attendigo:sf2-template (zero regex parsing).
  const st = sf2Template.styles;
  const originals = st.originals;
  const lateFill = st.fillCount;
  const lateStyles = new Map();
  const numberStyles = new Map();

  const styleForLate = id => {
    const existing = lateStyles.get(id);
    if (existing) return existing.id;
    const base = originals[id];
    if (!base) throw new Error('Missing SF2 grid style ' + id);
    let xf = base.replace(/\bfillId="\d+"/, 'fillId="' + lateFill + '"');
    if (/\bapplyFill="/.test(xf)) xf = xf.replace(/\bapplyFill="[^"]*"/, 'applyFill="1"');
    else xf = xf.replace(/<xf\b/, '<xf applyFill="1"');
    const next = originals.length + lateStyles.size + numberStyles.size;
    lateStyles.set(id, { id: next, xf });
    return next;
  };

  const styleForNumber = (id, format) => {
    const key = id + ':' + format;
    const existing = numberStyles.get(key);
    if (existing) return existing.id;
    const base = originals[id];
    if (!base) throw new Error('Missing SF2 summary style ' + id);
    let xf = base.replace(/\bnumFmtId="\d+"/, 'numFmtId="' + (format === 'percent' ? 9 : format === 'decimal' ? 2 : 0) + '"');
    if (format === 'month' || format === 'percent' || format === 'decimal') {
      if (/<alignment\b/.test(xf)) {
        xf = xf.replace(
          /<alignment\b([^>]*?)(\/?>)/,
          (_, attrs, end) =>
            '<alignment' +
            attrs.replace(/\s+wrapText="[^"]*"/g, '').replace(/\s+shrinkToFit="[^"]*"/g, '') +
            ' wrapText="0" shrinkToFit="1"' +
            end
        );
      }
    }
    if (/\bapplyNumberFormat="/.test(xf)) xf = xf.replace(/\bapplyNumberFormat="[^"]*"/, 'applyNumberFormat="1"');
    else xf = xf.replace(/<xf\b/, '<xf applyNumberFormat="1"');
    const next = originals.length + lateStyles.size + numberStyles.size;
    numberStyles.set(key, { id: next, xf });
    return next;
  };

  // Single linear pass over pre-tokenized sheet1.xml rows (zero regexes).
  const sh = sf2Template.sheet;
  const parts = [sh.prefix];
  const rows = sh.rows;
  for (let ri = 0; ri < rows.length; ri++) {
    const rowDef = rows[ri];
    if (typeof rowDef === 'string') {
      parts.push(rowDef);
      continue;
    }
    const rowNum = rowDef[0];
    const hasHelper = helper.has(rowNum);
    let rowAttrs = hasHelper ? rowDef[2] : rowDef[1];
    if (SLOTS_SET.has(rowNum) && !active.has(rowNum)) {
      rowAttrs += ' hidden="1"';
    }
    parts.push('<row', rowAttrs, '>');
    const cells = rowDef[3];
    for (let ci = 0; ci < cells.length; ci++) {
      const cell = cells[ci];
      const addr = cell[0];
      const patch = changes.get(addr);
      if (!patch) {
        const orig = cell[2];
        if (orig === 0) {
          parts.push('<c r="', addr, '" s="', cell[1], '"/>');
        } else if (orig === 1) {
          parts.push('<c r="', addr, '" s="', cell[1], '"></c>');
        } else {
          parts.push(orig);
        }
        continue;
      }
      changes.delete(addr);
      let sid = cell[1];
      if (patch.shade || patch.format) {
        if (sid < 0) throw new Error('Missing original grid style ' + addr);
        sid = patch.format
          ? styleForNumber(sid, patch.format)
          : patch.shade === 'late'
            ? styleForLate(sid)
            : sid + STYLE_OFFSET;
      }
      const v = encode(patch.value);
      if (v.type) {
        parts.push('<c r="', addr, '" s="', sid, '" t="', v.type, '">', v.body, '</c>');
      } else {
        parts.push('<c r="', addr, '" s="', sid, '">', v.body, '</c>');
      }
    }
    if (hasHelper) {
      parts.push(helper.get(rowNum).join(''));
    }
    parts.push('</row>');
  }
  if (changes.size) {
    throw new Error('SF2 master cells missing: ' + [...changes.keys()].slice(0, 8).join(', '));
  }
  parts.push(sh.suffix);
  const sheetXml = parts.join('');

  const extraStyles = [...lateStyles.values(), ...numberStyles.values()].sort((a, b) => a.id - b.id);
  let stylesEntry;
  if (extraStyles.length) {
    const gradient = lateStyles.size
      ? '<fill><gradientFill degree="90"><stop position="0"><color rgb="FF000000"/></stop><stop position="0.499"><color rgb="FF000000"/></stop><stop position="0.5"><color rgb="FFFFFFFF"/></stop><stop position="1"><color rgb="FFFFFFFF"/></stop></gradientFill></fill>'
      : '';
    const fillsXml = lateStyles.size
      ? '<fills count="' + (lateFill + 1) + '">' + st.fillsInner + gradient + '</fills>'
      : '<fills count="' + lateFill + '">' + st.fillsInner + '</fills>';
    const xfsXml =
      '<cellXfs count="' +
      (originals.length + extraStyles.length) +
      '">' +
      st.xfsInner +
      extraStyles.map(x => x.xf).join('') +
      '</cellXfs>';
    stylesEntry = { name: 'xl/styles.xml', data: st.prefix + fillsXml + st.mid + xfsXml + st.suffix };
  } else {
    stylesEntry = {
      name: 'xl/styles.xml',
      compressed: Buffer.from(st.compressedB64, 'base64'),
      crc: st.crc,
      uncompressedSize: st.uncompressedSize
    };
  }

  return buildZip([
    ...cachedStaticEntries,
    personalCopy ? cachedWbPersonal : cachedWbOfficial,
    stylesEntry,
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
  ]);
}

export default { renderMasterWorkbook, MASTER };
