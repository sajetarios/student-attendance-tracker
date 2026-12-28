// Workers-native pure-XML + native node:zlib SF9 Excel workbook generator.
// Preserves 100% of templates/SF9-G4-10.xlsx drawings, media, print setup,
// styles, merges, and dynamic average-row expansion in ~1-2 ms CPU.
import { Buffer } from 'node:buffer';
import { buildZip } from './fast-zip.mjs';
import sf9Template from 'attendigo:sf9-template';

const COLS = [''];
for (let n = 1; n <= 40; n++) {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) {
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  }
  COLS.push(s);
}
const colLetter = n => COLS[n];

function colIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n;
}

const xmlEscape = s => {
  const str = String(s ?? '');
  if (!/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(str)) return str;
  return str
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};

function encodeCellBody(v) {
  if (v == null || v === '') return { type: '', body: '' };
  if (typeof v === 'number' && Number.isFinite(v)) {
    return { type: '', body: '<v>' + v + '</v>' };
  }
  return { type: 'inlineStr', body: '<is><t xml:space="preserve">' + xmlEscape(v) + '</t></is>' };
}

let cachedEntries = null;
function templateEntries() {
  if (!cachedEntries) {
    cachedEntries = sf9Template.entries.map(e => ({
      name: e.name,
      text: e.text ?? null,
      compressed: e.compressedB64 ? Buffer.from(e.compressedB64, 'base64') : null,
      crc: e.crc,
      uncompressedSize: e.uncompressedSize
    }));
  }
  return cachedEntries;
}

function cloneStyleWithAlignment(originals, extraStyles, cache, baseId, alignPatch) {
  const key = `${baseId}:${alignPatch.vertical || ''}:${alignPatch.wrapText}:${alignPatch.shrinkToFit}`;
  if (cache.has(key)) return cache.get(key);
  const base = originals[baseId];
  if (!base) return baseId;
  let xf = base;
  const attrsToSet = [];
  if (alignPatch.vertical) attrsToSet.push(`vertical="${alignPatch.vertical}"`);
  if (alignPatch.wrapText !== undefined) attrsToSet.push(`wrapText="${alignPatch.wrapText ? '1' : '0'}"`);
  if (alignPatch.shrinkToFit !== undefined) attrsToSet.push(`shrinkToFit="${alignPatch.shrinkToFit ? '1' : '0'}"`);

  if (/<alignment\b/.test(xf)) {
    xf = xf.replace(/<alignment\b([^>]*?)(\/?>)/, (_, attrs, end) => {
      let cleaned = attrs;
      if (alignPatch.vertical) cleaned = cleaned.replace(/\s+vertical="[^"]*"/g, '');
      if (alignPatch.wrapText !== undefined) cleaned = cleaned.replace(/\s+wrapText="[^"]*"/g, '');
      if (alignPatch.shrinkToFit !== undefined) cleaned = cleaned.replace(/\s+shrinkToFit="[^"]*"/g, '');
      return '<alignment' + cleaned + ' ' + attrsToSet.join(' ') + end;
    });
  } else if (xf.endsWith('/>')) {
    xf = xf.slice(0, -2) + ` applyAlignment="1"><alignment ${attrsToSet.join(' ')}/></xf>`;
  } else {
    xf = xf.replace('</xf>', `<alignment ${attrsToSet.join(' ')}/></xf>`);
  }
  if (!/\bapplyAlignment="/.test(xf)) {
    xf = xf.replace(/<xf\b/, '<xf applyAlignment="1"');
  } else {
    xf = xf.replace(/\bapplyAlignment="[^"]*"/, 'applyAlignment="1"');
  }
  const nextId = originals.length + extraStyles.length;
  extraStyles.push(xf);
  cache.set(key, nextId);
  return nextId;
}

