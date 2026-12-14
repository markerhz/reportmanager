/* ===== SERVER-SIDE SCHEDULE SYNC (/api/sync-schedule), VALIDATION PREVIEW & FIRESTORE SYNC ===== */

import { db, formatFirebaseError } from "./firebase-config.js";
import {
  appState,
  LS_CACHE_KEY,
  LS_CLEARED_KEY,
  showToast,
  normalizeRecord,
  escapeHtml,
  getChannelLabel,
  initWeekAnchors,
  saveLocal,
  splitRecords
} from "./state.js";
import { refreshAllViews } from "./schedule.js";

export const SYNC_API_ENDPOINT = "/api/sync-schedule";

let pendingPreviewState = null;

function sanitizeForFirestore(obj) {
  const clean = {};
  Object.entries(obj || {}).forEach(([k, v]) => {
    if (v !== undefined) clean[k] = v;
  });
  return clean;
}

export function isSyncedSheetDoc(doc) {
  if (!doc) return false;
  const id = String(doc.id || doc.docId || "");
  return id.startsWith("xlsx_") || doc.source === "google-drive-xlsx";
}

/* ===== 0. PROMINENT SYNC ERROR BANNER ===== */
export function showSyncErrorBanner(title, detail) {
  appState.lastSyncError = { title, detail, at: new Date().toISOString() };
  const banner = document.getElementById("syncErrorBanner");
  const titleEl = document.getElementById("syncErrorTitle");
  const detailEl = document.getElementById("syncErrorDetail");
  if (titleEl) titleEl.textContent = title || "ซิงก์ตารางงานไม่สำเร็จ";
  if (detailEl) detailEl.textContent = detail || "ไม่ทราบสาเหตุ";
  if (banner) {
    banner.classList.add("visible");
  }
  const badge = document.getElementById("syncStatusBadge");
  if (badge) {
    badge.classList.add("error");
    badge.classList.remove("empty");
    badge.textContent = "⚠️ ซิงก์ข้อมูลไม่สำเร็จ — คลิกดูรายละเอียดด้านบน";
  }
}

export function hideSyncErrorBanner() {
  appState.lastSyncError = null;
  const banner = document.getElementById("syncErrorBanner");
  if (banner) {
    banner.classList.remove("visible");
  }
  const badge = document.getElementById("syncStatusBadge");
  if (badge) {
    badge.classList.remove("error");
  }
}

/* ===== 1. REAL-TIME FIRESTORE LISTENER ===== */
export function startListeningFirestore() {
  if (!db) return;
  if (appState.unsubscribeSnapshot) {
    appState.unsubscribeSnapshot();
    appState.unsubscribeSnapshot = null;
  }
  appState.unsubscribeSnapshot = db.collection("feeds").onSnapshot(
    snapshot => {
      if (appState.isSyncingBatch) return;
      // Track ALL raw remote synced doc IDs BEFORE normalizeRecord so corrupted/un-normalized
      // xlsx_* docs in Firestore (e.g., 1900-01-00 or assign="FALSE") are never orphaned during stale cleanup.
      const rawSyncedIds = new Set();
      snapshot.docs.forEach(d => {
        const rawData = d.data() || {};
        if (isSyncedSheetDoc({ id: d.id, source: rawData.source })) {
          rawSyncedIds.add(d.id);
        }
      });
      appState.remoteSyncedDocIds = rawSyncedIds;

      const docs = snapshot.docs
        .map((d, i) => normalizeRecord({ id: d.id, docId: d.id, ...d.data() }, i))
        .filter(Boolean);
      const snapMap = new Map();
      docs.forEach(doc => snapMap.set(doc.id, doc));
      appState.firestoreSnapshotMap = snapMap;
      appState.allRecords = docs;
      try {
        localStorage.setItem(LS_CLEARED_KEY, appState.allRecords.length === 0 ? "true" : "false");
      } catch (e) {}
      saveLocal();
      splitRecords();
      if (appState.records.length > 0) initWeekAnchors(false);
      refreshAllViews();
    },
    err => {
      console.warn("Firestore snapshot listener error:", err);
      const badge = document.getElementById("syncStatusBadge");
      if (badge) {
        badge.classList.add("error");
        badge.textContent = "⚠️ เชื่อมต่อ Firestore ไม่สำเร็จ (" + (err.code || "error") + ")";
      }
    }
  );
}

