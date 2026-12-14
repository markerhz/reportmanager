/* ===== SCHEDULE ANALYTICS, DASHBOARD, WORKLOAD, REPORT & WORLD CLOCK ===== */

import { db, formatFirebaseError } from "./firebase-config.js";
import {
  appState,
  ENGINEERS,
  THAI_MONTHS,
  DAYS_TH,
  hasEngineer,
  showToast,
  pad,
  toISO,
  normalizeDateISO,
  parseISO,
  startOfWeek,
  addDaysDate,
  addDays,
  thaiShort,
  escapeHtml,
  getChannelLabel,
  getCurrentThaiDateISO,
  initWeekAnchors,
  saveLocal,
  splitRecords
} from "./state.js";

/* ===== 1. SCREENSHOT / CAMERA CAPTURE (html2canvas) ===== */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}

export async function captureElementAsImage(el, filenamePrefix) {
  if (!el) return;
  if (typeof html2canvas === "undefined") {
    showToast("ไม่พบไลบรารี html2canvas สำหรับถ่ายภาพ", true);
    return;
  }
  showToast("📸 กำลังประมวลผลและบันทึกรูปภาพ...");
  try {
    const isDark = document.documentElement.classList.contains("theme-dark");
    const bgColor = isDark ? "#171d26" : "#FFFFFF";
    const canvas = await html2canvas(el, {
      backgroundColor: bgColor,
      scale: 2,
      useCORS: true,
      logging: false
    });
    canvas.toBlob(blob => {
      if (!blob) return;
      const fname = `${filenamePrefix}_${toISO(new Date())}.png`;
      downloadBlob(blob, fname);
      showToast(`✅ บันทึกรูปภาพ ${fname} เรียบร้อยแล้ว`);
    });
  } catch (e) {
    showToast("เกิดข้อผิดพลาดในการบันทึกภาพ: " + (e.message || ""), true);
  }
}

/* ===== 2. TIME & BROADCAST SHIFT HELPERS ===== */
export function parseTimeHrs(t) {
  if (!t) return 0;
  const p = String(t).trim().split(":");
  return (parseInt(p[0], 10) || 0) + (parseInt(p[1], 10) || 0) / 60;
}

export function fmtNormHrs(nh) {
  const next = nh >= 24;
  const c = next ? nh - 24 : nh;
  const mins = Math.round(c * 60);
  const hh = String(Math.floor((mins + 1440) / 60) % 24).padStart(2, "0");
  const mm = String(((mins % 60) + 60) % 60).padStart(2, "0");
  return next ? `${hh}:${mm} (+1)` : `${hh}:${mm}`;
}

export function getPrepHours(league, feed) {
  const s = `${league || ""} ${feed || ""}`.toLowerCase();
  if (/asiangames|asian games|paragames|para games/.test(s)) return 1;
  const l = String(league || "").toLowerCase();
  if (/thai league|chang fa cup|tl\/|tv5|fa cup/.test(l)) return 4;
  return 2;
}

export function enrichRecord(r) {
  const isoDate = normalizeDateISO(r.date) || r.date;
  const sh = parseTimeHrs(r.start);
  const eh = parseTimeHrs(r.end);
  const isAfterMidnight = sh < 4;
  const broadcastDate = isAfterMidnight ? addDays(isoDate, -1) : isoDate;
  const normStart = isAfterMidnight ? sh + 24 : sh;
  let normEnd = isAfterMidnight ? eh + 24 : eh;
  if (normEnd <= normStart) normEnd += 24;
  const prep = getPrepHours(r.name, r.feed);
  const checkIn = normStart - prep;
  return {
    ...r,
    date: isoDate,
    channelLabel: getChannelLabel(r),
    broadcastDate,
    broadcastMonth: String(broadcastDate).slice(0, 7),
    normStart,
    normEnd,
    prep,
    checkIn
  };
}

/* ===== 3. DASHBOARD RENDERING ===== */
export function getDashboardFiltered() {
  if (!appState.weekAnchor) initWeekAnchors(false);
  if (appState.selectedPeriod === "week") {
    const start = toISO(appState.weekAnchor);
    const endDt = addDaysDate(appState.weekAnchor, 6);
    const end = toISO(endDt);
    const lbl = document.getElementById("weekLabel");
    if (lbl) lbl.textContent = `${thaiShort(appState.weekAnchor)} - ${thaiShort(endDt)} ${endDt.getFullYear()}`;
    return appState.records.filter(r => r.date >= start && r.date <= end);
  }
  if (appState.selectedPeriod === "range") {
    const s = document.getElementById("rangeStart").value;
    const e = document.getElementById("rangeEnd").value;
    return appState.records.filter(r => (!s || r.date >= s) && (!e || r.date <= e));
  }
  return appState.records;
}

export function updateDashboard() {
  const list = getDashboardFiltered();
  const total = list.length;
  const pass = list.filter(r => (r.status || "Pass") === "Pass").length;
  const fix = list.filter(r => r.status === "Fix").length;
  const issue = list.filter(r => r.status === "Issue").length;
  const wait = list.filter(r => r.status === "Wait" || r.status === "Pending").length;
  const passRate = total > 0 ? Math.round((pass / total) * 100) : 0;

  document.getElementById("statTotal").textContent = total.toLocaleString();
  document.getElementById("statPass").textContent = pass.toLocaleString();
  document.getElementById("statPassMeta").textContent = `${passRate}% ของรายการในช่วงนี้`;
  document.getElementById("statFix").textContent = fix.toLocaleString();
  document.getElementById("statIssue").textContent = issue.toLocaleString();
  document.getElementById("statWait").textContent = wait.toLocaleString();

  if (appState.records.length === 0) {
    document.getElementById("statTotalMeta").textContent = "ฐานข้อมูลว่างเปล่า (0 รายการ)";
  } else if (appState.selectedPeriod === "week" && appState.weekAnchor) {
    const endDt = addDaysDate(appState.weekAnchor, 6);
    document.getElementById("statTotalMeta").textContent = `สัปดาห์ ${thaiShort(appState.weekAnchor)} - ${thaiShort(endDt)} ${endDt.getFullYear()}`;
  } else if (appState.selectedPeriod === "range") {
    document.getElementById("statTotalMeta").textContent = `ช่วงวันที่ที่เลือก`;
  } else {
    document.getElementById("statTotalMeta").textContent = `ทั้งหมดในฐานข้อมูล (${appState.records.length.toLocaleString()})`;
  }

  if (typeof Chart !== "undefined") {
    renderChartByDate(list);
    renderChartByChannel(list);
  }

  const recent = list.slice(-10).reverse();
  document.getElementById("followupList").innerHTML = recent.length ? recent.map(r => `
    <div style="display:flex; align-items:center; justify-content:space-between; padding:9px 13px; background:var(--surface-2); border-radius:10px; border:1px solid var(--border); gap:8px; flex-wrap:wrap;">
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <strong style="font-family:var(--mono); color:var(--blue);">${escapeHtml(r.date)} [${escapeHtml(r.start)}-${escapeHtml(r.end)}]</strong>
        <span class="ch-pill">${escapeHtml(getChannelLabel(r))}</span>
        <span style="font-weight:700;">${escapeHtml(r.feed)}</span>
        <span style="font-size:12px; color:var(--ink-soft);">(${escapeHtml(r.name)})</span>
      </div>
      <div style="display:flex; align-items:center; gap:8px;">
        <span style="font-size:12px; font-weight:600; color:var(--ink-soft);">👨‍💻 ${escapeHtml(r.assign)}</span>
        <span class="badge ${escapeHtml(r.status || 'Pass')}">${escapeHtml(r.status || 'Pass')}</span>
      </div>
    </div>
  `).join("") : `<div style="padding:18px; text-align:center; color:var(--ink-soft);">${appState.records.length === 0 ? 'ฐานข้อมูลว่างเปล่า (0 รายการ) — กดปุ่ม <strong>🔄 ดึงข้อมูล</strong> ที่แถบซ้ายล่างเพื่อซิงก์จาก Google Sheet' : 'ไม่มีรายการในช่วงสัปดาห์นี้ (กด ◀ สัปดาห์ก่อน หรือ สัปดาห์ถัดไป ▶ เพื่อเลื่อนดู)'}</div>`;
}

