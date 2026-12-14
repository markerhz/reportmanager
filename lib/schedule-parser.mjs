/* ===== SHARED GOOGLE DRIVE .XLSX FETCHER & EVENT SCHEDULE PARSER =====
 * Zero-dependency, runtime-agnostic ESM module: works in BOTH Cloudflare Pages
 * Functions (Workers runtime — even without `npm install` / build command)
 * and Node.js (v18+/v20+/v22+/v26+) CLI / GitHub Actions scripts.
 * Uses only Web Standard APIs (fetch, Uint8Array, DataView, DecompressionStream, TextDecoder).
 */

export const DEFAULT_DRIVE_FILE_ID = '1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo';
export const DEFAULT_SHEET_NAME = 'Event Schedule';
export const SYNC_DOC_PREFIX = 'xlsx_';
export const SYNC_SOURCE_TAG = 'google-drive-xlsx';

export const KNOWN_ASSIGNEES = new Set([
  'Kamol K.', 'Tananchai T.', 'Sippawit W.', 'Chirayut S.', 'Taskeen J.',
  'Apisit S.', 'Kittipat Y.', 'Nontanan S.', 'Wuttikorn K.', 'Pratya P.',
  'NOC VSS.'
]);

const MONTH_NAME_MAP = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  'ม.ค.': 1, 'ก.พ.': 2, 'มี.ค.': 3, 'เม.ย.': 4, 'พ.ค.': 5, 'มิ.ย.': 6,
  'ก.ค.': 7, 'ส.ค.': 8, 'ก.ย.': 9, 'ต.ค.': 10, 'พ.ย.': 11, 'ธ.ค.': 12
};

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

export class ScheduleSyncError extends Error {
  constructor(code, message, { status = 500, details = '' } = {}) {
    super(message);
    this.name = 'ScheduleSyncError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isValidDriveFileId(fileId) {
  return typeof fileId === 'string' && /^[a-zA-Z0-9_-]{10,128}$/.test(fileId);
}

export function buildDriveDownloadUrl(fileId) {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 2020 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Converts Excel serial date numbers, Date instances, ISO YYYY-MM-DD,
 * DD-MMM-YYYY (EN/TH), and DD/MM/YYYY into canonical YYYY-MM-DD.
 * Strictly requires year >= 2020 (rejects broken 1900 serials and #N/A).
 */
export function normalizeDateISO(val, fVal = '') {
  const candidates = [val, fVal];
  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i];
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') continue;

    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      const y = raw.getUTCFullYear();
      const mo = raw.getUTCMonth() + 1;
      const d = raw.getUTCDate();
      if (isValidCalendarDate(y, mo, d)) {
        return `${y}-${pad2(mo)}-${pad2(d)}`;
      }
      continue;
    }

    // 1. Excel Serial Date Number (43831 = 2020-01-01, 46249 = 2026-08-15)
    if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim()))) {
      const serial = Number(raw);
      if (!Number.isFinite(serial)) continue;
      if (serial < 43831 || serial > 73415) continue;
      const utcMs = Math.round((Math.floor(serial) - 25569) * 86400 * 1000);
      const dt = new Date(utcMs);
      if (!Number.isNaN(dt.getTime())) {
        const y = dt.getUTCFullYear();
        const mo = dt.getUTCMonth() + 1;
        const d = dt.getUTCDate();
        if (isValidCalendarDate(y, mo, d)) {
          return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
      }
      continue;
    }

    const s = String(raw).trim();
    if (!s || s.toLowerCase() === 'date' || s === '#N/A') continue;

    // 2. Google Visualization API Date(2026, 8, 1) -> month is 0-indexed
    let m = s.match(/^Date\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})/i);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10) + 1;
      const d = parseInt(m[3], 10);
      if (isValidCalendarDate(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
      continue;
    }

    // 3. ISO YYYY-MM-DD
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (isValidCalendarDate(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
      continue;
    }

    // 4. DD-MMM-YYYY or D-MMM-YY (EN/TH)
    m = s.match(/^(\d{1,2})[-\s/]([^\d\s/-]+)[-\s/](\d{2,4})/);
    if (m) {
      const d = parseInt(m[1], 10);
      const rawMo = m[2].toLowerCase().trim();
      const mo = MONTH_NAME_MAP[rawMo.slice(0, 3)] || MONTH_NAME_MAP[rawMo];
      let y = parseInt(m[3], 10);
      if (y < 100) y += 2000;
      if (y > 2400) y -= 543;
      if (mo && isValidCalendarDate(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
      continue;
    }

    // 5. Numeric DD/MM/YYYY or MM/DD/YYYY
    m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (m) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      let y = parseInt(m[3], 10);
      if (y > 2400) y -= 543;
      const mo = a > 12 ? b : (b > 12 ? a : b);
      const d = a > 12 ? a : (b > 12 ? b : a);
      if (isValidCalendarDate(y, mo, d)) return `${y}-${pad2(mo)}-${pad2(d)}`;
    }
  }
  return '';
}

/**
 * Converts Excel fractional day numbers (0..1 or >=1 serial datetimes),
 * Date instances, and HH:MM strings into canonical HH:MM.
 */
export function normalizeTimeHHMM(val, fVal = '') {
  const candidates = [fVal, val];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c === null || c === undefined || c === '' || typeof c === 'boolean') continue;

    if (c instanceof Date && !Number.isNaN(c.getTime())) {
      return `${pad2(c.getUTCHours())}:${pad2(c.getUTCMinutes())}`;
    }

    if (typeof c === 'number' || (typeof c === 'string' && /^\d+(\.\d+)?$/.test(c.trim()))) {
      const num = Number(c);
      if (Number.isFinite(num) && num >= 0) {
        const frac = ((num % 1) + 1) % 1;
        const totalMins = Math.round(frac * 1440) % 1440;
        return `${pad2(Math.floor(totalMins / 60) % 24)}:${pad2(totalMins % 60)}`;
      }
    }

    const s = String(c).trim();
    if (!s || s === '#N/A') continue;

    let m = s.match(/^Date\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})/i);
    if (m) {
      return `${pad2(parseInt(m[1], 10) % 24)}:${pad2(parseInt(m[2], 10) % 60)}`;
    }

    m = s.match(/^(\d{1,2})[:.](\d{2})/);
    if (m) {
      const hh = parseInt(m[1], 10);
      const mm = parseInt(m[2], 10);
      if (hh >= 0 && hh <= 24 && mm >= 0 && mm < 60) {
        return `${pad2(hh % 24)}:${pad2(mm)}`;
      }
    }
  }
  return '00:00';
}

