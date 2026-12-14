/* ===== MAIN APPLICATION ENTRY POINT & EVENT BINDINGS (index.html) ===== */

import { auth, db, isLocalPreviewHost, formatFirebaseError, applyStoredTheme, toggleDarkTheme } from "./firebase-config.js";
import {
  appState,
  LS_CLEARED_KEY,
  showToast,
  toISO,
  normalizeRecord,
  parseISO,
  startOfWeek,
  addDaysDate,
  addDays,
  getChannelLabel,
  getAvailableMonths,
  getCurrentThaiDateISO,
  initData,
  saveLocal,
  splitRecords
} from "./state.js";
import {
  captureElementAsImage,
  enrichRecord,
  updateDashboard,
  renderWorkloadModule,
  renderDailyShiftSubTabs,
  renderExplorerTable,
  switchWorkloadSubTab,
  exportWorkloadExcel,
  exportRecordsExcel,
  getFiltered,
  renderTable,
  bindDelegatedTableEvents,
  renderReport,
  copyShiftReportSummary,
  renderTrash,
  getZoneParts,
  tickWorldClocks,
  updateWorldTimeCalculator,
  refreshAllViews
} from "./schedule.js";
import {
  startListeningFirestore,
  startSyncWithPreview,
  confirmSyncFromPreview,
  closeSyncPreviewModal,
  switchSyncPreviewTab,
  refreshPreviewDeltaHint,
  uploadRecordsToFirestore,
  executeClearDatabase,
  hideSyncErrorBanner
} from "./sync.js";

