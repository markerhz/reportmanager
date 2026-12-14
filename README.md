# LIVE EVENT REPORT MANAGER & ENGINEER OPERATIONS (AIS PLAY)

ระบบเว็บแอปพลิเคชันแบบ Modular ES Modules + Cloudflare Pages Functions สำหรับบริหารจัดการตารางถ่ายทอดสดกีฬา ตรวจสอบสถานะสัญญาณ คำนวณชั่วโมงทำงานจริงของวิศวกร (Day Shift / Night Shift / Pre-check Standby) แปลงเวลาโลกสำหรับห้องควบคุมสัญญาณ (MCR) ออกรายงานประจำสัปดาห์/รายวัน และจัดการทะเบียนอุปกรณ์ไอที (IT Equipment Hub)

* **Live Web App (Cloudflare Pages):** https://liveaisplay.pages.dev/
* **GitHub Repository:** https://github.com/markerhz/reportmanager
* **Primary Schedule Source (Google Drive `.xlsx`):** `AIS_PLAY_Engineer_Resource_Precheck_Template.xlsx` (`1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo`)
* **Schedule Sync API (Server-Side):** `GET /api/sync-schedule` (Cloudflare Pages Function)
* **Cloud Database:** Google Firebase Authentication & Cloud Firestore (`live-event-report`)

---

## 1. โครงสร้างไฟล์ในโปรเจกต์ (Modular Web + Cloudflare Pages Functions)

ส่วนหน้าเว็บใช้ Native ES Modules (`<script type="module">`) โดยไม่ต้องมีขั้นตอน Build ฝั่ง Frontend ทำงานร่วมกับ **Cloudflare Pages Functions** (`functions/api/sync-schedule.js`) สำหรับดึงและแปลงไฟล์ `.xlsx` จาก Google Drive ฝั่งเซิร์ฟเวอร์ และสคริปต์ Node.js สำหรับซิงก์อัตโนมัติผ่าน CLI / GitHub Actions:

