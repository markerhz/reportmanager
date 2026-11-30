# LIVE EVENT REPORT MANAGER & ENGINEER OPERATIONS (AIS PLAY)

ระบบเว็บแอปพลิเคชันแบบ Static ES Modules สำหรับบริหารจัดการตารางถ่ายทอดสดกีฬา ตรวจสอบสถานะสัญญาณ คำนวณชั่วโมงทำงานจริงของวิศวกร (Day Shift / Night Shift / Pre-check Standby) แปลงเวลาโลกสำหรับห้องควบคุมสัญญาณ (MCR) ออกรายงานประจำสัปดาห์/รายวัน และจัดการทะเบียนอุปกรณ์ไอที (IT Equipment Hub)

* **Live Web App (Cloudflare Pages):** https://liveaisplay.pages.dev/
* **GitHub Repository:** https://github.com/markerhz/reportmanager
* **Primary Schedule Source (Google Sheets `.xlsx`):** `AIS_PLAY_Engineer_Resource_Precheck_Template.xlsx` (`1zqMGz59AVSDI8rvxVQdIY1OKrWTamQpo`)
* **Cloud Database:** Google Firebase Authentication & Cloud Firestore (`live-event-report`)

---

## 1. โครงสร้างไฟล์ในโปรเจกต์ (Modular Static Web Architecture)

ระบบจัดโครงสร้างเป็นโมดูลย่อยด้วย Native ES Modules (`<script type="module">`) สามารถเปิดใช้งานผ่าน Static HTTP Server หรือ Deploy บน **Cloudflare Pages** ได้ทันทีโดยไม่ต้องมี Backend Server และไม่ต้องรัน Build Step:

| ไฟล์ / โฟลเดอร์ | หน้าที่หลัก |
| ----- | ----- |
| **`index.html`** | หน้าหลักของระบบ Live Event Report Manager (Dashboard, ชั่วโมงทำงานวิศวกร, คำนวณเวลาโลก, บันทึกข้อมูล, รายงาน, ถังขยะ, คู่มือ และหน้าต่าง Sync Preview Modal) |
| **`equipment/index.html`** | หน้าเว็บระบบจัดการอุปกรณ์ไอที (`/equipment/`) เชื่อมต่อ Firebase Auth & Firestore ร่วมกับระบบหลัก |
| **`css/main.css`** | สไตล์ทั้งหมดของหน้าหลัก, Multi-theme / Dark Mode, แผนภูมิ Gantt, นาฬิกาโลก และหน้าต่าง Sync Preview |
| **`css/equipment.css`** | สไตล์ของระบบ IT Equipment Hub และการพิมพ์ป้ายสติกเกอร์ QR Code |
| **`js/firebase-config.js`** | ตั้งค่า Firebase App, Authentication, Firestore และตัวแปลงข้อความแจ้งเตือนข้อผิดพลาดที่ใช้ร่วมกันทั้ง 2 หน้า |
| **`js/embedded-feeds.js`** | ข้อมูลสำรองเริ่มต้นกรณีออฟไลน์และยังไม่มี Cache ในเครื่อง (แยกก้อนข้อมูลออกจากโค้ดหลัก) |
| **`js/state.js`** | จัดการ State กลางของแอป รายชื่อวิศวกร 10 คน และตัวแปลงวันที่/เวลา (รองรับ Excel Serial Date, `gviz`, ไทย/อังกฤษ เป็น ISO `YYYY-MM-DD` และ `HH:MM`) |
| **`js/sync.js`** | ดึงไฟล์ `.xlsx` สดจาก Google Sheets, ตรวจสอบความสมบูรณ์รายแถว (Validation), แสดงหน้าต่าง Preview ก่อนยืนยันซิงก์, Smart Merge รักษาสถานะเดิม และเขียน/ล้างข้อมูลใน Firestore |
| **`js/schedule.js`** | คำนวณเวลาเตรียมงานล่วงหน้า (+4/+2/+1 ชม.), วาดกราฟ Chart.js, ตารางกะ Gantt, ตารางบันทึกข้อมูล, ออกรายงาน, ถังขยะ และนาฬิกาโลก |
| **`js/app.js`** | Entry Point ของ `index.html` สำหรับผูก Event Listeners และระบบยืนยันตัวตน (Login Gate) |
| **`js/equipment.js`** | ลอจิกทั้งหมดของระบบจัดการอุปกรณ์ไอที (คลังอุปกรณ์, เบิก–คืน, กล้องสแกน Barcode/QR, พิมพ์สติกเกอร์ QR, Export/Import) |
| **`firestore.rules`** | กฎความปลอดภัยของ Cloud Firestore สำหรับคอลเลกชัน `feeds`, `reports`, `equipment` และ `equipment_logs` |
| **`.github/workflows/daily-backup.yml`** | GitHub Actions สำหรับกดสั่งสำรองข้อมูล Firestore เก็บเป็น JSON Artifact ด้วยตัวเอง (`workflow_dispatch` เท่านั้น) |
| **`scripts/firestore-maintenance.mjs`** | สคริปต์ Node.js สำหรับสำรองข้อมูล (`backup`) และล้างถังขยะเก่าเกิน 30 วัน (`cleanup`) ผ่าน Firebase Admin SDK |

