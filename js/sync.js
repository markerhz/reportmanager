/* ===== GOOGLE SHEETS (.XLSX / GVIZ) FETCH, VALIDATION PREVIEW & FIRESTORE SYNC ===== */

import { db, SHEET_ID, formatFirebaseError } from "./firebase-config.js";
import {
  appState,
  KNOWN_ASSIGNEES,
  LS_CACHE_KEY,
  LS_CLEARED_KEY,
  showToast,
  normalizeDateISO,
  normalizeTimeHHMM,
  normalizeRecord,
  escapeHtml,
  getChannelLabel,
  initWeekAnchors,
  saveLocal,
  splitRecords
} from "./state.js";
import { refreshAllViews } from "./schedule.js";

let pendingPreviewState = null;

function sanitizeForFirestore(obj) {
  const clean = {};
  Object.entries(obj || {}).forEach(([k, v]) => {
    if (v !== undefined) clean[k] = v;
  });
  return clean;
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
      const docs = snapshot.docs
        .map((d, i) => normalizeRecord({ id: d.id, ...d.data() }, i))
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
        badge.textContent = "⚠️ เชื่อมต่อ Firestore ไม่สำเร็จ (" + (err.code || "error") + ")";
      }
    }
  );
}

/* ===== 2. GOOGLE SHEETS FETCHERS (.XLSX PRIMARY + GVIZ FALLBACK) ===== */
function fetchGvizJsonp(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const cbName = "__gvizCb_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
    const script = document.createElement("script");
    let settled = false;
    const cleanup = () => {
      try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("หมดเวลารอการตอบกลับจาก Google Visualization JSONP"));
    }, timeoutMs);

    window[cbName] = resp => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(resp);
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error("โหลดสคริปต์ Google Visualization JSONP ไม่สำเร็จ"));
    };
    const sep = url.includes("?") ? "&" : "?";
    script.src = `${url}${sep}tqx=${encodeURIComponent(`out:json;responseHandler:${cbName}`)}`;
    document.head.appendChild(script);
  });
}

