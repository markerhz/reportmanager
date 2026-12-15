/* ===== SHARED GOOGLE SHEETS .XLSX FETCHER & IT EQUIPMENT PARSER =====
 * Zero-dependency, runtime-agnostic ESM module: works in BOTH Cloudflare Pages
 * Functions (Workers runtime — no npm install / build command required)
 * and Node.js (v18+/v20+/v22+/v26+) CLI scripts.
 *
 * Parses Google Sheet tab "Summary" for TITAN EDGE Encoders, including full
 * OOXML <mergeCells> propagation (Col A borrower merges across 1A/1B pairs).
 */

export const DEFAULT_EQUIPMENT_FILE_ID = '1RUuOCk0EGDlN5a_J0NwTGoWFzlIk-IXE';
export const DEFAULT_EQUIPMENT_SHEET_NAME = 'Summary';
export const EQUIPMENT_SOURCE_TAG = 'google-sheet-equipment';
export const EQUIPMENT_DEFAULT_BRAND = 'TITAN EDGE';
export const EQUIPMENT_DEFAULT_CATEGORY = 'Encoder';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

export class EquipmentSyncError extends Error {
  constructor(code, message, { status = 500, details = '' } = {}) {
    super(message);
    this.name = 'EquipmentSyncError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isValidGoogleFileId(fileId) {
  return typeof fileId === 'string' && /^[a-zA-Z0-9_-]{10,128}$/.test(fileId);
}

export function isZipBinary(bytes) {
  return (
    bytes &&
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

async function fetchWithTimeout(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AISPlayReportManager/2.0; +https://liveaisplay.pages.dev)',
        Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/octet-stream, */*'
      }
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new EquipmentSyncError(
        'FETCH_TIMEOUT',
        `หมดเวลาการเชื่อมต่อขณะดาวน์โหลดไฟล์อุปกรณ์จาก Google Sheets (เกิน ${Math.round(timeoutMs / 1000)} วินาที)`,
        { status: 502, details: 'Fetch aborted due to timeout' }
      );
    }
    throw new EquipmentSyncError(
      'FETCH_FAILED',
      'ไม่สามารถเชื่อมต่อ Google Sheets เพื่อดาวน์โหลดไฟล์อุปกรณ์ได้',
      { status: 502, details: err?.message || String(err) }
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads the equipment spreadsheet as .xlsx (tries Google Sheets export first,
 * falls back to Google Drive uc?export=download).
 */
export async function downloadEquipmentXlsx(
  fileId = DEFAULT_EQUIPMENT_FILE_ID,
  { fetchImpl = globalThis.fetch, timeoutMs = 25000 } = {}
) {
  const cleanId = String(fileId || '').trim();
  if (!isValidGoogleFileId(cleanId)) {
    throw new EquipmentSyncError(
      'INVALID_FILE_ID',
      'รหัสไฟล์ Google Sheet (fileId) ไม่ถูกต้อง',
      { status: 400, details: `Invalid fileId: ${cleanId.slice(0, 64)}` }
    );
  }

  const candidateUrls = [
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cleanId)}/export?format=xlsx`,
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(cleanId)}`
  ];

  const errors = [];
  for (const url of candidateUrls) {
    try {
      const res = await fetchWithTimeout(url, fetchImpl, timeoutMs);
      if (!res.ok) {
        errors.push(`HTTP ${res.status} (${url})`);
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (isZipBinary(bytes)) {
        return {
          bytes,
          fileId: cleanId,
          byteLength: bytes.length,
          finalUrl: res.url || url
        };
      }
      const ct = res.headers.get('content-type') || '';
      errors.push(`Non-XLSX response (${ct || 'unknown'}, ${bytes.length} bytes)`);
    } catch (err) {
      errors.push(err?.message || String(err));
    }
  }

  throw new EquipmentSyncError(
    'DRIVE_HTML_RESPONSE',
    'ไม่สามารถดาวน์โหลดไฟล์ .xlsx อุปกรณ์จาก Google Sheets ได้ (กรุณาตรวจสอบสิทธิ์การแชร์ไฟล์เป็น Anyone with the link)',
    { status: 502, details: errors.join(' | ') }
  );
}

/* ===== ZERO-DEPENDENCY OOXML (.XLSX) ZIP + XML + MERGECELL READER ===== */

function readZipCentralDirectory(bytes) {
  const len = bytes.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, len - 65557);

  let eocdPos = -1;
  for (let i = len - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new EquipmentSyncError(
      'INVALID_XLSX',
      'โครงสร้างไฟล์ ZIP ของ .xlsx ไม่สมบูรณ์',
      { status: 502, details: `Byte length: ${len}` }
    );
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const entries = new Map();

  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= len; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = UTF8_DECODER.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)).replace(/^\/+/, '');
    entries.set(name, { name, method, compSize, uncompSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

async function extractZipEntryText(bytes, entry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localOffset;
  if (off + 30 > bytes.length || view.getUint32(off, true) !== 0x04034b50) {
    throw new EquipmentSyncError(
      'INVALID_XLSX',
      `ไม่สามารถอ่านข้อมูลภายในไฟล์ .xlsx (${entry.name})`,
      { status: 502, details: `Invalid local header at ${off}` }
    );
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const compressed = bytes.subarray(dataStart, dataStart + entry.compSize);

  if (entry.method === 0) {
    return UTF8_DECODER.decode(compressed);
  }
  if (entry.method === 8) {
    const ds = new DecompressionStream('deflate-raw');
    const readPromise = new Response(ds.readable).text();
    const writer = ds.writable.getWriter();
    await writer.write(compressed);
    await writer.close();
    return await readPromise;
  }

  throw new EquipmentSyncError(
    'INVALID_XLSX',
    `ไฟล์ .xlsx ใช้รูปแบบการบีบอัดที่ไม่รองรับ (method ${entry.method})`,
    { status: 502, details: `Entry ${entry.name} method=${entry.method}` }
  );
}

function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str;
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default:
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const cp = parseInt(entity.slice(2), 16);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
        }
        if (entity.startsWith('#')) {
          const cp = parseInt(entity.slice(1), 10);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
        }
        return match;
    }
  });
}