/* ===== 2. SERVER-SIDE /api/sync-schedule FETCHER (ZERO SILENT FALLBACK) ===== */
export async function fetchScheduleFromApi(endpoint = SYNC_API_ENDPOINT) {
  let res;
  try {
    res = await fetch(endpoint, {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/json"
      }
    });
  } catch (netErr) {
    const err = new Error(
      `ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ ${endpoint} ได้ (${netErr?.message || "Network Error"})`
    );
    err.code = "NETWORK_ERROR";
    err.status = 0;
    throw err;
  }

  let rawText = "";
  try {
    rawText = await res.text();
  } catch (readErr) {
    const err = new Error(`อ่านข้อมูลตอบกลับจาก ${endpoint} ไม่สำเร็จ (HTTP ${res.status})`);
    err.code = "READ_ERROR";
    err.status = res.status;
    throw err;
  }

  let payload = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch (parseErr) {
    const snippet = rawText.replace(/\s+/g, " ").trim().slice(0, 140);
    const err = new Error(
      res.ok
        ? `เซิร์ฟเวอร์ตอบกลับไม่ใช่ JSON จาก ${endpoint} (HTTP ${res.status}) — ตรวจสอบว่า Deploy บน Cloudflare Pages Functions แล้ว`
        : `HTTP ${res.status} ${res.statusText || ""} จาก ${endpoint}${snippet ? ` — ${snippet}` : ""}`
    );
    err.code = "INVALID_JSON";
    err.status = res.status;
    throw err;
  }

  if (!res.ok || !payload || payload.ok !== true) {
    const codePart = payload?.code ? `[${payload.code}] ` : "";
    const msgPart = payload?.error || `HTTP ${res.status} ${res.statusText || "Request failed"}`;
    const detailsPart = payload?.details ? ` — ${payload.details}` : "";
    const err = new Error(`HTTP ${res.status} ${codePart}${msgPart}${detailsPart}`.trim());
    err.code = payload?.code || `HTTP_${res.status}`;
    err.status = res.status;
    err.details = payload?.details || "";
    throw err;
  }

  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    const err = new Error("เซิร์ฟเวอร์ตอบกลับสำเร็จแต่ไม่พบรายการแข่งขันที่มีการมอบหมายงาน (0 รายการ)");
    err.code = "EMPTY_SCHEDULE";
    err.status = res.status;
    throw err;
  }

  const seenIds = new Set();
  const records = [];
  for (let i = 0; i < payload.items.length; i++) {
    const rawItem = payload.items[i];
    const canonicalId = String(rawItem?.docId || rawItem?.id || "").trim();
    if (!canonicalId) continue;

    const norm = normalizeRecord(
      {
        ...rawItem,
        id: canonicalId,
        docId: canonicalId,
        source: rawItem.source || "google-drive-xlsx"
      },
      rawItem.excelRow || i + 1
    );
    if (!norm) continue;
    if (seenIds.has(norm.id)) continue;
    seenIds.add(norm.id);
    records.push(norm);
  }

  if (records.length === 0) {
    const err = new Error("รายการทั้งหมดที่ได้รับจาก /api/sync-schedule ไม่ผ่านการตรวจสอบความถูกต้อง (0 รายการ)");
    err.code = "EMPTY_VALID_RECORDS";
    err.status = res.status;
    throw err;
  }

  const dates = records.map(r => r.date).filter(Boolean).sort();
  const rawStats = payload.stats || {};
  const sourceLabel =
    rawStats.sourceLabel ||
    payload.source?.label ||
    "Google Drive (.xlsx via /api/sync-schedule)";

  const stats = {
    sourceMode: rawStats.sourceMode || payload.source?.mode || "cloudflare-drive-xlsx",
    sourceLabel,
    sourceWarning: rawStats.sourceWarning || "",
    totalRowsScanned: Number(rawStats.totalRowsScanned ?? 0),
    totalNonEmptyRows: Number(rawStats.totalNonEmptyRows ?? 0),
    validCount: Number(rawStats.validCount ?? records.length),
    skippedUnassignedCount: Number(rawStats.skippedUnassignedCount ?? 0),
    skippedInvalidCount: Number(rawStats.skippedInvalidCount ?? 0),
    broken1900Rows: Number(rawStats.broken1900Rows ?? 0),
    naErrorRows: Number(rawStats.naErrorRows ?? 0),
    falseAssignRows: Number(rawStats.falseAssignRows ?? 0),
    warningsCount: Number(rawStats.warningsCount ?? (Array.isArray(payload.warnings) ? payload.warnings.length : 0))
  };

  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];

  return {
    source: payload.source || { mode: stats.sourceMode, label: stats.sourceLabel },
    syncedAt: payload.syncedAt || new Date().toISOString(),
    months: Array.isArray(payload.months) ? payload.months : [...new Set(records.map(r => r.date.slice(0, 7)))].sort(),
    monthCounts: payload.monthCounts || {},
    stats,
    records,
    warnings,
    minDate: payload.minDate || dates[0] || "-",
    maxDate: payload.maxDate || dates[dates.length - 1] || "-"
  };
}

export const fetchAndValidateGoogleSheet = fetchScheduleFromApi;

/* ===== 3. DIFF & SMART MERGE BUILDER ===== */
function buildExistingMaps() {
  const byId = new Map();
  const bySignatureQueue = new Map();
  const manualRecords = [];
  const allKnownById = new Map();

  appState.allRecords.forEach(r => {
    allKnownById.set(r.id, r);
  });
  // Include any live Firestore snapshot docs so stale cleanup catches docs even if local cache differed
  if (appState.firestoreSnapshotMap && appState.firestoreSnapshotMap.size > 0) {
    appState.firestoreSnapshotMap.forEach((doc, id) => {
      if (!allKnownById.has(id)) {
        allKnownById.set(id, doc);
      }
    });
  }

  allKnownById.forEach(r => {
    byId.set(r.id, r);
    const sig = `${r.date}|${r.start}|${r.feed}|${r.channel || ""}`;
    if (!bySignatureQueue.has(sig)) bySignatureQueue.set(sig, []);
    bySignatureQueue.get(sig).push(r);
    if (!isSyncedSheetDoc(r)) {
      manualRecords.push(r);
    }
  });

  return { byId, bySignatureQueue, manualRecords, allKnownById };
}