---

## 2. ความสามารถหลักและการซิงก์ข้อมูล

### 🔄 การดึงและตรวจสอบข้อมูลก่อนซิงก์ (`js/sync.js`)
เมื่อกดปุ่ม **`🔄 ดึงข้อมูล`** ที่มุมซ้ายล่างของแถบเมนู:
1. **ดึงไฟล์ `.xlsx` ต้นฉบับโดยตรง (`export?format=xlsx`):** อ่านแท็บ `Event Schedule` ครบทุกแถว (รวมแถวที่ถูกกดซ่อน/Hide ใน Google Sheets) ไม่ติด CORS และแปลงวันที่ Excel Serial Number เป็นมาตรฐาน ISO `YYYY-MM-DD` อัตโนมัติ (มีระบบสำรองผ่าน `gviz` หากโหลด `.xlsx` ไม่สำเร็จ)
2. **หน้าต่าง Preview & Validation (`#syncPreviewModal`):**
   - สรุปยอดรายการที่พร้อมซิงก์ รายการใหม่ (`+New`) รายการอัปเดต (`Updated`) แถวที่ข้ามเพราะยังไม่ระบุวิศวกร และแถวขยะ/สูตรเสีย (`1900-01-00` / `#N/A`)
   - แจ้งเตือนรายแถวกรณีข้อมูลไม่ครบถ้วน (เช่น ขาดชื่อ `Channel`, ขาดเวลาเริ่ม–จบ, หรือชื่อวิศวกรไม่อยู่ในรายชื่อหลัก)
   - เลือก **คงสถานะเดิม (`Fix` / `Issue` / `Wait`) และหมายเหตุ (`note`)** ที่เคยบันทึกไว้ใน Firestore ได้โดยไม่ถูกเขียนทับเป็น `Pass`
   - แสดงแถบความคืบหน้า (`Progress Bar`) ขณะเขียนลง Firestore แบบ Batch (ครั้งละ 400 รายการ)

### 🔐 กฎความปลอดภัย Cloud Firestore (`firestore.rules`)
หากมีการอัปเดตไฟล์ `firestore.rules` ให้นำเนื้อหาไปกด **Publish** ใน **Firebase Console > Firestore Database > Rules** เพื่อให้สิทธิ์การเขียน/ลบใน `feeds`, `reports`, `equipment` และ `equipment_logs` ทำงานตรงกันบนคลาวด์

---

## 3. วิธีรันทดสอบบนเครื่อง (Local Development)

เนื่องจากระบบใช้ ES Modules (`<script type="module">`) ต้องเปิดผ่าน HTTP Server (ไม่ควรดับเบิลคลิกเปิดไฟล์แบบ `file://` โดยตรงเพราะเบราว์เซอร์จะบล็อกการโหลดโมดูล):

```bash
# วิธีที่ 1: ใช้ Python 3 (มีมาให้ในเครื่องส่วนใหญ่)
python3 -m http.server 8080

# วิธีที่ 2: ใช้ Node.js (npx serve)
npx serve -l 8080 .
```

จากนั้นเปิดเบราว์เซอร์ไปที่:
* หน้าหลักระบบรายงานถ่ายทอดสด: `http://localhost:8080/`
* หน้าจัดการอุปกรณ์ไอที (IT Equipment Hub): `http://localhost:8080/equipment/`

