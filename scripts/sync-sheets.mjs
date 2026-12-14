#!/usr/bin/env node
/* ===== CLI & GITHUB ACTIONS SYNC: GOOGLE DRIVE .XLSX -> FIRESTORE `feeds` =====
 * Uses the exact same Google Drive download & SheetJS parser as
 * `/functions/api/sync-schedule.js` (`lib/schedule-parser.mjs`).
 *
 * Usage:
 *   node scripts/sync-sheets.mjs
 *   node scripts/sync-sheets.mjs --dry-run
 *   node scripts/sync-sheets.mjs --dry-run --local-file ./schedule.xlsx
 *   node scripts/sync-sheets.mjs --force-full
 *   node scripts/sync-sheets.mjs --no-delete-stale
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  DEFAULT_DRIVE_FILE_ID,
  DEFAULT_SHEET_NAME,
  SYNC_DOC_PREFIX,
  fetchAndParseDriveSchedule,
  parseScheduleWorkbook
} from '../lib/schedule-parser.mjs';

const FIREBASE_PROJECT_ID = 'live-event-report';
const FIRESTORE_BATCH_LIMIT = 400; // Safe margin under Firestore's 500-op batch hard limit

export function parseServiceAccountFromEnv(env = process.env) {
  const raw = (env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  const p1 = (env.GCP_SA_KEY || '').trim();
  const p2 = (env.SA_KEY_2 || '').trim();
  const combined = raw || (p1 + p2).trim();
  if (!combined) return null;

  if (combined.startsWith('{')) {
    try {
      const parsed = JSON.parse(combined);
      if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      return parsed;
    } catch {
      const sanitized = combined.replace(/\r?\n/g, '\\n');
      const parsed = JSON.parse(sanitized);
      if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      return parsed;
    }
  }

  if (combined.includes('BEGIN PRIVATE KEY')) {
    const cleanBody = combined
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\\n/g, '')
      .replace(/\s+/g, '');
    const lines = cleanBody.match(/.{1,64}/g) || [];
    const pem = ['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----', ''].join('\n');
    return {
      project_id: FIREBASE_PROJECT_ID,
      client_email: 'firebase-adminsdk-fbsvc@live-event-report.iam.gserviceaccount.com',
      private_key: pem
    };
  }

  const b64 = combined.replace(/\s+/g, '');
  const decoded = Buffer.from(b64, 'base64').toString('utf8').trim();
  if (decoded.startsWith('{')) {
    const parsed = JSON.parse(decoded);
    if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    return parsed;
  }

  const cleanB64 = decoded
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const lines = cleanB64.match(/.{1,64}/g) || [];
  const pem = ['-----BEGIN PRIVATE KEY-----', ...lines, '-----END PRIVATE KEY-----', ''].join('\n');
  return {
    project_id: FIREBASE_PROJECT_ID,
    client_email: 'firebase-adminsdk-fbsvc@live-event-report.iam.gserviceaccount.com',
    private_key: pem
  };
}

function getAuthenticatedDb() {
  const serviceAccount = parseServiceAccountFromEnv(process.env);
  if (!serviceAccount || !serviceAccount.private_key) {
    throw new Error(
      'Missing FIREBASE_SERVICE_ACCOUNT (or GCP_SA_KEY) in environment / GitHub Secrets. Configure the Firebase Service Account JSON before running Firestore sync.'
    );
  }
  if (!getApps().length) {
    initializeApp({ credential: cert(serviceAccount) });
  }
  return {
    db: getFirestore(),
    projectId: serviceAccount.project_id || FIREBASE_PROJECT_ID
  };
}

function sanitizeForFirestore(obj) {
  const clean = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

/**
 * Computes exact upserts (delta or full) and stale synced doc deletions.
 * Only docs whose ID starts with "xlsx_" are eligible for stale deletion;
 * manual docs created via the UI are strictly preserved.
 */