export function renderChartByDate(list) {
  const dateType = document.getElementById("chartDateTypeSelect").value || "stackedBar";
  const canvasEl = document.getElementById("chartByDate");
  if (!canvasEl) return;
  const ctxD = canvasEl.getContext("2d");
  if (appState.charts.byDate) appState.charts.byDate.destroy();

  let labels = [];
  let passArr = [], fixArr = [], issueArr = [], waitArr = [];

  if (appState.selectedPeriod === "week" && appState.weekAnchor) {
    for (let i = 0; i < 7; i++) {
      const dt = addDaysDate(appState.weekAnchor, i);
      const iso = toISO(dt);
      labels.push(`${DAYS_TH[i]} (${thaiShort(dt)})`);
      const dayRecs = list.filter(r => r.date === iso);
      passArr.push(dayRecs.filter(r => (r.status || "Pass") === "Pass").length);
      fixArr.push(dayRecs.filter(r => r.status === "Fix").length);
      issueArr.push(dayRecs.filter(r => r.status === "Issue").length);
      waitArr.push(dayRecs.filter(r => r.status === "Wait" || r.status === "Pending").length);
    }
  } else {
    const byDate = {};
    list.forEach(r => {
      if (!r.date) return;
      if (!byDate[r.date]) byDate[r.date] = { Pass: 0, Fix: 0, Issue: 0, Wait: 0 };
      const st = r.status || "Pass";
      if (st === "Fix") byDate[r.date].Fix++;
      else if (st === "Issue") byDate[r.date].Issue++;
      else if (st === "Wait" || st === "Pending") byDate[r.date].Wait++;
      else byDate[r.date].Pass++;
    });
    const dates = Object.keys(byDate).sort();
    labels = dates.map(d => thaiShort(parseISO(d)));
    passArr = dates.map(d => byDate[d].Pass);
    fixArr = dates.map(d => byDate[d].Fix);
    issueArr = dates.map(d => byDate[d].Issue);
    waitArr = dates.map(d => byDate[d].Wait);
  }

  const isLine = dateType === "line" || dateType === "area";
  const isFill = dateType === "area";
  const isStacked = dateType === "stackedBar" || dateType === "area";

  const isDarkTheme = document.documentElement.classList.contains("theme-dark");
  const gridColor = isDarkTheme ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.06)";
  const tickColor = isDarkTheme ? "#94A3B8" : "#64748B";

  appState.charts.byDate = new Chart(ctxD, {
    type: isLine ? "line" : "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Pass (ปกติ)",
          data: passArr,
          backgroundColor: isFill ? "rgba(16,185,129,0.22)" : "#10B981",
          borderColor: "#10B981",
          borderWidth: isLine ? 2.5 : 0,
          borderRadius: isLine ? 0 : 6,
          tension: 0.35,
          fill: isFill,
          pointRadius: isLine ? 4 : 0,
          pointHoverRadius: 6
        },
        {
          label: "Fix (แก้ไข)",
          data: fixArr,
          backgroundColor: isFill ? "rgba(239,68,68,0.22)" : "#EF4444",
          borderColor: "#EF4444",
          borderWidth: isLine ? 2.5 : 0,
          borderRadius: isLine ? 0 : 6,
          tension: 0.35,
          fill: isFill,
          pointRadius: isLine ? 4 : 0,
          pointHoverRadius: 6
        },
        {
          label: "Issue (ปัญหา)",
          data: issueArr,
          backgroundColor: isFill ? "rgba(245,158,11,0.22)" : "#F59E0B",
          borderColor: "#F59E0B",
          borderWidth: isLine ? 2.5 : 0,
          borderRadius: isLine ? 0 : 6,
          tension: 0.35,
          fill: isFill,
          pointRadius: isLine ? 4 : 0,
          pointHoverRadius: 6
        },
        {
          label: "Wait (รอตรวจ)",
          data: waitArr,
          backgroundColor: isFill ? "rgba(100,116,139,0.22)" : "#94A3B8",
          borderColor: "#94A3B8",
          borderWidth: isLine ? 2.5 : 0,
          borderRadius: isLine ? 0 : 6,
          tension: 0.35,
          fill: isFill,
          pointRadius: isLine ? 4 : 0,
          pointHoverRadius: 6
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: {
            boxWidth: 12,
            boxHeight: 12,
            usePointStyle: true,
            pointStyle: "circle",
            color: tickColor,
            font: { family: "'Inter', sans-serif", size: 12, weight: 600 }
          }
        },
        tooltip: {
          backgroundColor: isDarkTheme ? "rgba(17,24,39,0.95)" : "rgba(255,255,255,0.95)",
          titleColor: isDarkTheme ? "#F8FAFC" : "#0F172A",
          bodyColor: isDarkTheme ? "#CBD5E1" : "#334155",
          borderColor: isDarkTheme ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)",
          borderWidth: 1,
          padding: 12,
          boxPadding: 6,
          usePointStyle: true,
          cornerRadius: 10,
          bodyFont: { family: "'Inter', sans-serif", size: 12 },
          titleFont: { family: "'Manrope', sans-serif", size: 13, weight: 700 }
        }
      },
      scales: {
        x: {
          stacked: isStacked,
          grid: { color: gridColor, drawBorder: false },
          ticks: { color: tickColor, font: { family: "'Inter', sans-serif", size: 11 } }
        },
        y: {
          stacked: isStacked,
          beginAtZero: true,
          grid: { color: gridColor, drawBorder: false },
          ticks: { precision: 0, color: tickColor, font: { family: "'JetBrains Mono', monospace", size: 11 } }
        }
      }
    }
  });
}

export function renderChartByChannel(list) {
  const canvasEl = document.getElementById("chartByChannel");
  if (!canvasEl) return;
  const chMap = {};
  list.forEach(r => {
    const ch = getChannelLabel(r);
    chMap[ch] = (chMap[ch] || 0) + 1;
  });
  const sortedCh = Object.entries(chMap).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const chLabels = sortedCh.map(x => x[0]);
  const chCounts = sortedCh.map(x => x[1]);

  const palette = [
    "#2563EB", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6",
    "#06B6D4", "#EC4899", "#14B8A6", "#6366F1", "#F97316",
    "#3B82F6", "#10B981"
  ];
  const chType = document.getElementById("chartChannelTypeSelect").value || "hbar";
  const ctxC = canvasEl.getContext("2d");
  if (appState.charts.byChannel) appState.charts.byChannel.destroy();

  const isDarkCh = document.documentElement.classList.contains("theme-dark");
  const gridColorCh = isDarkCh ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.06)";
  const tickColorCh = isDarkCh ? "#94A3B8" : "#64748B";

  const modernTooltipCh = {
    backgroundColor: isDarkCh ? "rgba(17,24,39,0.95)" : "rgba(255,255,255,0.95)",
    titleColor: isDarkCh ? "#F8FAFC" : "#0F172A",
    bodyColor: isDarkCh ? "#CBD5E1" : "#334155",
    borderColor: isDarkCh ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)",
    borderWidth: 1,
    padding: 12,
    boxPadding: 6,
    usePointStyle: true,
    cornerRadius: 10,
    bodyFont: { family: "'Inter', sans-serif", size: 12 },
    titleFont: { family: "'Manrope', sans-serif", size: 13, weight: 700 }
  };

  if (chType === "donut" || chType === "polar") {
    appState.charts.byChannel = new Chart(ctxC, {
      type: chType === "donut" ? "doughnut" : "polarArea",
      data: {
        labels: chLabels,
        datasets: [{
          label: "จำนวนฟีดตาม Channel",
          data: chCounts,
          backgroundColor: chLabels.map((_, i) => palette[i % palette.length]),
          borderWidth: 2,
          borderColor: isDarkCh ? "#111827" : "#FFFFFF"
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: chType === "donut" ? "68%" : undefined,
        plugins: {
          legend: {
            position: "right",
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: "circle",
              color: tickColorCh,
              font: { family: "'Inter', sans-serif", size: 11, weight: 600 }
            }
          },
          tooltip: modernTooltipCh
        }
      }
    });
  } else {
    const horizontal = chType === "hbar";
    appState.charts.byChannel = new Chart(ctxC, {
      type: "bar",
      data: {
        labels: chLabels,
        datasets: [{
          label: "จำนวนรายการ (Channel)",
          data: chCounts,
          backgroundColor: chLabels.map((_, i) => palette[i % palette.length]),
          borderRadius: 8
        }]
      },
      options: {
        indexAxis: horizontal ? "y" : "x",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: modernTooltipCh
        },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: gridColorCh, drawBorder: false },
            ticks: { precision: 0, color: tickColorCh, font: { family: "'JetBrains Mono', monospace", size: 11 } }
          },
          y: {
            beginAtZero: true,
            grid: { color: gridColorCh, drawBorder: false },
            ticks: { precision: 0, color: tickColorCh, font: { family: "'Inter', sans-serif", size: 11 } }
          }
        }
      }
    });
  }
}

/* ===== 4. WORKLOAD TAB CALCULATIONS & RENDERING ===== */
export function computeEngineerPeriod(enriched, eng, periodKey) {
  let startW = null, endW = null;
  if (periodKey === "WEEK") {
    if (!appState.wkWeekAnchor) initWeekAnchors(false);
    startW = toISO(appState.wkWeekAnchor);
    endW = toISO(addDaysDate(appState.wkWeekAnchor, 6));
  }

  const evs = enriched.filter(e => {
    if (!e.assign || e.assign.trim() === "NOC VSS." || !hasEngineer(e.assign, eng)) return false;
    if (periodKey === "ALL") return true;
    if (periodKey === "WEEK") return e.broadcastDate >= startW && e.broadcastDate <= endW;
    return e.broadcastMonth === periodKey;
  });

  const byDay = {};
  evs.forEach(e => {
    if (!byDay[e.broadcastDate]) byDay[e.broadcastDate] = [];
    byDay[e.broadcastDate].push(e);
  });

  let dayHrs = 0, nightHrs = 0;
  const days = Object.keys(byDay);
  days.forEach(d => {
    const list = byDay[d];
    const early = list.filter(x => x.normStart < 21);
    const late = list.filter(x => x.normStart >= 21);
    const earlyEnd = early.length ? Math.max(...early.map(x => x.normEnd)) : 0;
    const lateStart = late.length ? Math.min(...late.map(x => x.normStart)) : 0;
    const isSplit = early.length > 0 && late.length > 0 && earlyEnd <= 21 && lateStart >= 23;

    if (isSplit) {
      const eSt = Math.min(...early.map(x => x.normStart)) - Math.max(...early.map(x => x.prep));
      dayHrs += Math.max(0, earlyEnd - eSt);
      const lSt = lateStart - Math.max(...late.map(x => x.prep));
      const lEn = Math.max(...late.map(x => x.normEnd));
      nightHrs += Math.max(0, lEn - lSt);
    } else {
      const totSt = Math.min(...list.map(x => x.normStart)) - Math.max(...list.map(x => x.prep));
      const totEn = Math.max(...list.map(x => x.normEnd));
      const dur = Math.max(0, totEn - totSt);
      if (totEn > 24 || totSt >= 21) nightHrs += dur;
      else dayHrs += dur;
    }
  });

  return {
    dayHrs: Math.round(dayHrs * 10) / 10,
    nightHrs: Math.round(nightHrs * 10) / 10,
    totalHrs: Math.round((dayHrs + nightHrs) * 10) / 10,
    activeDays: days.length,
    feedCount: evs.length
  };
}

