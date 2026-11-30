import { mkdir, writeFile } from 'node:fs/promises';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const RETENTION_DAYS = 30;
const FIREBASE_PROJECT_ID = 'live-event-report';

function parseServiceAccountFromEnv() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  const p1 = (process.env.GCP_SA_KEY || '').trim();
  const p2 = (process.env.SA_KEY_2 || '').trim();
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
  const serviceAccount = parseServiceAccountFromEnv();
  if (!serviceAccount || !serviceAccount.private_key) {
    throw new Error(
      'ไม่พบค่า FIREBASE_SERVICE_ACCOUNT (หรือ GCP_SA_KEY) ใน Environment/GitHub Secrets — กรุณาตั้งค่า JSON ของ Firebase Service Account ใน Settings > Secrets and variables > Actions ก่อนสั่งรัน Backup'
    );
  }
  if (!getApps().length) {
    initializeApp({ credential: cert(serviceAccount) });
  }
  return { db: getFirestore(), projectId: serviceAccount.project_id || FIREBASE_PROJECT_ID };
}

function jsonSafe(value) {
  if (value === null || value === undefined) return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  }
  return value;
}

async function dumpCollection(db, colName) {
  const snap = await db.collection(colName).get();
  return snap.docs.map(doc => ({ id: doc.id, data: jsonSafe(doc.data()) }));
}

async function createBackup() {
  const { db, projectId } = getAuthenticatedDb();
  const feedsSnap = await db.collection('feeds').get();
  const feeds = [];
  for (const doc of feedsSnap.docs) {
    const historySnap = await doc.ref.collection('history').orderBy('savedAt', 'asc').get();
    feeds.push({
      id: doc.id,
      data: jsonSafe(doc.data()),
      history: historySnap.docs.map(v => ({ id: v.id, data: jsonSafe(v.data()) }))
    });
  }

  const reports = await dumpCollection(db, 'reports');
  const equipment = await dumpCollection(db, 'equipment');
  const equipmentLogs = await dumpCollection(db, 'equipment_logs');

  const createdAt = new Date().toISOString();
  const payload = {
    schemaVersion: 2,
    projectId,
    createdAt,
    retentionDays: RETENTION_DAYS,
    counts: {
      feeds: feeds.length,
      reports: reports.length,
      equipment: equipment.length,
      equipmentLogs: equipmentLogs.length
    },
    records: feeds,
    reports,
    equipment,
    equipmentLogs
  };

  await mkdir('backup', { recursive: true });
  const filename = `backup/reportmanager-${createdAt.slice(0, 10)}.json`;
  await writeFile(filename, JSON.stringify(payload, null, 2));
  console.log(`✅ Backed up ${feeds.length} feeds and ${equipment.length} equipment items to ${filename}`);
}

async function cleanupExpired() {
  const { db } = getAuthenticatedDb();
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let deletedRecords = 0;

  const feeds = await db.collection('feeds').where('isDeleted', '==', true).get();
  for (const doc of feeds.docs) {
    const deletedAt = doc.get('deletedAt');
    if (typeof deletedAt === 'string' && deletedAt < cutoff) {
      await db.recursiveDelete(doc.ref);
      deletedRecords += 1;
    }
  }

  const oldHistory = await db.collectionGroup('history').where('savedAt', '<', cutoff).get();
  const writer = db.bulkWriter();
  oldHistory.docs.forEach(doc => writer.delete(doc.ref));
  await writer.close();

  console.log(`✅ Purged ${deletedRecords} trash records and ${oldHistory.size} history versions older than ${cutoff}`);
}

const rawCmd = (process.argv[2] || '').replace(/^--/, '');
if (rawCmd === 'backup') {
  await createBackup();
} else if (rawCmd === 'cleanup') {
  await cleanupExpired();
} else if (rawCmd === 'check') {
  console.log('✅ Firestore maintenance syntax & module check passed.');
} else {
  throw new Error('Usage: node scripts/firestore-maintenance.mjs <backup|cleanup|check>');
}
