/* ===== IT EQUIPMENT HUB MODULE (/equipment/index.html) ===== */

import { auth, db, isLocalPreviewHost, formatFirebaseError, applyStoredTheme, toggleDarkTheme } from "./firebase-config.js";

const LS_ASSETS_KEY = "aisplay_it_equipment_v1";
const LS_LOGS_KEY = "aisplay_it_equipment_logs_v1";

const SAMPLE_ASSETS = [
  { id: "IT-001", assetId: "IT-001", name: "Kiloview E3 Dual-Channel Encoder", category: "Encoder / Decoder", brand: "Kiloview E3", serial: "KV-E3-2026001", location: "ห้อง MCR SC Tower Fl.6", qtyTotal: 1, qtyOut: 0, status: "Available", holder: "", dueDate: "", notes: "พร้อมอะแดปเตอร์ + สาย SDI 1 เส้น" },
  { id: "IT-002", assetId: "IT-002", name: "Blackmagic Micro Converter BiDirect", category: "Converter / Capture", brand: "Blackmagic 12G", serial: "BMD-12G-99210", location: "ตู้เก็บอุปกรณ์ A", qtyTotal: 4, qtyOut: 0, status: "Available", holder: "", dueDate: "", notes: "หัวแปลง SDI-HDMI" },
  { id: "IT-003", assetId: "IT-003", name: "MikroTik hEX S Gigabit Router", category: "Network / Router / Switch", brand: "MikroTik RB760iGS", serial: "MTK-760-44182", location: "ห้อง Stock IT", qtyTotal: 1, qtyOut: 1, status: "CheckedOut", holder: "Kamol K.", dueDate: "2026-11-23", notes: "ใช้สำรองงานออกกอง OB" },
  { id: "IT-004", assetId: "IT-004", name: "สาย SDI Belden 1694A (10m)", category: "Cable / Adapter / Power", brand: "Belden", serial: "CABLE-SDI-10M", location: "ตู้เก็บอุปกรณ์ B", qtyTotal: 20, qtyOut: 4, status: "PartialOut", holder: "Sippawit W. (4)", dueDate: "2026-11-28", notes: "สายสัญญาณออกกอง" }
];

let currentUser = null;
let assets = [];
let logs = [];
let editingAssetId = null;
let checkoutTargetId = null;
let checkoutActionType = "OUT";
let html5QrScanner = null;
let scannerMode = "search";

function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function getTodayISO() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

function setStorageBadge(mode) {
  const b = document.getElementById("storageStatusBadge");
  if (!b) return;
  if (mode === "cloud") {
    b.className = "sync-pill";
    b.textContent = "● ซิงก์ Firebase Cloud อัตโนมัติ";
  } else {
    b.className = "sync-pill local";
    b.textContent = "● บันทึกในเครื่อง (Local + Export Excel/JSON)";
  }
}

function normalizeAsset(a) {
  const qtyTotal = Math.max(1, parseInt(a.qtyTotal, 10) || 1);
  let qtyOut = Math.max(0, parseInt(a.qtyOut, 10) || 0);
  if (a.status === "CheckedOut" && qtyOut === 0) qtyOut = qtyTotal;
  if (qtyOut > qtyTotal) qtyOut = qtyTotal;
  let st = a.status || "Available";
  if (st !== "Maintenance" && st !== "Broken") {
    if (qtyOut <= 0) st = "Available";
    else if (qtyOut >= qtyTotal) st = "CheckedOut";
    else st = "PartialOut";
  }
  return {
    ...a,
    qtyTotal,
    qtyOut,
    status: st,
    dueDate: a.dueDate || ""
  };
}

function isAssetOverdue(a) {
  const today = getTodayISO();
  return (a.qtyOut > 0 || a.status === "CheckedOut" || a.status === "PartialOut") && a.dueDate && a.dueDate < today;
}

function loadLocalData() {
  try {
    const a = localStorage.getItem(LS_ASSETS_KEY);
    const l = localStorage.getItem(LS_LOGS_KEY);
    assets = (a ? JSON.parse(a) : SAMPLE_ASSETS.slice()).map(normalizeAsset);
    logs = l ? JSON.parse(l) : [];
  } catch (e) {
    assets = SAMPLE_ASSETS.slice().map(normalizeAsset);
    logs = [];
  }
}

function saveLocalData() {
  try {
    localStorage.setItem(LS_ASSETS_KEY, JSON.stringify(assets));
    localStorage.setItem(LS_LOGS_KEY, JSON.stringify(logs));
  } catch (e) {}
}

async function saveAssetToCloud(item) {
  if (!db || !currentUser) return;
  try {
    await db.collection("equipment").doc(item.id).set(item, { merge: true });
    setStorageBadge("cloud");
  } catch (e) {
    console.warn("Equipment cloud write warning:", formatFirebaseError(e));
    setStorageBadge("local");
  }
}