function validateAndCollectRow({
  excelRow,
  rawDate,
  rawDateFormatted,
  rawStart,
  rawStartFormatted,
  rawEnd,
  rawEndFormatted,
  rawGame,
  rawLeague,
  rawChannel,
  rawMedia,
  rawNote,
  rawAssign,
  seenIds,
  stats,
  recordsOut,
  warningsOut
}) {
  const sDate = String(rawDate ?? "").trim();
  const sGame = String(rawGame ?? "").trim();
  const sLeague = String(rawLeague ?? "").trim();
  const sChannel = String(rawChannel ?? "").trim();
  const sAssign = String(rawAssign ?? "").trim();

  if (!sDate && !sGame && !sLeague && !sAssign) {
    return; // blank row
  }
  stats.totalNonEmptyRows++;

  // Detect #N/A formula error rows
  if ([sDate, sGame, sLeague, sAssign].includes("#N/A")) {
    stats.skippedInvalidCount++;
    stats.naErrorRows++;
    return;
  }

  // Detect broken 1900 serial rows (< 100) at top of Event Schedule
  if ((typeof rawDate === "number" && rawDate >= 0 && rawDate < 100) ||
      (/^\d+(\.\d+)?$/.test(sDate) && Number(sDate) < 100) ||
      sDate.startsWith("1900") ||
      String(rawDateFormatted || "").includes("1900")) {
    stats.skippedInvalidCount++;
    stats.broken1900Rows++;
    return;
  }

  const isoDate = normalizeDateISO(rawDate, rawDateFormatted);
  if (!isoDate) {
    stats.skippedInvalidCount++;
    return;
  }

  if (!sAssign || sAssign.toLowerCase() === "assign") {
    stats.skippedUnassignedCount++;
    return;
  }

  if (!sGame && !sLeague) {
    stats.skippedInvalidCount++;
    return;
  }

  // Row is assigned & valid -> check field-level warnings before fallback
  const rowIssues = [];
  if (!sChannel || sChannel === "#N/A") {
    rowIssues.push("ไม่ระบุ Channel ในชีต");
  }
  if (rawStart === "" || rawStart === null || rawStart === undefined) {
    rowIssues.push("ขาดเวลาเริ่ม (Start)");
  }
  if (rawEnd === "" || rawEnd === null || rawEnd === undefined) {
    rowIssues.push("ขาดเวลาจบ (End)");
  }
  if (!sGame) {
    rowIssues.push("ขาดชื่อคู่แข่งขัน (Game Name)");
  }
  if (!sLeague) {
    rowIssues.push("ขาดชื่อลีก (League)");
  }

  const assignParts = sAssign.split(",").map(p => p.trim()).filter(Boolean);
  const unknownNames = assignParts.filter(name => !KNOWN_ASSIGNEES.has(name));
  if (unknownNames.length > 0) {
    rowIssues.push(`ชื่อวิศวกรไม่อยู่ในรายชื่อหลัก (${unknownNames.join(", ")})`);
  }

  let baseId = `xlsx_${excelRow}_${isoDate}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (seenIds.has(baseId)) {
    let suffix = 2;
    while (seenIds.has(`${baseId}_d${suffix}`)) suffix++;
    baseId = `${baseId}_d${suffix}`;
    rowIssues.push("รหัสแถวซ้ำ (ปรับ ID อัตโนมัติ)");
  }
  seenIds.add(baseId);

  const normItem = normalizeRecord({
    id: baseId,
    date: isoDate,
    start: normalizeTimeHHMM(rawStart, rawStartFormatted),
    end: normalizeTimeHHMM(rawEnd, rawEndFormatted),
    feed: sGame,
    name: sLeague,
    channel: sChannel,
    mediaId: String(rawMedia || "NA").trim(),
    assign: sAssign,
    status: "Pass",
    note: String(rawNote || "").trim(),
    isDeleted: false
  }, excelRow);

  if (!normItem) {
    stats.skippedInvalidCount++;
    return;
  }

  recordsOut.push(normItem);
  if (rowIssues.length > 0) {
    warningsOut.push({
      excelRow,
      id: normItem.id,
      date: normItem.date,
      time: `${normItem.start}-${normItem.end}`,
      channel: normItem.channel || "(ว่าง)",
      feed: normItem.feed || normItem.name,
      league: normItem.name,
      assign: normItem.assign,
      issues: rowIssues
    });
  }
}

export async function fetchAndValidateGoogleSheet() {
  const stats = {
    sourceMode: "",
    sourceLabel: "",
    sourceWarning: "",
    totalNonEmptyRows: 0,
    skippedUnassignedCount: 0,
    skippedInvalidCount: 0,
    broken1900Rows: 0,
    naErrorRows: 0
  };
  const recordsOut = [];
  const warningsOut = [];
  const seenIds = new Set();
  const errors = [];

  // 1) Primary: Direct XLSX export (CORS enabled: Access-Control-Allow-Origin: *, includes ALL hidden + visible rows)
  if (typeof XLSX !== "undefined") {
    const xlsxUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=xlsx`;
    try {
      const res = await fetch(xlsxUrl, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} จาก Google Sheets XLSX Export`);
      }
      const buf = await res.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array", cellDates: false });
      const ws = wb.Sheets["Event Schedule"] || wb.Sheets[wb.SheetNames[0]];
      if (!ws) {
        throw new Error("ไม่พบแท็บ 'Event Schedule' ในไฟล์ .xlsx");
      }
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
      for (let i = 2; i < rows.length; i++) {
        const row = rows[i] || [];
        validateAndCollectRow({
          excelRow: i + 1,
          rawDate: row[2],
          rawDateFormatted: "",
          rawStart: row[3],
          rawStartFormatted: "",
          rawEnd: row[4],
          rawEndFormatted: "",
          rawGame: row[5],
          rawLeague: row[6],
          rawChannel: row[7],
          rawMedia: row[8],
          rawNote: row[9],
          rawAssign: row[10],
          seenIds,
          stats,
          recordsOut,
          warningsOut
        });
      }
      if (recordsOut.length > 0) {
        stats.sourceMode = "live-xlsx";
        stats.sourceLabel = "Google Sheets (.xlsx ต้นฉบับครบทุกแถว รวมแถวที่ซ่อน)";
      }
    } catch (xlsxErr) {
      console.warn("Primary XLSX export fetch failed:", xlsxErr);
      errors.push(`XLSX Export: ${xlsxErr.message || xlsxErr}`);
    }
  } else {
    errors.push("ไม่พบไลบรารี SheetJS (XLSX) บนหน้าเว็บ");
  }

  // 2) Fallback: Google Visualization API (JSONP -> fetch) if XLSX failed
  if (recordsOut.length === 0) {
    const tq = encodeURIComponent("select C,D,E,F,G,H,I,J,K");
    const gvizUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?headers=1&sheet=Event%20Schedule&tq=${tq}`;
    let gvizData = null;

    try {
      gvizData = await fetchGvizJsonp(gvizUrl);
    } catch (jsonpErr) {
      errors.push(`GVIZ JSONP: ${jsonpErr.message || jsonpErr}`);
      try {
        const res = await fetch(`${gvizUrl}&tqx=out:json`, { cache: "no-store" });
        if (res.ok) {
          const txt = await res.text();
          if (txt.includes("{")) {
            gvizData = JSON.parse(txt.substring(txt.indexOf("{"), txt.lastIndexOf("}") + 1));
          }
        }
      } catch (fetchErr) {
        errors.push(`GVIZ Fetch: ${fetchErr.message || fetchErr}`);
      }
    }

    if (gvizData && gvizData.table && Array.isArray(gvizData.table.rows)) {
      gvizData.table.rows.forEach((r, idx) => {
        const c = r.c || [];
        validateAndCollectRow({
          excelRow: idx + 2,
          rawDate: c[0]?.v ?? "",
          rawDateFormatted: c[0]?.f ?? "",
          rawStart: c[1]?.v ?? "",
          rawStartFormatted: c[1]?.f ?? "",
          rawEnd: c[2]?.v ?? "",
          rawEndFormatted: c[2]?.f ?? "",
          rawGame: c[3]?.v ?? c[3]?.f ?? "",
          rawLeague: c[4]?.v ?? c[4]?.f ?? "",
          rawChannel: c[5]?.f ?? c[5]?.v ?? "",
          rawMedia: c[6]?.f ?? c[6]?.v ?? "",
          rawNote: c[7]?.v ?? "",
          rawAssign: c[8]?.v ?? c[8]?.f ?? "",
          seenIds,
          stats,
          recordsOut,
          warningsOut
        });
      });

      if (recordsOut.length > 0) {
        stats.sourceMode = "live-gviz";
        stats.sourceLabel = "Google Visualization API (เฉพาะแถวที่ไม่ถูกซ่อนในชีต)";
        stats.sourceWarning = "⚠️ โหลดผ่านโหมดสำรอง gviz ซึ่ง Google Sheets จะส่งมาเฉพาะแถวที่ไม่ได้กด Hide ไว้ แนะนำให้ตรวจสอบการเชื่อมต่อเพื่อดึงแบบ .xlsx เต็มรูปแบบ";
      }
    }
  }

  if (recordsOut.length === 0) {
    throw new Error("ไม่สามารถดึงข้อมูลจาก Google Sheets ได้ (" + errors.join(" | ") + ")");
  }

  const dates = recordsOut.map(r => r.date).filter(Boolean).sort();
  return {
    stats,
    records: recordsOut,
    warnings: warningsOut,
    minDate: dates[0] || "-",
    maxDate: dates[dates.length - 1] || "-"
  };
}