| ไฟล์ / โฟลเดอร์ | หน้าที่หลัก |
| ----- | ----- |
| **`index.html`** | หน้าหลักของระบบ Live Event Report Manager (Dashboard, ชั่วโมงทำงานวิศวกร, คำนวณเวลาโลก, บันทึกข้อมูล, รายงาน, ถังขยะ, คู่มือ, แถบแจ้งเตือน `#syncErrorBanner` และหน้าต่าง Sync Preview Modal) |
| **`equipment/index.html`** | หน้าเว็บระบบจัดการอุปกรณ์ไอที (`/equipment/`) เชื่อมต่อ Firebase Auth & Firestore ร่วมกับระบบหลัก |
| **`functions/api/sync-schedule.js`** | **Cloudflare Pages Function** (`GET /api/sync-schedule`, `OPTIONS`) ดึงไฟล์ `.xlsx` จาก Google Drive ฝั่งเซิร์ฟเวอร์ (แก้ปัญหา Browser CORS) แล้วคืนค่า JSON พร้อมสถิติและ Warnings |
| **`lib/schedule-parser.mjs`** | โมดูล ESM กลาง (รองรับทั้ง Cloudflare Workers และ Node.js ไม่มี Node-only API) สำหรับดาวน์โหลด `.xlsx` จาก Google Drive, อ่านทุกแถวของแท็บ `Event Schedule` ด้วย SheetJS (`xlsx`), คัดกรองแถวที่ถูกต้อง และสร้าง Deterministic Doc ID |
| **`scripts/sync-sheets.mjs`** | สคริปต์ CLI / GitHub Actions ที่ใช้ `lib/schedule-parser.mjs` ตัวเดียวกับ API สำหรับซิงก์ตารางจาก Google Drive `.xlsx` ลง Firestore `feeds` แบบ Delta + ลบเอกสารเก่าที่หายไปจากชีต |
| **`.github/workflows/sync-sheets.yml`** | GitHub Actions รันซิงก์ตารางงานเข้า Firestore อัตโนมัติทุก 4 ชั่วโมง (`0 */4 * * *`) และรองรับการกดรันเอง (`workflow_dispatch`) |
| **`.github/workflows/daily-backup.yml`** | GitHub Actions สำหรับกดสั่งสำรองข้อมูล Firestore เก็บเป็น JSON Artifact ด้วยตัวเอง (`workflow_dispatch`) |
| **`scripts/firestore-maintenance.mjs`** | สคริปต์ Node.js สำหรับสำรองข้อมูล (`backup`), ตรวจสอบ (`check`) และล้างถังขยะเก่าเกิน 30 วัน (`cleanup`) ผ่าน Firebase Admin SDK |
| **`package.json`** | กำหนด Dependencies (`xlsx`, `firebase-admin`) และ npm scripts (`sync`, `sync:dry-run`, `backup`, `cleanup`, `check`) |
| **`css/main.css`** | สไตล์ของหน้าหลัก, Multi-theme / Dark Mode, แผนภูมิ Gantt, นาฬิกาโลก, แถบแจ้งเตือนข้อผิดพลาดซิงก์ และหน้าต่าง Sync Preview |
| **`css/equipment.css`** | สไตล์ของระบบ IT Equipment Hub และการพิมพ์ป้ายสติกเกอร์ QR Code |
| **`js/firebase-config.js`** | ตั้งค่า Firebase App, Authentication, Firestore และตัวแปลงข้อความแจ้งเตือนข้อผิดพลาดที่ใช้ร่วมกันทั้ง 2 หน้า |
| **`js/embedded-feeds.js`** | ตาราง Lookup ชื่อช่องเสริม (`EMBEDDED_CHANNEL_LOOKUP`) กรณีแถวในชีตเว้นว่างชื่อ Channel *(ระบบไม่นำข้อมูลเก่าในไฟล์นี้มาเป็น Fallback แทนข้อมูลจริงเมื่อซิงก์ล้มเหลว)* |
| **`js/state.js`** | จัดการ State กลาง, รายชื่อวิศวกร 10 คน, ตัวแปลงวันที่/เวลา, การคำนวณเดือนที่มีอยู่จริง (`getAvailableMonths`) และการตั้งสัปดาห์/เดือนเริ่มต้นอัตโนมัติ (`initWeekAnchors`) |
| **`js/sync.js`** | เรียก `/api/sync-schedule`, แสดงแถบแจ้งเตือน `#syncErrorBanner` เมื่อเกิดข้อผิดพลาด, แสดงหน้าต่าง Preview & Validation, Smart Merge, Delta Sync และลบเอกสารเก่าใน Firestore |
| **`js/schedule.js`** | คำนวณเวลาเตรียมงานล่วงหน้า (+4/+2/+1 ชม.), สร้างตัวกรองเดือน/ปุ่มวันที่ด่วนแบบ Dynamic, วาดกราฟ Chart.js, ตารางกะ Gantt, ตารางบันทึกข้อมูล, ออกรายงาน, Export Excel และนาฬิกาโลก |
| **`js/app.js`** | Entry Point ของ `index.html` สำหรับผูก Event Listeners และระบบยืนยันตัวตน (Login Gate) |
| **`js/equipment.js`** | ลอจิกทั้งหมดของระบบจัดการอุปกรณ์ไอที (คลังอุปกรณ์, เบิก–คืน, กล้องสแกน Barcode/QR, พิมพ์สติกเกอร์ QR, Export/Import) |
| **`firestore.rules`** | กฎความปลอดภัยของ Cloud Firestore สำหรับคอลเลกชัน `feeds`, `reports`, `equipment` และ `equipment_logs` |

---

## 2. สถาปัตยกรรมการซิงก์ข้อมูลแบบใหม่ (Server-Side Sync Architecture)

### 🌐 Cloudflare Pages Function: `GET /api/sync-schedule`
การดึงไฟล์ binary `.xlsx` จาก Google Drive โดยตรงบนเบราว์เซอร์ติดข้อจำกัด **CORS** และหน้ายืนยันดาวน์โหลดของ Google Drive ระบบจึงย้ายการดึงและอ่านไฟล์ไปทำงานฝั่งเซิร์ฟเวอร์ผ่าน **`functions/api/sync-schedule.js`** ร่วมกับ **`lib/schedule-parser.mjs`**:

