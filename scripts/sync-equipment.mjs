#!/usr/bin/env node
/* ===== CLI SYNC: TITAN EDGE EQUIPMENT GOOGLE SHEET -> FIRESTORE `equipment` =====
 * Uses the exact same zero-dependency parser as `/api/sync-equipment`
 * (`lib/equipment-parser.mjs`) and safely upserts into Firestore `equipment`
 * preserving all unrelated/manual equipment documents.
 *
 * Usage:
 *   node scripts/sync-equipment.mjs --dry-run
 *   node scripts/sync-equipment.mjs --dry-run --local-file ./equipment.xlsx
 *   node scripts/sync-equipment.mjs
 *   node scripts/sync-equipment.mjs --delete-stale
 */

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  DEFAULT_EQUIPMENT_FILE_ID,
  DEFAULT_EQUIPMENT_SHEET_NAME,
  EQUIPMENT_SOURCE_TAG,
  fetchAndParseEquipmentSheet,
  parseEquipmentWorkbook
} from '../lib/equipment-parser.mjs';
import { parseServiceAccountFromEnv } from './sync-sheets.mjs';

const FIREBASE_PROJECT_ID = 'live-event-report';
const FIRESTORE_BATCH_LIMIT = 400;

function getAuthenticatedDb() {
  const serviceAccount = parseServiceAccountFromEnv(process.env);
  if (!serviceAccount || !serviceAccount.private_key) {
    throw new Error(
      'Missing FIREBASE_SERVICE_ACCOUNT (or valid GCP_SA_KEY) in environment. Set Firebase Service Account JSON to write to Firestore `equipment`.'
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

export function planEquipmentSync(
  pulledItems,
  existingDocsMap,
  { deleteStale = false } = {}
) {
  const pulledIds = new Set(pulledItems.map(item => item.id));
  const upserts = [];
  let createdCount = 0;
  let updatedCount = 0;

  for (const item of pulledItems) {
    if (existingDocsMap.has(item.id)) updatedCount++;
    else createdCount++;
    upserts.push(sanitizeForFirestore(item));
  }

  const staleDocIds = [];
  let preservedOtherDocs = 0;
  for (const [docId, docData] of existingDocsMap.entries()) {
    const isManaged =
      docData?.source === EQUIPMENT_SOURCE_TAG ||
      /^ENC-\d{3,}$/.test(String(docId));
    if (!isManaged) {
      preservedOtherDocs++;
      continue;
    }
    if (deleteStale && !pulledIds.has(docId)) {
      staleDocIds.push(docId);
    }
  }

  return {
    upserts,
    staleDocIds,
    createdCount,
    updatedCount,
    preservedOtherDocs
  };
}

export async function commitEquipmentPlan(db, { upserts, staleDocIds }) {
  let deletedCount = 0;
  let upsertedCount = 0;
  let batchesCommitted = 0;

  for (let i = 0; i < staleDocIds.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = staleDocIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = db.batch();
    for (const docId of chunk) {
      batch.delete(db.collection('equipment').doc(docId));
    }
    await batch.commit();
    deletedCount += chunk.length;
    batchesCommitted++;
  }

  for (let i = 0; i < upserts.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = upserts.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = db.batch();
    for (const rec of chunk) {
      batch.set(db.collection('equipment').doc(rec.id), rec, { merge: true });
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
    deleteStale: false,
    localFile: '',
    fileId: (process.env.EQUIPMENT_SHEET_ID || DEFAULT_EQUIPMENT_FILE_ID).trim(),
    sheetName: (process.env.EQUIPMENT_SHEET_NAME || DEFAULT_EQUIPMENT_SHEET_NAME).trim()
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--delete-stale') opts.deleteStale = true;
    else if (a === '--local-file' && argv[i + 1]) opts.localFile = argv[++i];
    else if (a === '--file-id' && argv[i + 1]) opts.fileId = argv[++i];
    else if (a === '--sheet' && argv[i + 1]) opts.sheetName = argv[++i];
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let parsed;
  if (opts.localFile) {
    console.log(`📂 Reading local equipment .xlsx: ${opts.localFile}`);
    const buf = await readFile(opts.localFile);
    parsed = await parseEquipmentWorkbook(
      new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      { fileId: opts.fileId, sheetName: opts.sheetName }
    );
  } else {
    console.log(`🌐 Downloading equipment .xlsx from Google Sheets (fileId=${opts.fileId}, sheet="${opts.sheetName}")...`);
    parsed = await fetchAndParseEquipmentSheet({
      fileId: opts.fileId,
      sheetName: opts.sheetName
    });
  }

  console.log(`✅ Parsed ${parsed.count} TITAN EDGE Encoder records (rows scanned: ${parsed.stats.totalRowsScanned}, merges resolved: ${parsed.stats.mergeCellsResolved})`);
  console.log(`   CheckedOut: ${parsed.stats.checkedOutCount} | Available: ${parsed.stats.availableCount} | With Notes: ${parsed.stats.withNotesCount} | Sheet "มีปัญหา": ${parsed.stats.sheetIssueRowsCount}`);
  if (parsed.stats.duplicateSerials.length > 0) {
    console.log(`   ⚠️ Duplicate S/N in sheet (preserved separately via ENC-xxx Doc IDs): ${JSON.stringify(parsed.stats.duplicateSerials)}`);
  }

  if (opts.dryRun) {
    console.log('🧪 --dry-run enabled: skipping Firestore writes.');
    console.log('   Sample first:', JSON.stringify(parsed.items[0]));
    console.log('   Sample second (merged Col A):', JSON.stringify(parsed.items[1]));
    console.log('   Sample last:', JSON.stringify(parsed.items[parsed.items.length - 1]));
    return;
  }

  const { db, projectId } = getAuthenticatedDb();
  console.log(`🔥 Connected to Firestore project "${projectId}". Reading existing equipment...`);
  const snap = await db.collection('equipment').get();
  const existingMap = new Map();
  for (const doc of snap.docs) {
    existingMap.set(doc.id, { id: doc.id, ...doc.data() });
  }

  const plan = planEquipmentSync(parsed.items, existingMap, { deleteStale: opts.deleteStale });
  console.log(
    `📊 Equipment Sync Plan: created=${plan.createdCount}, updated=${plan.updatedCount}, ` +
    `staleDeleted=${plan.staleDocIds.length}, unrelatedPreserved=${plan.preservedOtherDocs}`
  );

  const res = await commitEquipmentPlan(db, plan);
  console.log(`✅ Firestore equipment sync complete: upserted=${res.upsertedCount}, deleted=${res.deletedCount}, batches=${res.batchesCommitted}`);
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch(err => {
    console.error('❌ Equipment sync failed:', err?.message || err);
    if (err?.details) console.error('   Details:', err.details);
    process.exit(1);
  });
}