function getXmlAttr(tagText, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = tagText.match(re);
  if (!m) return '';
  return decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]);
}

function parseWorkbookSheets(workbookXml, relsXml) {
  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?\s*>/g;
  let m;
  while ((m = relRe.exec(relsXml)) !== null) {
    const attrs = m[1];
    const id = getXmlAttr(attrs, 'Id');
    const target = getXmlAttr(attrs, 'Target');
    if (id && target) {
      const clean = target.replace(/^\/+/, '');
      relMap.set(id, clean.startsWith('xl/') ? clean : `xl/${clean}`);
    }
  }

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*?)\/?\s*>/g;
  while ((m = sheetRe.exec(workbookXml)) !== null) {
    const attrs = m[1];
    const name = getXmlAttr(attrs, 'name');
    const rid = getXmlAttr(attrs, 'r:id') || getXmlAttr(attrs, 'id');
    const target = relMap.get(rid) || '';
    if (name) {
      sheets.push({ name, rid, target });
    }
  }
  return sheets;
}

function extractAllTextTags(fragment) {
  let out = '';
  let pos = 0;
  while (pos < fragment.length) {
    const open = fragment.indexOf('<t', pos);
    if (open < 0) break;
    const nextChar = fragment.charCodeAt(open + 2);
    if (nextChar !== 62 && nextChar !== 32 && nextChar !== 9 && nextChar !== 10 && nextChar !== 13 && nextChar !== 47) {
      pos = open + 2;
      continue;
    }
    const gt = fragment.indexOf('>', open + 2);
    if (gt < 0) break;
    if (fragment.charCodeAt(gt - 1) === 47) {
      pos = gt + 1;
      continue;
    }
    const close = fragment.indexOf('</t>', gt + 1);
    if (close < 0) break;
    out += decodeXmlEntities(fragment.slice(gt + 1, close));
    pos = close + 4;
  }
  return out;
}

function parseSharedStrings(xml) {
  const sst = [];
  let pos = 0;
  while (pos < xml.length) {
    const siStart = xml.indexOf('<si', pos);
    if (siStart < 0) break;
    const ch = xml.charCodeAt(siStart + 3);
    if (ch !== 62 && ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) {
      pos = siStart + 3;
      continue;
    }
    const gt = xml.indexOf('>', siStart + 3);
    if (gt < 0) break;
    const siEnd = xml.indexOf('</si>', gt + 1);
    if (siEnd < 0) break;
    sst.push(extractAllTextTags(xml.slice(gt + 1, siEnd)));
    pos = siEnd + 5;
  }
  return sst;
}

function parseCellRef(ref) {
  let col = 0;
  let i = 0;
  while (i < ref.length) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
      i++;
    } else if (code >= 97 && code <= 122) {
      col = col * 26 + (code - 96);
      i++;
    } else {
      break;
    }
  }
  const row = parseInt(ref.slice(i), 10);
  return { row, col: col - 1 };
}

