/* ===== FIREBASE CONFIGURATION, PERSISTENCE & SHARED HELPERS ===== */

export const SHEET_ID = "1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo"; // AIS_PLAY_Engineer_Resource_Precheck_Template.xlsx
export const THEME_STORAGE_KEY = "aisplay_theme_dark";

export const firebaseConfig = {
  apiKey: "AIzaSyBBLvRBaa67AYYpfha3CQRe8Peny4YtlKs",
  authDomain: "live-event-report.firebaseapp.com",
  projectId: "live-event-report",
  storageBucket: "live-event-report.firebasestorage.app",
  messagingSenderId: "1022586400260",
  appId: "1:1022586400260:web:adcbda4202a7daa2decf51"
};

let auth = null;
let db = null;

try {
  if (typeof window !== "undefined" && typeof window.firebase !== "undefined") {
    if (!window.firebase.apps.length) {
      window.firebase.initializeApp(firebaseConfig);
    }
    auth = window.firebase.auth();
    db = window.firebase.firestore();
    // Enable IndexedDB offline persistence to save Firestore read quota across reloads/tabs
    if (db && typeof db.enablePersistence === "function") {
      db.enablePersistence({ synchronizeTabs: true }).catch(() => {
        // Ignore persistence errors in private browsing or unsupported environments
      });
    }
  }
} catch (err) {
  console.warn("Firebase initialization warning:", err);
}

export { auth, db };

export function applyStoredTheme() {
  try {
    const isDark = localStorage.getItem(THEME_STORAGE_KEY) === "1";
    document.documentElement.classList.toggle("theme-dark", isDark);
    const btn = document.getElementById("themeToggleBtn");
    if (btn) btn.textContent = isDark ? "☀️" : "🌙";
  } catch (e) {}
}

export function toggleDarkTheme() {
  const isDark = document.documentElement.classList.toggle("theme-dark");
  try {
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? "1" : "0");
  } catch (e) {}
  const btn = document.getElementById("themeToggleBtn");
  if (btn) btn.textContent = isDark ? "☀️" : "🌙";
  return isDark;
}

export function isLocalPreviewHost() {
  if (typeof location === "undefined") return false;
  return (
    location.protocol === "file:" ||
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1" ||
    location.hostname === "" ||
    location.hostname.includes("googleusercontent")
  );
}

export function formatFirebaseError(err) {
  if (!err) return "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ";
  const code = String(err.code || "").toLowerCase();
  const msg = String(err.message || err);

  if (code.includes("permission-denied") || msg.includes("Missing or insufficient permissions")) {
    return "ไม่มีสิทธิ์เขียน/ลบข้อมูลใน Firestore (PERMISSION_DENIED) — กรุณาตรวจสอบว่าเข้าสู่ระบบ Firebase แล้ว และได้ Publish ไฟล์ firestore.rules ล่าสุดบน Firebase Console แล้ว";
  }
  if (code.includes("unauthenticated")) {
    return "ยังไม่ได้ยืนยันตัวตน (Unauthenticated) — กรุณาเข้าสู่ระบบ Firebase ก่อนซิงก์ข้อมูล";
  }
  if (code.includes("resource-exhausted") || msg.includes("Quota exceeded")) {
    return "เกินโควต้าการเขียนของ Firebase Firestore ประจำวัน (Quota Exceeded) — กรุณารอรีเซ็ตโควต้าหรือใช้โหมด Delta Sync";
  }
  if (code.includes("unavailable") || code.includes("network-request-failed")) {
    return "ไม่สามารถเชื่อมต่อเครือข่ายไปยัง Firebase ได้ กรุณาตรวจสอบอินเทอร์เน็ตหรือไฟร์วอลล์";
  }
  return msg;
}
