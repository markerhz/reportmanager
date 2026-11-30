/* ===== APPLICATION STATE, CONSTANTS & UNIVERSAL NORMALIZATION ===== */

import { EMBEDDED_FEEDS, EMBEDDED_CHANNEL_LOOKUP } from "./embedded-feeds.js";

export const ENGINEERS = [
  "Kamol K.", "Tananchai T.", "Sippawit W.", "Chirayut S.", "Taskeen J.",
  "Apisit S.", "Kittipat Y.", "Nontanan S.", "Wuttikorn K.", "Pratya P."
];

export const KNOWN_ASSIGNEES = new Set([...ENGINEERS, "NOC VSS."]);

export const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
export const DAYS_TH = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"];

export const MONTH_NAME_MAP = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  "ม.ค.": 1, "ก.พ.": 2, "มี.ค.": 3, "เม.ย.": 4, "พ.ค.": 5, "มิ.ย.": 6,
  "ก.ค.": 7, "ส.ค.": 8, "ก.ย.": 9, "ต.ค.": 10, "พ.ย.": 11, "ธ.ค.": 12
};

export const LS_CACHE_KEY = "reportmanager_xlsx_1zqM_v7";
export const LS_CLEARED_KEY = "reportmanager_db_cleared";

export const appState = {
  currentUser: null,
  isGuestMode: false,
  isSyncingBatch: false,
  unsubscribeSnapshot: null,
  firestoreSnapshotMap: new Map(),

  allRecords: [],
  records: [],
  trashRecords: [],
  editingId: null,

  entryPage: 1,
  entryPageSize: 100,

  selectedPeriod: "week",
  weekAnchor: null,
  weekAnchorAutoSet: false,

  selectedMonth: "WEEK",
  selectedMonthValue: "2026-10",
  wkWeekAnchor: null,
  wkSportGroupBy: "channel",

  reportPeriod: "week",
  reportWeekAnchor: null,
  reportWeekAnchorAutoSet: false,

  charts: {
    byDate: null,
    byChannel: null,
    workloadMonthly: null,
    workloadTrend: null
  }
};

export function hasEngineer(assignStr, eng) {
  if (!assignStr || !eng) return false;
  return String(assignStr)
    .split(",")
    .some(part => part.trim() === eng);
}

export function showToast(text, isError = false) {
  const el = document.getElementById("toastMsg");
  if (!el) return;
  el.textContent = text;
  el.style.borderLeftColor = isError ? "var(--fix)" : "var(--led)";
  el.style.display = "block";
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.style.display = "none";
  }, isError ? 5500 : 3800);
}

export function pad(n) {
  return String(n).padStart(2, "0");
}

export function toISO(d) {
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

/**
 * Converts Excel Serial Numbers, gviz Date(...), ISO YYYY-MM-DD,
 * DD-MMM-YYYY (EN/TH), and DD/MM/YYYY into canonical YYYY-MM-DD.
 * Automatically rejects Excel 1900 garbage serials (< 100) and #N/A.
 */
export function normalizeDateISO(val, fVal) {
  const candidates = [val, fVal];
  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i];
    if (raw === null || raw === undefined || raw === "") continue;

    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      const y = raw.getUTCFullYear();
      if (y < 1970) continue;
      return `${y}-${pad(raw.getUTCMonth() + 1)}-${pad(raw.getUTCDate())}`;
    }

    // 1. Excel Serial Date Number (e.g. 46249 -> 2026-08-15)
    if (typeof raw === "number" || (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()))) {
      const serial = Number(raw);
      if (!Number.isFinite(serial)) continue;
      // Serial < 100 in sheet corresponds to broken 00-Jan-1900 time-only cells
      if (serial < 30000 || serial > 90000) continue;
      const utcMs = Math.round((Math.floor(serial) - 25569) * 86400 * 1000);
      const dt = new Date(utcMs);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toISOString().slice(0, 10);
      }
    }

    const s = String(raw).trim();
    if (!s || s.toLowerCase() === "date" || s === "#N/A") continue;

    // 2. Google Visualization API Date(2026, 8, 1) -> month is 0-indexed
    let m = s.match(/^Date\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})/i);
    if (m) {
      const y = parseInt(m[1], 10);
      if (y < 1970) continue;
      const mo = parseInt(m[2], 10) + 1;
      const d = parseInt(m[3], 10);
      return `${y}-${pad(mo)}-${pad(d)}`;
    }

    // 3. Standard ISO YYYY-MM-DD
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (y >= 1970 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }

    // 4. DD-MMM-YYYY or D-MMM-YY (e.g. "01-Sep-2026", "29-ต.ค.-2026")
    m = s.match(/^(\d{1,2})[-\s\/]([^\d\s\/-]+)[-\s\/](\d{2,4})/);
    if (m) {
      const d = parseInt(m[1], 10);
      const rawMo = m[2].toLowerCase().trim();
      const mo = MONTH_NAME_MAP[rawMo.slice(0, 3)] || MONTH_NAME_MAP[rawMo];
      let y = parseInt(m[3], 10);
      if (y < 100) y += 2000;
      if (y > 2400) y -= 543;
      if (y >= 1970 && mo && d >= 1 && d <= 31) {
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }

    // 5. Slash or Dash numeric DD/MM/YYYY or MM/DD/YYYY
    m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
    if (m) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      let y = parseInt(m[3], 10);
      if (y > 2400) y -= 543;
      const mo = a > 12 ? b : (b > 12 ? a : b);
      const d = a > 12 ? a : (b > 12 ? b : a);
      if (y >= 1970 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }
  }
  return "";
}