export function planFirestoreSync(
  pulledItems,
  existingDocsMap,
  {
    syncedAt = new Date().toISOString(),
    actor = 'cli-sync',
    preserveCustomStatus = true,
    deleteStale = true,
    forceFull = false
  } = {}
) {
  const pulledIds = new Set(pulledItems.map(item => item.docId || item.id));

  // Build fallback signature map ONLY from stale docs (docs whose row number may have shifted),
  // keyed by date|start|feed|channel|mediaId and consumed 1-to-1 so status never leaks across channels.
  const staleBySignature = new Map();
  for (const [docId, existing] of existingDocsMap.entries()) {
    if (pulledIds.has(docId)) continue;
    const sig = `${existing.date || ''}|${existing.start || ''}|${existing.feed || ''}|${existing.channel || ''}|${existing.mediaId || ''}`;
    if (!staleBySignature.has(sig)) staleBySignature.set(sig, []);
    staleBySignature.get(sig).push(existing);
  }

  const upserts = [];
  let unchangedCount = 0;
  let preservedCustomCount = 0;

  for (const item of pulledItems) {
    const docId = item.docId || item.id;

    const existingExact = existingDocsMap.get(docId);
    let prev = existingExact;
    if (!prev) {
      const sig = `${item.date}|${item.start}|${item.feed}|${item.channel}|${item.mediaId}`;
      const bucket = staleBySignature.get(sig);
      if (bucket && bucket.length > 0) {
        prev = bucket.shift();
      }
    }

    let merged = {
      ...item,
      id: docId,
      docId,
      updatedAt: syncedAt,
      updatedBy: actor
    };

    if (prev && preserveCustomStatus) {
      const hasCustom =
        (prev.status && prev.status !== 'Pass') ||
        (typeof prev.note === 'string' && prev.note.trim() !== '') ||
        Boolean(prev.isDeleted);
      if (hasCustom) preservedCustomCount++;

      merged = {
        ...merged,
        status: prev.status || item.status || 'Pass',
        note: (typeof prev.note === 'string' && prev.note.trim() !== '') ? prev.note : (item.note || ''),
        isDeleted: Boolean(prev.isDeleted),
        ...(prev.deletedAt ? { deletedAt: prev.deletedAt } : {})
      };
    }

    const needsWrite =
      forceFull ||
      !existingExact ||
      existingExact.date !== merged.date ||
      existingExact.start !== merged.start ||
      existingExact.end !== merged.end ||
      (existingExact.feed || '') !== (merged.feed || '') ||
      (existingExact.name || '') !== (merged.name || '') ||
      (existingExact.channel || '') !== (merged.channel || '') ||
      (existingExact.mediaId || '') !== (merged.mediaId || '') ||
      (existingExact.assign || '') !== (merged.assign || '') ||
      (existingExact.status || 'Pass') !== (merged.status || 'Pass') ||
      (existingExact.sheetStatus || '') !== (merged.sheetStatus || '') ||
      (existingExact.note || '') !== (merged.note || '') ||
      Boolean(existingExact.isDeleted) !== Boolean(merged.isDeleted) ||
      existingExact.excelRow !== merged.excelRow;

    if (needsWrite) {
      upserts.push(sanitizeForFirestore(merged));
    } else {
      unchangedCount++;
    }
  }

  const staleDocIds = [];
  let manualDocsPreserved = 0;
  for (const docId of existingDocsMap.keys()) {
    if (!String(docId).startsWith(SYNC_DOC_PREFIX)) {
      manualDocsPreserved++;
      continue;
    }
    if (deleteStale && !pulledIds.has(docId)) {
      staleDocIds.push(docId);
    }
  }

  return {
    upserts,
    staleDocIds,
    unchangedCount,
    preservedCustomCount,
    manualDocsPreserved
  };
}