function matchPreviousRecord(rec, byId, bySignatureQueue, claimedPrevIds) {
  const exact = byId.get(rec.id);
  if (exact && !claimedPrevIds.has(exact.id)) {
    claimedPrevIds.add(exact.id);
    return exact;
  }
  const sig = `${rec.date}|${rec.start}|${rec.feed}|${rec.channel || ""}`;
  const candidates = bySignatureQueue.get(sig) || [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!claimedPrevIds.has(cand.id) && isSyncedSheetDoc(cand)) {
      claimedPrevIds.add(cand.id);
      return cand;
    }
  }
  return null;
}

function computeDiffSummary(pulledRecords) {
  const { byId, bySignatureQueue, manualRecords, allKnownById } = buildExistingMaps();
  const pulledIds = new Set(pulledRecords.map(r => r.id));
  const claimedPrevIds = new Set();

  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let preservedCustomCount = 0;

  pulledRecords.forEach(rec => {
    const prev = matchPreviousRecord(rec, byId, bySignatureQueue, claimedPrevIds);
    if (!prev) {
      newCount++;
      return;
    }
    const changed =
      prev.id !== rec.id ||
      prev.date !== rec.date ||
      prev.start !== rec.start ||
      prev.end !== rec.end ||
      (prev.channel || "") !== (rec.channel || "") ||
      (prev.name || "") !== (rec.name || "") ||
      (prev.feed || "") !== (rec.feed || "") ||
      (prev.mediaId || "") !== (rec.mediaId || "") ||
      (prev.assign || "") !== (rec.assign || "");
    if (changed) updatedCount++;
    else unchangedCount++;

    if ((prev.status && prev.status !== "Pass") || (prev.note && prev.note.trim() !== "") || prev.isDeleted) {
      preservedCustomCount++;
    }
  });

  const staleById = new Map();
  allKnownById.forEach(doc => {
    if (isSyncedSheetDoc(doc) && !pulledIds.has(doc.id)) {
      staleById.set(doc.id, doc);
    }
  });
  if (appState.remoteSyncedDocIds && appState.remoteSyncedDocIds.size > 0) {
    appState.remoteSyncedDocIds.forEach(rawId => {
      if (!pulledIds.has(rawId) && !staleById.has(rawId)) {
        staleById.set(rawId, { id: rawId, docId: rawId, source: "google-drive-xlsx" });
      }
    });
  }
  const staleXlsxDocs = [...staleById.values()];

  return {
    newCount,
    updatedCount,
    unchangedCount,
    preservedCustomCount,
    staleXlsxDocs,
    manualRecords
  };
}

function buildFinalMergedRecords(pulledRecords, preserveCustomStatus, removeStaleXlsx) {
  const { byId, bySignatureQueue, manualRecords, allKnownById } = buildExistingMaps();
  const pulledIds = new Set(pulledRecords.map(r => r.id));
  const claimedPrevIds = new Set();
  const nowIso = new Date().toISOString();

  const mergedSheetRecords = pulledRecords.map(rec => {
    const prev = matchPreviousRecord(rec, byId, bySignatureQueue, claimedPrevIds);
    if (prev && preserveCustomStatus) {
      return {
        ...rec,
        status: prev.status || rec.status || "Pass",
        note: prev.note || rec.note || "",
        isDeleted: Boolean(prev.isDeleted),
        ...(prev.deletedAt ? { deletedAt: prev.deletedAt } : {}),
        updatedAt: nowIso
      };
    }
    return {
      ...rec,
      updatedAt: nowIso
    };
  });

  const keptStale = [];
  if (!removeStaleXlsx) {
    allKnownById.forEach(doc => {
      if (isSyncedSheetDoc(doc) && !pulledIds.has(doc.id)) {
        keptStale.push(doc);
      }
    });
  }

  return [...mergedSheetRecords, ...keptStale, ...manualRecords];
}

function computeDeltaRecordsToWrite(finalRecords, forceFullSync) {
  if (forceFullSync || appState.firestoreSnapshotMap.size === 0) {
    return finalRecords;
  }
  return finalRecords.filter(rec => {
    const remote = appState.firestoreSnapshotMap.get(rec.id);
    if (!remote) return true;
    return (
      remote.date !== rec.date ||
      remote.start !== rec.start ||
      remote.end !== rec.end ||
      (remote.channel || "") !== (rec.channel || "") ||
      (remote.name || "") !== (rec.name || "") ||
      (remote.feed || "") !== (rec.feed || "") ||
      (remote.mediaId || "") !== (rec.mediaId || "") ||
      (remote.assign || "") !== (rec.assign || "") ||
      (remote.status || "Pass") !== (rec.status || "Pass") ||
      (remote.note || "") !== (rec.note || "") ||
      (remote.excelRow || null) !== (rec.excelRow || null) ||
      (remote.source || "") !== (rec.source || "") ||
      Boolean(remote.isDeleted) !== Boolean(rec.isDeleted)
    );
  });
}

/* ===== 4. PREVIEW & VALIDATION MODAL UI ===== */
export function closeSyncPreviewModal() {
  const modal = document.getElementById("syncPreviewModal");
  if (modal) modal.classList.remove("open");
  pendingPreviewState = null;
}