1. **ดาวน์โหลด `.xlsx` ฝั่งเซิร์ฟเวอร์:** ดาวน์โหลดไฟล์จาก `https://drive.google.com/uc?export=download&id=<fileId>` รองรับการตาม Redirect อัตโนมัติ, จัดการหน้ายืนยัน Virus Scan Interstitial ของ Google Drive และตรวจสอบ ZIP header (`PK\x03\x04`) ป้องกันกรณีได้หน้า HTML/สิทธิ์แชร์ผิดพลาดกลับมา
2. **อ่านครบทุกแถวด้วย SheetJS (`xlsx`) โดยไม่จำกัดช่วงแถว:** แกะข้อมูลแท็บ `Event Schedule` ตั้งแต่มุมบนซ้าย (`r: 0, c: 0`) จนถึงแถวสุดท้ายของชีตจริง (ยกเลิกขอบเขตเดิมอย่าง `C1899:K6000` โดยสมบูรณ์) ทำให้รองรับแถวใหม่ที่เพิ่มขึ้นในอนาคตได้ไม่จำกัด และยังคงได้เลขแถว Excel จริง (1-based) แม่นยำทุกแถว
3. **คัดกรองคุณภาพข้อมูลเข้มงวด (Strict Filtering):**
   - ต้องมีวันที่ถูกต้องในคอลัมน์ `C` (`Date`) และเป็นปี **`>= 2020`** (ตัดแถวสูตรเสีย `1900-01-00` / Excel serial `< 43831` และ `#N/A` ออกทั้งหมด)
   - ต้องมีการระบุผู้รับผิดชอบในคอลัมน์ `K` (`Assign`) ที่**ไม่ว่าง**และ**ไม่ใช่ `FALSE`** (ทั้ง boolean `false` และข้อความ `"FALSE"`)
   - ต้องมีอย่างน้อยชื่อคู่แข่งขัน (`Col F`) หรือชื่อลีก (`Col G`)
   - แจ้งเตือนข้อมูลไม่ครบแบบ Non-fatal ใน `warnings` (เช่น ขาด Channel, ขาดเวลาเริ่ม–จบ, หรือชื่อวิศวกรไม่อยู่ในรายชื่อหลัก) เพื่อแสดงในหน้าต่าง Preview
4. **พารามิเตอร์และการตั้งค่า (Query Params & Env Vars):**
   - Query params (ไม่บังคับ): `?fileId=<GOOGLE_DRIVE_FILE_ID>&sheet=<SHEET_NAME>`
   - Cloudflare Pages Environment Variables (ไม่บังคับ): `GOOGLE_DRIVE_FILE_ID` (หรือ `SHEET_ID`) และ `GOOGLE_DRIVE_SHEET_NAME`
   - ค่าเริ่มต้น: `fileId = 1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo`, `sheet = Event Schedule`
5. **โครงสร้างผลลัพธ์ JSON:**
   - **สำเร็จ (`200 OK`):** `{ ok: true, source, syncedAt, count, minDate, maxDate, months, monthCounts, stats, items, warnings }` (ส่งพร้อม Header `Cache-Control: no-store` และ CORS headers)
   - **ล้มเหลว (`400` / `422` / `502` / `500`):** `{ ok: false, error, code, details, syncedAt }` โดยระบุรหัสข้อผิดพลาดชัดเจน เช่น `INVALID_FILE_ID` (`400`), `SHEET_NOT_FOUND` / `EMPTY_SCHEDULE` (`422`), `DRIVE_FETCH_FAILED` / `DRIVE_HTML_RESPONSE` / `INVALID_XLSX` (`502`), `INTERNAL_ERROR` (`500`)

---

## 3. Deterministic Firestore Doc ID, การล้างเอกสารเก่า และการแจ้งเตือนข้อผิดพลาด