export function populateWorkloadDynamicFilters(enrichedInput = null) {
  const enriched = enrichedInput || appState.records.map(enrichRecord);
  const wkSel = document.getElementById("wkWeekDropdown");
  if (wkSel) {
    const wkMap = {};
    appState.records.forEach(r => {
      if (!r.date) return;
      const mon = toISO(startOfWeek(parseISO(r.date)));
      wkMap[mon] = (wkMap[mon] || 0) + 1;
    });
    const curW = appState.wkWeekAnchor ? toISO(appState.wkWeekAnchor) : "";
    if (curW && !wkMap[curW]) wkMap[curW] = 0;
    const sortedW = Object.keys(wkMap).sort();
    wkSel.innerHTML = sortedW.length > 0
      ? sortedW.map(mIso => {
          const mDt = parseISO(mIso);
          const sDt = addDaysDate(mDt, 6);
          return `<option value="${mIso}" ${mIso === curW ? "selected" : ""}>📅 ${thaiShort(mDt)} - ${thaiShort(sDt)} ${sDt.getFullYear()} (${wkMap[mIso]} ฟีด)</option>`;
        }).join("")
      : `<option value="">ยังไม่มีข้อมูลรายสัปดาห์</option>`;
  }

  const mSel = document.getElementById("wkDynamicMonthSelect");
  const expMSel = document.getElementById("wkExplorerMonthSelect");
  const monthCounts = {};
  enriched.forEach(e => {
    const ym = /^\d{4}-\d{2}$/.test(e.broadcastMonth) ? e.broadcastMonth : String(e.date || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    monthCounts[ym] = (monthCounts[ym] || 0) + 1;
  });
  const sortedMonths = Object.keys(monthCounts).sort();
  if (sortedMonths.length > 0) {
    if (!appState.selectedMonthValue || (!appState.userSelectedMonth && !monthCounts[appState.selectedMonthValue])) {
      appState.selectedMonthValue = sortedMonths[sortedMonths.length - 1];
      if (appState.selectedMonth !== "WEEK" && appState.selectedMonth !== "ALL") {
        appState.selectedMonth = appState.selectedMonthValue;
      }
    }
  }
  const formatYmLabel = ym => {
    const [y, m] = ym.split("-").map(Number);
    return `${THAI_MONTHS[(m || 1) - 1]} ${y} (${(monthCounts[ym] || 0).toLocaleString()} ฟีด)`;
  };
  if (mSel) {
    if (sortedMonths.length > 0) {
      const hasCurrent = sortedMonths.includes(appState.selectedMonthValue);
      const opts = sortedMonths.map(ym =>
        `<option value="${ym}" ${ym === appState.selectedMonthValue ? "selected" : ""}>📅 ${formatYmLabel(ym)}</option>`
      );
      if (appState.selectedMonthValue && !hasCurrent && /^\d{4}-\d{2}$/.test(appState.selectedMonthValue)) {
        opts.push(`<option value="${escapeHtml(appState.selectedMonthValue)}" selected>📅 ${formatYmLabel(appState.selectedMonthValue)}</option>`);
      }
      mSel.innerHTML = opts.join("");
    } else {
      mSel.innerHTML = `<option value="">ยังไม่มีข้อมูลรายเดือน</option>`;
    }
  }
  const mPicker = document.getElementById("wkMonthInputPicker");
  if (mPicker && appState.selectedMonthValue) mPicker.value = appState.selectedMonthValue;

  if (expMSel) {
    const prevExp = expMSel.value || "ALL";
    const validPrev = prevExp === "ALL" || sortedMonths.includes(prevExp) ? prevExp : "ALL";
    expMSel.innerHTML = `<option value="ALL" ${validPrev === "ALL" ? "selected" : ""}>ทุกเดือน (${appState.records.length.toLocaleString()} ฟีด)</option>` +
      sortedMonths.map(ym => `<option value="${ym}" ${ym === validPrev ? "selected" : ""}>${formatYmLabel(ym)}</option>`).join("");
  }

  // Dynamically render quick-date buttons from actual active schedule dates
  const quickWrap = document.getElementById("wkQuickDateBtns");
  if (quickWrap) {
    const dayCounts = {};
    enriched.forEach(e => {
      if (e.broadcastDate && /^\d{4}-\d{2}-\d{2}$/.test(e.broadcastDate) && e.assign && e.assign.trim() !== "NOC VSS.") {
        dayCounts[e.broadcastDate] = (dayCounts[e.broadcastDate] || 0) + 1;
      }
    });
    const allDays = Object.keys(dayCounts).sort();
    if (allDays.length === 0) {
      quickWrap.innerHTML = "";
    } else {
      const latestDay = allDays[allDays.length - 1];
      const topBusy = Object.entries(dayCounts)
        .filter(([d]) => d !== latestDay)
        .sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))
        .slice(0, 3)
        .map(([d]) => d);
      const picks = [...new Set([...topBusy, latestDay])].sort();
      quickWrap.innerHTML = picks.map(d => {
        const dt = parseISO(d);
        const tag = d === latestDay ? "ล่าสุด" : `${dayCounts[d]} ฟีด`;
        return `<button type="button" class="btn sm wk-quick-date" data-date="${escapeHtml(d)}">${escapeHtml(thaiShort(dt))} (${escapeHtml(tag)})</button>`;
      }).join("");
    }
  }
}

