/* ===== CLOUDFLARE PAGES FUNCTION: GET /api/sync-schedule =====
 * Fetches the binary .xlsx schedule directly from Google Drive server-side
 * (bypassing browser CORS restrictions), parses all rows of "Event Schedule"
 * with SheetJS, filters valid assigned rows, and returns normalized JSON
 * with deterministic Doc IDs (xlsx_<excelRow>_<YYYY-MM-DD>).
 */

import {
  DEFAULT_DRIVE_FILE_ID,
  DEFAULT_SHEET_NAME,
  ScheduleSyncError,
  fetchAndParseDriveSchedule
} from '../../lib/schedule-parser.mjs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...CORS_HEADERS
    }
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      'Access-Control-Max-Age': '86400'
    }
  });
}

export async function onRequestGet(context) {
  const syncedAt = new Date().toISOString();
  try {
    const requestUrl = new URL(context.request.url);
    const env = context.env || {};

    const queryFileId = (requestUrl.searchParams.get('fileId') || '').trim();
    const envFileId = String(env.GOOGLE_DRIVE_FILE_ID || env.SHEET_ID || '').trim();
    const fileId = queryFileId || envFileId || DEFAULT_DRIVE_FILE_ID;

    const querySheet = (requestUrl.searchParams.get('sheet') || '').trim();
    const envSheet = String(env.GOOGLE_DRIVE_SHEET_NAME || '').trim();
    const sheetName = querySheet || envSheet || DEFAULT_SHEET_NAME;

    const payload = await fetchAndParseDriveSchedule({
      fileId,
      sheetName,
      fetchImpl: context.fetchImpl || globalThis.fetch,
      sourceMode: 'cloudflare-drive-xlsx',
      sourceLabel: 'Google Drive (.xlsx via /api/sync-schedule — ครบทุกแถว)'
    });

    return jsonResponse(payload, 200);
  } catch (err) {
    if (err instanceof ScheduleSyncError) {
      return jsonResponse(
        {
          ok: false,
          error: err.message,
          code: err.code,
          details: err.details || '',
          syncedAt
        },
        err.status || 502
      );
    }

    return jsonResponse(
      {
        ok: false,
        error: 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ขณะดึงตารางงานจาก Google Drive',
        code: 'INTERNAL_ERROR',
        details: err?.message || String(err),
        syncedAt
      },
      500
    );
  }
}