### 🔑 Deterministic Doc ID (`xlsx_<excelRow>_<YYYY-MM-DD>`)
* ทุกรายการที่อ่านได้จาก Google Drive `.xlsx` จะถูกกำหนด Firestore Document ID แบบคงที่และไม่ซ้ำซ้อนในรูปแบบ:
  ```text
  xlsx_<excelRow>_<YYYY-MM-DD>
  ```
  *(ใช้เลขแถว 1-based จริงใน Excel + วันที่ ISO เช่น `xlsx_1899_2026-08-15` และแทนที่อักขระพิเศษนอกเหนือจาก `[a-zA-Z0-9_-]` ด้วย `_`)*
* ใช้เลขแถว Excel จริงแทนการแฮชเฉพาะข้อความ เพื่อป้องกัน Doc ID ชนกันในกรณีที่มีหลายรายการเวลา/ชื่อ/ช่องเหมือนกันในวันเดียวกัน และให้ผลลัพธ์เหมือนกัน 100% ทุกครั้งที่ซิงก์ซ้ำ

### 🧹 การล้างเอกสารเก่า (Stale-Doc Cleanup) & Smart Merge
* **แยกเอกสารที่ซิงก์จากชีตกับเอกสารที่เพิ่มเอง:** เอกสารที่มาจากตารางจะขึ้นต้นด้วย `xlsx_` (และมีฟิลด์ `source: "google-drive-xlsx"`) ส่วนรายการที่ผู้ใช้เพิ่มเองผ่านหน้าเว็บ (`local_*`, `bulk_*` หรือ ID ที่ไม่ขึ้นต้นด้วย `xlsx_`) จะถูก**เก็บรักษาไว้เสมอ**
* **ลบเฉพาะรายการเก่าที่หายไปจากชีต:** ทั้งหน้าเว็บ (ตัวเลือก **`ลบรายการเก่าจากชีตใน Firestore ที่ไม่มีอยู่ในข้อมูลชุดนี้ออกด้วย`** ใน `#syncPreviewModal` ซึ่งถูกติ๊กเป็นค่าเริ่มต้น) และสคริปต์ CLI จะเปรียบเทียบเอกสาร `xlsx_*` ที่มีอยู่ใน Firestore `feeds` กับรายการล่าสุดที่ดึงมา แล้วลบเฉพาะเอกสารที่ไม่อยู่ในชุดล่าสุด
* **คงสถานะและหมายเหตุเดิม + Delta Sync:** สามารถรักษาสถานะ `Fix` / `Issue` / `Wait`, หมายเหตุ (`note`), และสถานะถังขยะ (`isDeleted`) ที่เคยบันทึกไว้ใน Firestore ได้ (รองรับทั้งกรณี Doc ID ตรงกันและกรณีแถวเลื่อนตำแหน่ง) พร้อมเขียนเฉพาะรายการที่เปลี่ยนแปลงจริง (**Delta Sync**) และแบ่ง Commit เป็นชุดละไม่เกิน **400 operations/batch** (ต่ำกว่าขีดจำกัด 500 ops/batch ของ Firestore)

### 🚨 Explicit Error Reporting (ไม่มี Silent Fallback)
* หาก `/api/sync-schedule` ล้มเหลว หรือยังไม่มีข้อมูลในเครื่อง/Firestore ระบบจะ**ไม่แอบโหลดข้อมูลเก่าจาก `EMBEDDED_FEEDS` มาแสดงแทน**
* หน้าเว็บจะแสดงแถบแจ้งเตือน **`#syncErrorBanner`** ที่เห็นชัดด้านบนพร้อมระบุ HTTP Status, Error `code`, ข้อความจากเซิร์ฟเวอร์ และ `details` รวมถึงปุ่ม **`🔄 ลองใหม่`** และปุ่มปิด โดยไม่ไปเขียนทับข้อมูลปัจจุบันที่แสดงอยู่บนหน้าจอ

---

