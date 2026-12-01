// Reading .xlsx files in the browser without a library: an .xlsx is a zip of XML parts, and the
// browser inflates zip entries itself (DecompressionStream). Only what the imports need: the owner's
// workbook, and an old routes file turned into a voyage file.

const XLSX_RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
// Excel counts days from 1899-12-30.
const XLSX_EPOCH = Date.UTC(1899, 11, 30);

async function throughStream(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

async function unzip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("ce n'est pas un fichier .xlsx");
  const count = view.getUint16(end + 10, true);
  const decoder = new TextDecoder();
  const files = new Map();
  for (let i = 0, at = view.getUint32(end + 16, true); i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('fichier .xlsx abîmé');
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    files.set(name, method === 8 ? await throughStream(data, new DecompressionStream('deflate-raw')) : data.slice());
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

const xmlDocument = bytes => new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');

function columnIndex(reference) {
  return [...reference.match(/^[A-Z]+/)[0]].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

async function openXlsx(buffer) {
  const files = await unzip(buffer);
  if (!files.has('xl/workbook.xml')) throw new Error("ce n'est pas un classeur Excel");
  const targets = Object.fromEntries([...xmlDocument(files.get('xl/_rels/workbook.xml.rels')).getElementsByTagName('Relationship')]
    .map(relation => [relation.getAttribute('Id'), relation.getAttribute('Target')]));
  const sheets = new Map([...xmlDocument(files.get('xl/workbook.xml')).getElementsByTagName('sheet')].map(sheet => {
    const target = targets[sheet.getAttributeNS(XLSX_RELATIONS, 'id')];
    return [sheet.getAttribute('name'), target.startsWith('/') ? target.slice(1) : `xl/${target}`];
  }));
  const shared = files.has('xl/sharedStrings.xml')
    ? [...xmlDocument(files.get('xl/sharedStrings.xml')).getElementsByTagName('si')]
      .map(item => [...item.getElementsByTagName('t')].map(text => text.textContent).join(''))
    : [];
  return { files, sheets, shared };
}

function cellValue(cell, shared) {
  const type = cell.getAttribute('t');
  if (type === 'inlineStr') return [...cell.getElementsByTagName('t')].map(text => text.textContent).join('');
  const raw = cell.getElementsByTagName('v')[0]?.textContent;
  if (raw == null) return null;
  if (type === 's') return shared[Number(raw)];
  if (type === 'str' || type === 'e') return raw;
  if (type === 'b') return raw === '1';
  return Number(raw);
}

// Every row of a sheet, each a list of cells { value, style } by column, or null when it is absent.
function readSheet(book, name) {
  const path = book.sheets.get(name);
  if (!path) return null;
  const rows = [];
  for (const row of xmlDocument(book.files.get(path)).getElementsByTagName('row')) {
    const cells = [];
    for (const cell of row.getElementsByTagName('c')) {
      cells[columnIndex(cell.getAttribute('r'))] = { value: cellValue(cell, book.shared), style: cell.getAttribute('s') };
    }
    rows[Number(row.getAttribute('r')) - 1] = Array.from(cells, cell => cell ?? { value: null, style: null });
  }
  return Array.from(rows, row => row ?? []);
}

// The rows under the header as objects keyed by the header's names; empty rows left out.
function sheetRecords(rows) {
  const [header = [], ...body] = rows ?? [];
  return body
    .filter(row => row.some(cell => cell.value != null && cell.value !== ''))
    .map(row => ({
      values: Object.fromEntries(header.map((cell, i) => [cell.value, row[i]?.value ?? null])),
      cells: row,
    }));
}

const isoFromExcel = days => new Date(XLSX_EPOCH + Math.round(days) * 86_400_000).toISOString().slice(0, 10);