/**
 * Deterministic Firestore Doc ID based on real 1-based Excel row number + ISO date.
 * Format: xlsx_<excelRow>_<YYYY-MM-DD>
 */
export function makeDeterministicDocId(excelRow, isoDate) {
  return `${SYNC_DOC_PREFIX}${excelRow}_${isoDate}`.replace(/[^a-zA-Z0-9_-]/g, '_');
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

function looksLikeHtml(text) {
  return /^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(text || '');
}

function extractDriveConfirmUrl(html, fileId) {
  const isConfirmPage =
    /download-form|uc-download-link|virus\s+scan|confirm=/i.test(html) &&
    /drive\.(?:usercontent\.)?google\.com/i.test(html);
  if (!isConfirmPage) return null;

  const url = new URL('https://drive.usercontent.google.com/download');
  url.searchParams.set('id', fileId);
  url.searchParams.set('export', 'download');
  url.searchParams.set('confirm', 't');

  const uuidMatch = html.match(/name=["']uuid["'][^>]*value=["']([^"']+)["']/i) ||
    html.match(/[?&]uuid=([0-9A-Za-z_-]+)/i);
  if (uuidMatch && uuidMatch[1]) {
    url.searchParams.set('uuid', uuidMatch[1]);
  }
  const confirmMatch = html.match(/name=["']confirm["'][^>]*value=["']([^"']+)["']/i);
  if (confirmMatch && confirmMatch[1]) {
    url.searchParams.set('confirm', confirmMatch[1]);
  }
  return url.toString();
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
      throw new ScheduleSyncError(
        'DRIVE_FETCH_FAILED',
        `หมดเวลาการเชื่อมต่อขณะดาวน์โหลดไฟล์ .xlsx จาก Google Drive (เกิน ${Math.round(timeoutMs / 1000)} วินาที)`,
        { status: 502, details: 'Fetch aborted due to timeout' }
      );
    }
    throw new ScheduleSyncError(
      'DRIVE_FETCH_FAILED',
      'ไม่สามารถเชื่อมต่อ Google Drive เพื่อดาวน์โหลดไฟล์ตารางงานได้',
      { status: 502, details: err?.message || String(err) }
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads a binary .xlsx file from Google Drive server-side, following redirects
 * and handling Google Drive virus-scan / HTML error responses cleanly.
 */
export async function downloadDriveXlsx(
  fileId = DEFAULT_DRIVE_FILE_ID,
  { fetchImpl = globalThis.fetch, timeoutMs = 25000 } = {}
) {
  const cleanFileId = String(fileId || '').trim();
  if (!isValidDriveFileId(cleanFileId)) {
    throw new ScheduleSyncError(
      'INVALID_FILE_ID',
      'รหัสไฟล์ Google Drive (fileId) ไม่ถูกต้อง',
      { status: 400, details: `Received invalid fileId: ${cleanFileId.slice(0, 64)}` }
    );
  }

  const initialUrl = buildDriveDownloadUrl(cleanFileId);
  let res = await fetchWithTimeout(initialUrl, fetchImpl, timeoutMs);
  if (!res.ok) {
    throw new ScheduleSyncError(
      'DRIVE_FETCH_FAILED',
      `Google Drive ตอบกลับด้วยสถานะ HTTP ${res.status} ขณะดาวน์โหลดไฟล์ .xlsx`,
      { status: 502, details: `HTTP ${res.status} ${res.statusText || ''} from ${res.url || initialUrl}` }
    );
  }

  let bytes = new Uint8Array(await res.arrayBuffer());
  let contentType = res.headers.get('content-type') || '';

  if (!isZipBinary(bytes)) {
    const snippet = UTF8_DECODER.decode(bytes.subarray(0, 65536));
    const isHtml = contentType.toLowerCase().includes('text/html') || looksLikeHtml(snippet);

    if (isHtml) {
      const confirmUrl = extractDriveConfirmUrl(snippet, cleanFileId);
      if (confirmUrl) {
        res = await fetchWithTimeout(confirmUrl, fetchImpl, timeoutMs);
        if (!res.ok) {
          throw new ScheduleSyncError(
            'DRIVE_FETCH_FAILED',
            `ดาวน์โหลดไฟล์ .xlsx หลังยืนยัน Google Drive ไม่สำเร็จ (HTTP ${res.status})`,
            { status: 502, details: `Confirm download HTTP ${res.status}` }
          );
        }
        bytes = new Uint8Array(await res.arrayBuffer());
        contentType = res.headers.get('content-type') || '';
      }
    }

    if (!isZipBinary(bytes)) {
      const finalSnippet = UTF8_DECODER.decode(bytes.subarray(0, 1024));
      const finalIsHtml = contentType.toLowerCase().includes('text/html') || looksLikeHtml(finalSnippet);
      if (finalIsHtml) {
        const titleMatch = finalSnippet.match(/<title[^>]*>([^<]+)<\/title>/i);
        const pageTitle = titleMatch ? titleMatch[1].trim() : 'HTML Response';
        throw new ScheduleSyncError(
          'DRIVE_HTML_RESPONSE',
          'Google Drive ส่งหน้าเว็บ HTML กลับมาแทนไฟล์ .xlsx (กรุณาตรวจสอบว่าเปิดแชร์ไฟล์เป็น Anyone with the link และ File ID ถูกต้อง)',
          { status: 502, details: `Content-Type: ${contentType || 'unknown'}; Title: ${pageTitle}; Bytes: ${bytes.length}` }
        );
      }
      throw new ScheduleSyncError(
        'INVALID_XLSX',
        'ข้อมูลที่ดาวน์โหลดจาก Google Drive ไม่ใช่ไฟล์ .xlsx ที่สมบูรณ์',
        { status: 502, details: `Content-Type: ${contentType || 'unknown'}; Bytes: ${bytes.length}` }
      );
    }
  }

  return {
    bytes,
    fileId: cleanFileId,
    contentType,
    byteLength: bytes.length,
    finalUrl: res.url || initialUrl
  };
}

/* ===== ZERO-DEPENDENCY OOXML (.XLSX) ZIP + XML READER ===== */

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
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      'โครงสร้างไฟล์ ZIP ของ .xlsx ไม่สมบูรณ์ (ไม่พบ End of Central Directory)',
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
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      `ไม่สามารถอ่านข้อมูลภายในไฟล์ .xlsx (${entry.name})`,
      { status: 502, details: `Invalid local file header at ${off}` }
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

  throw new ScheduleSyncError(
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
    // Match `<t>` or `<t ...>` (not `<tab>` etc.)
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

function parseColIndexFromRef(ref) {
  let col = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
    } else if (code >= 97 && code <= 122) {
      col = col * 26 + (code - 96);
    } else {
      break;
    }
  }
  return col - 1;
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

/**
 * Fast linear O(N) OOXML worksheet scanner.
 * Scans EVERY <row> in the sheet (zero hardcoded row bounds) and extracts
 * columns C..L (indices 2..11) with exact 1-based Excel row numbers.
 */
function parseWorksheetRows(sheetXml, sharedStrings) {
  const sheetDataStart = sheetXml.indexOf('<sheetData');
  if (sheetDataStart < 0) return { rows: [], maxExcelRow: 0 };
  const sheetDataEnd = sheetXml.indexOf('</sheetData>', sheetDataStart);
  const endLimit = sheetDataEnd >= 0 ? sheetDataEnd : sheetXml.length;

  const rows = [];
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

    // Self-closing empty <row .../>
    if (sheetXml.charCodeAt(rowTagEnd - 1) === 47) {
      pos = rowTagEnd + 1;
      continue;
    }

    const rowClose = sheetXml.indexOf('</row>', rowTagEnd + 1);
    if (rowClose < 0 || rowClose > endLimit) break;

    const cells = new Array(12).fill('');
    let hasRelevantCell = false;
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
      const colIdx = cellRef ? parseColIndexFromRef(cellRef) : -1;

      if (colIdx >= 2 && colIdx <= 11) {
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
          value = v === '1';
        } else if (cellType === 'inlineStr') {
          const isBody = extractSimpleTag(body, 'is');
          value = isBody !== null ? extractAllTextTags(isBody) : '';
        } else if (cellType === 'str' || cellType === 'e') {
          const v = extractSimpleTag(body, 'v');
          value = v !== null ? decodeXmlEntities(v) : '';
        } else {
          const v = extractSimpleTag(body, 'v');
          if (v !== null && v !== '') {
            const num = Number(v);
            value = Number.isFinite(num) ? num : decodeXmlEntities(v);
          }
        }

        if (value !== '') {
          cells[colIdx] = value;
          hasRelevantCell = true;
        }
      }

      cPos = cClose + 4;
    }

    if (hasRelevantCell) {
      rows.push({ excelRow, cells });
    }
    pos = rowClose + 6;
  }

  return { rows, maxExcelRow };
}

function cleanChannelValue(rawChannel) {
  if (rawChannel === null || rawChannel === undefined || rawChannel === '' || typeof rawChannel === 'boolean') {
    return '';
  }
  let ch = String(rawChannel).trim();
  if (!ch || ch === '#N/A' || ch.toLowerCase() === 'false' || ch.toLowerCase() === 'true') {
    return '';
  }
  if (/^\d+\.0$/.test(ch)) {
    ch = ch.slice(0, -2);
  }
  return ch;
}

function isBroken1900Date(rawDate) {
  if (typeof rawDate === 'number' && rawDate >= 0 && rawDate < 100) return true;
  const s = String(rawDate ?? '').trim();
  if (!s) return false;
  if (/^\d+(\.\d+)?$/.test(s) && Number(s) >= 0 && Number(s) < 100) return true;
  if (s.includes('1900')) return true;
  return false;
}

/**
 * Parses binary .xlsx bytes across ALL rows of the target sheet ("Event Schedule")
 * with no hardcoded row range bounds and zero external npm dependencies.
 */
export async function parseScheduleWorkbook(
  inputBytes,
  {
    fileId = DEFAULT_DRIVE_FILE_ID,
    sheetName = DEFAULT_SHEET_NAME,
    syncedAt = new Date().toISOString(),
    sourceMode = 'cloudflare-drive-xlsx',
    sourceLabel = 'Google Drive (.xlsx via /api/sync-schedule — ครบทุกแถว)'
  } = {}
) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (!isZipBinary(bytes)) {
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      'ไฟล์อินพุตไม่ใช่ไฟล์ .xlsx (ZIP header ไม่ถูกต้อง)',
      { status: 502, details: `Byte length: ${bytes.length}` }
    );
  }

  let entries;
  try {
    entries = readZipCentralDirectory(bytes);
  } catch (err) {
    if (err instanceof ScheduleSyncError) throw err;
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      'ไม่สามารถอ่านโครงสร้าง ZIP ของไฟล์ .xlsx ได้',
      { status: 502, details: err?.message || String(err) }
    );
  }

  const wbEntry = entries.get('xl/workbook.xml');
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbEntry || !relsEntry) {
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      'ไฟล์ .xlsx ขาดโครงสร้างหลัก (xl/workbook.xml หรือ _rels)',
      { status: 502, details: `Entries found: ${entries.size}` }
    );
  }

  const [workbookXml, relsXml] = await Promise.all([
    extractZipEntryText(bytes, wbEntry),
    extractZipEntryText(bytes, relsEntry)
  ]);

  const sheets = parseWorkbookSheets(workbookXml, relsXml);
  const targetSheet = sheets.find(s => s.name === sheetName);
  if (!targetSheet || !entries.has(targetSheet.target)) {
    throw new ScheduleSyncError(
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
  const { rows, maxExcelRow } = parseWorksheetRows(sheetXml, sharedStrings);

  const stats = {
    sourceMode,
    sourceLabel,
    sourceWarning: '',
    totalRowsScanned: maxExcelRow,
    totalNonEmptyRows: 0,
    validCount: 0,
    skippedUnassignedCount: 0,
    skippedInvalidCount: 0,
    broken1900Rows: 0,
    naErrorRows: 0,
    falseAssignRows: 0,
    warningsCount: 0
  };

  const items = [];
  const warnings = [];
  const seenIds = new Set();
  const monthCounts = {};

  for (let i = 0; i < rows.length; i++) {
    const { excelRow, cells: row } = rows[i];

    const rawDate = row[2];    // Col C: Date
    const rawStart = row[3];   // Col D: Start Time
    const rawEnd = row[4];     // Col E: End Time
    const rawGame = row[5];    // Col F: Game Name
    const rawLeague = row[6];  // Col G: League / Competition
    const rawChannel = row[7]; // Col H: Channel
    const rawMedia = row[8];   // Col I: Media ID
    const rawNote = row[9];    // Col J: Notes
    const rawAssign = row[10]; // Col K: Assign
    const rawStatus = row[11]; // Col L: Status

    const sDate = String(rawDate ?? '').trim();
    const sGame = String(rawGame ?? '').trim();
    const sLeague = String(rawLeague ?? '').trim();
    const sAssign = String(rawAssign ?? '').trim();

    if (!sDate && !sGame && !sLeague && !sAssign) {
      continue;
    }

    // Skip sheet title/header rows
    if (
      sDate.toLowerCase() === 'date' ||
      sAssign.toLowerCase() === 'assign' ||
      (excelRow === 1 && !sDate && !sAssign)
    ) {
      continue;
    }

    stats.totalNonEmptyRows++;

    // Detect #N/A formula error rows
    if ([sDate, sGame, sLeague, sAssign].includes('#N/A')) {
      stats.skippedInvalidCount++;
      stats.naErrorRows++;
      continue;
    }

    // Detect broken 1900 serial dates (e.g. rows 3-369 with 00-Jan-1900)
    if (isBroken1900Date(rawDate)) {
      stats.skippedInvalidCount++;
      stats.broken1900Rows++;
      continue;
    }

    // Require valid Date with year >= 2020
    const isoDate = normalizeDateISO(rawDate);
    if (!isoDate) {
      stats.skippedInvalidCount++;
      continue;
    }

    // Require Column K (Assign) non-empty and NOT FALSE (boolean false or string "false")
    if (rawAssign === false || sAssign.toLowerCase() === 'false') {
      stats.falseAssignRows++;
      stats.skippedUnassignedCount++;
      continue;
    }
    if (!sAssign) {
      stats.skippedUnassignedCount++;
      continue;
    }

    if (!sGame && !sLeague) {
      stats.skippedInvalidCount++;
      continue;
    }

    const startTime = normalizeTimeHHMM(rawStart);
    const endTime = normalizeTimeHHMM(rawEnd);
    const channel = cleanChannelValue(rawChannel);

    let mediaId = String(rawMedia ?? '').trim();
    if (!mediaId || mediaId === '#N/A') mediaId = 'NA';
    const note = String(rawNote ?? '').trim();
    const sheetStatus = String(rawStatus ?? '').trim();

    const rowIssues = [];
    if (!channel) rowIssues.push('ไม่ระบุ Channel ในชีต');
    if (rawStart === '' || rawStart === null || rawStart === undefined) {
      rowIssues.push('ขาดเวลาเริ่ม (Start)');
    }
    if (rawEnd === '' || rawEnd === null || rawEnd === undefined) {
      rowIssues.push('ขาดเวลาจบ (End)');
    }
    if (!sGame) rowIssues.push('ขาดชื่อคู่แข่งขัน (Game Name)');
    if (!sLeague) rowIssues.push('ขาดชื่อลีก (League)');

    const assignParts = sAssign.split(',').map(p => p.trim()).filter(Boolean);
    const unknownNames = assignParts.filter(name => !KNOWN_ASSIGNEES.has(name));
    if (unknownNames.length > 0) {
      rowIssues.push(`ชื่อวิศวกรไม่อยู่ในรายชื่อหลัก (${unknownNames.join(', ')})`);
    }

    let docId = makeDeterministicDocId(excelRow, isoDate);
    if (seenIds.has(docId)) {
      let suffix = 2;
      while (seenIds.has(`${docId}_d${suffix}`)) suffix++;
      docId = `${docId}_d${suffix}`;
      rowIssues.push('รหัสแถวซ้ำ (ปรับ ID อัตโนมัติ)');
    }
    seenIds.add(docId);

    const item = {
      id: docId,
      docId,
      excelRow,
      date: isoDate,
      start: startTime,
      end: endTime,
      feed: sGame,
      name: sLeague,
      channel,
      mediaId,
      note,
      assign: sAssign,
      status: 'Pass',
      sheetStatus,
      isDeleted: false,
      source: SYNC_SOURCE_TAG
    };

    items.push(item);

    const ym = isoDate.slice(0, 7);
    monthCounts[ym] = (monthCounts[ym] || 0) + 1;

    if (rowIssues.length > 0) {
      warnings.push({
        excelRow,
        id: docId,
        date: isoDate,
        time: `${startTime}-${endTime}`,
        channel: channel || '(ว่าง)',
        feed: sGame || sLeague,
        league: sLeague,
        assign: sAssign,
        issues: rowIssues
      });
    }
  }

  if (items.length === 0) {
    throw new ScheduleSyncError(
      'EMPTY_SCHEDULE',
      `ไม่พบรายการตารางงานที่ถูกต้องและมีการ Assign ในแท็บ "${sheetName}"`,
      { status: 422, details: `Scanned ${maxExcelRow} rows, skipped ${stats.skippedInvalidCount} invalid and ${stats.skippedUnassignedCount} unassigned` }
    );
  }

  const sortedDates = items.map(r => r.date).sort();
  const months = Object.keys(monthCounts).sort();
  const orderedMonthCounts = {};
  for (const m of months) {
    orderedMonthCounts[m] = monthCounts[m];
  }

  stats.validCount = items.length;
  stats.warningsCount = warnings.length;

  return {
    ok: true,
    source: {
      mode: sourceMode,
      label: sourceLabel,
      fileId,
      sheetName
    },
    syncedAt,
    count: items.length,
    minDate: sortedDates[0],
    maxDate: sortedDates[sortedDates.length - 1],
    months,
    monthCounts: orderedMonthCounts,
    stats,
    items,
    warnings
  };
}

/**
 * End-to-end helper: downloads Google Drive .xlsx and parses Event Schedule.
 */
export async function fetchAndParseDriveSchedule({
  fileId = DEFAULT_DRIVE_FILE_ID,
  sheetName = DEFAULT_SHEET_NAME,
  fetchImpl = globalThis.fetch,
  timeoutMs = 25000,
  sourceMode = 'cloudflare-drive-xlsx',
  sourceLabel = 'Google Drive (.xlsx via /api/sync-schedule — ครบทุกแถว)'
} = {}) {
  const downloaded = await downloadDriveXlsx(fileId, { fetchImpl, timeoutMs });
  return await parseScheduleWorkbook(downloaded.bytes, {
    fileId: downloaded.fileId,
    sheetName,
    syncedAt: new Date().toISOString(),
    sourceMode,
    sourceLabel
  });
}