## 4. ซิงก์อัตโนมัติผ่าน GitHub Actions และ CLI (`scripts/sync-sheets.mjs`)

สคริปต์ `scripts/sync-sheets.mjs` ใช้โมดูล `lib/schedule-parser.mjs` ตัวเดียวกับ `/api/sync-schedule` เพื่อรับประกันว่าผลลัพธ์การแยกข้อมูลและ Doc ID ตรงกัน 100% ทั้งจากหน้าเว็บและจากระบบอัตโนมัติ

### ⚙️ GitHub Secrets & Environment Variables
ตั้งค่าใน GitHub Repository (**Settings > Secrets and variables > Actions**):

| ชื่อตัวแปร | ประเภท | จำเป็น | คำอธิบาย |
| ----- | ----- | :---: | ----- |
| **`FIREBASE_SERVICE_ACCOUNT`** | Secret | จำเป็น* | Firebase Service Account JSON (แบบ JSON เต็ม, Base64, หรือ PEM) สำหรับสิทธิ์ Admin SDK เขียนลง Firestore |
| **`GCP_SA_KEY`** + **`SA_KEY_2`** | Secret | ทางเลือก* | รองรับกรณีแบ่งเก็บ Service Account เป็น 2 Secrets (ใช้แทน `FIREBASE_SERVICE_ACCOUNT` ได้อัตโนมัติ) |
| **`GOOGLE_DRIVE_FILE_ID`** *(หรือ `SHEET_ID`)* | Variable / Env | ไม่บังคับ | Override รหัสไฟล์ Google Drive `.xlsx` (หากไม่ตั้งจะใช้ `1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo`) |
| **`GOOGLE_DRIVE_SHEET_NAME`** | Env | ไม่บังคับ | Override ชื่อแท็บในไฟล์ Excel (ค่าเริ่มต้น: `Event Schedule`) |
| **`SYNC_ACTOR`** | Env | ไม่บังคับ | ชื่อผู้บันทึกในฟิลด์ `updatedBy` (ค่าเริ่มต้น: `github-actions-sync` บน Actions หรือ `cli-sync` บนเครื่อง) |

*\*ต้องตั้งอย่างน้อย `FIREBASE_SERVICE_ACCOUNT` หรือ `GCP_SA_KEY` (ยกเว้นโหมด `--dry-run` ที่ไม่ต้องใช้สิทธิ์ Firestore)*

### 🤖 GitHub Actions Workflow (`.github/workflows/sync-sheets.yml`)
* **รันอัตโนมัติตามเวลา:** ทุก 4 ชั่วโมง (`cron: '0 */4 * * *'` ตามเวลา UTC) บน Node.js 22 พร้อม Concurrency lock (`sync-sheets-firestore`) ป้องกันการรันชนกัน
* **กดรันเอง (`workflow_dispatch`):** ไปที่แท็บ **Actions > Sync Google Drive Schedule to Firestore > Run workflow** โดยเลือกตัวเลือกได้:
  * `dry_run` (`boolean`): ทดสอบดาวน์โหลดและตรวจสอบไฟล์ `.xlsx` โดยไม่เขียนลง Firestore
  * `force_full` (`boolean`): เขียนทับทุกเอกสารใหม่ทั้งหมดแทน Delta Sync
  * `file_id` (`string`): ระบุ Google Drive File ID เฉพาะครั้งนั้น (เว้นว่างเพื่อใช้ค่าเริ่มต้น)