export function renderWorkloadModule() {
  if (!appState.wkWeekAnchor) initWeekAnchors(false);
  const enriched = appState.records.map(enrichRecord);
  populateWorkloadDynamicFilters(enriched);

  if (appState.selectedMonth === "WEEK" && appState.wkWeekAnchor) {
    const endDt = addDaysDate(appState.wkWeekAnchor, 6);
    const lbl = document.getElementById("wkWeekLabel");
    if (lbl) lbl.textContent = `${thaiShort(appState.wkWeekAnchor)} - ${thaiShort(endDt)} ${endDt.getFullYear()}`;
    const wkDp = document.getElementById("wkWeekDatePicker");
    if (wkDp) wkDp.value = toISO(appState.wkWeekAnchor);
  }

  let sumDay = 0, sumNight = 0, sumTotal = 0, sumDays = 0;
  const statsByEng = ENGINEERS.map(eng => {
    const st = computeEngineerPeriod(enriched, eng, appState.selectedMonth);
    sumDay += st.dayHrs;
    sumNight += st.nightHrs;
    sumTotal += st.totalHrs;
    sumDays += st.activeDays;
    return { eng, ...st };
  });

  document.getElementById("wkStatTotalHrs").textContent = `${sumTotal.toFixed(1)} ชม.`;
  document.getElementById("wkStatDayHrs").textContent = `${sumDay.toFixed(1)} ชม.`;
  document.getElementById("wkStatNightHrs").textContent = `${sumNight.toFixed(1)} ชม.`;
  document.getElementById("wkStatActiveDays").textContent = `${sumDays} วัน`;
  document.getElementById("wkStatAvgDay").textContent = sumDays > 0 ? `${(sumTotal / sumDays).toFixed(1)} ชม.` : "0.0 ชม.";

  const maxEngHrs = Math.max(1, ...statsByEng.map(x => x.totalHrs));
  const sortedForRank = [...statsByEng].sort((a, b) => b.totalHrs - a.totalHrs);
  const rankMap = {};
  sortedForRank.forEach((item, idx) => { rankMap[item.eng] = idx + 1; });

  document.getElementById("engineerCardsGrid").innerHTML = statsByEng.map(st => {
    const dayPct = Math.round((st.dayHrs / maxEngHrs) * 100);
    const nightPct = Math.round((st.nightHrs / maxEngHrs) * 100);
    const avg = st.activeDays > 0 ? (st.totalHrs / st.activeDays).toFixed(1) : "0.0";
    const rnk = rankMap[st.eng] || 10;
    const medal = rnk === 1 ? "🥇 #1" : rnk === 2 ? "🥈 #2" : rnk === 3 ? "🥉 #3" : `#${rnk}`;
    const rnkClass = rnk <= 3 ? `top-${rnk}` : "";
    return `
      <div class="eng-card" data-jumpeng="${escapeHtml(st.eng)}">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <strong style="font-size:13.5px; display:flex; align-items:center; gap:6px;"><span class="rank-badge ${rnkClass}">${medal}</span> ${escapeHtml(st.eng)}</strong>
          <span style="font-family:var(--mono); font-size:15px; font-weight:800; color:var(--blue);">${st.totalHrs.toFixed(1)} ชม.</span>
        </div>
        <div class="eng-bar-bg">
          <div style="width:${dayPct}%; background:var(--blue);"></div>
          <div style="width:${nightPct}%; background:var(--issue);"></div>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:11.5px; color:var(--ink-soft);">
          <span>☀️ ${st.dayHrs.toFixed(1)}h • 🌙 ${st.nightHrs.toFixed(1)}h</span>
          <span>📅 ${st.activeDays} วัน (${avg}h/วัน)</span>
        </div>
      </div>
    `;
  }).join("");

  document.querySelectorAll(".eng-card[data-jumpeng]").forEach(card => {
    card.addEventListener("click", () => {
      document.getElementById("wkExplorerEngSelect").value = card.dataset.jumpeng;
      document.getElementById("wkExplorerMonthSelect").value = appState.selectedMonth === "WEEK" ? "ALL" : appState.selectedMonth;
      switchWorkloadSubTab("engineer-feeds");
      renderExplorerTable(enriched);
    });
  });

  const tblRows = statsByEng.map(st => {
    const avg = st.activeDays > 0 ? (st.totalHrs / st.activeDays).toFixed(1) : "0.0";
    return `
      <tr>
        <td style="font-weight:700;">${escapeHtml(st.eng)}</td>
        <td style="text-align:right; font-family:var(--mono); color:var(--blue);">${st.dayHrs.toFixed(1)}</td>
        <td style="text-align:right; font-family:var(--mono); color:var(--issue);">${st.nightHrs.toFixed(1)}</td>
        <td style="text-align:right; font-family:var(--mono); font-weight:800;">${st.totalHrs.toFixed(1)}</td>
        <td style="text-align:right; font-family:var(--mono);">${st.activeDays}</td>
        <td style="text-align:right; font-family:var(--mono);">${avg}</td>
      </tr>
    `;
  });
  const totAvg = sumDays > 0 ? (sumTotal / sumDays).toFixed(1) : "0.0";
  tblRows.push(`
    <tr style="background:var(--surface-2); font-weight:800;">
      <td>Total / Overall</td>
      <td style="text-align:right; font-family:var(--mono); color:var(--blue);">${sumDay.toFixed(1)}</td>
      <td style="text-align:right; font-family:var(--mono); color:var(--issue);">${sumNight.toFixed(1)}</td>
      <td style="text-align:right; font-family:var(--mono);">${sumTotal.toFixed(1)}</td>
      <td style="text-align:right; font-family:var(--mono);">${sumDays}</td>
      <td style="text-align:right; font-family:var(--mono);">${totAvg}</td>
    </tr>
  `);
  document.getElementById("wkMonthlyTableBody").innerHTML = tblRows.join("");

  if (typeof Chart !== "undefined") {
    const ctxM = document.getElementById("chartWorkloadMonthly").getContext("2d");
    if (appState.charts.workloadMonthly) appState.charts.workloadMonthly.destroy();
    const isDarkWkM = document.documentElement.classList.contains("theme-dark");
    const gridColorWkM = isDarkWkM ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.06)";
    const tickColorWkM = isDarkWkM ? "#94A3B8" : "#64748B";

    appState.charts.workloadMonthly = new Chart(ctxM, {
      type: "bar",
      data: {
        labels: ENGINEERS,
        datasets: [
          {
            label: "กะกลางวัน (Day Shift ชม.)",
            data: statsByEng.map(x => x.dayHrs),
            backgroundColor: "#2563EB",
            borderRadius: 6
          },
          {
            label: "กะดึก (Night Shift ชม.)",
            data: statsByEng.map(x => x.nightHrs),
            backgroundColor: "#F59E0B",
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: "top",
            align: "end",
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: "circle",
              color: tickColorWkM,
              font: { family: "'Inter', sans-serif", size: 12, weight: 600 }
            }
          },
          tooltip: {
            backgroundColor: isDarkWkM ? "rgba(17,24,39,0.95)" : "rgba(255,255,255,0.95)",
            titleColor: isDarkWkM ? "#F8FAFC" : "#0F172A",
            bodyColor: isDarkWkM ? "#CBD5E1" : "#334155",
            borderColor: isDarkWkM ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)",
            borderWidth: 1,
            padding: 12,
            boxPadding: 6,
            cornerRadius: 10
          }
        },
        scales: {
          x: {
            stacked: true,
            grid: { color: gridColorWkM, drawBorder: false },
            ticks: { color: tickColorWkM, font: { family: "'Inter', sans-serif", size: 11 } }
          },
          y: {
            stacked: true,
            beginAtZero: true,
            grid: { color: gridColorWkM, drawBorder: false },
            ticks: { color: tickColorWkM, font: { family: "'JetBrains Mono', monospace", size: 11 } }
          }
        }
      }
    });
  }

  // 100% Dynamic Multi-Month Trend (derived strictly from actual YYYY-MM months present in loaded schedule data)
  const activeMonths = [...new Set(enriched.map(e => e.broadcastMonth).filter(m => /^\d{4}-\d{2}$/.test(m)))].sort();
  const formatYmShort = ym => {
    const [y, m] = ym.split("-").map(Number);
    return `${THAI_MONTHS[(m || 1) - 1]} ${y}`;
  };
  const monthSpanText = activeMonths.length > 1
    ? `${formatYmShort(activeMonths[0])} – ${formatYmShort(activeMonths[activeMonths.length - 1])}`
    : (activeMonths.length === 1 ? formatYmShort(activeMonths[0]) : "ยังไม่มีข้อมูลรายเดือน");

  const trendChartTitleEl = document.getElementById("wkTrendChartTitle");
  if (trendChartTitleEl) {
    trendChartTitleEl.textContent = `กราฟแนวโน้มชั่วโมงทำงานต่อเนื่องหลายเดือน (${monthSpanText})`;
  }
  const trendTableTitleEl = document.getElementById("wkTrendTableTitle");
  if (trendTableTitleEl) {
    trendTableTitleEl.textContent = `ตารางเปรียบเทียบชั่วโมงทำงานรายเดือน (${monthSpanText} และรวมสะสมทั้งหมด)`;
  }

  const trendHeadEl = document.getElementById("wkTrendTableHead");
  if (trendHeadEl) {
    trendHeadEl.innerHTML = `
      <tr>
        <th>Engineer Name</th>
        ${activeMonths.map(ym => `<th style="text-align:right;">${escapeHtml(formatYmShort(ym))} (ชม.)</th>`).join("")}
        <th style="text-align:right;">รวมสะสม${activeMonths.length > 0 ? ` ${activeMonths.length} เดือน` : ""} (ชม.)</th>
        <th style="text-align:right;">วันทำงานสะสม (วัน)</th>
        <th style="text-align:right;">เฉลี่ยสะสม (ชม./วัน)</th>
      </tr>
    `;
  }

  const monthSums = Object.fromEntries(activeMonths.map(ym => [ym, 0]));
  let allSum = 0, allDaysSum = 0;

  const trendData = ENGINEERS.map(eng => {
    const perMonth = {};
    activeMonths.forEach(ym => {
      const st = computeEngineerPeriod(enriched, eng, ym);
      perMonth[ym] = st.totalHrs;
      monthSums[ym] += st.totalHrs;
    });
    const sAll = computeEngineerPeriod(enriched, eng, "ALL");
    allSum += sAll.totalHrs;
    allDaysSum += sAll.activeDays;
    return { eng, perMonth, tot: sAll.totalHrs, days: sAll.activeDays };
  });

  if (activeMonths.length === 0) {
    document.getElementById("wkTrendTableBody").innerHTML = `
      <tr><td colspan="4" style="text-align:center; padding:20px; color:var(--ink-soft);">ยังไม่มีข้อมูลตารางงาน — กดปุ่ม <strong>🔄 ดึงข้อมูล</strong> เพื่อซิงก์ตารางล่าสุด</td></tr>
    `;
    if (appState.charts.workloadTrend) {
      appState.charts.workloadTrend.destroy();
      appState.charts.workloadTrend = null;
    }
  } else {
    const trendRows = trendData.map(t => `
      <tr>
        <td style="font-weight:700;">${escapeHtml(t.eng)}</td>
        ${activeMonths.map(ym => `<td style="text-align:right; font-family:var(--mono);">${(t.perMonth[ym] || 0).toFixed(1)}</td>`).join("")}
        <td style="text-align:right; font-family:var(--mono); font-weight:800; color:var(--pass);">${t.tot.toFixed(1)}</td>
        <td style="text-align:right; font-family:var(--mono);">${t.days}</td>
        <td style="text-align:right; font-family:var(--mono);">${t.days > 0 ? (t.tot / t.days).toFixed(1) : "0.0"}</td>
      </tr>
    `);
    trendRows.push(`
      <tr style="background:var(--surface-2); font-weight:800;">
        <td>Total / Overall</td>
        ${activeMonths.map(ym => `<td style="text-align:right; font-family:var(--mono);">${(monthSums[ym] || 0).toFixed(1)}</td>`).join("")}
        <td style="text-align:right; font-family:var(--mono); color:var(--pass);">${allSum.toFixed(1)}</td>
        <td style="text-align:right; font-family:var(--mono);">${allDaysSum}</td>
        <td style="text-align:right; font-family:var(--mono);">${allDaysSum > 0 ? (allSum / allDaysSum).toFixed(1) : "0.0"}</td>
      </tr>
    `);
    document.getElementById("wkTrendTableBody").innerHTML = trendRows.join("");

    if (typeof Chart !== "undefined") {
      const ctxT = document.getElementById("chartWorkloadTrend").getContext("2d");
      if (appState.charts.workloadTrend) appState.charts.workloadTrend.destroy();
      const isDarkWkT = document.documentElement.classList.contains("theme-dark");
      const gridColorWkT = isDarkWkT ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.06)";
      const tickColorWkT = isDarkWkT ? "#94A3B8" : "#64748B";
      const monthPalette = ["#06B6D4", "#10B981", "#2563EB", "#F59E0B", "#8B5CF6", "#EC4899", "#F97316", "#14B8A6", "#6366F1", "#84CC16", "#0EA5E9", "#EF4444"];

      appState.charts.workloadTrend = new Chart(ctxT, {
        type: "bar",
        data: {
          labels: ENGINEERS,
          datasets: activeMonths.map((ym, idx) => ({
            label: formatYmShort(ym),
            data: trendData.map(x => x.perMonth[ym] || 0),
            backgroundColor: monthPalette[idx % monthPalette.length],
            borderRadius: 6
          }))
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: "top",
              align: "end",
              labels: {
                boxWidth: 10,
                boxHeight: 10,
                usePointStyle: true,
                pointStyle: "circle",
                color: tickColorWkT,
                font: { family: "'Inter', sans-serif", size: 12, weight: 600 }
              }
            },
            tooltip: {
              backgroundColor: isDarkWkT ? "rgba(17,24,39,0.95)" : "rgba(255,255,255,0.95)",
              titleColor: isDarkWkT ? "#F8FAFC" : "#0F172A",
              bodyColor: isDarkWkT ? "#CBD5E1" : "#334155",
              borderColor: isDarkWkT ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.1)",
              borderWidth: 1,
              padding: 12,
              boxPadding: 6,
              cornerRadius: 10
            }
          },
          scales: {
            x: {
              grid: { color: gridColorWkT, drawBorder: false },
              ticks: { color: tickColorWkT, font: { family: "'Inter', sans-serif", size: 11 } }
            },
            y: {
              beginAtZero: true,
              grid: { color: gridColorWkT, drawBorder: false },
              ticks: { color: tickColorWkT, font: { family: "'JetBrains Mono', monospace", size: 11 } }
            }
          }
        }
      });
    }
  }

  renderDailyShiftSubTabs(enriched);
  renderExplorerTable(enriched);
}