*(หมายเหตุ: หากต้องการทดสอบเขียนลง Firebase Firestore จริงจากบน Local ต้องมั่นใจว่า `localhost` อยู่ในรายการ **Firebase Console > Authentication > Settings > Authorized domains** และได้กดเข้าสู่ระบบด้วยอีเมล/รหัสผ่านแล้ว)*

---

## 4. การ Deploy บน Cloudflare Pages

* **Framework preset:** `None`
* **Build command:** *(ปล่อยว่าง)*
* **Build output directory:** `/`
* เมื่อ Push โค้ดขึ้น Branch `main` ระบบ Cloudflare Pages จะอัปเดตไฟล์ HTML/CSS/JS โมดูลทั้งหมดขึ้นเว็บไซต์จริงให้อัตโนมัติทันที

---

## 5. บันทึกการอัปเดตล่าสุด (Changelog)

* **2026-11-30:**
  * **แก้ไขระบบดึงและซิงก์ข้อมูล Google Sheets (`.xlsx`):** รองรับการแปลง Excel Serial Date และเวลาทศนิยมครบทุกช่วง ดึงข้อมูลครบทุกแถวรวมแถวที่ถูกซ่อนในชีต (1,673 รายการ ช่วง `2026-08-15` ถึง `2026-11-30`)
  * **เพิ่มหน้าต่าง Sync Preview & Validation Modal + Smart Delta Sync:** สรุปยอดรายการใหม่/อัปเดต แจ้งเตือนแถวที่ข้อมูลไม่ครบ คงสถานะ `Fix/Issue/Wait` และหมายเหตุเดิม พร้อมโหมด **Delta Sync** ที่เขียนลง Firestore เฉพาะแถวที่มาใหม่หรือเปลี่ยนแปลงจริง (ควบคู่กับ IndexedDB Offline Persistence) ช่วยประหยัดโควต้า Firebase กว่า 95%
  * **ปลดล็อกแนวโน้มรายเดือนแบบ Dynamic 100%:** แท็บ `แนวโน้มรายเดือน` และไฟล์ `Export สรุปชั่วโมง (.xlsx)` สร้างคอลัมน์เดือนและชุดข้อมูลกราฟอัตโนมัติตามฐานข้อมูลจริง รองรับเดือน ธ.ค. 2026 และปี 2027+ ต่อเนื่องโดยไม่ต้องแก้โค้ด
  * **เพิ่มความเร็วหน้าบันทึกข้อมูล & ออกรายงาน:** เพิ่มตัวเลือกเปลี่ยนสถานะด่วน (`Pass/Fix/Issue/Wait`) ในตารางด้วยคลิกเดียว, ระบบแบ่งหน้า (Pagination `100 / 300 / ทั้งหมด`) คู่กับ Event Delegation, ปุ่ม **`📋 คัดลอกสรุปกะ`** ส่ง LINE/Teams ในหน้ารายงาน และการจำค่า Dark Mode ร่วมกันทั้งหน้าหลักและหน้าอุปกรณ์ IT
  * **ปรับปรุง `firestore.rules` และการแจ้งเตือนสิทธิ์:** รองรับการเขียน/ลบใน `feeds`, `reports`, `equipment`, `equipment_logs` สำหรับผู้ใช้ที่ล็อกอินแล้ว พร้อมแสดงสาเหตุข้อผิดพลาดจาก Firebase อย่างชัดเจน
  * **จัดการ GitHub Actions และไฟล์เก่า:** ลบเวิร์กโฟลว์และสคริปต์ซิงก์อัตโนมัติที่ซ้ำซ้อน (`sync-sheets.yml`, `scripts/sync-sheets.mjs`) และปรับ `daily-backup.yml` ให้เหลือเฉพาะ `workflow_dispatch` (กดรันเองเมื่อต้องการ)
  * **Refactor โครงสร้างโค้ดเป็น Modular Static Web:** แยก CSS และ JavaScript ออกจาก `index.html` และ `equipment/index.html` ออกเป็น `css/*` และ `js/*` (`firebase-config.js`, `state.js`, `sync.js`, `schedule.js`, `app.js`, `equipment.js`, `embedded-feeds.js`)