### 💻 การรันผ่าน CLI บนเครื่อง
```bash
# ติดตั้ง dependencies (xlsx, firebase-admin)
npm install

# ทดสอบดึงและวิเคราะห์ไฟล์ .xlsx จาก Google Drive โดยไม่เขียนลง Firestore
npm run sync:dry-run

# ทดสอบอ่านจากไฟล์ .xlsx ในเครื่อง
node scripts/sync-sheets.mjs --dry-run --local-file ./schedule.xlsx

# ซิงก์จริงลง Firestore (ต้องกำหนด FIREBASE_SERVICE_ACCOUNT ใน env)
npm run sync

# ตัวเลือกเสริมทั้งหมดของ scripts/sync-sheets.mjs
#   --dry-run            ตรวจสอบไฟล์อย่างเดียว ไม่เขียนลง Firestore
#   --force-full         เขียนทับทุกรายการแทน Delta Sync
#   --no-delete-stale    ไม่ลบเอกสาร xlsx_* เก่าที่หายไปจากชีต
#   --overwrite-status   เขียนทับสถานะ/หมายเหตุเดิมเป็นค่าจากชีต
#   --local-file <path>  อ่านจากไฟล์ .xlsx ในเครื่องแทนการโหลดจาก Google Drive
#   --file-id <id>       ระบุ Google Drive File ID
#   --sheet <name>       ระบุชื่อแท็บ (ค่าเริ่มต้น: Event Schedule)
```

---

## 5. ระบบเดือนแบบ Dynamic และ Smart Default UI

ระบบหน้าเว็บ (`index.html`, `js/state.js`, `js/schedule.js`, `js/app.js`) ถูกปรับให้ทำงานแบบ **Dynamic 100%** โดยไม่มีการ Hardcode รายชื่อเดือน (เช่น `2026-09`–`2026-11`) หรือวันที่ตายตัว:

* **Month Dropdowns แบบอัตโนมัติ:** ตัวเลือกเดือนในหน้า **ชั่วโมงทำงานวิศวกร** (`#wkDynamicMonthSelect`) และแท็บ **ค้นหารายการตามวิศวกร** (`#wkExplorerMonthSelect`) สร้างรายการจากเดือน (`YYYY-MM`) ที่มีอยู่จริงในตารางงานพร้อมนับจำนวนฟีดของแต่ละเดือนให้อัตโนมัติ
* **กราฟและตารางแนวโน้มรายเดือน (`renderWorkloadModule`):** หัวตาราง ชุดข้อมูลกราฟ Chart.js และยอดรวมสะสมสร้างตามจำนวนเดือนจริงทั้งหมดในระบบ รองรับเดือน ธ.ค. 2026 และปีถัดไปต่อเนื่องโดยไม่ต้องแก้โค้ด
* **ปุ่มเลือกวันด่วน (`#wkQuickDateBtns`) & ส่งออก Excel (`exportWorkloadExcel`):** ปุ่มวันที่ด่วนสร้างจากวันที่มีข้อมูลล่าสุดและวันที่มีงานหนาแน่นสูงสุดจริง ส่วนไฟล์ `Export สรุปชั่วโมง (.xlsx)` สร้างคอลัมน์ Day/Night/Total ครบทุกเดือนที่มีอยู่ในฐานข้อมูลอัตโนมัติ
* **Smart Default Week & Month (`initWeekAnchors`):** เมื่อเปิดระบบหรือซิงก์ข้อมูลใหม่ ช่วงสัปดาห์ของ Dashboard, Workload, Report, เดือนที่เลือก และวันที่ดูตารางกะรายวัน จะเลือก **สัปดาห์ล่าสุดและเดือนล่าสุดที่มีข้อมูลจริง** ให้อัตโนมัติ โดยไม่เขียนทับช่วงเวลาที่ผู้ใช้กดเลือกไว้เอง

---

## 6. การติดตั้ง ทดสอบบนเครื่อง และ Deploy บน Cloudflare Pages

### 🛠️ 1) ทดสอบบนเครื่องรวม `/api/sync-schedule` (แนะนำ: Wrangler)
> **หมายเหตุ:** หากเปิดผ่าน `python3 -m http.server` หรือ `npx serve` จะเสิร์ฟได้เฉพาะไฟล์ Static และ**ไม่สามารถรัน Cloudflare Pages Function (`/api/sync-schedule`)** ได้ จึงแนะนำให้ใช้ **Wrangler** เมื่อต้องการทดสอบการซิงก์ครบวงจร

```bash
# 1. ติดตั้ง Dependencies ของโปรเจกต์
npm install

# 2. รัน Local Server พร้อม Cloudflare Pages Functions (/api/sync-schedule)
npx wrangler pages dev . --port 8788
```