function extractSimpleTag(fragment, tagName) {
  const openTag = `<${tagName}`;
  const start = fragment.indexOf(openTag);
  if (start < 0) return null;
  const after = fragment.charCodeAt(start + openTag.length);
  if (after !== 62 && after !== 32 && after !== 9 && after !== 10 && after !== 13 && after !== 47) {
    return null;
  }
  const gt = fragment.indexOf('>', start + openTag.length);
  if (gt < 0 || fragment.charCodeAt(gt - 1) === 47) return '';
  const closeTag = `</${tagName}>`;
  const end = fragment.indexOf(closeTag, gt + 1);
  if (end < 0) return null;
  return fragment.slice(gt + 1, end);
}

function parseMergeCells(sheetXml) {
  const merges = [];
  const mcRe = /<mergeCell\b([^>]*?)\/?\s*>/g;
  let m;
  while ((m = mcRe.exec(sheetXml)) !== null) {
    const ref = getXmlAttr(m[1], 'ref');
    if (!ref || !ref.includes(':')) continue;
    const [startRef, endRef] = ref.split(':');
    const s = parseCellRef(startRef.trim());
    const e = parseCellRef(endRef.trim());
    if (Number.isInteger(s.row) && Number.isInteger(e.row) && s.col >= 0 && e.col >= 0) {
      merges.push({ s, e });
    }
  }
  return merges;
}

function parseWorksheetRowMap(sheetXml, sharedStrings) {
  const sheetDataStart = sheetXml.indexOf('<sheetData');
  if (sheetDataStart < 0) return { rowMap: new Map(), maxExcelRow: 0 };
  const sheetDataEnd = sheetXml.indexOf('</sheetData>', sheetDataStart);
  const endLimit = sheetDataEnd >= 0 ? sheetDataEnd : sheetXml.length;

  const rowMap = new Map();
  let maxExcelRow = 0;
  let lastRowNum = 0;
  let pos = sheetDataStart;

  while (pos < endLimit) {
    const rowStart = sheetXml.indexOf('<row', pos);
    if (rowStart < 0 || rowStart >= endLimit) break;
    const chAfter = sheetXml.charCodeAt(rowStart + 4);
    if (chAfter !== 32 && chAfter !== 62 && chAfter !== 9 && chAfter !== 10 && chAfter !== 13 && chAfter !== 47) {
      pos = rowStart + 4;
      continue;
    }
    const rowTagEnd = sheetXml.indexOf('>', rowStart + 4);
    if (rowTagEnd < 0 || rowTagEnd >= endLimit) break;

    const rowTagAttrs = sheetXml.slice(rowStart + 4, rowTagEnd);
    const rAttr = getXmlAttr(rowTagAttrs, 'r');
    const excelRow = rAttr ? parseInt(rAttr, 10) : lastRowNum + 1;
    lastRowNum = excelRow;
    if (excelRow > maxExcelRow) maxExcelRow = excelRow;

    if (sheetXml.charCodeAt(rowTagEnd - 1) === 47) {
      pos = rowTagEnd + 1;
      continue;
    }

    const rowClose = sheetXml.indexOf('</row>', rowTagEnd + 1);
    if (rowClose < 0 || rowClose > endLimit) break;

    const cells = new Array(15).fill('');
    let hasCell = false;
    let cPos = rowTagEnd + 1;

    while (cPos < rowClose) {
      const cStart = sheetXml.indexOf('<c', cPos);
      if (cStart < 0 || cStart >= rowClose) break;
      const cNext = sheetXml.charCodeAt(cStart + 2);
      if (cNext !== 32 && cNext !== 62 && cNext !== 9 && cNext !== 10 && cNext !== 13 && cNext !== 47) {
        cPos = cStart + 2;
        continue;
      }
      const cTagEnd = sheetXml.indexOf('>', cStart + 2);
      if (cTagEnd < 0 || cTagEnd > rowClose) break;

      if (sheetXml.charCodeAt(cTagEnd - 1) === 47) {
        cPos = cTagEnd + 1;
        continue;
      }
      const cClose = sheetXml.indexOf('</c>', cTagEnd + 1);
      if (cClose < 0 || cClose > rowClose) break;

      const cAttrs = sheetXml.slice(cStart + 2, cTagEnd);
      const cellRef = getXmlAttr(cAttrs, 'r');
      const colIdx = cellRef ? parseCellRef(cellRef).col : -1;

      if (colIdx >= 0 && colIdx <= 14) {
        const cellType = getXmlAttr(cAttrs, 't');
        const body = sheetXml.slice(cTagEnd + 1, cClose);
        let value = '';

        if (cellType === 's') {
          const v = extractSimpleTag(body, 'v');
          if (v !== null && v !== '') {
            const idx = parseInt(v, 10);
            value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
          }
        } else if (cellType === 'b') {
          const v = extractSimpleTag(body, 'v');
          value = v === '1' ? 'TRUE' : 'FALSE';
        } else if (cellType === 'inlineStr') {
          const isBody = extractSimpleTag(body, 'is');
          value = isBody !== null ? extractAllTextTags(isBody) : '';
        } else if (cellType === 'str' || cellType === 'e') {
          const v = extractSimpleTag(body, 'v');
          value = v !== null ? decodeXmlEntities(v) : '';
        } else {
          const v = extractSimpleTag(body, 'v');
          value = v !== null ? decodeXmlEntities(v) : '';
        }

        if (value !== '') {
          cells[colIdx] = value;
          hasCell = true;
        }
      }

      cPos = cClose + 4;
    }

    if (hasCell) {
      rowMap.set(excelRow, cells);
    }
    pos = rowClose + 6;
  }

  // Propagate merged cell values (e.g. Col A borrower merged across A/B pairs)
  const merges = parseMergeCells(sheetXml);
  for (const merge of merges) {
    if (merge.s.col > 14) continue;
    const topRow = rowMap.get(merge.s.row);
    const topVal = topRow ? topRow[merge.s.col] : '';
    if (topVal === '' || topVal === undefined) continue;
    for (let r = merge.s.row; r <= merge.e.row; r++) {
      let targetRow = rowMap.get(r);
      if (!targetRow) continue;
      for (let c = merge.s.col; c <= Math.min(merge.e.col, 14); c++) {
        if (targetRow[c] === '' || targetRow[c] === undefined) {
          targetRow[c] = topVal;
        }
      }
    }
  }

  return { rowMap, maxExcelRow, mergeCount: merges.length };
}