export function renderDailyShiftSubTabs(enriched) {
  const targetDate = document.getElementById("wkDailyDateInput").value;
  document.getElementById("wkSportDateLabel").textContent = targetDate;

  const dayEvents = enriched.filter(e =>
    e.broadcastDate === targetDate && e.assign && e.assign.trim() !== "" && e.assign.trim() !== "NOC VSS."
  );

  let activeEngs = 0, totalContHrs = 0;
  const gantt1 = [], table1 = [];

  ENGINEERS.forEach(eng => {
    const evs = dayEvents.filter(e => hasEngineer(e.assign, eng));
    if (evs.length === 0) {
      gantt1.push(`
        <div class="gantt-row" style="opacity:0.45;">
          <div class="gantt-label">${escapeHtml(eng)}</div>
          <div class="gantt-track"><span style="font-size:11px; padding-left:8px; color:var(--ink-faint);">OFF</span></div>
          <div class="gantt-hrs" style="color:var(--ink-faint);">—</div>
        </div>
      `);
      table1.push(`
        <tr style="opacity:0.55;">
          <td>${escapeHtml(eng)}</td>
          <td>—</td>
          <td>OFF</td>
          <td style="text-align:center;">—</td>
          <td style="text-align:center;">—</td>
          <td style="text-align:right; font-family:var(--mono);">0.0 ชม.</td>
        </tr>
      `);
    } else {
      activeEngs++;
      const minC = Math.min(...evs.map(x => x.checkIn));
      const maxE = Math.max(...evs.map(x => x.normEnd));
      const dur = Math.max(0, maxE - minC);
      totalContHrs += dur;
      const channels = [...new Set(evs.map(x => x.channelLabel))].join(", ");
      const sports = [...new Set(evs.map(x => x.name))].join(", ");
      const leftPct = Math.max(0, Math.min(100, ((minC - 4) / 24) * 100));
      const widthPct = Math.max(2, Math.min(100 - leftPct, (dur / 24) * 100));

      gantt1.push(`
        <div class="gantt-row">
          <div class="gantt-label" title="${escapeHtml(eng)} (${escapeHtml(channels)})">${escapeHtml(eng)} <span style="font-size:11px; color:var(--blue); font-family:var(--mono);">[${escapeHtml(channels)}]</span></div>
          <div class="gantt-track">
            <div class="gantt-bar-cont" style="left:${leftPct.toFixed(2)}%; width:${widthPct.toFixed(2)}%;">
              ${fmtNormHrs(minC)} - ${fmtNormHrs(maxE)} (${dur.toFixed(1)}h) • ${escapeHtml(channels)}
            </div>
          </div>
          <div class="gantt-hrs">${dur.toFixed(1)} ชม.</div>
        </div>
      `);
      table1.push(`
        <tr>
          <td style="font-weight:700;">${escapeHtml(eng)}</td>
          <td><span class="ch-pill">${escapeHtml(channels)}</span></td>
          <td>${escapeHtml(sports)}</td>
          <td style="text-align:center; font-family:var(--mono); color:var(--issue); font-weight:700;">${fmtNormHrs(minC)}</td>
          <td style="text-align:center; font-family:var(--mono); color:var(--blue); font-weight:700;">${fmtNormHrs(maxE)}</td>
          <td style="text-align:right; font-family:var(--mono); font-weight:800; color:var(--pass);">${dur.toFixed(1)} ชม.</td>
        </tr>
      `);
    }
  });

  document.getElementById("wkDailySummaryBadge").textContent = `ขึ้นกะ ${activeEngs}/10 คน • รวม ${totalContHrs.toFixed(1)} ชม.`;
  document.getElementById("wkGanttContinuous").innerHTML = gantt1.join("");
  document.getElementById("wkDailyContTableBody").innerHTML = table1.join("");

  const gantt2 = [], table2 = [];
  const hdr2 = document.getElementById("wkGantt2HeaderLabel");
  if (hdr2) {
    hdr2.textContent = appState.wkSportGroupBy === "league" ? "Engineer — ลีกกีฬา" : "Engineer — Channel";
  }

  ENGINEERS.forEach(eng => {
    const evs = dayEvents.filter(e => hasEngineer(e.assign, eng));
    if (evs.length === 0) return;

    const byGroup = {};
    evs.forEach(e => {
      const grpKey = appState.wkSportGroupBy === "league" ? (e.name || "Other") : e.channelLabel;
      if (!byGroup[grpKey]) byGroup[grpKey] = [];
      byGroup[grpKey].push(e);
    });

    Object.entries(byGroup).forEach(([grpLabel, grpEvs]) => {
      const minLive = Math.min(...grpEvs.map(x => x.normStart));
      const maxLive = Math.max(...grpEvs.map(x => x.normEnd));
      const maxPrep = Math.max(...grpEvs.map(x => x.prep));
      const checkIn = minLive - maxPrep;
      const totalDur = Math.max(0, maxLive - checkIn);

      const prepLeft = Math.max(0, Math.min(100, ((checkIn - 4) / 24) * 100));
      const prepWidth = Math.max(1, Math.min(100 - prepLeft, (maxPrep / 24) * 100));
      const liveLeft = Math.max(0, Math.min(100, ((minLive - 4) / 24) * 100));
      const liveWidth = Math.max(1.5, Math.min(100 - liveLeft, ((maxLive - minLive) / 24) * 100));

      const chSet = [...new Set(grpEvs.map(x => x.channelLabel))].join(", ");
      const matchTitles = grpEvs.map(x => x.feed || x.name).join(" / ");

      gantt2.push(`
        <div class="gantt-row">
          <div class="gantt-label" title="${escapeHtml(eng)} — ${escapeHtml(grpLabel)}">${escapeHtml(eng)} • <span style="color:var(--blue); font-family:var(--mono);">${escapeHtml(grpLabel)}</span></div>
          <div class="gantt-track">
            <div class="gantt-bar-prep" style="left:${prepLeft.toFixed(2)}%; width:${prepWidth.toFixed(2)}%;">+${maxPrep}h</div>
            <div class="gantt-bar-live" style="left:${liveLeft.toFixed(2)}%; width:${liveWidth.toFixed(2)}%;">${fmtNormHrs(minLive)}-${fmtNormHrs(maxLive)} ${escapeHtml(matchTitles)}</div>
          </div>
          <div class="gantt-hrs">${fmtNormHrs(checkIn)}-${fmtNormHrs(maxLive)}</div>
        </div>
      `);

      table2.push(`
        <tr>
          <td style="font-weight:700;">${escapeHtml(eng)}</td>
          <td><span class="ch-pill">${escapeHtml(chSet)}</span></td>
          <td><strong>${escapeHtml(grpEvs[0].name || "")}</strong> — ${escapeHtml(matchTitles)}</td>
          <td style="text-align:center; font-family:var(--mono);">${fmtNormHrs(minLive)} - ${fmtNormHrs(maxLive)}</td>
          <td style="text-align:center;"><span class="badge Issue">+${maxPrep} ชม. (เข้า ${fmtNormHrs(checkIn)})</span></td>
          <td style="text-align:center; font-family:var(--mono); font-weight:700; color:var(--blue);">${fmtNormHrs(checkIn)} - ${fmtNormHrs(maxLive)}</td>
          <td style="text-align:right; font-family:var(--mono); font-weight:800; color:var(--pass);">${totalDur.toFixed(1)} ชม.</td>
        </tr>
      `);
    });
  });

  document.getElementById("wkGanttSport").innerHTML = gantt2.length
    ? gantt2.join("")
    : `<div style="padding:18px; text-align:center; color:var(--ink-soft);">ไม่มีรายการขึ้นกะในวันที่ ${escapeHtml(targetDate)}</div>`;
  document.getElementById("wkDailySportTableBody").innerHTML = table2.length
    ? table2.join("")
    : `<tr><td colspan="7" style="text-align:center; padding:18px; color:var(--ink-soft);">ไม่มีรายการขึ้นกะในวันที่ ${escapeHtml(targetDate)}</td></tr>`;
}

export function renderExplorerTable(enriched) {
  const eng = document.getElementById("wkExplorerEngSelect").value;
  const mo = document.getElementById("wkExplorerMonthSelect").value;
  const list = enriched.filter(e => {
    if (!e.assign || e.assign.trim() === "NOC VSS.") return false;
    if (eng && !hasEngineer(e.assign, eng)) return false;
    if (mo && mo !== "ALL" && e.broadcastMonth !== mo) return false;
    return true;
  });

  document.getElementById("wkExplorerCount").textContent = `${list.length.toLocaleString()} รายการ`;
  document.getElementById("wkExplorerTableBody").innerHTML = list.map(e => `
    <tr>
      <td style="font-family:var(--mono); font-weight:600;">${escapeHtml(e.broadcastDate)}</td>
      <td style="font-family:var(--mono);">${escapeHtml(e.start)} - ${escapeHtml(e.end)}</td>
      <td><span class="badge Issue">เข้า ${fmtNormHrs(e.checkIn)} (+${e.prep}h)</span></td>
      <td><span class="ch-pill">${escapeHtml(e.channelLabel)}</span></td>
      <td style="font-weight:700; color:var(--blue);">${escapeHtml(e.name)}</td>
      <td>${escapeHtml(e.feed)}</td>
      <td style="font-size:12px;">${escapeHtml(e.assign)}</td>
    </tr>
  `).join("");
}

export function switchWorkloadSubTab(subtabId) {
  document.querySelectorAll("#workloadSubTabs .seg-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.subtab === subtabId);
  });
  document.querySelectorAll(".workload-subpanel").forEach(p => {
    p.style.display = p.id === `subtab-${subtabId}` ? "flex" : "none";
  });
  requestAnimationFrame(() => {
    if (appState.charts.workloadMonthly) appState.charts.workloadMonthly.resize();
    if (appState.charts.workloadTrend) appState.charts.workloadTrend.resize();
  });
}