จากนั้นทดสอบเปิดใช้งานและตรวจสอบ API:
* หน้าหลักระบบรายงานถ่ายทอดสด: `http://localhost:8788/`
* หน้าจัดการอุปกรณ์ไอที (IT Equipment Hub): `http://localhost:8788/equipment/`
* ตรวจสอบ Endpoint ซิงก์ตารางงานโดยตรง:
  ```bash
  curl -s http://localhost:8788/api/sync-schedule | head -c 500
  ```
  ควรได้ JSON ที่มี `"ok": true`, `"count"`, `"minDate"`, `"maxDate"`, `"months"`, และ `"items"`

*(หากต้องการทดสอบเพียงหน้า UI Static โดยไม่เรียก `/api/sync-schedule` สามารถใช้ `python3 -m http.server 8080` หรือ `npx serve -l 8080 .` ได้ และหากต้องการเขียนลง Firebase Firestore จาก Local ต้องมั่นใจว่าเพิ่ม `localhost` ใน **Firebase Console > Authentication > Settings > Authorized domains** และเข้าสู่ระบบแล้ว)*

### 🔐 2) กฎความปลอดภัย Cloud Firestore (`firestore.rules`)
หากมีการอัปเดตไฟล์ `firestore.rules` ให้นำเนื้อหาไปกด **Publish** ใน **Firebase Console > Firestore Database > Rules** เพื่อให้สิทธิ์การเขียน/ลบใน `feeds`, `reports`, `equipment` และ `equipment_logs` ทำงานตรงกันบนคลาวด์

### ☁️ 3) การ Deploy บน Cloudflare Pages

#### วิธี A: เชื่อมต่อ GitHub Repository (แนะนำ — Auto Deploy)
1. ไปที่ **Cloudflare Dashboard > Workers & Pages > Create > Pages > Connect to Git** แล้วเลือก Repository `markerhz/reportmanager`
2. ตั้งค่า Build Settings:
   * **Production branch:** `main`
   * **Framework preset:** `None`
   * **Build command:** *(ปล่อยว่าง — Cloudflare Pages จะติดตั้ง `package.json` และ bundle โฟลเดอร์ `functions/` ให้อัตโนมัติ)*
   * **Build output directory:** `/`
3. *(ไม่บังคับ)* ตั้งค่า **Settings > Environment variables** หากต้องการเปลี่ยนไฟล์ Google Drive หรือชื่อแท็บโดยไม่ต้องแก้โค้ด:
   * `GOOGLE_DRIVE_FILE_ID` = `<Google Drive File ID>`
   * `GOOGLE_DRIVE_SHEET_NAME` = `Event Schedule`
4. กด **Save and Deploy** — ทุกครั้งที่ Push โค้ดขึ้น `main` ระบบจะ Deploy ทั้งหน้าเว็บและ `/api/sync-schedule` ให้อัตโนมัติ

#### วิธี B: Deploy ด้วย Wrangler CLI โดยตรง
```bash
npm install
npx wrangler login
npx wrangler pages deploy . --project-name liveaisplay
```

#### ✅ การตรวจสอบหลัง Deploy (Post-Deploy Verification)
1. เปิด `https://liveaisplay.pages.dev/api/sync-schedule` (หรือ `curl -i https://liveaisplay.pages.dev/api/sync-schedule`) และยืนยันว่าได้ `HTTP 200`, `"ok": true`, จำนวนรายการครบถ้วน และช่วงวันที่ตรงกับไฟล์ล่าสุดบน Google Drive
2. เปิดหน้าเว็บหลัก `https://liveaisplay.pages.dev/` เข้าสู่ระบบ Firebase Auth แล้วกดปุ่ม **`🔄 ดึงข้อมูล`** เพื่อตรวจดูหน้าต่าง Sync Preview Modal, เดือนล่าสุด, จำนวนรายการใหม่/ลบเก่า และกดยืนยันซิงก์ลง Firestore

---