async function deleteAssetFromCloud(id) {
  if (!db || !currentUser) return;
  try {
    await db.collection("equipment").doc(id).delete();
  } catch (e) {
    console.warn("Equipment cloud delete warning:", formatFirebaseError(e));
  }
}

async function saveLogToCloud(logItem) {
  if (!db || !currentUser) return;
  try {
    await db.collection("equipment_logs").doc(logItem.id).set(logItem);
  } catch (e) {
    console.warn("Equipment log cloud write warning:", formatFirebaseError(e));
  }
}

function startCloudListeners() {
  if (!db) return;
  db.collection("equipment").onSnapshot(snap => {
    setStorageBadge("cloud");
    if (!snap.empty) {
      assets = snap.docs.map(d => normalizeAsset({ id: d.id, ...d.data() }));
      saveLocalData();
      renderAll();
    }
  }, () => { setStorageBadge("local"); });

  db.collection("equipment_logs").onSnapshot(snap => {
    if (!snap.empty) {
      logs = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));
      saveLocalData();
      renderLogs();
    }
  }, () => {});
}

function statusLabelThai(st) {
  if (st === "Available") return "พร้อมใช้งาน";
  if (st === "CheckedOut") return "ถูกเบิกทั้งหมด";
  if (st === "PartialOut") return "เบิกออกบางส่วน";
  if (st === "Maintenance") return "ส่งซ่อม";
  if (st === "Broken") return "ชำรุด";
  return st || "พร้อมใช้งาน";
}

function refreshFilterDropdowns() {
  const catSel = document.getElementById("filterCategory");
  const locSel = document.getElementById("filterLocation");
  const prevCat = catSel.value;
  const prevLoc = locSel.value;
  const cats = [...new Set(assets.map(x => x.category).filter(Boolean))].sort();
  const locs = [...new Set(assets.map(x => x.location).filter(Boolean))].sort();
  catSel.innerHTML = `<option value="">ทุกหมวดหมู่ (${cats.length})</option>` +
    cats.map(c => `<option value="${escapeHtml(c)}" ${c === prevCat ? "selected" : ""}>${escapeHtml(c)}</option>`).join("");
  locSel.innerHTML = `<option value="">ทุกสถานที่เก็บ (${locs.length})</option>` +
    locs.map(l => `<option value="${escapeHtml(l)}" ${l === prevLoc ? "selected" : ""}>${escapeHtml(l)}</option>`).join("");
}

function renderOverdueBanner() {
  const overdueItems = assets.filter(isAssetOverdue);
  const banner = document.getElementById("overdueBanner");
  if (!overdueItems.length) {
    banner.classList.add("hidden");
    return;
  }
  banner.classList.remove("hidden");
  document.getElementById("overdueBannerTitle").textContent = `⏰ แจ้งเตือนอุปกรณ์เกินกำหนดคืน (${overdueItems.length} รายการ)`;
  document.getElementById("overdueBannerList").textContent = overdueItems
    .map(a => `${a.assetId} ${a.name} (ผู้เบิก: ${a.holder || "-"} • กำหนดคืน: ${a.dueDate})`)
    .join(" | ");
}