window.addEventListener("DOMContentLoaded", () => {
  applyStoredTheme();
  bindDelegatedTableEvents();
  initData();
  refreshAllViews();

  // Authentication UI & Firebase Auth State Listener
  const loginGate = document.getElementById("loginGate");
  const appRoot = document.getElementById("appRoot");
  const userEmailChip = document.getElementById("userEmailChip");
  const topAuthBtnText = document.getElementById("topAuthBtnText");

  function setLoggedInUI(emailText, isRealUser) {
    loginGate.classList.add("hidden");
    appRoot.classList.remove("app-hidden");
    userEmailChip.textContent = emailText;
    topAuthBtnText.textContent = isRealUser ? emailText : "เข้าสู่ระบบ Firebase";
  }

  function openLoginGate() {
    loginGate.classList.remove("hidden");
    appRoot.classList.add("app-hidden");
  }

  if (auth) {
    auth.onAuthStateChanged(user => {
      appState.currentUser = user;
      if (user) {
        appState.isGuestMode = false;
        setLoggedInUI(user.email, true);
        startListeningFirestore();
      } else if (!appState.isGuestMode) {
        if (isLocalPreviewHost()) {
          setLoggedInUI("Preview Mode (คลิกเพื่อ Login)", false);
        } else {
          openLoginGate();
        }
      }
    });
  } else {
    setLoggedInUI("Offline Mode", false);
  }

  document.getElementById("loginBtn").addEventListener("click", async () => {
    const email = document.getElementById("loginEmail").value.trim();
    const pw = document.getElementById("loginPassword").value;
    const errEl = document.getElementById("loginError");
    errEl.style.display = "none";
    if (!email || !pw) {
      errEl.textContent = "กรุณากรอกอีเมลและรหัสผ่านให้ครบถ้วน";
      errEl.style.display = "block";
      return;
    }
    if (!auth) {
      errEl.textContent = "ไม่สามารถเชื่อมต่อ Firebase Auth ได้ในขณะนี้";
      errEl.style.display = "block";
      return;
    }
    try {
      await auth.signInWithEmailAndPassword(email, pw);
      showToast("✅ เข้าสู่ระบบสำเร็จ: " + email);
    } catch (e) {
      errEl.textContent = "อีเมลหรือรหัสผ่านไม่ถูกต้อง: " + formatFirebaseError(e);
      errEl.style.display = "block";
    }
  });

  document.getElementById("loginPassword").addEventListener("keydown", e => {
    if (e.key === "Enter") document.getElementById("loginBtn").click();
  });

  document.getElementById("logoutBtn").addEventListener("click", async () => {
    appState.isGuestMode = false;
    if (appState.unsubscribeSnapshot) {
      appState.unsubscribeSnapshot();
      appState.unsubscribeSnapshot = null;
    }
    if (auth && appState.currentUser) {
      await auth.signOut();
      showToast("ออกจากระบบเรียบร้อยแล้ว");
    }
    openLoginGate();
  });

  document.getElementById("topAuthBtn").addEventListener("click", openLoginGate);

  // Sync Preview & Validation Modal Controls + Sync Error Banner Controls
  document.getElementById("syncAllSportsBtn").addEventListener("click", startSyncWithPreview);
  document.getElementById("syncErrorRetryBtn")?.addEventListener("click", startSyncWithPreview);
  document.getElementById("syncErrorDismissBtn")?.addEventListener("click", hideSyncErrorBanner);
  document.getElementById("closeSyncPreviewBtn").addEventListener("click", closeSyncPreviewModal);
  document.getElementById("cancelSyncPreviewBtn").addEventListener("click", closeSyncPreviewModal);
  document.getElementById("confirmSyncPreviewBtn").addEventListener("click", confirmSyncFromPreview);
  document.getElementById("spWarnTabBtn").addEventListener("click", () => switchSyncPreviewTab("warnings"));
  document.getElementById("spSampleTabBtn").addEventListener("click", () => switchSyncPreviewTab("sample"));
  ["spPreserveStatusChk", "spRemoveStaleChk", "spForceFullSyncChk"].forEach(id => {
    document.getElementById(id)?.addEventListener("change", refreshPreviewDeltaHint);
  });

  // Clear Firebase Database Modal & Buttons
  const clearDbModal = document.getElementById("clearDbModal");
  function openClearDbModal() {
    const progBox = document.getElementById("clearDbProgressBox");
    if (progBox) progBox.style.display = "none";
    document.getElementById("confirmClearDbBtn").disabled = false;
    clearDbModal.style.display = "flex";
  }
  document.getElementById("clearFirebaseDbBtn").addEventListener("click", openClearDbModal);
  document.getElementById("closeClearDbModalBtn").addEventListener("click", () => { clearDbModal.style.display = "none"; });
  document.getElementById("cancelClearDbBtn").addEventListener("click", () => { clearDbModal.style.display = "none"; });
  document.getElementById("confirmClearDbBtn").addEventListener("click", executeClearDatabase);

  // Main Sidebar Tab Switching
  const viewTitles = {
    dashboard: "📊 ภาพรวมการถ่ายทอดสด (Broadcast Dashboard)",
    workload: "⏱️ ชั่วโมงทำงานและตารางกะวิศวกร (Engineer Workload & Shift Analytics)",
    worldclock: "🌍 นาฬิกาโลกและโปรแกรมแปลงเวลาถ่ายทอดสด (Broadcast World Time Calculator)",
    entry: "📝 บันทึกและจัดการข้อมูลฟีด (Data Entry & Management)",
    report: "📄 ออกรายงานสรุปประจำสัปดาห์/วัน (Broadcast Report)",
    trash: "🗑️ ถังขยะ (Trash)",
    manual: "📖 คู่มือใช้งาน (User Guide)"
  };

  function activateMainView(viewName) {
    document.querySelectorAll(".tab-btn.side-tab-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.view === viewName);
    });
    document.querySelectorAll(".view").forEach(v => {
      v.classList.toggle("active", v.id === `view-${viewName}`);
    });
    document.getElementById("currentViewTitle").textContent = viewTitles[viewName] || "Live Event Report Manager";
    requestAnimationFrame(() => {
      if (viewName === "workload") {
        renderWorkloadModule();
        if (appState.charts.workloadMonthly) appState.charts.workloadMonthly.resize();
        if (appState.charts.workloadTrend) appState.charts.workloadTrend.resize();
      }
      if (viewName === "dashboard") {
        updateDashboard();
        if (appState.charts.byDate) appState.charts.byDate.resize();
        if (appState.charts.byChannel) appState.charts.byChannel.resize();
      }
      if (viewName === "report") renderReport();
      if (viewName === "entry") renderTable();
      if (viewName === "trash") renderTrash();
    });
  }

  document.querySelectorAll(".tab-btn.side-tab-btn[data-view]").forEach(btn => {
    btn.addEventListener("click", () => activateMainView(btn.dataset.view));
  });

  document.getElementById("quickGoWorkloadBtn").addEventListener("click", () => activateMainView("workload"));

  // Dashboard Period Segmented Control
  document.querySelectorAll("#periodSeg .seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      appState.selectedPeriod = btn.dataset.period;
      document.querySelectorAll("#periodSeg .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.getElementById("weekNavWrap").style.display = appState.selectedPeriod === "week" ? "inline-flex" : "none";
      document.getElementById("rangeWrap").style.display = appState.selectedPeriod === "range" ? "inline-flex" : "none";
      updateDashboard();
    });
  });

  document.getElementById("weekPrev").addEventListener("click", () => {
    appState.userSelectedWeek = true;
    appState.weekAnchor = addDaysDate(appState.weekAnchor, -7);
    document.getElementById("weekDatePicker").value = toISO(appState.weekAnchor);
    updateDashboard();
  });

  document.getElementById("weekNext").addEventListener("click", () => {
    appState.userSelectedWeek = true;
    appState.weekAnchor = addDaysDate(appState.weekAnchor, 7);
    document.getElementById("weekDatePicker").value = toISO(appState.weekAnchor);
    updateDashboard();
  });

  document.getElementById("weekDatePicker").addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedWeek = true;
      appState.weekAnchor = startOfWeek(parseISO(e.target.value));
      updateDashboard();
    }
  });

  document.getElementById("rangeStart").addEventListener("change", e => {
    e.target.dataset.userSet = "true";
    updateDashboard();
  });
  document.getElementById("rangeEnd").addEventListener("change", e => {
    e.target.dataset.userSet = "true";
    updateDashboard();
  });
  document.getElementById("chartDateTypeSelect").addEventListener("change", updateDashboard);
  document.getElementById("chartChannelTypeSelect").addEventListener("change", updateDashboard);

  // Screenshot Buttons
  document.getElementById("captureStatBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("statCaptureBlock"), "dashboard_kpi_summary")
  );
  document.getElementById("captureChartDateBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("chartDateCard"), "chart_status_by_date")
  );
  document.getElementById("captureChartChannelBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("chartChannelCard"), "chart_channel_usage")
  );
  document.getElementById("captureFollowupBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("followupCard"), "followup_recent_feeds")
  );
  document.getElementById("dashboardImageBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("dashboardCaptureArea"), "dashboard_full")
  );
  document.getElementById("reportImageBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("reportCaptureArea"), "broadcast_report")
  );

  // Workload Tab Screenshot Buttons
  document.getElementById("captureWkCardsBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkCardsCaptureCard"), "engineer_ranking_cards")
  );
  document.getElementById("captureChartWkMonthlyBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkMonthlyChartCard"), "chart_engineer_monthly_hours")
  );
  document.getElementById("captureWkMonthlyTableBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkMonthlyTableCard"), "table_engineer_monthly_hours")
  );
  document.getElementById("captureChartWkTrendBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkTrendChartCard"), "chart_engineer_multi_month_trend")
  );
  document.getElementById("captureWkTrendTableBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkTrendTableCard"), "table_engineer_multi_month_trend")
  );
  document.getElementById("captureWkDailyContBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkDailyContCard"), "daily_continuous_shift_gantt")
  );
  document.getElementById("captureWkDailySportBtn").addEventListener("click", () =>
    captureElementAsImage(document.getElementById("wkDailySportCard"), "daily_channel_breakdown_gantt")
  );

  // Workload Sub-Tabs & Filters
  document.querySelectorAll("#workloadSubTabs .seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      switchWorkloadSubTab(btn.dataset.subtab);
      renderWorkloadModule();
    });
  });

  document.querySelectorAll("#monthSelectorSeg .seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.month;
      document.querySelectorAll("#monthSelectorSeg .seg-btn").forEach(b => {
        b.classList.toggle("active", b === btn);
      });
      document.getElementById("wkWeekNavWrap").style.display = mode === "WEEK" ? "inline-flex" : "none";
      document.getElementById("wkMonthNavWrap").style.display = mode === "MONTH" ? "inline-flex" : "none";
      if (mode === "WEEK") {
        appState.selectedMonth = "WEEK";
      } else if (mode === "ALL") {
        appState.selectedMonth = "ALL";
      } else {
        const availMonths = getAvailableMonths(appState.records);
        const latestYm = availMonths.length > 0 ? availMonths[availMonths.length - 1] : getCurrentThaiDateISO().slice(0, 7);
        appState.selectedMonthValue = appState.selectedMonthValue || latestYm;
        appState.selectedMonth = appState.selectedMonthValue;
      }
      renderWorkloadModule();
    });
  });

  document.getElementById("wkWeekPrev").addEventListener("click", () => {
    appState.userSelectedWkWeek = true;
    appState.wkWeekAnchor = addDaysDate(appState.wkWeekAnchor, -7);
    renderWorkloadModule();
  });

  document.getElementById("wkWeekNext").addEventListener("click", () => {
    appState.userSelectedWkWeek = true;
    appState.wkWeekAnchor = addDaysDate(appState.wkWeekAnchor, 7);
    renderWorkloadModule();
  });

  document.getElementById("wkWeekDropdown")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedWkWeek = true;
      appState.wkWeekAnchor = startOfWeek(parseISO(e.target.value));
      renderWorkloadModule();
    }
  });

  document.getElementById("wkWeekDatePicker")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedWkWeek = true;
      appState.wkWeekAnchor = startOfWeek(parseISO(e.target.value));
      renderWorkloadModule();
    }
  });

  document.getElementById("wkDynamicMonthSelect")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedMonth = true;
      appState.selectedMonthValue = e.target.value;
      appState.selectedMonth = appState.selectedMonthValue;
      const mp = document.getElementById("wkMonthInputPicker");
      if (mp) mp.value = appState.selectedMonthValue;
      renderWorkloadModule();
    }
  });

  document.getElementById("wkMonthInputPicker")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedMonth = true;
      appState.selectedMonthValue = e.target.value;
      appState.selectedMonth = appState.selectedMonthValue;
      renderWorkloadModule();
    }
  });

  document.querySelectorAll("#wkSportGroupBySeg .seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      appState.wkSportGroupBy = btn.dataset.groupby;
      document.querySelectorAll("#wkSportGroupBySeg .seg-btn").forEach(b => {
        b.classList.toggle("active", b === btn);
      });
      renderDailyShiftSubTabs(appState.records.map(enrichRecord));
    });
  });

  const wkDateInput = document.getElementById("wkDailyDateInput");
  wkDateInput.addEventListener("change", () => {
    wkDateInput.dataset.userSet = "true";
    renderDailyShiftSubTabs(appState.records.map(enrichRecord));
  });
  document.getElementById("wkPrevDayBtn").addEventListener("click", () => {
    wkDateInput.value = addDays(wkDateInput.value, -1);
    wkDateInput.dataset.userSet = "true";
    renderDailyShiftSubTabs(appState.records.map(enrichRecord));
  });
  document.getElementById("wkNextDayBtn").addEventListener("click", () => {
    wkDateInput.value = addDays(wkDateInput.value, 1);
    wkDateInput.dataset.userSet = "true";
    renderDailyShiftSubTabs(appState.records.map(enrichRecord));
  });
  document.getElementById("wkQuickDateBtns")?.addEventListener("click", e => {
    const btn = e.target.closest(".wk-quick-date");
    if (!btn || !btn.dataset.date) return;
    wkDateInput.value = btn.dataset.date;
    wkDateInput.dataset.userSet = "true";
    renderDailyShiftSubTabs(appState.records.map(enrichRecord));
  });
  document.getElementById("f_date")?.addEventListener("change", e => {
    e.target.dataset.userSet = "true";
  });

  document.getElementById("wkExplorerEngSelect").addEventListener("change", () => renderExplorerTable(appState.records.map(enrichRecord)));
  document.getElementById("wkExplorerMonthSelect").addEventListener("change", () => renderExplorerTable(appState.records.map(enrichRecord)));
  document.getElementById("workloadExportXlsxBtn").addEventListener("click", exportWorkloadExcel);

  // Theme Toggle (Persisted across sessions & shared with Equipment Hub)
  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    toggleDarkTheme();
    updateDashboard();
    renderWorkloadModule();
  });

  // World Clock Controls
  document.getElementById("captureWorldClockBtn")?.addEventListener("click", () =>
    captureElementAsImage(document.getElementById("worldClockCaptureCard"), "world-time-calculator")
  );

  ["wcInputDate", "wcInputTime", "wcSourceZone", "wcTargetZone"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("change", updateWorldTimeCalculator);
      el.addEventListener("input", updateWorldTimeCalculator);
    }
  });

  document.querySelectorAll(".wc-preset-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tInput = document.getElementById("wcInputTime");
      if (tInput) {
        tInput.value = btn.dataset.wctime;
        updateWorldTimeCalculator();
      }
    });
  });

  document.getElementById("wcSwapZoneBtn")?.addEventListener("click", () => {
    const s = document.getElementById("wcSourceZone");
    const t = document.getElementById("wcTargetZone");
    if (s && t) {
      const tmp = s.value;
      if (![...t.options].some(o => o.value === s.value)) {
        t.add(new Option(s.options[s.selectedIndex].text, s.value));
      }
      if (![...s.options].some(o => o.value === t.value)) {
        s.add(new Option(t.options[t.selectedIndex].text, t.value));
      }
      s.value = t.value;
      t.value = tmp;
      updateWorldTimeCalculator();
    }
  });

  document.getElementById("wcUseNowBtn")?.addEventListener("click", () => {
    const srcZone = document.getElementById("wcSourceZone")?.value || "UTC";
    const nowParts = getZoneParts(new Date(), srcZone);
    document.getElementById("wcInputDate").value = nowParts.isoDate;
    document.getElementById("wcInputTime").value = nowParts.hm;
    updateWorldTimeCalculator();
  });

  const wcCopyBtn = document.getElementById("wcCopyResultBtn");
  if (wcCopyBtn) {
    wcCopyBtn.addEventListener("click", () => {
      const title = document.getElementById("wcInputMatchTitle")?.value || "รายการถ่ายทอดสด";
      const srcTime = document.getElementById("wcInputTime")?.value || "";
      const srcDate = document.getElementById("wcInputDate")?.value || "";
      const srcZone = document.getElementById("wcSourceZone")?.value || "";
      const mainTime = document.getElementById("wcResultMainTime")?.textContent || "";
      const mainDate = document.getElementById("wcResultMainDate")?.textContent || "";
      const preIntl = document.getElementById("wcPrecheckIntl")?.textContent || "";
      const summary = `📡 สรุปเวลาถ่ายทอดสด: ${title}\n• เวลาต้นทาง (${srcZone}): ${srcDate} เวลา ${srcTime}\n• เวลาประเทศไทย (ICT): ${mainDate} เวลา ${mainTime}\n• เวลาเข้าเตรียมงาน (-2 ชม.): ${preIntl}`;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(summary).catch(() => {});
      }
      wcCopyBtn.textContent = "✅ คัดลอกแล้ว!";
      setTimeout(() => { wcCopyBtn.textContent = "📋 คัดลอกสรุปเวลา"; }, 1800);
    });
  }

  document.getElementById("wcRunBatchBtn")?.addEventListener("click", updateWorldTimeCalculator);
  document.getElementById("wcBatchInput")?.addEventListener("input", updateWorldTimeCalculator);

  ["topClockThaiChip", "topClockUtcChip", "topClockCustomChip"].forEach(id => {
    document.getElementById(id)?.addEventListener("click", () => activateMainView("worldclock"));
  });
  document.getElementById("topClockZoneSelect")?.addEventListener("change", tickWorldClocks);

  tickWorldClocks();
  updateWorldTimeCalculator();
  setInterval(tickWorldClocks, 1000);

  // Manual Print Button in User Guide
  document.getElementById("manualPrintBtn")?.addEventListener("click", () => window.print());

  // Save / Edit Row in Data Entry
  document.getElementById("saveRowBtn").addEventListener("click", async () => {
    const rawItem = {
      id: appState.editingId || ("local_" + Date.now()),
      date: document.getElementById("f_date").value,
      channel: document.getElementById("f_channel").value.trim() || "PLAY SPORTS 1",
      name: document.getElementById("f_name").value.trim() || "THAI LEAGUE 1",
      feed: document.getElementById("f_feed").value.trim() || "New Broadcast Match",
      start: document.getElementById("f_start").value || "18:00",
      end: document.getElementById("f_end").value || "20:00",
      assign: document.getElementById("f_assign").value.trim() || "Kamol K.",
      status: document.getElementById("f_status").value,
      note: document.getElementById("f_note").value.trim(),
      isDeleted: false,
      updatedAt: new Date().toISOString()
    };
    const payload = normalizeRecord(rawItem, appState.allRecords.length);
    if (!payload) {
      showToast("⚠️ กรุณาระบุวันที่และชื่อวิศวกรให้ถูกต้อง", true);
      return;
    }

    try { localStorage.setItem(LS_CLEARED_KEY, "false"); } catch (e) {}

    if (appState.editingId) {
      const idx = appState.allRecords.findIndex(x => x.id === appState.editingId);
      if (idx !== -1) appState.allRecords[idx] = { ...appState.allRecords[idx], ...payload };
      appState.editingId = null;
      document.getElementById("saveRowBtn").textContent = "+ บันทึกรายการ";
      document.getElementById("cancelEditBtn").style.display = "none";
      showToast("แก้ไขรายการเรียบร้อยแล้ว");
    } else {
      appState.allRecords.push(payload);
      showToast("บันทึกรายการใหม่เรียบร้อยแล้ว");
    }

    saveLocal();
    splitRecords();
    refreshAllViews();

    if (db && appState.currentUser) {
      try {
        await db.collection("feeds").doc(payload.id).set(payload, { merge: true });
        appState.firestoreSnapshotMap.set(payload.id, payload);
      } catch (err) {
        showToast("⚠️ บันทึกในเครื่องแล้ว แต่เขียนลง Firestore ไม่สำเร็จ: " + formatFirebaseError(err), true);
      }
    }
  });

  document.getElementById("cancelEditBtn").addEventListener("click", () => {
    appState.editingId = null;
    document.getElementById("saveRowBtn").textContent = "+ บันทึกรายการ";
    document.getElementById("cancelEditBtn").style.display = "none";
  });

  // Search (Debounced) & Filters + Pagination in Data Entry
  let searchDebounceTimer = null;
  document.getElementById("searchBox").addEventListener("input", () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      appState.entryPage = 1;
      renderTable();
    }, 120);
  });
  ["statusFilter", "filterFrom", "filterTo"].forEach(id => {
    document.getElementById(id).addEventListener("change", () => {
      appState.entryPage = 1;
      renderTable();
    });
  });
  document.getElementById("clearFiltersBtn").addEventListener("click", () => {
    document.getElementById("searchBox").value = "";
    document.getElementById("statusFilter").value = "";
    document.getElementById("filterFrom").value = "";
    document.getElementById("filterTo").value = "";
    appState.entryPage = 1;
    renderTable();
  });

  document.getElementById("entryPageSize")?.addEventListener("change", e => {
    appState.entryPageSize = e.target.value || 100;
    appState.entryPage = 1;
    renderTable();
  });
  document.getElementById("entryPrevPageBtn")?.addEventListener("click", () => {
    if (appState.entryPage > 1) {
      appState.entryPage--;
      renderTable();
      document.getElementById("tableScrollWrap")?.scrollTo({ top: 0 });
    }
  });
  document.getElementById("entryNextPageBtn")?.addEventListener("click", () => {
    appState.entryPage++;
    renderTable();
    document.getElementById("tableScrollWrap")?.scrollTo({ top: 0 });
  });

  // Export CSV / XLSX in Data Entry
  document.getElementById("exportCsvBtn").addEventListener("click", () => {
    const list = getFiltered();
    const csv = "\uFEFFDate,Start,End,Channel,League,Feed,Assign,Status,Note\n" +
      list.map(r => `"${r.date}","${r.start}","${r.end}","${getChannelLabel(r)}","${r.name}","${r.feed}","${r.assign}","${r.status || 'Pass'}","${(r.note || '').replace(/"/g, '""')}"`).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = "live_event_records.csv";
    a.click();
  });
  document.getElementById("exportXlsxBtn").addEventListener("click", exportRecordsExcel);

  // Empty Trash (Local + Firestore)
  document.getElementById("emptyTrashBtn").addEventListener("click", async () => {
    const toRemove = [...appState.trashRecords];
    if (toRemove.length === 0) {
      showToast("ถังขยะว่างเปล่าอยู่แล้ว");
      return;
    }
    appState.allRecords = appState.allRecords.filter(r => !r.isDeleted && !r.isTrash);
    saveLocal();
    splitRecords();
    refreshAllViews();

    if (db && appState.currentUser) {
      try {
        let batch = db.batch();
        let op = 0;
        for (const item of toRemove) {
          batch.delete(db.collection("feeds").doc(item.id));
          appState.firestoreSnapshotMap.delete(item.id);
          op++;
          if (op >= 400) {
            await batch.commit();
            batch = db.batch();
            op = 0;
          }
        }
        if (op > 0) await batch.commit();
        showToast(`🗑️ ล้างถังขยะถาวร ${toRemove.length} รายการ (รวม Firestore) เรียบร้อยแล้ว`);
      } catch (err) {
        showToast("⚠️ ล้างในเครื่องแล้ว แต่ลบจาก Firestore ไม่สำเร็จ: " + formatFirebaseError(err), true);
      }
    } else {
      showToast("ล้างถังขยะเรียบร้อยแล้ว");
    }
  });

  // Bulk Paste Modal (Local + Firestore Sync)
  const bulkModal = document.getElementById("bulkModal");
  document.getElementById("openBulkBtn").addEventListener("click", () => { bulkModal.style.display = "flex"; });
  document.getElementById("closeBulkModal").addEventListener("click", () => { bulkModal.style.display = "none"; });
  document.getElementById("cancelBulkBtn").addEventListener("click", () => { bulkModal.style.display = "none"; });
  document.getElementById("confirmBulkBtn").addEventListener("click", async () => {
    const raw = document.getElementById("bulkPasteArea").value.trim();
    const addedItems = [];
    if (raw) {
      const lines = raw.split(/\r?\n/);
      lines.forEach((ln, i) => {
        const cols = ln.split("\t");
        if (cols.length >= 3) {
          const norm = normalizeRecord({
            id: `bulk_${Date.now()}_${i}`,
            date: (cols[0] || getCurrentThaiDateISO()).trim(),
            name: (cols[1] || "THAI LEAGUE 1").trim(),
            feed: (cols[2] || "").trim(),
            channel: (cols[3] || "PLAY SPORTS 1").trim(),
            start: (cols[4] || "18:00").trim(),
            end: (cols[5] || "20:00").trim(),
            assign: (cols[6] || "Kamol K.").trim(),
            status: (cols[7] || "Pass").trim(),
            isDeleted: false,
            updatedAt: new Date().toISOString()
          }, i);
          if (norm) {
            appState.allRecords.push(norm);
            addedItems.push(norm);
          }
        }
      });
      if (addedItems.length > 0) {
        try { localStorage.setItem(LS_CLEARED_KEY, "false"); } catch (e) {}
        saveLocal();
        splitRecords();
        refreshAllViews();
        if (db && appState.currentUser) {
          const res = await uploadRecordsToFirestore(addedItems);
          if (!res.ok) {
            showToast("⚠️ นำเข้าในเครื่องแล้ว แต่ซิงก์ขึ้น Firestore ไม่สำเร็จ: " + res.error, true);
          }
        }
      }
    }
    bulkModal.style.display = "none";
    document.getElementById("bulkPasteArea").value = "";
    showToast(`✅ นำเข้าข้อมูลสำเร็จ ${addedItems.length} รายการ`);
  });

  // Report Period & Week Navigation Controls
  document.querySelectorAll("#reportPeriodSeg .seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      appState.reportPeriod = btn.dataset.rperiod;
      document.querySelectorAll("#reportPeriodSeg .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
      document.getElementById("reportWeekNavWrap").style.display = appState.reportPeriod === "week" ? "inline-flex" : "none";
      document.getElementById("reportRangeWrap").style.display = appState.reportPeriod === "range" ? "inline-flex" : "none";
      renderReport();
    });
  });
  document.getElementById("reportWeekPrev").addEventListener("click", () => {
    appState.userSelectedReportWeek = true;
    appState.reportWeekAnchor = addDaysDate(appState.reportWeekAnchor, -7);
    renderReport();
  });
  document.getElementById("reportWeekNext").addEventListener("click", () => {
    appState.userSelectedReportWeek = true;
    appState.reportWeekAnchor = addDaysDate(appState.reportWeekAnchor, 7);
    renderReport();
  });
  document.getElementById("reportWeekSelect")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedReportWeek = true;
      appState.reportWeekAnchor = startOfWeek(parseISO(e.target.value));
      renderReport();
    }
  });
  document.getElementById("reportWeekDatePicker")?.addEventListener("change", e => {
    if (e.target.value) {
      appState.userSelectedReportWeek = true;
      appState.reportWeekAnchor = startOfWeek(parseISO(e.target.value));
      renderReport();
    }
  });

  document.getElementById("reportApplyBtn").addEventListener("click", renderReport);
  document.getElementById("reportFrom")?.addEventListener("change", e => {
    e.target.dataset.userSet = "true";
    renderReport();
  });
  document.getElementById("reportTo")?.addEventListener("change", e => {
    e.target.dataset.userSet = "true";
    renderReport();
  });
  document.getElementById("reportCopyTextBtn")?.addEventListener("click", copyShiftReportSummary);
  document.getElementById("reportPrintBtn").addEventListener("click", () => window.print());
});