export function refreshPreviewDeltaHint() {
  if (!pendingPreviewState) return;
  const { pullResult, diff } = pendingPreviewState;
  const preserveCustom = document.getElementById("spPreserveStatusChk")?.checked ?? true;
  const removeStale = document.getElementById("spRemoveStaleChk")?.checked ?? true;
  const forceFull = document.getElementById("spForceFullSyncChk")?.checked ?? false;

  const finalRecords = buildFinalMergedRecords(pullResult.records, preserveCustom, removeStale);
  const deltaRecords = computeDeltaRecordsToWrite(finalRecords, forceFull);
  const delCount = removeStale ? diff.staleXlsxDocs.length : 0;
  const totalWrites = deltaRecords.length + delCount;

  const deltaHint = document.getElementById("spDeltaHint");
  if (deltaHint) {
    if (!db || !appState.currentUser) {
      deltaHint.textContent = "(เข้าสู่ระบบ Firebase เพื่อเปิดโหมด Delta Sync)";
    } else if (forceFull || appState.firestoreSnapshotMap.size === 0) {
      deltaHint.textContent = `(จะเขียนทั้งหมด ${finalRecords.length.toLocaleString()} รายการ${delCount > 0 ? ` และลบเก่า ${delCount.toLocaleString()} รายการ` : ""})`;
    } else {
      const savedPct = finalRecords.length > 0
        ? Math.max(0, Math.round((1 - deltaRecords.length / finalRecords.length) * 100))
        : 0;
      deltaHint.textContent = `(โหมดประหยัดโควต้า Delta Sync: เขียนเฉพาะส่วนต่าง ${deltaRecords.length.toLocaleString()} / ${finalRecords.length.toLocaleString()} รายการ • ประหยัดโควต้า ${savedPct}%)`;
    }
  }

  const confirmBtn = document.getElementById("confirmSyncPreviewBtn");
  if (confirmBtn && !confirmBtn.disabled) {
    if (db && appState.currentUser) {
      confirmBtn.textContent = totalWrites === 0
        ? `✅ ข้อมูลใน Firestore เป็นปัจจุบันแล้ว (กดยืนยันเพื่ออัปเดต)`
        : `✅ ยืนยันซิงก์ลง Firestore (${totalWrites.toLocaleString()} รายการที่เปลี่ยน)`;
    } else {
      confirmBtn.textContent = `💾 อัปเดตข้อมูลในเครื่อง (${pullResult.records.length.toLocaleString()} รายการ)`;
    }
  }
}