## 7. บันทึกการอัปเดตล่าสุด (Changelog)

* **2026-12-14:**
  * **ย้ายการซิงก์ Google Drive `.xlsx` ไปฝั่งเซิร์ฟเวอร์ (`/api/sync-schedule`):** เพิ่ม Cloudflare Pages Function (`functions/api/sync-schedule.js`) และโมดูล Parser กลาง (`lib/schedule-parser.mjs`) ใช้ SheetJS (`xlsx`) ดึงไฟล์ `.xlsx` จาก Google Drive ฝั่งเซิร์ฟเวอร์ แก้ปัญหา Browser CORS, อ่านครบทุกแถวของ `Event Schedule` โดยไม่มีขอบเขตแถวตายตัว (`C1899:K6000`), และคัดกรองเฉพาะแถวที่วันที่ปี `>= 2020` และคอลัมน์ `Assign` ไม่ว่าง/ไม่ใช่ `FALSE`
  * **Deterministic Doc ID + Stale-Doc Cleanup + Explicit Error Reporting:** ใช้รหัสเอกสาร `xlsx_<excelRow>_<YYYY-MM-DD>` ป้องกัน Doc ID ชนกัน, เปิดล้างเอกสาร `xlsx_*` เก่าที่หายไปจากชีตเป็นค่าเริ่มต้นโดยไม่กระทบรายการที่เพิ่มเอง (`local_*`/`bulk_*`), ยกเลิก Silent Fallback ไปยัง `EMBEDDED_FEEDS`, และเพิ่มแถบแจ้งเตือน `#syncErrorBanner` แสดง HTTP status/error code/details ชัดเจน
  * **เพิ่มสคริปต์ CLI & GitHub Actions Sync (`scripts/sync-sheets.mjs`, `.github/workflows/sync-sheets.yml`):** ใช้ Parser ตัวเดียวกับ `/api/sync-schedule` รองรับรันอัตโนมัติทุก 4 ชั่วโมงและกดรันเอง (`dry_run`, `force_full`, `file_id`) พร้อม Delta Sync และ Batch `<= 400` ops
  * **Dynamic Month & Smart Default UI เต็มรูปแบบ:** ลบรายชื่อเดือนและวันที่แบบ Hardcode ทั้งหมดออกจากตัวกรองเดือน ปุ่มวันด่วน กราฟแนวโน้ม และไฟล์ Export Excel พร้อมตั้งค่าเริ่มต้นของ Dashboard/Workload/Report ไปยังสัปดาห์และเดือนล่าสุดที่มีข้อมูลจริงโดยอัตโนมัติ

* **2026-11-30:**
  * **แก้ไขระบบดึงและซิงก์ข้อมูล Google Sheets (`.xlsx`):** รองรับการแปลง Excel Serial Date และเวลาทศนิยมครบทุกช่วง ดึงข้อมูลครบทุกแถวรวมแถวที่ถูกซ่อนในชีต
  * **เพิ่มหน้าต่าง Sync Preview & Validation Modal + Smart Delta Sync:** สรุปยอดรายการใหม่/อัปเดต แจ้งเตือนแถวที่ข้อมูลไม่ครบ คงสถานะ `Fix/Issue/Wait` และหมายเหตุเดิม พร้อมโหมด Delta Sync
  * **เพิ่มความเร็วหน้าบันทึกข้อมูล & ออกรายงาน:** เพิ่มตัวเลือกเปลี่ยนสถานะด่วน (`Pass/Fix/Issue/Wait`) ในตารางด้วยคลิกเดียว, ระบบแบ่งหน้า (`100 / 300 / ทั้งหมด`), ปุ่ม **`📋 คัดลอกสรุปกะ`** และการจำค่า Dark Mode ร่วมกันทั้งหน้าหลักและหน้าอุปกรณ์ IT
  * **Refactor โครงสร้างโค้ดเป็น Modular Static Web:** แยก CSS และ JavaScript ออกจาก `index.html` และ `equipment/index.html` ออกเป็น `css/*` และ `js/*`