/* ===== 3. DIFF & SMART MERGE BUILDER ===== */
function buildExistingMaps() {
  const byId = new Map();
  const bySignature = new Map();
  const manualRecords = [];

  appState.allRecords.forEach(r => {
    byId.set(r.id, r);
    const sig = `${r.date}|${r.start}|${r.feed}`;
    if (!bySignature.has(sig)) bySignature.set(sig, r);
    if (!String(r.id).startsWith("xlsx_")) {
      manualRecords.push(r);
    }
  });

  return { byId, bySignature, manualRecords };
}

function computeDiffSummary(pulledRecords) {
  const { byId, bySignature, manualRecords } = buildExistingMaps();
  const pulledIds = new Set(pulledRecords.map(r => r.id));

  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let preservedCustomCount = 0;

  pulledRecords.forEach(rec => {
    const prev = byId.get(rec.id) || bySignature.get(`${rec.date}|${rec.start}|${rec.feed}`);
    if (!prev) {
      newCount++;
      return;
    }
    const changed =
      prev.date !== rec.date ||
      prev.start !== rec.start ||
      prev.end !== rec.end ||
      (prev.channel || "") !== (rec.channel || "") ||
      (prev.name || "") !== (rec.name || "") ||
      (prev.feed || "") !== (rec.feed || "") ||
      (prev.assign || "") !== (rec.assign || "");
    if (changed) updatedCount++;
    else unchangedCount++;

    if ((prev.status && prev.status !== "Pass") || (prev.note && prev.note.trim() !== "") || prev.isDeleted) {
      preservedCustomCount++;
    }
  });

  const staleXlsxDocs = appState.allRecords.filter(
    r => String(r.id).startsWith("xlsx_") && !pulledIds.has(r.id)
  );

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
  const { byId, bySignature, manualRecords } = buildExistingMaps();
  const pulledIds = new Set(pulledRecords.map(r => r.id));
  const nowIso = new Date().toISOString();

  const mergedSheetRecords = pulledRecords.map(rec => {
    const prev = byId.get(rec.id) || bySignature.get(`${rec.date}|${rec.start}|${rec.feed}`);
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

  const keptStale = removeStaleXlsx
    ? []
    : appState.allRecords.filter(r => String(r.id).startsWith("xlsx_") && !pulledIds.has(r.id));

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
  const removeStale = document.getElementById("spRemoveStaleChk")?.checked ?? false;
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
      deltaHint.textContent = `(จะเขียนทั้งหมด ${finalRecords.length.toLocaleString()} รายการ)`;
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
  const { stats, records, warnings, minDate, maxDate } = pullResult;

  document.getElementById("syncPrevSourceLabel").textContent =
    `แหล่งข้อมูล: ${stats.sourceLabel} • ช่วงวันที่ ${minDate} ถึง ${maxDate}`;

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
      ? `(พบ ${diff.staleXlsxDocs.length.toLocaleString()} รายการเก่าในระบบที่ไม่มีอยู่ในชีตชุดนี้)`
      : `(ไม่มีรายการเก่าค้าง)`;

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
        <td style="font-family:var(--mono); font-weight:700;">Row ${w.excelRow}</td>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(w.date)}</td>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(w.time)}</td>
        <td><strong>${escapeHtml(w.league)}</strong> — ${escapeHtml(w.feed)}</td>
        <td>${escapeHtml(w.assign)}</td>
        <td><span class="badge Issue">${escapeHtml(w.issues.join(", "))}</span></td>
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
  if (badge) {
    badge.classList.remove("empty");
    badge.textContent = "⏳ กำลังดึงและตรวจสอบไฟล์ .xlsx จาก Google Sheets...";
  }

  try {
    const pullResult = await fetchAndValidateGoogleSheet();
    const diff = computeDiffSummary(pullResult.records);
    pendingPreviewState = { pullResult, diff };

    renderSyncPreviewModalContent(pullResult, diff);

    // Default active tab: show warnings if any exist, otherwise sample preview
    switchSyncPreviewTab(pullResult.warnings.length > 0 ? "warnings" : "sample");

    const modal = document.getElementById("syncPreviewModal");
    if (modal) modal.classList.add("open");

    if (badge) {
      badge.textContent = `● ตรวจสอบชีตสำเร็จ พร้อมซิงก์ ${pullResult.records.length.toLocaleString()} รายการ`;
    }
  } catch (err) {
    console.error("Google Sheet sync check failed:", err);
    const msg = err.message || String(err);
    if (badge) {
      badge.textContent = "⚠️ ดึงข้อมูลจาก Google Sheet ไม่สำเร็จ";
    }
    showToast("❌ ดึงข้อมูลไม่สำเร็จ: " + msg, true);
  } finally {
    if (syncBtn) syncBtn.disabled = false;
  }
}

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

