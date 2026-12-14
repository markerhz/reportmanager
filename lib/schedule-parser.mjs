/* ===== SHARED GOOGLE DRIVE .XLSX FETCHER & EVENT SCHEDULE PARSER =====
 * Runtime-agnostic ESM module: works in BOTH Cloudflare Pages Functions
 * (Workers runtime) and Node.js CLI / GitHub Actions scripts.
 * Zero Node-only imports (no fs, path, Buffer, process).
 */

import * as XLSXModule from 'xlsx';

const XLSX = XLSXModule?.read ? XLSXModule : (XLSXModule?.default || XLSXModule);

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
    const snippet = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 65536));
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
      const finalSnippet = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 1024));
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
 * with no hardcoded row range bounds.
 */
export function parseScheduleWorkbook(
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

  let wb;
  try {
    wb = XLSX.read(bytes, { type: 'array', cellDates: false });
  } catch (err) {
    throw new ScheduleSyncError(
      'INVALID_XLSX',
      'ไม่สามารถอ่านโครงสร้างไฟล์ .xlsx ด้วย SheetJS ได้',
      { status: 502, details: err?.message || String(err) }
    );
  }

  const ws = wb.Sheets[sheetName];
  if (!ws) {
    throw new ScheduleSyncError(
      'SHEET_NOT_FOUND',
      `ไม่พบแท็บ "${sheetName}" ในไฟล์ .xlsx`,
      { status: 422, details: `Available sheets: ${(wb.SheetNames || []).join(', ')}` }
    );
  }

  const ref = ws['!ref'];
  if (!ref) {
    throw new ScheduleSyncError(
      'EMPTY_SCHEDULE',
      `แท็บ "${sheetName}" ไม่มีข้อมูล`,
      { status: 422, details: 'Worksheet !ref is empty' }
    );
  }

  // Anchor range at row 0, col 0 so rows[i] is ALWAYS 1-based Excel row (i + 1)
  // and column indices are ALWAYS exact (C=2, D=3, E=4, F=5, G=6, H=7, I=8, J=9, K=10, L=11).
  const decoded = XLSX.utils.decode_range(ref);
  const fullRange = {
    s: { r: 0, c: 0 },
    e: { r: decoded.e.r, c: Math.max(decoded.e.c, 11) }
  };
  const rows = XLSX.utils.sheet_to_json(ws, {
    header: 1,
    raw: true,
    defval: '',
    range: fullRange
  });

  const stats = {
    sourceMode,
    sourceLabel,
    sourceWarning: '',
    totalRowsScanned: rows.length,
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
    const excelRow = i + 1;
    const row = rows[i] || [];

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

    // Skip blank rows
    if (!sDate && !sGame && !sLeague && !sAssign) {
      continue;
    }

    // Skip sheet title/header rows (e.g. Row 1 instruction banner & Row 2 column headers)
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

    // Detect broken 1900 serial dates (e.g. rows 3-369 with 00-Jan-1900 / time-only serials)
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

    // Require at least Game Name or League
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

    // Collect non-fatal data-quality warnings for preview UI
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
      { status: 422, details: `Scanned ${rows.length} rows, skipped ${stats.skippedInvalidCount} invalid and ${stats.skippedUnassignedCount} unassigned` }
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
  return parseScheduleWorkbook(downloaded.bytes, {
    fileId: downloaded.fileId,
    sheetName,
    syncedAt: new Date().toISOString(),
    sourceMode,
    sourceLabel
  });
}