export function exportWorkloadExcel() {
  if (typeof XLSX === "undefined") {
    showToast("ไม่พบไลบรารี SheetJS สำหรับส่งออก Excel", true);
    return;
  }
  const enriched = appState.records.map(enrichRecord);
  const activeMonths = [...new Set(enriched.map(e => e.broadcastMonth).filter(m => /^\d{4}-\d{2}$/.test(m)))].sort();
  if (activeMonths.length === 0) {
    showToast("⚠️ ยังไม่มีข้อมูลตารางงานสำหรับส่งออก Excel", true);
    return;
  }

  const rows = ENGINEERS.map(eng => {
    const row = { "Engineer Name": eng };
    activeMonths.forEach(ym => {
      const st = computeEngineerPeriod(enriched, eng, ym);
      row[`${ym} Day (hrs)`] = st.dayHrs;
      row[`${ym} Night (hrs)`] = st.nightHrs;
      row[`${ym} Total (hrs)`] = st.totalHrs;
    });
    const sAll = computeEngineerPeriod(enriched, eng, "ALL");
    row["Total All Months Day (hrs)"] = sAll.dayHrs;
    row["Total All Months Night (hrs)"] = sAll.nightHrs;
    row["Total All Months (hrs)"] = sAll.totalHrs;
    row["Active Days"] = sAll.activeDays;
    return row;
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Engineer_Monthly_Hours");
  XLSX.writeFile(wb, `AIS_PLAY_Engineer_Monthly_Workload_${getCurrentThaiDateISO()}.xlsx`);
  showToast("ดาวน์โหลดไฟล์ Excel สรุปชั่วโมงทำงาน (ครบทุกเดือน) เรียบร้อยแล้ว");
}

/* ===== 5. DATA ENTRY, REPORT & TRASH VIEWS ===== */
export function getFiltered() {
  const q = document.getElementById("searchBox").value.trim().toLowerCase();
  const st = document.getElementById("statusFilter").value;
  const from = document.getElementById("filterFrom").value;
  const to = document.getElementById("filterTo").value;

  return appState.records.filter(r => {
    if (st && (r.status || "Pass") !== st) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    if (q) {
      const hay = `${r.date} ${getChannelLabel(r)} ${r.name} ${r.feed} ${r.assign} ${r.note || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function exportRecordsExcel() {
  if (typeof XLSX === "undefined") {
    showToast("ไม่พบไลบรารี SheetJS สำหรับส่งออก Excel", true);
    return;
  }
  const list = getFiltered();
  const rows = list.map(r => ({
    "Date": r.date,
    "Start": r.start,
    "End": r.end,
    "Channel": getChannelLabel(r),
    "League / Competition": r.name,
    "Feed / Match": r.feed,
    "Assigned Engineer": r.assign,
    "Status": r.status || "Pass",
    "Note": r.note || ""
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Live_Event_Feeds");
  XLSX.writeFile(wb, `AIS_PLAY_Live_Event_Records_${getCurrentThaiDateISO()}.xlsx`);
  showToast(`ดาวน์โหลดตารางรายการแข่งขัน (${rows.length.toLocaleString()} รายการ) เรียบร้อยแล้ว`);
}

export function renderTable() {
  const list = getFiltered();
  const total = list.length;
  const sizeVal = appState.entryPageSize;
  const pageSize = sizeVal === "ALL" ? Math.max(1, total) : (parseInt(sizeVal, 10) || 100);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (appState.entryPage > totalPages) appState.entryPage = totalPages;
  if (appState.entryPage < 1) appState.entryPage = 1;

  const startIdx = sizeVal === "ALL" ? 0 : (appState.entryPage - 1) * pageSize;
  const pageItems = sizeVal === "ALL" ? list : list.slice(startIdx, startIdx + pageSize);

  document.getElementById("entryCountLabel").textContent = `พบ ${total.toLocaleString()} รายการ`;
  const pageInfoEl = document.getElementById("entryPageInfo");
  if (pageInfoEl) {
    pageInfoEl.textContent = total === 0
      ? "แสดง 0 รายการ"
      : `หน้า ${appState.entryPage} / ${totalPages} • แสดง ${(startIdx + 1).toLocaleString()}–${(startIdx + pageItems.length).toLocaleString()} จาก ${total.toLocaleString()} รายการ`;
  }
  const prevBtn = document.getElementById("entryPrevPageBtn");
  const nextBtn = document.getElementById("entryNextPageBtn");
  if (prevBtn) prevBtn.disabled = appState.entryPage <= 1 || sizeVal === "ALL";
  if (nextBtn) nextBtn.disabled = appState.entryPage >= totalPages || sizeVal === "ALL";

  document.getElementById("tableBody").innerHTML = pageItems.length ? pageItems.map(r => {
    const st = r.status || "Pass";
    return `
      <tr>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(r.date)}</td>
        <td style="font-family:var(--mono); white-space:nowrap;">${escapeHtml(r.start)}-${escapeHtml(r.end)}</td>
        <td><span class="ch-pill">${escapeHtml(getChannelLabel(r))}</span></td>
        <td style="font-weight:600; color:var(--blue);">${escapeHtml(r.name)}</td>
        <td>
          <div>${escapeHtml(r.feed)}</div>
          ${r.note ? `<div style="font-size:11px; color:var(--issue); margin-top:2px;">📝 ${escapeHtml(r.note)}</div>` : ""}
        </td>
        <td style="font-weight:600;">${escapeHtml(r.assign)}</td>
        <td>
          <select class="status-inline-select ${escapeHtml(st)}" data-id="${escapeHtml(r.id)}" aria-label="เปลี่ยนสถานะด่วน">
            <option value="Pass" ${st === "Pass" ? "selected" : ""}>Pass</option>
            <option value="Fix" ${st === "Fix" ? "selected" : ""}>Fix</option>
            <option value="Issue" ${st === "Issue" ? "selected" : ""}>Issue</option>
            <option value="Wait" ${st === "Wait" || st === "Pending" ? "selected" : ""}>Wait</option>
          </select>
        </td>
        <td style="white-space:nowrap; display:flex; gap:4px;">
          <button type="button" class="btn sm ghost row-edit-btn" data-id="${escapeHtml(r.id)}" title="แก้ไขรายละเอียด/หมายเหตุ">✏️</button>
          <button type="button" class="btn sm ghost row-del-btn" data-id="${escapeHtml(r.id)}" title="ย้ายไปถังขยะ">🗑️</button>
        </td>
      </tr>
    `;
  }).join("") : `<tr><td colspan="8" style="text-align:center; padding:24px; color:var(--ink-soft);">ไม่มีข้อมูลตามเงื่อนไข (0 รายการ) — กดปุ่ม <strong>🔄 ดึงข้อมูล</strong> เพื่อซิงก์จาก Google Sheet</td></tr>`;
}

export function bindDelegatedTableEvents() {
  const tableBody = document.getElementById("tableBody");
  if (tableBody && !tableBody.dataset.delegated) {
    tableBody.dataset.delegated = "1";

    // Inline quick status change
    tableBody.addEventListener("change", async e => {
      const sel = e.target.closest(".status-inline-select");
      if (!sel) return;
      const id = sel.dataset.id;
      const newStatus = sel.value || "Pass";
      sel.className = `status-inline-select ${newStatus}`;

      const item = appState.allRecords.find(x => x.id === id);
      if (!item) return;
      item.status = newStatus;
      item.updatedAt = new Date().toISOString();
      saveLocal();
      splitRecords();
      updateDashboard();
      renderReport();
      showToast(`✅ อัปเดตสถานะเป็น "${newStatus}" แล้ว`);

      if (db && appState.currentUser) {
        try {
          const payload = { status: newStatus, updatedAt: item.updatedAt, updatedBy: appState.currentUser.email || "" };
          await db.collection("feeds").doc(id).set(payload, { merge: true });
          const snapDoc = appState.firestoreSnapshotMap.get(id);
          if (snapDoc) snapDoc.status = newStatus;
        } catch (err) {
          showToast("⚠️ อัปเดตในเครื่องแล้ว แต่บันทึกสถานะขึ้น Firestore ไม่สำเร็จ: " + formatFirebaseError(err), true);
        }
      }
    });

    // Edit & Trash actions
    tableBody.addEventListener("click", async e => {
      const editBtn = e.target.closest(".row-edit-btn");
      if (editBtn) {
        const item = appState.allRecords.find(x => x.id === editBtn.dataset.id);
        if (!item) return;
        appState.editingId = item.id;
        document.getElementById("f_date").value = item.date || "";
        document.getElementById("f_channel").value = item.channel || "";
        document.getElementById("f_name").value = item.name || "";
        document.getElementById("f_feed").value = item.feed || "";
        document.getElementById("f_start").value = item.start || "";
        document.getElementById("f_end").value = item.end || "";
        document.getElementById("f_assign").value = item.assign || "";
        document.getElementById("f_status").value = item.status || "Pass";
        document.getElementById("f_note").value = item.note || "";
        document.getElementById("saveRowBtn").textContent = "💾 บันทึกการแก้ไข";
        document.getElementById("cancelEditBtn").style.display = "inline-flex";
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const delBtn = e.target.closest(".row-del-btn");
      if (delBtn) {
        const item = appState.allRecords.find(x => x.id === delBtn.dataset.id);
        if (!item) return;
        item.isDeleted = true;
        item.deletedAt = new Date().toISOString();
        saveLocal();
        splitRecords();
        refreshAllViews();
        showToast("ย้ายรายการไปถังขยะแล้ว");
        if (db && appState.currentUser) {
          try {
            await db.collection("feeds").doc(item.id).set({ isDeleted: true, deletedAt: item.deletedAt }, { merge: true });
            const snapDoc = appState.firestoreSnapshotMap.get(item.id);
            if (snapDoc) snapDoc.isDeleted = true;
          } catch (err) {
            showToast("⚠️ บันทึกถังขยะขึ้น Cloud ไม่สำเร็จ: " + formatFirebaseError(err), true);
          }
        }
      }
    });
  }

  const trashBody = document.getElementById("trashTableBody");
  if (trashBody && !trashBody.dataset.delegated) {
    trashBody.dataset.delegated = "1";
    trashBody.addEventListener("click", async e => {
      const restoreBtn = e.target.closest(".restore-btn");
      if (restoreBtn) {
        const item = appState.allRecords.find(x => x.id === restoreBtn.dataset.id);
        if (!item) return;
        item.isDeleted = false;
        item.isTrash = false;
        saveLocal();
        splitRecords();
        refreshAllViews();
        showToast("กู้คืนรายการเรียบร้อยแล้ว");
        if (db && appState.currentUser) {
          try {
            await db.collection("feeds").doc(item.id).set({ isDeleted: false }, { merge: true });
            const snapDoc = appState.firestoreSnapshotMap.get(item.id);
            if (snapDoc) snapDoc.isDeleted = false;
          } catch (err) {
            showToast("⚠️ ซิงก์การกู้คืนขึ้น Cloud ไม่สำเร็จ: " + formatFirebaseError(err), true);
          }
        }
        return;
      }

      const permBtn = e.target.closest(".perm-del-btn");
      if (permBtn) {
        const id = permBtn.dataset.id;
        appState.allRecords = appState.allRecords.filter(x => x.id !== id);
        saveLocal();
        splitRecords();
        refreshAllViews();
        if (db && appState.currentUser) {
          try {
            await db.collection("feeds").doc(id).delete();
            appState.firestoreSnapshotMap.delete(id);
            showToast("ลบรายการออกจากระบบและ Firestore ถาวรแล้ว");
          } catch (err) {
            showToast("⚠️ ลบในเครื่องแล้ว แต่ลบจาก Firestore ไม่สำเร็จ: " + formatFirebaseError(err), true);
          }
        } else {
          showToast("ลบรายการอย่างถาวรในเครื่องแล้ว");
        }
      }
    });
  }
}

export function populateReportWeekAndChannelOptions() {
  const weekSel = document.getElementById("reportWeekSelect");
  if (weekSel) {
    const weekCounts = {};
    appState.records.forEach(r => {
      if (!r.date) return;
      const mon = toISO(startOfWeek(parseISO(r.date)));
      weekCounts[mon] = (weekCounts[mon] || 0) + 1;
    });
    const curStart = appState.reportWeekAnchor ? toISO(appState.reportWeekAnchor) : "";
    if (curStart && !weekCounts[curStart]) {
      weekCounts[curStart] = 0;
    }
    const sortedMondays = Object.keys(weekCounts).sort();
    weekSel.innerHTML = sortedMondays.map(monIso => {
      const mDt = parseISO(monIso);
      const sDt = addDaysDate(mDt, 6);
      const cnt = weekCounts[monIso] || 0;
      const lbl = `📅 ${thaiShort(mDt)} - ${thaiShort(sDt)} ${sDt.getFullYear()} (${cnt} ฟีด)`;
      return `<option value="${monIso}" ${monIso === curStart ? "selected" : ""}>${lbl}</option>`;
    }).join("");
  }
}

function getReportCurrentSelection() {
  if (!appState.reportWeekAnchor) initWeekAnchors(false);
  if (appState.reportPeriod === "week") {
    const start = toISO(appState.reportWeekAnchor);
    const endDt = addDaysDate(appState.reportWeekAnchor, 6);
    const end = toISO(endDt);
    const label = `สัปดาห์ ${thaiShort(appState.reportWeekAnchor)} - ${thaiShort(endDt)} ${endDt.getFullYear()}`;
    return {
      label,
      start,
      endDt,
      list: appState.records.filter(r => r.date >= start && r.date <= end)
    };
  }
  if (appState.reportPeriod === "range") {
    const f = document.getElementById("reportFrom").value;
    const t = document.getElementById("reportTo").value;
    return {
      label: `ช่วงวันที่ ${f || "-"} ถึง ${t || "-"}`,
      list: appState.records.filter(r => (!f || r.date >= f) && (!t || r.date <= t))
    };
  }
  return {
    label: `ทั้งหมด ${appState.records.length.toLocaleString()} รายการ`,
    list: appState.records
  };
}

export function renderReport() {
  if (!appState.reportWeekAnchor) initWeekAnchors(false);
  populateReportWeekAndChannelOptions();

  const sel = getReportCurrentSelection();
  const list = sel.list;

  if (appState.reportPeriod === "week" && sel.start && sel.endDt) {
    const rPicker = document.getElementById("reportWeekDatePicker");
    if (rPicker) rPicker.value = sel.start;
    const rWeekSel = document.getElementById("reportWeekSelect");
    if (rWeekSel) rWeekSel.value = sel.start;
    document.getElementById("reportWeekLabel").textContent = `${thaiShort(appState.reportWeekAnchor)} - ${thaiShort(sel.endDt)} ${sel.endDt.getFullYear()}`;
  }
  document.getElementById("reportSubTitle").textContent = `AIS PLAY Live Event Operations • ${sel.label}`;

  const passCount = list.filter(r => (r.status || "Pass") === "Pass").length;
  const passPct = list.length > 0 ? Math.round((passCount / list.length) * 100) : 100;
  document.getElementById("reportTotalChip").textContent = `${list.length.toLocaleString()} รายการ`;
  document.getElementById("reportPassChip").textContent = `Pass ${passPct}%`;
  document.getElementById("reportTableBody").innerHTML = list.map(r => `
    <tr>
      <td style="font-family:var(--mono);">${escapeHtml(r.date)}</td>
      <td style="font-family:var(--mono);">${escapeHtml(r.start)}-${escapeHtml(r.end)}</td>
      <td><span class="ch-pill">${escapeHtml(getChannelLabel(r))}</span></td>
      <td style="font-weight:600;">${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.feed)}${r.note ? ` <span style="font-size:11px; color:var(--issue);">(${escapeHtml(r.note)})</span>` : ""}</td>
      <td>${escapeHtml(r.assign)}</td>
      <td><span class="badge ${escapeHtml(r.status || 'Pass')}">${escapeHtml(r.status || 'Pass')}</span></td>
    </tr>
  `).join("");
}

export function copyShiftReportSummary() {
  const { label, list } = getReportCurrentSelection();
  const total = list.length;
  const pass = list.filter(r => (r.status || "Pass") === "Pass").length;
  const fix = list.filter(r => r.status === "Fix").length;
  const issue = list.filter(r => r.status === "Issue").length;
  const wait = list.filter(r => r.status === "Wait" || r.status === "Pending").length;
  const passPct = total > 0 ? Math.round((pass / total) * 100) : 100;

  const incidents = list.filter(r => (r.status || "Pass") !== "Pass");
  const lines = [
    `📡 สรุปรายงานการถ่ายทอดสด AIS PLAY (${label})`,
    `• รายการทั้งหมด: ${total.toLocaleString()} ฟีด`,
    `• ปกติ (Pass): ${pass.toLocaleString()} (${passPct}%) | แก้ไขแล้ว (Fix): ${fix} | พบปัญหา (Issue): ${issue} | รอตรวจ (Wait): ${wait}`
  ];

  if (incidents.length > 0) {
    lines.push(`\n⚠️ รายการที่ต้องติดตาม / แก้ไข (${incidents.length} รายการ):`);
    incidents.slice(0, 25).forEach((r, idx) => {
      const notePart = r.note ? ` — หมายเหตุ: ${r.note}` : "";
      lines.push(`${idx + 1}. [${r.status}] ${r.date} ${r.start}-${r.end} | ${getChannelLabel(r)} | ${r.feed} (${r.assign})${notePart}`);
    });
  } else if (total > 0) {
    lines.push(`✅ สัญญาณออกอากาศปกติครบ 100% ไม่พบเหตุขัดข้อง`);
  }

  const text = lines.join("\n");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
  showToast("📋 คัดลอกข้อความสรุปรายงานลง Clipboard แล้ว พร้อมวางส่ง LINE / Teams!");
}

export function renderTrash() {
  document.getElementById("trashTableBody").innerHTML = appState.trashRecords.length ? appState.trashRecords.map(r => `
    <tr>
      <td style="font-family:var(--mono);">${escapeHtml(r.date)}</td>
      <td><span class="ch-pill">${escapeHtml(getChannelLabel(r))}</span></td>
      <td>${escapeHtml(r.name)}</td>
      <td>${escapeHtml(r.feed)}</td>
      <td>${escapeHtml(r.assign)}</td>
      <td style="display:flex; gap:6px;">
        <button type="button" class="btn sm primary restore-btn" data-id="${escapeHtml(r.id)}">กู้คืน</button>
        <button type="button" class="btn sm danger perm-del-btn" data-id="${escapeHtml(r.id)}">ลบถาวร</button>
      </td>
    </tr>
  `).join("") : `<tr><td colspan="6" style="text-align:center; color:var(--ink-soft);">ถังขยะว่างเปล่า</td></tr>`;
}

/* ===== 6. LIVE WORLD CLOCKS & BROADCAST TIME CONVERTER ===== */
export function getZoneParts(dateObj, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  const parts = {};
  fmt.formatToParts(dateObj).forEach(p => { parts[p.type] = p.value; });
  const h = parts.hour === "24" ? "00" : parts.hour;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(h),
    minute: Number(parts.minute),
    second: Number(parts.second),
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    hms: `${h}:${parts.minute}:${parts.second}`,
    hm: `${h}:${parts.minute}`
  };
}

export function getZoneOffsetMinutes(dateObj, timeZone) {
  const utcP = getZoneParts(dateObj, "UTC");
  const tzP = getZoneParts(dateObj, timeZone);
  const utcMs = Date.UTC(utcP.year, utcP.month - 1, utcP.day, utcP.hour, utcP.minute, utcP.second);
  const tzMs = Date.UTC(tzP.year, tzP.month - 1, tzP.day, tzP.hour, tzP.minute, tzP.second);
  return Math.round((tzMs - utcMs) / 60000);
}

export function formatOffsetLabel(offsetMins) {
  const sign = offsetMins >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMins);
  const hh = Math.floor(abs / 60);
  const mm = abs % 60;
  return mm > 0 ? `UTC${sign}${hh}:${pad(mm)}` : `UTC${sign}${hh}`;
}

export function zonedWallTimeToEpoch(isoDateStr, hmStr, sourceZone) {
  const [y, m, d] = (isoDateStr || getCurrentThaiDateISO()).split("-").map(Number);
  const [hh, mm] = (hmStr || "20:00").split(":").map(Number);
  const approxUtc = new Date(Date.UTC(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0));
  const offset1 = getZoneOffsetMinutes(approxUtc, sourceZone);
  const candidate = new Date(approxUtc.getTime() - offset1 * 60000);
  const offset2 = getZoneOffsetMinutes(candidate, sourceZone);
  return new Date(approxUtc.getTime() - offset2 * 60000);
}

export function formatThaiDateReadable(isoDateStr) {
  const dt = parseISO(isoDateStr);
  if (!dt) return isoDateStr;
  const dow = DAYS_TH[(dt.getDay() + 6) % 7];
  return `วัน${dow}ที่ ${dt.getDate()} ${THAI_MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function tickWorldClocks() {
  const now = new Date();
  const bkk = getZoneParts(now, "Asia/Bangkok");
  const utc = getZoneParts(now, "UTC");
  const lon = getZoneParts(now, "Europe/London");
  const par = getZoneParts(now, "Europe/Paris");
  const ruh = getZoneParts(now, "Asia/Riyadh");
  const tyo = getZoneParts(now, "Asia/Tokyo");

  const topThai = document.getElementById("topClockThaiVal");
  const topUtc = document.getElementById("topClockUtcVal");
  const topCust = document.getElementById("topClockCustomVal");
  const topCustTag = document.getElementById("topClockCustomTag");
  const topSel = document.getElementById("topClockZoneSelect");

  if (topThai) topThai.textContent = bkk.hms;
  if (topUtc) topUtc.textContent = utc.hms;
  if (topSel && topCust) {
    const selZone = topSel.value || "Europe/Paris";
    const custParts = getZoneParts(now, selZone);
    topCust.textContent = custParts.hms;
    const opt = topSel.options[topSel.selectedIndex];
    if (topCustTag && opt && opt.dataset.short) {
      topCustTag.textContent = opt.dataset.short;
    }
  }

  const setCard = (suffix, parts, zone) => {
    const tEl = document.getElementById(`wcCardTime_${suffix}`);
    const dEl = document.getElementById(`wcCardDate_${suffix}`);
    const oEl = document.getElementById(`wcCardOffset_${suffix}`);
    if (tEl) tEl.textContent = parts.hms;
    if (dEl) dEl.textContent = formatThaiDateReadable(parts.isoDate);
    if (oEl && zone) oEl.textContent = formatOffsetLabel(getZoneOffsetMinutes(now, zone));
  };
  setCard("BKK", bkk, "Asia/Bangkok");
  setCard("UTC", utc, "UTC");
  setCard("LON", lon, "Europe/London");
  setCard("PAR", par, "Europe/Paris");
  setCard("RUH", ruh, "Asia/Riyadh");
  setCard("TYO", tyo, "Asia/Tokyo");
}

export function renderWorldClock24hMatrix(isoDateStr, srcZone, activeHour) {
  const tbody = document.getElementById("wcMatrixTableBody");
  const hdr = document.getElementById("wcMatrixSourceHeader");
  if (!tbody) return;
  if (hdr) {
    const sel = document.getElementById("wcSourceZone");
    hdr.textContent = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent.split("(")[0].trim() : srcZone;
  }
  const rows = [];
  for (let h = 0; h < 24; h++) {
    const hm = `${pad(h)}:00`;
    const ep = zonedWallTimeToEpoch(isoDateStr, hm, srcZone);
    const u = getZoneParts(ep, "UTC");
    const b = getZoneParts(ep, "Asia/Bangkok");
    const pre = getZoneParts(new Date(ep.getTime() - 2 * 3600000), "Asia/Bangkok");
    const nextDayTag = b.isoDate > isoDateStr ? ' <span class="badge Issue" style="font-size:10px; padding:1px 6px;">+1 วัน</span>' : '';
    const isSelected = h === activeHour;
    rows.push(`
      <tr style="${isSelected ? 'background:var(--blue-soft); font-weight:800;' : ''}">
        <td style="font-family:var(--mono); font-weight:700;">${hm}</td>
        <td style="font-family:var(--mono);">${u.hm} UTC</td>
        <td style="font-family:var(--mono); color:var(--blue); font-weight:700;">${b.hm} น.${nextDayTag}</td>
        <td style="font-family:var(--mono); color:var(--pass);">${pre.hm} น.</td>
      </tr>
    `);
  }
  tbody.innerHTML = rows.join("");
}

export function renderWorldClockBatch(isoDateStr, srcZone) {
  const inputEl = document.getElementById("wcBatchInput");
  const tbody = document.getElementById("wcBatchTableBody");
  if (!inputEl || !tbody) return;
  if (!inputEl.value.trim()) {
    inputEl.value = "18:45 UEFA Champions League Match 1\n20:00 Premier League Highlight Match\n21:00 LaLiga / Serie A Big Match";
  }
  const lines = inputEl.value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  tbody.innerHTML = lines.map(line => {
    const m = line.match(/(\d{1,2}[:.]\d{2})\s*(.*)/);
    if (!m) {
      return `<tr><td colspan="4" style="color:var(--ink-soft);">${escapeHtml(line)}</td></tr>`;
    }
    const rawHm = m[1].replace(".", ":");
    const [hh, mm] = rawHm.split(":");
    const hm = `${pad(hh)}:${mm}`;
    const title = m[2] || "รายการถ่ายทอดสด";
    const ep = zonedWallTimeToEpoch(isoDateStr, hm, srcZone);
    const bkk = getZoneParts(ep, "Asia/Bangkok");
    const pre = getZoneParts(new Date(ep.getTime() - 2 * 3600000), "Asia/Bangkok");
    const dayBadge = bkk.isoDate > isoDateStr ? ' <span class="badge Issue" style="font-size:10px; padding:1px 6px;">+1 วัน (' + bkk.isoDate.slice(5) + ')</span>' : '';
    return `
      <tr>
        <td style="font-family:var(--mono); font-weight:700;">${hm}</td>
        <td>${escapeHtml(title)}</td>
        <td style="font-family:var(--mono); font-weight:800; color:var(--blue);">${bkk.hm} น.${dayBadge}</td>
        <td style="font-family:var(--mono); font-weight:700; color:var(--pass);">${pre.hm} น.</td>
      </tr>
    `;
  }).join("");
}

export function updateWorldTimeCalculator() {
  const dateInput = document.getElementById("wcInputDate");
  const timeInput = document.getElementById("wcInputTime");
  const srcSelect = document.getElementById("wcSourceZone");
  const tgtSelect = document.getElementById("wcTargetZone");
  if (!dateInput || !timeInput || !srcSelect || !tgtSelect) return;

  if (!dateInput.value) {
    dateInput.value = getZoneParts(new Date(), "Asia/Bangkok").isoDate;
  }

  const srcZone = srcSelect.value || "Europe/Paris";
  const tgtZone = tgtSelect.value || "Asia/Bangkok";
  const epoch = zonedWallTimeToEpoch(dateInput.value, timeInput.value || "20:00", srcZone);

  const srcParts = getZoneParts(epoch, srcZone);
  const tgtParts = getZoneParts(epoch, tgtZone);
  const bkkParts = getZoneParts(epoch, "Asia/Bangkok");
  const utcParts = getZoneParts(epoch, "UTC");
  const lonParts = getZoneParts(epoch, "Europe/London");
  const parParts = getZoneParts(epoch, "Europe/Paris");

  const srcOffset = getZoneOffsetMinutes(epoch, srcZone);
  const tgtOffset = getZoneOffsetMinutes(epoch, tgtZone);
  const diffHrs = (tgtOffset - srcOffset) / 60;
  const diffSign = diffHrs >= 0 ? "+" : "";

  const tgtOptionText = tgtSelect.options[tgtSelect.selectedIndex]?.textContent || tgtZone;
  document.getElementById("wcResultTargetLabel").textContent = `🎯 เวลาในโซนปลายทาง (${tgtOptionText})`;
  document.getElementById("wcResultMainTime").textContent = `${tgtParts.hm} น.`;
  document.getElementById("wcResultMainDate").textContent = `${formatThaiDateReadable(tgtParts.isoDate)} (${tgtParts.isoDate})`;
  document.getElementById("wcResultHourDiffLabel").textContent = `ต่างจากต้นทาง ${diffSign}${diffHrs} ชม. (${formatOffsetLabel(srcOffset)} ➔ ${formatOffsetLabel(tgtOffset)})`;

  const dayDiffBadge = document.getElementById("wcResultDayDiffBadge");
  if (tgtParts.isoDate > srcParts.isoDate) {
    dayDiffBadge.className = "badge Issue";
    dayDiffBadge.textContent = "🌙 ข้ามเที่ยงคืน (+1 วันถัดไป)";
  } else if (tgtParts.isoDate < srcParts.isoDate) {
    dayDiffBadge.className = "badge Fix";
    dayDiffBadge.textContent = "⏪ ย้อนกลับ (-1 วันก่อนหน้า)";
  } else {
    dayDiffBadge.className = "badge Pass";
    dayDiffBadge.textContent = "☀️ วันเดียวกันกับต้นทาง";
  }

  document.getElementById("wcQuickBkk").textContent = `${bkkParts.hm} (${bkkParts.isoDate.slice(5)})`;
  document.getElementById("wcQuickUtc").textContent = `${utcParts.hm} (${utcParts.isoDate.slice(5)})`;
  document.getElementById("wcQuickLon").textContent = `${lonParts.hm} (${lonParts.isoDate.slice(5)})`;
  document.getElementById("wcQuickPar").textContent = `${parParts.hm} (${parParts.isoDate.slice(5)})`;

  const preIntl = getZoneParts(new Date(epoch.getTime() - 2 * 3600000), "Asia/Bangkok");
  const preThai = getZoneParts(new Date(epoch.getTime() - 4 * 3600000), "Asia/Bangkok");
  const preAsian = getZoneParts(new Date(epoch.getTime() - 1 * 3600000), "Asia/Bangkok");

  document.getElementById("wcPrecheckIntl").textContent = `${preIntl.hm} น.`;
  document.getElementById("wcPrecheckIntlDate").textContent = formatThaiDateReadable(preIntl.isoDate);
  document.getElementById("wcPrecheckThai").textContent = `${preThai.hm} น.`;
  document.getElementById("wcPrecheckThaiDate").textContent = formatThaiDateReadable(preThai.isoDate);
  document.getElementById("wcPrecheckAsian").textContent = `${preAsian.hm} น.`;
  document.getElementById("wcPrecheckAsianDate").textContent = formatThaiDateReadable(preAsian.isoDate);

  renderWorldClock24hMatrix(dateInput.value, srcZone, srcParts.hour);
  renderWorldClockBatch(dateInput.value, srcZone);
}

export function refreshAllViews() {
  updateDashboard();
  renderWorkloadModule();
  renderTable();
  renderReport();
  renderTrash();
}
