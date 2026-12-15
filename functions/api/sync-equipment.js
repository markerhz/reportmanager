/* ===== CLOUDFLARE PAGES FUNCTION: GET /api/sync-equipment =====
 * Downloads the TITAN EDGE IT Equipment Google Sheet (.xlsx) server-side
 * (bypassing browser CORS), resolves merged cells in Col A (borrower),
 * and returns normalized JSON matching `js/equipment.js` Firestore schema.
 */

import {
  DEFAULT_EQUIPMENT_FILE_ID,
  DEFAULT_EQUIPMENT_SHEET_NAME,
  EquipmentSyncError,
  fetchAndParseEquipmentSheet
} from '../../lib/equipment-parser.mjs';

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
    const envFileId = String(env.EQUIPMENT_SHEET_ID || '').trim();
    const fileId = queryFileId || envFileId || DEFAULT_EQUIPMENT_FILE_ID;

    const querySheet = (requestUrl.searchParams.get('sheet') || '').trim();
    const envSheet = String(env.EQUIPMENT_SHEET_NAME || '').trim();
    const sheetName = querySheet || envSheet || DEFAULT_EQUIPMENT_SHEET_NAME;

    const payload = await fetchAndParseEquipmentSheet({
      fileId,
      sheetName,
      fetchImpl: context.fetchImpl || globalThis.fetch
    });

    return jsonResponse(payload, 200);
  } catch (err) {
    if (err instanceof EquipmentSyncError) {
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
        error: 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์ขณะดึงข้อมูลอุปกรณ์จาก Google Sheets',
        code: 'INTERNAL_ERROR',
        details: err?.message || String(err),
        syncedAt
      },
      500
    );
  }
}