/**
 * Converts Excel fractional day numbers (0..1 or >=1 serial datetimes),
 * gviz Date(1899,11,30,HH,MM,0), and HH:MM strings into HH:MM.
 */
export function normalizeTimeHHMM(val, fVal) {
  const candidates = [fVal, val];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c === null || c === undefined || c === "") continue;

    if (c instanceof Date && !Number.isNaN(c.getTime())) {
      return `${pad(c.getUTCHours())}:${pad(c.getUTCMinutes())}`;
    }

    if (typeof c === "number" || (typeof c === "string" && /^\d+(\.\d+)?$/.test(c.trim()))) {
      const num = Number(c);
      if (Number.isFinite(num) && num >= 0) {
        const frac = ((num % 1) + 1) % 1;
        const totalMins = Math.round(frac * 1440) % 1440;
        return `${pad(Math.floor(totalMins / 60) % 24)}:${pad(totalMins % 60)}`;
      }
    }

    const s = String(c).trim();
    if (!s || s === "#N/A") continue;

    let m = s.match(/^Date\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})/i);
    if (m) {
      return `${pad(parseInt(m[1], 10) % 24)}:${pad(parseInt(m[2], 10) % 60)}`;
    }

    m = s.match(/^(\d{1,2})[:.](\d{2})/);
    if (m) {
      const hh = parseInt(m[1], 10);
      const mm = parseInt(m[2], 10);
      if (hh >= 0 && hh <= 24 && mm >= 0 && mm < 60) {
        return `${pad(hh % 24)}:${pad(mm)}`;
      }
    }
  }
  return "00:00";
}

export function normalizeRecord(r, idx) {
  if (!r || typeof r !== "object") return null;
  const isoDate = normalizeDateISO(r.date, r.rawDate);
  const assignStr = String(r.assign ?? "").trim();
  if (!isoDate || isoDate.startsWith("1900") || !assignStr || assignStr.toLowerCase() === "assign" || assignStr === "#N/A") {
    return null;
  }

  const feedStr = String(r.feed ?? "").trim();
  const nameStr = String(r.name ?? "").trim();
  if (feedStr === "#N/A" || nameStr === "#N/A") return null;
  if (!feedStr && !nameStr) return null;

  const startStr = normalizeTimeHHMM(r.start, r.rawStart);
  const endStr = normalizeTimeHHMM(r.end, r.rawEnd);
  let chStr = String(r.channel ?? "").trim();
  if (chStr === "#N/A") chStr = "";
  if (chStr.endsWith(".0")) chStr = chStr.slice(0, -2);
  if (!chStr) {
    const fallbackCh = EMBEDDED_CHANNEL_LOOKUP.get(`${isoDate}|${startStr}|${feedStr}`);
    if (fallbackCh) chStr = fallbackCh;
  }

  let mediaStr = String(r.mediaId ?? "").trim();
  if (mediaStr === "#N/A") mediaStr = "NA";

  const cleanId = String(r.id || `xlsx_${idx || 0}_${isoDate}`).replace(/[^a-zA-Z0-9_-]/g, "_");
  const validStatuses = ["Pass", "Fix", "Issue", "Wait", "Pending"];
  const statusStr = validStatuses.includes(r.status) ? r.status : "Pass";

  return {
    id: cleanId,
    date: isoDate,
    start: startStr,
    end: endStr,
    feed: feedStr,
    name: nameStr,
    channel: chStr,
    mediaId: mediaStr,
    assign: assignStr,
    status: statusStr,
    note: String(r.note ?? "").trim(),
    isDeleted: Boolean(r.isDeleted || r.isTrash),
    ...(r.deletedAt ? { deletedAt: String(r.deletedAt) } : {}),
    ...(r.updatedAt ? { updatedAt: String(r.updatedAt) } : {}),
    ...(r.updatedBy ? { updatedBy: String(r.updatedBy) } : {})
  };
}