function renderSyncPreviewModalContent(pullResult, diff) {
  const { stats, records, warnings, minDate, maxDate, months } = pullResult;
  const monthCountText = Array.isArray(months) && months.length > 0 ? ` • ${months.length} เดือน` : "";

  document.getElementById("syncPrevSourceLabel").textContent =
    `แหล่งข้อมูล: ${stats.sourceLabel} • ช่วงวันที่ ${minDate} ถึง ${maxDate}${monthCountText}`;

  const srcWarnEl = document.getElementById("syncPrevSourceWarn");
  if (stats.sourceWarning) {
    srcWarnEl.textContent = stats.sourceWarning;
    srcWarnEl.style.display = "block";
  } else {
    srcWarnEl.style.display = "none";
  }

  // Auth status banner
  const authBanner = document.getElementById("syncPrevAuthBanner");
  if (db && appState.currentUser) {
    authBanner.className = "sync-auth-banner ok";
    authBanner.innerHTML = `
      <span>✅ เชื่อมต่อ Firebase Firestore พร้อมเขียนข้อมูลในชื่อ <strong>${escapeHtml(appState.currentUser.email)}</strong></span>
      <span style="font-family:var(--mono); font-size:11.5px;">Project: live-event-report</span>
    `;
  } else {
    authBanner.className = "sync-auth-banner warn";
    authBanner.innerHTML = `
      <span>⚠️ <strong>ยังไม่ได้เข้าสู่ระบบ Firebase Auth</strong> — หากกดยืนยันตอนนี้ ระบบจะบันทึกเฉพาะในเบราว์เซอร์เครื่องนี้ (Local) เท่านั้น</span>
      <button type="button" class="btn sm primary" id="syncPrevGoLoginBtn">🔐 เข้าสู่ระบบ Firebase</button>
    `;
  }

  // KPI cards
  document.getElementById("spKpiValid").textContent = records.length.toLocaleString();
  document.getElementById("spKpiNew").textContent = `+${diff.newCount.toLocaleString()}`;
  document.getElementById("spKpiUpdated").textContent = diff.updatedCount.toLocaleString();
  document.getElementById("spKpiUnassigned").textContent = stats.skippedUnassignedCount.toLocaleString();
  document.getElementById("spKpiInvalid").textContent = stats.skippedInvalidCount.toLocaleString();
  document.getElementById("spKpiWarnings").textContent = warnings.length.toLocaleString();

  document.getElementById("spPreserveCountHint").textContent =
    diff.preservedCustomCount > 0
      ? `(พบ ${diff.preservedCustomCount.toLocaleString()} รายการที่มีสถานะ Fix/Issue/Wait หรือหมายเหตุเดิม)`
      : `(ยังไม่มีรายการที่เปลี่ยนสถานะจาก Pass)`;

  document.getElementById("spStaleCountHint").textContent =
    diff.staleXlsxDocs.length > 0
      ? `(พบ ${diff.staleXlsxDocs.length.toLocaleString()} รายการเก่าจากชีตที่ไม่มีอยู่ในข้อมูลชุดล่าสุด — ระบบจะลบเฉพาะเอกสารที่ซิงก์จากชีต ไม่กระทบรายการที่เพิ่มเอง)`
      : `(ไม่มีรายการเก่าค้าง)`;

  const removeStaleChk = document.getElementById("spRemoveStaleChk");
  if (removeStaleChk) removeStaleChk.checked = true;

  const forceChk = document.getElementById("spForceFullSyncChk");
  if (forceChk) forceChk.checked = false;

  // Warnings Table
  document.getElementById("spWarnTabBtn").textContent = `⚠️ แจ้งเตือนข้อมูลไม่ครบ (${warnings.length.toLocaleString()})`;
  const warnBody = document.getElementById("spWarningsTableBody");
  if (warnings.length === 0) {
    warnBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:20px; color:var(--pass); font-weight:700;">✅ ข้อมูลครบถ้วนสมบูรณ์ทุกรายการ ไม่พบแถวที่ขาดข้อมูล</td></tr>`;
  } else {
    warnBody.innerHTML = warnings.map(w => `
      <tr>
        <td style="font-family:var(--mono); font-weight:700;">Row ${escapeHtml(w.excelRow)}</td>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(w.date)}</td>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(w.time)}</td>
        <td><strong>${escapeHtml(w.league)}</strong> — ${escapeHtml(w.feed)}</td>
        <td>${escapeHtml(w.assign)}</td>
        <td><span class="badge Issue">${escapeHtml((w.issues || []).join(", "))}</span></td>
      </tr>
    `).join("");
  }

  // Latest Sample Preview Table (latest 20 rows sorted by date desc)
  const sampleLatest = [...records]
    .sort((a, b) => `${b.date}|${b.start}`.localeCompare(`${a.date}|${a.start}`))
    .slice(0, 20);
  document.getElementById("spSampleTabBtn").textContent = `🆕 ตัวอย่างรายการล่าสุด (${sampleLatest.length} จาก ${records.length.toLocaleString()})`;
  document.getElementById("spSampleTableBody").innerHTML = sampleLatest.map(r => `
    <tr>
      <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(r.date)}</td>
      <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(r.start)}-${escapeHtml(r.end)}</td>
      <td><span class="ch-pill">${escapeHtml(getChannelLabel(r))}</span></td>
      <td style="font-weight:700; color:var(--blue);">${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.feed)}</td>
      <td>${escapeHtml(r.assign)}</td>
    </tr>
  `).join("");

  // Reset progress box & confirm button label
  const progWrap = document.getElementById("syncPrevProgressWrap");
  progWrap.style.display = "none";
  document.getElementById("syncPrevProgressFill").style.width = "0%";
  const confirmBtn = document.getElementById("confirmSyncPreviewBtn");
  confirmBtn.disabled = false;
  refreshPreviewDeltaHint();

  // Bind inline login button if rendered
  const inlineLoginBtn = document.getElementById("syncPrevGoLoginBtn");
  if (inlineLoginBtn) {
    inlineLoginBtn.addEventListener("click", () => {
      closeSyncPreviewModal();
      const loginGate = document.getElementById("loginGate");
      const appRoot = document.getElementById("appRoot");
      if (loginGate) loginGate.classList.remove("hidden");
      if (appRoot) appRoot.classList.add("app-hidden");
    });
  }
}

export async function startSyncWithPreview() {
  const badge = document.getElementById("syncStatusBadge");
  const syncBtn = document.getElementById("syncAllSportsBtn");
  if (syncBtn) syncBtn.disabled = true;
  hideSyncErrorBanner();
  if (badge) {
    badge.classList.remove("empty", "error");
    badge.textContent = "⏳ กำลังดึงไฟล์ .xlsx ล่าสุดผ่าน /api/sync-schedule...";
  }

  try {
    const pullResult = await fetchScheduleFromApi();
    const diff = computeDiffSummary(pullResult.records);
    pendingPreviewState = { pullResult, diff };

    renderSyncPreviewModalContent(pullResult, diff);

    // Default active tab: show warnings if any exist, otherwise sample preview
    switchSyncPreviewTab(pullResult.warnings.length > 0 ? "warnings" : "sample");

    const modal = document.getElementById("syncPreviewModal");
    if (modal) modal.classList.add("open");

    if (badge) {
      badge.classList.remove("error");
      badge.textContent = `● ตรวจสอบตารางล่าสุดสำเร็จ พร้อมซิงก์ ${pullResult.records.length.toLocaleString()} รายการ (${pullResult.minDate} – ${pullResult.maxDate})`;
    }
  } catch (err) {
    console.error("Schedule sync (/api/sync-schedule) failed:", err);
    const reason = err?.message || String(err);
    // Keep current UI state strictly honest — NEVER silently load stale embedded feeds
    showSyncErrorBanner(
      "❌ ไม่สามารถดึงตารางถ่ายทอดสดล่าสุดจาก /api/sync-schedule ได้",
      reason
    );
    showToast("❌ ดึงข้อมูลไม่สำเร็จ: " + reason, true);
  } finally {
    if (syncBtn) syncBtn.disabled = false;
  }
}

export const syncAllSportsFromGoogleSheet = startSyncWithPreview;