function cleanMultilineText(val) {
  return String(val ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Parses binary .xlsx bytes of the IT Equipment sheet ("Summary") into normalized
 * Firestore `equipment` documents matching `js/equipment.js` schema.
 *
 * Mapping:
 *   Col B -> name (ชื่อเครื่อง)
 *   Fixed -> brand: "TITAN EDGE"
 *   Fixed -> category: "Encoder"
 *   Col E -> serial (S/N)
 *   Col A -> holder (ชื่อผู้เบิก, with merged-cell propagation)
 *   Col M -> notes (หมายเหตุ)
 */
export async function parseEquipmentWorkbook(
  inputBytes,
  {
    fileId = DEFAULT_EQUIPMENT_FILE_ID,
    sheetName = DEFAULT_EQUIPMENT_SHEET_NAME,
    brand = EQUIPMENT_DEFAULT_BRAND,
    category = EQUIPMENT_DEFAULT_CATEGORY,
    syncedAt = new Date().toISOString()
  } = {}
) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (!isZipBinary(bytes)) {
    throw new EquipmentSyncError(
      'INVALID_XLSX',
      'ไฟล์อินพุตไม่ใช่ไฟล์ .xlsx (ZIP header ไม่ถูกต้อง)',
      { status: 502, details: `Byte length: ${bytes.length}` }
    );
  }

  const entries = readZipCentralDirectory(bytes);
  const wbEntry = entries.get('xl/workbook.xml');
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbEntry || !relsEntry) {
    throw new EquipmentSyncError(
      'INVALID_XLSX',
      'ไฟล์ .xlsx ขาดโครงสร้างหลัก (xl/workbook.xml หรือ _rels)',
      { status: 502 }
    );
  }

  const [workbookXml, relsXml] = await Promise.all([
    extractZipEntryText(bytes, wbEntry),
    extractZipEntryText(bytes, relsEntry)
  ]);

  const sheets = parseWorkbookSheets(workbookXml, relsXml);
  const targetSheet = sheets.find(s => s.name === sheetName);
  if (!targetSheet || !entries.has(targetSheet.target)) {
    throw new EquipmentSyncError(
      'SHEET_NOT_FOUND',
      `ไม่พบแท็บ "${sheetName}" ในไฟล์ .xlsx`,
      { status: 422, details: `Available sheets: ${sheets.map(s => s.name).join(', ')}` }
    );
  }

  const sstEntry = entries.get('xl/sharedStrings.xml');
  const [sheetXml, sstXml] = await Promise.all([
    extractZipEntryText(bytes, entries.get(targetSheet.target)),
    sstEntry ? extractZipEntryText(bytes, sstEntry) : Promise.resolve('')
  ]);

  const sharedStrings = sstXml ? parseSharedStrings(sstXml) : [];
  const { rowMap, maxExcelRow, mergeCount } = parseWorksheetRowMap(sheetXml, sharedStrings);

  const items = [];
  const snCounts = new Map();
  const borrowerCounts = {};
  let seq = 0;

  const sortedRowNums = [...rowMap.keys()].sort((a, b) => a - b);
  for (const excelRow of sortedRowNums) {
    if (excelRow <= 2) continue; // Header rows 1-2
    const row = rowMap.get(excelRow);

    const holder = String(row[0] ?? '').trim();  // Col A: ชื่อผู้เบิก (merged across 1A/1B pairs)
    const name = String(row[1] ?? '').trim();    // Col B: ชื่อเครื่อง
    const serial = String(row[4] ?? '').trim();  // Col E: S/N
    const location = String(row[5] ?? '').trim();// Col F: จุดติดตั้ง
    const sheetStatus = String(row[6] ?? '').trim(); // Col G: Status ในชีต (ปกติ / มีปัญหา)
    const notes = cleanMultilineText(row[12]);   // Col M: หมายเหตุ

    // Skip summary/total rows at bottom (no Device Name and no Serial Number)
    if (!name && !serial) continue;
    // Skip any non-device header repetition
    if (name === 'เครื่อง' || serial.toLowerCase() === 'serial number') continue;

    seq++;
    const assetId = `ENC-${String(seq).padStart(3, '0')}`;
    const isCheckedOut = Boolean(holder);

    const item = {
      id: assetId,
      assetId,
      name,
      brand,
      category,
      serial,
      qtyTotal: 1,
      qtyOut: isCheckedOut ? 1 : 0,
      status: isCheckedOut ? 'CheckedOut' : 'Available',
      holder: isCheckedOut ? holder : '',
      location,
      dueDate: '',
      notes,
      sheetStatus,
      excelRow,
      source: EQUIPMENT_SOURCE_TAG,
      updatedAt: syncedAt
    };

    items.push(item);

    if (serial) {
      snCounts.set(serial, (snCounts.get(serial) || 0) + 1);
    }
    const borrowerKey = holder || '(ว่าง/พร้อมใช้งาน)';
    borrowerCounts[borrowerKey] = (borrowerCounts[borrowerKey] || 0) + 1;
  }

  if (items.length === 0) {
    throw new EquipmentSyncError(
      'EMPTY_EQUIPMENT',
      `ไม่พบรายการอุปกรณ์ในแท็บ "${sheetName}"`,
      { status: 422 }
    );
  }

  const duplicateSerials = [...snCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([serial, count]) => ({
      serial,
      count,
      devices: items.filter(x => x.serial === serial).map(x => `${x.assetId} (${x.name} • Row ${x.excelRow})`)
    }));

  return {
    ok: true,
    source: {
      mode: 'cloudflare-sheets-xlsx',
      label: `Google Sheets (${sheetName} via /api/sync-equipment)`,
      fileId,
      sheetName
    },
    syncedAt,
    count: items.length,
    stats: {
      totalRowsScanned: maxExcelRow,
      mergeCellsResolved: mergeCount,
      validCount: items.length,
      checkedOutCount: items.filter(x => x.status === 'CheckedOut').length,
      availableCount: items.filter(x => x.status === 'Available').length,
      sheetIssueRowsCount: items.filter(x => x.sheetStatus && x.sheetStatus !== 'ปกติ').length,
      withNotesCount: items.filter(x => x.notes).length,
      borrowerCounts,
      duplicateSerials
    },
    items
  };
}

export async function fetchAndParseEquipmentSheet({
  fileId = DEFAULT_EQUIPMENT_FILE_ID,
  sheetName = DEFAULT_EQUIPMENT_SHEET_NAME,
  fetchImpl = globalThis.fetch,
  timeoutMs = 25000
} = {}) {
  const downloaded = await downloadEquipmentXlsx(fileId, { fetchImpl, timeoutMs });
  return await parseEquipmentWorkbook(downloaded.bytes, {
    fileId: downloaded.fileId,
    sheetName,
    syncedAt: new Date().toISOString()
  });
}