/* ===== 5. BATCH WRITE & DELETE TO FIRESTORE ===== */
export async function uploadRecordsToFirestore(recordsToUpload, staleDocsToDelete = [], progressCb = null) {
  if (!db) {
    return { ok: false, error: "ไม่ได้เชื่อมต่อไลบรารี Firebase Firestore" };
  }
  if (!appState.currentUser) {
    return { ok: false, error: "ยังไม่ได้เข้าสู่ระบบ Firebase Authentication กรุณาคลิกเข้าสู่ระบบก่อนซิงก์ขึ้นคลาวด์" };
  }

  const totalOps = recordsToUpload.length + staleDocsToDelete.length;
  if (totalOps === 0) {
    if (progressCb) progressCb(0, 0, "ไม่มีรายการเปลี่ยนแปลง ข้อมูลใน Firestore เป็นปัจจุบันแล้ว!");
    return { ok: true, error: "" };
  }

  appState.isSyncingBatch = true;
  let completedOps = 0;

  try {
    // 1. Delete stale docs if requested
    if (staleDocsToDelete.length > 0) {
      let delBatch = db.batch();
      let delOp = 0;
      for (let i = 0; i < staleDocsToDelete.length; i++) {
        const staleId = staleDocsToDelete[i].id;
        const docRef = db.collection("feeds").doc(staleId);
        delBatch.delete(docRef);
        appState.firestoreSnapshotMap.delete(staleId);
        delOp++;
        completedOps++;
        if (delOp >= 400) {
          await delBatch.commit();
          if (progressCb) progressCb(completedOps, totalOps, "กำลังลบรายการเก่าที่ไม่อยู่ในชีต...");
          delBatch = db.batch();
          delOp = 0;
        }
      }
      if (delOp > 0) {
        await delBatch.commit();
        if (progressCb) progressCb(completedOps, totalOps, "ลบรายการเก่าเสร็จสิ้น");
      }
    }

    // 2. Upsert changed/new normalized records in chunks of 400
    let batch = db.batch();
    let op = 0;
    for (let i = 0; i < recordsToUpload.length; i++) {
      const rec = recordsToUpload[i];
      const docId = String(rec.id || `xlsx_${i}_${rec.date}`).replace(/[^a-zA-Z0-9_-]/g, "_");
      const docRef = db.collection("feeds").doc(docId);
      const payload = sanitizeForFirestore({
        ...rec,
        id: docId,
        isDeleted: Boolean(rec.isDeleted),
        updatedBy: appState.currentUser.email || "web-sync"
      });
      batch.set(docRef, payload, { merge: true });
      appState.firestoreSnapshotMap.set(docId, payload);
      op++;
      completedOps++;

      if (op >= 400) {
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

    return { ok: true, error: "" };
  } catch (err) {
    console.error("Firestore batch upload error:", err);
    return { ok: false, error: formatFirebaseError(err) };
  } finally {
    appState.isSyncingBatch = false;
  }
}

export async function confirmSyncFromPreview() {
  if (!pendingPreviewState) return;
  const { pullResult, diff } = pendingPreviewState;
  const preserveCustom = document.getElementById("spPreserveStatusChk")?.checked ?? true;
  const removeStale = document.getElementById("spRemoveStaleChk")?.checked ?? false;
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
    const res = await uploadRecordsToFirestore(deltaToUpload, staleToDelete, (done, total, stageText) => {
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
      progFill.style.width = `${pct}%`;
      progText.textContent = total > 0
        ? `⏳ ${stageText} (${done.toLocaleString()} / ${total.toLocaleString()} • ${pct}%)`
        : `✅ ${stageText}`;
      if (badge) {
        badge.textContent = `⏳ กำลังซิงก์เข้า Firebase... (${pct}%)`;
      }
    });

    if (!res.ok) {
      progText.style.color = "var(--fix)";
      progText.textContent = `❌ อัปเดตในเครื่องแล้ว แต่เขียนลง Firestore ไม่สำเร็จ: ${res.error}`;
      confirmBtn.disabled = false;
      if (badge) {
        badge.textContent = `⚠️ อัปเดตเฉพาะในเครื่อง (${appState.records.length.toLocaleString()} รายการ) — ซิงก์ Cloud ติดปัญหา`;
      }
      showToast("⚠️ ซิงก์เข้า Firestore ไม่สำเร็จ: " + res.error, true);
      return;
    }

    progFill.style.width = "100%";
    progText.style.color = "var(--pass)";
    const writeSummary = `${deltaToUpload.length.toLocaleString()} เขียนเพิ่ม/แก้` +
      (staleToDelete.length > 0 ? `, ลบเก่า ${staleToDelete.length.toLocaleString()}` : "");
    progText.textContent = `✅ ซิงก์เข้า Firebase Firestore สำเร็จ! (${writeSummary} • รวมทั้งระบบ ${appState.records.length.toLocaleString()} รายการ)`;
    if (badge) {
      badge.textContent = `● ซิงก์เข้า Firebase สำเร็จ (${appState.records.length.toLocaleString()} รายการ • เขียนจริง ${deltaToUpload.length.toLocaleString()})`;
    }
    showToast(`✅ ซิงก์เข้า Firestore สำเร็จ! (เขียนเฉพาะส่วนต่าง ${deltaToUpload.length.toLocaleString()} รายการ)`);
    setTimeout(() => {
      closeSyncPreviewModal();
    }, 650);
  } else {
    progFill.style.width = "100%";
    progText.style.color = "var(--pass)";
    progText.textContent = `✅ บันทึกข้อมูลลงเบราว์เซอร์เครื่องนี้แล้ว (${finalRecords.length.toLocaleString()} รายการ)`;
    if (badge) {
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
    splitRecords();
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