export function switchSyncPreviewTab(tabName) {
  const warnBtn = document.getElementById("spWarnTabBtn");
  const sampleBtn = document.getElementById("spSampleTabBtn");
  const warnPanel = document.getElementById("spWarningsPanel");
  const samplePanel = document.getElementById("spSamplePanel");
  if (!warnBtn || !sampleBtn || !warnPanel || !samplePanel) return;

  const isWarn = tabName === "warnings";
  warnBtn.classList.toggle("active", isWarn);
  sampleBtn.classList.toggle("active", !isWarn);
  warnPanel.style.display = isWarn ? "block" : "none";
  samplePanel.style.display = isWarn ? "none" : "block";
}

/* ===== 5. BATCH WRITE & STALE DOC CLEANUP IN FIRESTORE (<= 400 OPS/BATCH) ===== */
export async function uploadRecordsToFirestore(recordsToUpload, staleDocsToDelete = [], progressCb = null, options = {}) {
  if (!db) {
    return { ok: false, error: "ไม่ได้เชื่อมต่อไลบรารี Firebase Firestore" };
  }
  if (!appState.currentUser) {
    return { ok: false, error: "ยังไม่ได้เข้าสู่ระบบ Firebase Authentication กรุณาคลิกเข้าสู่ระบบก่อนซิงก์ขึ้นคลาวด์" };
  }

  appState.isSyncingBatch = true;

  try {
    // If stale cleanup requested and we have a pulledIdSet, reconcile against raw remote synced IDs
    // (including any corrupted xlsx_* docs skipped by normalizeRecord) or live Firestore feeds if snapshot wasn't hydrated yet.
    let staleIdsToDelete = staleDocsToDelete.map(d => (typeof d === "string" ? d : d.id)).filter(Boolean);
    if (options.removeStale && options.pulledIds instanceof Set) {
      const staleSet = new Set(staleIdsToDelete);
      const hasHydratedRemote =
        (appState.remoteSyncedDocIds && appState.remoteSyncedDocIds.size > 0) ||
        appState.firestoreSnapshotMap.size > 0;
      if (!hasHydratedRemote) {
        const remoteSnap = await db.collection("feeds").get();
        remoteSnap.docs.forEach(docSnap => {
          const data = docSnap.data() || {};
          if (isSyncedSheetDoc({ id: docSnap.id, source: data.source }) && !options.pulledIds.has(docSnap.id)) {
            staleSet.add(docSnap.id);
          }
        });
      } else {
        appState.firestoreSnapshotMap.forEach((doc, id) => {
          if (isSyncedSheetDoc(doc) && !options.pulledIds.has(id)) {
            staleSet.add(id);
          }
        });
        if (appState.remoteSyncedDocIds) {
          appState.remoteSyncedDocIds.forEach(rawId => {
            if (!options.pulledIds.has(rawId)) {
              staleSet.add(rawId);
            }
          });
        }
      }
      staleIdsToDelete = [...staleSet];
    }

    const totalOps = recordsToUpload.length + staleIdsToDelete.length;
    if (totalOps === 0) {
      if (progressCb) progressCb(0, 0, "ไม่มีรายการเปลี่ยนแปลง ข้อมูลใน Firestore เป็นปัจจุบันแล้ว!");
      return { ok: true, error: "", deletedCount: 0, writtenCount: 0 };
    }

    let completedOps = 0;
    const BATCH_LIMIT = 400; // Safely below Firestore's 500-op/batch limit

    // 1. Delete stale synced docs (xlsx_* / google-drive-xlsx not in latest schedule; manual docs preserved)
    if (staleIdsToDelete.length > 0) {
      let delBatch = db.batch();
      let delOp = 0;
      for (let i = 0; i < staleIdsToDelete.length; i++) {
        const staleId = staleIdsToDelete[i];
        const docRef = db.collection("feeds").doc(staleId);
        delBatch.delete(docRef);
        appState.firestoreSnapshotMap.delete(staleId);
        if (appState.remoteSyncedDocIds) appState.remoteSyncedDocIds.delete(staleId);
        delOp++;
        completedOps++;
        if (delOp >= BATCH_LIMIT) {
          await delBatch.commit();
          if (progressCb) progressCb(completedOps, totalOps, "กำลังลบรายการเก่าที่ไม่อยู่ในตารางล่าสุด...");
          delBatch = db.batch();
          delOp = 0;
        }
      }
      if (delOp > 0) {
        await delBatch.commit();
        if (progressCb) progressCb(completedOps, totalOps, "ลบรายการเก่าเสร็จสิ้น");
      }
    }

    // 2. Upsert changed/new normalized records using deterministic Doc IDs in chunks of 400
    let batch = db.batch();
    let op = 0;
    for (let i = 0; i < recordsToUpload.length; i++) {
      const rec = recordsToUpload[i];
      const docId = String(rec.docId || rec.id).replace(/[^a-zA-Z0-9_-]/g, "_");
      const docRef = db.collection("feeds").doc(docId);
      const payload = sanitizeForFirestore({
        ...rec,
        id: docId,
        docId,
        isDeleted: Boolean(rec.isDeleted),
        updatedBy: appState.currentUser.email || "web-sync"
      });
      batch.set(docRef, payload, { merge: true });
      appState.firestoreSnapshotMap.set(docId, payload);
      if (appState.remoteSyncedDocIds && isSyncedSheetDoc(payload)) {
        appState.remoteSyncedDocIds.add(docId);
      }
      op++;
      completedOps++;

      if (op >= BATCH_LIMIT) {
        await batch.commit();
        if (progressCb) progressCb(completedOps, totalOps, "กำลังบันทึกข้อมูลลง Firebase Firestore...");
        batch = db.batch();
        op = 0;
      }
    }
    if (op > 0) {
      await batch.commit();
      if (progressCb) progressCb(completedOps, totalOps, "บันทึกข้อมูลครบทุกรายการแล้ว!");
    }

    return { ok: true, error: "", deletedCount: staleIdsToDelete.length, writtenCount: recordsToUpload.length };
  } catch (err) {
    console.error("Firestore batch upload error:", err);
    return { ok: false, error: formatFirebaseError(err), deletedCount: 0, writtenCount: 0 };
  } finally {
    appState.isSyncingBatch = false;
  }
}