export async function commitFirestorePlan(db, { upserts, staleDocIds }) {
  let deletedCount = 0;
  let upsertedCount = 0;
  let batchesCommitted = 0;

  // 1. Delete stale synced docs in batches of <= 400 ops
  for (let i = 0; i < staleDocIds.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = staleDocIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = db.batch();
    for (const docId of chunk) {
      batch.delete(db.collection('feeds').doc(docId));
    }
    await batch.commit();
    deletedCount += chunk.length;
    batchesCommitted++;
  }

  // 2. Upsert new/changed synced docs in batches of <= 400 ops
  for (let i = 0; i < upserts.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = upserts.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = db.batch();
    for (const record of chunk) {
      const docRef = db.collection('feeds').doc(record.id);
      batch.set(docRef, record, { merge: true });
    }
    await batch.commit();
    upsertedCount += chunk.length;
    batchesCommitted++;
  }

  return { deletedCount, upsertedCount, batchesCommitted };
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    forceFull: false,
    deleteStale: true,
    preserveCustomStatus: true,
    localFile: '',
    fileId: (process.env.GOOGLE_DRIVE_FILE_ID || process.env.SHEET_ID || DEFAULT_DRIVE_FILE_ID).trim(),
    sheetName: (process.env.GOOGLE_DRIVE_SHEET_NAME || DEFAULT_SHEET_NAME).trim()
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force-full') opts.forceFull = true;
    else if (arg === '--no-delete-stale') opts.deleteStale = false;
    else if (arg === '--overwrite-status') opts.preserveCustomStatus = false;
    else if (arg === '--local-file' && argv[i + 1]) opts.localFile = argv[++i];
    else if (arg === '--file-id' && argv[i + 1]) opts.fileId = argv[++i];
    else if (arg === '--sheet' && argv[i + 1]) opts.sheetName = argv[++i];
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const actor = process.env.SYNC_ACTOR || (process.env.GITHUB_ACTIONS ? 'github-actions-sync' : 'cli-sync');

  let parsed;
  if (opts.localFile) {
    console.log(`📂 Reading local .xlsx file: ${opts.localFile}`);
    const buf = await readFile(opts.localFile);
    parsed = await parseScheduleWorkbook(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), {
      fileId: opts.fileId,
      sheetName: opts.sheetName,
      sourceMode: 'local-xlsx',
      sourceLabel: `Local .xlsx (${opts.localFile})`
    });
  } else {
    console.log(`🌐 Downloading .xlsx from Google Drive (fileId=${opts.fileId}, sheet="${opts.sheetName}")...`);
    parsed = await fetchAndParseDriveSchedule({
      fileId: opts.fileId,
      sheetName: opts.sheetName,
      sourceMode: 'cli-drive-xlsx',
      sourceLabel: 'Google Drive (.xlsx via sync-sheets.mjs)'
    });
  }

  console.log(`✅ Parsed ${parsed.count} valid assigned records (${parsed.minDate} .. ${parsed.maxDate})`);
  console.log(`   Scanned rows: ${parsed.stats.totalRowsScanned} | Broken 1900: ${parsed.stats.broken1900Rows} | Unassigned: ${parsed.stats.skippedUnassignedCount} | Warnings: ${parsed.warnings.length}`);
  console.log(`   Months: ${JSON.stringify(parsed.monthCounts)}`);

  if (opts.dryRun) {
    console.log('🧪 --dry-run enabled: skipping Firestore writes.');
    return;
  }

  const { db, projectId } = getAuthenticatedDb();
  console.log(`🔥 Connected to Firestore project "${projectId}". Reading existing feeds...`);
  const existingSnap = await db.collection('feeds').get();
  const existingDocsMap = new Map();
  for (const doc of existingSnap.docs) {
    existingDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
  }

  const plan = planFirestoreSync(parsed.items, existingDocsMap, {
    syncedAt: parsed.syncedAt,
    actor,
    preserveCustomStatus: opts.preserveCustomStatus,
    deleteStale: opts.deleteStale,
    forceFull: opts.forceFull
  });

  console.log(
    `📊 Sync Plan: upserts=${plan.upserts.length}, unchanged=${plan.unchangedCount}, ` +
    `staleToDelete=${plan.staleDocIds.length}, manualPreserved=${plan.manualDocsPreserved}, ` +
    `customStatusPreserved=${plan.preservedCustomCount}`
  );

  if (plan.upserts.length === 0 && plan.staleDocIds.length === 0) {
    console.log('✅ Firestore `feeds` is already up-to-date. Zero writes required.');
    return;
  }

  const result = await commitFirestorePlan(db, plan);
  console.log(
    `✅ Firestore sync complete: upserted=${result.upsertedCount}, ` +
    `deletedStale=${result.deletedCount}, batches=${result.batchesCommitted}`
  );
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch(err => {
    console.error('❌ Schedule sync failed:', err?.message || err);
    if (err?.details) console.error('   Details:', err.details);
    process.exit(1);
  });
}