export function parseISO(s) {
  const iso = normalizeDateISO(s);
  const parts = String(iso || "2026-10-19").split("-").map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

export function startOfWeek(date) {
  const d = new Date(date);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDaysDate(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

export function addDays(dateStr, delta) {
  const iso = normalizeDateISO(dateStr);
  const [y, m, d] = String(iso || "").split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function thaiShort(d) {
  return d.getDate() + " " + THAI_MONTHS[d.getMonth()];
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function getChannelLabel(r) {
  const ch = String(r.channel || "").trim();
  if (ch) return ch;
  const mid = String(r.mediaId || "").trim();
  if (mid && mid !== "NA") return mid;
  return "(ไม่ระบุ Channel)";
}

export function getCurrentThaiDateISO() {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    const s = fmt.format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch (e) {}
  return new Date().toISOString().slice(0, 10);
}

export function initWeekAnchors(forceReset) {
  const todayIso = getCurrentThaiDateISO();
  const currentMonday = startOfWeek(parseISO(todayIso));
  if (!appState.weekAnchor || forceReset) appState.weekAnchor = new Date(currentMonday);
  if (!appState.wkWeekAnchor || forceReset) appState.wkWeekAnchor = new Date(currentMonday);
  if (!appState.reportWeekAnchor || forceReset) appState.reportWeekAnchor = new Date(currentMonday);
  appState.weekAnchorAutoSet = true;
  appState.reportWeekAnchorAutoSet = true;

  const picker = document.getElementById("weekDatePicker");
  if (picker && appState.weekAnchor) picker.value = toISO(appState.weekAnchor);
  const rPicker = document.getElementById("reportWeekDatePicker");
  if (rPicker && appState.reportWeekAnchor) rPicker.value = toISO(appState.reportWeekAnchor);
  const wkDp = document.getElementById("wkWeekDatePicker");
  if (wkDp && appState.wkWeekAnchor) wkDp.value = toISO(appState.wkWeekAnchor);

  const curYm = todayIso.slice(0, 7);
  appState.selectedMonthValue = curYm;
  const wkDailyIn = document.getElementById("wkDailyDateInput");
  if (wkDailyIn && (!wkDailyIn.dataset.userSet || forceReset)) {
    wkDailyIn.value = todayIso;
    wkDailyIn.removeAttribute("max");
  }
  const fDateIn = document.getElementById("f_date");
  if (fDateIn && !fDateIn.dataset.userSet) fDateIn.value = todayIso;
  const repFrom = document.getElementById("reportFrom");
  const repTo = document.getElementById("reportTo");
  if (repFrom && repTo && !repFrom.dataset.userSet) {
    repFrom.value = toISO(currentMonday);
    repTo.value = toISO(addDaysDate(currentMonday, 6));
  }
}

export function saveLocal() {
  try {
    localStorage.setItem(LS_CACHE_KEY, JSON.stringify(appState.allRecords));
  } catch (e) {}
}

export function refreshChannelList() {
  const dl = document.getElementById("channelDatalist");
  if (!dl) return;
  const chs = [...new Set(appState.records.map(r => getChannelLabel(r)).filter(Boolean))].sort();
  dl.innerHTML = chs.map(c => `<option value="${escapeHtml(c)}">`).join("");
}

export function splitRecords() {
  appState.allRecords = appState.allRecords.map((r, i) => normalizeRecord(r, i)).filter(Boolean);
  appState.records = appState.allRecords.filter(r => !r.isDeleted && !r.isTrash);
  appState.trashRecords = appState.allRecords.filter(r => r.isDeleted || r.isTrash);

  const badge = document.getElementById("syncStatusBadge");
  if (badge && !appState.isSyncingBatch) {
    if (appState.records.length === 0) {
      badge.textContent = "⚪ ฐานข้อมูลว่างเปล่า (0 รายการ) — กดปุ่ม 🔄 ดึงข้อมูล เพื่อซิงก์จากชีต";
      badge.classList.add("empty");
    } else {
      badge.textContent = `● ข้อมูลกีฬาทั้งหมด ${appState.records.length.toLocaleString()} รายการ`;
      badge.classList.remove("empty");
    }
  }
  const chip = document.getElementById("totalChip");
  if (chip) chip.textContent = `${appState.records.length.toLocaleString()} feeds logged`;
  const allBtn = document.getElementById("periodAllBtn");
  if (allBtn) allBtn.textContent = `ทั้งหมด (${appState.records.length.toLocaleString()})`;
  refreshChannelList();
}

export function initData() {
  try {
    ["aisplay_feeds_v2", "reportmanager_records_v3", "reportmanager_xlsx_1zqM_v4", "reportmanager_xlsx_1zqM_v5"].forEach(k => {
      localStorage.removeItem(k);
    });
  } catch (e) {}

  try {
    if (localStorage.getItem(LS_CLEARED_KEY) === "true") {
      appState.allRecords = [];
      splitRecords();
      initWeekAnchors(true);
      return;
    }
    const saved = localStorage.getItem(LS_CACHE_KEY) || localStorage.getItem("reportmanager_xlsx_1zqM_v6");
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        appState.allRecords = parsed;
        splitRecords();
        initWeekAnchors(true);
        return;
      }
    }
  } catch (e) {}

  appState.allRecords = EMBEDDED_FEEDS.map((x, idx) => normalizeRecord(x, idx)).filter(Boolean);
  splitRecords();
  initWeekAnchors(true);
}