export async function confirmSyncFromPreview() {
  if (!pendingPreviewState) return;
  const { pullResult, diff } = pendingPreviewState;
  const preserveCustom = document.getElementById("spPreserveStatusChk")?.checked ?? true;
  const removeStale = document.getElementById("spRemoveStaleChk")?.checked ?? true;
  const forceFull = document.getElementById("spForceFullSyncChk")?.checked ?? false;

  const confirmBtn = document.getElementById("confirmSyncPreviewBtn");
  const progWrap = document.getElementById("syncPrevProgressWrap");
  const progText = document.getElementById("syncPrevProgressText");
  const progFill = document.getElementById("syncPrevProgressFill");
  const badge = document.getElementById("syncStatusBadge");

  confirmBtn.disabled = true;
  progWrap.style.display = "flex";
  progText.style.color = "var(--blue)";
  progText.textContent = "⏳ กำลังเตรียมข้อมูลและคำนวณส่วนต่าง (Delta)...";
  progFill.style.width = "8%";

  const pulledIds = new Set(pullResult.records.map(r => r.id));
  const finalRecords = buildFinalMergedRecords(pullResult.records, preserveCustom, removeStale);
  const deltaToUpload = computeDeltaRecordsToWrite(finalRecords, forceFull);
  const staleToDelete = removeStale ? diff.staleXlsxDocs : [];

  try {
    localStorage.setItem(LS_CLEARED_KEY, "false");
  } catch (e) {}

  appState.allRecords = finalRecords;
  saveLocal();
  splitRecords();
  initWeekAnchors(true);
  refreshAllViews();

  requestAnimationFrame(() => {
    if (appState.charts.byDate) appState.charts.byDate.resize();
    if (appState.charts.byChannel) appState.charts.byChannel.resize();
    if (appState.charts.workloadMonthly) appState.charts.workloadMonthly.resize();
    if (appState.charts.workloadTrend) appState.charts.workloadTrend.resize();
  });

  if (db && appState.currentUser) {
    const res = await uploadRecordsToFirestore(
      deltaToUpload,
      staleToDelete,
      (done, total, stageText) => {
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
        progFill.style.width = `${pct}%`;
        progText.textContent = total > 0
          ? `⏳ ${stageText} (${done.toLocaleString()} / ${total.toLocaleString()} • ${pct}%)`
          : `✅ ${stageText}`;
        if (badge) {
          badge.textContent = `⏳ กำลังซิงก์เข้า Firebase... (${pct}%)`;
        }
      },
      { removeStale, pulledIds }
    );

    if (!res.ok) {
      progText.style.color = "var(--fix)";
      progText.textContent = `❌ อัปเดตในเครื่องแล้ว แต่เขียนลง Firestore ไม่สำเร็จ: ${res.error}`;
      confirmBtn.disabled = false;
      if (badge) {
        badge.classList.add("error");
        badge.textContent = `⚠️ อัปเดตเฉพาะในเครื่อง (${appState.records.length.toLocaleString()} รายการ) — ซิงก์ Cloud ติดปัญหา`;
      }
      showToast("⚠️ ซิงก์เข้า Firestore ไม่สำเร็จ: " + res.error, true);
      return;
    }

    progFill.style.width = "100%";
    progText.style.color = "var(--pass)";
    const actualDeleted = res.deletedCount ?? staleToDelete.length;
    const writeSummary = `${deltaToUpload.length.toLocaleString()} เขียนเพิ่ม/แก้` +
      (actualDeleted > 0 ? `, ลบเก่า ${actualDeleted.toLocaleString()}` : "");
    progText.textContent = `✅ ซิงก์เข้า Firebase Firestore สำเร็จ! (${writeSummary} • รวมทั้งระบบ ${appState.records.length.toLocaleString()} รายการ)`;
    if (badge) {
      badge.classList.remove("error");
      badge.textContent = `● ซิงก์เข้า Firebase สำเร็จ (${appState.records.length.toLocaleString()} รายการ • เขียนจริง ${deltaToUpload.length.toLocaleString()})`;
    }
    showToast(`✅ ซิงก์เข้า Firestore สำเร็จ! (${writeSummary})`);
    setTimeout(() => {
      closeSyncPreviewModal();
    }, 650);
  } else {
    progFill.style.width = "100%";
    progText.style.color = "var(--pass)";
    progText.textContent = `✅ บันทึกข้อมูลลงเบราว์เซอร์เครื่องนี้แล้ว (${finalRecords.length.toLocaleString()} รายการ)`;
    if (badge) {
      badge.classList.remove("error");
      badge.textContent = `● อัปเดตข้อมูลในเครื่องแล้ว (${appState.records.length.toLocaleString()} รายการ — ยังไม่ได้ Login Cloud)`;
    }
    showToast(`✅ ดึงข้อมูล ${appState.records.length.toLocaleString()} รายการลงเครื่องเรียบร้อย (เข้าสู่ระบบ Firebase หากต้องการซิงก์ขึ้นคลาวด์)`);
    setTimeout(() => {
      closeSyncPreviewModal();
    }, 800);
  }
}

