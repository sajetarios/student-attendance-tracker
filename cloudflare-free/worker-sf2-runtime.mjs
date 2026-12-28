// Workers-native lightweight ExcelJS Workbook runtime for SF2 calculation.
// Replaces ExcelJS's heavy DOM/stream parser with a tiny in-memory cell grid.
import sf2Template from 'attendigo:sf2-template';

const COLS = [''];
for (let n = 1; n <= 104; n++) {
  let s = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) {
    s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  }
  COLS.push(s);
}
function colLetter(n) {
  if (n > 0 && n < COLS.length) return COLS[n];
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

class MiniCell {
  constructor(address) {
    this.address = address;
    this._value = null;
    this.numFmt = null;
    this.font = null;
    this.alignment = null;
    this.border = null;
    this.fill = null;
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
  }
  get formula() {
    return this._value && typeof this._value === 'object' && typeof this._value.formula === 'string'
      ? this._value.formula
      : undefined;
  }
  get result() {
    return this._value && typeof this._value === 'object' && typeof this._value.formula === 'string'
      ? this._value.result
      : undefined;
  }
}

class MiniWorksheet {
  constructor(name) {
    this.name = name;
    this._cells = new Map();
    this._rows = new Map();
    this._cols = new Map();
  }
  getColumn(index) {
    if (!this._cols.has(index)) this._cols.set(index, { width: 10, hidden: false });
    return this._cols.get(index);
  }
  getRow(index) {
    if (!this._rows.has(index)) this._rows.set(index, { height: 14, hidden: false });
    return this._rows.get(index);
  }
  getCell(rowOrAddr, colIndex) {
    const addr = typeof rowOrAddr === 'string'
      ? rowOrAddr
      : colLetter(colIndex) + rowOrAddr;
    let cell = this._cells.get(addr);
    if (!cell) {
      cell = new MiniCell(addr);
      this._cells.set(addr, cell);
    }
    return cell;
  }
  mergeCells() {
    // Geometry & merges are preserved verbatim in Attendigo_SF2_Master.xlsx.
  }
}

export class Workbook {
  constructor() {
    this.calcProperties = {};
    this.worksheets = [];
    this.xlsx = {
      readFile: async () => {
        const ws = new MiniWorksheet('SF2');
        for (const [addr, val] of Object.entries(sf2Template.referenceCells || {})) {
          ws.getCell(addr).value = val;
        }
        this.worksheets = [ws];
        return this;
      }
    };
  }
  addWorksheet(name) {
    const ws = new MiniWorksheet(name);
    this.worksheets.push(ws);
    return ws;
  }
}

export default { Workbook };