export async function buildSf9Workbook(
  student,
  progress,
  remarks,
  months,
  adviser,
  schoolHead = null,
  schoolHeadPosition = null
) {
  const base = templateEntries();
  const st = sf9Template.styles;
  const originals = st.originals;
  const extraStyles = [];
  const styleCache = new Map();

  let sheet = sf9Template.sheetXml;

  // Map of cell address -> { value?, hasValue?, styleId?, alignPatch? }
  const patches = new Map();
  const put = (addr, value) => {
    const prev = patches.get(addr) || {};
    patches.set(addr, { ...prev, value: value ?? null, hasValue: true });
  };
  const setStyle = (addr, styleId) => {
    const prev = patches.get(addr) || {};
    patches.set(addr, { ...prev, styleId });
  };
  const setAlign = (addr, alignPatch) => {
    const prev = patches.get(addr) || {};
    patches.set(addr, { ...prev, alignPatch });
  };

  const printedHead = schoolHead && schoolHeadPosition
    ? `${schoolHead} — ${schoolHeadPosition}`
    : schoolHead;

  const staticFields = {
    B7: student.brand?.region,
    B8: student.brand?.division,
    B9: null,
    B10: student.brand?.address,
    B12: student.school,
    B15: 'School Year ' + student.year,
    B14: 'LEARNER’S PERFORMANCE REPORT · DRAFT',
    C17: student.name,
    C18: student.lrn,
    I17: student.age,
    K17: student.sex,
    I18: student.grade,
    K18: student.section,
    B27: printedHead,
    H27: adviser,
    Q41: printedHead,
    X40: adviser
  };
  for (const [cell, value] of Object.entries(staticFields)) put(cell, value);

  if (schoolHead && schoolHeadPosition) {
    for (const addr of ['B27', 'Q41']) {
      setAlign(addr, { wrapText: false, shrinkToFit: true });
    }
  }

  const averageRow = 32 + (progress.areas?.length || 0);
  let mergeRemovals = [];
  let mergeAdditions = [];
  if (averageRow >= 43) {
    const row41Styles = sf9Template.row41Styles;
    const row42Styles = sf9Template.row42Styles;
    mergeRemovals = ['B42:H43', 'I42:I43', 'J42:K43'];
    for (let r = 42; r < averageRow; r++) {
      for (let c = 2; c <= 11; c++) {
        if (row41Styles[c] !== undefined) setStyle(colLetter(c) + r, row41Styles[c]);
      }
      mergeAdditions.push(`B${r}:E${r}`, `J${r}:K${r}`);
    }
    for (let c = 2; c <= 11; c++) {
      if (row42Styles[c] !== undefined) setStyle(colLetter(c) + averageRow, row42Styles[c]);
    }
    mergeAdditions.push(`B${averageRow}:H${averageRow}`, `J${averageRow}:K${averageRow}`);
    put('B' + averageRow, 'General Average');
  }

  (progress.areas || []).forEach(({ label, terms, final }, i) => {
    const row = 32 + i;
    if (averageRow >= 43 && i >= 6) put('B' + row, label);
    (terms || []).forEach((grade, t) => put('FGH'[t] + row, grade));
    put('I' + row, final);
    put('J' + row, final == null ? null : (final >= 75 ? 'Passed' : 'Failed'));
  });
  put('I' + averageRow, progress.average);
  put('J' + averageRow, progress.average == null ? null : (progress.average >= 75 ? 'Passed' : 'Failed'));

  for (let t = 1; t <= 3; t++) {
    const addr = 'Q' + (11 + t * 4);
    const text = (remarks || []).find(x => x.term === t)?.remark;
    put(addr, 'Term ' + t + (text ? '\n' + text : ''));
    setAlign(addr, { vertical: 'top', wrapText: true, shrinkToFit: true });
  }

  const totals = [0, 0, 0];
  const recorded = new Set();
  for (const m of (months || [])) {
    const offset = (m.month + 6) % 12;
    if (offset > 10 || recorded.has(offset)) continue;
    recorded.add(offset);
    const col = colLetter(18 + offset);
    [m.days, m.present, m.absent].forEach((v, i) => {
      put(col + [5, 7, 9][i], v);
      totals[i] += Number(v || 0);
    });
  }
  if (recorded.size > 0) {
    totals.forEach((v, i) => put('AC' + [5, 7, 9][i], v));
  }

  // Apply cell value and style patches directly on sheet1.xml.
  sheet = sheet.replace(/<c\b([^>]*\br="([A-Z]+\d+)"[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, attrs, addr, inner) => {
    const patch = patches.get(addr);
    if (!patch) return whole;
    patches.delete(addr);
    let a = attrs;
    const curStyleMatch = a.match(/\bs="(\d+)"/);
    let styleId = patch.styleId !== undefined
      ? patch.styleId
      : (curStyleMatch ? Number(curStyleMatch[1]) : null);
    if (patch.alignPatch && styleId !== null) {
      styleId = cloneStyleWithAlignment(originals, extraStyles, styleCache, styleId, patch.alignPatch);
    }
    if (styleId !== null) {
      if (curStyleMatch) a = a.replace(/\bs="\d+"/, `s="${styleId}"`);
      else a += ` s="${styleId}"`;
    }
    if (!patch.hasValue) {
      return inner === undefined ? `<c${a}/>` : `<c${a}>${inner}</c>`;
    }
    a = a.replace(/\s+t="[^"]*"/g, '');
    const enc = encodeCellBody(patch.value);
    return `<c${a}${enc.type ? ` t="${enc.type}"` : ''}>${enc.body}</c>`;
  });

  // Fallback: insert any patched cells absent from the raw template XML into their <row r="N"> in column order.
  if (patches.size > 0) {
    const byRow = new Map();
    for (const [addr, patch] of patches.entries()) {
      const m = addr.match(/^([A-Z]+)(\d+)$/);
      if (!m) continue;
      const rowNum = Number(m[2]);
      let styleId = patch.styleId !== undefined ? patch.styleId : null;
      if (patch.alignPatch && styleId !== null) {
        styleId = cloneStyleWithAlignment(originals, extraStyles, styleCache, styleId, patch.alignPatch);
      }
      const enc = patch.hasValue ? encodeCellBody(patch.value) : { type: '', body: '' };
      const tag = `<c r="${addr}"${styleId !== null ? ` s="${styleId}"` : ''}${enc.type ? ` t="${enc.type}"` : ''}>${enc.body}</c>`;
      if (!byRow.has(rowNum)) byRow.set(rowNum, []);
      byRow.get(rowNum).push({ col: colIndex(m[1]), tag });
    }
    sheet = sheet.replace(/<row\b([^>]*\br="(\d+)"[^>]*)>([\s\S]*?)<\/row>/g, (whole, attrs, n, body) => {
      const inserts = byRow.get(Number(n));
      if (!inserts) return whole;
      const existing = [...body.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)]
        .map(m => ({ col: colIndex(m[1]), tag: m[0] }));
      const merged = [...existing, ...inserts].sort((a, b) => a.col - b.col);
      return `<row${attrs}>${merged.map(x => x.tag).join('')}</row>`;
    });
  }

  // Update mergeCells when dynamic averageRow expansion occurred.
  if (mergeRemovals.length || mergeAdditions.length) {
    const removeSet = new Set(mergeRemovals);
    sheet = sheet.replace(/<mergeCells count="(\d+)">([\s\S]*?)<\/mergeCells>/, (_, _count, body) => {
      const existing = [...body.matchAll(/<mergeCell ref="([^"]+)"\/>/g)]
        .map(m => m[1])
        .filter(ref => !removeSet.has(ref));
      const existingSet = new Set(existing);
      for (const add of mergeAdditions) {
        if (!existingSet.has(add)) {
          existing.push(add);
          existingSet.add(add);
        }
      }
      return `<mergeCells count="${existing.length}">${existing.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`;
    });
  }

  const out = [...base, { name: 'xl/worksheets/sheet1.xml', data: sheet }];
  if (extraStyles.length) {
    const nextStyles =
      st.prefix +
      `<cellXfs count="${originals.length + extraStyles.length}">${st.xfsInner}${extraStyles.join('')}</cellXfs>` +
      st.suffix;
    out.push({ name: 'xl/styles.xml', data: nextStyles });
  } else {
    out.push({
      name: 'xl/styles.xml',
      compressed: Buffer.from(st.compressedB64, 'base64'),
      crc: st.crc,
      uncompressedSize: st.uncompressedSize
    });
  }
  return buildZip(out);
}

export default { buildSf9Workbook };