/* ===== 6. CLEAR FIREBASE DATABASE ===== */
async function clearCollectionInBatches(colName, progressCb) {
  if (!db) return 0;
  const snap = await db.collection(colName).get();
  if (snap.empty) return 0;
  const docs = snap.docs;
  let deleted = 0;
  let batch = db.batch();
  let op = 0;
  for (let i = 0; i < docs.length; i++) {
    batch.delete(docs[i].ref);
    op++;
    deleted++;
    if (op >= 400) {
      await batch.commit();
      if (progressCb) progressCb(deleted, docs.length, colName);
      batch = db.batch();
      op = 0;
    }
  }
  if (op > 0) {
    await batch.commit();
    if (progressCb) progressCb(deleted, docs.length, colName);
  }
  return deleted;
}

export async function executeClearDatabase() {
  const progBox = document.getElementById("clearDbProgressBox");
  const confirmBtn = document.getElementById("confirmClearDbBtn");
  if (progBox) {
    progBox.style.display = "block";
    progBox.style.color = "var(--blue)";
    progBox.textContent = "⏳ กำลังเริ่มต้นลบฐานข้อมูลใน Firebase Firestore...";
  }
  if (confirmBtn) confirmBtn.disabled = true;

  appState.isSyncingBatch = true;
  try {
    let totalDeleted = 0;
    if (db && appState.currentUser) {
      try {
        totalDeleted += await clearCollectionInBatches("feeds", (done, tot) => {
          if (progBox) progBox.textContent = `⏳ กำลังลบคอลเลกชัน feeds... (${done}/${tot} รายการ)`;
        });
        totalDeleted += await clearCollectionInBatches("reports", (done, tot) => {
          if (progBox) progBox.textContent = `⏳ กำลังลบคอลเลกชัน reports... (${done}/${tot} รายการ)`;
        });
        appState.firestoreSnapshotMap.clear();
        if (appState.remoteSyncedDocIds) appState.remoteSyncedDocIds.clear();
      } catch (fireErr) {
        console.error("Firestore clear error:", fireErr);
        const errMsg = formatFirebaseError(fireErr);
        if (progBox) {
          progBox.style.color = "var(--fix)";
          progBox.textContent = `❌ ลบข้อมูลบน Firebase ไม่สำเร็จ: ${errMsg}`;
        }
        showToast("❌ ลบข้อมูลใน Firestore ไม่สำเร็จ: " + errMsg, true);
        if (confirmBtn) confirmBtn.disabled = false;
        return;
      }
    } else if (db && !appState.currentUser) {
      if (progBox) {
        progBox.style.color = "var(--issue)";
        progBox.textContent = "⚠️ ยังไม่ได้เข้าสู่ระบบ Firebase — ล้างเฉพาะข้อมูล Cache ในเครื่องนี้เท่านั้น";
      }
    }

    try {
      localStorage.setItem(LS_CLEARED_KEY, "true");
      localStorage.removeItem(LS_CACHE_KEY);
      localStorage.removeItem("reportmanager_xlsx_1zqM_v6");
      localStorage.removeItem("reportmanager_xlsx_1zqM_v5");
      localStorage.removeItem("reportmanager_xlsx_1zqM_v4");
      localStorage.removeItem("reportmanager_records_v3");
      localStorage.removeItem("aisplay_feeds_v2");
    } catch (e) {}

    appState.allRecords = [];
    appState.weekAnchorAutoSet = false;
    appState.reportWeekAnchorAutoSet = false;
    appState.userSelectedWeek = false;
    appState.userSelectedWkWeek = false;
    appState.userSelectedReportWeek = false;
    appState.userSelectedMonth = false;
    splitRecords();
    initWeekAnchors(true);
    refreshAllViews();

    if (progBox && appState.currentUser) {
      progBox.style.color = "var(--pass)";
      progBox.textContent = `✅ ลบข้อมูลเสร็จสิ้น (${totalDeleted.toLocaleString()} รายการใน Firebase) — ตอนนี้ฐานข้อมูลเป็น 0 รายการแล้ว`;
    }
    showToast("🗑️ ล้างฐานข้อมูลเป็น 0 รายการเรียบร้อยแล้ว! กดปุ่ม '🔄 ดึงข้อมูล' เพื่อดึงข้อมูลใหม่ได้เลย");
    setTimeout(() => {
      document.getElementById("clearDbModal").style.display = "none";
      if (progBox) progBox.style.display = "none";
      if (confirmBtn) confirmBtn.disabled = false;
    }, 900);
  } finally {
    appState.isSyncingBatch = false;
  }
}