function renderInventory() {
  renderOverdueBanner();
  const q = (document.getElementById("searchAssetBox").value || "").trim().toLowerCase();
  const fCat = document.getElementById("filterCategory").value;
  const fLoc = document.getElementById("filterLocation").value;
  const fSt = document.getElementById("filterStatus").value;

  const total = assets.length;
  const totalUnits = assets.reduce((s, a) => s + (a.qtyTotal || 1), 0);
  const outUnits = assets.reduce((s, a) => s + (a.qtyOut || 0), 0);
  const availUnits = Math.max(0, totalUnits - outUnits);

  const availCount = assets.filter(a => a.status === "Available" || a.status === "PartialOut").length;
  const outCount = assets.filter(a => a.qtyOut > 0 || a.status === "CheckedOut" || a.status === "PartialOut").length;
  const overdueCount = assets.filter(isAssetOverdue).length;
  const issueCount = assets.filter(a => a.status === "Maintenance" || a.status === "Broken").length;

  document.getElementById("kpiTotal").textContent = total.toLocaleString();
  document.getElementById("kpiTotalUnitsMeta").textContent = `รวมทั้งหมด ${totalUnits.toLocaleString()} ชิ้น`;
  document.getElementById("kpiAvailable").textContent = availCount.toLocaleString();
  document.getElementById("kpiAvailUnitsMeta").textContent = `พร้อมเบิก ${availUnits.toLocaleString()} ชิ้น`;
  document.getElementById("kpiCheckedOut").textContent = outCount.toLocaleString();
  document.getElementById("kpiOutUnitsMeta").textContent = `ถูกเบิก ${outUnits.toLocaleString()} ชิ้น`;
  document.getElementById("kpiMaintenance").textContent = (overdueCount + issueCount).toLocaleString();
  document.getElementById("kpiOverdueMeta").textContent = `เกินกำหนดคืน ${overdueCount} • ซ่อม/ชำรุด ${issueCount}`;
  document.getElementById("totalAssetChip").textContent = `${total.toLocaleString()} รายการ (${totalUnits.toLocaleString()} ชิ้น)`;

  const list = assets.filter(a => {
    if (fCat && a.category !== fCat) return false;
    if (fLoc && a.location !== fLoc) return false;
    if (fSt === "Overdue") {
      if (!isAssetOverdue(a)) return false;
    } else if (fSt && a.status !== fSt) {
      return false;
    }
    if (q) {
      const hay = `${a.assetId} ${a.name} ${a.brand} ${a.category} ${a.serial} ${a.location} ${a.holder} ${a.notes}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  document.getElementById("filteredCountLabel").textContent = `แสดง ${list.length.toLocaleString()} / ${total.toLocaleString()} รายการ`;
  const tbody = document.getElementById("inventoryTableBody");

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:28px; color:var(--ink-soft);">ไม่พบรายการอุปกรณ์ตามเงื่อนไขที่ค้นหา</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(a => {
    const st = a.status || "Available";
    const availQ = Math.max(0, a.qtyTotal - a.qtyOut);
    const overdue = isAssetOverdue(a);
    const canOut = availQ > 0 && st !== "Maintenance" && st !== "Broken";
    const canIn = a.qtyOut > 0;

    return `
      <tr class="${overdue ? "row-overdue" : ""}">
        <td style="font-family:var(--mono); font-weight:700; white-space:nowrap;">${escapeHtml(a.assetId || a.id)}</td>
        <td>
          <div style="font-weight:700; color:var(--ink);">${escapeHtml(a.name)}</div>
          ${a.brand ? `<div style="font-size:11.5px; color:var(--ink-soft);">${escapeHtml(a.brand)}</div>` : ""}
        </td>
        <td>${escapeHtml(a.category || "-")}</td>
        <td><span class="sn-pill">${escapeHtml(a.serial || "-")}</span></td>
        <td><span class="qty-pill">${availQ} / ${a.qtyTotal} ชิ้น</span></td>
        <td><span class="loc-pill">${escapeHtml(a.location || "-")}</span></td>
        <td>
          <span class="badge ${st}">${statusLabelThai(st)}</span>
          ${overdue ? `<div style="margin-top:3px;"><span class="badge Overdue">⏰ เกินกำหนด</span></div>` : ""}
        </td>
        <td>
          <div style="font-weight:600;">${escapeHtml(a.holder || "—")}</div>
          ${a.dueDate && a.qtyOut > 0 ? `<div style="font-size:11px; font-family:var(--mono); color:${overdue ? "var(--fix)" : "var(--ink-soft)"};">คืน: ${escapeHtml(a.dueDate)}</div>` : ""}
        </td>
        <td style="white-space:nowrap; text-align:right;">
          <div style="display:inline-flex; gap:4px; align-items:center;">
            ${canOut ? `<button type="button" class="btn sm warn btn-checkout" data-id="${escapeHtml(a.id)}">📤 เบิก</button>` : ""}
            ${canIn ? `<button type="button" class="btn sm success btn-checkin" data-id="${escapeHtml(a.id)}">↩ คืน</button>` : ""}
            <button type="button" class="btn sm ghost btn-qr" data-id="${escapeHtml(a.id)}" title="พิมพ์ป้าย QR">🏷️</button>
            <button type="button" class="btn sm ghost btn-edit" data-id="${escapeHtml(a.id)}" title="แก้ไข">✏️</button>
            <button type="button" class="btn sm ghost btn-del" data-id="${escapeHtml(a.id)}" title="ลบ">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll(".btn-checkout").forEach(b => b.addEventListener("click", () => openCheckoutModal(b.dataset.id, "OUT")));
  tbody.querySelectorAll(".btn-checkin").forEach(b => b.addEventListener("click", () => openCheckoutModal(b.dataset.id, "IN")));
  tbody.querySelectorAll(".btn-qr").forEach(b => b.addEventListener("click", () => openQrPrintModal([b.dataset.id])));
  tbody.querySelectorAll(".btn-edit").forEach(b => b.addEventListener("click", () => openAssetModal(b.dataset.id)));
  tbody.querySelectorAll(".btn-del").forEach(b => b.addEventListener("click", () => removeAsset(b.dataset.id)));
}

function renderLogs() {
  const q = (document.getElementById("searchLogBox").value || "").trim().toLowerCase();
  const list = logs.filter(l => {
    if (!q) return true;
    return `${l.timestamp} ${l.assetId} ${l.itemName} ${l.serial} ${l.requester} ${l.purpose} ${l.action}`.toLowerCase().includes(q);
  });
  const tbody = document.getElementById("logsTableBody");
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:28px; color:var(--ink-soft);">ยังไม่มีประวัติการเบิก–คืน</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(l => `
    <tr>
      <td style="font-family:var(--mono); font-size:12px; white-space:nowrap;">${escapeHtml((l.timestamp || "").replace("T", " ").slice(0, 16))}</td>
      <td><span class="badge ${l.action === "OUT" ? "CheckedOut" : "Available"}">${l.action === "OUT" ? "📤 เบิกออก" : "↩ รับคืน"}</span></td>
      <td style="font-family:var(--mono); font-weight:700;">${escapeHtml(l.assetId)}</td>
      <td style="font-weight:600;">${escapeHtml(l.itemName)}</td>
      <td><span class="sn-pill">${escapeHtml(l.serial || "-")}</span></td>
      <td style="text-align:center; font-family:var(--mono); font-weight:700;">${l.qty || 1}</td>
      <td style="font-weight:700;">${escapeHtml(l.requester)}</td>
      <td>${escapeHtml(l.purpose || "-")}</td>
      <td style="font-family:var(--mono); font-size:12px;">${escapeHtml(l.dueDate || "—")}</td>
      <td style="font-size:12px;">${escapeHtml(l.condition || "ปกติ")}</td>
    </tr>
  `).join("");
}

function renderAll() {
  refreshFilterDropdowns();
  renderInventory();
  renderLogs();
}

function openAssetModal(editId = null) {
  editingAssetId = editId;
  const item = editId ? assets.find(a => a.id === editId) : null;
  document.getElementById("assetModalTitle").textContent = item ? `✏️ แก้ไขอุปกรณ์ (${item.assetId})` : "+ เพิ่มอุปกรณ์ไอทีใหม่";
  document.getElementById("f_assetId").value = item ? item.assetId : "";
  document.getElementById("f_name").value = item ? item.name : "";
  document.getElementById("f_category").value = item ? item.category : "";
  document.getElementById("f_brand").value = item ? item.brand : "";
  document.getElementById("f_serial").value = item ? item.serial : "";
  document.getElementById("f_qtyTotal").value = item ? (item.qtyTotal || 1) : 1;
  document.getElementById("f_location").value = item ? item.location : "";
  document.getElementById("f_status").value = item ? (item.status === "PartialOut" ? "CheckedOut" : (item.status || "Available")) : "Available";
  document.getElementById("f_holder").value = item ? (item.holder || "") : "";
  document.getElementById("f_notes").value = item ? (item.notes || "") : "";
  document.getElementById("assetModal").classList.add("open");
}

function closeAssetModal() {
  document.getElementById("assetModal").classList.remove("open");
  editingAssetId = null;
}

async function saveAssetForm() {
  const name = document.getElementById("f_name").value.trim();
  if (!name) { showToast("⚠️ กรุณากรอกชื่ออุปกรณ์"); return; }
  const nextNum = String(assets.length + 1).padStart(3, "0");
  const rawId = document.getElementById("f_assetId").value.trim() || `IT-${nextNum}`;
  const existing = editingAssetId ? assets.find(a => a.id === editingAssetId) : null;
  const docId = editingAssetId || rawId.replace(/[^a-zA-Z0-9_-]/g, "_") + "_" + Date.now().toString().slice(-4);
  const qtyTotal = Math.max(1, parseInt(document.getElementById("f_qtyTotal").value, 10) || 1);
  const fSt = document.getElementById("f_status").value || "Available";
  let qtyOut = existing ? (existing.qtyOut || 0) : 0;
  if (fSt === "Available") qtyOut = 0;
  else if (fSt === "CheckedOut" && qtyOut === 0) qtyOut = qtyTotal;

  const payload = normalizeAsset({
    id: docId,
    assetId: rawId,
    name,
    category: document.getElementById("f_category").value.trim() || "Other IT",
    brand: document.getElementById("f_brand").value.trim(),
    serial: document.getElementById("f_serial").value.trim(),
    qtyTotal,
    qtyOut,
    location: document.getElementById("f_location").value.trim() || "ห้อง Stock IT",
    status: fSt,
    holder: document.getElementById("f_holder").value.trim(),
    dueDate: existing ? (existing.dueDate || "") : "",
    notes: document.getElementById("f_notes").value.trim(),
    updatedAt: new Date().toISOString()
  });

  if (editingAssetId) {
    const idx = assets.findIndex(a => a.id === editingAssetId);
    if (idx !== -1) assets[idx] = payload;
  } else {
    assets.unshift(payload);
  }
  saveLocalData();
  renderAll();
  closeAssetModal();
  await saveAssetToCloud(payload);
  showToast(`✅ บันทึกอุปกรณ์ "${name}" เรียบร้อย`);
}

async function removeAsset(id) {
  const item = assets.find(a => a.id === id);
  if (!item) return;
  assets = assets.filter(a => a.id !== id);
  saveLocalData();
  renderAll();
  await deleteAssetFromCloud(id);
  showToast(`🗑️ ลบอุปกรณ์ "${item.name}" แล้ว`);
}

function openCheckoutModal(id, actionType) {
  const item = assets.find(a => a.id === id);
  if (!item) return;
  checkoutTargetId = id;
  checkoutActionType = actionType;
  const availQ = Math.max(0, item.qtyTotal - item.qtyOut);
  const maxQ = actionType === "OUT" ? availQ : item.qtyOut;

  document.getElementById("checkoutModalTitle").textContent = actionType === "OUT" ? "📤 บันทึกการเบิกอุปกรณ์" : "↩ บันทึกการรับคืนอุปกรณ์";
  document.getElementById("checkoutAssetSummary").innerHTML =
    `<strong>${escapeHtml(item.assetId)} — ${escapeHtml(item.name)}</strong><br>S/N: <code>${escapeHtml(item.serial || "-")}</code> • คงเหลือ: <strong>${availQ}/${item.qtyTotal} ชิ้น</strong> • ที่เก็บ: ${escapeHtml(item.location || "-")}`;
  document.getElementById("c_requester").value = actionType === "IN" ? (item.holder || "") : "";
  const qtyEl = document.getElementById("c_qty");
  qtyEl.max = Math.max(1, maxQ);
  qtyEl.value = 1;
  document.getElementById("c_purpose").value = "";
  document.getElementById("c_dueDate").value = "";
  document.getElementById("c_condition").value = "ปกติ (Good)";
  document.getElementById("checkoutModal").classList.add("open");
}

function closeCheckoutModal() {
  document.getElementById("checkoutModal").classList.remove("open");
  checkoutTargetId = null;
}

async function confirmCheckout() {
  const item = assets.find(a => a.id === checkoutTargetId);
  if (!item) return;
  const requester = document.getElementById("c_requester").value.trim();
  if (!requester) { showToast("⚠️ กรุณาระบุชื่อผู้เบิกหรือผู้คืน"); return; }

  const qtyReq = Math.max(1, parseInt(document.getElementById("c_qty").value, 10) || 1);
  const availQ = Math.max(0, item.qtyTotal - item.qtyOut);
  const purpose = document.getElementById("c_purpose").value.trim();
  const dueDate = document.getElementById("c_dueDate").value;
  const condition = document.getElementById("c_condition").value;

  let actualQty = qtyReq;
  if (checkoutActionType === "OUT") {
    actualQty = Math.min(qtyReq, Math.max(1, availQ));
    item.qtyOut = Math.min(item.qtyTotal, (item.qtyOut || 0) + actualQty);
    item.holder = item.qtyTotal > 1 ? `${requester} (${item.qtyOut})` : requester;
    if (dueDate) item.dueDate = dueDate;
    item.status = item.qtyOut >= item.qtyTotal ? "CheckedOut" : "PartialOut";
  } else {
    actualQty = Math.min(qtyReq, Math.max(1, item.qtyOut));
    item.qtyOut = Math.max(0, (item.qtyOut || 0) - actualQty);
    if (condition === "ชำรุด (Damaged)") {
      item.status = "Broken";
    } else if (item.qtyOut === 0) {
      item.status = "Available";
      item.holder = "";
      item.dueDate = "";
    } else {
      item.status = "PartialOut";
    }
  }
  item.updatedAt = new Date().toISOString();

  const logEntry = {
    id: `log_${Date.now()}`,
    timestamp: new Date().toISOString(),
    action: checkoutActionType,
    assetId: item.assetId,
    itemName: item.name,
    serial: item.serial || "",
    qty: actualQty,
    requester,
    purpose,
    dueDate,
    condition
  };
  logs.unshift(logEntry);
  saveLocalData();
  renderAll();
  closeCheckoutModal();
  await saveAssetToCloud(item);
  await saveLogToCloud(logEntry);
  showToast(checkoutActionType === "OUT" ? `📤 บันทึกเบิก "${item.name}" (${actualQty} ชิ้น) ให้ ${requester} แล้ว` : `↩ รับคืน "${item.name}" (${actualQty} ชิ้น) เรียบร้อย`);
}

function openQrPrintModal(targetIds = null) {
  const list = targetIds ? assets.filter(a => targetIds.includes(a.id)) : assets;
  const grid = document.getElementById("qrLabelGrid");
  if (!list.length) { showToast("⚠️ ไม่มีรายการอุปกรณ์สำหรับพิมพ์ป้าย QR"); return; }

  const baseUrl = location.href.split("?")[0];
  grid.innerHTML = list.map((a, idx) => `
    <div class="qr-sticker-card">
      <div class="qr-code-box" id="qrCanvas_${idx}"></div>
      <div class="qr-sticker-info">
        <div style="font-family:var(--mono); font-size:12px; font-weight:800; color:#2563EB;">${escapeHtml(a.assetId)}</div>
        <div style="font-size:12px; font-weight:700; line-height:1.25; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(a.name)}</div>
        <div style="font-family:var(--mono); font-size:10.5px; color:#475569;">S/N: ${escapeHtml(a.serial || "-")}</div>
        <div style="font-size:10px; color:#64748B;">📍 ${escapeHtml(a.location || "-")}</div>
      </div>
    </div>
  `).join("");

  document.getElementById("qrPrintModal").classList.add("open");

  if (typeof QRCode !== "undefined") {
    list.forEach((a, idx) => {
      const box = document.getElementById(`qrCanvas_${idx}`);
      if (!box) return;
      const qrText = baseUrl.startsWith("http")
        ? `${baseUrl}?asset=${encodeURIComponent(a.assetId)}`
        : (a.serial || a.assetId);
      new QRCode(box, {
        text: qrText,
        width: 72,
        height: 72,
        colorDark: "#0F172A",
        colorLight: "#FFFFFF",
        correctLevel: QRCode.CorrectLevel.M
      });
    });
  }
}

async function stopCameraScanner() {
  if (html5QrScanner) {
    try { await html5QrScanner.stop(); } catch (e) {}
    try { await html5QrScanner.clear(); } catch (e) {}
    html5QrScanner = null;
  }
}

async function openCameraScanner(mode = "search") {
  scannerMode = mode;
  document.getElementById("scannerModal").classList.add("open");
  document.getElementById("scannerSubText").textContent = mode === "fillSerial"
    ? "ส่องกล้องที่บาร์โค้ด Serial Number เพื่อกรอกลงในช่องอัตโนมัติ"
    : "ส่องกล้องไปที่บาร์โค้ด S/N หรือสติกเกอร์ QR Code เพื่อค้นหาและเบิก–คืน";

  if (typeof Html5Qrcode === "undefined") {
    showToast("⚠️ ไม่พบไลบรารีกล้องสแกนในเบราว์เซอร์นี้");
    return;
  }
  await stopCameraScanner();
  try {
    html5QrScanner = new Html5Qrcode("qrReaderBox");
    await html5QrScanner.start(
      { facingMode: "environment" },
      { fps: 10, qrbox: { width: 240, height: 150 } },
      async decodedText => {
        await stopCameraScanner();
        document.getElementById("scannerModal").classList.remove("open");
        handleScannedCode(decodedText);
      },
      () => {}
    );
  } catch (err) {
    showToast("⚠️ ไม่สามารถเปิดกล้องได้ (กรุณาอนุญาตสิทธิ์กล้องบน HTTPS)");
  }
}

function handleScannedCode(rawText) {
  let code = String(rawText || "").trim();
  if (code.includes("?asset=")) {
    try {
      const u = new URL(code);
      code = u.searchParams.get("asset") || code;
    } catch (e) {}
  }
  if (scannerMode === "fillSerial") {
    document.getElementById("f_serial").value = code;
    showToast(`📷 อ่าน Serial: ${code} เรียบร้อย`);
    return;
  }
  document.getElementById("searchAssetBox").value = code;
  renderInventory();
  const matched = assets.find(a =>
    (a.assetId && a.assetId.toLowerCase() === code.toLowerCase()) ||
    (a.serial && a.serial.toLowerCase() === code.toLowerCase())
  );
  if (matched) {
    showToast(`🎯 พบอุปกรณ์: ${matched.assetId} — ${matched.name}`);
    const action = matched.qtyOut > 0 && matched.qtyOut >= matched.qtyTotal ? "IN" : "OUT";
    openCheckoutModal(matched.id, action);
  } else {
    showToast(`🔍 ค้นหาคำว่า "${code}" ในทะเบียนแล้ว`);
  }
}

function copyOverdueLineAlert() {
  const overdueItems = assets.filter(isAssetOverdue);
  if (!overdueItems.length) return;
  const lines = overdueItems.map((a, i) =>
    `${i + 1}. ${a.assetId} ${a.name} (${a.qtyOut} ชิ้น) — ผู้เบิก: ${a.holder || "-"} (กำหนดคืน ${a.dueDate})`
  );
  const msg = `⏰ แจ้งเตือนอุปกรณ์ IT เกินกำหนดคืน (${getTodayISO()})\n` + lines.join("\n");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(msg).catch(() => {});
  }
  showToast("📋 คัดลอกข้อความแจ้งเตือนส่ง LINE เรียบร้อย!");
}

function exportExcel() {
  if (typeof XLSX === "undefined") { showToast("ไม่พบไลบรารี Excel"); return; }
  const wb = XLSX.utils.book_new();
  const invRows = assets.map(a => ({
    "Asset ID": a.assetId, "Item Name": a.name, "Category": a.category,
    "Brand / Model": a.brand, "Serial Number (S/N)": a.serial,
    "Total Qty": a.qtyTotal, "Checked Out Qty": a.qtyOut, "Available Qty": Math.max(0, a.qtyTotal - a.qtyOut),
    "Location": a.location, "Status": statusLabelThai(a.status),
    "Current Holder": a.holder, "Due Date": a.dueDate || "", "Notes": a.notes
  }));
  const logRows = logs.map(l => ({
    "Timestamp": l.timestamp, "Action": l.action === "OUT" ? "Check-Out" : "Check-In",
    "Asset ID": l.assetId, "Item Name": l.itemName, "Serial Number": l.serial,
    "Qty": l.qty || 1, "Requester": l.requester, "Purpose / Job": l.purpose, "Due Date": l.dueDate, "Condition": l.condition
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invRows), "Inventory");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(logRows), "Checkout Log");
  XLSX.writeFile(wb, `IT_Equipment_Inventory_${getTodayISO()}.xlsx`);
  showToast("⬇ ดาวน์โหลดไฟล์ Excel เรียบร้อย");
}

function exportJsonBackup() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), assets, logs }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `it_equipment_backup_${getTodayISO()}.json`;
  a.click();
  showToast("💾 สำรองไฟล์ JSON เรียบร้อย");
}

window.addEventListener("DOMContentLoaded", () => {
  applyStoredTheme();
  loadLocalData();
  renderAll();

  const urlAsset = new URLSearchParams(location.search).get("asset");
  if (urlAsset) {
    document.getElementById("searchAssetBox").value = urlAsset;
    renderInventory();
  }

  const loginGate = document.getElementById("loginGate");
  const appRoot = document.getElementById("appRoot");
  const userEmailChip = document.getElementById("userEmailChip");

  if (auth) {
    auth.onAuthStateChanged(user => {
      currentUser = user;
      if (user) {
        loginGate.classList.add("hidden");
        appRoot.classList.remove("app-hidden");
        userEmailChip.textContent = user.email;
        startCloudListeners();
      } else {
        if (isLocalPreviewHost()) {
          loginGate.classList.add("hidden");
          appRoot.classList.remove("app-hidden");
          userEmailChip.textContent = "Preview Mode";
          setStorageBadge("local");
        } else {
          loginGate.classList.remove("hidden");
          appRoot.classList.add("app-hidden");
        }
      }
    });
  } else {
    setStorageBadge("local");
  }

  document.getElementById("loginBtn").addEventListener("click", async () => {
    const email = document.getElementById("loginEmail").value.trim();
    const pw = document.getElementById("loginPassword").value;
    const errEl = document.getElementById("loginError");
    errEl.style.display = "none";
    if (!email || !pw) {
      errEl.textContent = "กรุณากรอกอีเมลและรหัสผ่าน";
      errEl.style.display = "block";
      return;
    }
    try {
      await auth.signInWithEmailAndPassword(email, pw);
    } catch (e) {
      errEl.textContent = "อีเมลหรือรหัสผ่านไม่ถูกต้อง: " + formatFirebaseError(e);
      errEl.style.display = "block";
    }
  });
  document.getElementById("loginPassword").addEventListener("keydown", e => {
    if (e.key === "Enter") document.getElementById("loginBtn").click();
  });
  document.getElementById("logoutBtn").addEventListener("click", async () => {
    if (auth && currentUser) await auth.signOut();
    loginGate.classList.remove("hidden");
    appRoot.classList.add("app-hidden");
  });

  const titles = {
    inventory: "📦 ทะเบียนอุปกรณ์ไอที (IT Equipment Inventory)",
    logs: "🔄 ประวัติการเบิก–คืนอุปกรณ์ (Checkout & Return Logs)"
  };
  document.querySelectorAll(".side-tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const v = btn.dataset.view;
      document.querySelectorAll(".side-tab-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".view").forEach(sec => sec.classList.toggle("active", sec.id === `view-${v}`));
      document.getElementById("currentViewTitle").textContent = titles[v] || titles.inventory;
    });
  });

  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    toggleDarkTheme();
  });

  ["searchAssetBox", "filterCategory", "filterLocation", "filterStatus"].forEach(id => {
    document.getElementById(id).addEventListener("input", renderInventory);
    document.getElementById(id).addEventListener("change", renderInventory);
  });
  document.getElementById("clearFilterBtn").addEventListener("click", () => {
    document.getElementById("searchAssetBox").value = "";
    document.getElementById("filterCategory").value = "";
    document.getElementById("filterLocation").value = "";
    document.getElementById("filterStatus").value = "";
    renderInventory();
  });
  document.getElementById("searchLogBox").addEventListener("input", renderLogs);

  document.getElementById("openAddAssetBtn").addEventListener("click", () => openAssetModal(null));
  document.getElementById("closeAssetModalBtn").addEventListener("click", closeAssetModal);
  document.getElementById("cancelAssetModalBtn").addEventListener("click", closeAssetModal);
  document.getElementById("saveAssetBtn").addEventListener("click", saveAssetForm);

  document.getElementById("closeCheckoutModalBtn").addEventListener("click", closeCheckoutModal);
  document.getElementById("cancelCheckoutBtn").addEventListener("click", closeCheckoutModal);
  document.getElementById("confirmCheckoutBtn").addEventListener("click", confirmCheckout);

  document.getElementById("openScannerSearchBtn").addEventListener("click", () => openCameraScanner("search"));
  document.getElementById("scanSerialFieldBtn").addEventListener("click", () => openCameraScanner("fillSerial"));
  document.getElementById("closeScannerBtn").addEventListener("click", async () => {
    await stopCameraScanner();
    document.getElementById("scannerModal").classList.remove("open");
  });

  document.getElementById("printAllQrBtn").addEventListener("click", () => openQrPrintModal(null));
  document.getElementById("closeQrPrintBtn").addEventListener("click", () => document.getElementById("qrPrintModal").classList.remove("open"));
  document.getElementById("doPrintQrBtn").addEventListener("click", () => window.print());

  document.getElementById("copyOverdueLineBtn").addEventListener("click", copyOverdueLineAlert);
  document.getElementById("exportExcelBtn").addEventListener("click", exportExcel);
  document.getElementById("exportJsonBtn").addEventListener("click", exportJsonBackup);
  document.getElementById("importJsonInput").addEventListener("change", e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (Array.isArray(parsed.assets)) assets = parsed.assets.map(normalizeAsset);
        if (Array.isArray(parsed.logs)) logs = parsed.logs;
        saveLocalData();
        renderAll();
        for (const a of assets) await saveAssetToCloud(a);
        showToast(`📂 กู้คืนข้อมูล ${assets.length} รายการเรียบร้อย`);
      } catch (err) {
        showToast("⚠️ ไฟล์ JSON ไม่ถูกต้อง");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  });

  const bulkModal = document.getElementById("bulkModal");
  document.getElementById("openBulkImportBtn").addEventListener("click", () => bulkModal.classList.add("open"));
  document.getElementById("closeBulkModalBtn").addEventListener("click", () => bulkModal.classList.remove("open"));
  document.getElementById("cancelBulkBtn").addEventListener("click", () => bulkModal.classList.remove("open"));
  document.getElementById("confirmBulkBtn").addEventListener("click", async () => {
    const raw = document.getElementById("bulkPasteArea").value.trim();
    if (!raw) { bulkModal.classList.remove("open"); return; }
    const lines = raw.split(/\r?\n/).filter(l => l.trim());
    let added = 0;
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split("\t").map(s => s.trim());
      if (cols.length < 2) continue;
      if (cols[0].toLowerCase() === "asset id" || cols[1].toLowerCase() === "item name") continue;
      const assetId = cols[0] || `IT-${String(assets.length + 1).padStart(3, "0")}`;
      const item = normalizeAsset({
        id: assetId.replace(/[^a-zA-Z0-9_-]/g, "_") + "_" + Date.now().toString().slice(-4) + "_" + i,
        assetId,
        name: cols[1] || "Unnamed Item",
        category: cols[2] || "Other IT",
        brand: cols[3] || "",
        serial: cols[4] || "",
        location: cols[5] || "ห้อง Stock IT",
        qtyTotal: parseInt(cols[6], 10) || 1,
        qtyOut: 0,
        status: "Available",
        holder: "",
        dueDate: "",
        notes: cols[7] || "",
        updatedAt: new Date().toISOString()
      });
      assets.unshift(item);
      await saveAssetToCloud(item);
      added++;
    }
    saveLocalData();
    renderAll();
    bulkModal.classList.remove("open");
    document.getElementById("bulkPasteArea").value = "";
    showToast(`✅ นำเข้าอุปกรณ์สำเร็จ ${added} รายการ`);
  });
});
