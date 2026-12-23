// =========================================================
// Framework baru — Start/Finish presisi per-shift.
// Konsep: Dandori/Downtime/Break itu ATRIBUT (kolom durasi) di baris
// produksi yang sama, bukan baris terpisah. Non-Produksi berdiri sendiri
// sebagai baris terpisah (meeting, watari, 5S, dll). Klik Mulai/Selesai
// pakai jam sistem, tidak bisa diketik manual (kecuali mode edit koreksi).
// =========================================================

// ---------- Bevel batang (sama persis dgn dashboard) ----------
// Di dashboard-exhaust.html plugin ini dipasang di <head>, jadi semua
// grafik batang di sana (Downtime Exhaust dll) terlihat timbul. Halaman
// mesin punya <head> sendiri yang tidak memuatnya, makanya batangnya
// dulu terlihat rata. Didaftarkan di sini supaya ikut semua halaman
// mesin tanpa harus mengubah 6 file HTML satu-satu.
//
// Tiap batang diberi 4 sisi miring:
//   atas & kiri   -> kilap terang (kesan kena cahaya)
//   bawah & kanan -> bayangan gelap
// Atur lewat BEVEL_STYLE:
//   size  : lebar sisi bevel (px), otomatis mengecil di batang tipis
//   light : kekuatan kilap sisi atas/kiri
//   dark  : kekuatan bayangan sisi bawah/kanan
// Matikan untuk chart tertentu dengan
//   options.plugins.dxBarBevel = { enabled: false }
if (typeof Chart !== "undefined" && !window.__dxBarBevelTerpasang) {
  window.__dxBarBevelTerpasang = true;
  const BEVEL_STYLE = { size: 3, lightTop: 0.45, lightLeft: 0.30, darkRight: 0.22, darkBottom: 0.30 };
  const bevelPoly = (ctx, pts, color) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  Chart.register({
    id: "dxBarBevel",
    afterDatasetsDraw(chart, args, opts) {
      if (opts && opts.enabled === false) return;
      const horizontal = chart.options.indexAxis === "y";
      const { ctx } = chart;
      (chart.data.datasets || []).forEach((ds, i) => {
        const meta = chart.getDatasetMeta(i);
        if (!meta || meta.type !== "bar" || !meta.data || !chart.isDatasetVisible(i)) return;
        meta.data.forEach((bar) => {
          const p = bar.getProps(["x", "y", "base", "width", "height"], true);
          let L, T, W, H;
          if (horizontal) { L = Math.min(p.x, p.base); W = Math.abs(p.x - p.base); T = p.y - p.height / 2; H = p.height; }
          else { T = Math.min(p.y, p.base); H = Math.abs(p.y - p.base); L = p.x - p.width / 2; W = p.width; }
          if (!(W > 2) || !(H > 2)) return;
          const b = Math.min(BEVEL_STYLE.size, W / 4, H / 4);
          const R = L + W, B = T + H;
          ctx.save();
          bevelPoly(ctx, [[L, T], [R, T], [R - b, T + b], [L + b, T + b]], `rgba(255,255,255,${BEVEL_STYLE.lightTop})`);
          bevelPoly(ctx, [[L, T], [L + b, T + b], [L + b, B - b], [L, B]], `rgba(255,255,255,${BEVEL_STYLE.lightLeft})`);
          bevelPoly(ctx, [[R, T], [R, B], [R - b, B - b], [R - b, T + b]], `rgba(0,0,0,${BEVEL_STYLE.darkRight})`);
          bevelPoly(ctx, [[L, B], [R, B], [R - b, B - b], [L + b, B - b]], `rgba(0,0,0,${BEVEL_STYLE.darkBottom})`);
          ctx.restore();
        });
      });
    },
  });
}

// ---------- Offline queue (localStorage) ----------
const OFFLINE_QUEUE_KEY = "offline_queue_v2";
function loadOfflineQueue() {
  try { const raw = localStorage.getItem(OFFLINE_QUEUE_KEY); return raw ? JSON.parse(raw) : []; }
  catch { return []; }
}
function saveOfflineQueue(q) {
  try { localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(q)); } catch {}
}
function enqueueOffline(table, payload) {
  const q = loadOfflineQueue();
  q.push({ localId: "local_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8), table, payload, created_at: new Date().toISOString() });
  saveOfflineQueue(q);
}
// Batas percobaan untuk item yang DITOLAK server (bukan gagal jaringan),
// mis. error validasi/trigger/constraint. Setelah batas ini item dipindah
// ke "offline_queue_failed_v2" supaya tidak dicoba ulang selamanya tiap 20
// detik (dan tidak menghalangi item lain). Isinya masih bisa dicek manual
// lewat DevTools > Application > Local Storage.
const OFFLINE_QUEUE_FAILED_KEY = "offline_queue_failed_v2";
const OFFLINE_MAX_REJECTED_ATTEMPTS = 5;
function moveToFailedQueue(items) {
  if (!items.length) return;
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_FAILED_KEY);
    const failed = raw ? JSON.parse(raw) : [];
    localStorage.setItem(OFFLINE_QUEUE_FAILED_KEY, JSON.stringify(failed.concat(items)));
  } catch {}
}
async function runOfflineQueueSync() {
  const q = loadOfflineQueue();
  if (q.length === 0) return { synced: 0, dropped: 0 };
  const syncedIds = new Set();
  const rejected = new Map(); // localId -> pesan error (ditolak server)
  // Dikirim paralel (bukan satu-satu) supaya antrean panjang tidak lama,
  // tapi dalam 2 tahap: data produksi dulu, baru downtime. Trigger database
  // (link_and_validate_downtime) mewajibkan baris produksi di jam yang sama
  // sudah ada -- kalau dikirim barengan, downtime bisa ditolak duluan.
  const phases = [
    q.filter((item) => item.table !== "downtime_log"),
    q.filter((item) => item.table === "downtime_log"),
  ];
  for (const items of phases) {
    if (!items.length) continue;
    const results = await Promise.allSettled(
      items.map((item) => insertIdempotent(item.table, item.payload))
    );
    results.forEach((res, i) => {
      const item = items[i];
      if (res.status === "fulfilled" && !res.value.error) { syncedIds.add(item.localId); return; }
      const err = res.status === "rejected" ? res.reason : res.value.error;
      if (!isNetworkError(err)) rejected.set(item.localId, (err && err.message) || String(err));
    });
  }
  // PENTING: baca ULANG antrean terbaru sebelum menyimpan. Selama request di
  // atas berjalan, bisa saja ada data baru yang masuk antrean (operator simpan
  // lagi saat sinyal putus) -- dulu antrean langsung ditimpa pakai sisa item
  // lama, sehingga data baru itu HILANG. Sekarang yang dibuang cuma item yang
  // benar-benar sudah tersinkron.
  const remaining = [];
  const dropped = [];
  loadOfflineQueue().forEach((item) => {
    if (syncedIds.has(item.localId)) return;
    if (rejected.has(item.localId)) {
      item.attempts = (item.attempts || 0) + 1;
      item.lastError = rejected.get(item.localId);
      if (item.attempts >= OFFLINE_MAX_REJECTED_ATTEMPTS) { dropped.push(item); return; }
    }
    remaining.push(item);
  });
  saveOfflineQueue(remaining);
  moveToFailedQueue(dropped);
  return { synced: syncedIds.size, dropped: dropped.length };
}
async function trySyncOfflineQueue() {
  // Antrean offline dipakai bareng semua line (1 key localStorage). Kalau
  // beberapa tab/line dibuka di HP yang sama, dulu semuanya bisa sync item
  // yang SAMA bersamaan -> data masuk dobel ke database. Web Locks API bikin
  // cuma 1 tab yang sync dalam satu waktu; tab lain cukup lewati giliran ini.
  if (navigator.locks && navigator.locks.request) {
    return navigator.locks.request("offline_queue_sync", { ifAvailable: true }, (lock) =>
      lock ? runOfflineQueueSync() : { synced: 0, dropped: 0 }
    );
  }
  return runOfflineQueueSync();
}
function isNetworkError(err) {
  if (!navigator.onLine) return true;
  return /fetch|network|failed to fetch/i.test((err && err.message) || String(err));
}

// ---------- Insert anti-dobel (client_ref) ----------
// Kenapa perlu ini: kalau request INSERT yang pertama sebenarnya SUKSES
// di server, tapi balasannya hilang di tengah jalan (sinyal wifi pabrik
// putus-putus pas lagi nunggu respons -- sering terjadi operator shift
// pagi), kode di atas menyangka gagal (isNetworkError = true) lalu
// mengantrekan payload yang SAMA utk dikirim ulang lewat offline queue.
// Hasilnya: 2 baris identik di database (production_log/downtime_log/
// dandori_log/production_log_new), walau sumber aslinya cuma 1 kejadian.
// Itu sebabnya "Rekap Downtime" bisa tampil dobel padahal spreadsheet
// cuma 1 baris -- bug-nya ada di SINI, bukan di query tampilannya.
//
// Perbaikan: tiap insert BARU (bukan update) dibekali client_ref (UUID
// dibuat sekali di HP, ikut nebeng kalau payload-nya diantrekan & dikirim
// ulang). Kolom client_ref diberi UNIQUE constraint di database (lihat
// migration_fix_insert_duplikat.sql). Kalau pengiriman ulang kena
// constraint itu, artinya baris itu MEMANG sudah pernah berhasil
// tersimpan dari percobaan sebelumnya -- dianggap sukses (ambil baris
// yang sudah ada), BUKAN bikin baris baru lagi.
function genClientRef() {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
  // Fallback kalau browser sangat lama tidak punya crypto.randomUUID.
  return "cr-" + Date.now() + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}
function isUniqueViolation(err) {
  return !!(err && (err.code === "23505" || /duplicate key value|already exists/i.test((err && err.message) || String(err))));
}
async function insertIdempotent(table, payload) {
  const res = await supabaseClient.from(table).insert(payload).select().single();
  if (!res.error) return { data: res.data, error: null, duplicate: false };
  if (payload && payload.client_ref && isUniqueViolation(res.error)) {
    const existing = await supabaseClient.from(table).select().eq("client_ref", payload.client_ref).maybeSingle();
    if (!existing.error && existing.data) return { data: existing.data, error: null, duplicate: true };
  }
  return { data: null, error: res.error, duplicate: false };
}

const MACHINE_OPTIONS = [
  { key: "E-02", label: "E-02" }, { key: "E-03", label: "E-03" },
  { key: "E-04", label: "E-04" }, { key: "E-05", label: "E-05" },
  { key: "E-06", label: "E-06" }, { key: "E-07", label: "E-07" },
];

// ---------- Jadwal Shift & Break ----------
// Jam break TIDAK ditulis sebagai daftar tersendiri lagi. Break itu pada
// dasarnya adalah JEDA ANTAR BLOK di DKD_TIME_TABLE, jadi sekarang dihitung
// langsung dari tabel blok itu. Dulu keduanya ditulis terpisah dan sempat
// melenceng: tabel blok bilang istirahat siang 11:50-12:30, tabel break
// bilang 12:05-12:45, akibatnya baris 12:30-13:30 ikut dihitung break 15
// menit padahal istirahatnya sudah selesai. Dengan cara ini, mengubah tabel
// blok otomatis mengubah jam break-nya juga.

function mkDate(base, h, m, addDay = 0) {
  const x = new Date(base); x.setDate(x.getDate() + addDay); x.setHours(h, m, 0, 0); return x;
}

// Tentukan shift (1/2) yang mencakup 'now', beserta batas nominal mulainya
// (dipakai buat menjepit perhitungan jeda supaya tidak lompat hari/shift).
function shiftPeriodFor(now) {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const s1start = mkDate(base, 7, 0), s1end = mkDate(base, 19, 30);
  if (now >= s1start && now < s1end) return { shift: 1, start: s1start, end: s1end };
  if (now >= s1end) {
    const s2end = mkDate(base, 7, 0, 1);
    return { shift: 2, start: s1end, end: s2end };
  }
  const prevBase = mkDate(base, 0, 0, -1);
  const prevS2start = mkDate(prevBase, 19, 30);
  return { shift: 2, start: prevS2start, end: s1start };
}

// Jeda antar blok untuk satu jadwal ("senKam1" / "jumat1" / "shift2"),
// dalam menit sejak 00:00 hari jangkar. Untuk shift 2, jam di bawah 19:00
// berarti sudah lewat tengah malam, jadi ditambah 24 jam.
function breakRangesFromBlocks(key) {
  const blok = [];
  for (let i = 1; i <= 11; i++) {
    const v = DKD_TIME_TABLE[i] && DKD_TIME_TABLE[i][key];
    if (!v) continue;
    let a = dkdTimeToMinutes(v[0]), z = dkdTimeToMinutes(v[1]);
    if (key === "shift2") { if (a < 19 * 60) a += 1440; if (z <= 19 * 60) z += 1440; }
    blok.push([a, z]);
  }
  blok.sort((p, q) => p[0] - q[0]);
  const out = [];
  for (let i = 1; i < blok.length; i++) {
    if (blok[i][0] > blok[i - 1][1]) out.push([blok[i - 1][1], blok[i][0]]);
  }
  return out;
}

function breakWindowsForPeriod(period) {
  const dateAnchor = new Date(period.start); dateAnchor.setHours(0, 0, 0, 0);
  const key = period.shift === 1 ? (dateAnchor.getDay() === 5 ? "jumat1" : "senKam1") : "shift2";
  // setHours menerima menit lebih dari 59, jadi 1460 menit = besok 00:20.
  return breakRangesFromBlocks(key).map(([a, z]) => ({
    start: mkDate(dateAnchor, 0, a % 1440, Math.floor(a / 1440)),
    end: mkDate(dateAnchor, 0, z % 1440, Math.floor(z / 1440)),
  }));
}

// Berapa menit dari [wa,wk] yang jatuh di jadwal break resmi (otomatis).
function computeBreakMinutes(waIso, wkIso) {
  const wa = new Date(waIso), wk = new Date(wkIso);
  const period = shiftPeriodFor(wa);
  const windows = breakWindowsForPeriod(period);
  let total = 0;
  windows.forEach((w) => {
    const os = Math.max(w.start.getTime(), wa.getTime());
    const oe = Math.min(w.end.getTime(), wk.getTime());
    if (oe > os) total += (oe - os) / 60000;
  });
  return Math.round(total);
}

function fmtNum(n) {
  if (n === null || n === undefined || n === "") return "-";
  const num = Number(n);
  if (Number.isNaN(num)) return "-";
  return num.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
function fmtDecimal(n, digits = 2) {
  if (n === null || n === undefined || n === "") return "-";
  const num = Number(n);
  if (Number.isNaN(num)) return "-";
  return num.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtRupiah(n) {
  if (n === null || n === undefined || n === "") return "-";
  const num = Number(n);
  if (Number.isNaN(num)) return "-";
  return "Rp " + num.toLocaleString("id-ID", { maximumFractionDigits: 0 });
}
function fmtClock(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}
function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
// PENTING: date.toISOString().slice(0,10) mengonversi ke UTC dulu -- karena
// WIB = UTC+7, tengah malam lokal jadi jam 17:00 hari sebelumnya di UTC,
// sehingga tanggalnya terpotong mundur 1 hari. Pakai ini untuk tanggal lokal.
// Jam lokal 'HH:MM' -- dipakai sebagai default field Jam di form NG Inline & Repair.
function localTimeStr(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
// Gabungkan tanggal ('YYYY-MM-DD') + jam ('HH:MM') jadi ISO string timestamptz,
// dipakai backend buat mencocokkan ke baris produksi (production_log_id).
// Hari produksi = 07:00 sampai 07:00 berikutnya. Jam 00:00-06:59 masih milik hari produksi SEBELUMNYA.
function hariProduksiStr(d) { return localDateStr(new Date(d.getTime() - 7 * 3600 * 1000)); }
// Repair: "tanggal" = hari produksi. Jam sebelum 07:00 berarti dini hari di tanggal kalender berikutnya.
function waktuRepairIso(tanggal, jam) {
  if (!tanggal || !jam) return null;
  let tgl = tanggal;
  if (jam < "07:00") { const d = new Date(tanggal + "T00:00:00"); d.setDate(d.getDate() + 1); tgl = localDateStr(d); }
  return tanggalJamToIso(tgl, jam);
}
function tanggalJamToIso(tanggal, jam) {
  if (!tanggal || !jam) return null;
  const d = new Date(`${tanggal}T${jam}:00`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

// CATATAN: fungsi bantu NG Inline & Downtime (ngHariProduksi,
// cocokkanNgKeBarisProduksi, ambilNgInlineHariProduksi,
// cocokkanDowntimeKeBaris, ambilDowntimeUntukBaris) SEKARANG ADA DI
// assets/produksi-join.js -- dimuat lewat <script> sebelum file ini.
// Dipindah ke sana supaya halaman Data Mentah memakai aturan yang SAMA
// PERSIS; dulu tiap halaman punya caranya sendiri dan satu perbaikan
// tidak pernah ikut ke halaman lain.

// =========================================================
// Export Excel -- dipakai bareng oleh semua tab (Riwayat Produksi,
// Downtime, NG Inline, Repair). `rows` adalah array object biasa, key-nya
// dipakai langsung sebagai nama kolom di file Excel (urutan key = urutan
// kolom). File langsung ke-download di browser, tidak lewat server.
function exportRowsToExcel(filename, rows) {
  if (!window.XLSX) {
    alert("Fitur Export Excel belum siap dimuat, coba beberapa detik lagi lalu ulangi.");
    return false;
  }
  if (!rows || rows.length === 0) {
    alert("Tidak ada data untuk di-export (cek filter tanggal/pencarian, mungkin hasilnya kosong).");
    return false;
  }
  const ws = XLSX.utils.json_to_sheet(rows);
  // Lebar kolom otomatis kira-kira ngikutin isi terpanjang tiap kolom,
  // biar gak semua kolom sempit banget pas dibuka di Excel.
  const colWidths = Object.keys(rows[0]).map((key) => {
    const maxLen = rows.reduce((m, r) => Math.max(m, String(r[key] ?? "").length), key.length);
    return { wch: Math.min(Math.max(maxLen + 2, 10), 40) };
  });
  ws["!cols"] = colWidths;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Data");
  const tanggal = localDateStr(new Date());
  XLSX.writeFile(wb, `${filename}_${tanggal}.xlsx`);
  return true;
}

// =========================================================
// Kompres foto (NG Inline dll) di browser SEBELUM upload ke Supabase
// Storage. Foto dari kamera HP biasanya 3-8 MB -- untuk bukti NG di
// dashboard itu jauh lebih besar dari yang dibutuhkan (bikin upload
// lambat/gagal di sinyal pabrik yang lemah + boros kuota storage).
// Di sini foto di-resize (sisi terpanjang maks 1280px, proporsional,
// tidak diperbesar kalau aslinya sudah kecil) lalu disimpan ulang
// sebagai JPEG kualitas 0.72 -- hasilnya biasanya ~100-300 KB, masih
// jelas terbaca untuk keperluan dokumentasi NG.
// Kalau proses kompres gagal (mis. format file aneh / browser lama),
// foto ASLI tetap dipakai apa adanya -- jangan sampai gagal kompres
// bikin user tidak bisa simpan NG Inline sama sekali.
function compressImageFile(file, { maxDim = 1280, quality = 0.72 } = {}) {
  return new Promise((resolve) => {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      resolve(file); // bukan gambar (jarang terjadi, input accept="image/*") -- lewati saja
      return;
    }
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) { height = Math.round((height * maxDim) / width); width = maxDim; }
        else { width = Math.round((width * maxDim) / height); height = maxDim; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) { resolve(file); return; } // gagal encode -- fallback ke file asli
          // Kalau hasil kompres malah lebih besar dari aslinya (jarang,
          // biasanya file kecil/sudah dikompres sebelumnya), pakai aslinya saja.
          if (blob.size >= file.size) { resolve(file); return; }
          const newName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
          resolve(new File([blob], newName, { type: "image/jpeg" }));
        },
        "image/jpeg",
        quality
      );
    };
    img.onerror = () => { URL.revokeObjectURL(objectUrl); resolve(file); }; // gagal load -- fallback ke file asli
    img.src = objectUrl;
  });
}

// =========================================================
// Tombol "Lihat Dekidaka" (Performance Harian) -- kode papan Dekidaka ini
// DUPLIKAT SENGAJA dari dashboard-exhaust.html (bukan referensi/import),
// supaya tiap halaman line mandiri: bisa dibuka standalone (bukan cuma
// via iframe dashboard-exhaust.html) dan tidak perlu komunikasi
// antar-frame (postMessage dkk) yang ribet/rapuh. KALAU papan Dekidaka
// aslinya (tab Dekidaka di dashboard-exhaust.html) berubah strukturnya,
// salinan di sini HARUS disamakan manual juga.
// =========================================================
const DKD_LINES = ["E-02", "E-03", "E-04", "E-05", "E-06", "E-07"];
const DKD_COLUMN_LABELS = {
  "E-02": ["YHA/YR9", "K15B"],
  "E-03": ["D73F", "D40/D13"],
  "E-04": ["D40", "D41"],
  "E-05": ["889F", "D41/D13"],
  "E-06": ["D40/D41", "D98E"],
  "E-07": ["K15C", "D40"],
};
const DKD_BOARDS_PER_PAGE = 2;
// Warna aksen per line (border kiri board + warna judul besar "E-02" dkk)
// -- biar pas digeser ke samping gampang kebaca lagi ini board line mana.
const DKD_LINE_COLORS = {
  "E-02": "#1f4e79", "E-03": "#b3261e", "E-04": "#0b7a3b",
  "E-05": "#a85d00", "E-06": "#5b2d91", "E-07": "#0a7f8c",
};
const DKD_MP_COUNT_BY_LINE = { "E-02": 3, "E-03": 4, "E-04": 4, "E-05": 4, "E-06": 4, "E-07": 5 };
const DKD_DESC_ITEMS = ["Target", "Hasil Aktual", "Rasio Dekidaka", "Selisih", "Akumulasi Selisih", "Total Akumulasi Aktual"];
const DKD_MAINT_ITEMS = ["Abnormality", "Cleaning Nozzle", "Ganti tip", "Ganti Box", "Dandori", "MP"];
const DKD_ROWS_PER_BLOCK = DKD_DESC_ITEMS.length;
const DKD_TOTAL_BLOCKS = 11;
const DKD_BUILD = "20261207c";   // samakan dengan DEKI_VER di assets/dashboard-line.js dan --dkd-css-build di style.css
const DKD_CYCLE_ROWS_COUNT = 5;
// Tabel jadwalnya pindah ke assets/produksi-join.js (JADWAL_BLOK_JAM) supaya
// halaman yang tidak memuat berkas ini -- Data Mentah, tab Nippo Lama --
// memakai jadwal yang SAMA, bukan salinan yang bisa menyimpang. Isinya tidak
// berubah sedikit pun, cuma pindah tempat. produksi-join.js selalu dimuat
// lebih dulu daripada berkas ini di ketujuh halaman mesin.
const DKD_TIME_TABLE = JADWAL_BLOK_JAM;
function dkdTimeToMinutes(t) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}
function dkdIsMinuteInRange(mins, startMin, endMin) {
  if (startMin === endMin) return false;
  if (endMin > startMin) return mins >= startMin && mins < endMin;
  return mins >= startMin || mins < endMin;
}
function dkdFormatList(items) {
  const cleaned = items.filter(Boolean);
  if (!cleaned.length) return "";
  return cleaned.map((item) => `- ${item}`).join("\n");
}
function dkdBuildBlockRowsHTML(blockNo, nCols) {
  let rowsHTML = "";
  for (let idx = 0; idx < DKD_ROWS_PER_BLOCK; idx++) {
    const descItem = DKD_DESC_ITEMS[idx];
    const isLastRow = idx === DKD_ROWS_PER_BLOCK - 1;
    const isTargetRow = idx === 0; // baris "Target"/"Abnormality" -- diisi total durasi downtime blok ini
    const maintItem = DKD_MAINT_ITEMS[idx];
    let leadCells = "";
    if (idx === 0) {
      leadCells += `<td class="dkd-no-cell" rowspan="${DKD_ROWS_PER_BLOCK}"><span class="dkd-no-label">${blockNo}</span></td>`;
      // Part Number blok ini -- diisi dekidakaApplyProduction() dari
      // part number yang benar-benar dikerjakan di rentang jam blok ini.
      leadCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}"><div class="dkd-static dkd-part" data-block="${blockNo}"></div></td>`;
      leadCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}">
          <div class="dkd-waktu-box" data-block="${blockNo}">
            <div class="dkd-jam"><span class="dkd-t-start">--:--</span> - <span class="dkd-t-end">--:--</span></div>
            <div class="dkd-durasi">0 Menit</div>
          </div>
        </td>`;
    }
    const descCell = `<td class="${isLastRow ? "dkd-gray" : ""}"><div class="dkd-desc-row"><span class="dkd-lbl">${descItem}</span></div></td>`;
    // 2 kolom model (mis. "YHA/YR9" & "K15B"). data-row = indeks baris
    // dalam blok: 0 Target, 1 Hasil Aktual, 2 Rasio Dekidaka, 3 Selisih,
    // 4 Akumulasi Selisih, 5 Total Akumulasi Aktual -- dipakai
    // dekidakaApplyProduction() untuk menaruh angka di sel yang tepat.
    let modelCells = "";
    for (let c = 0; c < nCols; c++) {
      modelCells += `<td class="dkd-refcol${isLastRow ? " dkd-gray" : ""}"><div class="dkd-static dkd-val" data-block="${blockNo}" data-col="${c}" data-row="${idx}"></div></td>`;
    }
    const maintCell = `<td><div class="dkd-desc-row"><span class="dkd-lbl">${maintItem}</span></div></td>`;
    // Kolom "Ket" (Ireguller): baris 0 = Abnormality (menit downtime),
    // baris 4 = Dandori (menit), baris 5 = MP. Sisanya belum ada
    // sumber datanya (Cleaning Nozzle / Ganti tip / Ganti Box).
    const isDandoriRow = idx === 4;
    const ketExtraClass = isTargetRow ? " dkd-ket-abnormality" : (isDandoriRow ? " dkd-ket-dandori" : (isLastRow ? " dkd-mp-value" : ""));
    const ketCell = `<td class="${isLastRow ? "dkd-gray" : ""}"><div class="dkd-static${ketExtraClass}"${(isTargetRow || isDandoriRow || isLastRow) ? ` data-block="${blockNo}"` : ""}></div></td>`;
    let trailCells = "";
    if (idx === 0) {
      trailCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}"><div class="dkd-static dkd-static-text dkd-masalah" data-block="${blockNo}"></div></td>`;
      trailCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}"><div class="dkd-static dkd-static-text dkd-penanganan" data-block="${blockNo}"></div></td>`;
      trailCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}"><div class="dkd-static dkd-static-text dkd-pic" data-block="${blockNo}"></div></td>`;
      trailCells += `<td rowspan="${DKD_ROWS_PER_BLOCK}"><div class="dkd-static"></div></td>`;
    }
    rowsHTML += `<tr data-block="${blockNo}">${leadCells}${descCell}${modelCells}${maintCell}${ketCell}${trailCells}</tr>`;
  }
  return rowsHTML;
}
function dkdBuildAllBlocksHTML(nCols) {
  let html = "";
  for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) html += dkdBuildBlockRowsHTML(n, nCols);
  return html;
}
function dkdBuildEmptyCycleRows() {
  let html = "";
  for (let i = 1; i <= DKD_CYCLE_ROWS_COUNT; i++) html += `<tr><td>${i}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`;
  return html;
}
// Referensi di atas papan Dekidaka (kiri: waktu Cleaning Nozzle / Ganti tip / Tukar box,
// kanan: CT TARGET). Isi dari Excel per line (E-02 sampai E-07).
const DKD_REF_DATA = {
  "E-02": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "2", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "2", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "144", "25", "3", "YHA", "8,33"],
      ["2", "", "144", "25", "3", "YR9", "8,33"],
      ["3", "", "144", "25", "3", "K15B", "8,33"],
      ["4", "", "", "", "", "", ""],
    ],
  },
  "E-03": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "2", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "2", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "109", "33", "4", "D73F", "8,26"],
      ["2", "", "106", "34", "4", "D13", "8,50"],
      ["3", "", "106", "34", "4", "D40", "8,50"],
      ["4", "", "", "", "", "", ""],
    ],
  },
  "E-04": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "2", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "2", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "109", "33", "4", "D40/D41", "8,25"],
      ["2", "", "", "", "", "", ""],
      ["3", "", "", "", "", "", ""],
      ["4", "", "", "", "", "", ""],
    ],
  },
  "E-05": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "1", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "1", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "109", "33", "4", "889F", "8,25"],
      ["2", "", "109", "33", "4", "D40/D41", "8,25"],
      // D13 CT-nya sama dengan D40/D41 di line ini, tapi tetap ditulis
      // sebagai barisnya sendiri supaya Target per baris di Input Produksi
      // Per Jam ketemu saat part-nya terdaftar sebagai model D13.
      ["3", "", "109", "33", "4", "D13", "8,25"],
      ["4", "", "", "", "", "", ""],
    ],
  },
  "E-06": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "2", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "2", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "124", "29", "4", "D98E", "7,25"],
      ["2", "", "109", "33", "4", "D40/D41", "8,25"],
      ["3", "", "", "", "", "", ""],
      ["4", "", "", "", "", "", ""],
    ],
  },
  "E-07": {
    alat: [
      ["Cleaning Nozzle (detik)", "30", "1 kali /15 cycle", "2", "detik"],
      ["Ganti tip (detik)", "120", "1 kali /60 cycle", "2", "detik"],
      ["Tukar box", "10", "1 kali /30 cycle", "0,33", "detik"],
    ],
    ct: [
      ["1", "", "103", "35", "5", "K15C", "7,00"],
      ["2", "", "109", "33", "4", "D40/D41", "8,25"],
      ["3", "", "", "", "", "", ""],
      ["4", "", "", "", "", "", ""],
    ],
  },
};
function dkdBuildRefHTML(line) {
  const d = DKD_REF_DATA[line];
  if (!d) return `<div class="dkd-ref-placeholder">Referensi (Cleaning Nozzle / Ganti tip / Ganti Box) &amp; Cycle Time Target<br>-- menyusul setelah master data-nya diisi --</div>`;
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const alat = d.alat.map((r) => `<tr><td class="dkd-ref-l">${esc(r[0])}</td><td class="dkd-ref-n">${esc(r[1])}</td><td>${esc(r[2])}</td><td class="dkd-ref-n">${esc(r[3])}</td><td>${esc(r[4])}</td></tr>`).join("");
  const ct = d.ct.map((r) => `<tr>${r.map((c, i) => `<td${i === 4 || i === 5 ? ' class="dkd-ref-b"' : ""}>${esc(c)}</td>`).join("")}</tr>`).join("");
  return `<div class="dkd-ref-wrap">
    <table class="dkd-ref-tbl dkd-ref-alat"><tbody>${alat}</tbody></table>
    <div class="dkd-ref-ct"><div class="dkd-ref-judul">CT TARGET</div>
      <table class="dkd-ref-tbl"><thead><tr><th>NO</th><th>Date</th><th>CT</th><th>Out put/Jam</th><th>MP</th><th>MODEL</th><th>PCS/MP</th></tr></thead><tbody>${ct}</tbody></table>
    </div>
  </div>`;
}
// Cycle Time vs Takt Time -- kotak kecil TERPISAH, ditaruh di POJOK KIRI
// papan (sebelum teks besar nama line), bukan di dalam dkd-ref-wrap yang
// posisinya ketarik ke kanan (margin-left:auto).
//   Cycle Time: diambil apa adanya dari kolom CT di tabel CT TARGET (baris
//     pertama yang terisi) -- bukan dihitung ulang -- supaya angkanya
//     dijamin selalu sama persis dengan CT TARGET, tidak pernah beda sendiri.
//   Takt Time: "-" dulu, nanti diisi dari halaman induk (Dashboard Line)
//     lewat postMessage "dekidakaTalkTime" (lihat listener di dekidakaInit).
function dkdBuildTalkHTML(line) {
  const d = DKD_REF_DATA[line];
  const ctVal = d ? (d.ct.find((r) => r[2] !== "") || [])[2] || "" : "";
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<table class="dkd-ref-tbl dkd-ref-talk"><tbody>
      <tr><td class="dkd-ref-l">Cycle Time</td><td class="dkd-ref-n">${esc(ctVal)}</td><td>detik</td></tr>
      <tr><td class="dkd-ref-l">Takt Time</td><td class="dkd-ref-n dkd-takt-val">-</td><td>detik</td></tr>
    </tbody></table>
    <div class="dkd-talk-mentah">Jam Kerja: <span class="dkd-talk-wh">-</span> | Qty Produksi: <span class="dkd-talk-qty">-</span></div>`;
}
// Kolom model di samping "Desc": dasarnya DKD_COLUMN_LABELS, lalu disesuaikan dengan tabel
// CT TARGET line itu: (1) kolom gabungan (mis. "D40/D13") dipecah kalau tiap modelnya
// berdiri sendiri di CT TARGET, (2) model CT TARGET yang belum punya kolom ditambahkan
// kolom baru, (3) urutan kolom mengikuti urutan baris CT TARGET.
function dkdTokens(label) {
  return String(label || "").split("/").map((x) => x.trim().toUpperCase()).filter(Boolean);
}
function dkdGetColumns(line) {
  const base = (DKD_COLUMN_LABELS[line] || ["D73F", "889F"]).slice();
  const ref = DKD_REF_DATA[line];
  if (!ref) return base;
  const ctModels = ref.ct.map((r) => String(r[5] || "").trim()).filter(Boolean);
  const berdiri = new Set(ctModels.filter((m) => dkdTokens(m).length === 1).map((m) => m.toUpperCase()));
  let cols = [];
  base.forEach((lbl) => {
    const t = dkdTokens(lbl);
    if (t.length > 1 && t.every((x) => berdiri.has(x))) t.forEach((x) => cols.push(x));
    else cols.push(lbl);
  });
  ctModels.forEach((m) => {
    const mt = dkdTokens(m);
    if (!cols.some((c) => dkdTokens(c).some((x) => mt.includes(x)))) cols.push(m);
  });
  const urut = (c) => {
    const ct = dkdTokens(c);
    const i = ctModels.findIndex((m) => dkdTokens(m).some((x) => ct.includes(x)));
    return i < 0 ? 999 : i;
  };
  return cols.map((c, i) => ({ c, i, k: urut(c) })).sort((a, b) => a.k - b.k || a.i - b.i).map((o) => o.c);
}
// Target pcs 1 blok = menit x Out put/Jam / 60, dibulatkan ke atas. "Out put/Jam" diambil dari
// baris CT TARGET yang modelnya sama dengan kolom. Kosong (null) kalau tidak ketemu.
function dkdTargetBlok(line, kolomLabel, menit) {
  const ref = DKD_REF_DATA[line];
  if (!ref || !(menit > 0)) return null;
  const ct = dkdTokens(kolomLabel);
  const row = ref.ct.find((r) => dkdTokens(r[5]).some((x) => ct.includes(x)));
  if (!row) return null;
  const out = parseFloat(String(row[3]).replace(",", "."));
  if (!(out > 0)) return null;
  return Math.ceil((menit * out) / 60 - 1e-9);
}
// Mode ringkas (papan di kotak kecil Dashboard Line): kolom dirapatkan supaya papan jauh lebih
// sempit. Print/PDF selalu memakai ukuran penuh -> salinan dikembalikan ke penuh.
function dkdKembalikanPenuh(el) {
  el.classList.remove("dkd-ringkas");
  const t = el.querySelector("table.dkd-main");
  if (t) { t.style.width = ""; t.style.flex = ""; delete t.dataset.baseW; t.querySelectorAll("col").forEach((c) => { c.style.width = ""; }); }
}
function dkdTerapkanRingkas(board) {
  board.classList.add("dkd-ringkas");
  const t = board.querySelector("table.dkd-main");
  if (!t) return;
  // Tabel fixed-layout yang lebarnya dipaksa 1px akan melebar sendiri sebesar jumlah lebar kolom.
  t.style.width = "1px"; t.style.flex = "0 0 auto";
  const w = t.offsetWidth;
  t.style.width = w ? w + "px" : "";
}
// Mode ringkas: lebarkan kolom Masalah & Penanganan sampai papan memenuhi lebar kotak
// (tidak ada area kosong kiri-kanan). Dipanggil sebelum menghitung skala pas-layar.
function dkdIsiLebar(board, availW, availH) {
  if (!board.classList.contains("dkd-ringkas")) return;
  const t = board.querySelector("table.dkd-main");
  const cm = t && t.querySelector("col.dkd-c-masalah"), cp = t && t.querySelector("col.dkd-c-penanganan");
  if (!cm || !cp) return;
  if (!t.dataset.baseW) {
    t.dataset.baseW = parseFloat(t.style.width) || t.offsetWidth;
    t.dataset.baseM = cm.offsetWidth || 110; t.dataset.baseP = cp.offsetWidth || 100;
  }
  const baseW = +t.dataset.baseW, baseM = +t.dataset.baseM, baseP = +t.dataset.baseP;
  const pasang = (extra) => {
    cm.style.width = (baseM + extra * 0.55) + "px"; cp.style.width = (baseP + extra * 0.45) + "px";
    t.style.width = (baseW + extra) + "px";
  };
  let extra = 0; pasang(0);
  for (let i = 0; i < 4; i++) {
    const bw = board.offsetWidth, bh = board.offsetHeight;
    if (!bw || !bh) break;
    const want = availW * bh / availH;          // lebar papan agar rasionya sama dengan kotak
    const next = Math.max(0, extra + (want - bw));
    if (Math.abs(next - extra) < 2) break;
    extra = next; pasang(extra);
  }
}
// Cetak/PDF potret: tinggikan baris tabel sampai papan mengisi halaman A4 (rasio lebar:tinggi area cetak).
function dkdIsiTinggi(clone, rasio) {
  const t = clone.querySelector("table.dkd-main");
  if (!t) return;
  const cells = t.querySelectorAll("tbody td");
  const n = Math.max(1, t.querySelectorAll("tbody tr").length);
  let pad = 0;
  for (let i = 0; i < 4; i++) {
    const w = clone.offsetWidth, h = clone.offsetHeight;
    if (!w || !h) return;
    const sisa = w / rasio - h;
    if (Math.abs(sisa) < 4) break;
    pad = Math.max(0, pad + sisa / n / 2);
    t.style.setProperty("--dkd-pad-fill", pad.toFixed(2) + "px");
  }
}
function dkdBuildBoardHTML(line) {
  const cols = dkdGetColumns(line);
  const today = new Date();
  const yyyy = today.getFullYear(), mm = String(today.getMonth() + 1).padStart(2, "0"), dd = String(today.getDate()).padStart(2, "0");
  return `
    <div class="dkd-top-row">
      <div class="dkd-talk-wrap">${dkdBuildTalkHTML(line)}</div>
      <div class="dkd-big-line">${line}</div>
      <div class="dkd-tables-wrap">
        ${dkdBuildRefHTML(line)}
      </div>
    </div>
    <div class="dkd-info-bar">
      <div class="dkd-field-group">
        <div class="dkd-field">LINE&nbsp;<span>${line}</span></div>
        <div class="dkd-field">TANGGAL&nbsp;<input class="dkd-tanggal" type="date" value="${yyyy}-${mm}-${dd}"></div>
      </div>
      <div class="dkd-actions">
        <button type="button" class="dkd-btn dkd-btn-print" title="Print">🖨</button>
        <button type="button" class="dkd-btn dkd-btn-pdf" title="Export PDF">📄</button>
      </div>
      <div class="dkd-field">SHIFT&nbsp;
        <select class="dkd-shift">
          <option value="1">1</option>
          <option value="2">2</option>
        </select>
      </div>
    </div>
    <style>
      /* Blok yang ada downtime: SEMUA baris blok ikut merah muda. Aturan zebra umum
         (tbody tr:nth-child(even) td) lebih kuat dari tr.dkd-row-alert td di style.css,
         jadi baris genap tadinya tetap putih/abu -- di sini dikalahkan. */
      .dkd-board tbody tr.dkd-row-alert:nth-child(n) td,
      .dkd-board tbody tr.dkd-row-alert:nth-child(n):hover td { background:#fff1f0; }
    </style>
    <div class="dkd-table-with-summary">
      <table class="dkd-main">
        <colgroup>
          <col class="dkd-c-no"><col class="dkd-c-part"><col class="dkd-c-waktu"><col class="dkd-c-desc">
          ${cols.map(() => '<col class="dkd-c-model">').join("")}<col class="dkd-c-maint"><col class="dkd-c-ket">
          <col class="dkd-c-masalah"><col class="dkd-c-penanganan"><col class="dkd-c-pic"><col class="dkd-c-deadline">
        </colgroup>
        <thead>
          <tr>
            <th>No</th><th>Part<br>Number</th><th>Waktu</th><th>Desc</th>${cols.map((c) => `<th>${c}</th>`).join("")}
            <th colspan="2">Ireguller</th><th>Masalah</th><th>Penanganan</th><th>Pic</th><th>Deadline</th>
          </tr>
        </thead>
        <tbody class="dkd-tbody">${dkdBuildAllBlocksHTML(cols.length)}</tbody>
      </table>
      <div class="dkd-summary">
        <div class="dkd-card"><div class="dkd-card-lbl">Dekidaka Rasio</div><div class="dkd-card-val dkd-dekidaka-rasio">0.0%</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Jam Produksi (Menit)</div><div class="dkd-card-val dkd-jam-produksi">0</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Qty Produksi</div><div class="dkd-card-val dkd-qty-produksi">0</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Downtime (Menit)</div><div class="dkd-card-val dkd-downtime-menit">0</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Downtime Rasio</div><div class="dkd-card-val dkd-downtime-rasio">0.0%</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Dandori (Menit)</div><div class="dkd-card-val dkd-dandori-total">0</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Repair Qty</div><div class="dkd-card-val dkd-repair-qty">0</div></div>
        <div class="dkd-card"><div class="dkd-card-lbl">Straight Pass Rasio</div><div class="dkd-card-val dkd-straightpass">0</div></div>
      </div>
    </div>
  `;
}


// =========================================================
// Komponen utama
// =========================================================
function machinePage(machineKey, machineLabel, extraFields, routingMax, kategoriOptions, stationConfig) {
  // State viewer 3D (Three.js) disimpan di variabel closure biasa (BUKAN
  // properti reactive Alpine) karena objek internal Three.js (matrix,
  // buffer, dsb) punya property non-configurable yang bentrok kalau
  // dibungkus Proxy reaktif Alpine -> error "read-only ... proxy".
  let repairThreeState = null;
  // Promise pemuatan riwayat produksi/non-produksi/planning (dimuat di
  // belakang layar setelah form tampil). clickMulai() menunggu ini dulu
  // kalau operator klik Mulai sebelum datanya sampai. Disimpan di closure,
  // bukan properti reaktif Alpine.
  let historyReadyPromise = null;
  let historyReady = false;
  // Download file model 3D yang sedang/sudah berjalan: url -> Promise<ArrayBuffer>.
  // Dipakai bareng oleh prefetch di belakang layar & loadRepairModel, supaya
  // file yang sama tidak pernah diunduh 2x bersamaan.
  const repairModelBytesPromises = new Map();
  // view.id yang sedang dimuat viewer-nya -- cegah loadRepairModel dobel
  // (dulu x-effect + selectRepairView/addRepairView bisa sama-sama memicu
  // load untuk part yang sama -> file 1,7 MB diunduh & di-parse 2x).
  let repairLoadInFlightViewId = null;
  const repairGeometryCache = new Map(); // view.id -> { object: THREE.Mesh|THREE.Group, box: THREE.Box3 } (biar ganti part gak fetch ulang file 3D-nya)
  // Peta ruang kosong tiap gambar Area (url -> grid latar/isi). Dipakai
  // menaruh kotak angka di bagian gambar yang kosong, bukan menimpa part.
  const rekapPetaKosongCache = new Map();
  // Warna garis las (Point bentuk jalur/path) -- merah normal, oranye
  // saat digambar (drag berlangsung), oranye-terang saat kursor lagi
  // nempel/hover di garisnya (lihat buildWeldLineMarker & setRepairHover).
  const WELD_LINE_COLOR = "#dc2626";
  const WELD_LINE_HOVER_COLOR = "#fb923c";
  const WELD_LINE_DRAW_COLOR = "#fbbf24";
  const WELD_LINE_OPACITY_VIEW = 0;     // Mode Lihat biasa -- INVISIBLE total, cuma nongol pas di-hover
  const WELD_LINE_OPACITY_EDIT = 0.55;  // Mode Edit Point -- tetap keliatan (tipis) biar admin bisa kelola
  const WELD_LINE_HOVER_OPACITY = 1;    // pas kursor/jari nempel -- nyala jelas, di mode manapun
  // Point yang lagi DIPILIH (buat Geser/Ukuran/Edit Titik) -- warna hijau,
  // selalu nyala jelas, beda dari merah biasa & oranye hover, biar keliatan
  // jelas Point mana yang lagi diedit (lihat selectRepairPoint & buildWeldLineMarker).
  const WELD_LINE_SELECTED_COLOR = "#16a34a";
  const WELD_LINE_OPACITY_SELECTED = 0.95;
  const VERTEX_HANDLE_COLOR = "#2563eb"; // bola kecil biru -- handle buat geser 1 titik jalur (Edit Titik)
  const BBOX_HANDLE_COLOR = "#f97316"; // kotak kecil oranye -- handle Ukuran gaya Excel/PowerPoint (sudut & tengah sisi)
  return {
    session: null, profile: null, tab: (() => { try { return new URLSearchParams(location.search).get("solo3d") === "1" ? "repair" : "produksi_new"; } catch (e) { return "produksi_new"; } })(), loading: true,
    riwayatExportMonth: localDateStr(new Date()).slice(0, 7),
    downtimeExportMonth: localDateStr(new Date()).slice(0, 7),
    ngInlineExportMonth: localDateStr(new Date()).slice(0, 7),
    repairExportMonth: localDateStr(new Date()).slice(0, 7),
    errorMsg: "", successMsg: "",
    extraFields, routingMax: routingMax || 0,
    kategoriOptions: kategoriOptions || ["MESIN", "DIES", "OTHER"],
    stationConfig: stationConfig || { mode: "none" },
    tandemVariant: null,
    mobileNavOpen: false,
    sidebarCollapsed: AppPref.sidebarAwal(true),
    // true kalau halaman ini dibuka via Dashboard Exhaust -> tab "Performance"
    // (lewat <iframe src="machines/e-0X.html?tab=performance">). Dihitung
    // langsung di sini (bukan di init()) supaya dari awal render chrome
    // penuh (header, nav tab, andon) sudah tersembunyi -- gak nunggu init()
    // selesai dulu baru disembunyikan (menghindari "kedip" kelihatan sekilas).
    embedMode: (() => {
      try { return new URLSearchParams(location.search).get("tab") === "performance"; }
      catch (e) { return false; }
    })(),
    theme: localStorage.getItem("theme_v1") || "light",
    toggleTheme() {
      this.theme = this.theme === "dark" ? "light" : "dark";
      localStorage.setItem("theme_v1", this.theme);
      document.documentElement.setAttribute("data-theme", this.theme);
      this.$nextTick(() => {
        this.renderPerfChart(this.activePerfSection);
        this.renderPerfPie(this.activePerfSection);
      });
    },
    isOnline: navigator.onLine, pendingCount: 0, syncing: false,
    nowTick: Date.now(), // detak tiap detik, dipakai buat jam "sampai sekarang" yang live

    lines: {}, // per stasiun: state machine produksi
    productionRows: [], downtimeRows: [], nonProduksiRows: [], planningRows: [],

    // ---- Input Produksi BARU (form ringkas, terpisah dari yang lama) ----
    produksiNewRows: [], produksiNewEditingId: null, produksiNewSaving: false,
    produksiNewForm: {
      waktu_awal: "", waktu_akhir: "", part_number: "", qty: "",
      break_menit: "", dandori_menit: "", waktu_problem_menit: "", total_repair_menit: "",
    },
    partNumberList: [], problemList: [], causeList: [], areaList: [], nonProduksiTypeList: [],
    ngAreaMasterList: [],
    newPartNumberValue: "", newProblemValue: "", newCauseValue: "", newAreaValue: "", newNonProduksiTypeValue: "",
    newNgAreaModel: "", newNgAreaValue: "", newNgAreaProses: "", newNgAreaHarga: "",
    picOptions: ["DIES", "MESIN", "PE", "PROD", "PC-SUPP", "QC", "PRESS"],
    newProblemPic: "", newCauseProblemId: "",
    statusOptions: ["Temporary Action", "Permanent Action"],
    machineOptions: MACHINE_OPTIONS, partNumbersByLine: {},

    // ---- NG Inline (cascading: Line -> Model -> Part No / Area -> NG Proses) ----
    ngInlineRows: [], ngModelList: [], ngPartNoList: [], ngAreaOptions: [],
    ngTypeOptions: ["NG PRODUKSI", "NG TRIAL"],
    ngKategoriOptions: [
      "BOLONG", "KERIPUT", "KEROPOS", "WELD MELESET", "UNDERCUT", "AKURASI",
      "DOUBLE WELDING", "WELDING KECIL", "WELDING KURANG", "WELDING OVER",
      "PENDEK", "CRACK", "MATI LISTRIK", "OTHER",
    ],
    ngForm: { tanggal: localDateStr(new Date()), jam: localTimeStr(new Date()), type_ng: "", pic: "", model: "", part_number: "", area_id: "", area: "", ng_proses: "", qty: "", harga: 0, ng_kategori: "", reason: "" },
    ngFotoFile: null, ngFotoPreviewUrl: "", ngSaving: false, ngFotoCompressing: false,
    editingNgId: null, ngExistingFotoUrl: "",
    // Alamat foto yang sedang dibuka besar di layar (kosong = tidak ada yang
    // dibuka). Dipakai penampil foto di halaman yang sama, pengganti buka
    // tab baru saat foto di tabel Riwayat NG Inline diklik.
    fotoBesar: "",

    editingDowntimeId: null, dtForm: {},
    editingNonProduksiId: null, nonProduksiEditForm: {},
    riwayatFilter: { dari: "", sampai: "", part_number: "" },
    downtimeFilterProductionId: null, downtimeFilterLabel: "",

    // ---- Repair (klik titik di gambar part -> popup Qty + Kategori) ----
    repairViews: [], repairActiveViewId: null, repairPoints: [],
    repairKategoriOptions: [], newRepairKategoriValue: "",
    repairPartNoModelMap: {},
    repairModelOptions: [],   // daftar Model line ini (Master Data NG Inline)
    repairLogRows: [],
    repairForm: { tanggal: localDateStr(new Date()), jam: localTimeStr(new Date()), part_number: "", qty: "", qty_part: "", kategori_repair: "", ok_ng: "" },
    // Konteks blok jam kalau form Repair dibuka dari kolom Repair di Input
    // Produksi per jam (lihat pjBukaRepair). Isinya {label, part, tanggal,
    // jam, minIso, maxIso}. null = Repair diisi seperti biasa (jam sekarang).
    rpBatas: null,
    repairModalOpen: false, repairModalPoint: null, repairSaving: false,
    repairPartLocked: false, repairPartHint: "",
    editingRepairId: null,
    // Mode admin buat naruh titik baru di Master Data
    // repairShowAreas: tombol "Tampilkan Area" -- kalau operator bingung
    // areanya di mana, semua area ditampilkan samar sekaligus.
    // repairAreaSize: ukuran area baru, sebagai pecahan dari ukuran part.
    // repairDraftPoints: tap-tap jalur las yang belum disimpan
    // repairAreaSize: tebal jalur, sebagai pecahan dari ukuran part
    // repairTraceMode: "penuh" = 1 tap, jalur ditelusuri sampai ujung
    //                  "sebagian" = 2 tap, cuma di antara pangkal & ujung
    // "sambung": tap terus-menerus, tiap tap menyambung dari ujung
    // sebelumnya. Semua segmen digabung jadi SATU area saat ditekan Selesai.
    // repairBidangToleransi: seberapa jauh arah permukaan boleh berbelok
    // sebelum penyebaran berhenti (derajat). Makin kecil = makin patuh
    // pada bidang datar, makin besar = ikut melahap lekukan di sekitarnya.
    repairBidangToleransi: 20,
    repairTraceMode: "penuh", repairPartialStart: null,
    repairChainPath: [],      // seluruh titik jalur hasil sambungan
    repairChainAnchors: [],   // posisi tap-nya saja (buat bola penanda)
    repairChainSegs: [],      // panjang tiap segmen, buat Undo per segmen
    // Pilihan jam 24-jam (sama di PC / iPad / HP): dua kotak pilih Jam & Menit.
    jamOpsi: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")),
    menitOpsi: Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0")),
    gabungJam(cur, bagian, nilai) {
      if (nilai === "") return "";
      const [h = "", m = ""] = String(cur || "").split(":");
      return (bagian === "h" ? nilai : (h || "00")) + ":" + (bagian === "m" ? nilai : (m || "00"));
    },
    repairShowAreas: false, repairAreaSize: 0.02, repairDraftPoints: [],
    // repairLayarPenuh: tombol "Layar besar" di tab Repair -- model 3D
    // memenuhi layar supaya titik kecil lebih gampang dilihat dan disentuh.
    // Cukup penanda tampilan; ukuran kanvas otomatis menyesuaikan lewat
    // ResizeObserver yang sudah terpasang di observeRepair3DResize().
    repairLayarPenuh: false,
    // ===== RECORD REPAIR (rekap bulanan, bisa di-export Excel/PDF) =====
    // Dibuka lewat tombol "📋 Record Repair" di bar bawah kanvas 3D, di
    // samping "Mode Atur Area". SEMUA user boleh buka (bukan admin-only).
    //
    // Satu BARIS = satu titik repair (repair_points). Kolom "Area" dan
    // "Posisi & Kategori" sengaja DIKOSONGKAN: data itu belum ada di
    // database (repair_points cuma punya label), nanti diisi/diunggah
    // sendiri. Begitu kolomnya ada, cukup isi rekapBaris()-nya saja --
    // tata letak & export tidak perlu diubah.
    rekapBuka: false,
    rekapSibuk: false,
    rekapBulan: "",          // "YYYY-MM"
    rekapTanggal: "",        // "YYYY-MM-DD"; kosong = seluruh bulan
    rekapModel: "",          // model yang dipilih di picker (D40 / D13 / 889F / ...)
    rekapPart: "",           // Part No yang dipilih; kosong = semua part model itu
    rekapViewId: "",         // view 3D yang memuat model itu (dihitung sendiri)
    rekapData: null,         // { header, baris[], ringkasan }
    rekapAtur: false,        // Mode Atur (admin): kolom rekap jadi bisa diedit
    rekapTitik: [],          // titik milik model terpilih
    rekapAreaMaster: [],     // daftar Area (nama + urutan + gambar)
    rekapIdModel: [],        // view_id model itu + model kembarnya (model_url sama)
    rekapFoto: {},           // { "Jig 1": "https://...jpg" } -- gambar Posisi & Kategori
    rekapUnggah: "",         // nama Area yang fotonya sedang diunggah
    rekapWarisan: false,     // daftar Area yang tampil masih milik model lain (default)
    rekapMarker: [],         // posisi titik di atas gambar tiap Area
    rekapTaruh: "",          // Area yang sedang dalam mode "taruh titik"
    rekapTaruhPos: null,     // { area, x, y, bentuk } gambar baru, menunggu dipilih titiknya
    rekapAlat: "titik",      // alat gambar: "titik" | "jalur" | "lingkaran"
    rekapDraft: null,        // { area, t, p[], cx, cy, rx, ry } bentuk yang sedang ditarik
    // Dashboard Line (solo3d): jumlah Repair per titik/area pada 1 tanggal -> area menyala + angka di model.
    repairHeat: {}, repairHeatTgl: "", repairHariRows: [], repairKartu: null, repairKartuPos: null, repairPic: {}, repairModalTouch: null,
    repairEditMode: false, repairDrawShape: "freehand", repairSnapMode: false, repairNewViewLabel: "", repairNewViewFile: null, repairViewUploading: false,
    repairNewViewColor: "#9aa4ad",
    // Point yang lagi dipilih buat di-edit (Geser/Ukuran/Edit Titik), dan
    // sub-mode aksi yang lagi aktif buat Point itu (lihat selectRepairPoint,
    // setRepairActionMode, dan toolbar di HTML: repair-point-toolbar).
    repairSelectedPointId: null, repairPointActionMode: null, // null | 'move' | 'reshape'
    // State viewer 3D (Three.js) -- diisi runtime, bukan reactive data biasa
    repairModelLoading: false,
    repairModelStatus: "", // teks di overlay loading 3D (tahap + persen unduhan)

    // ---- Performance dashboard (3 seksi independen) ----
    perf: {
      // downtimeRows (Tahunan) -- isi tabel "5 Downtime Terburuk", sekarang
      // 5 BARIS DOWNTIME TERLAMA (kolom PIC / Problem Detail / Total
      // Losstime), bukan lagi ringkasan kategori+problem. Diambil lewat
      // fetchPerfYearDowntimeRows(). Field top5 di bawah dibiarkan karena
      // masih dipakai seksi lain.
      tahunan: { anchor: localDateStr(new Date()), loading: false, loaded: false, data: null, trend: [], chart: null, pieChart: null, top5: [], byCategory: [], downtimeRows: [] },
      // downtimeRows -- "Rekap Downtime" mentah sebulan penuh, strukturnya
      // disamakan dengan perfDowntimeRows punya Harian (lihat
      // fetchPerfMonthDowntimeRows), GANTI dari "5 Downtime Terburuk" + pie
      // "Downtime per Kategori" yang dulu dipakai di sini.
      bulanan: { anchor: localDateStr(new Date()), loading: false, loaded: false, data: null, trend: [], chart: null, pieChart: null, top5: [], byCategory: [], downtimeRows: [] },
      harian: { anchor: localDateStr(new Date()), loading: false, loaded: false, data: null, trend: [], chart: null, pieChart: null, top5: [], byCategory: [] },
    },

    isAdmin() {
      return this.profile?.role === "admin";
    },

    isLeaderOrAdmin() {
      if (!this.profile) return false;
      const r = (this.profile.role || "").toLowerCase();
      const j = (this.profile.jabatan || "").toLowerCase();
      return ["admin","leader"].includes(r) || ["admin","leader"].includes(j);
    },

    async init() {
      this.profile = profilCacheAmbil();   // tampilkan menu dulu dari ingatan, dikoreksi di bawah
      // Papan Dekidaka di dalam Dashboard Line (dekidaka-line.html?solo=1):
      // halaman induk SUDAH memeriksa login & hak akses. Dulu papan baru
      // dibangun setelah dua kali bolak-balik ke server (peran + profil),
      // sekarang langsung dibangun begitu sesi login ada di browser (tanpa
      // jaringan). Pemeriksaan lengkap tetap jalan di belakang -- kalau
      // gagal, halaman tetap dipantulkan seperti biasa -- dan datanya tetap
      // dijaga RLS di server.
      if (new URLSearchParams(location.search).get("solo") === "1") {
        let sesi = null;
        try { sesi = (await supabaseClient.auth.getSession()).data.session; } catch (e) { /* lanjut jalur biasa */ }
        if (sesi) {
          this.session = sesi;
          this.loading = false;
          this.dekidakaMulaiInline();
          (async () => { try { const s2 = await requireAuth(); if (s2) await requireStaff(s2); } catch (e) {} })();
          return;
        }
      }
      this.session = await requireAuth();
      if (!await requireStaff(this.session)) return;
      if (!this.session) return;
      // Mode "solo" (halaman dekidaka-line.html): HANYA papan Dekidaka. Tidak
      // memuat data produksi / repair / 3D / realtime halaman line sama sekali.
      if (new URLSearchParams(location.search).get("solo") === "1") {
        this.loading = false;
        this.dekidakaMulaiInline();
        return;
      }
      window.addEventListener("online", () => { this.isOnline = true; this.syncNow(); });
      window.addEventListener("offline", () => { this.isOnline = false; });
      setInterval(() => this.syncNow(), 20000);
      setInterval(() => { this.nowTick = Date.now(); }, 1000);

      try {
        this.ensureLines();
        // Cuma data yang BENERAN dibutuhin buat nampilin form yang ditunggu di
        // sini, biar layar "Memuat data..." hilang secepat mungkin.
        // Riwayat produksi (production_log + NG Inline), non-produksi, dan
        // planning SENGAJA tidak ditunggu -- fetchProduction() itu berat
        // (500 baris + query kedua ke ng_inline_log), dan sempat bikin
        // loading awal jadi lama. Data itu dimuat di belakang layar (lihat
        // historyReadyPromise di bawah); tombol Mulai yang menunggunya.
        const [profileRes] = await Promise.all([
          supabaseClient.from("profiles").select("*").eq("id", this.session.user.id).maybeSingle(),
          this.fetchProduksiNew(), this.fetchPartNumbers(), this.fetchNonProduksiTypes(),
          this.fetchNgModelsForLine(), this.fetchMesinSettings(),
        ]);
        if (profileRes.error) throw profileRes.error;
        this.profile = profileRes.data;
        profilCacheSimpan(profileRes.data);
        this.ngForm.pic = this.profile?.full_name || "";
        this.restoreLocalState();
        await this.fetchProduksiPartNumberOptions();
        this.watchAndAutosave();
        this.refreshPendingCount();
        // Data pokok buat nampilin tab "Input Produksi" udah lengkap di titik
        // ini -- jangan nunggu data tab lain / syncNow() / initRealtime()
        // lagi buat matiin layar "Memuat data...".
        this.loading = false;
        this.pjDepanSegarkan();   // tabel Plan di halaman depan

        // Riwayat buat alur Mulai/Selesai (deteksi jeda di clickMulai & daftar
        // rencana) -- di belakang layar, tapi tercatat promise-nya.
        historyReadyPromise = Promise.all([
          this.fetchProduction(), this.fetchNonProduksi(), this.fetchPlanning(),
        ]).catch((err) => {
          this.flash("Sebagian riwayat produksi gagal dimuat: " + (err.message || err), true);
        }).finally(() => { historyReady = true; });

        // Data tab lain diambil di belakang layar, TIDAK memblokir form
        // utama. Kalau operator sempat buka tab itu sebelum datanya sampai,
        // tabelnya sebentar kosong lalu otomatis keisi sendiri (reaktivitas
        // Alpine) -- bukan error, cuma nunggu giliran.
        // Promise-nya disimpan (bukan cuma ditembak lalu dilupakan) karena
        // pembuka Record Repair lewat ?rekap=1 HARUS menunggu batch ini:
        // lembar rekap butuh daftar model 3D (repair_views) dan daftar Part
        // No. Tanpa menunggu, lembarnya terbuka saat keduanya masih kosong
        // -> kolom Area, Point dan gambar posisi ikut kosong, padahal
        // datanya ada. Dibuka manual dari tab Repair tidak kena masalah ini
        // karena saat operator mengklik, data latarnya sudah sampai.
        this._dataTabLainSiap = Promise.all([
          this.fetchDowntime(), this.fetchProblems(), this.fetchCauses(), this.fetchAreas(),
          this.fetchNgInline(), this.fetchNgAreaMaster(), this.fetchRepairViews(), this.fetchRepairKategori(),
          this.fetchRepairLog(), this.fetchRepairPartNoOptions(),
        ]).then(() => {
          // Mulai unduh file model 3D part aktif di belakang layar, sedikit
          // ditunda supaya tidak rebutan jaringan dengan data utama.
          setTimeout(() => this.prefetchActiveRepairModel(), 1500);
        }).catch((err) => {
          this.flash("Sebagian data tab lain gagal dimuat: " + (err.message || err), true);
        });

        // "Mesin" 3D (Three.js + loader STL/3MF + kontrol rotasi) juga
        // disiapin dari sekarang di belakang layar -- bukan pas tab Repair
        // baru diklik. Jadi kalau operator buka tab Repair, yang ditunggu
        // tinggal file model part-nya doang, librarynya udah siap duluan.
        this.ensureThreeLib().catch(() => { /* biarin, nanti dicoba lagi pas tab Repair beneran dibuka */ });
        // Data Performance (Tahunan/Bulanan/Harian) SENGAJA TIDAK dimuat di sini.
        // Sebelumnya fetchAllPerf() dipanggil otomatis di init(), padahal itu
        // memicu puluhan request RPC sekaligus (tiap hari dalam sebulan +
        // tiap bulan/tahun + top5 + kategori, dikali 3 seksi) SETIAP kali
        // halaman line dibuka -- walau tab Performance belum tentu dibuka
        // user. Ini penyebab utama loading awal jadi sangat lama.
        // Sekarang data itu baru diambil saat tab/seksi Performance benar-benar
        // dibuka (lihat openPerformanceTab() & setActivePerfSection()).
        // Form Input Produksi Per Jam: setelah refresh, data hari berjalan datang BELAKANGAN
        // (produksi dimuat lebih lambat dari non-produksi). Begitu datanya masuk, isi ulang
        // form otomatis -- selama belum ada isian yang sedang diketik/disimpan.
        const isiUlangForm = () => {
          if (this.pjOpen && !this.pjDirty && !this.pjEdit && !this.pjSaving && !this.pjSibuk) this.pjMuat();
        };
        this.$watch("productionRows", isiUlangForm);
        this.$watch("nonProduksiRows", isiUlangForm);
        // Keluar dari tab Repair -> konteks blok jam dari kolom Repair
        // dilepas, supaya Repair yang diisi biasa nanti tidak terkunci di
        // jam blok yang sudah lewat.
        this.$watch("tab", (t) => { if (t !== "repair") this.rpBatas = null; });
        this.$watch("tandemVariant", () => {
          // Ganti varian tandem -> data performance lama sudah tidak relevan
          // (beda stasiun). Reset status "loaded" supaya diambil ulang saat
          // seksi yang bersangkutan dibuka lagi, bukan langsung fetch semua.
          Object.values(this.perf).forEach((st) => { st.loaded = false; st.data = null; });
          if (this.tab === "performance") this.fetchPerfSection(this.activePerfSection);
        });
        await this.syncNow();
        this.initRealtime();
        // Buka tab tertentu otomatis kalau halaman ini diminta lewat
        // ?tab=performance (dipakai Dashboard Exhaust -> tab "Performance"
        // yang nampilin halaman line ini apa adanya lewat <iframe>, persis
        // yang operator lihat di halaman line-nya sendiri -- bukan dibikin
        // ulang terpisah, supaya logika OEE/chart-nya selalu sama & gak
        // dobel dipelihara di 2 tempat).
        try {
          const wantTab = new URLSearchParams(location.search).get("tab");
          // &bagian=tahunan|bulanan|harian -> dipakai Dashboard Line: langsung ke bagian itu, tombol pilih bagian disembunyikan.
          const bagian = new URLSearchParams(location.search).get("bagian");
          if (wantTab === "performance" && ["tahunan", "bulanan", "harian"].includes(bagian)) {
            this.activePerfSection = bagian;
            document.documentElement.classList.add("perf-tanpa-chip");
          }
          if (wantTab === "performance") this.openPerformanceTab();
          // ?tab=repair&solo3d=1 -> dipakai Dashboard Line: HANYA model 3D (tanpa tombol edit, tanpa input Repair).
          if (wantTab === "repair" && new URLSearchParams(location.search).get("solo3d") === "1") {
            document.documentElement.classList.add("repair-solo");
            this.tab = "repair";
            this.repairSoloMulai();
          }
          // ?dekidaka=1 -> dipakai halaman Dashboard Line: papan Dekidaka
          // langsung terbuka, halaman line di belakangnya disembunyikan, dan
          // tombol Tutup memberi tahu halaman induk (postMessage).
          if (new URLSearchParams(location.search).get("dekidaka") === "1") this.dekidakaMulaiInline();
          // ?tab=repair&rekap=1 -> langsung buka lembar Record Repair. Dipakai
          // tombol Record Repair saat halaman ini sedang jadi iframe di
          // Dashboard Line: di sana rekapnya dibuka sebagai tab baru.
          if (wantTab === "repair" && new URLSearchParams(location.search).get("rekap") === "1") {
            this.tab = "repair";
            try { await this._dataTabLainSiap; } catch (e) { /* sebagian gagal, lanjut apa adanya */ }
            this.bukaRekapRepair();
          }
        } catch (e) { /* noop -- URL aneh, biarin default */ }
      } catch (err) {
        this.flash("Gagal memuat halaman: " + (err.message || err), true);
      } finally {
        this.loading = false;
      }
    },

    // =========================================================
    // REALTIME — biar semua tab/HP yang lagi buka line yang sama otomatis
    // ke-update begitu ADA SIAPA SAJA (device manapun) simpan/ubah/hapus
    // data Produksi/Downtime/Non-Produksi/NG Inline/Repair, TANPA reload.
    // Lewat RealtimeHub (assets/realtime.js): Supabase Realtime (perlu tabelnya
    // sudah didaftarkan ke publication `supabase_realtime`, lihat
    // migration_enable_realtime.sql) ATAU Pusher (lihat PUSHER.md).
    // =========================================================
    _rtChannel: null,
    _rtDebounceTimers: {},
    // Kumpulkan beberapa event yang datang beruntun (mis. sync offline
    // banyak baris sekaligus) jadi 1 kali fetch saja, biar tidak spam.
    debouncedRealtimeFetch(key, fn, delayMs = 400) {
      clearTimeout(this._rtDebounceTimers[key]);
      this._rtDebounceTimers[key] = setTimeout(fn, delayMs);
    },
    initRealtime() {
      if (this._rtChannel) return; // sudah jalan, jangan dobel subscribe
      const mesinFilter = `mesin=eq.${machineKey}`;
      const REALTIME_TABLE_FETCHERS = {
        production_log: () => this.fetchProduction(),
        production_log_new: () => this.fetchProduksiNew(),
        downtime_log: () => this.fetchDowntime(),
        dandori_log: () => this.fetchNonProduksi(),
        ng_inline_log: () => this.fetchNgInline(),
        repair_log: () => {
          this.muatRepairHeat();
          // Rekap Record Repair yang sedang terbuka ikut diperbarui,
          // jadi begitu leader input angkanya langsung muncul tanpa
          // perlu refresh halaman.
          if (this.rekapBuka) this.rekapMuat();
          return this.fetchRepairLog();
        },
        repair_views: () => this.fetchRepairViews(),
      };
      // Lewat RealtimeHub (assets/realtime.js): bisa Supabase Realtime atau
      // Pusher, isi handler di bawah sama untuk keduanya.
      const specs = Object.keys(REALTIME_TABLE_FETCHERS).map((table) => ({
        table,
        filter: mesinFilter,
        onChange: () => {
          this.debouncedRealtimeFetch(table, REALTIME_TABLE_FETCHERS[table]);
          // Data berubah -> angka di tab Performance yang sudah pernah
          // dibuka user jadi basi, refresh juga (di-debounce terpisah).
          this.debouncedRealtimeFetch("perf_after_" + table, () => this.refreshLoadedPerf(), 800);
        },
      }));
      // repair_points tidak punya kolom "mesin" langsung (nempel ke
      // view_id -> repair_views.mesin), jadi difilter manual di JS: cuma
      // proses kalau view_id-nya memang salah satu part 3D milik line ini.
      specs.push({
        table: "repair_points",
        onChange: (payload) => {
          const viewId = (payload.new && payload.new.view_id) || (payload.old && payload.old.view_id);
          if (!viewId) return;
          if (!this.repairViews.some((v) => v.id === viewId)) return; // bukan part 3D milik line ini
          this.debouncedRealtimeFetch("repair_points_" + viewId, async () => {
            if (viewId === this.repairActiveViewId) {
              await this.fetchRepairPoints(viewId);
              this.rebuildRepairMarkers();
            }
          });
        },
      });
      this._rtChannel = RealtimeHub.subscribe("rt_machine_" + machineKey, specs);
      // Tutup koneksi realtime rapi-rapi kalau tab ditutup/pindah halaman.
      window.addEventListener("beforeunload", () => {
        if (this._rtChannel) RealtimeHub.close(this._rtChannel);
      });
    },

    _flashTimer: null,
    flash(msg, isError = false) {
      if (isError) { this.errorMsg = msg; this.successMsg = ""; } else { this.successMsg = msg; this.errorMsg = ""; }
      // Batalkan timer pesan sebelumnya -- kalau tidak, pesan baru bisa ikut
      // terhapus sebelum 4 detik oleh timer pesan lama.
      clearTimeout(this._flashTimer);
      this._flashTimer = setTimeout(() => { this.errorMsg = ""; this.successMsg = ""; }, 4000);
    },

    refreshPendingCount() {
      this.pendingCount = loadOfflineQueue().filter((i) => i.payload.mesin === machineKey).length;
    },
    async syncNow() {
      if (this.syncing || !navigator.onLine) return;
      this.syncing = true;
      let result = { synced: 0, dropped: 0 };
      try {
        result = await trySyncOfflineQueue();
      } catch (err) {
        console.error("Sync offline gagal:", err);
      } finally {
        // dulu kalau sync melempar error, flag ini nyangkut true selamanya
        // dan sync offline tidak pernah jalan lagi sampai halaman di-reload
        this.syncing = false;
      }
      this.refreshPendingCount();
      if (result.dropped > 0) {
        this.flash(result.dropped + " data offline ditolak server berulang kali dan dikeluarkan dari antrean. Hubungi admin.", true);
      } else if (result.synced > 0) {
        this.flash(result.synced + " data offline berhasil disinkron.");
      }
      if (result.synced > 0) {
        await Promise.all([this.fetchProduction(), this.fetchProduksiNew(), this.fetchDowntime(), this.fetchNonProduksi()]);
      }
    },

    // ================= STASIUN =================
    stationList() {
      const cfg = this.stationConfig;
      if (cfg.mode === "fixed") return cfg.stations.map((id) => ({ id, label: id }));
      if (cfg.mode === "variant") {
        if (!this.tandemVariant) return [];
        return cfg.variants[this.tandemVariant].map((id) => ({ id, label: id }));
      }
      return [{ id: "_single", label: null }];
    },
    dbStasiun(stationId) { return stationId === "_single" ? null : stationId; },
    setTandemVariant(v) { this.tandemVariant = v; this.ensureLines(); },

    freshLine() {
      return {
        state: "idle", // idle | awaiting_gap | awaiting_actual_start | running | nonproduksi_running | edit
        entryStart: null, entryEnd: null,
        actualStartConfirmedAt: null,
        editingId: null,
        form: { part_number: "", qty: "", manpower: "", repair: "" },
        editForm: { waktu_awal: "", waktu_akhir: "", part_number: "", qty: "", manpower: "", repair: "", dandori_menit: "", break_menit: "" },
        gapInfo: null,
        gapForm: { nonproduksi_nama: "" },
        gapAddedList: [],
        afterFinishChoice: false,
        nonProdForm: { nama: "" },
        nonProdActiveStart: null,
        routingType: null, routingNumbers: [],
        _productionLogId: null,
        _qtyDebounce: null,
      };
    },
    ensureLines() {
      this.stationList().forEach((st) => { if (!this.lines[st.id]) this.lines[st.id] = this.freshLine(); });
    },
    routingRange() { return Array.from({ length: this.routingMax }, (_, i) => i + 1); },
    setRoutingType(stationId, type) { this.lines[stationId].routingType = type; this.lines[stationId].routingNumbers = []; },
    toggleRoutingNumber(stationId, n) {
      const l = this.lines[stationId]; const i = l.routingNumbers.indexOf(n);
      if (i === -1) l.routingNumbers.push(n); else l.routingNumbers.splice(i, 1);
    },

    // Cari waktu_akhir TERAKHIR (produksi ATAU non-produksi) di stasiun ini.
    lastEventEnd(stationId) {
      const want = this.dbStasiun(stationId);
      const prodEnds = this.productionRows.filter((r) => (r.stasiun || null) === want && !r._pending).map((r) => new Date(r.waktu_akhir));
      const npEnds = this.nonProduksiRows.filter((r) => (r.stasiun || null) === want && !r._pending).map((r) => new Date(r.waktu_akhir));
      const all = [...prodEnds, ...npEnds];
      if (all.length === 0) return null;
      return new Date(Math.max(...all.map((d) => d.getTime())));
    },

    // ================= TOMBOL MULAI PRODUKSI =================
    _mulaiWaiting: false,
    async clickMulai(stationId) {
      // Riwayat produksi/non-produksi dimuat di belakang layar setelah form
      // tampil. Kalau belum sampai, tunggu dulu -- tanpa data itu, jeda
      // sejak kegiatan terakhir (lastEventEnd) tidak bisa dihitung benar.
      if (!historyReady && historyReadyPromise) {
        if (this._mulaiWaiting) return; // cegah klik dobel selama menunggu
        this._mulaiWaiting = true;
        this.flash("Menyiapkan data riwayat, sebentar...");
        try { await historyReadyPromise; } finally { this._mulaiWaiting = false; }
        this.successMsg = "";
      }
      const line = this.lines[stationId];
      const now = new Date();

      if (line.state === "nonproduksi_running") {
        this.finalizeNonProduksi(stationId, now);
        return;
      }

      if (line.state !== "idle") return;

      const last = this.lastEventEnd(stationId);
      const period = shiftPeriodFor(now);
      const clampedStart = last && last > period.start ? last : period.start;

      if (clampedStart < now) {
        line.gapInfo = { gapStart: clampedStart.toISOString(), gapEnd: now.toISOString() };
        line.state = "awaiting_gap";
      } else {
        this.openPartSelection(stationId, now.toISOString());
      }
    },

    // Batal klasifikasi jeda -- kembalikan stasiun ke keadaan semula (idle)
    cancelGapNonProduksi(stationId) {
      const line = this.lines[stationId];
      line.gapInfo = null;
      line.gapForm = { nonproduksi_nama: "" };
      line.gapAddedList = [];
      line.state = "idle";
    },
    async confirmGapNonProduksi(stationId) {
      const line = this.lines[stationId];
      const nama = line.gapForm.nonproduksi_nama;
      if (!nama) { this.flash("Pilih jenis non-produksi dulu.", true); return; }
      const waktuAkhir = new Date().toISOString();
      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.gapInfo.gapStart, waktu_akhir: waktuAkhir,
        kategori: "OTHER", part_dari: null, part_ke: nama, keterangan: nama,
      };
      await this.saveNonProduksiRow(payload);
      line.gapInfo = null; line.gapForm.nonproduksi_nama = ""; line.gapAddedList = [];
      this.openPartSelection(stationId, waktuAkhir);
    },
    // Tambah beberapa jenis Non-Produksi berurutan sebelum mulai produksi
    // (mis. K -> B1 -> A -> baru Produksi), tanpa harus langsung lanjut ke
    // pilih Part Number setiap kali.
    async addAnotherGapNonProduksi(stationId) {
      const line = this.lines[stationId];
      const nama = line.gapForm.nonproduksi_nama;
      if (!nama) { this.flash("Pilih jenis non-produksi dulu.", true); return; }
      const waktuAkhir = new Date().toISOString();
      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.gapInfo.gapStart, waktu_akhir: waktuAkhir,
        kategori: "OTHER", part_dari: null, part_ke: nama, keterangan: nama,
      };
      await this.saveNonProduksiRow(payload);
      if (!line.gapAddedList) line.gapAddedList = [];
      line.gapAddedList.push(nama);
      // Buka segmen baru, mulai dari sekarang, tetap di layar yang sama.
      line.gapInfo = { gapStart: waktuAkhir, gapEnd: waktuAkhir };
      line.gapForm.nonproduksi_nama = "";
    },

    openPartSelection(stationId, startIso) {
      const line = this.lines[stationId];
      line.entryStart = startIso; line.entryEnd = null;
      line.form = { part_number: "", qty: "", manpower: "", repair: "" };
      line.routingType = null; line.routingNumbers = [];
      line._productionLogId = null;
      clearTimeout(line._qtyDebounce);
      line.state = "awaiting_actual_start";
    },

    choosePlannedPart(stationId, planItem) {
      this.lines[stationId].form.part_number = planItem.part_number;
      this.lines[stationId].form.qty = planItem.qty_rencana ?? "";
      this.lines[stationId]._planningId = planItem.id;
      this.autofillManpower(stationId, planItem.part_number);
    },

    // Isi Jumlah MP otomatis dari Std MP part number itu (kalau ada) —
    // operator tetap bisa revisi manual kalau beda dari standar.
    autofillManpower(stationId, partNumberValue) {
      const entry = this.partNumberList.find((p) => p.value === partNumberValue);
      if (entry && entry.std_mp !== null && entry.std_mp !== undefined && entry.std_mp !== "") {
        this.lines[stationId].form.manpower = entry.std_mp;
      }
    },
    // Std MP part ini belum diisi di Master Data -> autofill gak ada yang
    // ditarik, jadi field Jumlah MP harus tetap ditampilkan supaya operator
    // isi manual (biar gak kesimpen kosong ke Supabase).
    mpAutofillMissing(stationId) {
      const pn = this.lines[stationId]?.form?.part_number;
      if (!pn) return false;
      const entry = this.partNumberList.find((p) => p.value === pn);
      return !entry || entry.std_mp === null || entry.std_mp === undefined || entry.std_mp === "";
    },

    async confirmActualStart(stationId) {
      const line = this.lines[stationId];
      if (!line.form.part_number) { this.flash("Pilih Part Number dulu.", true); return; }
      line.actualStartConfirmedAt = new Date().toISOString();
      line.state = "running";
      // Buat baris production_log begitu produksi mulai berjalan, supaya
      // Qty/Repair yang diketik operator selama produksi bisa langsung
      // ditimpa (update) ke baris yang sama, bukan cuma tersimpan di akhir.
      await this.createLiveProductionRow(stationId);
    },

    // Dipanggil tiap kali input Qty/Repair berubah selagi state === running.
    // Di-debounce supaya tidak spam request tiap ketikan.
    onLiveQtyRepairChange(stationId) {
      const line = this.lines[stationId];
      clearTimeout(line._qtyDebounce);
      line._qtyDebounce = setTimeout(() => this.syncLiveProduction(stationId), 500);
    },

    // Baris awal production_log begitu produksi mulai berjalan (Qty/Repair
    // masih kosong, diisi belakangan lewat syncLiveProduction).
    async createLiveProductionRow(stationId) {
      const line = this.lines[stationId];
      const dandoriMenit = line.actualStartConfirmedAt && line.entryStart
        ? Math.round((new Date(line.actualStartConfirmedAt) - new Date(line.entryStart)) / 60000)
        : 0;
      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.entryStart, waktu_akhir: line.actualStartConfirmedAt || line.entryStart,
        part_number: line.form.part_number,
        qty: line.form.qty === "" ? null : Number(line.form.qty),
        manpower: line.form.manpower === "" ? null : Number(line.form.manpower),
        repair: line.form.repair === "" ? null : Number(line.form.repair),
        dandori_menit: dandoriMenit, downtime_menit: 0, break_menit: 0,
        ng: null, extra: {},
      };
      try {
        if (!navigator.onLine) throw new Error("offline");
        const { data, error } = await supabaseClient.from("production_log").insert(payload).select("id").single();
        if (error) throw error;
        line._productionLogId = data.id;
      } catch (err) {
        line._productionLogId = null;
        if (!isNetworkError(err)) {
          this.flash("Gagal membuat baris produksi: " + (err.message || err), true);
        }
      }
    },

    // Timpa (update) Qty/Repair ke baris production_log yang sama tiap kali
    // operator mengubah angkanya selagi produksi berjalan.
    async syncLiveProduction(stationId) {
      const line = this.lines[stationId];
      if (line.state !== "running") return;
      if (!line._productionLogId) {
        await this.createLiveProductionRow(stationId);
        return;
      }
      const payload = {
        qty: line.form.qty === "" ? null : Number(line.form.qty),
        repair: line.form.repair === "" ? null : Number(line.form.repair),
      };
      try {
        if (!navigator.onLine) throw new Error("offline");
        const { error } = await supabaseClient.from("production_log").update(payload).eq("id", line._productionLogId);
        if (error) throw error;
      } catch (err) {
        if (!isNetworkError(err)) {
          this.flash("Gagal update Qty/Repair: " + (err.message || err), true);
        }
      }
    },

    async stopProduksi(stationId) {
      const line = this.lines[stationId];
      if (line.form.qty === "" || line.form.qty === null || Number(line.form.qty) < 0) {
        this.flash("Qty wajib diisi sebelum Selesai Produksi.", true);
        return;
      }
      clearTimeout(line._qtyDebounce);
      line.entryEnd = new Date().toISOString();
      line.state = "finished";
      line.afterFinishChoice = true;
      await this.finalizeLiveProductionRow(stationId);
    },

    cancelLine(stationId) { this.lines[stationId] = this.freshLine(); },

    async chooseSetupNext(stationId) {
      const line = this.lines[stationId];
      const endTime = line.entryEnd || new Date().toISOString();
      const planningId = line._planningId;
      line.afterFinishChoice = false;
      this.openPartSelection(stationId, endTime);
      if (planningId) {
        await supabaseClient.from("production_planning").update({ status: "selesai" }).eq("id", planningId);
      }
    },
    async chooseNonProduksiNext(stationId) {
      const line = this.lines[stationId];
      const endTime = line.entryEnd || new Date().toISOString();
      line.afterFinishChoice = false;
      line.state = "nonproduksi_running";
      line.nonProdActiveStart = endTime;
      line.nonProdForm = { nama: "" };
    },

    async finalizeNonProduksi(stationId, now) {
      const line = this.lines[stationId];
      const nama = line.nonProdForm.nama;
      if (!nama) { this.flash("Pilih jenis non-produksi dulu sebelum lanjut.", true); return; }
      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.nonProdActiveStart, waktu_akhir: now.toISOString(),
        kategori: "OTHER", part_dari: null, part_ke: nama, keterangan: nama,
      };
      await this.saveNonProduksiRow(payload);
      line.state = "idle";
      this.openPartSelection(stationId, payload.waktu_akhir);
    },

    // Tutup non-produksi (mis. Meeting Akhir Shift) TANPA membuka fase
    // produksi baru — dipakai untuk mengakhiri operasi mesin di shift ini.
    async endNonProduksiAndStop(stationId) {
      const line = this.lines[stationId];
      const nama = line.nonProdForm.nama;
      if (!nama) { this.flash("Pilih jenis non-produksi dulu.", true); return; }
      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.nonProdActiveStart, waktu_akhir: new Date().toISOString(),
        kategori: "OTHER", part_dari: null, part_ke: nama, keterangan: nama,
      };
      await this.saveNonProduksiRow(payload);
      this.lines[stationId] = this.freshLine();
      this.flash("Shift ditutup — mesin dianggap tidak beroperasi sampai Mulai Produksi ditekan lagi.");
    },

    // Finalisasi baris production_log yang sudah dibuat live (createLiveProductionRow)
    // saat "Selesai Produksi" ditekan: isi waktu_akhir, dandori, break, dan
    // Qty/Repair terakhir. Kalau baris live-nya gagal dibuat sebelumnya
    // (mis. sempat offline), fallback ke insert baru supaya data tidak hilang.
    async finalizeLiveProductionRow(stationId) {
      const line = this.lines[stationId];
      const dandoriMenit = line.actualStartConfirmedAt && line.entryStart
        ? Math.round((new Date(line.actualStartConfirmedAt) - new Date(line.entryStart)) / 60000)
        : 0;
      const breakMenit = computeBreakMinutes(line.entryStart, line.entryEnd);
      const extra = {};
      this.extraFields.forEach((f) => { if (line.form[f.key]) extra[f.key] = line.form[f.key]; });
      if (this.routingMax > 0) { extra.routing_type = line.routingType; extra.routing_numbers = line.routingNumbers; }

      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.entryStart, waktu_akhir: line.entryEnd,
        part_number: line.form.part_number, qty: line.form.qty === "" ? null : Number(line.form.qty),
        manpower: line.form.manpower === "" ? null : Number(line.form.manpower),
        repair: line.form.repair === "" ? null : Number(line.form.repair),
        dandori_menit: dandoriMenit, downtime_menit: 0, break_menit: breakMenit,
        ng: null, extra: extra,
      };
      if (line.form.part_number) this.learnPartNumber(line.form.part_number);

      try {
        if (!navigator.onLine) throw new Error("offline");
        if (line._productionLogId) {
          const { error } = await supabaseClient.from("production_log").update(payload).eq("id", line._productionLogId);
          if (error) throw error;
        } else {
          payload.client_ref = genClientRef();
          const { error } = await insertIdempotent("production_log", payload);
          if (error) throw error;
        }
        this.flash("Data produksi tersimpan.");
        await Promise.all([this.fetchProduction(), this.fetchPlanning()]);
        this.refreshLoadedPerf();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueOffline("production_log", payload);
          this.refreshPendingCount();
          this.productionRows.unshift({ ...payload, id: "pending_" + Date.now(), _pending: true });
          this.flash("Tidak ada jaringan — data disimpan di HP, disinkron otomatis nanti.");
        } else {
          this.flash("Gagal menyimpan produksi: " + (err.message || err), true);
        }
      }
    },

    async commitProductionRowFromSnapshot(stationId, snap) {
      const dandoriMenit = snap.actualStartConfirmedAt && snap.entryStart
        ? Math.round((new Date(snap.actualStartConfirmedAt) - new Date(snap.entryStart)) / 60000)
        : 0;
      const breakMenit = computeBreakMinutes(snap.entryStart, snap.entryEnd);
      const extra = {};
      this.extraFields.forEach((f) => { if (snap.form[f.key]) extra[f.key] = snap.form[f.key]; });
      if (this.routingMax > 0) { extra.routing_type = snap.routingType; extra.routing_numbers = snap.routingNumbers; }

      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: snap.entryStart, waktu_akhir: snap.entryEnd,
        part_number: snap.form.part_number, qty: snap.form.qty === "" ? null : Number(snap.form.qty),
        manpower: snap.form.manpower === "" ? null : Number(snap.form.manpower),
        repair: snap.form.repair === "" ? null : Number(snap.form.repair),
        dandori_menit: dandoriMenit, downtime_menit: 0, break_menit: breakMenit,
        ng: null, extra: extra,
      };
      if (snap.form.part_number) this.learnPartNumber(snap.form.part_number);

      try {
        if (!navigator.onLine) throw new Error("offline");
        payload.client_ref = genClientRef();
        const { error } = await insertIdempotent("production_log", payload);
        if (error) throw error;
        if (snap._planningId) {
          await supabaseClient.from("production_planning").update({ status: "selesai" }).eq("id", snap._planningId);
        }
        this.flash("Data produksi tersimpan.");
        await Promise.all([this.fetchProduction(), this.fetchPlanning()]);
        this.refreshLoadedPerf();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueOffline("production_log", payload);
          this.refreshPendingCount();
          this.productionRows.unshift({ ...payload, id: "pending_" + Date.now(), _pending: true });
          this.flash("Tidak ada jaringan — data disimpan di HP, disinkron otomatis nanti.");
        } else {
          this.flash("Gagal menyimpan produksi: " + (err.message || err), true);
        }
      }
    },

    // Break Edit form otomatis dihitung ulang dari jadwal break resmi shift
    // (sama seperti alur normal Mulai/Selesai Produksi), tiap kali Waktu
    // Awal/Akhir di form Edit diubah.
    recalcEditBreak(stationId) {
      const f = this.lines[stationId].editForm;
      if (!f.waktu_awal || !f.waktu_akhir) return;
      const wa = new Date(f.waktu_awal), wk = new Date(f.waktu_akhir);
      if (Number.isNaN(wa.getTime()) || Number.isNaN(wk.getTime()) || wk < wa) return;
      f.break_menit = computeBreakMinutes(wa.toISOString(), wk.toISOString());
    },

    async commitProductionRow(stationId) {
      const line = this.lines[stationId];
      const dandoriMenit = line.actualStartConfirmedAt && line.entryStart
        ? Math.round((new Date(line.actualStartConfirmedAt) - new Date(line.entryStart)) / 60000)
        : 0;
      const breakMenit = computeBreakMinutes(line.entryStart, line.entryEnd);
      const extra = {};
      this.extraFields.forEach((f) => { if (line.form[f.key]) extra[f.key] = line.form[f.key]; });
      if (this.routingMax > 0) { extra.routing_type = line.routingType; extra.routing_numbers = line.routingNumbers; }

      const payload = {
        mesin: machineKey, stasiun: this.dbStasiun(stationId),
        waktu_awal: line.entryStart, waktu_akhir: line.entryEnd,
        part_number: line.form.part_number, qty: line.form.qty === "" ? null : Number(line.form.qty),
        manpower: line.form.manpower === "" ? null : Number(line.form.manpower),
        repair: line.form.repair === "" ? null : Number(line.form.repair),
        dandori_menit: dandoriMenit, downtime_menit: 0, break_menit: breakMenit,
        ng: null, extra: extra,
      };
      if (line.form.part_number) this.learnPartNumber(line.form.part_number);

      try {
        if (!navigator.onLine) throw new Error("offline");
        payload.client_ref = genClientRef();
        const { error } = await insertIdempotent("production_log", payload);
        if (error) throw error;
        if (line._planningId) {
          await supabaseClient.from("production_planning").update({ status: "selesai" }).eq("id", line._planningId);
        }
        this.flash("Data produksi tersimpan.");
        await Promise.all([this.fetchProduction(), this.fetchPlanning()]);
        this.refreshLoadedPerf();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueOffline("production_log", payload);
          this.refreshPendingCount();
          this.productionRows.unshift({ ...payload, id: "pending_" + Date.now(), _pending: true });
          this.flash("Tidak ada jaringan — data disimpan di HP, disinkron otomatis nanti.");
        } else {
          this.flash("Gagal menyimpan produksi: " + (err.message || err), true);
        }
      }
    },

    async saveNonProduksiRow(payload) {
      try {
        if (!navigator.onLine) throw new Error("offline");
        payload.created_by = this.session.user.id;
        payload.client_ref = genClientRef();
        const { error } = await insertIdempotent("dandori_log", payload);
        if (error) throw error;
        await this.fetchNonProduksi();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueOffline("dandori_log", payload);
          this.refreshPendingCount();
          this.nonProduksiRows.unshift({ ...payload, id: "pending_" + Date.now(), _pending: true });
        } else {
          this.flash("Gagal menyimpan non-produksi: " + (err.message || err), true);
        }
      }
    },

    // ================= FETCH =================
    async fetchProduction() {
      const { data, error } = await supabaseClient.from("production_log").select("*").eq("mesin", machineKey).order("waktu_awal", { ascending: false }).limit(500);
      if (error) { this.flash("Gagal memuat data produksi: " + error.message, true); return; }
      // NG Inline & Downtime per baris: aturan yang sama dengan tab
      // Performance (lihat assets/produksi-join.js).
      // DULU di sini NG pakai .select("production_log_id, qty").in("production_log_id", ids):
      // kalau kolom production_log_id belum ada di database, SELURUH query
      // ditolak dan kolom NG Inline diam-diam jadi 0 semua.
      // Kolom "Downtime" di tabel Riwayat DULU dibaca langsung dari
      // production_log.downtime_menit -- kolom mati yang selalu 0, jadi
      // Riwayat selalu menampilkan 0 mnt walau Rekap Downtime ada isinya.
      const rows = data || [];
      let ngInlineByRow = {};
      let downtimeByRow = {};
      let repairByRow = {};
      if (rows.length) {
        const waktuList = rows.map((r) => new Date(r.waktu_awal).getTime()).filter((t) => !Number.isNaN(t));
        if (waktuList.length) {
          // Rentang hari produksi yang tercakup 500 baris terakhir.
          const dari = localDateStr(new Date(Math.min(...waktuList) - 7 * 60 * 60 * 1000));
          const sampai = localDateStr(new Date(Math.max(...waktuList) - 7 * 60 * 60 * 1000));
          const [ngRows, dtRows, rpRows] = await Promise.all([
            ambilNgInlineHariProduksi(supabaseClient, machineKey, dari, sampai),
            ambilDowntimeUntukBaris(supabaseClient, machineKey, rows),
            ambilRepairUntukBaris(supabaseClient, machineKey, rows),
          ]);
          ngInlineByRow = cocokkanNgKeBarisProduksi(ngRows, rows).byRow;
          downtimeByRow = cocokkanDowntimeKeBaris(rows, dtRows);
          repairByRow = cocokkanRepairKeBaris(rows, rpRows);
        }
      }
      // Repair per baris produksi DIHITUNG dari repair_log, aturannya sama
      // dengan Downtime. Kolom production_log.repair tidak dibuang: dia
      // tetap dipakai sebagai cadangan untuk baris LAMA yang angkanya dulu
      // diketik tangan di kolom Repair, dan tetap ikut diperbarui setiap
      // ada repair baru (lihat syncRepairKeProduksi) supaya dashboard dan
      // spreadsheet membaca angka yang sama.
      this.productionRows = rows.map((r) => ({
        ...r,
        ngInlineQty: ngInlineByRow[r.id] || 0,
        downtime_menit: Math.round(totalMenitDowntime(downtimeByRow[r.id])),
        repairPcs: Math.round(totalPcsRepair(repairByRow[r.id])),
      }));
    },
    // Diklik dari angka Downtime di tabel Riwayat — loncat ke tab Downtime,
    // difilter cuma nampilin downtime yang nempel di baris produksi itu.
    viewDowntimeForProduction(row) {
      this.downtimeFilterProductionId = row.id;
      this.downtimeFilterLabel = (row.part_number || "-") + " (" + this.fmt(row.waktu_awal) + ")";
      this.tab = "downtime";
    },
    clearDowntimeFilter() {
      this.downtimeFilterProductionId = null;
      this.downtimeFilterLabel = "";
    },
    downtimeRowsFiltered() {
      if (!this.downtimeFilterProductionId) return this.downtimeRows;
      return this.downtimeRows.filter((r) => r.production_log_id === this.downtimeFilterProductionId);
    },

    // ================= PERFORMANCE (Tahunan/Bulanan/Harian) =================
    activePerfSection: "harian", // cuma 1 aktif sekaligus -- muat 1 halaman
    perfDayRows: [],
    async fetchPerfDayRows() {
      const st = this.perf.harian;
      const { start, end } = this.perfBounds("hari", st.anchor, 0);
      // "Hari produksi" mulai jam 07:00 WIB, bukan 00:00 -- sama persis
      // konvensi yang dipakai semua RPC dashboard_* (lihat
      // migration_fix_hari_produksi_shift.sql). perfBounds() balikin
      // batas KALENDER (00:00-00:00), jadi digeser +7 jam di sini supaya
      // baris shift 2 yang waktu_awal-nya lewat tengah malam (00:00-06:59
      // WIB) tetap kehitung sebagai hari SEBELUMNYA, bukan "nyasar" ke
      // tabel "Produksi Hari Itu" punya hari ini.
      const shiftedStart = new Date(start.getTime() + 7 * 60 * 60 * 1000);
      const shiftedEnd = new Date(end.getTime() + 7 * 60 * 60 * 1000);
      const stasiunList = (this.stationConfig.mode === "variant" && this.tandemVariant)
        ? this.stationConfig.variants[this.tandemVariant]
        : null;
      let q = supabaseClient.from("production_log")
        .select("id, stasiun, waktu_awal, waktu_akhir, part_number, qty, repair, dandori_menit, downtime_menit, break_menit")
        .eq("mesin", machineKey)
        .gte("waktu_awal", shiftedStart.toISOString())
        .lt("waktu_awal", shiftedEnd.toISOString());
      if (stasiunList) q = q.in("stasiun", stasiunList);
      const { data, error } = await q.order("waktu_awal", { ascending: true });
      if (error) { this.perfDayRows = []; return; }

      // ===== NG Inline per baris (kolom "NG INLINE") =====
      // Dipotong per HARI PRODUKSI (07:00-07:00 WIB), sama persis dengan
      // kartu NG di kiri (lihat migration_ng_hari_produksi.sql) -- supaya
      // NG shift 2 / NG yang diinput pagi hari tidak nyasar ke hari lain.
      // Pencocokan ke barisnya: link -> jam kejadian -> part number
      // (lihat cocokkanNgKeBarisProduksi di atas).
      const ngRows = await ambilNgInlineHariProduksi(supabaseClient, machineKey, st.anchor, st.anchor);
      const { byRow: ngInlineByRow, takTerpasang: ngTakTerpasang } =
        cocokkanNgKeBarisProduksi(ngRows, data || []);
      if (ngTakTerpasang) {
        console.warn(`${ngTakTerpasang} pcs NG Inline hari produksi ${st.anchor} tidak bisa ditempelkan ke baris produksi mana pun (jam & part number-nya tidak cocok dengan baris hari itu).`);
      }

      // Downtime per baris (kolom "DT") DIHITUNG dari downtime_log, bukan
      // dari kolom production_log.downtime_menit. Kolom itu cuma terisi
      // kalau downtime-nya ter-link ke baris produksi LAMA (trigger
      // sync_production_downtime_menit di schema_welding.sql); sejak
      // patch_fix_downtime_validation_trigger.sql, downtime di-link ke
      // Input Produksi BARU dulu (production_log_new_id), jadi kolom di
      // tabel lama tidak pernah ikut terisi -> kolom DT & kartu Downtime
      // selalu 0 walau Rekap Downtime jelas ada isinya.
      // Dengan dihitung dari downtime_log, kolom DT, kartu Downtime, dan
      // tabel Rekap Downtime jadi satu sumber yang sama.
      const dtSemua = await ambilDowntimeUntukBaris(supabaseClient, machineKey, data || []);
      const dtRows = dtSemua.filter((d) => !stasiunList || stasiunList.includes(d.stasiun));
      const downtimeByRow = cocokkanDowntimeKeBaris(data || [], dtRows);
      const downtimeFor = (row) => totalMenitDowntime(downtimeByRow[row.id]);

      // Repair per baris (kolom "REPAIR") juga dihitung dari repair_log --
      // alasannya sama dengan Downtime: sejak kolom Repair di Input
      // Produksi jadi hanya-baca, yang mengisi angkanya adalah form Repair,
      // bukan ketikan tangan. Kolom production_log.repair dipakai sebagai
      // cadangan untuk baris lama yang belum punya catatan repair_log.
      const rpRows = await ambilRepairUntukBaris(supabaseClient, machineKey, data || []);
      const repairByRow = cocokkanRepairKeBaris(data || [], rpRows);

      this.perfDayRows = (data || [])
        .map((r) => ({
          ...r,
          downtime_menit: Math.round(downtimeFor(r)),
          ngInlineQty: ngInlineByRow[r.id] || 0,
          repairQty: Math.round(totalPcsRepair(repairByRow[r.id])) || Number(r.repair) || 0,
        }))
        .sort((a, b) => {
          const s = String(a.stasiun || "").localeCompare(String(b.stasiun || ""));
          if (s !== 0) return s;
          return new Date(a.waktu_awal) - new Date(b.waktu_awal);
        });
    },
    // "Rekap Downtime" (Performance Harian) -- daftar MENTAH per baris
    // downtime hari itu (bukan ringkasan top-5 lagi). Kolom: PIC,
    // Problem Kategori, Problem Detail, Area, Countermeasure, Total
    // Losstime (lihat migration_performance_downtime_rows.sql).
    perfDowntimeRows: [],
    async fetchPerfDowntimeRows() {
      const st = this.perf.harian;
      const { start, end } = this.perfBounds("hari", st.anchor, 0);
      const stasiunList = (this.stationConfig.mode === "variant" && this.tandemVariant)
        ? this.stationConfig.variants[this.tandemVariant]
        : null;
      const { data, error } = await supabaseClient.rpc("performance_downtime_rows", {
        p_mesin: machineKey, p_stasiun_list: stasiunList,
        p_start: start.toISOString(), p_end: end.toISOString(),
      });
      this.perfDowntimeRows = error ? [] : (data || []);
    },
    // =========================================================
    // Tombol "Lihat Dekidaka" -- muncul di card "Performance Harian",
    // SEBELUM field tanggal (lihat perf-header di markup HTML). Klik ->
    // modal menampilkan 1 board Dekidaka (line halaman ini sendiri,
    // machineKey) tanpa pindah halaman. Fungsi2 dkdBuildBoardHTML/
    // dekidaka* di bawah ini DUPLIKAT SENGAJA dari dashboard-exhaust.html
    // (lihat catatan di atas dekat const DKD_LINES) -- kalau tab Dekidaka
    // aslinya diubah strukturnya, salinan2 ini (termasuk CSS .dkd-* di
    // assets/style.css) harus disamakan manual juga.
    // =========================================================
    dekidakaModalOpen: false,
    _dkdModalResizeHandler: null,
    // Container (.dkd-board) board yang lagi tampil di modal -- dipakai
    // tombol Print/Export PDF yang SEKARANG dipindah ke header modal
    // (sebelah "Tutup"), bukan lagi nempel di dalam board itu sendiri
    // (lihat .dkd-modal-board-wrap .dkd-actions di style.css -- tombol
    // bawaan board sengaja disembunyikan khusus di dalam modal).
    _dkdModalContainer: null,
    openDekidakaModal() {
      this.dekidakaModalOpen = true;
      this.dkdModalZoom = 1; // tiap buka selalu mulai dari "pas layar"
      this._dkdHeadHTerpakai = null; // paksa hitung ulang 2-tahap (lihat scaleDekidakaModalBoard)
      this.$nextTick(() => {
        // Wadah papan (x-if) bisa belum terpasang kalau dipanggil sangat awal -> coba lagi sebentar.
        if (!document.getElementById("dkdModalBoardWrap")) {
          this._dkdBukaCoba = (this._dkdBukaCoba || 0) + 1;
          if (this._dkdBukaCoba <= 40) setTimeout(() => this.openDekidakaModal(), 25);
          return;
        }
        this._dkdBukaCoba = 0;
        this.buildDekidakaModalBoard();
        if (!this._dkdModalResizeHandler) {
          this._dkdModalResizeHandler = () => { if (this.dekidakaModalOpen) this.scaleDekidakaModalBoard(); };
        }
        window.addEventListener("resize", this._dkdModalResizeHandler);

        // Ctrl + scroll = zoom (scroll biasa tetap untuk menggeser papan),
        // klik 2x = bolak-balik pas layar <-> 100%.
        const body = document.querySelector(".dkd-modal-body");
        if (body) {
          this._dkdWheelHandler = (e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            if (e.deltaY < 0) this.dekidakaModalZoomIn();
            else this.dekidakaModalZoomOut();
          };
          this._dkdDblHandler = () => this.dekidakaModalZoomToggle();
          body.addEventListener("wheel", this._dkdWheelHandler, { passive: false });
          body.addEventListener("dblclick", this._dkdDblHandler);
          this._dkdModalBodyEl = body;
        }
      });
    },
    // Dipakai halaman Dashboard Line (?dekidaka=1[&inline=1]): papan Dekidaka
    // langsung terbuka dan halaman di belakangnya disembunyikan.
    dekidakaMulaiInline() {
        const st = document.createElement("style");
        // inline=1 -> papan menempel penuh di dalam kotak Dashboard Line
        // (tanpa latar gelap, tanpa tombol Tutup).
        const inline = new URLSearchParams(location.search).get("inline") === "1";
        const solo = new URLSearchParams(location.search).get("solo") === "1";
        // Mode solo: isi halaman memang hanya papan Dekidaka, jadi body TIDAK
        // boleh disembunyikan (visibility diwariskan ke salinan yang dipakai
        // Print/PDF -> hasilnya kosong).
        st.textContent = "html,body{background:transparent!important}" + (solo ? "" : " body{visibility:hidden} .dkd-modal-overlay,.dkd-modal-overlay *{visibility:visible}")
          + (inline ? " .dkd-modal-overlay{background:transparent!important;padding:0!important;align-items:stretch!important;justify-content:stretch!important} .dkd-modal-box{width:100%!important;min-width:0!important;max-width:none!important;max-height:none!important;height:100%!important;border-radius:0!important;box-shadow:none!important} .dkd-modal-head-actions .btn-secondary{display:none!important} .dkd-modal-title,.dkd-big-line{display:none!important} .dkd-board{border-left:none!important} .dkd-modal-body{overflow:auto!important} .dkd-modal-body{padding:0!important;background:#fff!important} html,body{overflow:hidden!important} .dkd-modal-head{display:none!important}" : "");
        document.head.appendChild(st);
      // Tombol zoom / print / PDF ada di halaman induk (di samping kotak
      // Dekidaka) -- perintahnya masuk lewat postMessage, label zoom dikirim balik.
      if (inline && window.parent !== window) {
        const kirimZoom = () => { try { window.parent.postMessage({ dekidakaZoom: this.dekidakaModalZoomLabel() }, "*"); } catch (e) {} };
        window.addEventListener("message", (e) => {
          // Takt Time bulan terpilih dari halaman induk -> tulis ke sel di
          // tabel referensi (sejajar Cleaning Nozzle), coba lagi kalau papan
          // belum siap saat pesan datang.
          const tt = e.data && e.data.dekidakaTalkTime;
          if (tt) {
            const tulis = (sisa) => {
              const c = this._dkdModalContainer;
              const el = c && c.querySelector(".dkd-takt-val");
              if (!el) { if (sisa > 0) setTimeout(() => tulis(sisa - 1), 300); return; }
              el.textContent = tt.taktTime ? Number(tt.taktTime).toLocaleString("id-ID", { maximumFractionDigits: 1 }) : "-";
              // Angka mentah aslinya -- ditulis langsung, bukan tooltip --
              // supaya kelihatan tanpa perlu hover: ini persis sama dengan
              // "Jam Kerja" & "Qty Produksi" di kartu Ringkasan Bulan.
              const idr = (n) => Number(n || 0).toLocaleString("id-ID");
              const elWh = c.querySelector(".dkd-talk-wh");
              const elQty = c.querySelector(".dkd-talk-qty");
              if (elWh) elWh.textContent = idr(Math.round((tt.whJam || 0) * 10) / 10) + " jam";
              if (elQty) elQty.textContent = idr(tt.qty) + " pcs";
            };
            tulis(15);
            return;
          }
          // Tanggal & shift dari halaman induk -> isi kolom di papan lalu picu "change".
          const st = e.data && e.data.dekidakaSet;
          if (st) {
            // Papan bisa saja belum siap saat pesan datang -> coba lagi sebentar-sebentar.
            const terapkan = (sisa) => {
              const c = this._dkdModalContainer;
              const tg = c && c.querySelector(".dkd-tanggal"), sh = c && c.querySelector(".dkd-shift");
              if (!tg || !sh) { if (sisa > 0) setTimeout(() => terapkan(sisa - 1), 300); return; }
              if (st.tanggal && tg.value !== st.tanggal) { tg.value = st.tanggal; tg.dispatchEvent(new Event("change")); }
              if (st.shift && sh.value !== String(st.shift)) { sh.value = String(st.shift); sh.dispatchEvent(new Event("change")); }
              try { window.parent.postMessage({ dekidakaSetOk: { tanggal: tg.value, shift: sh.value } }, "*"); } catch (err) {}
              setTimeout(kirimZoom, 400);
            };
            terapkan(15);
            return;
          }
          // Minta hitung Grafik Perjam 1 bulan (Dashboard Line tab Bulanan).
          const pb = e.data && e.data.dekidakaPerjamBulan;
          if (pb) {
            const kunci = `${pb.line}|${pb.tahun}|${pb.bulan}|${pb.shift}`;
            this._pbJanji = this._pbJanji || {};
            if (!this._pbJanji[kunci]) {
              this._pbJanji[kunci] = this.dekidakaHitungPerjamBulan(pb).then((r) => { if (r.error) delete this._pbJanji[kunci]; return r; });
            }
            this._pbJanji[kunci].then((r) => {
              try { window.parent.postMessage({ dekidakaPerjamBulanHasil: r }, "*"); } catch (err) {}
            });
            return;
          }
          // Minta hitung Aktual/Target per minggu untuk 1 bulan (Grafik Trend Volume di Dashboard Line).
          const mg = e.data && e.data.dekidakaMingguan;
          if (mg) {
            // Satu perhitungan per (line,bulan) pada satu waktu -- ulangan dari induk memakai janji yang sama (tidak membanjiri jaringan).
            const kunci = `${mg.line}|${mg.tahun}|${mg.bulan}`;
            this._mgJanji = this._mgJanji || {};
            if (!this._mgJanji[kunci]) {
              this._mgJanji[kunci] = this.dekidakaHitungMingguan(mg).then((r) => { if (r.error) delete this._mgJanji[kunci]; return r; });
            }
            this._mgJanji[kunci].then((r) => {
              try { window.parent.postMessage({ dekidakaMingguanHasil: r }, "*"); } catch (err) {}
            });
            return;
          }
          if (e.data && e.data.dekidakaSegarkan) {   // data baru masuk -> ambil ulang diam-diam
            const c = this._dkdModalContainer, ln = c && c.getAttribute("data-line");
            if (c && ln) {
              this.dekidakaLoadDowntime(c, ln); this.dekidakaLoadRepairQty(c, ln);
              this.dekidakaLoadProduction(c, ln); this.dekidakaLoadSummary(c, ln);
            }
            return;
          }
          const a = e.data && e.data.dekidakaAksi;
          if (!a) return;
          if (a === "zoomIn") this.dekidakaModalZoomIn();
          else if (a === "zoomOut") this.dekidakaModalZoomOut();
          else if (a === "fit") this.dekidakaModalZoomFit();
          else if (a === "print") this.printDekidakaModalBoard();
          else if (a === "pdf") this.exportDekidakaModalBoardPDF();
          setTimeout(kirimZoom, 60);
        });
        setTimeout(kirimZoom, 600);
      }
      // Tanpa jeda 100 ms lagi: papan dibuka begitu tampilan siap
      // (openDekidakaModal mencoba ulang sendiri kalau wadahnya belum ada).
      this.$nextTick(() => this.openDekidakaModal());
    },
    closeDekidakaModal() {
      this.dekidakaModalOpen = false;
      try { if (window.parent !== window && new URLSearchParams(location.search).get("dekidaka") === "1") window.parent.postMessage({ dekidakaTutup: true }, "*"); } catch (e) {}
      if (this._dkdModalResizeHandler) window.removeEventListener("resize", this._dkdModalResizeHandler);
      if (this._dkdModalBodyEl) {
        if (this._dkdWheelHandler) this._dkdModalBodyEl.removeEventListener("wheel", this._dkdWheelHandler);
        if (this._dkdDblHandler) this._dkdModalBodyEl.removeEventListener("dblclick", this._dkdDblHandler);
        this._dkdModalBodyEl = null;
      }
      const wrap = document.getElementById("dkdModalBoardWrap");
      if (wrap) wrap.innerHTML = "";
      this._dkdModalContainer = null;
    },
    printDekidakaModalBoard() {
      if (this._dkdModalContainer) this.dekidakaPrintBoard(this._dkdModalContainer);
    },
    exportDekidakaModalBoardPDF() {
      if (this._dkdModalContainer) this.dekidakaExportBoardPDF(this._dkdModalContainer, machineKey);
    },
    buildDekidakaModalBoard() {
      const wrap = document.getElementById("dkdModalBoardWrap");
      if (!wrap) return;
      const line = machineKey;
      wrap.innerHTML = "";
      const scaleBox = document.createElement("div");
      scaleBox.className = "dkd-scale";
      const accent = DKD_LINE_COLORS[line] || "#1f4e79";
      scaleBox.innerHTML = `<div class="dkd-board" data-line="${line}" style="--dkd-accent:${accent}">${dkdBuildBoardHTML(line)}</div>`;
      wrap.appendChild(scaleBox);
      const container = scaleBox.querySelector(".dkd-board");
      this._dkdModalContainer = container;
      { const q = new URLSearchParams(location.search);
        if (q.get("inline") === "1") container.classList.add("dkd-kartu-bawah");
        if (q.get("inline") === "1" && q.get("penuh") !== "1") dkdTerapkanRingkas(container);
        // Lapor versi file ke halaman induk (dipakai untuk mendeteksi file yang belum ikut tertimpa).
        if (q.get("inline") === "1" && window.parent !== window) {
          let css = "";
          try { css = getComputedStyle(container).getPropertyValue("--dkd-css-build").trim().replace(/["']/g, ""); } catch (e) {}
          try { window.parent.postMessage({ dekidakaBuild: { js: DKD_BUILD, css } }, "*"); } catch (e) {}
        } }
      this.dekidakaUpdateAllWaktu(container);
      this.dekidakaFillMp(container, line);
      this.dekidakaLoadDowntime(container, line);
      this.dekidakaLoadRepairQty(container, line);
      this.dekidakaLoadProduction(container, line);
      this.dekidakaLoadSummary(container, line);
      container.querySelector(".dkd-tanggal").addEventListener("change", () => {
        this.dekidakaUpdateAllWaktu(container);
        this.dekidakaLoadDowntime(container, line);
        this.dekidakaLoadRepairQty(container, line);
        this.dekidakaLoadProduction(container, line);
        this.dekidakaLoadSummary(container, line);
      });
      container.querySelector(".dkd-shift").addEventListener("change", () => {
        this.dekidakaUpdateAllWaktu(container);
        this.dekidakaApplyDowntime(container);
        this.dekidakaLoadRepairQty(container, line);
        this.dekidakaLoadProduction(container, line);
        this.dekidakaLoadSummary(container, line);
      });
      // Tombol Print/Export PDF bawaan board (dkd-info-bar) TETAP dipasangi
      // listener juga -- elemennya cuma disembunyikan via CSS di dalam
      // modal, bukan dihapus, jadi aman kalau suatu saat ditampilkan lagi.
      container.querySelector(".dkd-btn-print").addEventListener("click", () => this.dekidakaPrintBoard(container));
      container.querySelector(".dkd-btn-pdf").addEventListener("click", () => this.dekidakaExportBoardPDF(container, line));
      requestAnimationFrame(() => this.scaleDekidakaModalBoard());
      // Dashboard Line (iframe inline): kabari halaman induk bahwa papan sudah siap tampil.
      // Dikirim dua frame setelah papan diskalakan (dulu menunggu 350 ms).
      try { if (window.parent !== window && new URLSearchParams(location.search).get("inline") === "1") requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => window.parent.postMessage({ dekidakaSiap: true }, "*")))); } catch (e) {}
    },
    // Sama pola dgn dekidakaComputeScale() di dashboard-exhaust.html: skala
    // px pasti dihitung sekali (bukan ResizeObserver) tiap modal dibuka /
    // window di-resize. Board aslinya ~1760x1672 px; diskalakan supaya muat
    // di LEBAR *dan* TINGGI layar sekaligus -- dulu cuma dihitung dari
    // lebar, jadi tingginya kelebihan & board harus di-scroll (bagian bawah
    // tidak kelihatan). Skalanya SAMA utk X & Y (uniform) supaya tulisan
    // tidak gepeng.
    // ===== ZOOM papan Dekidaka di dalam modal =====
    // Papan ini lebarnya ~1760px, jadi supaya SELURUHNYA kelihatan dia
    // dikecilkan otomatis ("fit") -- akibatnya tulisannya jadi kecil.
    // Zoom browser (Ctrl + scroll) tidak menolong, karena fungsi fit di
    // bawah ikut menghitung ulang dan mengecilkan papannya lagi.
    // Jadi zoom-nya harus di dalam modal: dkdModalZoom adalah pengali di
    // ATAS skala fit, dan kalau hasilnya lebih besar dari ruang yang ada,
    // isi modal tinggal digeser (scroll) seperti peta.
    dkdModalZoom: 1,        // 1 = pas layar (fit)
    dkdModalFit: 1,         // skala fit hasil hitungan terakhir
    DKD_ZOOM_MAKS: 3,       // 300% dari ukuran asli papan
    dekidakaModalSkalaEfektif() {
      return (this.dkdModalFit || 1) * (this.dkdModalZoom || 1);
    },
    dekidakaModalZoomLabel() {
      return Math.round(this.dekidakaModalSkalaEfektif() * 100) + "%";
    },
    // Set zoom dari skala efektif yang diinginkan, dijaga antara "pas
    // layar" dan DKD_ZOOM_MAKS.
    dekidakaModalSetSkala(efektif) {
      const fit = this.dkdModalFit || 1;
      const batas = Math.min(Math.max(efektif, fit), this.DKD_ZOOM_MAKS);
      this.dkdModalZoom = batas / fit;
      this.scaleDekidakaModalBoard();
    },
    dekidakaModalZoomIn() { this.dekidakaModalSetSkala(this.dekidakaModalSkalaEfektif() * 1.25); },
    dekidakaModalZoomOut() { this.dekidakaModalSetSkala(this.dekidakaModalSkalaEfektif() / 1.25); },
    dekidakaModalZoomFit() { this.dkdModalZoom = 1; this.scaleDekidakaModalBoard(); },
    // Klik 2x: bolak-balik antara "pas layar" dan ukuran asli 100%.
    dekidakaModalZoomToggle() {
      const fit = this.dkdModalFit || 1;
      if (Math.abs(this.dkdModalZoom - 1) < 0.01) this.dekidakaModalSetSkala(1);
      else this.dekidakaModalZoomFit();
    },
    scaleDekidakaModalBoard() {
      const wrap = document.getElementById("dkdModalBoardWrap");
      if (!wrap) return;
      const scaleBox = wrap.querySelector(".dkd-scale");
      const board = wrap.querySelector(".dkd-board");
      if (!scaleBox || !board) return;
      // offsetWidth/offsetHeight TIDAK terpengaruh transform, jadi ini tetap
      // ukuran asli board walau sudah pernah diskalakan sebelumnya.
      let boardW = board.offsetWidth, boardH = board.offsetHeight;
      if (!boardW || !boardH) return;
      const head = document.querySelector(".dkd-modal-head");
      const headH = head ? head.offsetHeight : 52;
      // Ruang yang tersedia dihitung dari UKURAN JENDELA (bukan dari elemen
      // yang ukurannya justru di-set fungsi ini) -- lihat catatan di CSS
      // .dkd-modal-board-wrap. Angka2 ini cocok dgn CSS: overlay padding
      // 20px x2, modal max 96vw/96vh, body padding 10px x2.
      // Mode inline (kotak Dashboard Line): tanpa bingkai & padding, papan
      // memenuhi seluruh kotak.
      const inlineMode = new URLSearchParams(location.search).get("inline") === "1";
      const PAD_OVERLAY = inlineMode ? 0 : 40, PAD_BODY = inlineMode ? 0 : 20;
      const kapW = inlineMode ? 1 : 0.96, kapH = inlineMode ? 1 : 0.96;
      const availW = Math.max(inlineMode ? 100 : 320, Math.min(window.innerWidth * kapW, window.innerWidth - PAD_OVERLAY) - PAD_BODY);
      const availH = Math.max(inlineMode ? 100 : 240, Math.min(window.innerHeight * kapH, window.innerHeight - PAD_OVERLAY) - headH - PAD_BODY - (inlineMode ? 1 : 4));

      // Skala "pas layar". Disimpan supaya tombol zoom bisa menghitung
      // kelipatannya, dan supaya saat jendela diubah ukurannya zoom
      // pilihan user TIDAK hilang (dia pengali di atas fit).
      if (inlineMode && Math.abs((this.dkdModalZoom || 1) - 1) < 0.01) {
        dkdIsiLebar(board, availW, availH);
        // Papan lebih pendek dari kotak -> tinggi barisnya dilonggarkan sedikit supaya papan penuh sampai bawah.
        const tb = board.querySelector("table.dkd-main");
        if (tb && new URLSearchParams(location.search).get("penuh") !== "1") { tb.style.setProperty("--dkd-pad-fill", "0px"); dkdIsiTinggi(board, availW / availH); }
        boardW = board.offsetWidth; boardH = board.offsetHeight;
      }
      if (inlineMode && new URLSearchParams(location.search).get("penuh") === "1" && Math.abs((this.dkdModalZoom || 1) - 1) < 0.01) {
        // Tampilan besar: bentuk potret A4 yang sama persis dengan hasil Print/PDF.
        board.style.width = "";
        board.classList.add("dkd-print-compact");
        dkdIsiTinggi(board, 194 / 281);
        boardW = board.offsetWidth; boardH = board.offsetHeight;
      }
      const fit = Math.min(1, availW / boardW, availH / boardH);
      this.dkdModalFit = fit;
      const scale = Math.min(Math.max(fit * (this.dkdModalZoom || 1), fit), this.DKD_ZOOM_MAKS);
      this.dkdModalZoom = scale / fit; // dirapikan kalau kena batas

      scaleBox.style.transform = `scale(${scale})`;
      const lebar = Math.floor(boardW * scale), tinggi = Math.floor(boardH * scale);
      wrap.style.width = lebar + "px";
      wrap.style.height = tinggi + "px";

      // Tinggi header (headH) baru pasti SETELAH modal selesai di-layout.
      // Saat modal baru dibuka, pengukuran pertama bisa meleset beberapa
      // belas px -- dan karena tinggi papan dihitung dari situ, papannya
      // jadi sedikit lebih tinggi dari ruang yang ada. Jadi kalau tinggi
      // header yang terpakai berbeda dari hitungan sebelumnya, hitung
      // ulang SEKALI di frame berikutnya. Pasti berhenti: pada hitungan
      // kedua headH-nya sudah sama, jadi tidak menjadwalkan ulang.
      if (this._dkdHeadHTerpakai !== headH) {
        this._dkdHeadHTerpakai = headH;
        requestAnimationFrame(() => { if (this.dekidakaModalOpen) this.scaleDekidakaModalBoard(); });
      }
      // Saat masih pas layar papannya ditengahkan. Begitu di-zoom melebihi
      // ruang yang ada, perataan tengah DILEPAS -- kalau tidak, sisi kiri
      // papan terpotong dan tidak bisa dicapai walau di-scroll.
      wrap.style.margin = lebar <= availW ? "0 auto" : "0";
      // Mode inline: kabari halaman induk angka zoom terbaru (dipakai juga
      // saat zoom lewat Ctrl + scroll / klik 2x di papan).
      if (inlineMode && window.parent !== window) {
        try { window.parent.postMessage({ dekidakaZoom: this.dekidakaModalZoomLabel() }, "*"); } catch (e) {}
      }
    },
    // Aktual & Target per minggu (kalender Senin-Minggu, W1 = minggu yang memuat tanggal 1) untuk 1 bulan.
    // Sama dengan Rasio Dekidaka: per (hari produksi, shift, blok) -> Aktual = qty part yang dikenali kolom model,
    // Target = jumlah Target kolom model yang berproduksi di blok itu. Shift 1 + 2 digabung.
    // Grafik Perjam versi BULANAN (Dashboard Line tab Bulanan).
    // Menjumlahkan Qty dan Target tiap blok jam sepanjang satu bulan untuk SATU
    // shift (blok jam Shift 1 dan Shift 2 berbeda, jadi tidak bisa ditumpuk).
    // Bentuk kirimannya sengaja disamakan dengan kiriman harian, supaya induknya
    // memakai rumus yang sama persis.
    //
    // Target hanya dihitung untuk (tanggal, blok, kolom) yang MEMANG berproduksi.
    // Kalau semua hari ikut dihitung, blok yang jarang dipakai akan terlihat
    // jeblok padahal memang tidak dijadwalkan.
    async dekidakaHitungPerjamBulan({ line, tahun, bulan, shift }) {
      const hasil = { line, tahun, bulan, shift: String(shift), target: [], baris: [], error: "" };
      try {
        const jumlahHari = new Date(tahun, bulan, 0).getDate();
        const pad = (n) => String(n).padStart(2, "0");
        const data = []; let error = null, idx = 0;
        const pekerja = async () => {
          while (idx < jumlahHari && !error) {
            const d = idx++ + 1;
            let res = null;
            for (let coba = 0; coba < 3; coba++) {
              res = await supabaseClient.rpc("dashboard_dekidaka_production_rows", {
                p_mesin: line, p_start: new Date(tahun, bulan - 1, d).toISOString(),
                p_end: new Date(tahun, bulan - 1, d + 1).toISOString(), p_shift: String(shift),
              });
              if (!res.error) break;
              await new Promise((ok) => setTimeout(ok, 600 * (coba + 1)));
            }
            if (res.error) { error = res.error; return; }
            (res.data || []).forEach((r) => data.push({ ...r, tanggal: `${tahun}-${pad(bulan)}-${pad(d)}` }));
          }
        };
        await Promise.all([pekerja(), pekerja(), pekerja(), pekerja()]);
        if (error) { hasil.error = "Gagal memuat data bulanan: " + (error.message || ""); return hasil; }

        const colModels = this.dekidakaColumnModels(line), labels = dkdGetColumns(line);
        const nKol = labels.length;
        const part = Array.from({ length: DKD_TOTAL_BLOCKS }, () => new Map());   // blok -> part -> qty
        const kolPart = new Map();                                                // blok|part -> kol
        const menitSekali = new Map();                                            // tanggal|blok|kol -> menit blok
        data.forEach((r) => {
          const t = dkdTimeToMinutes(r.jam), q = Number(r.qty) || 0;
          const kol = this.dekidakaColumnIndexFor(colModels, { model: r.model, partNumber: r.part_number });
          if (kol < 0 || q <= 0) return;
          const [y, m, d] = String(r.tanggal).split("-").map(Number);
          const jumat = new Date(y, m - 1, d).getDay() === 5;
          for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
            const sch = DKD_TIME_TABLE[n];
            const w = String(shift) === "2" ? sch.shift2 : (jumat ? sch.jumat1 : sch.senKam1);
            if (!w) continue;
            const sm = dkdTimeToMinutes(w[0]), em = dkdTimeToMinutes(w[1]);
            if (!dkdIsMinuteInRange(t, sm, em)) continue;
            const pn = r.part_number || "";
            part[n - 1].set(pn, (part[n - 1].get(pn) || 0) + q);
            kolPart.set(n + "|" + pn, kol);
            menitSekali.set(r.tanggal + "|" + n + "|" + kol, ((em - sm) + 1440) % 1440);
            break;
          }
        });
        const target = Array.from({ length: DKD_TOTAL_BLOCKS }, () => Array(nKol).fill(0));
        menitSekali.forEach((menit, key) => {
          const bagian = key.split("|"), n = Number(bagian[1]), kol = Number(bagian[2]);
          target[n - 1][kol] += dkdTargetBlok(line, labels[kol], menit) || 0;
        });
        const baris = [];
        part.forEach((peta, i) => peta.forEach((q, pn) => {
          if (q > 0) baris.push({ blok: i + 1, kol: kolPart.get((i + 1) + "|" + pn), part: pn, qty: q });
        }));
        hasil.target = target; hasil.baris = baris;
      } catch (e) {
        console.error("Gagal hitung Grafik Perjam bulanan:", e);
        hasil.error = "Gagal menghitung Grafik Perjam bulanan";
      }
      return hasil;
    },
    async dekidakaHitungMingguan({ line, tahun, bulan }) {
      const hasil = { line, tahun, bulan, minggu: [], error: "" };
      try {
        const jumlahHari = new Date(tahun, bulan, 0).getDate();
        const pad = (n) => String(n).padStart(2, "0");
        // Pakai fungsi yang sama dengan papan Dekidaka (sudah terbukti jalan), per hari & shift, 4 permintaan paralel.
        const tugas = [];
        for (let d = 1; d <= jumlahHari; d++) for (const sh of ["1", "2"]) tugas.push({ d, sh });
        const data = []; let error = null, idx = 0;
        const pekerja = async () => {
          while (idx < tugas.length && !error) {
            const t = tugas[idx++];
            let res = null;
            for (let coba = 0; coba < 3; coba++) {   // ulangi bila jaringan putus sesaat
              res = await supabaseClient.rpc("dashboard_dekidaka_production_rows", {
                p_mesin: line, p_start: new Date(tahun, bulan - 1, t.d).toISOString(),
                p_end: new Date(tahun, bulan - 1, t.d + 1).toISOString(), p_shift: t.sh,
              });
              if (!res.error) break;
              await new Promise((ok) => setTimeout(ok, 600 * (coba + 1)));
            }
            if (res.error) { error = res.error; return; }
            (res.data || []).forEach((r) => data.push({ ...r, tanggal: `${tahun}-${pad(bulan)}-${pad(t.d)}`, shift: t.sh }));
          }
        };
        await Promise.all([pekerja(), pekerja(), pekerja(), pekerja()]);
        const offset = (new Date(tahun, bulan - 1, 1).getDay() + 6) % 7;
        const nMinggu = Math.floor((jumlahHari - 1 + offset) / 7) + 1;
        const aktual = Array(nMinggu).fill(0), target = Array(nMinggu).fill(0);
        const hariA = {}, hariT = {}, pctHari = {};
        if (error) {
          hasil.error = "Gagal memuat data bulanan: " + (error.message || "") + " (tgl produksi ke-" + (tugas[Math.max(0, idx - 1)] || {}).d + ")";
        } else {
          const colModels = this.dekidakaColumnModels(line), labels = dkdGetColumns(line);
          const grup = new Map();
          (data || []).forEach((r) => {
            const t = dkdTimeToMinutes(r.jam), q = Number(r.qty) || 0;
            const kol = this.dekidakaColumnIndexFor(colModels, { model: r.model, partNumber: r.part_number });
            if (kol < 0 || q <= 0) return;
            const [y, m, d] = String(r.tanggal).split("-").map(Number);
            const jumat = new Date(y, m - 1, d).getDay() === 5;
            for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
              const sch = DKD_TIME_TABLE[n];
              const w = String(r.shift) === "2" ? sch.shift2 : (jumat ? sch.jumat1 : sch.senKam1);
              if (!w) continue;
              const sm = dkdTimeToMinutes(w[0]), em = dkdTimeToMinutes(w[1]);
              if (!dkdIsMinuteInRange(t, sm, em)) continue;
              const key = r.tanggal + "|" + r.shift + "|" + n;
              const g = grup.get(key) || { d, menit: ((em - sm) + 1440) % 1440, qty: 0, kols: new Set() };
              g.qty += q; g.kols.add(kol); grup.set(key, g);
              break;
            }
          });
          grup.forEach((g) => {
            const w = Math.floor((g.d - 1 + offset) / 7);
            aktual[w] += g.qty;
            hariA[g.d] = (hariA[g.d] || 0) + g.qty;
            g.kols.forEach((c) => { const tb = dkdTargetBlok(line, labels[c], g.menit) || 0; target[w] += tb; hariT[g.d] = (hariT[g.d] || 0) + tb; });
          });
          // Persen minggu = rata-rata persen harian (Rasio Dekidaka per hari = Aktual / Target, shift 1+2) hari yang berproduksi.
          Object.keys(hariA).forEach((k) => {
            const d = Number(k);
            if (hariA[d] > 0 && hariT[d] > 0) { const w = Math.floor((d - 1 + offset) / 7); (pctHari[w] = pctHari[w] || []).push(hariA[d] / hariT[d] * 100); }
          });
        }
        for (let i = 0; i < nMinggu; i++) {
          hasil.minggu.push({
            label: "W" + (i + 1), aktual: aktual[i], target: target[i],
            pct: pctHari[i] && pctHari[i].length ? Math.round(pctHari[i].reduce((a, b) => a + b, 0) / pctHari[i].length * 10) / 10 : null,
          });
        }
      } catch (e) {
        console.error("Gagal hitung mingguan Dekidaka:", e);
        hasil.error = "Gagal menghitung data mingguan";
      }
      return hasil;
    },
    dekidakaGetTimesForBlock(container, blockNo) {
      const schedule = DKD_TIME_TABLE[blockNo];
      if (!schedule) return null;
      const shift = container.querySelector(".dkd-shift").value;
      if (shift === "2") return schedule.shift2;
      const dateVal = container.querySelector(".dkd-tanggal").value;
      let isFriday = false;
      if (dateVal) { isFriday = new Date(dateVal + "T00:00:00").getDay() === 5; }
      return isFriday ? schedule.jumat1 : schedule.senKam1;
    },
    dekidakaUpdateAllWaktu(container) {
      for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
        const box = container.querySelector(`.dkd-waktu-box[data-block="${n}"]`);
        if (!box) continue;
        const startEl = box.querySelector(".dkd-t-start");
        const endEl = box.querySelector(".dkd-t-end");
        const durasiEl = box.querySelector(".dkd-durasi");
        const times = this.dekidakaGetTimesForBlock(container, n);
        if (times) {
          startEl.textContent = times[0];
          endEl.textContent = times[1];
          let mins = dkdTimeToMinutes(times[1]) - dkdTimeToMinutes(times[0]);
          if (mins < 0) mins += 24 * 60;
          durasiEl.textContent = `${mins} Menit`;
        } else {
          startEl.textContent = "--:--";
          endEl.textContent = "--:--";
          durasiEl.textContent = "0 Menit";
        }
      }
    },
    dekidakaFillMp(container, line) {
      const mpCount = DKD_MP_COUNT_BY_LINE[line];
      container.querySelectorAll(".dkd-mp-value").forEach((cell) => {
        cell.textContent = mpCount !== undefined ? String(mpCount) : "";
      });
    },
    dekidakaDayRange(container) {
      const dateVal = container.querySelector(".dkd-tanggal").value;
      if (!dateVal) return null;
      const [y, m, d] = dateVal.split("-").map(Number);
      return { start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 1) };
    },
    async dekidakaLoadDowntime(container, line) {
      const range = this.dekidakaDayRange(container);
      if (!range) return;
      const { data, error } = await supabaseClient.rpc("dashboard_dekidaka_downtime_rows", {
        p_mesin: line, p_start: range.start.toISOString(), p_end: range.end.toISOString(),
      });
      if (error) { console.error(`Gagal ambil downtime Dekidaka ${line}:`, error); return; }
      // Jam kejadian ditempel otomatis di belakang keterangan Masalah: "(09:50 - 10:00)".
      // Downtime: jam mulai + durasi; Dandori: jam mulai - jam selesai dari popup Dandori.
      const hhmm = (menit) => { const m = ((Math.round(menit) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
      const jamKe = (teks) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(teks || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      const denganJam = (ket, a, z) => {
        const t = String(ket || "").trim();
        if (!t || a == null || z == null) return t;
        return t + " (" + hhmm(a) + " - " + hhmm(z) + ")";
      };
      const rows = (data || []).map((r) => {
        const durasi = Number(r.durasi_menit) || 0, a = jamKe(r.jam);
        return {
          startTime: r.jam, masalah: denganJam(r.masalah, a, a == null ? null : a + durasi), penanganan: r.penanganan, pic: r.pic,
          durasiMenit: durasi,
        };
      });
      // Keterangan dandori (tabel dandori_ket) ikut tampil di kolom Masalah, diberi
      // awalan "Dandori:". Durasinya 0 di sini supaya tidak terhitung sebagai downtime
      // (menit dandori sudah tampil di baris Dandori papan). Tabel belum ada -> dilewati.
      container._dkdDandori = [];
      try {
        const dk = await supabaseClient.from("dandori_ket").select("waktu_mulai,waktu_selesai,keterangan")
          .eq("mesin", line).gte("waktu_mulai", range.start.toISOString()).lt("waktu_mulai", range.end.toISOString()).order("waktu_mulai");
        if (!dk.error) (dk.data || []).forEach((x) => {
          const t = new Date(x.waktu_mulai), u = new Date(x.waktu_selesai);
          if (!Number.isNaN(t.getTime()) && !Number.isNaN(u.getTime()))
            container._dkdDandori.push([(t.getTime() - range.start.getTime()) / 60000, (u.getTime() - range.start.getTime()) / 60000]);
          const a = t.getHours() * 60 + t.getMinutes(), z = Number.isNaN(u.getTime()) ? null : u.getHours() * 60 + u.getMinutes();
          rows.push({ startTime: hhmm(a),
            masalah: "Dandori: " + denganJam(x.keterangan || "", a, z), penanganan: "", pic: "", durasiMenit: 0 });
        });
      } catch (e) { /* dandori_ket belum ada / gagal -> abaikan */ }
      // Non-Produksi (Kat. 3, tabel dandori_log) shift ini: penanda "Selesai produksi"
      // sebelum Kat. 3 dan "Mulai produksi" sesudahnya. Disimpan dalam menit sejak
      // 00:00 tanggal papan (shift 2 lewat tengah malam = lebih dari 1440).
      try {
        const akhirAmbil = new Date(range.end.getTime() + 7 * 3600000);
        const np = await supabaseClient.from("dandori_log").select("waktu_awal,waktu_akhir")
          .eq("mesin", line).gte("waktu_awal", range.start.toISOString()).lt("waktu_awal", akhirAmbil.toISOString());
        const s2 = ((container.querySelector(".dkd-shift") || {}).value || "") === "2";
        container._dkdNonProd = np.error ? [] : (np.data || []).map((x) => {
          const a = (new Date(x.waktu_awal).getTime() - range.start.getTime()) / 60000;
          const z = x.waktu_akhir ? (new Date(x.waktu_akhir).getTime() - range.start.getTime()) / 60000 : a;
          return [a, Math.max(a, z)];
        }).filter(([a]) => (s2 ? a >= 1170 && a < 1860 : a >= 420 && a < 1180));
      } catch (e) { container._dkdNonProd = []; }
      container._dkdRows = rows;
      this.dekidakaApplyDowntime(container);
    },
    // Planned stop akhir blok 8 (15 menit sesudah blok 8 berakhir; tidak dihitung jam
    // kerja, tapi kalau dipakai produksi tetap dihitung). Menit sejak 00:00 tanggal papan.
    dkdPlannedStop(tglVal, s2) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tglVal || "")) return null;
      const [y, m, d] = tglVal.split("-").map(Number);
      const jumat = new Date(y, m - 1, d).getDay() === 5;
      const w = DKD_TIME_TABLE[8] && DKD_TIME_TABLE[8][s2 ? "shift2" : (jumat ? "jumat1" : "senKam1")];
      if (!w) return null;
      let z = dkdTimeToMinutes(w[1]);
      if (s2 && z < 12 * 60) z += 1440;
      return [z, z + 15];
    },
    // Penanda "Mulai produksi" & "Selesai produksi" untuk kolom Masalah.
    //  - Run produksi = baris-baris produksi yang menyambung. Run putus kalau ada jam
    //    kosong LEBIH DARI 60 menit kerja (break/istirahat tidak dihitung kosong), atau
    //    ada baris Non-Produksi (Kat. 3) di antaranya.
    //  - Setiap run: "Mulai produksi" di jam mulainya (selalu).
    //  - "Selesai produksi" di jam akhirnya, KECUALI berhenti pas di akhir blok, atau
    //    blok 8 yang berhenti di dalam planned stop (normal). Run terakhir baru ditandai
    //    setelah akhir blok itu lewat (shift masih berjalan = belum tentu berhenti).
    // Balikan: { blokNomor: [{ urut, teks }] }
    dekidakaTandaProduksi(container) {
      const out = {};
      const tglVal = (container.querySelector(".dkd-tanggal") || {}).value || "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tglVal)) return out;
      const s2 = ((container.querySelector(".dkd-shift") || {}).value || "") === "2";
      const keUrut = (jam) => {
        const m = /^(\d{1,2}):(\d{2})/.exec(String(jam || ""));
        if (!m) return null;
        const v = Number(m[1]) * 60 + Number(m[2]);
        return s2 && v < 12 * 60 ? v + 1440 : v;
      };
      const teksJam = (u) => { const v = ((Math.round(u) % 1440) + 1440) % 1440; return Math.floor(v / 60) + "." + String(v % 60).padStart(2, "0"); };
      // Blok papan dalam menit urut
      const blok = [];
      for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
        const t = this.dekidakaGetTimesForBlock(container, n);
        if (!t) continue;
        const a = keUrut(t[0]); let z = keUrut(t[1]);
        if (a == null || z == null) continue;
        if (z <= a) z += 1440;
        blok.push({ n, a, z });
      }
      if (!blok.length) return out;
      // Interval produksi (semua baris produksi shift ini), digabung yang tumpang tindih
      const iv = [];
      (container._dkdProdRows || []).forEach((r) => {
        const a = keUrut(r.jam); let z = keUrut(r.jamAkhir);
        if (a == null) return;
        if (z == null || z < a) z = z == null ? a : z + 1440;
        iv.push([a, z, String(r.partNumber || "").trim().toUpperCase()]);
      });
      if (!iv.length) return out;
      iv.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      const brk = typeof pjJendelaBreak === "function"
        ? pjJendelaBreak(s2 ? "shift2" : (new Date(tglVal + "T00:00:00").getDay() === 5 ? "jumat1" : "senKam1")) : [];
      const menitKerja = (a, z) => {
        if (z <= a) return 0;
        let t = z - a;
        brk.forEach(([b1, b2]) => { const o = Math.min(z, b2) - Math.max(a, b1); if (o > 0) t -= o; });
        return t;
      };
      const kat3 = container._dkdNonProd || [];
      const run = [];
      iv.forEach(([a, z, part]) => {
        const akhir = run[run.length - 1];
        if (akhir) {
          const putusKat3 = kat3.some(([k]) => k >= akhir[1] - 0.5 && k < a);
          if (!putusKat3 && menitKerja(akhir[1], a) <= 60) { akhir[1] = Math.max(akhir[1], z); akhir[2].push([a, z, part]); return; }
        }
        run.push([a, z, [[a, z, part]]]);
      });
      const tambah = (n, urut, teks) => { if (!n) return; (out[n] = out[n] || []).push({ urut, teks }); };
      const ps = this.dkdPlannedStop(tglVal, s2);
      const [ty, tm, td] = tglVal.split("-").map(Number);
      const sekarang = (Date.now() - new Date(ty, tm - 1, td).getTime()) / 60000;
      const blokMulai = (t) => blok.find((b) => t >= b.a && t < b.z) || blok.filter((b) => b.a > t).sort((p, q) => p.a - q.a)[0];
      const blokSelesai = (t) => blok.find((b) => t - 1 >= b.a && t - 1 < b.z) || blok.filter((b) => b.a <= t - 1).sort((p, q) => q.a - p.a)[0];
      const sebut = (part) => (part ? part + " " : "");
      const dandori = container._dkdDandori || [];
      run.forEach(([a, z, isi], i) => {
        // Mulai: blok yang memuat jamnya; di luar blok -> blok berikutnya
        const bm = blokMulai(a);
        const partAwal = (isi.find((x) => x[2]) || [])[2] || "";
        tambah(bm && bm.n, a, "Mulai produksi " + sebut(partAwal) + teksJam(a));
        // GANTI PART di dalam run (dandori ganti part number): "Selesai produksi
        // <part lama> <jam>" + "Mulai produksi <part baru> <jam>". Kalau ada catatan
        // dandori (popup Dandori) di peralihan itu, jamnya pakai jam dandori:
        // selesai = jam mulai dandori, mulai = jam selesai dandori.
        let partNow = partAwal, segA = a, segZ = a;
        isi.forEach(([ra, rz, rp]) => {
          if (!rp || !partNow || rp === partNow) { if (!partNow) partNow = rp; segZ = Math.max(segZ, rz); return; }
          const dk = dandori.filter(([da]) => da >= segA && da < rz)
            .sort((p, q) => Math.abs(p[0] - ra) - Math.abs(q[0] - ra))[0];
          const tSel = dk ? dk[0] : Math.min(segZ, ra), tMul = dk ? dk[1] : ra;
          const b1 = blokSelesai(tSel), b2 = blokMulai(tMul);
          tambah(b1 && b1.n, tSel, "Selesai produksi " + sebut(partNow) + teksJam(tSel));
          tambah(b2 && b2.n, tMul + 0.1, "Mulai produksi " + sebut(rp) + teksJam(tMul));
          partNow = rp; segA = ra; segZ = rz;
        });
        // Selesai: blok yang memuat menit terakhirnya; di luar blok -> blok sebelumnya
        const bs = blokSelesai(z);
        if (!bs) return;
        const pasAkhirBlok = z === bs.z;
        const b8Normal = bs.n === 8 && ps && z > bs.z && z <= ps[1];
        if (pasAkhirBlok || b8Normal) return;
        const terakhir = i === run.length - 1;
        if (terakhir && sekarang <= bs.z) return;
        tambah(bs.n, z, "Selesai produksi " + sebut(partNow) + teksJam(z));
      });
      return out;
    },
    dekidakaApplyDowntime(container) {
      const rows = container._dkdRows || [];
      let totalMenit = 0;
      // Keterangan otomatis "Mulai produksi H.MM" / "Selesai produksi H.MM"
      // (lihat dekidakaTandaProduksi), ditaruh paling atas di kolom Masalah.
      const tanda = this.dekidakaTandaProduksi(container);
      for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
        const masalahCell = container.querySelector(`.dkd-masalah[data-block="${n}"]`);
        const penangananCell = container.querySelector(`.dkd-penanganan[data-block="${n}"]`);
        const picCell = container.querySelector(`.dkd-pic[data-block="${n}"]`);
        if (!masalahCell || !penangananCell) continue;
        const times = this.dekidakaGetTimesForBlock(container, n);
        if (!times) {
          masalahCell.textContent = ""; penangananCell.textContent = ""; if (picCell) picCell.textContent = "";
          continue;
        }
        const startMin = dkdTimeToMinutes(times[0]);
        const endMin = dkdTimeToMinutes(times[1]);
        const matched = rows.filter((r) => r.startTime && dkdIsMinuteInRange(dkdTimeToMinutes(r.startTime), startMin, endMin));
        // Urut menurut jam: Mulai/Selesai produksi, dandori, dan downtime bercampur
        // sesuai waktunya (dandori sesudah "Selesai produksi" di jam yang sama).
        const s2Urut = ((container.querySelector(".dkd-shift") || {}).value || "") === "2";
        const urutJam = (t) => { const v = dkdTimeToMinutes(String(t || "").slice(0, 5)); return s2Urut && v < 12 * 60 ? v + 1440 : v; };
        const daftarMasalah = (tanda[n] || []).map((x) => ({ urut: x.urut, teks: x.teks }))
          .concat(matched.map((r) => ({ urut: urutJam(r.startTime) + 0.05, teks: r.masalah })))
          .sort((p, q) => p.urut - q.urut);
        masalahCell.textContent = dkdFormatList(daftarMasalah.map((x) => x.teks));
        penangananCell.textContent = dkdFormatList(matched.map((r) => r.penanganan));
        if (picCell) picCell.textContent = dkdFormatList(matched.map((r) => r.pic));
        const durasi = matched.reduce((sum, r) => sum + (r.durasiMenit || 0), 0);
        totalMenit += durasi;
        const abnEl = container.querySelector(`.dkd-ket-abnormality[data-block="${n}"]`);
        if (abnEl) abnEl.textContent = durasi > 0 ? String(durasi) : "";
        container.querySelectorAll(`tr[data-block="${n}"]`).forEach((tr) => {
          tr.classList.toggle("dkd-row-alert", durasi > 0);
        });
      }
      const dtEl = container.querySelector(".dkd-downtime-menit");
      if (dtEl) dtEl.textContent = String(totalMenit);
    },
    async dekidakaLoadRepairQty(container, line) {
      const range = this.dekidakaDayRange(container);
      if (!range) return;
      const shiftVal = container.querySelector(".dkd-shift").value;
      const { data, error } = await supabaseClient.rpc("dashboard_dekidaka_repair_qty", {
        p_mesin: line, p_start: range.start.toISOString(), p_end: range.end.toISOString(), p_shift: shiftVal,
      });
      if (error) { console.error(`Gagal ambil Repair Qty Dekidaka ${line}:`, error); return; }
      const cell = container.querySelector(".dkd-repair-qty");
      if (cell) cell.textContent = String(data ?? 0);
    },
    // =================================================================
    // Isi data produksi ke papan: Part Number, Hasil Aktual & Total
    // Akumulasi Aktual per kolom model, serta Dandori per blok.
    //
    // CATATAN: baris Target, Rasio Dekidaka, Selisih, dan Akumulasi
    // Selisih SENGAJA dibiarkan kosong -- rumus Target-nya masih
    // menunggu keputusan (rencananya dari Plan Harian). Begitu rumusnya
    // ada, tinggal mengisi data-row 0, 2, 3, 4 lewat setVal() di
    // dekidakaApplyProduction().
    //
    // Pencocokan baris produksi ke blok waktu memakai JAM MULAI-nya,
    // sama persis dengan cara downtime ditempel (dekidakaApplyDowntime),
    // supaya 1 papan konsisten membaca "milik blok mana".
    // =================================================================
    // Model tiap kolom papan: label "YHA/YR9" berarti kolom itu
    // menampung model YHA maupun YR9.
    dekidakaColumnModels(line) {
      return dkdGetColumns(line).map((label) => dkdTokens(label));
    },
    // Kolom (0/1) untuk 1 baris produksi: utamakan model dari master
    // ng_model_parts; kalau part-nya belum terdaftar di master, dicoba
    // dicocokkan dari teks part number-nya. -1 = tidak ketemu (qty-nya
    // tetap dihitung di kartu ringkasan, cuma tidak ditempel ke kolom).
    dekidakaColumnIndexFor(colModels, row) {
      const model = String(row.model || "").toUpperCase();
      if (model) {
        for (let i = 0; i < colModels.length; i++) if (colModels[i].includes(model)) return i;
      }
      const part = String(row.partNumber || "").toUpperCase();
      if (part) {
        for (let i = 0; i < colModels.length; i++) {
          if (colModels[i].some((m) => m && part.includes(m))) return i;
        }
      }
      return -1;
    },
    // Tampilkan catatan merah tipis di bawah baris LINE/TANGGAL kalau data
    // gagal diambil. Tanpa ini, kegagalan RPC cuma terlihat sebagai papan
    // kosong -- tidak bisa dibedakan dari "memang tidak ada produksi di
    // shift itu", yang bikin bingung.
    dekidakaShowNote(container, text) {
      let note = container.querySelector(".dkd-note-error");
      if (!text) { if (note) note.remove(); return; }
      if (!note) {
        note = document.createElement("div");
        note.className = "dkd-note-error";
        const bar = container.querySelector(".dkd-info-bar");
        if (bar && bar.parentNode) bar.parentNode.insertBefore(note, bar.nextSibling);
        else container.appendChild(note);
      }
      note.textContent = text;
    },
    dekidakaErrorText(error) {
      const msg = String((error && error.message) || "");
      if ((error && error.code === "PGRST202") || /Could not find the function/i.test(msg)) {
        return "Fungsi data Dekidaka belum ada di database — jalankan migration_dekidaka_data.sql dulu di Supabase SQL Editor.";
      }
      return "Gagal memuat data Dekidaka: " + (msg || "kesalahan tidak diketahui");
    },
    async dekidakaLoadProduction(container, line) {
      const range = this.dekidakaDayRange(container);
      if (!range) return;
      const shiftVal = container.querySelector(".dkd-shift").value;
      const { data, error } = await supabaseClient.rpc("dashboard_dekidaka_production_rows", {
        p_mesin: line, p_start: range.start.toISOString(), p_end: range.end.toISOString(), p_shift: shiftVal,
      });
      if (error) {
        console.error(`Gagal ambil produksi Dekidaka ${line}:`, error);
        this.dekidakaShowNote(container, this.dekidakaErrorText(error));
        return;
      }
      this.dekidakaShowNote(container, "");
      container._dkdProdRows = (data || []).map((r) => ({
        jam: r.jam, jamAkhir: r.jam_akhir, stasiun: r.stasiun,
        partNumber: r.part_number, model: r.model,
        qty: Number(r.qty) || 0, dandoriMenit: Number(r.dandori_menit) || 0,
      }));
      this.dekidakaApplyProduction(container, line);
    },
    dekidakaApplyProduction(container, line) {
      const rows = container._dkdProdRows || [];
      const colModels = this.dekidakaColumnModels(line);
      const akum = colModels.map(() => 0);
      // 1 jendela waktu yang sama (stasiun + jam) bisa berisi beberapa
      // baris part dengan dandori_menit yang sama -> dihitung sekali
      // saja, perlakuan sama dengan performance_aggregate.
      const seenDandori = new Set();
      let whMenitProduksi = 0;
      // Kartu bawah: Dekidaka Rasio = total Hasil Aktual / total Target dari sel
      // yang ada produksinya (rumus sama dengan baris Rasio Dekidaka per blok),
      // Dandori = jumlah menit dandori semua blok shift ini.
      let rasioAktual = 0, rasioTarget = 0, dandoriTotal = 0;
      // Kartu Jam Produksi = jam AKTUAL dari inputan Input Produksi Per Jam:
      // rentang Waktu Awal - Waktu Akhir tiap baris produksi (yang masuk blok papan),
      // digabung supaya jam yang tumpang tindih (beberapa stasiun / beberapa part
      // di jam yang sama) tidak terhitung dua kali, lalu dipotong jam break resmi.
      const rentangProd = [];
      const tglVal = (container.querySelector(".dkd-tanggal") || {}).value || "";
      const s2 = ((container.querySelector(".dkd-shift") || {}).value || "") === "2";
      const keWaktu = (jam, patokan) => {
        const m = /^(\d{1,2}):(\d{2})/.exec(String(jam || ""));
        if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(tglVal)) return null;
        const [ty, tm, td] = tglVal.split("-").map(Number);
        const h = Number(m[1]), mi = Number(m[2]);
        let t = new Date(ty, tm - 1, td + (s2 && h < 12 ? 1 : 0), h, mi, 0, 0).getTime();
        if (patokan != null && t <= patokan) t += 86400000;   // jam akhir lewat tengah malam
        return t;
      };
      for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
        const setVal = (col, rowIdx, text) => {
          const el = container.querySelector(`.dkd-val[data-block="${n}"][data-col="${col}"][data-row="${rowIdx}"]`);
          if (el) el.textContent = text;
        };
        const partEl = container.querySelector(`.dkd-part[data-block="${n}"]`);
        const dandoriEl = container.querySelector(`.dkd-ket-dandori[data-block="${n}"]`);
        const times = this.dekidakaGetTimesForBlock(container, n);
        if (!times) {
          // Blok tidak dipakai di shift ini (mis. blok 11 pada Shift 2).
          colModels.forEach((_, c) => { setVal(c, 0, ""); setVal(c, 1, ""); setVal(c, 2, ""); setVal(c, 5, ""); });
          if (partEl) partEl.textContent = "";
          if (dandoriEl) dandoriEl.textContent = "";
          continue;
        }
        const startMin = dkdTimeToMinutes(times[0]);
        const endMin = dkdTimeToMinutes(times[1]);
        const matched = rows.filter((r) => r.jam && dkdIsMinuteInRange(dkdTimeToMinutes(r.jam), startMin, endMin));
        if (partEl) {
          partEl.textContent = [...new Set(matched.map((r) => r.partNumber).filter(Boolean))].join("\n");
        }
        let dandori = 0;
        matched.forEach((r) => {
          const key = `${r.stasiun}|${r.jam}|${r.jamAkhir}`;
          if (seenDandori.has(key)) return;
          seenDandori.add(key);
          dandori += r.dandoriMenit;
        });
        if (dandoriEl) dandoriEl.textContent = dandori > 0 ? String(dandori) : "";
        dandoriTotal += dandori;
        const kolomLabels = dkdGetColumns(line);
        const menitBlok = ((endMin - startMin) + 1440) % 1440;
        if (matched.length) whMenitProduksi += menitBlok;
        const kolomAktif = new Set(matched.map((r) => this.dekidakaColumnIndexFor(colModels, r)).filter((c) => c >= 0));
        // Belum ada produksi di blok ini -> Target tetap tampil sebagai patokan, pakai model
        // baris 1 CT TARGET (di kolom pertama yang cocok).
        if (!kolomAktif.size && DKD_REF_DATA[line] && DKD_REF_DATA[line].ct.length) {
          const t1 = dkdTokens(DKD_REF_DATA[line].ct[0][5]);
          const c1 = colModels.findIndex((m) => m.some((x) => t1.includes(x)));
          if (c1 >= 0) kolomAktif.add(c1);
        }
        colModels.forEach((_, c) => {
          // Target: tiap kolom model, dari Out put/Jam model itu di tabel CT TARGET.
          const tgt = dkdTargetBlok(line, kolomLabels[c], menitBlok);   // Target tampil di SEMUA kolom model (tanpa menunggu produksi)
          setVal(c, 0, tgt != null ? String(tgt) : "");
          const qty = matched.reduce(
            (sum, r) => sum + (this.dekidakaColumnIndexFor(colModels, r) === c ? r.qty : 0), 0);
          if (qty > 0) akum[c] += qty;
          setVal(c, 1, qty > 0 ? String(qty) : "");
          // Rasio Dekidaka = Hasil Aktual / Target x 100 (dibulatkan, hanya kalau ada produksi & target).
          setVal(c, 2, (qty > 0 && tgt > 0) ? Math.round((qty / tgt) * 100) + "%" : "");
          if (qty > 0 && tgt > 0) { rasioAktual += qty; rasioTarget += tgt; }
          setVal(c, 5, qty > 0 ? String(akum[c]) : "");
        });
      }
      const elRasio = container.querySelector(".dkd-dekidaka-rasio");
      if (elRasio) elRasio.textContent = rasioTarget > 0 ? ((rasioAktual / rasioTarget) * 100).toFixed(1) + "%" : "0.0%";
      const elDandori = container.querySelector(".dkd-dandori-total");
      if (elDandori) elDandori.textContent = String(dandoriTotal);
      // Kirim data per blok ke halaman induk (Grafik Perjam di Dashboard Line = Rasio Dekidaka per blok).
      if (new URLSearchParams(location.search).get("inline") === "1" && window.parent !== window) {
        try {
          const target = [], baris = [];
          for (let n = 1; n <= DKD_TOTAL_BLOCKS; n++) {
            target.push(colModels.map((_, c) => {
              const el = container.querySelector(`.dkd-val[data-block="${n}"][data-col="${c}"][data-row="0"]`);
              return el && el.textContent ? Number(el.textContent) || 0 : 0;
            }));
            const tt = this.dekidakaGetTimesForBlock(container, n);
            if (!tt) continue;
            const sm = dkdTimeToMinutes(tt[0]), em = dkdTimeToMinutes(tt[1]);
            rows.filter((r) => r.jam && dkdIsMinuteInRange(dkdTimeToMinutes(r.jam), sm, em)).forEach((r) => {
              const kol = this.dekidakaColumnIndexFor(colModels, r);
              if (kol >= 0 && r.qty > 0) baris.push({ blok: n, kol, part: r.partNumber, qty: r.qty });
            });
          }
          window.parent.postMessage({ dekidakaData: {
            line, tanggal: container.querySelector(".dkd-tanggal").value, shift: container.querySelector(".dkd-shift").value, target, baris,
          } }, "*");
        } catch (e) { console.error("Gagal kirim data Dekidaka ke induk:", e); }
      }
      container._dkdWhMenit = whMenitProduksi;
      // Jam Produksi: SEMUA baris produksi shift ini (dihitung dari jam mulai produksi
      // yang sebenarnya, walau di luar jam blok). Hanya baris yang SUDAH ada Qty Prod-nya:
      // baris yang baru dibuat (jam akhir otomatis = akhir blok) tapi qty-nya belum diisi
      // belum dihitung.
      rows.forEach((r) => {
        if (!(r.qty > 0)) return;
        const a = keWaktu(r.jam, null), z = keWaktu(r.jamAkhir, a);
        if (a != null && z != null && z > a) rentangProd.push([a, z]);
      });
      // Keterangan "Mulai produksi" di kolom Masalah ikut diperbarui begitu data produksi masuk.
      if (container._dkdRows) this.dekidakaApplyDowntime(container);
      // Gabungkan rentang yang tumpang tindih, lalu potong break resmi.
      rentangProd.sort((p, q) => p[0] - q[0]);
      const gabung = [];
      rentangProd.forEach((r) => {
        const akhir = gabung[gabung.length - 1];
        if (akhir && r[0] <= akhir[1]) akhir[1] = Math.max(akhir[1], r[1]); else gabung.push([r[0], r[1]]);
      });
      let menitAktual = 0;
      // Planned stop akhir blok 8 termasuk "jeda" di jadwal break, tapi kalau dipakai
      // produksi (mis. input sampai 16:00) menitnya tetap dihitung -> dikembalikan.
      const psUrut = this.dkdPlannedStop(tglVal, s2);
      let psA = null, psZ = null;
      if (psUrut) { const [py, pm, pd] = tglVal.split("-").map(Number); const d0 = new Date(py, pm - 1, pd).getTime(); psA = d0 + psUrut[0] * 60000; psZ = d0 + psUrut[1] * 60000; }
      gabung.forEach(([a, z]) => {
        let brk = typeof menitBreakDalamRentang === "function" ? menitBreakDalamRentang(new Date(a), new Date(z)) : 0;
        if (psA != null) { const o = Math.min(z, psZ) - Math.max(a, psA); if (o > 0) brk = Math.max(0, brk - Math.round(o / 60000)); }
        menitAktual += Math.max(0, Math.round((z - a) / 60000) - brk);
      });
      container._dkdJamAktual = menitAktual;
      this.dekidakaUpdateKartuJam(container);
    },
    // Kartu ringkasan kanan papan (Jam Produksi, Qty Produksi, Downtime
    // Rasio, Straight Pass Rasio). Kartu Downtime (Menit) & Repair Qty
    // tetap diisi fungsi lamanya masing-masing.
    //   Downtime Rasio      = downtime / jam kerja * 100  (kebalikan
    //                         rumus Availability di dashboard)
    //   Straight Pass Rasio = (produksi - repair) / produksi * 100
    //                         (rumus sama dgn kartu Straightpass
    //                          dashboard, di sini satuannya pcs)
    // Jam Produksi = jam AKTUAL dari inputan Input Produksi Per Jam (Waktu Awal -
    // Waktu Akhir tiap baris produksi, tanpa dobel, dipotong break resmi).
    // Downtime Rasio = downtime / Jam Produksi x 100.
    dekidakaUpdateKartuJam(container) {
      const whMenit = container._dkdJamAktual != null ? container._dkdJamAktual : (container._dkdWhMenit || 0);
      const downtime = container._dkdDowntimeRingkas || 0;
      const a = container.querySelector(".dkd-jam-produksi");
      if (a) a.textContent = String(whMenit);
      const b = container.querySelector(".dkd-downtime-rasio");
      if (b) b.textContent = whMenit > 0 ? ((downtime / whMenit) * 100).toFixed(1) + "%" : "0.0%";
    },
    async dekidakaLoadSummary(container, line) {
      const range = this.dekidakaDayRange(container);
      if (!range) return;
      const shiftVal = container.querySelector(".dkd-shift").value;
      const { data, error } = await supabaseClient.rpc("dashboard_dekidaka_summary", {
        p_mesin: line, p_start: range.start.toISOString(), p_end: range.end.toISOString(), p_shift: shiftVal,
      });
      if (error) { console.error(`Gagal ambil ringkasan Dekidaka ${line}:`, error); return; }
      const row = Array.isArray(data) ? data[0] : data;
      const qty = Number(row && row.qty_produksi) || 0;
      const repair = Number(row && row.repair_qty) || 0;
      const downtime = Number(row && row.downtime_menit) || 0;
      const put = (cls, text) => {
        const el = container.querySelector(cls);
        if (el) el.textContent = text;
      };
      container._dkdDowntimeRingkas = downtime;
      this.dekidakaUpdateKartuJam(container);
      put(".dkd-qty-produksi", String(qty));
      put(".dkd-straightpass", qty > 0 ? (((qty - repair) / qty) * 100).toFixed(1) + "%" : "0");
    },
    // ---- Print & Export PDF 1 board (tombol 🖨/📄, skrg di header modal
    // "Lihat Dekidaka" / dkd-info-bar tab Dekidaka) -- method2 ini SENGAJA
    // disalin persis sama dari dashboard-exhaust.html supaya perilakunya
    // identik di kedua tempat. ----
    async dekidakaPrintBoard(container) {
      let area = document.getElementById("dkdPrintArea");
      if (!area) {
        area = document.createElement("div");
        area.id = "dkdPrintArea";
        document.body.appendChild(area);
      }
      area.innerHTML = "";
      const cleanup = () => {
        document.body.classList.remove("dkd-printing");
        area.innerHTML = "";
        window.removeEventListener("afterprint", cleanup);
      };
      // Board di-render jadi SATU GAMBAR lalu gambar itu yang dicetak
      // (width:100% halaman, lihat @media print di CSS). Alasannya: kalau
      // board dicetak sebagai HTML biasa, browser yang memutuskan
      // pemenggalan halaman -- hasilnya beda-beda & sering kacau (kepotong
      // di tengah baris, atau judul sendirian di halaman 1 dan tabel di
      // halaman 2). Satu gambar tidak bisa dipenggal, jadi hasil cetak
      // selalu sama & utuh di 1 halaman.
      const canvas = await this.dekidakaRenderBoardCanvas(container);
      if (canvas) {
        const img = document.createElement("img");
        // JPEG, bukan PNG: isinya dominan putih jadi ukurannya jauh lebih
        // kecil (PNG bikin data gambar ~30MB -- berat & bisa bikin dialog
        // print lama kebuka), sementara ketajaman tulisan tetap karena
        // gambarnya sudah dirender 2x lipat resolusi layar.
        img.src = canvas.toDataURL("image/jpeg", 0.92);
        area.appendChild(img);
        if (!img.complete) await new Promise((res) => { img.onload = res; img.onerror = res; });
        document.body.classList.add("dkd-printing");
        window.print();
        window.addEventListener("afterprint", cleanup);
        return;
      }
      // --- Cadangan: html2canvas belum termuat / gagal. Cetak board apa
      // adanya, diperkecil pakai zoom (zoom ikut mengecilkan LAYOUT, beda
      // dgn transform yang cuma mengecilkan tampilan). ---
      const clone = container.cloneNode(true);
      dkdKembalikanPenuh(clone);
      clone.classList.add("dkd-print-compact");
      area.appendChild(clone);
      const naturalW = clone.offsetWidth || clone.scrollWidth || 1760;
      const naturalH = clone.offsetHeight || clone.scrollHeight || 1137;
      clone.style.zoom = Math.min(1, 715 / naturalW, 1040 / naturalH);
      document.body.classList.add("dkd-printing");
      window.print();
      window.addEventListener("afterprint", cleanup);
    },
    // Render 1 board jadi <canvas>. SELALU dari SALINAN board yang ditempel
    // di luar layar, TIDAK PERNAH dari elemen aslinya. Penting: board yang
    // tampil di modal/tab dibungkus ".dkd-scale" yang pakai
    // transform: scale(...), dan html2canvas salah menghitung posisi teks
    // kalau induknya kena transform -- hasilnya tulisan tumpang tindih
    // (itu penyebab PDF hasil download berantakan). Salinannya juga diberi
    // class .dkd-print-compact supaya isinya sama persis dengan hasil
    // cetak: kotak "Referensi ... menyusul" yang kosong & tombol layar
    // tidak ikut, baris dirapatkan.
    async dekidakaRenderBoardCanvas(container) {
      if (typeof html2canvas === "undefined") return null;
      const clone = container.cloneNode(true);
      dkdKembalikanPenuh(clone);
      clone.classList.add("dkd-print-compact");
      clone.style.position = "fixed";
      clone.style.left = "-99999px";
      clone.style.top = "0";
      clone.style.transform = "none";
      clone.style.zoom = "";
      document.body.appendChild(clone);
      dkdIsiTinggi(clone, 194 / 281);
      try {
        return await html2canvas(clone, { scale: 2, backgroundColor: "#ffffff" });
      } catch (e) {
        console.error("Gagal render board Dekidaka jadi gambar:", e);
        return null;
      } finally {
        if (clone.parentNode) clone.parentNode.removeChild(clone);
      }
    },
    async dekidakaExportBoardPDF(container, line) {
      if (typeof html2canvas === "undefined" || typeof window.jspdf === "undefined") {
        alert("Fitur export PDF belum selesai dimuat, coba lagi sebentar ya.");
        return;
      }
      const canvas = await this.dekidakaRenderBoardCanvas(container);
      if (!canvas) { alert("Gagal membuat PDF, coba lagi ya."); return; }
      // JPEG kualitas 0.92 -- hasil PDF ~1MB; dulu PNG bikin file ~30MB.
      const imgData = canvas.toDataURL("image/jpeg", 0.92);
      const { jsPDF } = window.jspdf;
      // Halaman A4 potret beneran (bukan halaman custom seukuran piksel
      // gambar spt dulu) -- gambarnya diskalakan proporsional & ditaruh di
      // tengah, jadi PDF-nya enak dibuka maupun dicetak ulang.
      const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const maxW = pageW - margin * 2, maxH = pageH - margin * 2;
      const ratio = canvas.width / canvas.height;
      let w = maxW, h = w / ratio;
      if (h > maxH) { h = maxH; w = h * ratio; }
      pdf.addImage(imgData, "JPEG", (pageW - w) / 2, (pageH - h) / 2, w, h);
      const dateVal = container.querySelector(".dkd-tanggal")?.value || "";
      pdf.save(`Dekidaka_${line}_${dateVal || "export"}.pdf`);
    },
    setActivePerfSection(section) {
      this.activePerfSection = section;
      if (!this.perf[section].loaded && !this.perf[section].loading) {
        this.fetchPerfSection(section);
      }
      this.$nextTick(() => { this.renderPerfChart(section); this.renderPerfPie(section); });
    },
    mesinSettings: { gsph_target_mode: "fixed", gsph_target_fixed: 0 },
    mesinSettingsDraft: { gsph_target_mode: "fixed", gsph_target_fixed: 0 },
    async fetchMesinSettings() {
      const { data, error } = await supabaseClient.from("mesin_settings").select("*").eq("mesin", machineKey).maybeSingle();
      if (!error && data) {
        this.mesinSettings = data;
        this.mesinSettingsDraft = { gsph_target_mode: data.gsph_target_mode, gsph_target_fixed: data.gsph_target_fixed };
      }
    },
    async saveMesinSettings() {
      const payload = {
        mesin: machineKey,
        gsph_target_mode: this.mesinSettingsDraft.gsph_target_mode,
        gsph_target_fixed: Number(this.mesinSettingsDraft.gsph_target_fixed) || 0,
        updated_by: this.session.user.id,
      };
      const { error } = await supabaseClient.from("mesin_settings").upsert(payload, { onConflict: "mesin" });
      if (error) { this.flash("Gagal simpan setting: " + error.message, true); return; }
      this.mesinSettings = payload;
      this.flash("Target GSPH disimpan.");
      this.refreshLoadedPerf();
    },
    // Konfigurasi tiap seksi: satuan waktu & berapa periode ditampilkan di grafik tren.
    PERF_CONFIG: {
      tahunan: { unit: "year" },
      bulanan: { unit: "month" },
      harian: { unit: "day" },
    },
    // Susun daftar periode utk grafik, sesuai mode:
    //  - tahunan : FY sebelumnya + FY berjalan + PEMBATAS + Apr..Mar FY berjalan
    //  - bulanan : tiap hari dlm bulan terpilih
    //  - harian  : hanya hari itu (Target vs Aktual)
    buildPerfPeriods(section, anchorStr) {
      const d = new Date(anchorStr + "T00:00:00");
      const out = [];
      if (section === "tahunan") {
        // Tahun fiskal: April sampai Maret. Tahun yang dipilih menentukan
        // FY berjalan; misalnya 2026 berarti Apr 2026 .. Mar 2027, dan
        // ditulis "FY 2026" -- sama dengan patokan di Dashboard Exhaust.
        const y = d.getFullYear();
        const fyAwal = d.getMonth() >= 3 ? y : y - 1;
        [fyAwal - 1, fyAwal].forEach((th) => {
          out.push({
            start: new Date(th, 3, 1), end: new Date(th + 1, 3, 1),
            label: ["FY", "'" + String(th).slice(-2)], kind: "year",
          });
        });
        out.push({ separator: true, label: "", kind: "sep" });
        const NAMA_BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
        // 12 bulan FY berjalan, urut April dulu sampai Maret.
        for (let i = 0; i < 12; i++) {
          const t = new Date(fyAwal, 3 + i, 1);
          out.push({
            start: t, end: new Date(fyAwal, 3 + i + 1, 1),
            label: NAMA_BULAN[t.getMonth()], kind: "month",
          });
        }
        return out;
      }
      if (section === "bulanan") {
        const y = d.getFullYear(), m = d.getMonth();
        const jumlahHari = new Date(y, m + 1, 0).getDate();
        for (let day = 1; day <= jumlahHari; day++) {
          out.push({
            start: new Date(y, m, day), end: new Date(y, m, day + 1),
            label: String(day), kind: "day",
          });
        }
        return out;
      }
      // harian -- cuma 1 batang (hari itu)
      out.push({
        start: new Date(d.getFullYear(), d.getMonth(), d.getDate()),
        end: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1),
        label: d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" }),
        kind: "day",
      });
      return out;
    },
    perfBounds(unit, anchorStr, offset = 0) {
      const d = new Date(anchorStr + "T00:00:00");
      if (unit === "year") {
        const y = d.getFullYear() + offset;
        return { start: new Date(y, 0, 1), end: new Date(y + 1, 0, 1) };
      }
      if (unit === "month") {
        const y = d.getFullYear(), m = d.getMonth() + offset;
        return { start: new Date(y, m, 1), end: new Date(y, m + 1, 1) };
      }
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
      return { start, end: new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset + 1) };
    },
    perfPeriodLabel(unit, start) {
      if (unit === "year") return String(start.getFullYear());
      if (unit === "month") return start.toLocaleDateString("id-ID", { month: "short", year: "numeric" });
      return start.toLocaleDateString("id-ID", { day: "2-digit", month: "short" });
    },
    perfLabel(section) {
      const cfg = this.PERF_CONFIG[section];
      const { start } = this.perfBounds(cfg.unit, this.perf[section].anchor, 0);
      if (cfg.unit === "year") return String(start.getFullYear());
      if (cfg.unit === "month") return start.toLocaleDateString("id-ID", { month: "long", year: "numeric" });
      return start.toLocaleDateString("id-ID", { day: "2-digit", month: "long", year: "numeric" });
    },
    // ---- Picker langsung (ganti tombol geser) ----
    perfYearValue(section) {
      return new Date(this.perf[section].anchor + "T00:00:00").getFullYear();
    },
    perfMonthValue(section) {
      return this.perf[section].anchor.slice(0, 7); // 'YYYY-MM'
    },
    setPerfYear(section, val) {
      const y = parseInt(val, 10);
      if (!y || y < 1900) return;
      const d = new Date(this.perf[section].anchor + "T00:00:00");
      d.setFullYear(y);
      this.perf[section].anchor = localDateStr(d);
      this.fetchPerfSection(section);
    },
    setPerfMonth(section, val) {
      if (!val) return; // val = 'YYYY-MM'
      this.perf[section].anchor = val + "-01";
      this.fetchPerfSection(section);
    },
    setPerfDate(section, val) {
      if (!val) return; // val = 'YYYY-MM-DD'
      this.perf[section].anchor = val;
      this.fetchPerfSection(section);
    },
    // ---- Ambil agregat lewat fungsi database (bukan tarik baris mentah ke
    // browser) — supaya tidak kepotong batas baris utk periode/mesin besar. ----
    async fetchPerfSection(section) {
      const cfg = this.PERF_CONFIG[section];
      const st = this.perf[section];
      st.loading = true;

      const stasiunList = (this.stationConfig.mode === "variant" && this.tandemVariant)
        ? this.stationConfig.variants[this.tandemVariant]
        : null;

      const periods = this.buildPerfPeriods(section, st.anchor);
      const currentBounds = this.perfBounds(cfg.unit, st.anchor, 0);

      const [aggResults, top5Result, catResult] = await Promise.all([
        Promise.all(periods.map((p) =>
          p.separator
            ? Promise.resolve({ data: null })
            : supabaseClient.rpc("performance_aggregate", {
                p_mesin: machineKey, p_stasiun_list: stasiunList,
                p_start: p.start.toISOString(), p_end: p.end.toISOString(),
              })
        )),
        // downtime_top_problems (ringkasan kategori+problem) SUDAH TIDAK
        // DIPAKAI lagi oleh tampilan mana pun: Harian pakai
        // perfDowntimeRows, Bulanan pakai fetchPerfMonthDowntimeRows, dan
        // Tahunan sekarang pakai fetchPerfYearDowntimeRows (kolom PIC /
        // Problem Detail / Total Losstime). Jadi panggilannya dimatikan
        // supaya tiap buka seksi tidak ada request yang terbuang. Fungsi
        // SQL-nya sendiri dibiarkan ada di database -- aman kalau nanti
        // mau dipakai lagi; tinggal kembalikan rpc-nya di sini.
        Promise.resolve({ data: [] }),
        // downtime_by_category: dulu isi pie "Downtime per Kategori" di
        // Tahunan. Pie-nya sudah dihapus dari tampilan, jadi panggilannya
        // ikut dimatikan supaya tidak ada request terbuang. Fungsi SQL-nya
        // tetap ada di database; renderPerfPie() juga masih ada tapi
        // langsung berhenti sendiri karena canvas-nya tidak ada lagi.
        Promise.resolve({ data: [] }),
      ]);
      st.loading = false;

      const anyError = aggResults.find((r) => r.error);
      if (anyError) { this.flash("Gagal memuat data performance: " + anyError.error.message, true); return; }

      const targetMode = this.mesinSettings.gsph_target_mode;
      const targetFixed = Number(this.mesinSettings.gsph_target_fixed) || 0;

      const trend = periods.map((p, idx) => {
        if (p.separator) {
          return { label: "", separator: true, gsph: null, targetGsph: null };
        }
        const row = (aggResults[idx].data && aggResults[idx].data[0]) || {};
        const whJam = (Number(row.wh_menit) || 0) / 60;
        const stroke = Number(row.stroke) || 0;
        const ng = Number(row.ng) || 0;
        const ngValue = Number(row.ng_value) || 0;
        const downtimeMenit = Math.round(Number(row.downtime_menit) || 0);
        const targetStdMenit = Number(row.target_std_menit) || 0;
        let targetGsph = targetFixed;
        if (targetMode === "per_part" && targetStdMenit > 0) {
          targetGsph = stroke / (targetStdMenit / 60);
        }
        const gsph = whJam > 0 ? stroke / whJam : 0;
        const availability = whJam > 0 ? Math.max(0, (whJam * 60 - downtimeMenit) / (whJam * 60)) * 100 : 0;
        const performanceFactor = targetGsph > 0 ? Math.min(gsph / targetGsph, 1) * 100 : 0;
        const quality = stroke > 0 ? Math.max(0, (stroke - ng) / stroke) * 100 : 100;
        const oee = (availability / 100) * (performanceFactor / 100) * (quality / 100) * 100;
        return {
          label: p.label, kindYear: p.kind === "year", stroke, ng, ngValue,
          dandoriMenit: Math.round(Number(row.dandori_menit) || 0),
          downtimeMenit,
          breakMenit: Math.round(Number(row.break_menit) || 0),
          whJam, gsph,
          jumlahBaris: Number(row.jumlah_baris) || 0,
          repairQty: Math.round(Number(row.repair_qty) || 0),
          targetGsph, availability, performanceFactor, quality, oee,
        };
      });
      st.trend = trend;
      // Kartu angka selalu menampilkan PERIODE TERPILIH:
      //  - tahunan -> FY BERJALAN, yaitu kolom tahun TERAKHIR sebelum
      //    pembatas. Dicari lewat kindYear, BUKAN nomor index -- dulu
      //    ditulis trend[2] waktu kolom tahunnya masih tiga. Sekarang
      //    kolomnya dua (FY lalu + FY berjalan), jadi index 2 malah
      //    mengenai pembatas dan kartunya jadi kosong semua.
      //  - bulanan/harian -> agregat periode itu sendiri
      if (section === "tahunan") {
        const kolomFy = trend.filter((t) => t.kindYear);
        st.data = kolomFy.length ? kolomFy[kolomFy.length - 1] : null;
      } else if (section === "bulanan") {
        // jumlahkan seluruh hari dlm bulan terpilih
        const valid = trend.filter((t) => !t.separator);
        const sum = valid.reduce((a, t) => ({
          stroke: a.stroke + (t.stroke || 0), ng: a.ng + (t.ng || 0),
          ngValue: a.ngValue + (t.ngValue || 0),
          dandoriMenit: a.dandoriMenit + (t.dandoriMenit || 0),
          downtimeMenit: a.downtimeMenit + (t.downtimeMenit || 0),
          breakMenit: a.breakMenit + (t.breakMenit || 0),
          whJam: a.whJam + (t.whJam || 0),
          repairQty: a.repairQty + (t.repairQty || 0),
        }), { stroke: 0, ng: 0, ngValue: 0, dandoriMenit: 0, downtimeMenit: 0, breakMenit: 0, whJam: 0, repairQty: 0 });
        const gsph = sum.whJam > 0 ? sum.stroke / sum.whJam : 0;
        const tg = (valid.find((t) => t.targetGsph > 0) || {}).targetGsph || 0;
        const availability = sum.whJam > 0 ? Math.max(0, (sum.whJam * 60 - sum.downtimeMenit) / (sum.whJam * 60)) * 100 : 0;
        const performanceFactor = tg > 0 ? Math.min(gsph / tg, 1) * 100 : 0;
        const quality = sum.stroke > 0 ? Math.max(0, (sum.stroke - sum.ng) / sum.stroke) * 100 : 100;
        st.data = {
          ...sum, gsph, targetGsph: tg, availability, performanceFactor, quality,
          oee: (availability / 100) * (performanceFactor / 100) * (quality / 100) * 100,
          label: this.perfPeriodLabel("month", this.perfBounds("month", st.anchor, 0).start),
        };
      } else {
        st.data = trend[trend.length - 1];
      }
      st.top5 = (top5Result.data || []).map((r) => ({ kategori: r.kategori, problem: r.problem, menit: Math.round(Number(r.total_menit) || 0) }));
      st.byCategory = (catResult.data || []).map((r) => ({ kategori: r.kategori, menit: Math.round(Number(r.total_menit) || 0) }));
      st.loaded = true;
      if (section === "harian") { this.fetchPerfDayRows(); this.fetchPerfDowntimeRows(); }
      if (section === "bulanan") { this.fetchPerfMonthDowntimeRows(); }
      if (section === "tahunan") { this.fetchPerfYearDowntimeRows(); }
      this.$nextTick(() => { this.renderPerfChart(section); this.renderPerfPie(section); });
    },
    // "Rekap Downtime" Bulanan -- sama persis strukturnya dengan
    // perfDowntimeRows (Harian), bedanya rentang waktunya 1 bulan penuh
    // (lihat performance_downtime_rows di migration_performance_downtime_rows.sql
    // -- fungsinya sudah generik terima p_start/p_end apa saja, jadi tidak
    // perlu bikin fungsi SQL baru).
    async fetchPerfMonthDowntimeRows() {
      const st = this.perf.bulanan;
      const { start, end } = this.perfBounds("month", st.anchor, 0);
      const stasiunList = (this.stationConfig.mode === "variant" && this.tandemVariant)
        ? this.stationConfig.variants[this.tandemVariant]
        : null;
      const { data, error } = await supabaseClient.rpc("performance_downtime_rows", {
        p_mesin: machineKey, p_stasiun_list: stasiunList,
        p_start: start.toISOString(), p_end: end.toISOString(),
      });
      st.downtimeRows = error ? [] : (data || []);
    },
    // "5 Downtime Terburuk" Tahunan -- 5 baris downtime dengan losstime
    // PALING LAMA dalam periode ini, kolomnya PIC / Problem Detail /
    // Total Losstime. Pakai fungsi SQL yang sama dengan Rekap Downtime
    // Bulanan (performance_downtime_rows, sudah generik terima p_start/
    // p_end), jadi TIDAK perlu fungsi SQL baru. Urut + batas 5 baris
    // dikerjakan di database (PostgREST menerima order/limit untuk
    // fungsi yang mengembalikan tabel), bukan menarik sebaris-barisnya
    // setahun penuh ke browser.
    async fetchPerfYearDowntimeRows() {
      const st = this.perf.tahunan;
      const { start, end } = this.perfBounds("year", st.anchor, 0);
      const stasiunList = (this.stationConfig.mode === "variant" && this.tandemVariant)
        ? this.stationConfig.variants[this.tandemVariant]
        : null;
      const { data, error } = await supabaseClient
        .rpc("performance_downtime_rows", {
          p_mesin: machineKey, p_stasiun_list: stasiunList,
          p_start: start.toISOString(), p_end: end.toISOString(),
        })
        .order("durasi_menit", { ascending: false })
        .limit(5);
      st.downtimeRows = error ? [] : (data || []);
    },
    fetchAllPerf() {
      Object.keys(this.PERF_CONFIG).forEach((s) => this.fetchPerfSection(s));
    },
    // Refresh HANYA seksi Performance yang sudah pernah dibuka/dimuat user,
    // dipanggil setelah simpan/hapus data (Produksi, Downtime, NG Inline, dst).
    // Sengaja BUKAN fetchAllPerf() -- itu akan memuat ulang Tahunan + Bulanan +
    // Harian sekaligus (puluhan request RPC) walau user belum pernah buka
    // tab Performance sama sekali, bikin tiap simpan data jadi berat.
    refreshLoadedPerf() {
      Object.keys(this.perf).forEach((s) => { if (this.perf[s].loaded) this.fetchPerfSection(s); });
    },
    openPerformanceTab() {
      this.tab = "performance";
      if (!this.perf[this.activePerfSection].loaded && !this.perf[this.activePerfSection].loading) {
        this.fetchPerfSection(this.activePerfSection);
      }
      this.$nextTick(() => { this.renderPerfChart(this.activePerfSection); this.renderPerfPie(this.activePerfSection); });
    },
    perfOeeStatusClass(data) {
      if (!data || !data.stroke) return "status-none";
      const n = Number(data.oee) || 0;
      if (n >= 75) return "status-good";
      if (n >= 50) return "status-warn";
      return "status-bad";
    },
    perfBarWidth(v) {
      const n = Number(v) || 0;
      return Math.max(0, Math.min(100, n));
    },
    renderPerfChart(section) {
      const st = this.perf[section];
      if (!st.trend || st.trend.length === 0) return;
      const canvasId = "perfChart_" + machineKey + "_" + section + (section === "harian" ? "_daily" : "");
      const canvas = document.getElementById(canvasId);
      if (!canvas || typeof Chart === "undefined") return;
      // Realtime (lihat initRealtime/refreshLoadedPerf) manggil render ini
      // lagi tiap ada perubahan data di mesin ini -- SERING, krn input
      // produksi/downtime kejadian terus. Kalau angkanya ternyata PERSIS
      // sama kayak yang lagi tampil (perubahannya di baris lain, gak
      // ngaruh ke chart ini), skip destroy+recreate -- itu yang bikin
      // chart "kedip" tiap ada orang input data (sama pola kayak
      // qcChartSignature() di dashboard-exhaust.html).
      const sig = JSON.stringify([st.trend, st.data]);
      if (st.chart && st._chartSig === sig) return;
      st._chartSig = sig;
      if (st.chart) st.chart.destroy();
      // Mode harian -> tampilkan 2 batang berdampingan (Target vs Aktual)
      if (section === "harian") {
        const d = st.data || {};
        st.chart = new Chart(canvas, {
          type: "bar",
          data: {
            labels: ["GSPH"],
            datasets: [
              { label: "Target", data: [Number((d.targetGsph || 0).toFixed(1))],
                backgroundColor: cssVar("--sky"), borderRadius: 0, borderSkipped: false, barPercentage: 0.5, categoryPercentage: 0.6 },
              { label: "Aktual", data: [Number((d.gsph || 0).toFixed(1))],
                backgroundColor: cssVar("--teal"), borderRadius: 0, borderSkipped: false, barPercentage: 0.5, categoryPercentage: 0.6 },
            ],
          },
          options: {
            responsive: true, maintainAspectRatio: false, indexAxis: "y",
            plugins: {
              legend: { display: true, position: "top", align: "end",
                labels: { color: cssVar("--muted"), boxWidth: 8, boxHeight: 8, usePointStyle: true, pointStyle: "circle", font: { size: 10 }, padding: 12 } },
              tooltip: { backgroundColor: cssVar("--panel"), titleColor: cssVar("--text"), bodyColor: cssVar("--text"),
                borderColor: cssVar("--border"), borderWidth: 1, padding: 10 },
            },
            scales: {
              x: { ticks: { color: cssVar("--chart-tick"), font: { size: 10 } },
                   grid: { color: cssVar("--chart-grid"), drawTicks: false }, border: { display: false }, beginAtZero: true },
              y: { ticks: { color: cssVar("--chart-tick"), font: { size: 10 } }, grid: { display: false }, border: { display: false } },
            },
          },
        });
        return;
      }

      // Batang Perjam (Aktual) HIJAU. Dua kolom ringkasan FY dibuat hijau
      // tua supaya masih bisa dibedakan dari batang bulanan tanpa keluar
      // dari warna yang diminta.
      const barColors = st.trend.map((t) =>
        section === "tahunan" && t.kindYear ? "#15803D" : cssVar("--green")
      );

      const datasets = [
        {
          type: "bar", label: "Perjam (Aktual)",
          data: st.trend.map((t) => (t.separator ? null : Number((t.gsph || 0).toFixed(1)))),
          // Sudut dibuat siku (0) supaya sisi bevel menempel rapat di
          // pojoknya, sama seperti batang di dashboard.
          backgroundColor: barColors, borderRadius: 0, borderSkipped: false, barPercentage: 0.7, categoryPercentage: 0.8, order: 2,
        },
        {
          type: "line", label: "Perjam (Target)",
          // Dua kolom ringkasan FY sengaja DIKOSONGKAN -- di sana yang
          // ditampilkan cuma batang Perjam (Aktual). Garis Target baru
          // mulai dari kolom April. (kindYear hanya ada di mode tahunan,
          // jadi mode bulanan/harian tidak terpengaruh.)
          data: st.trend.map((t) => (t.separator || t.kindYear ? null : Number((t.targetGsph || 0).toFixed(1)))),
          borderColor: cssVar("--red"), borderWidth: 2, pointRadius: 0, tension: 0, spanGaps: true, order: 1,
        },
      ];
      // Bulanan saja: tiap hari dlm bulan sudah punya t.stroke (Qty Produksi
      // hari itu, dihitung di fetchPerfSection) -- tumpangkan sebagai garis
      // putus-putus di sumbu kanan (y1), skalanya beda jauh dari Perjam
      // jadi tidak dipaksa 1 sumbu yang sama.
      if (section === "bulanan") {
        datasets.push({
          type: "line", label: "Qty Produksi (Harian)",
          data: st.trend.map((t) => (t.separator ? null : Number(t.stroke || 0))),
          borderColor: cssVar("--amber"), backgroundColor: "transparent",
          borderWidth: 2, borderDash: [5, 3], pointRadius: 0, tension: 0.25, spanGaps: true,
          yAxisID: "y1", order: 0,
        });
      }
      // Tahunan: Qty Pcs sebagai garis HITAM di sumbu KANAN. Satuannya
      // (puluhan ribu pcs) beda jauh dari Perjam (puluhan pcs/jam), jadi
      // tidak boleh satu sumbu -- kalau dipaksa, batang Perjam-nya tergencet.
      if (section === "tahunan") {
        // Dua kolom ringkasan FY sengaja DIKOSONGKAN -- di sana yang
        // ditampilkan cuma batang Perjam (Aktual). Garis Qty baru mulai
        // dari kolom April, jadi angkanya total SEBULAN semua dan
        // skalanya seragam.
        const qtyTitik = st.trend.map((t) => {
          if (t.separator || t.kindYear) return null;
          const v = Number(t.stroke || 0);
          // Bulan yang belum berjalan dibiarkan KOSONG (null), bukan nol,
          // supaya garisnya berhenti di bulan terakhir yang ada datanya.
          return v > 0 ? v : null;
        });
        datasets.push({
          type: "line", label: "Qty Pcs",
          data: qtyTitik,
          borderColor: "#000000", backgroundColor: "#000000",
          borderWidth: 1.5, pointRadius: 1.5, tension: 0.3, spanGaps: true,
          yAxisID: "y1", order: 0,
        });
      }

      // Angka di TENGAH tiap batang "Perjam (Aktual)" (supaya tidak
      // bertabrakan dgn garis "Perjam (Target)"/"Qty Produksi" yang lewat
      // di atasnya), + angka di tiap titik garis "Qty Produksi (Harian)".
      // Chart.js inti tidak punya ini bawaan (plugin chartjs-plugin-datalabels
      // TIDAK dimuat di app ini, biar tidak nambah dependency luar), jadi
      // dibikin plugin kecil sendiri, cuma dipasang di chart ini (bukan
      // global) supaya tidak ikut muncul di chart lain (Dekidaka, dst).
      const barValueLabelPlugin = {
        id: "barValueLabel",
        afterDatasetsDraw(chart) {
          const { ctx } = chart;
          chart.data.datasets.forEach((ds, i) => {
            const meta = chart.getDatasetMeta(i);
            if (meta.hidden) return;
            if (ds.type === "bar") {
              ctx.save();
              ctx.fillStyle = "#ffffff";
              ctx.font = "bold 10px sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              meta.data.forEach((bar, idx) => {
                const val = ds.data[idx];
                if (val === null || val === undefined) return;
                const midY = (bar.y + bar.base) / 2;
                ctx.fillText(fmtNum(val), bar.x, midY);
              });
              ctx.restore();
            } else if (String(ds.label).indexOf("Qty Pcs") === 0) {
              ctx.save();
              ctx.fillStyle = "#000000";
              ctx.font = "bold 10px sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "bottom";
              meta.data.forEach((point, idx) => {
                const val = ds.data[idx];
                if (val === null || val === undefined || Number(val) === 0) return;
                ctx.fillText(fmtNum(val), point.x, point.y - 5);
              });
              ctx.restore();
            } else if (ds.label === "Qty Produksi (Harian)") {
              ctx.save();
              ctx.fillStyle = cssVar("--amber");
              ctx.font = "10px sans-serif";
              ctx.textAlign = "center";
              ctx.textBaseline = "bottom";
              meta.data.forEach((point, idx) => {
                const val = ds.data[idx];
                if (val === null || val === undefined) return;
                ctx.fillText(fmtNum(val), point.x, point.y - 4);
              });
              ctx.restore();
            }
          });
        },
      };

      st.chart = new Chart(canvas, {
        data: { labels: st.trend.map((t) => t.label), datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          layout: { padding: { top: 16 } }, // ruang buat angka di atas batang
          plugins: {
            legend: { display: true, position: "top", align: "end",
              labels: { color: cssVar("--muted"), boxWidth: 8, boxHeight: 8, usePointStyle: true, pointStyle: "circle", font: { size: 10 }, padding: 12 } },
            tooltip: { backgroundColor: cssVar("--panel"), titleColor: cssVar("--text"), bodyColor: cssVar("--text"),
              borderColor: cssVar("--border"), borderWidth: 1, padding: 10 },
          },
          scales: {
            x: { ticks: { color: cssVar("--chart-tick"), font: { size: 10 } }, grid: { display: false }, border: { display: false } },
            y: { ticks: { color: cssVar("--chart-tick"), font: { size: 10 }, maxTicksLimit: 5 },
                 grid: { color: cssVar("--chart-grid"), drawTicks: false }, border: { display: false }, beginAtZero: true },
            ...(section === "bulanan" ? {
              y1: { position: "right", beginAtZero: true,
                    ticks: { color: cssVar("--amber"), font: { size: 10 }, maxTicksLimit: 5 },
                    grid: { display: false }, border: { display: false } },
            } : {}),
            // Tahunan: sumbu kanan khusus Qty Pcs (garis hitam).
            ...(section === "tahunan" ? {
              y1: { position: "right", beginAtZero: true, grace: "12%",
                    ticks: { color: "#000000", font: { size: 10 }, maxTicksLimit: 5 },
                    grid: { display: false }, border: { display: false } },
            } : {}),
          },
        },
        plugins: [barValueLabelPlugin],
      });
    },
    renderPerfPie(section) {
      const st = this.perf[section];
      const canvasId = "perfPie_" + machineKey + "_" + section;
      const canvas = document.getElementById(canvasId);
      if (!canvas || typeof Chart === "undefined") return;
      const data = st.byCategory || [];
      // Sama kayak renderPerfChart() -- skip destroy+recreate kalau
      // datanya gak berubah, biar gak kedip tiap realtime tick.
      const sig = JSON.stringify(data);
      if (st.pieChart && st._pieSig === sig) return;
      st._pieSig = sig;
      if (st.pieChart) st.pieChart.destroy();
      if (data.length === 0) return;
      const colors = { MESIN: cssVar("--blue"), DIES: cssVar("--red"), FINGER: cssVar("--green"), OTHER: cssVar("--amber") };
      st.pieChart = new Chart(canvas, {
        type: "doughnut",
        data: {
          labels: data.map((d) => d.kategori),
          datasets: [{
            data: data.map((d) => d.menit),
            backgroundColor: data.map((d) => colors[d.kategori] || cssVar("--muted")),
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          cutout: "62%",
          plugins: { legend: { position: "right",
            labels: { color: cssVar("--muted"), boxWidth: 8, boxHeight: 8, usePointStyle: true, pointStyle: "circle", font: { size: 10 }, padding: 10 } },
            tooltip: { backgroundColor: cssVar("--panel"), titleColor: cssVar("--text"), bodyColor: cssVar("--text"),
              borderColor: cssVar("--border"), borderWidth: 1, padding: 10 } },
        },
      });
    },
    async fetchDowntime() {
      this.fetchAndonSelesai();
      const { data, error } = await supabaseClient.from("downtime_log").select("*").eq("mesin", machineKey).order("waktu_awal", { ascending: false }).limit(300);
      if (error) { this.flash("Gagal memuat data downtime: " + error.message, true); return; }
      this.downtimeRows = data;
    },
    async fetchNonProduksi() {
      const { data, error } = await supabaseClient.from("dandori_log").select("*").eq("mesin", machineKey).order("waktu_awal", { ascending: false }).limit(500);
      if (error) { this.flash("Gagal memuat data non-produksi: " + error.message, true); return; }
      this.nonProduksiRows = data;
    },
    async fetchPlanning() {
      // Planning Produksi manual (production_planning) sudah dihapus -- diganti tabel Plan Result.
      return;
      // eslint-disable-next-line no-unreachable
      const { data, error } = await supabaseClient.from("production_planning").select("*").eq("mesin", machineKey).order("jam_rencana_mulai", { ascending: true }).limit(200);
      if (!error && data) this.planningRows = data;
    },
    async fetchNonProduksiTypes() {
      const { data, error } = await supabaseClient.from("nonproduksi_types").select("id, nama").eq("mesin", machineKey).order("nama");
      if (!error && data) this.nonProduksiTypeList = data;
    },

    // ================= RIWAYAT gabungan + FILTER =================
    stationSortKey(stasiun) {
      if (!stasiun) return 0;
      const m = String(stasiun).match(/(\d+)$/);
      return m ? parseInt(m[1], 10) : 0;
    },
    // Gabung produksi + non-produksi, urut: HARI dulu (terbaru duluan),
    // di dalam hari yang sama urut STASIUN (PA/PC kecil ke besar), lalu
    // di dalam stasiun yang sama urut WAKTU (kronologis) — persis alur
    // baca laporan Nippo per hari.
    combinedAll() {
      const prod = this.productionRows.map((r) => ({ ...r, _tipe: "produksi" }));
      const nonProd = this.nonProduksiRows.map((r) => ({ ...r, _tipe: "nonproduksi" }));
      let combined = [...prod, ...nonProd];

      if (this.stationConfig.mode === "variant" && this.tandemVariant) {
        const active = new Set(this.stationConfig.variants[this.tandemVariant]);
        combined = combined.filter((r) => active.has(r.stasiun));
      }

      combined.sort((a, b) => {
        // Tanggal LOKAL (WIB). waktu_awal dari Supabase berformat UTC, jadi
        // .slice(0,10) dulu memberi tanggal UTC -- produksi jam 00:00-06:59
        // WIB masuk ke hari sebelumnya.
        const dayA = localDateStr(new Date(a.waktu_awal)), dayB = localDateStr(new Date(b.waktu_awal));
        if (dayA !== dayB) return dayB.localeCompare(dayA); // hari terbaru duluan
        if (this.stationConfig.mode !== "none") {
          const sa = this.stationSortKey(a.stasiun), sb = this.stationSortKey(b.stasiun);
          if (sa !== sb) return sa - sb; // stasiun kecil ke besar
        }
        return new Date(a.waktu_awal) - new Date(b.waktu_awal); // kronologis dalam hari+stasiun yang sama
      });
      return combined;
    },
    riwayatGabungan() {
      let combined = this.combinedAll();
      const f = this.riwayatFilter;
      // Dibandingkan per TANGGAL LOKAL (WIB). Dulu string waktu_awal (UTC)
      // dibandingkan langsung dengan tanggal lokal, jadi batasnya bergeser 7 jam.
      if (f.dari) combined = combined.filter((r) => localDateStr(new Date(r.waktu_awal)) >= f.dari);
      if (f.sampai) combined = combined.filter((r) => localDateStr(new Date(r.waktu_awal)) <= f.sampai);
      if (f.part_number) {
        const q = f.part_number.toLowerCase();
        combined = combined.filter((r) => (r._tipe === "produksi" ? r.part_number : r.part_ke || r.part_dari || "").toLowerCase().includes(q));
      }
      return combined;
    },
    // Cuma buat tab Input Produksi — riwayat hari ini saja, tanpa filter.
    // ===== "HARI INI" = HARI PRODUKSI, bukan tanggal kalender =====
    // Hari produksi mulai jam 07:00 WIB (lihat migration_fix_hari_produksi_shift.sql
    // dan assets/produksi-join.js). Jadi baris shift 2 yang jalan lewat
    // tengah malam -- misalnya 00:45 atau 03:20 -- MASIH MILIK HARI
    // SEBELUMNYA, bukan hari kalender yang baru.
    //
    // Dulu di sini dibandingkan tanggal kalendernya:
    //   localDateStr(new Date(r.waktu_awal)) === localDateStr(new Date())
    // sehingga begitu lewat tengah malam, baris-baris shift 2 kemarin
    // langsung "pindah" ke daftar Riwayat Hari Ini milik hari baru --
    // padahal shift-nya belum selesai dan harinya belum berganti.
    // Keduanya sekarang memakai fungsi yang sama dengan seluruh aplikasi.
    hariProduksiSekarang() {
      return pjHariProduksiDariWaktu(new Date());
    },
    hariProduksiBaris(row) {
      return row ? pjHariProduksiDariWaktu(row.waktu_awal) : null;
    },
    riwayatHariIni() {
      const hari = this.hariProduksiSekarang();
      return this.combinedAll().filter((r) => this.hariProduksiBaris(r) === hari);
    },
    resetRiwayatFilter() { this.riwayatFilter = { dari: "", sampai: "", part_number: "" }; },

    detailRiwayat(row) {
      if (row._tipe === "produksi") return row.part_number || "-";
      return row.part_ke || row.part_dari || "-";
    },
    fmt(iso) {

      if (!iso) return "-";
      return new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    },
    fmtClock,
    fmtNum,
    // Kesimpulan singkat di bawah donut downtime (biar tidak kosong melompong)
    downtimeKesimpulan(section) {
      const list = (this.perf[section] && this.perf[section].byCategory) || [];
      if (list.length === 0) return "";
      const total = list.reduce((a, b) => a + (b.menit || 0), 0);
      if (total === 0) return "";
      const top = list.reduce((a, b) => (b.menit > a.menit ? b : a), list[0]);
      const pct = ((top.menit / total) * 100).toFixed(0);
      const kategoriLain = list.length - 1;
      let s = `Total ${fmtNum(total)} menit. Penyumbang terbesar: ${top.kategori} ${fmtNum(top.menit)} mnt (${pct}%)`;
      if (kategoriLain > 0) s += `, dari ${list.length} kategori.`;
      else s += ".";
      return s;
    },
    fmtJam(iso) {
      if (!iso) return "-";
      const d = new Date(iso);
      return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    },
    // ---- Earned / Operation / Availability per baris (gaya "Daily Status") ----
    stdCtFor(partNumber) {
      const p = this.partNumberList.find((x) => x.value === partNumber);
      return p && p.std_ct ? Number(p.std_ct) : null;
    },
    stdMpFor(partNumber) {
      const p = this.partNumberList.find((x) => x.value === partNumber);
      return p && p.std_mp ? Number(p.std_mp) : null;
    },
    // Disamakan dengan rumus Earned di tab Input Produksi (baru): Qty x Std CT x Std MP / 60
    earnedMenit(row) {
      if (row._tipe !== "produksi" || !row.qty) return null;
      const ct = this.stdCtFor(row.part_number);
      const mp = this.stdMpFor(row.part_number);
      if (!ct || !mp) return null;
      return (row.qty * ct * mp) / 60;
    },
    // Disamakan dengan rumus Operation Min di tab Input Produksi (baru) untuk
    // baris produksi: ((Waktu Akhir - Waktu Awal) - Break) x Std MP.
    // Baris non-produksi tetap durasi mentah (konsep Break/MP tidak berlaku di situ).
    operationMenit(row) {
      const ms = new Date(row.waktu_akhir) - new Date(row.waktu_awal);
      if (Number.isNaN(ms) || ms < 0) return null;
      const diffMenit = ms / 60000;
      if (row._tipe !== "produksi") return diffMenit;
      const mp = this.stdMpFor(row.part_number);
      if (!mp) return null;
      const breakMenit = Number(row.break_menit) || 0;
      return (diffMenit - breakMenit) * mp;
    },
    rowAvailability(row) {
      const earned = this.earnedMenit(row);
      const operation = this.operationMenit(row);
      if (!earned || !operation || operation === 0) return null;
      return (earned / operation) * 100;
    },
    durasiMenit(a, b) {
      if (!a || !b) return "-";
      const d = (new Date(b) - new Date(a)) / 60000;
      return d >= 0 ? d.toFixed(1) + " mnt" : "-";
    },
    // Versi angka mentah dari durasiMenit -- dipakai buat export Excel
    // (biar kolomnya bisa langsung dijumlah di Excel, bukan teks "12.3 mnt").
    durasiMenitRaw(a, b) {
      if (!a || !b) return "";
      const d = (new Date(b) - new Date(a)) / 60000;
      return d >= 0 ? Number(d.toFixed(1)) : "";
    },

    // ================= EXPORT EXCEL (per tab, per bulan) =================
    // Sengaja query LANGSUNG ke database sesuai bulan yang dipilih, bukan
    // dari array yang udah ke-load di layar -- soalnya array yang ke-load
    // itu dibatasi jumlahnya (mis. 300-500 baris terakhir), jadi kalau
    // operator mau export bulan yang udah lama, datanya belum tentu lengkap
    // kalau cuma ambil dari situ.
    monthBoundsFromInput(monthStr) {
      const parts = (monthStr || "").split("-").map(Number);
      const y = parts[0], m = parts[1];
      if (!y || !m) return null;
      return { start: new Date(y, m - 1, 1), end: new Date(y, m, 1) };
    },
    async exportRiwayatExcel() {
      const bounds = this.monthBoundsFromInput(this.riwayatExportMonth);
      if (!bounds) { alert("Pilih bulan dulu."); return; }
      const startIso = bounds.start.toISOString(), endIso = bounds.end.toISOString();
      const [prodRes, nonProdRes] = await Promise.all([
        supabaseClient.from("production_log").select("*").eq("mesin", machineKey).gte("waktu_awal", startIso).lt("waktu_awal", endIso),
        supabaseClient.from("dandori_log").select("*").eq("mesin", machineKey).gte("waktu_awal", startIso).lt("waktu_awal", endIso),
      ]);
      if (prodRes.error || nonProdRes.error) {
        this.flash("Gagal ambil data buat export: " + (prodRes.error?.message || nonProdRes.error?.message), true);
        return;
      }
      const prodRows = prodRes.data || [];
      // NG Inline di file Excel: aturan pencocokannya sama dengan yang di
      // layar (link -> jam kejadian -> part number), dan rentangnya pakai
      // hari produksi, bukan tanggal kalender -- supaya isi file Excel
      // tidak pernah beda dari yang dilihat operator di dashboard.
      // Downtime-nya juga -- kolom production_log.downtime_menit itu kolom
      // mati (selalu 0), jadi kalau dipakai apa adanya file Excel-nya
      // menulis 0 terus walau Rekap Downtime ada isinya.
      let ngByRow = {};
      let dtByRow = {};
      let rpByRow = {};
      if (prodRows.length) {
        const dari = localDateStr(new Date(bounds.start.getTime() - 7 * 60 * 60 * 1000));
        const sampai = localDateStr(new Date(bounds.end.getTime() - 7 * 60 * 60 * 1000));
        const [ngRows, dtRows, rpRows] = await Promise.all([
          ambilNgInlineHariProduksi(supabaseClient, machineKey, dari, sampai),
          ambilDowntimeUntukBaris(supabaseClient, machineKey, prodRows),
          ambilRepairUntukBaris(supabaseClient, machineKey, prodRows),
        ]);
        ngByRow = cocokkanNgKeBarisProduksi(ngRows, prodRows).byRow;
        dtByRow = cocokkanDowntimeKeBaris(prodRows, dtRows);
        rpByRow = cocokkanRepairKeBaris(prodRows, rpRows);
      }

      const prod = prodRows.map((r) => ({
        ...r,
        ngInlineQty: ngByRow[r.id] || 0,
        downtime_menit: Math.round(totalMenitDowntime(dtByRow[r.id])),
        repairPcs: Math.round(totalPcsRepair(rpByRow[r.id])),
        _tipe: "produksi",
      }));
      const nonProd = (nonProdRes.data || []).map((r) => ({ ...r, _tipe: "nonproduksi" }));
      let combined = [...prod, ...nonProd];
      if (this.stationConfig.mode === "variant" && this.tandemVariant) {
        const active = new Set(this.stationConfig.variants[this.tandemVariant]);
        combined = combined.filter((r) => active.has(r.stasiun));
      }
      combined.sort((a, b) => new Date(a.waktu_awal) - new Date(b.waktu_awal));

      const rows = combined.map((row) => ({
        "Kode": row._tipe === "produksi" ? (row.kode || "-") : "-",
        "Stasiun": row.stasiun || "-",
        "Waktu Awal": this.fmt(row.waktu_awal),
        "Waktu Akhir": this.fmt(row.waktu_akhir),
        "Part Number": this.detailRiwayat(row),
        "Qty": row._tipe === "produksi" ? (row.qty ?? "") : "",
        "MP": row._tipe === "produksi" ? (row.manpower ?? "") : "",
        "NG Inline": row._tipe === "produksi" ? (row.ngInlineQty ?? 0) : "",
        "Repair": row._tipe === "produksi" ? (row.repairPcs ? row.repairPcs : (row.repair ?? "")) : "",
        "Dandori (menit)": row._tipe === "produksi" ? (row.dandori_menit ?? 0) : "",
        "Downtime (menit)": row._tipe === "produksi" ? (row.downtime_menit ?? 0) : "",
        "Break (menit)": row._tipe === "produksi" ? (row.break_menit ?? 0) : "",
        "Routing": row._tipe === "produksi" && row.extra?.routing_type ? (row.extra.routing_type + (row.extra.routing_numbers ? " " + row.extra.routing_numbers.join(",") : "")) : "-",
      }));
      exportRowsToExcel(`Riwayat_Produksi_${machineKey}_${this.riwayatExportMonth}`, rows);
    },
    async exportDowntimeExcel() {
      const bounds = this.monthBoundsFromInput(this.downtimeExportMonth);
      if (!bounds) { alert("Pilih bulan dulu."); return; }
      const { data, error } = await supabaseClient.from("downtime_log").select("*").eq("mesin", machineKey)
        .gte("waktu_awal", bounds.start.toISOString()).lt("waktu_awal", bounds.end.toISOString())
        .order("waktu_awal", { ascending: true });
      if (error) { this.flash("Gagal ambil data downtime buat export: " + error.message, true); return; }
      const rows = (data || []).map((row) => ({
        "Stasiun": row.stasiun || "-",
        "Waktu Awal": this.fmt(row.waktu_awal),
        "Waktu Akhir": this.fmt(row.waktu_akhir),
        "Durasi (menit)": this.durasiMenitRaw(row.waktu_awal, row.waktu_akhir),
        "Kategori": row.kategori || "-",
        "PIC": row.pic || "-",
        "Waktu Tunggu": row.waktu_tunggu ?? "-",
        "Keterangan": row.ket || "-",
        "Problem Kategori": row.problem || "-",
        "Problem Detail": row.penyebab || "-",
        "Area": row.area || "-",
        "Countermeasure": row.countermeasure || "-",
        "Status": row.status || "-",
      }));
      exportRowsToExcel(`Downtime_${machineKey}_${this.downtimeExportMonth}`, rows);
    },
    async exportNgInlineExcel() {
      const bounds = this.monthBoundsFromInput(this.ngInlineExportMonth);
      if (!bounds) { alert("Pilih bulan dulu."); return; }
      const startStr = localDateStr(bounds.start);
      const endStr = localDateStr(new Date(bounds.end.getTime() - 86400000)); // tanggal terakhir bulan itu (inklusif)
      const { data, error } = await supabaseClient.from("ng_inline_log").select("*").eq("mesin", machineKey)
        .gte("tanggal", startStr).lte("tanggal", endStr)
        .order("tanggal", { ascending: true });
      if (error) { this.flash("Gagal ambil data NG Inline buat export: " + error.message, true); return; }
      const rows = (data || []).map((row) => ({
        "Tanggal": this.tanggalJamNg(row),
        "Type": row.type_ng || "-",
        "Model": row.model || "-",
        "PIC": row.pic || "-",
        "Part No": row.part_number || "-",
        "Area": row.area || "-",
        "NG Proses": row.ng_proses || "-",
        "Qty": row.qty ?? "",
        "Value (Rp)": row.value ?? "",
        "Kategori": row.ng_kategori || "-",
        "Reason": row.reason || "-",
      }));
      exportRowsToExcel(`NG_Inline_${machineKey}_${this.ngInlineExportMonth}`, rows);
    },
    async exportRepairExcel() {
      const bounds = this.monthBoundsFromInput(this.repairExportMonth);
      if (!bounds) { alert("Pilih bulan dulu."); return; }
      const startStr = localDateStr(bounds.start);
      const endStr = localDateStr(new Date(bounds.end.getTime() - 86400000));
      const { data, error } = await supabaseClient.from("repair_log").select("*").eq("mesin", machineKey)
        .gte("tanggal", startStr).lte("tanggal", endStr)
        .order("tanggal", { ascending: true });
      if (error) { this.flash("Gagal ambil data Repair buat export: " + error.message, true); return; }
      await this.muatRepairPic(data || []);
      const rows = (data || []).map((row) => ({
        "Tanggal": this.tanggalJamRepair(row),
        "PIC": this.repairPicNama(row),
        "Point": row.point_label || "-",
        "Model": this.repairPartNoModelMap[row.part_number] || "-",
        "Part No": row.part_number || "-",
        "Qty Repair Point": row.qty ?? "",
        "Qty Repair Part": row.qty_part ?? "",
        "Kategori Repair": row.kategori_repair || "-",
        "OK/NG": row.ok_ng || "-",
      }));
      exportRowsToExcel(`Repair_${machineKey}_${this.repairExportMonth}`, rows);
    },

    // ================= EDIT / HAPUS (riwayat, koreksi manual) =================
    editRiwayat(row) {
      if (row._tipe === "produksi") this.editProduction(row); else this.editNonProduksiRow(row);
    },
    // ================= PILIH BANYAK & HAPUS SEKALIGUS =================
    // Dipakai oleh SEMUA tabel riwayat di halaman mesin. Tiap tabel punya
    // "scope" sendiri supaya centangnya tidak tercampur antar tabel.
    //
    // Yang disimpan adalah OBJEK BARISNYA, bukan cuma id -- karena tabel
    // Riwayat isinya campuran produksi & non-produksi (dibedakan lewat
    // row._tipe), jadi waktu menghapus kita masih butuh tahu baris itu
    // aslinya dari tabel mana.
    bulkSel: {},     // bulkSel[scope] = { [id]: row }
    bulkBusy: false,
    BULK_CFG: {
      riwayat_hari: {
        tableOf: (row) => (row._tipe === "produksi" ? "production_log" : "dandori_log"),
        refresh: async (self) => { await Promise.all([self.fetchProduction(), self.fetchNonProduksi()]); self.refreshLoadedPerf(); },
      },
      riwayat_gabungan: {
        tableOf: (row) => (row._tipe === "produksi" ? "production_log" : "dandori_log"),
        refresh: async (self) => { await Promise.all([self.fetchProduction(), self.fetchNonProduksi()]); self.refreshLoadedPerf(); },
      },
      produksi_new: {
        tableOf: () => "production_log_new",
        refresh: async (self) => { await self.fetchProduksiNew(); },
      },
      downtime: {
        tableOf: () => "downtime_log",
        refresh: async (self) => { await Promise.all([self.fetchDowntime(), self.fetchProduction()]); self.refreshLoadedPerf(); },
      },
      ng_inline: {
        tableOf: () => "ng_inline_log",
        refresh: async (self) => { await self.fetchNgInline(); self.refreshLoadedPerf(); },
      },
      repair: {
        tableOf: () => "repair_log",
        refresh: async (self) => { await self.fetchRepairLog(); },
      },
    },
    bulkHas(scope, id) { return !!(this.bulkSel[scope] && this.bulkSel[scope][id]); },
    bulkCount(scope) { return this.bulkSel[scope] ? Object.keys(this.bulkSel[scope]).length : 0; },
    bulkToggle(scope, row) {
      if (!this.bulkSel[scope]) this.bulkSel[scope] = {};
      // objek diganti utuh, bukan diubah isinya -- biar Alpine ikut merender ulang
      const cur = { ...this.bulkSel[scope] };
      if (cur[row.id]) delete cur[row.id]; else cur[row.id] = row;
      this.bulkSel[scope] = cur;
    },
    // Baris yang masih antre sinkron (id "pending_...") tidak bisa dihapus
    // di server, jadi dilewati dari pilih-semua.
    bulkSelectable(rows) { return (rows || []).filter((r) => r && r.id && !String(r.id).startsWith("pending_")); },
    bulkAllChecked(scope, rows) {
      const list = this.bulkSelectable(rows);
      return list.length > 0 && list.every((r) => this.bulkHas(scope, r.id));
    },
    bulkToggleAll(scope, rows) {
      const list = this.bulkSelectable(rows);
      if (this.bulkAllChecked(scope, rows)) { this.bulkClear(scope); return; }
      const cur = {};
      list.forEach((r) => { cur[r.id] = r; });
      this.bulkSel[scope] = cur;
    },
    bulkClear(scope) { this.bulkSel[scope] = {}; },
    async bulkDelete(scope) {
      const cfg = this.BULK_CFG[scope];
      if (!cfg) return;
      const rows = Object.values(this.bulkSel[scope] || {});
      if (!rows.length) return;
      if (!confirm("Hapus " + rows.length + " baris terpilih?\n\nTindakan ini tidak bisa dibatalkan.")) return;

      // Dikelompokkan per tabel dulu, lalu dihapus sekali jalan per tabel
      // pakai .in("id", [...]) -- jauh lebih cepat daripada satu per satu.
      const perTabel = {};
      for (const row of rows) {
        if (String(row.id).startsWith("pending_")) continue;
        const t = cfg.tableOf(row);
        (perTabel[t] = perTabel[t] || []).push(row.id);
      }
      this.bulkBusy = true;
      try {
        let total = 0;
        for (const [tabel, ids] of Object.entries(perTabel)) {
          const { error } = await supabaseClient.from(tabel).delete().in("id", ids);
          if (error) { this.flash("Gagal menghapus dari " + tabel + ": " + error.message, true); return; }
          total += ids.length;
        }
        this.bulkClear(scope);
        this.flash(total + " baris dihapus.");
        if (cfg.refresh) await cfg.refresh(this);
      } finally {
        this.bulkBusy = false;
      }
    },

    deleteRiwayat(row) {
      if (row._tipe === "produksi") this.deleteProduction(row.id); else this.deleteNonProduksiRow(row.id);
    },
    editProduction(row) { this.pjBuka(row, "production_log"); },
    async saveEditProduction(stationId) {
      const line = this.lines[stationId];
      const f = line.editForm;
      const extra = {};
      this.extraFields.forEach((field) => { extra[field.key] = f[field.key] === "" ? null : f[field.key]; });
      if (this.routingMax > 0) { extra.routing_type = line.routingType; extra.routing_numbers = line.routingNumbers; }
      const payload = {
        waktu_awal: new Date(f.waktu_awal).toISOString(), waktu_akhir: new Date(f.waktu_akhir).toISOString(),
        part_number: f.part_number || null, qty: f.qty === "" ? null : Number(f.qty),
        manpower: f.manpower === "" ? null : Number(f.manpower),
        ng: f.ng === "" ? null : Number(f.ng),
        repair: f.repair === "" ? null : Number(f.repair),
        dandori_menit: f.dandori_menit === "" ? null : Number(f.dandori_menit),
        break_menit: f.break_menit === "" ? null : Number(f.break_menit),
        extra: extra,
      };
      const { error } = await supabaseClient.from("production_log").update(payload).eq("id", line.editingId);
      if (error) { this.flash("Gagal simpan (butuh koneksi): " + error.message, true); return; }
      this.flash("Data produksi diperbarui.");
      this.lines[stationId] = this.freshLine();
      await this.fetchProduction();
      this.refreshLoadedPerf();
    },
    async deleteProduction(id) {
      if (String(id).startsWith("pending_")) { this.flash("Masih menunggu sinkron.", true); return; }
      if (!confirm("Hapus baris produksi ini?")) return;
      const { error } = await supabaseClient.from("production_log").delete().eq("id", id);
      if (error) { this.flash("Gagal menghapus: " + error.message, true); return; }
      this.flash("Data produksi dihapus.");
      await this.fetchProduction();
      this.refreshLoadedPerf();
    },
    editNonProduksiRow(row) {
      this.editingNonProduksiId = row.id;
      this.nonProduksiEditForm = {
        waktu_awal: toLocalInput(row.waktu_awal), waktu_akhir: toLocalInput(row.waktu_akhir),
        nama: row.part_ke || row.keterangan || "",
      };
    },
    cancelEditNonProduksi() { this.editingNonProduksiId = null; this.nonProduksiEditForm = {}; },
    async saveNonProduksiEdit() {
      const f = this.nonProduksiEditForm;
      const payload = {
        waktu_awal: new Date(f.waktu_awal).toISOString(), waktu_akhir: new Date(f.waktu_akhir).toISOString(),
        part_ke: f.nama, keterangan: f.nama,
      };
      const { error } = await supabaseClient.from("dandori_log").update(payload).eq("id", this.editingNonProduksiId);
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      this.flash("Data non-produksi diperbarui.");
      this.cancelEditNonProduksi();
      await this.fetchNonProduksi();
    },
    async deleteNonProduksiRow(id) {
      if (String(id).startsWith("pending_")) { this.flash("Masih menunggu sinkron.", true); return; }
      if (!confirm("Hapus catatan non-produksi ini?")) return;
      const { error } = await supabaseClient.from("dandori_log").delete().eq("id", id);
      if (error) { this.flash("Gagal menghapus: " + error.message, true); return; }
      this.flash("Data non-produksi dihapus.");
      await this.fetchNonProduksi();
    },

    // ================= DOWNTIME (tanggal & jam diisi sendiri) =================
    // Dulu pakai stopwatch: tekan Mulai -> jam berjalan -> tekan Selesai.
    // Sekarang tanggal dan jam diketik sendiri oleh operator, jadi downtime
    // yang baru teringat belakangan pun tetap bisa dicatat dengan jam yang
    // benar, bukan jam saat formnya dibuka.
    dtState: "idle", dtStart: null, dtEnd: null,
    dtTgl: "", dtJamA: "", dtJamZ: "",
    // Terisi kalau form dibuka dari kolom Downtime di Input Produksi Per Jam.
    // Isinya batas blok baris itu; pilihan jam dipangkas supaya tidak bisa
    // keluar dari bloknya.  {label, part, minIso, maxIso}
    dtBatas: null,

    dtFormKosong() {
      return { kategori: "", problem: "", penyebab: "", countermeasure: "", stasiun: "",
               pic: "", waktu_tunggu: "", ket: "", area: "", status: "" };
    },
    startDowntime() {
      this.editingDowntimeId = null;
      this.andonSumber = null;
      this.dtBatas = null;
      this.dtState = "stopped";
      this.dtTgl = hariProduksiStr(new Date());   // hari produksi berjalan (07:00-07:00)
      this.dtJamA = ""; this.dtJamZ = "";
      this.dtStart = null; this.dtEnd = null;
      this.dtForm = this.dtFormKosong();
    },
    cancelDowntime() {
      this.dtState = "idle"; this.dtStart = null; this.dtEnd = null;
      this.dtTgl = ""; this.dtJamA = ""; this.dtJamZ = ""; this.dtBatas = null;
      this.editingDowntimeId = null; this.dtForm = {}; this.andonSumber = null;
    },

    // Rangkai tanggal + jam jadi waktu lengkap. Kalau jam selesai lebih kecil
    // atau sama dengan jam mulai, berarti lewat tengah malam (sering di
    // Shift 2) -> tanggal selesainya maju satu hari.
    dtSusunWaktu() {
      if (!this.dtTgl || !this.dtJamA || !this.dtJamZ) { this.dtStart = null; this.dtEnd = null; return; }
      const [y, m, d] = this.dtTgl.split("-").map(Number);
      const [ha, ma] = this.dtJamA.split(":").map(Number);
      const [hz, mz] = this.dtJamZ.split(":").map(Number);
      const a = new Date(y, m - 1, d, ha, ma, 0, 0);
      const z = new Date(y, m - 1, d, hz, mz, 0, 0);
      if (z <= a) z.setDate(z.getDate() + 1);
      this.dtStart = a.toISOString();
      this.dtEnd = z.toISOString();
    },
    dtDalamBatas() {
      const b = this.dtBatas;
      if (!b || !this.dtStart || !this.dtEnd) return true;
      return new Date(this.dtStart) >= new Date(b.minIso) && new Date(this.dtEnd) <= new Date(b.maxIso);
    },
    // Pilihan jam yang boleh dipilih. Tanpa batas blok -> 00..23 seperti biasa.
    dtJamOpsi() {
      const b = this.dtBatas;
      if (!b) return this.jamOpsi;
      const a = new Date(b.minIso), z = new Date(b.maxIso), ada = {};
      for (const t = new Date(a); t <= z; t.setMinutes(t.getMinutes() + 1)) {
        ada[String(t.getHours()).padStart(2, "0")] = 1;
      }
      return this.jamOpsi.filter((h) => ada[h]);
    },
    // Pilihan menit, dipangkas di jam pertama & jam terakhir blok.
    dtMenitOpsi(which) {
      const b = this.dtBatas;
      if (!b) return this.menitOpsi;
      const jam = which === "start" ? this.dtJamA : this.dtJamZ;
      if (!jam) return this.menitOpsi;
      const a = new Date(b.minIso), z = new Date(b.maxIso), h = Number(jam.slice(0, 2));
      return this.menitOpsi.filter((m) => {
        const t = new Date(a); t.setHours(h, Number(m), 0, 0);
        if (t < a) t.setDate(t.getDate() + 1);   // blok yang melewati tengah malam
        return t >= a && t <= z;
      });
    },

    // ================= ANDON -> DOWNTIME =================
    // Panggilan Andon yang sudah Selesai (24 jam terakhir) tapi belum dibuat
    // jadi data downtime. Operator tinggal tekan "Buat downtime" -> form
    // Downtime terisi jam mulai/selesai, PIC (= tim) & countermeasure.
    andonSelesai: [], andonSumber: null,
    async fetchAndonSelesai() {
      try {
        const sejak = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
        const { data, error } = await supabaseClient.from("andon_call").select("*")
          .eq("mesin", machineKey).eq("status", "selesai").is("downtime_id", null).eq("downtime_skip", false)
          .gte("dipanggil_at", sejak).order("dipanggil_at", { ascending: false }).limit(10);
        this.andonSelesai = error ? [] : (data || []);
      } catch (e) { this.andonSelesai = []; }
    },
    pakaiAndon(c) {
      this.editingDowntimeId = null;
      this.dtState = "stopped";
      // Waktu tunggu  = panggil supporting -> start perbaikan
      // Total losstime = start perbaikan    -> selesai
      const w = this.andonWaktu(c);
      this.dtBatas = null;
      this.dtStart = w.mulai;
      this.dtEnd = w.selesai;
      // Jam dari panggilan Andon tetap diisikan otomatis, tapi sekarang
      // boleh diubah kalau operator merasa jamnya kurang pas.
      const wa = new Date(w.mulai), wz = new Date(w.selesai);
      this.dtTgl = localDateStr(wa);
      this.dtJamA = localTimeStr(wa);
      this.dtJamZ = localTimeStr(wz);
      this.dtForm = {
        kategori: "", problem: "", penyebab: "", countermeasure: c.catatan || "", stasiun: "",
        pic: this.picOptions.includes(c.tim) ? c.tim : "", waktu_tunggu: w.tunggu,
        ket: "", area: "", status: "",
      };
      // Problem Andon dipilih dari Problem Kategori tim -> langsung terisi di form downtime
      if (c.keterangan && this.problemsForPic(this.dtForm.pic).some((p) => p.value === c.keterangan)) {
        this.dtForm.problem = c.keterangan;
      }
      this.andonSumber = c;
      this.flash("Form Downtime terisi dari panggilan Andon " + c.tim + ". Lengkapi Kategori, Problem, Area & Status, lalu Simpan.");
      this.$nextTick(() => { const f = document.querySelector("form[x-show*='dtState']"); if (f) f.scrollIntoView({ behavior: "smooth", block: "start" }); });
    },
    async abaikanAndon(c) {
      if (!confirm("Panggilan Andon " + c.tim + " (" + new Date(c.dipanggil_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) + ") tidak perlu dijadikan downtime?")) return;
      const { error } = await supabaseClient.rpc("andon_link_downtime", { p_id: c.id, p_downtime_id: null });
      if (error) { this.flash("Gagal: " + error.message, true); return; }
      await this.fetchAndonSelesai();
    },
    andonWaktu(c) {
      // mulai perbaikan: mulai_at; data lama (sebelum ada tombol Start) pakai jam diterima / dipanggil
      const mulai = c.mulai_at || c.ditangani_at || c.dipanggil_at;
      const selesai = c.selesai_at || new Date().toISOString();
      const menit = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 6000) / 10);
      return { mulai, selesai, tunggu: menit(c.dipanggil_at, mulai), downtime: menit(mulai, selesai) };
    },
    andonJamStr(iso) { return iso ? new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) : "-"; },
    // Tidak ada lagi tombol Selesai; disimpan sebagai jaring pengaman kalau
    // masih ada tombol lama yang memanggilnya.
    stopDowntime() { this.dtState = "stopped"; },
    async submitDowntime() {
      const f = this.dtForm;
      if (!this.dtTgl || !this.dtJamA || !this.dtJamZ) {
        this.flash("Tanggal, Jam Mulai dan Jam Selesai wajib diisi.", true);
        return;
      }
      this.dtSusunWaktu();
      if (!this.dtDalamBatas()) {
        this.flash("Jam downtime harus berada di dalam blok " + this.dtBatas.label + " pada baris produksi itu.", true);
        return;
      }
      const required = [
        ["kategori", "Kategori"], ["pic", "PIC"], ["problem", "Problem Kategori"],
        ["penyebab", "Problem Detail"], ["area", "Area"],
        ["countermeasure", "Countermeasure"], ["status", "Status"],
      ];
      const missing = required.filter(([key]) => !f[key] || String(f[key]).trim() === "");
      if (missing.length > 0) {
        this.flash("Wajib diisi: " + missing.map(([, label]) => label).join(", "), true);
        return;
      }
      // Pencocokan & link ke Input Produksi (baru atau lama) sepenuhnya
      // ditangani trigger database (link_and_validate_downtime) -- biar
      // satu sumber kebenaran, JS tidak perlu ngecek dobel.
      const payload = {
        mesin: machineKey, waktu_awal: this.dtStart, waktu_akhir: this.dtEnd,
        stasiun: f.stasiun || null, kategori: f.kategori || null, problem: f.problem || null,
        penyebab: f.penyebab || null, countermeasure: f.countermeasure || null,
        pic: f.pic || null, waktu_tunggu: f.waktu_tunggu === "" ? null : Number(f.waktu_tunggu),
        ket: f.ket || null, area: f.area || null, status: f.status || null,
      };
      // CATATAN: dulu di sini ada "belajar otomatis" -- apa pun isi Problem
      // Kategori, Problem Detail, dan Area didaftarkan sendiri jadi master
      // baru tiap kali Simpan. Itu masuk akal waktu ketiganya masih kolom
      // ketik bebas, tapi sekarang ketiganya sudah dropdown yang isinya
      // diatur di Master Data. Akibatnya fitur itu cuma menambah sampah:
      // tiap kalimat kejadian yang pernah diketik leader jadi entri master
      // permanen (mis. "Alarm 33 saat after proses"), sampai satu kategori
      // bisa punya puluhan detail padahal yang disepakati cuma dua. Lebih
      // buruk lagi, mengedit baris downtime LAMA akan mendaftarkan ulang
      // teks lamanya. Jadi belajar-otomatis dimatikan; master hanya berubah
      // lewat halaman Master Data.
      if (this.editingDowntimeId) {
        const { error } = await supabaseClient.from("downtime_log").update(payload).eq("id", this.editingDowntimeId);
        if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
        this.flash("Data downtime diperbarui, ter-link ke produksi otomatis. Cek lagi Qty di Input Produksi terkait, siapa tahu perlu disesuaikan.");
      } else {
        payload.created_by = this.session.user.id;
        payload.client_ref = genClientRef();
        let error = null;
        try {
          if (!navigator.onLine) throw new Error("offline");
          let ins;
          ({ data: ins, error } = await insertIdempotent("downtime_log", payload));
          // Downtime dibuat dari panggilan Andon -> tandai supaya tidak muncul lagi
          if (!error && this.andonSumber && ins && ins.id) {
            try { await supabaseClient.rpc("andon_link_downtime", { p_id: this.andonSumber.id, p_downtime_id: ins.id }); } catch (e) {}
          }
        } catch (err) {
          error = err;
        }
        if (error && isNetworkError(error)) {
          // Sinyal putus -> antrekan di HP, disinkron otomatis nanti.
          enqueueOffline("downtime_log", payload);
          this.refreshPendingCount();
          this.cancelDowntime();
          this.flash("Tidak ada jaringan — downtime disimpan di HP, disinkron otomatis nanti.");
          return;
        }
        if (error) {
          const jam = (iso) => (iso ? new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
          console.error("Gagal menyimpan downtime:", error, payload);
          this.flash("Gagal menyimpan downtime (" + jam(payload.waktu_awal) + " s/d " + jam(payload.waktu_akhir) + "): "
            + (error.message || error.hint || error.details || error), true);
          return;
        }
        this.flash("Data downtime tersimpan, ter-link ke produksi otomatis. Cek lagi Qty di Input Produksi terkait, siapa tahu perlu disesuaikan.");
      }
      // dtBatas dibersihkan oleh cancelDowntime, jadi ditandai dulu.
      const dariProduksi = !!this.dtBatas;
      this.cancelDowntime();
      await Promise.all([this.fetchDowntime(), this.fetchProduction(), this.fetchProduksiNew()]);
      this.refreshLoadedPerf();
      // Kalau tadi dibuka dari kolom Downtime di Input Produksi Per Jam,
      // balik ke sana dan muat ulang barisnya supaya menit downtime-nya
      // (yang disambungkan trigger di database) langsung kelihatan.
      if (dariProduksi) {
        this.tab = "produksi";
        if (!this.pjDirty && !this.pjEdit) this.pjMuat();
      }
    },
    editDowntime(row) {
      this.editingDowntimeId = row.id;
      this.dtState = "stopped";
      this.dtBatas = null;
      this.dtStart = row.waktu_awal; this.dtEnd = row.waktu_akhir;
      const ra = new Date(row.waktu_awal), rz = new Date(row.waktu_akhir);
      this.dtTgl = localDateStr(ra);
      this.dtJamA = localTimeStr(ra);
      this.dtJamZ = localTimeStr(rz);
      this.dtForm = {
        kategori: row.kategori || "", problem: row.problem || "", penyebab: row.penyebab || "",
        countermeasure: row.countermeasure || "", stasiun: row.stasiun || "",
        pic: row.pic || "", waktu_tunggu: row.waktu_tunggu ?? "", ket: row.ket || "",
        area: row.area || "", status: row.status || "",
      };
      this.tab = "downtime";
    },
    // Dipanggil pemilih jam di form Downtime. Nilainya disimpan apa adanya
    // (HH:MM), waktu lengkapnya dirangkai ulang dari tanggal + jam.
    updateDtTime(which, value) {
      if (!value) return;
      if (which === "start") this.dtJamA = value; else this.dtJamZ = value;
      this.dtSusunWaktu();
    },
    async deleteDowntime(id) {
      if (!confirm("Hapus data downtime ini?")) return;
      const { error } = await supabaseClient.from("downtime_log").delete().eq("id", id);
      if (error) { this.flash("Gagal menghapus: " + error.message, true); return; }
      this.flash("Data downtime dihapus.");
      await Promise.all([this.fetchDowntime(), this.fetchProduction()]);
      this.refreshLoadedPerf();
    },

    // ================= PLANNING PRODUKSI =================
    newPlanning: { part_number: "", qty_rencana: "", jam_mulai: "", jam_selesai: "", stasiun: "" },
    async addPlanning() {
      const f = this.newPlanning;
      if (!f.part_number || !f.jam_mulai || !f.jam_selesai) { this.flash("Part Number, jam mulai & selesai wajib diisi.", true); return; }
      const payload = {
        mesin: machineKey, stasiun: f.stasiun || null, part_number: f.part_number,
        qty_rencana: f.qty_rencana === "" ? null : Number(f.qty_rencana),
        jam_rencana_mulai: new Date(f.jam_mulai).toISOString(), jam_rencana_selesai: new Date(f.jam_selesai).toISOString(),
        created_by: this.session.user.id,
      };
      const { error } = await supabaseClient.from("production_planning").insert(payload);
      if (error) { this.flash("Gagal tambah planning: " + error.message, true); return; }
      this.flash("Planning ditambahkan.");
      this.newPlanning = { part_number: "", qty_rencana: "", jam_mulai: "", jam_selesai: "", stasiun: "" };
      await this.fetchPlanning();
    },
    async deletePlanning(id) {
      if (!confirm("Hapus rencana ini?")) return;
      const { error } = await supabaseClient.from("production_planning").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      await this.fetchPlanning();
    },
    planningForStation(stationId) {
      const want = this.dbStasiun(stationId);
      return this.planningRows.filter((r) => (r.stasiun || null) === want);
    },

    // ================= MASTER DATA =================
    async fetchPartNumbers() {
      const { data, error } = await supabaseClient.from("part_numbers").select("id, value, next_processes, std_mp, std_ct, harga_pcs, alias_values, target_peff").eq("mesin", machineKey).order("value");
      if (error) { this.flash("Gagal memuat Part Number: " + error.message, true); return; }
      this.partNumberList = data.map((r) => ({
        ...r, editing: false, draft: r.value,
        draftStdMp: r.std_mp ?? "", draftStdCt: r.std_ct ?? "", draftHargaPcs: r.harga_pcs ?? "",
        draftTargetPeff: r.target_peff ?? "",
        draftAliasText: (r.alias_values || []).join(", "),
        draftNextProcesses: (r.next_processes || []).map((p) => ({ ...p, _key: Math.random().toString(36).slice(2) })),
      }));
    },
    async fetchProblems() {
      // Shared untuk semua line (E-02..E-07) -- TIDAK difilter per mesin lagi.
      const { data, error } = await supabaseClient.from("downtime_problems").select("id, pic, value").order("pic").order("value");
      if (error) { this.flash("Gagal memuat Problem: " + error.message, true); return; }
      this.problemList = data.map((r) => ({ ...r, editing: false, draft: r.value }));
    },
    async fetchCauses() {
      // Shared untuk semua line -- TIDAK difilter per mesin lagi.
      const { data, error } = await supabaseClient.from("downtime_causes").select("id, problem_id, value").order("value");
      if (error) { this.flash("Gagal memuat Problem Detail: " + error.message, true); return; }
      this.causeList = data.map((r) => ({ ...r, editing: false, draft: r.value }));
    },
    async fetchAreas() {
      // Shared untuk semua line -- TIDAK difilter per mesin lagi.
      const { data, error } = await supabaseClient.from("downtime_areas").select("id, value").order("value");
      if (error) { this.flash("Gagal memuat Area: " + error.message, true); return; }
      this.areaList = data.map((r) => ({ ...r, editing: false, draft: r.value }));
    },
    // ---- Cascading PIC -> Problem Kategori -> Problem Detail ----
    problemsForPic(pic) {
      if (!pic) return this.problemList;
      return this.problemList.filter((p) => p.pic === pic);
    },
    causesForProblemValue(problemValue) {
      const sel = this.problemList.find((p) => p.value === problemValue);
      if (!sel) return [];
      return this.causeList.filter((c) => c.problem_id === sel.id);
    },
    causeKategoriLabel(item) {
      const p = this.problemList.find((x) => x.id === item.problem_id);
      return p ? "[" + p.value + "] " : "[belum ada kategori] ";
    },
    async learnPartNumber(value) {
      if (!value || this.partNumberList.some((r) => r.value.toLowerCase() === value.toLowerCase())) return;
      const { data, error } = await supabaseClient.from("part_numbers").insert({ mesin: machineKey, value }).select().single();
      if (!error && data) this.partNumberList.push({ ...data, editing: false, draft: data.value, draftStdMp: "", draftStdCt: "", draftNextProcesses: [] });
    },
    async learnProblem(value, pic) {
      if (!value || this.problemList.some((r) => r.value.toLowerCase() === value.toLowerCase())) return;
      const { data, error } = await supabaseClient.from("downtime_problems").insert({ pic: pic || null, value }).select().single();
      if (!error && data) this.problemList.push({ ...data, editing: false, draft: data.value });
    },
    async learnCause(value, problemId) {
      if (!value || this.causeList.some((r) => r.value.toLowerCase() === value.toLowerCase())) return;
      const { data, error } = await supabaseClient.from("downtime_causes").insert({ problem_id: problemId || null, value }).select().single();
      if (!error && data) this.causeList.push({ ...data, editing: false, draft: data.value });
    },
    async learnArea(value) {
      if (!value || this.areaList.some((r) => r.value.toLowerCase() === value.toLowerCase())) return;
      const { data, error } = await supabaseClient.from("downtime_areas").insert({ value }).select().single();
      if (!error && data) this.areaList.push({ ...data, editing: false, draft: data.value });
    },
    async addMasterPartNumber() {
      const v = (this.newPartNumberValue || "").trim(); if (!v) return;
      const { data, error } = await supabaseClient.from("part_numbers").insert({ mesin: machineKey, value: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.partNumberList.push({ ...data, editing: false, draft: data.value, draftStdMp: "", draftStdCt: "", draftNextProcesses: [] });
      this.partNumberList.sort((a, b) => a.value.localeCompare(b.value));
      this.newPartNumberValue = ""; this.flash("Part number ditambahkan.");
    },
    startEditPartNumber(item) {
      item.draft = item.value;
      item.draftStdMp = item.std_mp ?? "";
      item.draftStdCt = item.std_ct ?? "";
      item.draftHargaPcs = item.harga_pcs ?? "";
      item.draftTargetPeff = item.target_peff ?? "";
      item.draftAliasText = (item.alias_values || []).join(", ");
      item.draftNextProcesses = (item.next_processes || []).map((p) => ({ ...p, _key: Math.random().toString(36).slice(2) }));
      item.draftNextProcesses.forEach((p) => { if (p.line) this.ensurePartNumbersForLine(p.line); });
      item.editing = true;
    },
    cancelEditPartNumber(item) { item.draft = item.value; item.editing = false; },
    addNextProcessRow(item) { item.draftNextProcesses.push({ line: "", part_number: "", _key: Math.random().toString(36).slice(2) }); },
    removeNextProcessRow(item, key) { item.draftNextProcesses = item.draftNextProcesses.filter((p) => p._key !== key); },
    spmFromCt(ct) {
      const n = Number(ct);
      if (!n || n <= 0) return "-";
      return (1 / n).toFixed(2);
    },
    async saveMasterPartNumber(item) {
      const v = (item.draft || "").trim(); if (!v) { this.flash("Tidak boleh kosong.", true); return; }
      const clean = item.draftNextProcesses.filter((p) => p.line && p.part_number).map((p) => ({ line: p.line, part_number: p.part_number }));
      const aliasClean = (item.draftAliasText || "").split(",").map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== v.toLowerCase());
      const payload = {
        value: v, next_processes: clean,
        std_mp: item.draftStdMp === "" ? null : Number(item.draftStdMp),
        std_ct: item.draftStdCt === "" ? null : Number(item.draftStdCt),
        harga_pcs: item.draftHargaPcs === "" ? null : Number(item.draftHargaPcs),
        target_peff: item.draftTargetPeff === "" ? null : Number(item.draftTargetPeff),
        alias_values: aliasClean,
      };
      const { data, error } = await supabaseClient.from("part_numbers").update(payload).eq("id", item.id).select();
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      if (!data || data.length === 0) { this.flash("Gagal simpan — cek izin akses.", true); return; }
      item.value = v; item.next_processes = clean;
      item.std_mp = payload.std_mp; item.std_ct = payload.std_ct; item.harga_pcs = payload.harga_pcs;
      item.target_peff = payload.target_peff;
      item.alias_values = aliasClean;
      item.editing = false;
      this.flash("Part number diperbarui.");
    },
    async deleteMasterPartNumber(id) {
      if (!confirm("Hapus part number ini?")) return;
      const { error } = await supabaseClient.from("part_numbers").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.partNumberList = this.partNumberList.filter((r) => r.id !== id);
    },
    async ensurePartNumbersForLine(lineKey) {
      if (!lineKey || this.partNumbersByLine[lineKey]) return;
      const { data, error } = await supabaseClient.from("part_numbers").select("value").eq("mesin", lineKey).order("value");
      if (!error && data) this.partNumbersByLine[lineKey] = data.map((r) => r.value);
    },
    machineLabel(key) { return this.machineOptions.find((m) => m.key === key)?.label || key; },

    async addMasterProblem() {
      const v = (this.newProblemValue || "").trim(); if (!v) return;
      if (!this.newProblemPic) { this.flash("Pilih PIC dulu untuk kategori baru ini.", true); return; }
      const { data, error } = await supabaseClient.from("downtime_problems").insert({ pic: this.newProblemPic, value: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.problemList.push({ ...data, editing: false, draft: data.value });
      this.problemList.sort((a, b) => (a.pic || "").localeCompare(b.pic || "") || a.value.localeCompare(b.value));
      this.newProblemValue = ""; this.flash("Problem ditambahkan.");
    },
    startEditProblem(item) { item.draft = item.value; item.editing = true; },
    cancelEditProblem(item) { item.draft = item.value; item.editing = false; },
    async saveMasterProblem(item) {
      const v = (item.draft || "").trim(); if (!v) { this.flash("Tidak boleh kosong.", true); return; }
      const { data, error } = await supabaseClient.from("downtime_problems").update({ value: v }).eq("id", item.id).select();
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      if (!data || data.length === 0) { this.flash("Gagal simpan — cek izin akses.", true); return; }
      item.value = v; item.editing = false;
    },
    async deleteMasterProblem(id) {
      if (!confirm("Hapus problem ini?")) return;
      const { error } = await supabaseClient.from("downtime_problems").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.problemList = this.problemList.filter((r) => r.id !== id);
    },

    async addMasterCause() {
      const v = (this.newCauseValue || "").trim(); if (!v) return;
      if (!this.newCauseProblemId) { this.flash("Pilih Problem Kategori dulu untuk detail baru ini.", true); return; }
      const { data, error } = await supabaseClient.from("downtime_causes").insert({ problem_id: this.newCauseProblemId, value: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.causeList.push({ ...data, editing: false, draft: data.value });
      this.causeList.sort((a, b) => a.value.localeCompare(b.value));
      this.newCauseValue = ""; this.flash("Problem Detail ditambahkan.");
    },
    startEditCause(item) { item.draft = item.value; item.editing = true; },
    cancelEditCause(item) { item.draft = item.value; item.editing = false; },
    async saveMasterCause(item) {
      const v = (item.draft || "").trim(); if (!v) { this.flash("Tidak boleh kosong.", true); return; }
      const { data, error } = await supabaseClient.from("downtime_causes").update({ value: v }).eq("id", item.id).select();
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      if (!data || data.length === 0) { this.flash("Gagal simpan — cek izin akses.", true); return; }
      item.value = v; item.editing = false;
    },
    async deleteMasterCause(id) {
      if (!confirm("Hapus problem detail ini?")) return;
      const { error } = await supabaseClient.from("downtime_causes").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.causeList = this.causeList.filter((r) => r.id !== id);
    },

    async addMasterArea() {
      const v = (this.newAreaValue || "").trim(); if (!v) return;
      const { data, error } = await supabaseClient.from("downtime_areas").insert({ value: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.areaList.push({ ...data, editing: false, draft: data.value });
      this.areaList.sort((a, b) => a.value.localeCompare(b.value));
      this.newAreaValue = ""; this.flash("Area ditambahkan.");
    },
    startEditArea(item) { item.draft = item.value; item.editing = true; },
    cancelEditArea(item) { item.draft = item.value; item.editing = false; },
    async saveMasterArea(item) {
      const v = (item.draft || "").trim(); if (!v) { this.flash("Tidak boleh kosong.", true); return; }
      const { data, error } = await supabaseClient.from("downtime_areas").update({ value: v }).eq("id", item.id).select();
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      if (!data || data.length === 0) { this.flash("Gagal simpan — cek izin akses.", true); return; }
      item.value = v; item.editing = false;
    },
    async deleteMasterArea(id) {
      if (!confirm("Hapus area ini?")) return;
      const { error } = await supabaseClient.from("downtime_areas").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.areaList = this.areaList.filter((r) => r.id !== id);
    },

    // ---- Master Data: Area & Harga NG Inline (per line) ----
    // Ini yang dipakai ngValue() buat hitung otomatis value = qty x harga
    // saat operator input NG Inline lewat Area dropdown. Ditaruh di sini
    // (Master Data) supaya admin bisa cek/koreksi harga sendiri tanpa
    // buka Supabase Table Editor.
    async fetchNgAreaMaster() {
      const { data, error } = await supabaseClient.from("ng_model_areas").select("id, model, area, ng_proses, harga").eq("mesin", machineKey).order("model").order("area");
      if (error) { this.flash("Gagal memuat Area & Harga NG Inline: " + error.message, true); return; }
      this.ngAreaMasterList = data.map((r) => ({ ...r, editing: false, draftModel: r.model, draftArea: r.area, draftProses: r.ng_proses, draftHarga: r.harga ?? 0 }));
    },
    async addMasterNgArea() {
      const model = (this.newNgAreaModel || "").trim();
      const area = (this.newNgAreaValue || "").trim();
      const proses = (this.newNgAreaProses || "").trim();
      const harga = Number(this.newNgAreaHarga) || 0;
      if (!model || !area) { this.flash("Model dan Area wajib diisi.", true); return; }
      const { data, error } = await supabaseClient.from("ng_model_areas").insert({ mesin: machineKey, model, area, ng_proses: proses, harga }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.ngAreaMasterList.push({ ...data, editing: false, draftModel: data.model, draftArea: data.area, draftProses: data.ng_proses, draftHarga: data.harga ?? 0 });
      this.ngAreaMasterList.sort((a, b) => a.model.localeCompare(b.model) || a.area.localeCompare(b.area));
      this.newNgAreaModel = ""; this.newNgAreaValue = ""; this.newNgAreaProses = ""; this.newNgAreaHarga = "";
      this.flash("Area NG Inline ditambahkan.");
    },
    startEditNgArea(item) {
      item.draftModel = item.model; item.draftArea = item.area; item.draftProses = item.ng_proses; item.draftHarga = item.harga ?? 0;
      item.editing = true;
    },
    cancelEditNgArea(item) { item.editing = false; },
    async saveMasterNgArea(item) {
      const model = (item.draftModel || "").trim();
      const area = (item.draftArea || "").trim();
      if (!model || !area) { this.flash("Model dan Area wajib diisi.", true); return; }
      const payload = { model, area, ng_proses: (item.draftProses || "").trim(), harga: Number(item.draftHarga) || 0 };
      const { data, error } = await supabaseClient.from("ng_model_areas").update(payload).eq("id", item.id).select();
      if (error) { this.flash("Gagal simpan: " + error.message, true); return; }
      if (!data || data.length === 0) { this.flash("Gagal simpan — cek izin akses.", true); return; }
      item.model = payload.model; item.area = payload.area; item.ng_proses = payload.ng_proses; item.harga = payload.harga;
      item.editing = false;
      this.flash("Harga NG Inline diperbarui.");
    },
    async deleteMasterNgArea(id) {
      if (!confirm("Hapus Area NG Inline ini? Data lama yang sudah kepakai Area ini tidak ikut terhapus.")) return;
      const { error } = await supabaseClient.from("ng_model_areas").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.ngAreaMasterList = this.ngAreaMasterList.filter((r) => r.id !== id);
    },

    async addMasterNonProduksiType() {
      const v = (this.newNonProduksiTypeValue || "").trim(); if (!v) return;
      const { data, error } = await supabaseClient.from("nonproduksi_types").insert({ mesin: machineKey, nama: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.nonProduksiTypeList.push(data);
      this.nonProduksiTypeList.sort((a, b) => a.nama.localeCompare(b.nama));
      this.newNonProduksiTypeValue = ""; this.flash("Jenis non-produksi ditambahkan.");
    },
    async deleteMasterNonProduksiType(id) {
      if (!confirm("Hapus jenis ini?")) return;
      const { error } = await supabaseClient.from("nonproduksi_types").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.nonProduksiTypeList = this.nonProduksiTypeList.filter((r) => r.id !== id);
    },

    // ================= persist state (localStorage) supaya tahan pindah halaman =================
    restoreLocalState() {
      try {
        const raw = localStorage.getItem("linestate_v3_" + machineKey);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (saved.tandemVariant) { this.tandemVariant = saved.tandemVariant; this.ensureLines(); }
        Object.entries(saved.lines || {}).forEach(([id, l]) => {
          if (!l || l.state === "idle") return;
          if (!this.lines[id]) this.lines[id] = this.freshLine();
          Object.assign(this.lines[id], l);
        });
      } catch {}
    },
    watchAndAutosave() {
      const persist = () => {
        const state = { tandemVariant: this.tandemVariant, lines: {} };
        Object.entries(this.lines).forEach(([id, l]) => { if (l.state !== "edit") state.lines[id] = l; });
        try { localStorage.setItem("linestate_v3_" + machineKey, JSON.stringify(state)); } catch {}
      };
      this.$watch("lines", persist);
      this.$watch("tandemVariant", persist);
    },

    // ================= NG INLINE (cascading) =================
    async fetchNgModelsForLine() {
      const { data, error } = await supabaseClient.from("ng_line_models").select("id, model").eq("mesin", machineKey).order("model");
      if (error) { this.flash("Gagal memuat Model NG Inline: " + error.message, true); return; }
      this.ngModelList = data;
    },
    async fetchNgInline() {
      const { data, error } = await supabaseClient
        .from("ng_inline_log").select("*")
        .eq("mesin", machineKey).order("tanggal", { ascending: false }).order("created_at", { ascending: false });
      if (error) { this.flash("Gagal memuat NG Inline: " + error.message, true); return; }
      this.ngInlineRows = data;
    },
    // =========================================================
    // INPUT PRODUKSI BARU — form ringkas (waktu awal/akhir + qty +
    // break/dandori/problem/repair), sisanya dihitung otomatis.
    // Tabel terpisah (production_log_new) dari tab "Input Produksi OLD".
    // =========================================================
    freshProduksiNewForm() {
      return {
        waktu_awal: "", waktu_akhir: "", part_number: "", qty: "",
        break_menit: "", dandori_menit: "", waktu_problem_menit: "", total_repair_menit: "",
      };
    },
    async fetchProduksiNew() {
      const { data, error } = await supabaseClient.from("production_log_new").select("*")
        .eq("mesin", machineKey).order("waktu_awal", { ascending: false }).limit(500);
      if (error) { this.flash("Gagal memuat Input Produksi: " + error.message, true); return; }
      this.produksiNewRows = data;
    },
    // Part Number di form Input Produksi baru diambil dari sumber yang SAMA
    // dengan NG Inline (ng_line_models -> ng_model_parts), karena itu yang
    // datanya sudah terisi per line -- bukan dari tabel part_numbers (Master
    // Data lama) yang ternyata masih kosong di semua line.
    // ================= INPUT PRODUKSI PERJAM (tab "Input Produksi NEW") =================
    // Pengganti sistem input live lama. Baris bebas (Waktu Awal/Akhir, Kat., Part, Qty, Repair,
    // lalu menit Dandori/Stockout/Forklift-Crane/Die Jig/Mesin Rusak).
    //   Kat. 0 -> production_log (Part Number)      Kat. 3 -> dandori_log (Non-Produksi)
    PJ_JUMLAH_BARIS: 17,
    pjOpen: false, pjTgl: "", pjShift: "1", pjStasiun: "", pjSaving: false, pjBaris: [], pjDirty: false, pjEdit: false, pjStatus: "", pjSibuk: 0,
    pjSorotId: null, pjGap: [], pjGapOk: false, pjPlanId: null, pjAuto: false,
    pjInit() {
      if (!this.pjTgl) this.pjTgl = this.hariProduksiSekarang();
      const st = this.stationList();
      if (!this.pjStasiun || !st.some((x) => x.id === this.pjStasiun)) this.pjStasiun = st.length ? st[0].id : "";
      if (!this.pjDirty) this.pjMuat();
    },
    pjBarisKosong(awal) {
      return { k: (window.__pjSeq = (window.__pjSeq || 0) + 1), id: null, tabel: "production_log", awal: awal || "", awalTgl: "", akhir: "", akhirTgl: "", kat: "", part: "", qty: "", repair: "", dandori: "", downtime: "", ubah: false, v: 0, saving: false, asliExtra: null, err: "", warn: "", auto: false };
    },
    pjHHMM(d) { return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); },
    pjShiftDari(d) { const m = d.getHours() * 60 + d.getMinutes(); return (m >= 7 * 60 && m < 19 * 60 + 30) ? "1" : "2"; },
    pjMuat() {
      this.pjPlanMuat();   // tabel PART NO | PLAN | ACTUAL (tidak menahan pengisian form)
      const want = this.dbStasiun(this.pjStasiun);
      const dalam = (r) => !r._pending && (r.stasiun || null) === want && this.hariProduksiBaris(r) === this.pjTgl && this.pjShiftDari(new Date(r.waktu_awal)) === this.pjShift;
      const prod = (this.productionRows || []).filter(dalam).map((r) => {
        const o = this.pjBarisKosong(); const e = r.extra || {};
        o.id = r.id; o.waktu = new Date(r.waktu_awal).getTime();
        o.awal = this.pjHHMM(new Date(r.waktu_awal)); o.akhir = this.pjHHMM(new Date(r.waktu_akhir));
        o.awalTgl = this.pjIso(new Date(r.waktu_awal)); o.akhirTgl = this.pjIso(new Date(r.waktu_akhir));
        o.kat = "0"; o.part = r.part_number || ""; o.qty = r.qty ?? "";
        // Kolom Repair sekarang HANYA-BACA, sama seperti Downtime: angkanya
        // dihitung dari repair_log (Qty Repair Part). Kalau baris itu belum
        // punya catatan Repair sama sekali, dipakai angka lama di kolom
        // production_log.repair -- data yang sudah terinput jangan hilang.
        o.repair = r.repairPcs ? r.repairPcs : (r.repair ?? "");
        o.dandori = r.dandori_menit || ""; o.downtime = r.downtime_menit || ""; o.asliExtra = e;
        return o;
      });
      const non = (this.nonProduksiRows || []).filter((r) => dalam(r) && r.kategori === "OTHER").map((r) => {
        const o = this.pjBarisKosong();
        o.id = r.id; o.tabel = "dandori_log"; o.waktu = new Date(r.waktu_awal).getTime();
        o.awal = this.pjHHMM(new Date(r.waktu_awal)); o.akhir = this.pjHHMM(new Date(r.waktu_akhir));
        o.awalTgl = this.pjIso(new Date(r.waktu_awal)); o.akhirTgl = this.pjIso(new Date(r.waktu_akhir));
        o.kat = "3"; o.part = r.part_ke || r.keterangan || "";
        return o;
      });
      const list = prod.concat(non).sort((x, y) => x.waktu - y.waktu);
      while (list.length < this.PJ_JUMLAH_BARIS) list.push(this.pjBarisKosong());
      // Setiap baris dibuat ulang di sini, dan tabelnya memakai "k" sebagai
      // penanda baris. Kalau "k"-nya ikut berganti, seluruh kotak isian
      // diganti baru oleh browser -- kursor ketik jadi hilang di tengah
      // pengisian (terasa sebagai "beberapa detik kemudian harus klik ulang",
      // karena pemuatan ulang ini terjadi sehabis simpan otomatis).
      // Jadi "k" baris lama dipakai lagi: yang sudah tersimpan dicocokkan
      // lewat tabel+id, sisanya (baris kosong) mengikuti urutan.
      const lamaById = new Map(), lamaKosong = [];
      (this.pjBaris || []).forEach((o) => {
        if (o.id) lamaById.set(o.tabel + ":" + o.id, o.k); else lamaKosong.push(o.k);
      });
      let ambilKosong = 0;
      list.forEach((o) => {
        const kunci = o.tabel + ":" + o.id;
        if (o.id && lamaById.has(kunci)) o.k = lamaById.get(kunci);
        else if (!o.id && ambilKosong < lamaKosong.length) o.k = lamaKosong[ambilKosong++];
      });
      this.pjBaris = list; this.pjDirty = false; this.pjGap = []; this.pjGapOk = false;
      this.pjIsiJamOtomatis();
    },
    // Baris kosong langsung diisi jam Awal/Akhir mengikuti blok Dekidaka yang
    // belum terpakai, satu blok satu baris. Blok yang sudah ada baris
    // tersimpannya dilewati. Jam ini cuma usulan: begitu diubah tangan,
    // tanda "auto"-nya hilang dan baris diperlakukan seperti isian biasa.
    pjIsiJamOtomatis() {
      if (!this.pjTgl) return;
      const terakhir = this.pjAkhirTerakhir();
      const semua = this.pjBlokShift();
      // Blok yang mulainya sebelum kegiatan terakhir dilewati: sisanya
      // diurus terpisah di bawah, supaya tidak dibuatkan baris dua kali.
      const blok = semua.filter((b) => !this.pjBlokTerisi(b) && (!terakhir || b.awal >= terakhir));
      // SISA BLOK. Kalau kegiatan terakhir berhenti di TENGAH blok (misal
      // blok 12:30-13:30 tapi baris terakhir selesai 13:20), 10 menit
      // sisanya masih jam kerja. Jadi baris berikutnya mulai dari 13:20,
      // bukan lompat ke blok berikutnya. Sisa ini sengaja jadi barisnya
      // sendiri dan berhenti di batas blok, supaya Qty-nya tetap terhitung
      // di blok yang benar di papan Dekidaka.
      const sisa = terakhir
        ? semua.find((b) => terakhir > b.awal && terakhir < b.akhir)
        : null;
      if (!blok.length && !sisa) return;
      const antre = blok.slice();
      if (sisa) antre.unshift({ awal: terakhir, akhir: sisa.akhir });
      const mulai = terakhir || this.pjRentangShift().a;
      if (mulai < semua[0].awal) {
        // Masih sebelum blok pertama shift: jeda persiapan (07:00-07:15 di
        // Shift 1, 19:30-19:40 di Shift 2) dapat barisnya sendiri -- di
        // lapangan memang diisi kegiatan Non-Produksi seperti K dan C.
        // Syaratnya DI DEPAN blok pertama; jeda antar blok (jam istirahat)
        // sengaja dibiarkan kosong, bukan dibuatkan baris.
        //
        // KHUSUS SHIFT 1: jeda 07:00-07:15 dipecah jadi DUA baris,
        // 07:00-07:05 dan 07:05-07:15, supaya kegiatan K dan C punya
        // barisnya masing-masing. Pemecahan hanya dilakukan kalau jedanya
        // masih utuh dari awal shift; kalau sudah terpotong kegiatan
        // sebelumnya, sisanya tetap satu baris seperti biasa.
        const awalShift = this.pjRentangShift().a;
        const potong = new Date(mulai.getTime() + 5 * 60000);
        if (this.pjShift === "1" && mulai.getTime() === awalShift.getTime() && potong < blok[0].awal) {
          antre.unshift({ awal: mulai, akhir: potong }, { awal: potong, akhir: blok[0].awal });
        } else {
          antre.unshift({ awal: mulai, akhir: blok[0].awal });
        }
      }
      let n = 0;
      for (const b of this.pjBaris) {
        if (n >= antre.length) break;
        if (b.id || b.awal || b.akhir || b.kat || !this.pjKosong(b)) continue;
        const w = antre[n++];
        b.awal = this.pjHHMM(w.awal); b.awalTgl = this.pjIso(w.awal);
        b.akhir = this.pjHHMM(w.akhir); b.akhirTgl = this.pjIso(w.akhir);
        b.auto = true;
      }
    },
    // ---- Target pcs per baris ----
    // Sumbernya sama dengan papan Dekidaka: kolom "Out put/Jam" di tabel CT
    // TARGET, yang dasarnya MODEL. Part Number dipetakan ke model lewat master
    // NG Inline (ng_model_parts); kalau belum terdaftar, dicocokkan dari teks
    // part number-nya -- persis cara dekidakaColumnIndexFor.
    pjModelPart(part) {
      const p = String(part || "").toUpperCase();
      if (!p) return "";
      const master = (this.repairPartNoModelMap || {})[part];
      if (master) return master;
      const ref = DKD_REF_DATA[machineKey];
      if (!ref) return "";
      const row = ref.ct.find((r) => dkdTokens(r[5]).some((m) => m && p.includes(m)));
      return row ? row[5] : "";
    },
    // Target = durasi kotor baris (Waktu Akhir - Waktu Awal) x Out put/Jam / 60,
    // dibulatkan ke atas. null = belum bisa dihitung (jam/part belum lengkap,
    // atau model part itu tidak ada di CT TARGET line ini).
    pjTargetJam(b) {
      if (!b || b.kat === "3" || !b.part || !b.awal || !b.akhir) return null;
      const wa = this.pjWaktu(b.awal, false, b.awalTgl), wk = this.pjWaktu(b.akhir, true, b.akhirTgl);
      const menit = (wk - wa) / 60000;
      if (!(menit > 0)) return null;
      const model = this.pjModelPart(b.part);
      return model ? dkdTargetBlok(machineKey, model, menit) : null;
    },
    pjTotalTarget() {
      return this.pjBaris.reduce((s, b) => s + (this.pjTargetJam(b) || 0), 0);
    },
    // ---- Tabel PART NO | PLAN | ACTUAL (shift yang lagi dipilih) ----
    // PLAN  = angka Plan Result untuk line ini (disimpan otomatis oleh Dashboard Exhaust
    //         -> Plan Harian ke tabel plan_result_snapshot), jadi SAMA dengan Data Plan Result.
    // ACTUAL = angka kolom ACT di Data Plan Result (rpc plan_produksi_actual yang sama).
    pjPlanSnap: [],          // baris plan line ini untuk tanggal pjTgl
    pjPlanAct: [],           // baris aktual semua line untuk tanggal pjTgl
    pjPlanInfo: null,        // {diperbarui} bila Plan Result tanggal itu sudah pernah disimpan
    pjPlanStatus: "",        // "" | "memuat" | "belum_siap" | "gagal"
    _pjPlanKunci: { snap: "", act: "", sidik: "" },
    _pjPlanWaktu: { snap: 0, act: 0 },
    _pjPlanSibuk: false,
    _pjPlanUlang: false,
    _pjPlanTimer: null,
    pjPlanBaris() {
      const sh = Number(this.pjShift), m = new Map();
      const ambil = (part) => { if (!m.has(part)) m.set(part, { part, plan: 0, ada: false, act: 0 }); return m.get(part); };
      (this.pjPlanSnap || []).forEach((r) => { if (Number(r.shift) === sh && r.qty !== null && r.qty !== undefined && Number.isFinite(Number(r.qty))) { const x = ambil(r.part_number); x.plan += Number(r.qty); x.ada = true; } });
      (this.pjPlanAct || []).forEach((r) => { if (r.mesin === machineKey && Number(r.shift) === sh && Number(r.qty_aktual) > 0) ambil(r.part_number).act += Number(r.qty_aktual); });
      return Array.from(m.values()).sort((a, b) => a.part.localeCompare(b.part)).map((r) => ({
        part: r.part, ada: r.ada, plan: r.ada ? fmtNum(r.plan) : "-", act: r.act > 0 ? fmtNum(r.act) : "-",
        kelas: r.plan > 0 && r.act >= r.plan ? "pj-plan-ok" : "",
      }));
    },
    pjPlanPesan() {
      if (this.pjPlanStatus === "belum_siap") return "Tabel plan belum dibuat di database";
      if (this.pjPlanStatus === "memuat" && !this.pjPlanInfo) return "Memuat plan\u2026";
      if (this.pjPlanStatus === "gagal") return "Plan gagal dimuat";
      if (!this.pjPlanInfo) return "Plan belum ada \u2014 buka Plan Harian di Dashboard Exhaust";
      return "Tidak ada plan untuk shift ini";
    },
    // ---- Halaman depan (sebelum tombol Mulai): tabel PART NO | PLAN untuk hari produksi & shift saat ini ----
    _pjDepanKunci: "",
    pjDepanSegarkan(paksa) {
      if (this.pjOpen) return;
      const tgl = this.hariProduksiSekarang(), sh = this.pjShiftDari(new Date()), kunci = tgl + "|" + sh;
      // Tanggal/shift hanya mengikuti jam saat jamnya berganti, supaya pilihan tombol Shift tidak ditimpa.
      if (kunci !== this._pjDepanKunci) { this._pjDepanKunci = kunci; this.pjTgl = tgl; this.pjShift = sh; }
      this.pjPlanMuat(paksa);
    },
    // Halaman depan: tanpa shift & tanpa ACTUAL -- semua part yang punya baris plan hari itu (shift 1 + 2 dijumlah),
    // termasuk yang nilainya 0 / minus.
    pjDepanBaris() {
      const m = new Map();
      (this.pjPlanSnap || []).forEach((r) => {
        if (r.qty === null || r.qty === undefined || !Number.isFinite(Number(r.qty))) return;
        m.set(r.part_number, (m.get(r.part_number) || 0) + Number(r.qty));
      });
      return Array.from(m.entries()).sort((x, y) => x[0].localeCompare(y[0])).map(([part, plan]) => ({ part, plan: fmtNum(plan) }));
    },
    pjDepanPesan() {
      const p = this.pjPlanPesan();
      return p === "Tidak ada plan untuk shift ini" ? "Tidak ada plan untuk hari ini" : p;
    },
    pjDepanLabel() {
      const t = this.pjTgl || "";
      return t ? "Hari produksi " + t.slice(8, 10) + "/" + t.slice(5, 7) + "/" + t.slice(0, 4) : "";
    },
    pjPlanTip() {
      if (!this.pjPlanInfo || !this.pjPlanInfo.diperbarui) return "Plan dan Actual diambil dari Data Plan Result";
      const t = new Date(this.pjPlanInfo.diperbarui), p2 = (n) => String(n).padStart(2, "0");
      return "Plan dari Data Plan Result, disimpan " + p2(t.getDate()) + "/" + p2(t.getMonth() + 1) + " " + p2(t.getHours()) + ":" + p2(t.getMinutes());
    },
    // Dipanggil dari pjMuat() (jalan tiap data produksi berubah). Murah: hanya memuat
    // ulang bila tanggal berganti, plan sudah > 60 dtk, atau isi produksi berubah.
    async pjPlanMuat(paksa) {
      const tgl = this.pjTgl;
      if (!tgl) return;
      if (!this._pjPlanTimer) {
        this._pjPlanTimer = setInterval(() => { if (document.hidden) return; if (this.pjOpen) this.pjPlanMuat(true); else this.pjDepanSegarkan(true); }, 60000);
      }
      const kunci = this._pjPlanKunci, waktu = this._pjPlanWaktu, kini = Date.now();
      const sidik = (this.productionRows || []).length + ":" + (this.productionRows || []).reduce((s, r) => s + (Number(r.qty) || 0), 0);
      const perluSnap = paksa || kunci.snap !== tgl || kini - waktu.snap > 60000;
      const perluAct = paksa || kunci.act !== tgl || kunci.sidik !== sidik || kini - waktu.act > 60000;
      if (!perluSnap && !perluAct) return;
      if (this._pjPlanSibuk) { this._pjPlanUlang = true; return; }
      this._pjPlanSibuk = true;
      if (kunci.snap !== tgl) {
        // Isi lama milik tanggal lain: kosongkan, dan catat bahwa belum ada yang termuat --
        // supaya kalau tanggal diganti balik sebelum selesai, tetap dimuat ulang.
        this.pjPlanStatus = "memuat"; this.pjPlanSnap = []; this.pjPlanAct = []; this.pjPlanInfo = null;
        kunci.snap = ""; kunci.act = "";
      }
      try {
        const tugas = [];
        if (perluSnap || kunci.snap !== tgl) tugas.push(
          Promise.all([
            supabaseClient.from("plan_result_snapshot").select("shift,part_number,qty").eq("tanggal", tgl).eq("mesin", machineKey),
            supabaseClient.from("plan_result_snapshot_info").select("diperbarui").eq("tanggal", tgl).maybeSingle(),
          ]).then(([plan, info]) => {
            if (tgl !== this.pjTgl) return;
            const err = plan.error || info.error;
            if (err) {
              this.pjPlanStatus = /plan_result_snapshot|schema cache|does not exist|relation/i.test(err.message || "") ? "belum_siap" : "gagal";
              return;
            }
            this.pjPlanSnap = plan.data || [];
            this.pjPlanInfo = info.data || null;
            this.pjPlanStatus = "";
            kunci.snap = tgl; waktu.snap = Date.now();
          }));
        if (perluAct || kunci.act !== tgl) tugas.push(
          supabaseClient.rpc("plan_produksi_actual", { p_tanggal: tgl }).then((act) => {
            if (tgl !== this.pjTgl) return;
            if (act.error) { console.warn("Actual Plan Result gagal dimuat:", act.error.message); return; }
            this.pjPlanAct = act.data || [];
            kunci.act = tgl; kunci.sidik = sidik; waktu.act = Date.now();
          }));
        await Promise.all(tugas);
      } catch (e) {
        console.warn("Plan Result gagal dimuat:", e);
        if (tgl === this.pjTgl && !this.pjPlanInfo) this.pjPlanStatus = "gagal";
      } finally {
        this._pjPlanSibuk = false;
        if (this._pjPlanUlang) { this._pjPlanUlang = false; this.pjPlanMuat(); }
      }
    },
    pjTambahBaris() { this.pjBaris.push(this.pjBarisKosong()); },
    pjUbah(b) { b.ubah = true; b.v = (b.v || 0) + 1; this.pjDirty = true; this.pjGapOk = false; this.pjGap = []; this.pjJadwalSimpan(b); },
    pjAngka(b, k) { b[k] = String(b[k]).replace(/[^0-9]/g, ""); this.pjUbah(b); },
    // Kolom Kat. hanya boleh angka 0 atau 3 (satu karakter).
    pjKat(b) { const d = String(b.kat).replace(/[^03]/g, ""); b.kat = d.slice(-1); this.pjUbah(b); },
    // Input jam (type="time"): validasi langsung, lalu sambungkan Waktu Awal baris berikutnya.
    pjJam(b, k, i) {
      b[k] = b[k] || ""; b.auto = false; this.pjUbah(b); this.pjCek(b);
      if (k === "akhir" && b.akhir && !b.err && this.pjBaris[i + 1] && !this.pjBaris[i + 1].awal) { this.pjBaris[i + 1].awal = b.akhir; this.pjBaris[i + 1].awalTgl = b.akhirTgl; }
      if (b.err) this.flash(b.err, true);
    },
    PJ_HH: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")),
    PJ_MM: Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0")),
    // ---- Mode ketik jam untuk perangkat sentuh (iPad / HP) ----
    // Di perangkat yang alat tunjuk UTAMAnya jari (pointer: coarse), roda
    // Jam/Menit diganti dua kotak ketik. PC/laptop bermouse tidak terpengaruh:
    // laptop berlayar sentuh yang dipakai dengan mouse pun tetap dianggap PC,
    // karena yang diperiksa alat tunjuk utamanya, bukan ada-tidaknya layar
    // sentuh. Baris kedua menangkap iPadOS yang menyamar jadi Mac
    // (Safari "Request Desktop Website").
    pjSentuh: (() => {
      try {
        const ua = String(navigator.userAgent || "");
        const platform = String(navigator.platform || "");
        const jariMax = Number(navigator.maxTouchPoints) || 0;
        const mq = window.matchMedia ? (q) => window.matchMedia(q).matches : () => false;
        // 1) iPhone / iPad / Android -- dikenali dari identitas perangkatnya,
        //    jadi TETAP terdeteksi walaupun iPad-nya dipasangi mouse atau
        //    trackpad (kasus ini yang bikin aturan lama meleset).
        if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
        // 2) iPadOS mode "situs desktop": ia mengaku Mac. Mac asli tidak
        //    punya layar sentuh, jadi Mac + layar sentuh pasti iPad.
        if (jariMax > 1 && /Mac/i.test(platform + " " + ua)) return true;
        // Komputer meja/laptop: APA PUN hasil pemeriksaan di bawah, tampilan
        // tidak diubah -- termasuk laptop Windows yang layarnya bisa disentuh.
        if (/Windows NT|Linux x86|CrOS/i.test(ua)) return false;
        // 3) Tablet lain: ADA alat tunjuk jari, walau mouse ikut terpasang.
        if (mq("(any-pointer: coarse)")) return true;
        // 4) Cadangan terakhir: alat tunjuk UTAMA memang jari.
        return mq("(pointer: coarse)");
      } catch (e) { return false; }
    })(),
    // Rapikan satu angka jam/menit: ambil digitnya saja, batasi 23 / 59,
    // lalu jadikan 2 digit. Dipakai saat selesai mengetik dan saat tekan OK.
    pjRapi(v, maks) {
      const n = String(v == null ? "" : v).replace(/[^0-9]/g, "").slice(0, 2);
      if (n === "") return "00";
      return String(Math.min(Number(n), maks)).padStart(2, "0");
    },
    // Dipanggil tiap ketikan. Angka dibiarkan apa adanya dulu (belum dipotong
    // ke 23/59) supaya mengetik "0" lalu "9" tidak diganggu; perapiannya
    // dilakukan saat pindah kotak atau tekan OK.
    pjKetikWaktu(e, bagian, lanjut) {
      const v = String(e.target.value || "").replace(/[^0-9]/g, "").slice(0, 2);
      this.pjPick[bagian] = v;
      e.target.value = v;
      // Dua digit di kotak Jam -> pindah sendiri ke kotak Menit.
      if (bagian === "h" && v.length === 2 && lanjut) { lanjut.focus(); lanjut.select(); }
    },
    pjKetikBeres(bagian) {
      if (!this.pjPick) return;
      this.pjPick[bagian] = this.pjRapi(this.pjPick[bagian], bagian === "h" ? 23 : 59);
    },
    // Pilihan jam 24-jam (tanpa AM/PM): bagian = "h" atau "m"
    pjBagian(jam, bagian) { const p = String(jam || "").split(":"); return bagian === "h" ? (p[0] || "") : (p[1] || ""); },
    pjSetJam(b, k, i, bagian, nilai) {
      const h = bagian === "h" ? nilai : (this.pjBagian(b[k], "h") || "00");
      const m = bagian === "m" ? nilai : (this.pjBagian(b[k], "m") || "00");
      b[k] = nilai === "" && !this.pjBagian(b[k], bagian === "h" ? "m" : "h") ? "" : h + ":" + m;
      this.pjJam(b, k, i);
    },
    // Tanggal (dd/mm) dari sebuah jam di hari produksi ini — supaya jelas kalau sudah lewat tengah malam.
    pjTglJam(jam, akhir) {
      if (!jam || !this.pjTgl) return "";
      const d = this.pjWaktu(jam, akhir);
      return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
    },
    // Tampilan "dd/mm/yyyy HH:MM" untuk sel Waktu Awal/Akhir (kosong kalau belum diisi)
    pjTampil(jam, akhir, tgl) {
      if (!jam || !this.pjTgl) return "";
      const d = this.pjWaktu(jam, akhir, tgl);
      return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear() + " " + jam;
    },
    // ---- pemilih (popup): jam / kategori kerja / part no ----
    pjPick: null, pjQ: "",
    pjTampilHtml(jam, akhir, tgl) {
      if (!jam || !this.pjTgl) return "";
      const d = this.pjWaktu(jam, akhir, tgl);
      const dd = String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
      return '<span class="pj-t-tgl">' + dd + '<span class="pj-yy">/' + d.getFullYear() + '</span></span> <b>' + jam + '</b>';
    },
    // Klik kolom Downtime di Input Produksi Per Jam -> buka form Downtime
    // dengan batas blok baris itu. Hanya untuk baris yang SUDAH tersimpan,
    // karena pemeriksa di database mencocokkan downtime ke baris produksi
    // yang betul-betul ada; kalau barisnya belum ada, pasti ditolak.
    pjBukaDowntime(b) {
      if (!b || !b.id) { this.flash("Simpan dulu baris produksinya, downtime baru bisa diisi dari sini.", true); return; }
      if (b.ubah) { this.flash("Masih ada perubahan yang belum disimpan di baris ini. Simpan dulu, ya.", true); return; }
      // Baris Kat. 3 itu Non-Produksi (dandori_log), bukan baris produksi.
      // Downtime hanya bisa disambungkan ke baris produksi, jadi kalau
      // dibuka dari sini pasti ditolak database. Dicegah dari awal saja.
      if (b.kat === "3" || b.tabel === "dandori_log") {
        this.flash("Baris Non-Produksi (Kat. 3) tidak bisa diisi downtime. Downtime hanya menempel pada baris produksi.", true);
        return;
      }
      if (!b.awal || !b.akhir) { this.flash("Jam blok di baris ini belum lengkap.", true); return; }
      const a = this.pjWaktu(b.awal, false, b.awalTgl), z = this.pjWaktu(b.akhir, true, b.akhirTgl);
      if (!a || !z || z <= a) { this.flash("Jam blok di baris ini belum benar.", true); return; }
      this.startDowntime();
      this.dtBatas = {
        label: this.pjHHMM(a) + " - " + this.pjHHMM(z),
        part: b.part || "",
        minIso: a.toISOString(),
        maxIso: z.toISOString(),
      };
      // Jam sengaja dibiarkan kosong supaya operator mengisi jam kejadian
      // yang sebenarnya, bukan asal menerima jam blok. Pilihannya tetap
      // dibatasi sepanjang blok ini lewat dtBatas di atas.
      this.dtTgl = this.pjIso(a);
      this.dtJamA = ""; this.dtJamZ = "";
      this.dtStart = null; this.dtEnd = null;
      this.tab = "downtime";
      // Pindah tab tidak mengubah posisi gulungan halaman, jadi form downtime
      // terbuka di tengah-tengah dan kolom Tanggal/Jam ada di atas layar --
      // harus digeser ke atas dulu. Panel "Catat Downtime" itu isi paling atas
      // di tab ini, jadi cukup balikkan halaman ke puncak. requestAnimationFrame
      // dipakai supaya jalan setelah tab lama benar-benar disembunyikan dan
      // tinggi halamannya sudah dihitung ulang.
      this.$nextTick(() => requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" })));
    },
    // =========================================================
    // DANDORI per baris (popup). Klik kolom Dandori di Input Produksi Per Jam.
    // Tiap dandori = jam mulai-selesai + keterangan, disimpan di tabel
    // dandori_ket (menempel ke baris produksi lewat produksi_id). Menit
    // Dandori baris = jumlah durasi semua dandori di baris itu (otomatis),
    // keterangannya muncul di kolom Masalah Dekidaka dengan awalan "Dandori:".
    // =========================================================
    dd: { buka: false, b: null, batas: null, tgl: "", jamA: "", jamZ: "", ket: "", list: [], sibuk: false, err: "", editId: null },
    async pjBukaDandori(b) {
      if (!b || !b.id) { this.flash("Simpan dulu baris produksinya, dandori baru bisa diisi dari sini.", true); return; }
      if (b.ubah) { this.flash("Masih ada perubahan yang belum disimpan di baris ini. Simpan dulu, ya.", true); return; }
      if (b.kat === "3" || b.tabel === "dandori_log") { this.flash("Baris Non-Produksi (Kat. 3) tidak bisa diisi dandori.", true); return; }
      if (!b.awal || !b.akhir) { this.flash("Jam blok di baris ini belum lengkap.", true); return; }
      const a = this.pjWaktu(b.awal, false, b.awalTgl), z = this.pjWaktu(b.akhir, true, b.akhirTgl);
      if (!a || !z || z <= a) { this.flash("Jam blok di baris ini belum benar.", true); return; }
      this.dd = { buka: true, b, batas: { label: this.pjHHMM(a) + " - " + this.pjHHMM(z), part: b.part || "", minIso: a.toISOString(), maxIso: z.toISOString() },
        tgl: this.pjIso(a), jamA: "", jamZ: "", ket: "", list: [], sibuk: false, err: "", editId: null };
      await this.ddMuatList();
    },
    async ddMuatList() {
      const b = this.dd.b; if (!b) return;
      try {
        const { data, error } = await supabaseClient.from("dandori_ket").select("id,waktu_mulai,waktu_selesai,durasi_menit,keterangan")
          .eq("produksi_id", String(b.id)).order("waktu_mulai");
        if (error) throw error;
        this.dd.list = data || [];
      } catch (e) { this.dd.err = "Gagal memuat daftar dandori: " + (e.message || e); }
    },
    // Menit dandori yang diketik sebelum popup ada: baris punya angka, tapi belum ada catatan.
    ddLama() { const d = this.dd; if (!d.b || (d.list || []).length) return 0; return Number(d.b.dandori) || 0; },
    ddTutup() { this.dd.buka = false; this.dd.b = null; this.dd.editId = null; },
    // Edit: isi form dengan dandori yang dipilih; simpan = update baris itu.
    ddEdit(x) {
      const a = new Date(x.waktu_mulai), z = new Date(x.waktu_selesai), d = this.dd;
      d.editId = x.id; d.err = ""; d.tgl = this.pjIso(a); d.jamA = this.pjHHMM(a); d.jamZ = this.pjHHMM(z); d.ket = x.keterangan || "";
      this.$nextTick(() => { const t = document.querySelector(".dd-modal textarea"); if (t) t.focus(); });
    },
    ddBatalEdit() { const d = this.dd; d.editId = null; d.err = ""; d.jamA = ""; d.jamZ = ""; d.ket = ""; if (d.batas) d.tgl = this.pjIso(new Date(d.batas.minIso)); },
    ddTotal() { return (this.dd.list || []).reduce((t, x) => t + (Number(x.durasi_menit) || 0), 0); },
    ddJamTampil(x) { return this.pjHHMM(new Date(x.waktu_mulai)) + " - " + this.pjHHMM(new Date(x.waktu_selesai)); },
    // Pilihan jam/menit dipangkas sepanjang blok baris (sama seperti form Downtime).
    ddJamOpsi() {
      const bt = this.dd.batas; if (!bt) return this.jamOpsi;
      const a = new Date(bt.minIso), z = new Date(bt.maxIso), ada = {};
      for (const t = new Date(a); t <= z; t.setMinutes(t.getMinutes() + 1)) ada[String(t.getHours()).padStart(2, "0")] = 1;
      return this.jamOpsi.filter((h) => ada[h]);
    },
    ddMenitOpsi(which) {
      const bt = this.dd.batas; if (!bt) return this.menitOpsi;
      const jam = which === "start" ? this.dd.jamA : this.dd.jamZ; if (!jam) return this.menitOpsi;
      const a = new Date(bt.minIso), z = new Date(bt.maxIso), h = Number(jam.slice(0, 2));
      return this.menitOpsi.filter((m) => { const t = new Date(a); t.setHours(h, Number(m), 0, 0); if (t < a) t.setDate(t.getDate() + 1); return t >= a && t <= z; });
    },
    // Tanggal + jam -> waktu mulai/selesai. Blok yang lewat tengah malam & jam selesai
    // lebih kecil dari jam mulai -> hari berikutnya.
    ddWaktu() {
      const d = this.dd; if (!d.tgl || !/^\d{2}:\d{2}$/.test(d.jamA) || !/^\d{2}:\d{2}$/.test(d.jamZ)) return null;
      const [y, m, t] = d.tgl.split("-").map(Number);
      const mk = (jam) => { const [h, mi] = jam.split(":").map(Number); return new Date(y, m - 1, t, h, mi, 0, 0); };
      let a = mk(d.jamA), z = mk(d.jamZ);
      if (d.batas && a < new Date(d.batas.minIso)) { a.setDate(a.getDate() + 1); z.setDate(z.getDate() + 1); }
      if (z <= a) z.setDate(z.getDate() + 1);
      return { a, z };
    },
    ddLamaTeks() {
      const w = this.ddWaktu(); if (!w) return "Pilih jam mulai & jam selesai di dalam blok ini.";
      return "Lama " + Math.round((w.z - w.a) / 60000) + " menit";
    },
    async ddSetTotal() {
      // Menit Dandori di baris produksi = jumlah semua dandori baris itu -> simpan barisnya.
      // Form Per Jam bisa dimuat ulang setelah simpan -> pakai objek baris yang sedang tampil.
      const lama = this.dd.b; if (!lama) return;
      const b = (this.pjBaris || []).find((x) => x.id && String(x.id) === String(lama.id)) || lama;
      this.dd.b = b;
      const tot = this.ddTotal();
      b.dandori = tot ? String(tot) : "";
      this.pjUbah(b);
      await this.pjSimpanBaris(b);
    },
    async ddSimpan() {
      const d = this.dd; d.err = "";
      const w = this.ddWaktu();
      if (!w) { d.err = "Tanggal, jam mulai, dan jam selesai wajib diisi."; return; }
      if (!String(d.ket || "").trim()) { d.err = "Keterangan dandori wajib diisi."; return; }
      if (d.batas && (w.a < new Date(d.batas.minIso) || w.z > new Date(d.batas.maxIso))) { d.err = "Jam dandori harus di dalam blok " + d.batas.label + "."; return; }
      if ((d.list || []).some((x) => x.id !== d.editId && w.a < new Date(x.waktu_selesai) && w.z > new Date(x.waktu_mulai))) { d.err = "Jam ini bertumpuk dengan dandori lain di baris ini."; return; }
      if (!navigator.onLine) { d.err = "Tidak ada jaringan. Sambungkan internet dulu."; return; }
      d.sibuk = true;
      try {
        const edit = d.editId;
        const { error } = edit
          ? await supabaseClient.from("dandori_ket").update({ waktu_mulai: w.a.toISOString(), waktu_selesai: w.z.toISOString(), keterangan: String(d.ket).trim() }).eq("id", edit)
          : await supabaseClient.from("dandori_ket").insert({
              mesin: machineKey, produksi_id: String(d.b.id), waktu_mulai: w.a.toISOString(), waktu_selesai: w.z.toISOString(),
              keterangan: String(d.ket).trim(), created_by: this.session && this.session.user ? this.session.user.id : null,
            });
        if (error) throw error;
        await this.ddMuatList();
        d.editId = null; d.jamA = ""; d.jamZ = ""; d.ket = "";
        await this.ddSetTotal();
        this.flash((edit ? "Dandori diperbarui" : "Dandori tersimpan") + " (" + this.ddTotal() + " menit di baris ini).");
        this.ddTutup();   // selesai simpan -> popup langsung ditutup
      } catch (e) { d.err = "Gagal menyimpan: " + (e.message || e); }
      finally { d.sibuk = false; }
    },
    async ddHapus(x) {
      if (!confirm("Hapus dandori " + this.ddJamTampil(x) + " — " + x.keterangan + "?")) return;
      const d = this.dd; d.sibuk = true; d.err = "";
      try {
        const { error } = await supabaseClient.from("dandori_ket").delete().eq("id", x.id);
        if (error) throw error;
        if (d.editId === x.id) this.ddBatalEdit();
        await this.ddMuatList();
        await this.ddSetTotal();
      } catch (e) { d.err = "Gagal menghapus: " + (e.message || e); }
      finally { d.sibuk = false; }
    },
    // Kolom Repair diklik -> pindah ke tab Repair, konteks blok jam baris itu
    // dibawa lewat rpBatas. Bedanya dengan Downtime: form Repair baru terbuka
    // SETELAH operator mengetuk titik di model 3D (satu repair selalu menempel
    // di satu titik), jadi di sini kita hanya menyiapkan konteksnya. Tanggal,
    // Jam, dan Part No-nya diisi otomatis saat titiknya diketuk -- lihat
    // openRepairPoint().
    pjBukaRepair(b) {
      if (!b || !b.id) { this.flash("Simpan dulu baris produksinya, Repair baru bisa diisi dari sini.", true); return; }
      if (b.ubah) { this.flash("Masih ada perubahan yang belum disimpan di baris ini. Simpan dulu, ya.", true); return; }
      if (b.kat === "3" || b.tabel === "dandori_log") {
        this.flash("Baris Non-Produksi (Kat. 3) tidak bisa diisi Repair. Repair hanya menempel pada baris produksi.", true);
        return;
      }
      if (!b.awal || !b.akhir) { this.flash("Jam blok di baris ini belum lengkap.", true); return; }
      const a = this.pjWaktu(b.awal, false, b.awalTgl), z = this.pjWaktu(b.akhir, true, b.akhirTgl);
      if (!a || !z || z <= a) { this.flash("Jam blok di baris ini belum benar.", true); return; }
      this.rpBatas = {
        label: this.pjHHMM(a) + " - " + this.pjHHMM(z),
        part: b.part || "",
        tanggal: this.pjIso(a),
        jam: this.pjHHMM(a),
        minIso: a.toISOString(),
        maxIso: z.toISOString(),
      };
      this.tab = "repair";
      this.flash("Blok " + this.rpBatas.label + " — ketuk titik yang di-repair di model 3D.");
      this.$nextTick(() => requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" })));
    },
    batalBatasRepair() { this.rpBatas = null; },
    pjPosisi(ev, lebar, tinggi) {
      const r = ev.currentTarget.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, window.innerWidth - lebar - 8));
      let top = r.bottom + 4;
      if (top + tinggi > window.innerHeight - 8) top = r.top - tinggi - 4 >= 8 ? r.top - tinggi - 4 : Math.max(8, window.innerHeight - tinggi - 8);
      return { top, left };
    },
    pjBukaPick(i, k, ev) {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      const b = this.pjBaris[i];
      let jam = b[k];
      if (!jam) jam = (k === "awal" && i > 0 && this.pjBaris[i - 1].akhir) ? this.pjBaris[i - 1].akhir : this.pjHHMM(new Date());
      this.pjQ = "";
      this.pjPick = { tipe: "jam", i, k, h: jam.split(":")[0], m: jam.split(":")[1], tgl: b[k + "Tgl"] || "", manual: !!b[k + "Tgl"], ...this.pjPosisi(ev, 300, 420) };
    },
    pjBukaKat(i, ev) { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); this.pjQ = ""; this.pjPick = { tipe: "kat", i, ...this.pjPosisi(ev, 240, 190) }; },
    pjBukaPart(i, ev) {
      const b = this.pjBaris[i];
      if (!b.kat) { this.flash("Isi Kategori kerja dulu (0 = part number, 3 = non produksi).", true); return; }
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      this.pjQ = ""; this.pjPick = { tipe: "part", i, ...this.pjPosisi(ev, 300, 360) };
    },
    pjPartHasil() {
      const q = this.pjQ.trim().toLowerCase(); const b = this.pjPick ? this.pjBaris[this.pjPick.i] : null; if (!b) return [];
      return this.pjPartOpsi(b).filter((v) => !q || v.toLowerCase().includes(q));
    },
    pjPilihKat(v) { const b = this.pjBaris[this.pjPick.i]; b.kat = v; this.pjGantiKat(b); this.pjPick = null; },
    pjPilihPart(v) { const b = this.pjBaris[this.pjPick.i]; b.part = v; this.pjUbah(b); this.pjPick = null; },
    // jam di luar shift ditampilkan redup
    pjJamDalamShift(h) { h = Number(h); return this.pjShift === "1" ? (h >= 7 && h <= 19) : (h >= 19 || h <= 7); },
    // Tanggal yang berlaku di pemilih: pilihan manual, atau otomatis dari jam yang dipilih
    pjPickTglIso() {
      const q = this.pjPick; if (!q || !this.pjTgl) return "";
      return q.manual && q.tgl ? q.tgl : this.pjIso(this.pjWaktu(q.h + ":" + q.m, q.k === "akhir"));
    },
    pjPickTanggal() {
      const t = this.pjPickTglIso(); if (!t) return "";
      const [y, m, d] = t.split("-"); return d + "/" + m + "/" + y;
    },
    // ---- kalender mini di dalam pemilih ----
    pjCalToggle() {
      const q = this.pjPick; if (!q) return;
      if (q.cal) { q.cal = false; return; }
      const [y, m] = this.pjPickTglIso().split("-").map(Number); q.bulan = { y, m }; q.cal = true;
    },
    pjCalGeser(n) { const b = this.pjPick.bulan; const d = new Date(b.y, b.m - 1 + n, 1); this.pjPick.bulan = { y: d.getFullYear(), m: d.getMonth() + 1 }; },
    pjCalJudul() {
      const b = this.pjPick && this.pjPick.bulan; if (!b) return "";
      return ["Januari","Februari","Maret","April","Mei","Juni","Juli","Agustus","September","Oktober","November","Desember"][b.m - 1] + " " + b.y;
    },
    pjCalHari() {
      const b = this.pjPick && this.pjPick.bulan; if (!b) return [];
      const awal = new Date(b.y, b.m - 1, 1), mulai = new Date(b.y, b.m - 1, 1 - awal.getDay());
      const hariProduksi = [this.pjTgl, this.pjIso(new Date(Number(this.pjTgl.slice(0, 4)), Number(this.pjTgl.slice(5, 7)) - 1, Number(this.pjTgl.slice(8, 10)) + 1))];
      const out = [];
      for (let i = 0; i < 42; i++) {
        const d = new Date(mulai.getFullYear(), mulai.getMonth(), mulai.getDate() + i); const iso = this.pjIso(d);
        out.push({ d: d.getDate(), iso, luar: d.getMonth() !== b.m - 1, prod: hariProduksi.includes(iso) });
      }
      return out;
    },
    pjCalPilih(iso) { this.pjPick.tgl = iso; this.pjPick.manual = true; this.pjPick.cal = false; },
    pjPickTglGeser(n) {
      const [y, m, d] = this.pjPickTglIso().split("-").map(Number);
      this.pjPick.tgl = this.pjIso(new Date(y, m - 1, d + n)); this.pjPick.manual = true;
    },
    pjPickGantiTgl(v) { if (!v) return; this.pjPick.tgl = v; this.pjPick.manual = true; },
    pjPickOk() {
      const q = this.pjPick; if (!q) return;
      // Jaga-jaga kalau OK ditekan saat kotak ketik masih berisi "7" atau
      // kosong: angkanya dirapikan dulu supaya yang tersimpan selalu HH:MM.
      q.h = this.pjRapi(q.h, 23); q.m = this.pjRapi(q.m, 59);
      const b = this.pjBaris[q.i]; b[q.k] = q.h + ":" + q.m; b[q.k + "Tgl"] = q.manual ? q.tgl : "";
      this.pjPick = null; this.pjJam(b, q.k, q.i);
    },
    pjPickKosong() {
      const q = this.pjPick; if (!q) return;
      const b = this.pjBaris[q.i]; b[q.k] = ""; b[q.k + "Tgl"] = ""; this.pjPick = null; this.pjJam(b, q.k, q.i);
    },
    pjMenit(jam) { const [h, m] = String(jam).split(":").map(Number); return h * 60 + m; },
    pjIso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); },
    // "HH:MM" (+ tanggal pilihan "YYYY-MM-DD", opsional) -> Date. Tanpa tanggal: otomatis di hari produksi
    // (sebelum 07:00 = lewat tengah malam/besok; Waktu Akhir Shift 2 tepat 07:00 juga = besok).
    pjWaktu(jam, akhir, tgl) {
      const [h, mi] = jam.split(":").map(Number);
      if (tgl) { const [y, m, d] = tgl.split("-").map(Number); return new Date(y, m - 1, d, h, mi, 0, 0); }
      const [y, m, d] = this.pjTgl.split("-").map(Number);
      const mm = h * 60 + mi;
      const besok = mm < 7 * 60 || (akhir && this.pjShift === "2" && mm === 7 * 60);
      return new Date(y, m - 1, d + (besok ? 1 : 0), h, mi, 0, 0);
    },
    // Rentang shift yang dipilih sebagai Date
    pjRentangShift() {
      const [y, m, d] = this.pjTgl.split("-").map(Number);
      return this.pjShift === "1"
        ? { a: new Date(y, m - 1, d, 7, 0), z: new Date(y, m - 1, d, 19, 30), ra: "Shift 1 (07:00–19:30)" }
        : { a: new Date(y, m - 1, d, 19, 30), z: new Date(y, m - 1, d + 1, 7, 0), ra: "Shift 2 (19:30–07:00)" };
    },
    pjLabelWaktu(d) {
      return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + " " + this.pjHHMM(d);
    },
    // Periksa jam+tanggal satu baris terhadap shift yang dipilih. Isi b.err (kosong = aman).
    pjCek(b) {
      this.pjCekWaktu(b);
      if (!b.err && b.kat && !b.part) b.err = b.kat === "3" ? "jenis Non-Produksi wajib dipilih." : "Part No. wajib dipilih.";
    },
    pjCekWaktu(b) {
      b.err = ""; b.warn = "";
      const r = this.pjRentangShift();
      let wa = null, wk = null;
      if (b.awal) {
        wa = this.pjWaktu(b.awal, false, b.awalTgl);
        if (wa < r.a || wa >= r.z) { b.err = "Waktu Awal " + this.pjLabelWaktu(wa) + " di luar " + r.ra + "."; return; }
      }
      if (b.akhir) {
        wk = this.pjWaktu(b.akhir, true, b.akhirTgl);
        if (wk <= r.a || wk > r.z) { b.err = "Waktu Akhir " + this.pjLabelWaktu(wk) + " di luar " + r.ra + "."; return; }
      }
      if (wa && wk) {
        if (wk <= wa) b.err = "Waktu Akhir " + this.pjLabelWaktu(wk) + " harus setelah Waktu Awal " + this.pjLabelWaktu(wa) + ".";
        else if ((wk - wa) / 60000 > 12 * 60) b.err = "Rentang " + this.pjLabelWaktu(wa) + " – " + this.pjLabelWaktu(wk) + " terlalu panjang (maks 12 jam).";
        else if (b.kat === "0") { // peringatan: baris produksi melewati batas blok Dekidaka
          const blk = this.pjBlokShift().find((x) => wa >= x.awal && wa < x.akhir);
          const lebihB8 = blk && blk.n === 8 && wk <= new Date(blk.akhir.getTime() + 15 * 60000);   // planned stop blok 8 = normal
          if (blk && wk > blk.akhir && !lebihB8) b.warn = "melewati batas blok Dekidaka " + blk.n + " (berakhir " + this.pjHHMM(blk.akhir) + ") — Qty dihitung di blok " + blk.n + ".";
        }
      }
    },
    pjGalat() {
      const l = []; this.pjBaris.forEach((b, i) => { if (b.err) l.push("Baris " + (i + 1) + ": " + b.err); }); return l;
    },
    // Ganti hari/shift otomatis: lewat 19:30 -> Shift 2, lewat 07:00 -> hari produksi baru
    // (hanya kalau form dibuka lewat tombol Mulai dan tidak ada isian yang belum disimpan).
    pjAutoCek() {
      if (!this.pjOpen || !this.pjAuto || this.pjDirty || this.pjSaving) return;
      const tgl = this.hariProduksiSekarang(), sh = this.pjShiftDari(new Date());
      if (tgl !== this.pjTgl || sh !== this.pjShift) { this.pjTgl = tgl; this.pjShift = sh; this.pjMuat(); }
    },
    // Kat. 3 = hanya Non-Produksi, Kat. 0 = hanya Part Number, kosong = keduanya.
    pjPartOpsi(b) {
      const parts = (this.partNumberList || []).map((p) => p.value);
      const non = (this.nonProduksiTypeList || []).map((n) => n.nama);
      let l = b.kat === "3" ? non : b.kat === "0" ? parts : [];
      if (b.part && !l.includes(b.part)) l = [b.part].concat(l);
      return l;
    },
    pjGantiKat(b) {
      const otomatis = b.auto;
      this.pjKat(b); b.auto = false;
      // Baris Non-Produksi biasanya pendek (K, C, A), bukan satu blok penuh.
      // Jadi kalau Kat. 3 dipilih di baris yang jamnya masih usulan otomatis,
      // Waktu Akhir dikosongkan supaya diisi sendiri.
      if (otomatis && b.kat === "3") { b.akhir = ""; b.akhirTgl = ""; }
      const parts = (this.partNumberList || []).map((p) => p.value);
      const non = (this.nonProduksiTypeList || []).map((n) => n.nama);
      if (b.part && ((b.kat === "3" && !non.includes(b.part)) || (b.kat === "0" && !parts.includes(b.part)))) b.part = "";
      if (b.kat === "3") { ["qty", "repair", "dandori"].forEach((k) => { b[k] = ""; }); }
      if (b.kat === "0" && !b.part && this.pjPlanId) { const pl = (this.planningForStation(this.pjStasiun) || []).find((p) => p.id === this.pjPlanId); if (pl) b.part = pl.part_number; }
      const i = this.pjBaris.findIndex((x) => x === b);
      if (b.kat === "0" && !b.akhir && i >= 0) this.pjIsiProduksi(i);
      if (b.kat === "3" && !b.awal && !b.akhir && i >= 0) this.pjIsiNonProduksi(i);
    },
    // ---- jam otomatis mengikuti blok Dekidaka ----
    // Daftar blok Dekidaka untuk tanggal & shift yang dipilih (Senin–Kamis / Jumat / Shift 2).
    pjBlokShift() {
      const [y, m, d] = this.pjTgl.split("-").map(Number);
      const jumat = new Date(y, m - 1, d).getDay() === 5, s2 = this.pjShift === "2", out = [];
      for (let n = 1; n <= (s2 ? 10 : DKD_TOTAL_BLOCKS); n++) {
        const sch = DKD_TIME_TABLE[n]; const w = sch && (s2 ? sch.shift2 : (jumat ? sch.jumat1 : sch.senKam1));
        if (!w) continue;
        const sm = dkdTimeToMinutes(w[0]), em = dkdTimeToMinutes(w[1]);
        const awal = new Date(y, m - 1, d + (s2 && sm < 12 * 60 ? 1 : 0), Math.floor(sm / 60), sm % 60, 0, 0);
        out.push({ n, awal, akhir: new Date(awal.getTime() + (((em - sm) + 1440) % 1440) * 60000) });
      }
      return out;
    },
    // Blok terisi = sudah ada baris produksi yang Waktu Awal-nya jatuh di blok itu
    pjBlokTerisi(blk) {
      // Terisi = ada baris produksi yang Waktu Awal-nya di dalam blok, ATAU rentang barisnya menutupi/menimpa blok itu
      // (baris yang menimpa blok dianggap mengisinya).
      return this.pjBaris.some((b) => b.kat === "0" && b.awal && b.akhir && (() => {
        const t = this.pjWaktu(b.awal, false, b.awalTgl), z = this.pjWaktu(b.akhir, true, b.akhirTgl);
        return (t >= blk.awal && t < blk.akhir) || (t < blk.akhir && z > blk.awal);
      })());
    },
    pjBlokBerikut() {
      // Baris baru SELALU setelah kegiatan terakhir: blok yang berakhir sebelum Waktu Akhir terakhir dilewati.
      const terakhir = this.pjAkhirTerakhir();
      const kosong = this.pjBlokShift().filter((blk) => !this.pjBlokTerisi(blk) && (!terakhir || blk.akhir > terakhir));
      if (!kosong.length) return null;
      const now = new Date();
      return kosong.find((blk) => blk.awal <= now) || kosong[0];
    },
    // Kalau waktu t jatuh di JEDA antar blok (mis. 04:15 setelah blok 8, sebelum blok 9 jam 05:00),
    // Waktu Awal berikutnya mulai dari awal blok berikutnya (05:00), bukan dari t.
    pjLompatJeda(t) {
      const bl = this.pjBlokShift();
      if (bl.some((b) => t >= b.awal && t < b.akhir)) return t;
      const next = bl.find((b) => b.awal > t);
      const prev = bl.filter((b) => b.akhir <= t).pop();
      return next && prev ? next.awal : t;
    },
    pjAkhirTerakhir() { // Waktu Akhir paling akhir di antara semua baris (Date) atau null
      let mx = null;
      this.pjBaris.forEach((b) => { if (b.akhir) { const t = this.pjWaktu(b.akhir, true, b.akhirTgl); if (!mx || t > mx) mx = t; } });
      return mx;
    },
    pjIsiProduksi(i) {
      const b = this.pjBaris[i], blk = this.pjBlokBerikut();
      if (!blk) { this.flash("Semua blok Dekidaka sudah terisi.", true); return false; }
      let awal = blk.awal;
      if (b.awal) { const w = this.pjWaktu(b.awal, false, b.awalTgl); if (w >= blk.awal && w < blk.akhir) awal = w; else if (w < blk.awal) awal = w; }
      this.pjBaris.forEach((x) => { // kegiatan non-produksi yang berakhir di dalam blok ini -> produksi mulai setelahnya
        if (x === b || !x.akhir) return;
        const t = this.pjWaktu(x.akhir, true, x.akhirTgl); if (t > awal && t < blk.akhir) awal = t;
      });
      b.awal = this.pjHHMM(awal); b.awalTgl = this.pjIso(awal);
      b.akhir = this.pjHHMM(blk.akhir); b.akhirTgl = this.pjIso(blk.akhir);
      this.pjUbah(b); this.pjCek(b); return true;
    },
    pjIsiNonProduksi(i) { // Kat. 3: mulai dari akhir kegiatan terakhir, atau awal shift
      const b = this.pjBaris[i]; const t = this.pjAkhirTerakhir() || this.pjRentangShift().a;
      b.awal = this.pjHHMM(t); b.awalTgl = this.pjIso(t); this.pjUbah(b);
    },
    pjPickDurasi(n) {
      const q = this.pjPick; if (!q) return; n = Number(n); if (!(n > 0)) return;
      const b = this.pjBaris[q.i]; if (!b.awal) return;
      const wk = new Date(this.pjWaktu(b.awal, false, b.awalTgl).getTime() + n * 60000);
      q.h = String(wk.getHours()).padStart(2, "0"); q.m = String(wk.getMinutes()).padStart(2, "0");
      q.tgl = this.pjIso(wk); q.manual = q.tgl !== this.pjIso(this.pjWaktu(q.h + ":" + q.m, true));
    },
    pjPeringatan() {
      const l = []; this.pjBaris.forEach((b, i) => { if (b.warn) l.push("Baris " + (i + 1) + ": " + b.warn); }); return l;
    },
    pjTotal(k) { return this.pjBaris.reduce((a, b) => a + (Number(b[k]) || 0), 0); },
    pjKosong(b) { return !b.part && ["qty", "repair", "dandori"].every((k) => b[k] === "" || b[k] === null); },

    // ---- buka form: tombol "Mulai Produksi" / Edit dari riwayat ----
    pjSegarkanForm(scroll) {
      this.pjOpen = true; this.pjMuat();
      if (scroll) this.$nextTick(() => { const el = document.getElementById("pj-form"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); });
    },
    pjMulai(stationId, plan) {
      if (this.pjDirty && this.pjOpen && !confirm("Ada isian yang belum disimpan di form. Buang dan lanjut?")) return;
      const now = new Date();
      this.pjStasiun = stationId; this.pjTgl = this.hariProduksiSekarang(); this.pjShift = this.pjShiftDari(now);
      this.pjSorotId = null; this.pjPlanId = null; this.pjAuto = true; this.pjEdit = false;
      this.pjSegarkanForm(true);
      if (!plan) plan = (this.planningForStation(stationId) || []).find((p) => p.status !== "selesai") || null;
      if (plan) this.pjPlanId = plan.id;
    },
    pjBuka(row, tabel) {
      if (this.pjDirty && this.pjOpen && !confirm("Ada isian yang belum disimpan di form. Buang dan lanjut?")) return;
      const stationId = row.stasiun || "_single";
      if (this.stationConfig.mode === "variant" && row.stasiun) {
        if (this.stationConfig.variants.lama.includes(row.stasiun)) this.setTandemVariant("lama");
        else if (this.stationConfig.variants.baru.includes(row.stasiun)) this.setTandemVariant("baru");
      }
      this.pjStasiun = stationId; this.pjTgl = this.hariProduksiBaris(row);
      this.pjShift = this.pjShiftDari(new Date(row.waktu_awal)); this.pjSorotId = row.id; this.pjPlanId = null; this.pjAuto = false; this.pjEdit = true;
      this.tab = "produksi_new";
      this.pjSegarkanForm(true);
    },

    // ---- jeda (gap) antar baris: tanyakan jenis non-produksi ----
    pjCariGap() {
      const isi = this.pjBaris.filter((b) => b.awal && b.akhir && (b.id || !this.pjKosong(b))).map((b) => {
        const wa = this.pjWaktu(b.awal, false, b.awalTgl); const wk = this.pjWaktu(b.akhir, true, b.akhirTgl); if (wk <= wa) return null;
        return { wa, wk };
      }).filter(Boolean).sort((x, y) => x.wa - y.wa);
      const gaps = [];
      for (let i = 1; i < isi.length; i++) {
        const a = isi[i - 1].wk, z = isi[i].wa;
        const menit = Math.round((z - a) / 60000) - computeBreakMinutes(a.toISOString(), z.toISOString());
        if (menit >= 1) gaps.push({ awal: this.pjHHMM(a), akhir: this.pjHHMM(z), a: a.toISOString(), z: z.toISOString(), menit, nama: "" });
      }
      return gaps;
    },
    pjOverlap() {
      const isi = this.pjBaris.map((b, i) => ({ b, i })).filter((x) => x.b.awal && x.b.akhir && (x.b.id || !this.pjKosong(x.b))).map((x) => {
        const wa = this.pjWaktu(x.b.awal, false, x.b.awalTgl); const wk = this.pjWaktu(x.b.akhir, true, x.b.akhirTgl); if (wk <= wa) return null;
        return { i: x.i, wa, wk };
      }).filter(Boolean).sort((x, y) => x.wa - y.wa);
      for (let k = 1; k < isi.length; k++) if (isi[k].wa < isi[k - 1].wk) return "Baris " + (isi[k - 1].i + 1) + " dan " + (isi[k].i + 1) + " jamnya tumpang tindih.";
      return "";
    },
    async pjSimpan() {
      if (this.pjSaving) return;
      const num = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
      const tulis = [], ubah = [], non = [], nonUbah = [];
      for (let i = 0; i < this.pjBaris.length; i++) {
        const b = this.pjBaris[i];
        if (!b.id && this.pjKosong(b)) continue;
        if (b.id && !b.ubah) continue; // baris lama yang tidak diubah: biarkan apa adanya
        const no = "Baris " + (i + 1) + ": ";
        if (b.kat !== "0" && b.kat !== "3") { this.flash(no + "kolom Kat. wajib diisi 0 atau 3.", true); return; }
        if (!b.awal || !b.akhir) { this.flash(no + "Waktu Awal & Akhir wajib diisi.", true); return; }
        if (!b.part) { this.flash(no + (b.kat === "3" ? "jenis Non-Produksi" : "Part Number") + " belum dipilih.", true); return; }
        this.pjCek(b); if (b.err) { this.flash(no + b.err, true); return; }
        const wa = this.pjWaktu(b.awal, false, b.awalTgl); const wk = this.pjWaktu(b.akhir, true, b.akhirTgl);
        const waI = wa.toISOString(), wkI = wk.toISOString();
        if (b.kat === "3") {
          const pl = { waktu_awal: waI, waktu_akhir: wkI, part_ke: b.part, keterangan: b.part };
          if (!b.id) non.push({ mesin: machineKey, stasiun: this.dbStasiun(this.pjStasiun), kategori: "OTHER", part_dari: null, ...pl });
          else if (b.ubah && b.tabel === "dandori_log") nonUbah.push({ id: b.id, p: pl });
          continue;
        }
        if (b.tabel === "dandori_log") continue; // baris non-produksi yang Kat.-nya diubah: tidak dipindah tabel
        if (b.qty === "" && b.dandori === "" && b.repair === "" && !b.id) { /* baris tanpa angka tetap disimpan (mis. baru mulai) */ }
        const extra = { ...(b.asliExtra || {}), input: "perjam", kategori_kerja: "0" };
        if (!b.id) {
          const pm = (this.partNumberList || []).find((p) => p.value === b.part);
          tulis.push({
            mesin: machineKey, stasiun: this.dbStasiun(this.pjStasiun), waktu_awal: waI, waktu_akhir: wkI,
            part_number: b.part, qty: num(b.qty), manpower: pm && pm.std_mp ? Number(pm.std_mp) : null,
            repair: num(b.repair), dandori_menit: num(b.dandori) || 0, downtime_menit: 0,
            break_menit: computeBreakMinutes(waI, wkI), ng: null, extra,
          });
        } else if (b.ubah) {
          ubah.push({ id: b.id, p: { waktu_awal: waI, waktu_akhir: wkI, part_number: b.part, qty: num(b.qty), repair: num(b.repair),
            dandori_menit: num(b.dandori) || 0, break_menit: computeBreakMinutes(waI, wkI), extra } });
        }
      }
      const tmp = this.pjOverlap(); if (tmp) { this.flash(tmp + " Jam tidak boleh tumpang tindih.", true); return; }
      // Jeda antar baris: tanyakan dulu jenisnya (boleh diabaikan)
      if (!this.pjGapOk && !this.pjEdit) {
        const gaps = this.pjCariGap();
        if (gaps.length) { this.pjGap = gaps; this.flash("Ada jeda waktu antar baris — pilih jenisnya (atau abaikan), lalu Simpan lagi.", true); return; }
      }
      this.pjGap.forEach((g) => { if (g.nama) non.push({ mesin: machineKey, stasiun: this.dbStasiun(this.pjStasiun), kategori: "OTHER", part_dari: null, waktu_awal: g.a, waktu_akhir: g.z, part_ke: g.nama, keterangan: g.nama }); });
      if (!tulis.length && !ubah.length && !non.length && !nonUbah.length) { this.flash("Tidak ada perubahan untuk disimpan."); return; }
      this.pjSaving = true;
      let gagal = 0, antre = 0;
      try {
        for (const t of tulis) {
          try {
            if (!navigator.onLine) throw new Error("offline");
            t.client_ref = genClientRef();
            const { error } = await insertIdempotent("production_log", t);
            if (error) throw error;
          } catch (err) {
            if (isNetworkError(err) || err.message === "offline") { enqueueOffline("production_log", t); antre++; }
            else { gagal++; this.flash("Gagal menyimpan: " + (err.message || err), true); }
          }
        }
        for (const u of ubah) {
          const { error } = await supabaseClient.from("production_log").update(u.p).eq("id", u.id);
          if (error) { gagal++; this.flash("Gagal update: " + error.message, true); }
        }
        for (const n of non) await this.saveNonProduksiRow(n);
        for (const u of nonUbah) {
          const { error } = await supabaseClient.from("dandori_log").update(u.p).eq("id", u.id);
          if (error) { gagal++; this.flash("Gagal update non-produksi: " + error.message, true); }
        }
        if (!gagal) {
          // Plan produksi: otomatis "selesai" kalau Part Number-nya sudah tersimpan
          const partTersimpan = new Set(tulis.concat(ubah.map((u) => u.p)).map((t) => t.part_number));
          const selesai = (this.planningForStation(this.pjStasiun) || []).filter((p) => p.status !== "selesai" && partTersimpan.has(p.part_number));
          for (const p of selesai) await supabaseClient.from("production_planning").update({ status: "selesai" }).eq("id", p.id);
          this.flash(antre ? "Tidak ada jaringan — " + antre + " baris disimpan di HP, disinkron otomatis nanti." : "Data produksi tersimpan.");
          this.pjDirty = false; this.pjEdit = false;
        }
        if (antre) this.refreshPendingCount();
        await Promise.all([this.fetchProduction(), this.fetchNonProduksi(), this.fetchPlanning()]);
        if (!gagal) this.pjMuat();
        this.refreshLoadedPerf();
      } finally { this.pjSaving = false; }
    },
    // ---- SIMPAN OTOMATIS per baris (di luar mode Edit) ----
    pjJadwalSimpan(b) {
      if (this.pjEdit) return;
      this.pjCek(b);
      window.__pjT = window.__pjT || {};
      clearTimeout(window.__pjT[b.k]);
      window.__pjT[b.k] = setTimeout(() => { delete window.__pjT[b.k]; this.pjSimpanBaris(b); }, 700);
      this.pjStatus = b.err ? "Belum tersimpan — " + b.err : "Menyimpan...";
    },
    async pjSimpanBaris(b) {
      if (this.pjEdit || !b.ubah) return;
      if (b.saving) { b.ulang = true; return; }
      this.pjCek(b);
      if (b.err || !b.kat || !b.awal || !b.akhir || !b.part) { this.pjStatus = "Belum tersimpan — " + (b.err || (!b.awal ? "Waktu Awal belum diisi." : !b.akhir ? "Waktu Akhir belum diisi." : "baris belum lengkap.")); return; }
      const tmp = this.pjOverlap(); if (tmp) { this.pjStatus = "Belum tersimpan — " + tmp + " Jam tidak boleh tumpang tindih."; this.flash(tmp + " Jam tidak boleh tumpang tindih.", true); return; }
      const non = b.kat === "3";
      if (b.id && non !== (b.tabel === "dandori_log")) { b.err = "Kategori baris yang sudah tersimpan tidak bisa diganti."; this.pjStatus = "Belum tersimpan — " + b.err; return; }
      const num = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
      const wa = this.pjWaktu(b.awal, false, b.awalTgl).toISOString(), wk = this.pjWaktu(b.akhir, true, b.akhirTgl).toISOString();
      const ver = b.v; b.saving = true; this.pjSibuk++; this.pjStatus = "Menyimpan..."; let ok = false;
      try {
        if (non) {
          const pl = { waktu_awal: wa, waktu_akhir: wk, part_ke: b.part, keterangan: b.part };
          if (b.id) {
            const { error } = await supabaseClient.from("dandori_log").update(pl).eq("id", b.id); if (error) throw error;
          } else {
            const t = { mesin: machineKey, stasiun: this.dbStasiun(this.pjStasiun), kategori: "OTHER", part_dari: null, ...pl, created_by: this.session.user.id, client_ref: genClientRef() };
            if (!navigator.onLine) throw new Error("offline");
            const { data, error } = await insertIdempotent("dandori_log", t); if (error) throw error;
            b.id = data.id; b.tabel = "dandori_log";
          }
        } else {
          const extra = { ...(b.asliExtra || {}), input: "perjam", kategori_kerja: "0" };
          if (b.id) {
            const { error } = await supabaseClient.from("production_log").update({ waktu_awal: wa, waktu_akhir: wk, part_number: b.part, qty: num(b.qty), repair: num(b.repair),
              dandori_menit: num(b.dandori) || 0, break_menit: computeBreakMinutes(wa, wk), extra }).eq("id", b.id);
            if (error) throw error;
          } else {
            const pm = (this.partNumberList || []).find((p) => p.value === b.part);
            const t = { mesin: machineKey, stasiun: this.dbStasiun(this.pjStasiun), waktu_awal: wa, waktu_akhir: wk, part_number: b.part, qty: num(b.qty),
              manpower: pm && pm.std_mp ? Number(pm.std_mp) : null, repair: num(b.repair), dandori_menit: num(b.dandori) || 0, downtime_menit: 0,
              break_menit: computeBreakMinutes(wa, wk), ng: null, extra, client_ref: genClientRef() };
            if (!navigator.onLine) throw new Error("offline");
            const { data, error } = await insertIdempotent("production_log", t); if (error) throw error;
            b.id = data.id; b.tabel = "production_log"; b.asliExtra = extra;
          }
          const pl = (this.planningForStation(this.pjStasiun) || []).filter((p) => p.status !== "selesai" && p.part_number === b.part);
          for (const p of pl) await supabaseClient.from("production_planning").update({ status: "selesai" }).eq("id", p.id);
        }
        ok = true;
      } catch (err) {
        if (isNetworkError(err) || err.message === "offline") {
          this.pjStatus = "Tidak ada jaringan — belum tersimpan. Sambungkan internet lalu ubah/ketuk baris lagi.";
        } else { this.pjStatus = "Gagal menyimpan: " + (err.message || err); this.flash(this.pjStatus, true); }
      } finally { b.saving = false; }
      if (!ok) { this.pjSibuk--; return; }
      if (b.v !== ver) { this.pjSibuk--; return this.pjSimpanBaris(b); } // ada perubahan saat menyimpan: simpan lagi (update baris yang sama)
      b.ubah = false;
      this.pjDirty = this.pjBaris.some((x) => x.ubah);
      this.pjStatus = this.pjDirty ? "Baris ini tersimpan — ada baris lain yang belum lengkap." : "✓ Tersimpan otomatis";
      try { await Promise.all([this.fetchProduction(), this.fetchNonProduksi(), this.fetchPlanning()]); this.refreshLoadedPerf(); }
      finally { this.pjSibuk--; } // baru sekarang form boleh dimuat ulang (semua data sudah lengkap)
    },
    async pjTutup() {
      const tm = window.__pjT || {};
      const rows = this.pjBaris.filter((x) => tm[x.k]);
      Object.keys(tm).forEach((k) => { clearTimeout(tm[k]); delete tm[k]; });
      if (!this.pjEdit) { for (const b of rows) await this.pjSimpanBaris(b); }
      if (this.pjDirty && !confirm(this.pjEdit ? "Tutup form? Perubahan yang belum disimpan akan hilang." : "Ada baris yang belum lengkap dan belum tersimpan. Tutup dan buang baris itu?")) return;
      this.pjOpen = false; this.pjDirty = false; this.pjEdit = false; this.pjStatus = "";
      this._pjDepanKunci = ""; this.pjDepanSegarkan();
    },
    pjBatalEdit() { this.pjEdit = false; this.pjDirty = false; this.pjStatus = ""; this.pjMuat(); },
    pjGanti() { this.pjAuto = false; this.pjMuat(); },
    produksiNewPartOptions: [],
    async fetchProduksiPartNumberOptions() {
      const modelNames = (this.ngModelList || []).map((m) => m.model).filter(Boolean);
      if (!modelNames.length) { this.produksiNewPartOptions = []; return; }
      const { data, error } = await supabaseClient.from("ng_model_parts").select("part_no").in("model", modelNames);
      if (error) { this.flash("Gagal memuat Part Number (NG Inline): " + error.message, true); return; }
      const uniq = [...new Set((data || []).map((r) => r.part_no).filter(Boolean))].sort();
      this.produksiNewPartOptions = uniq;

      // Auto-sync ke tabel part_numbers (Master Data) supaya Std CT & Target
      // P.Eff bisa diisi admin di sana, dan dipakai buat kalkulasi Earned/P.Eff.
      const existingValues = new Set(this.partNumberList.map((p) => p.value));
      const missing = uniq.filter((v) => !existingValues.has(v));
      if (missing.length) {
        const rows = missing.map((v) => ({ mesin: machineKey, value: v }));
        const { error: syncErr } = await supabaseClient.from("part_numbers")
          .upsert(rows, { onConflict: "mesin,value", ignoreDuplicates: true });
        if (!syncErr) await this.fetchPartNumbers();
      }
    },
    stdCtForPartNew(partNumber) {
      const p = this.partNumberList.find((x) => x.value === partNumber);
      return p && p.std_ct ? Number(p.std_ct) : 0;
    },
    stdMpForPartNew(partNumber) {
      const p = this.partNumberList.find((x) => x.value === partNumber);
      return p && p.std_mp ? Number(p.std_mp) : 0;
    },
    isNonProduksiSelected(partNumberValue) {
      if (!partNumberValue) return false;
      return this.nonProduksiTypeList.some((n) => n.nama === partNumberValue);
    },

    // ---- Kalkulasi otomatis (dipakai utk form yang lagi diisi & baris tersimpan) ----
    // 1. Earned = Qty x Std CT x Std MP / 60
    produksiNewEarned(row) {
      const qty = Number(row.qty) || 0;
      const ct = this.stdCtForPartNew(row.part_number);
      const mp = this.stdMpForPartNew(row.part_number);
      if (!qty || !ct || !mp) return null;
      return (qty * ct * mp) / 60;
    },
    // 2. Operation Min = ((Waktu Akhir - Waktu Awal) - Break) x Std MP
    produksiNewOperationMin(row) {
      if (!row.waktu_awal || !row.waktu_akhir) return null;
      const ms = new Date(row.waktu_akhir) - new Date(row.waktu_awal);
      if (Number.isNaN(ms) || ms <= 0) return null;
      const mp = this.stdMpForPartNew(row.part_number);
      if (!mp) return null;
      const diffMenit = ms / 60000;
      const breakMenit = Number(row.break_menit) || 0;
      return (diffMenit - breakMenit) * mp;
    },
    // 3. Workmin = Operation Min - Waktu Problem - Dandori
    produksiNewWorkmin(row) {
      const op = this.produksiNewOperationMin(row);
      if (op === null) return null;
      const waktuProblem = Number(row.waktu_problem_menit) || 0;
      const dandori = Number(row.dandori_menit) || 0;
      return op - waktuProblem - dandori;
    },
    // 4. P.Eff = Earned / Operation Min (desimal, tanpa dikali 100)
    produksiNewPeff(row) {
      const earned = this.produksiNewEarned(row);
      const op = this.produksiNewOperationMin(row);
      if (earned === null || op === null || op === 0) return null;
      return earned / op;
    },
    // Waktu Dibutuhkan = Earned + Waktu Problem + Dandori (dipakai P.Eff Seharusnya)
    produksiNewWaktuDibutuhkan(row) {
      const earned = this.produksiNewEarned(row);
      if (earned === null) return null;
      const waktuProblem = Number(row.waktu_problem_menit) || 0;
      const dandori = Number(row.dandori_menit) || 0;
      return earned + waktuProblem + dandori;
    },
    // 5. P.Eff Seharusnya = Earned / Waktu Dibutuhkan (desimal)
    produksiNewPeffSeharusnya(row) {
      const earned = this.produksiNewEarned(row);
      const waktuDibutuhkan = this.produksiNewWaktuDibutuhkan(row);
      if (earned === null || waktuDibutuhkan === null || waktuDibutuhkan === 0) return null;
      return earned / waktuDibutuhkan;
    },
    // 6. Straightpass = 1 - (Total Repair / Qty) (tampil sebagai %)
    produksiNewStraightpass(row) {
      const qty = Number(row.qty) || 0;
      if (!qty) return null;
      const totalRepair = Number(row.total_repair_menit) || 0;
      return (1 - (totalRepair / qty)) * 100;
    },
    // 7. Cek kewajaran Qty vs waktu bersih yang ada (Workmin), khusus kalau
    //    ada Waktu Problem (downtime) yang ke-link. Ini nangkep kasus: Qty
    //    ditulis di awal / sebelum tau ada problem mesin, terus problem itu
    //    di-link belakangan dari tab Downtime -- Qty-nya sendiri TIDAK
    //    otomatis berkurang (cuma Waktu Problem yang ke-update), jadi bisa
    //    keliatan "kepenuhan" dibanding waktu kerja bersih yang tersisa.
    //    Tidak memblokir simpan -- cuma pengingat visual buat operator/leader
    //    supaya dicek ulang manual.
    produksiNewQtyIssue(row) {
      const waktuProblem = Number(row.waktu_problem_menit) || 0;
      if (waktuProblem <= 0) return null; // gak ada downtime ke-link -> gak perlu cek
      const earned = this.produksiNewEarned(row);
      const workmin = this.produksiNewWorkmin(row);
      if (earned === null || workmin === null) return null;
      if (workmin < 0) {
        return "Total Waktu Problem + Dandori melebihi waktu yang tersedia di sesi ini. Cek lagi Waktu Awal/Akhir atau downtime yang ke-link.";
      }
      if (earned > workmin) {
        return "Qty ini butuh waktu kerja lebih besar dari waktu bersih yang tersisa setelah dikurangi Waktu Problem & Dandori. Kemungkinan Qty belum disesuaikan dengan problem yang terjadi -- cek & update kalau perlu.";
      }
      return null;
    },

    // ---- CRUD ----
    editProduksiNew(row) {
      this.produksiNewEditingId = row.id;
      this.produksiNewForm = {
        waktu_awal: toLocalInput(row.waktu_awal), waktu_akhir: toLocalInput(row.waktu_akhir),
        part_number: row.part_number || "", qty: row.qty ?? "",
        break_menit: row.break_menit ?? "", dandori_menit: row.dandori_menit ?? "",
        waktu_problem_menit: row.waktu_problem_menit ?? 0, total_repair_menit: row.total_repair_menit ?? "",
      };
      this.tab = "produksi_new";
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    cancelEditProduksiNew() {
      this.produksiNewEditingId = null;
      this.produksiNewForm = this.freshProduksiNewForm();
    },
    async saveProduksiNew() {
      const f = this.produksiNewForm;
      if (!f.waktu_awal || !f.waktu_akhir) { this.flash("Waktu Awal dan Waktu Akhir wajib diisi.", true); return; }
      if (new Date(f.waktu_akhir) <= new Date(f.waktu_awal)) { this.flash("Waktu Akhir harus setelah Waktu Awal.", true); return; }
      if (!f.part_number) { this.flash("Part Number wajib dipilih.", true); return; }
      const isNonProduksi = this.isNonProduksiSelected(f.part_number);
      if (!isNonProduksi && (f.qty === "" || Number(f.qty) <= 0)) { this.flash("Qty wajib diisi.", true); return; }

      // waktu_problem_menit SENGAJA tidak dikirim di sini -- itu dipegang penuh
      // oleh trigger database, disinkron otomatis dari Downtime yang di-link
      // (lihat migration_downtime_link_produksi_new.sql). Insert baru default 0.
      const payload = {
        mesin: machineKey,
        waktu_awal: new Date(f.waktu_awal).toISOString(),
        waktu_akhir: new Date(f.waktu_akhir).toISOString(),
        part_number: f.part_number,
        qty: f.qty === "" ? null : Number(f.qty),
        break_menit: f.break_menit === "" ? 0 : Number(f.break_menit),
        dandori_menit: f.dandori_menit === "" ? 0 : Number(f.dandori_menit),
        total_repair_menit: f.total_repair_menit === "" ? 0 : Number(f.total_repair_menit),
      };

      this.produksiNewSaving = true;
      try {
        if (this.produksiNewEditingId) {
          payload.updated_by = this.session.user.id;
          const { error } = await supabaseClient.from("production_log_new").update(payload).eq("id", this.produksiNewEditingId);
          if (error) throw error;
          this.flash("Data Input Produksi diperbarui.");
        } else {
          payload.created_by = this.session.user.id;
          payload.client_ref = genClientRef();
          try {
            if (!navigator.onLine) throw new Error("offline");
            const { error } = await insertIdempotent("production_log_new", payload);
            if (error) throw error;
          } catch (insertErr) {
            // Sinyal putus -> simpan di antrean offline HP, disinkron
            // otomatis begitu online lagi (sama seperti alur produksi lama).
            // Edit data tetap butuh koneksi (tidak diantrekan).
            if (!isNetworkError(insertErr)) throw insertErr;
            enqueueOffline("production_log_new", payload);
            this.refreshPendingCount();
            this.cancelEditProduksiNew();
            this.flash("Tidak ada jaringan — data disimpan di HP, disinkron otomatis nanti.");
            return;
          }
          this.flash("Data Input Produksi tersimpan.");
        }
        this.cancelEditProduksiNew();
        await this.fetchProduksiNew();
      } catch (err) {
        this.flash("Gagal menyimpan: " + (err.message || err), true);
      } finally {
        this.produksiNewSaving = false;
      }
    },
    async deleteProduksiNew(id) {
      if (!confirm("Hapus data ini?")) return;
      const { error } = await supabaseClient.from("production_log_new").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      if (this.produksiNewEditingId === id) this.cancelEditProduksiNew();
      await this.fetchProduksiNew();
    },

    async onModelChangeNg() {
      // reset field turunan tiap kali Model diganti
      this.ngForm.part_number = ""; this.ngForm.area_id = ""; this.ngForm.area = ""; this.ngForm.ng_proses = ""; this.ngForm.harga = 0;
      this.ngPartNoList = []; this.ngAreaOptions = [];
      if (!this.ngForm.model) return;

      const [partRes, areaRes] = await Promise.all([
        supabaseClient.from("ng_model_parts").select("id, part_no").eq("model", this.ngForm.model).order("part_no"),
        supabaseClient.from("ng_model_areas").select("id, area, ng_proses, harga").eq("mesin", machineKey).eq("model", this.ngForm.model).order("area"),
      ]);
      if (partRes.error) { this.flash("Gagal memuat Part No: " + partRes.error.message, true); return; }
      if (areaRes.error) { this.flash("Gagal memuat Area: " + areaRes.error.message, true); return; }

      this.ngPartNoList = partRes.data;
      // Kalau ada Area dengan nama sama tapi NG Proses beda, tampilkan
      // label "Area (NG Proses)" biar bisa dibedakan di dropdown.
      const nameCount = {};
      areaRes.data.forEach((a) => { nameCount[a.area] = (nameCount[a.area] || 0) + 1; });
      this.ngAreaOptions = areaRes.data.map((a) => ({
        ...a,
        label: nameCount[a.area] > 1 ? `${a.area} (${a.ng_proses})` : a.area,
      }));
    },
    onAreaChangeNg() {
      const sel = this.ngAreaOptions.find((a) => a.id === this.ngForm.area_id);
      this.ngForm.area = sel ? sel.area : "";
      this.ngForm.ng_proses = sel ? sel.ng_proses : "";
      this.ngForm.harga = sel ? Number(sel.harga || 0) : 0;
    },
    // Value = Qty x Harga (harga otomatis dari Area yang dipilih).
    ngValue(f) {
      const qty = Number(f.qty) || 0;
      const harga = Number(f.harga) || 0;
      return qty * harga;
    },
    async onNgFotoSelected(evt) {
      const rawFile = evt.target.files && evt.target.files[0];
      if (!rawFile) { this.ngFotoFile = null; this.ngFotoPreviewUrl = ""; return; }
      if (this.ngFotoPreviewUrl) URL.revokeObjectURL(this.ngFotoPreviewUrl);
      this.ngFotoCompressing = true;
      try {
        this.ngFotoFile = await compressImageFile(rawFile);
      } catch (e) {
        console.error("Gagal kompres foto NG Inline, pakai file asli:", e);
        this.ngFotoFile = rawFile; // jangan sampai gagal kompres bikin tidak bisa upload sama sekali
      } finally {
        this.ngFotoCompressing = false;
      }
      this.ngFotoPreviewUrl = URL.createObjectURL(this.ngFotoFile);
    },
    resetNgForm() {
      this.ngForm = { tanggal: localDateStr(new Date()), jam: localTimeStr(new Date()), type_ng: "", pic: this.profile?.full_name || "", model: "", part_number: "", area_id: "", area: "", ng_proses: "", qty: "", harga: 0, ng_kategori: "", reason: "" };
      this.ngPartNoList = []; this.ngAreaOptions = [];
      this.ngPartLocked = false; this.ngPartHint = "";
      if (this.ngFotoPreviewUrl) URL.revokeObjectURL(this.ngFotoPreviewUrl);
      this.ngFotoFile = null; this.ngFotoPreviewUrl = ""; this.ngExistingFotoUrl = "";
      this.editingNgId = null;
      if (this.$refs.ngFotoInput) this.$refs.ngFotoInput.value = "";
      this.syncNgPartFromProduction();
    },
    // ================= Auto-isi Part No NG Inline dari Input Produksi =================
    // Supaya Part No NG Inline tidak pernah beda sendiri dari yang lagi
    // diproduksi jam segitu (lihat trigger link_ng_inline_to_produksi di
    // migration_ng_repair_link_produksi.sql -- ini versi frontend-nya,
    // dipanggil tiap Tanggal/Jam berubah).
    ngPartLocked: false,
    ngPartHint: "",
    async syncNgPartFromProduction() {
      const iso = tanggalJamToIso(this.ngForm.tanggal, this.ngForm.jam);
      if (!iso) { this.ngPartLocked = false; this.ngPartHint = ""; return; }

      const { data: prod, error } = await supabaseClient
        .from("production_log")
        .select("part_number")
        .eq("mesin", machineKey)
        .lte("waktu_awal", iso)
        .gte("waktu_akhir", iso)
        .order("waktu_awal", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !prod || !prod.part_number) {
        this.ngForm.model = ""; this.ngForm.part_number = "";
        this.ngPartLocked = false;
        this.ngPartHint = "Tidak ada Input Produksi pada jam ini -- data tidak bisa disimpan. Cek kembali Tanggal & Jam.";
        return;
      }

      const { data: mp } = await supabaseClient
        .from("ng_model_parts")
        .select("model, part_no")
        .eq("part_no", prod.part_number)
        .limit(1)
        .maybeSingle();

      if (!mp) {
        this.ngForm.model = ""; this.ngForm.part_number = "";
        this.ngPartLocked = false;
        this.ngPartHint = `Input Produksi jam ini pakai Part No "${prod.part_number}", tapi belum terdaftar di Master NG -- data tidak bisa disimpan. Hubungi admin untuk daftarkan Part No ini dulu.`;
        return;
      }

      if (this.ngForm.model !== mp.model) {
        this.ngForm.model = mp.model;
        await this.onModelChangeNg();
      }
      this.ngForm.part_number = mp.part_no;
      this.ngPartLocked = true;
      this.ngPartHint = `Otomatis dari Input Produksi jam ${this.ngForm.jam} (${mp.part_no}).`;
    },
    async editNgInline(row) {
      this.editingNgId = row.id;
      this.ngPartLocked = false; this.ngPartHint = "";
      this.ngForm = {
        tanggal: row.tanggal, jam: row.jam || localTimeStr(new Date()), type_ng: row.type_ng, pic: row.pic, model: row.model,
        part_number: row.part_number, area_id: "", area: row.area, ng_proses: row.ng_proses,
        qty: row.qty, harga: Number(row.value || 0) / (Number(row.qty) || 1), ng_kategori: row.ng_kategori, reason: row.reason,
      };
      if (this.ngFotoPreviewUrl) URL.revokeObjectURL(this.ngFotoPreviewUrl);
      this.ngFotoFile = null; this.ngFotoPreviewUrl = "";
      this.ngExistingFotoUrl = row.foto_url;
      if (this.$refs.ngFotoInput) this.$refs.ngFotoInput.value = "";

      // muat ulang daftar Part No & Area buat model ini, lalu cocokkan
      // area_id yang sesuai (biar dropdown Area kepilih otomatis).
      const [partRes, areaRes] = await Promise.all([
        supabaseClient.from("ng_model_parts").select("id, part_no").eq("model", row.model).order("part_no"),
        supabaseClient.from("ng_model_areas").select("id, area, ng_proses, harga").eq("mesin", machineKey).eq("model", row.model).order("area"),
      ]);
      if (partRes.error) { this.flash("Gagal memuat Part No: " + partRes.error.message, true); return; }
      if (areaRes.error) { this.flash("Gagal memuat Area: " + areaRes.error.message, true); return; }
      this.ngPartNoList = partRes.data;
      const nameCount = {};
      areaRes.data.forEach((a) => { nameCount[a.area] = (nameCount[a.area] || 0) + 1; });
      this.ngAreaOptions = areaRes.data.map((a) => ({
        ...a,
        label: nameCount[a.area] > 1 ? `${a.area} (${a.ng_proses})` : a.area,
      }));
      const matchArea = this.ngAreaOptions.find((a) => a.area === row.area && a.ng_proses === row.ng_proses);
      this.ngForm.area_id = matchArea ? matchArea.id : "";
      // Harga dari master (bukan dari hasil bagi row.value/qty) supaya akurat
      // kalau harga master sudah sempat diubah setelah data lama disimpan.
      if (matchArea) this.ngForm.harga = Number(matchArea.harga || 0);

      // scroll ke form biar kelihatan lagi ngedit apa
      this.$nextTick(() => { document.querySelector('[x-show="tab === \'ng_inline\'"]')?.scrollIntoView({ behavior: "smooth", block: "start" }); });
    },
    cancelEditNgInline() {
      this.resetNgForm();
    },
    async saveNgInline() {
      const f = this.ngForm;
      const isEditing = !!this.editingNgId;
      const hasFoto = this.ngFotoFile || (isEditing && this.ngExistingFotoUrl);
      if (!f.part_number) {
        this.flash(this.ngPartHint || "Part No belum terisi -- pastikan Tanggal & Jam berada dalam jam Input Produksi.", true); return;
      }
      if (!f.tanggal || !f.jam || !f.type_ng || !f.pic || !f.model || !f.area_id || !f.ng_proses || !f.qty || !f.ng_kategori || !(f.reason || "").trim() || !hasFoto) {
        this.flash("Semua kolom wajib diisi, termasuk foto.", true); return;
      }
      if (!navigator.onLine) {
        this.flash("NG Inline butuh koneksi internet — coba lagi saat online.", true); return;
      }
      this.ngSaving = true;
      try {
        let fotoUrl = isEditing ? this.ngExistingFotoUrl : "";
        if (this.ngFotoFile) {
          const ext = (this.ngFotoFile.name.split(".").pop() || "jpg").toLowerCase();
          const path = `${machineKey}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
          const { error: upErr } = await supabaseClient.storage.from("ng-inline-photos").upload(path, this.ngFotoFile);
          if (upErr) throw upErr;
          const { data: pub } = supabaseClient.storage.from("ng-inline-photos").getPublicUrl(path);
          fotoUrl = pub.publicUrl;
        }

        const payload = {
          mesin: machineKey, tanggal: f.tanggal, jam: f.jam, waktu_kejadian: tanggalJamToIso(f.tanggal, f.jam),
          type_ng: f.type_ng, model: f.model, pic: f.pic,
          part_number: f.part_number, area: f.area, ng_proses: f.ng_proses,
          qty: Number(f.qty), value: this.ngValue(f), ng_kategori: f.ng_kategori, reason: f.reason.trim(),
          foto_url: fotoUrl,
        };

        if (isEditing) {
          const { data, error } = await supabaseClient.from("ng_inline_log").update(payload).eq("id", this.editingNgId).select().single();
          if (error) throw error;
          const idx = this.ngInlineRows.findIndex((r) => r.id === this.editingNgId);
          if (idx !== -1) this.ngInlineRows[idx] = data;
          this.flash("NG Inline berhasil diupdate.");
        } else {
          payload.created_by = this.session.user.id;
          const { data, error } = await supabaseClient.from("ng_inline_log").insert(payload).select().single();
          if (error) throw error;
          this.ngInlineRows.unshift(data);
          this.flash("NG Inline berhasil disimpan.");
        }
        this.resetNgForm();
      } catch (err) {
        this.flash("Gagal simpan NG Inline: " + (err.message || err), true);
      } finally {
        this.ngSaving = false;
      }
      this.refreshLoadedPerf();
    },
    async deleteNgInline(id) {
      if (!confirm("Hapus data NG Inline ini?")) return;
      const { error } = await supabaseClient.from("ng_inline_log").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.ngInlineRows = this.ngInlineRows.filter((r) => r.id !== id);
      if (this.editingNgId === id) this.resetNgForm();
      this.refreshLoadedPerf();
    },

    // ================= REPAIR (klik titik di gambar -> popup) =================
    // Dashboard Line: tanggal & shift dikirim induk lewat postMessage
    // {repairSet:{tanggal, shift}}. Shift boleh kosong -> semua shift dipakai
    // (itu yang terjadi kalau kotak 3D dibuka dari halaman mesin sendiri).
    repairHeatShift: "",
    repairHeatDari: "",
    repairHeatSampai: "",
    repairSoloMulai() {
      window.addEventListener("message", (e) => {
        const st = e.data && e.data.repairSet;
        if (!st) return;
        // {dari, sampai} = rentang (tab Bulanan: sebulan penuh ditumpuk).
        // {tanggal}      = satu hari (Control Board & tab Harian).
        this.repairHeatDari = st.dari || "";
        this.repairHeatSampai = st.sampai || "";
        if (!st.dari && !st.tanggal) return;
        this.repairHeatTgl = st.tanggal || st.dari;
        this.repairHeatShift = st.shift ? String(st.shift) : "";
        this.muatRepairHeat(true);
      });
      try { window.parent.postMessage({ repairSiap: true, repair3dBuild: DKD_BUILD }, "*"); } catch (e) {}
    },
    // Jumlah Repair per titik (point_id) pada tanggal terpilih, lalu gambar ulang area di model.
    async muatRepairHeat(ganti) {
      const tgl = this.repairHeatTgl;
      if (!tgl) return;
      const tok = (this._rhTok = (this._rhTok || 0) + 1);
      try {
        let q = supabaseClient.from("repair_log").select("*").eq("mesin", machineKey);
        q = this.repairHeatDari && this.repairHeatSampai
          ? q.gte("tanggal", this.repairHeatDari).lt("tanggal", this.repairHeatSampai)   // rentang (sebulan)
          : q.eq("tanggal", tgl);                                                        // satu hari
        const { data, error } = await q.order("jam").limit(20000);
        if (error) throw error;
        if (tok !== this._rhTok) return;
        // Shift baris Repair diambil dari kolom jam: 07:00-19:30 Shift 1,
        // selebihnya Shift 2. Baris tanpa jam ikut ditampilkan supaya tidak hilang.
        const sh = this.repairHeatShift;
        const saring = sh
          ? (data || []).filter((r) => {
              if (!r.jam) return true;
              const [h, mn] = String(r.jam).split(":").map(Number);
              const t = (h || 0) * 60 + (mn || 0);
              return (t >= 420 && t < 1170 ? "1" : "2") === sh;
            })
          : (data || []);
        this.repairHariRows = saring;
        this.repairHeat = this.hitungRepairHeat(this.repairHariRows);
        const heat = this.repairHeat; let total = 0;
        saring.forEach((r) => { total += Number(r.qty) || 0; });
        this.muatRepairPic(saring);
        // Tanggal baru & model yang tampil tidak punya Repair, tapi model/part lain punya -> pindah ke part itu.
        if (ganti && !Object.keys(heat).length && (this.repairViews || []).length > 1) {
          const perView = {};
          this.repairHariRows.forEach((r) => { if (r.view_id) perView[r.view_id] = (perView[r.view_id] || 0) + (Number(r.qty) || 0); });
          const terbaik = Object.keys(perView).filter((v) => this.repairViews.some((x) => x.id === v) && v !== this.repairActiveViewId).sort((a, b) => perView[b] - perView[a])[0];
          if (terbaik) { await this.selectRepairView(terbaik); this.repairHeat = this.hitungRepairHeat(); }
        }
        try { window.parent.postMessage({ repairTotal: { tanggal: tgl, qty: total, titik: Object.keys(heat).length } }, "*"); } catch (e) {}
        if (this.repairKartu) this.bukaKartuRepair(this.repairKartu.pointId, true, this.repairKartu.ids);
        if (repairThreeState) this.rebuildRepairMarkers();
      } catch (e) { console.error("Gagal memuat titik Repair:", e); }
    },
    // Catatan Repair milik 1 titik: cocok lewat point_id; kalau catatan lama kehilangan point_id (titiknya dibuat ulang),
    // dicocokkan lewat nama titik -- hanya bila nama itu unik di model ini.
    repairRowsUntukTitik(pt) {
      const pts = this.repairPoints || [];
      const kenal = new Set(pts.map((x) => x.id));
      const unik = pt.label && pts.filter((x) => x.label === pt.label).length === 1;
      return (this.repairHariRows || []).filter((r) => r.point_id === pt.id || (unik && !kenal.has(r.point_id) && r.point_label === pt.label));
    },
    hitungRepairHeat(rows) {
      const heat = {};
      (this.repairPoints || []).forEach((pt) => {
        const q = this.repairRowsUntukTitik(pt).reduce((t, r) => t + (Number(r.qty) || 0), 0);
        if (q > 0) heat[pt.id] = q;
      });
      return heat;
    },
    // Nama PIC (pengisi Repair) dari profiles; kalau tidak bisa dibaca, kartu tampil tanpa PIC.
    async muatRepairPic(rows) {
      try {
        const ids = [...new Set(rows.map((r) => r.created_by).filter((x) => x && !this.repairPic[x]))];
        if (!ids.length) return;
        const { data } = await supabaseClient.from("profiles").select("id,full_name").in("id", ids);
        (data || []).forEach((u) => { this.repairPic[u.id] = u.full_name || ""; });
        if (this.repairKartu) this.bukaKartuRepair(this.repairKartu.pointId, true, this.repairKartu.ids);
      } catch (e) { /* PIC tidak wajib */ }
    },
    // Ketuk titik di model (Dashboard Line) -> kartu isi semua catatan Repair di titik itu pada tanggal terpilih.
    bukaKartuRepair(pointId, perbarui, ids) {
      const pt = (this.repairPoints || []).find((x) => x.id === pointId);
      let rows = pt ? this.repairRowsUntukTitik(pt) : [];
      if (ids && ids.length) rows = rows.filter((r) => ids.includes(r.id));
      if (!rows.length) { this.repairKartu = null; return; }
      this.repairKartu = {
        pointId, ids: ids || null,
        judul: "Titik " + ((pt && pt.label) || rows[0].point_label || "-"),
        tanggal: this.repairHeatTgl,
        rows: rows.map((r) => ({ id: r.id, jam: String(r.jam || "").slice(0, 5), kategori: r.kategori_repair || "-", qty: Number(r.qty) || 0, part: String(r.part_number || "-").split("-").slice(1).join("-") || r.part_number || "-", pic: this.repairPic[r.created_by] || "", okNg: String(r.ok_ng || "").toUpperCase() })),
        total: rows.reduce((t, r) => t + (Number(r.qty) || 0), 0),
        // OK / NG diambil dari kolom OK/NG di Riwayat Repair (repair_log.ok_ng),
        // dihitung dalam PCS (jumlah qty) -- satuannya sama dengan "Total ... pcs"
        // di sebelahnya, jadi OK + NG selalu pas dengan totalnya.
        // Baris lama yang kolom OK/NG-nya masih kosong tidak masuk hitungan
        // mana pun -- qty-nya ditandai terpisah lewat "tanpaOkNg".
        ok: rows.filter((r) => String(r.ok_ng || "").toUpperCase() === "OK").reduce((t, r) => t + (Number(r.qty) || 0), 0),
        ng: rows.filter((r) => String(r.ok_ng || "").toUpperCase() === "NG").reduce((t, r) => t + (Number(r.qty) || 0), 0),
        tanpaOkNg: rows.filter((r) => !String(r.ok_ng || "").trim()).reduce((t, r) => t + (Number(r.qty) || 0), 0),
      };
    },
    tutupKartuRepair() { this.repairKartu = null; },
    // Tampilan kecil (kotak di Dashboard Line): kartu melebar di bawah. Tampilan besar (layar penuh):
    // kartu ringkas, lebar tetap, muncul di samping titik yang diketuk -- bukan di dasar layar.
    kartuGaya() {
      const W = window.innerWidth, H = window.innerHeight, p = this.repairKartuPos;
      if (W < 700 || H < 500 || !p) return "";
      const lebar = 250;
      let kiri = p.x + 18; if (kiri + lebar > W - 8) kiri = p.x - lebar - 18;
      kiri = Math.max(8, Math.min(kiri, W - lebar - 8));
      const atas = Math.max(8, Math.min(p.y - 24, H - 190));
      return "left:" + kiri + "px;top:" + atas + "px;right:auto;bottom:auto;width:" + lebar + "px;max-height:45%;";
    },
    async fetchRepairViews() {
      const { data, error } = await supabaseClient.from("repair_views").select("*").eq("mesin", machineKey).order("sort_order");
      if (error) { this.flash("Gagal memuat gambar Repair: " + error.message, true); return; }
      this.repairViews = data || [];
      if (this.repairViews.length > 0 && !this.repairActiveViewId) {
        this.repairActiveViewId = this.repairViews[0].id;
      }
      if (this.repairActiveViewId) await this.fetchRepairPoints(this.repairActiveViewId);
    },
    // Area MENEMPEL KE FILE MODEL, bukan ke entri modelnya.
    //
    // Satu file STL sering dipakai berkali-kali: model YHA/K15B dan YR9
    // sama-sama memakai YHA.stl, dan part yang sama juga dipakai di banyak
    // line. Dulu area diambil per view_id, jadi tiap entri baru harus
    // ditandai ulang dari nol walau file 3D-nya persis sama.
    //
    // Sekarang: cari dulu SEMUA entri model yang memakai file yang sama
    // (model_url), lalu ambil area milik mereka semua. Jadi area yang dibuat
    // sekali langsung berlaku di semua model yang memakai file itu -- tanpa
    // disalin, dan kalau nanti diperbaiki, semuanya ikut terperbaiki.
    //
    // Tidak perlu tabel/kolom baru: pengelompokannya lewat model_url yang
    // memang sudah ada di repair_views.
    async fetchRepairPoints(viewId) {
      let idModel = [viewId];
      const view = (this.repairViews || []).find((v) => v.id === viewId);
      if (view && view.model_url) {
        const { data: kembar } = await supabaseClient
          .from("repair_views").select("id").eq("model_url", view.model_url);
        if (kembar && kembar.length) idModel = kembar.map((v) => v.id);
      }
      const { data, error } = await supabaseClient
        .from("repair_points").select("*").in("view_id", idModel).order("created_at");
      if (error) { this.flash("Gagal memuat Point Repair: " + error.message, true); return; }
      this.repairPoints = data || [];
    },
    async selectRepairView(viewId) {
      this.repairActiveViewId = viewId;
      await this.fetchRepairPoints(viewId);
      await this.initRepair3DViewerIfNeeded();
    },
    activeRepairView() {
      return this.repairViews.find((v) => v.id === this.repairActiveViewId) || null;
    },
    isThreeMFView(view) {
      return !!(view && view.model_url && /\.3mf(\?|$)/i.test(view.model_url));
    },
    async fetchRepairKategori() {
      const { data, error } = await supabaseClient.from("repair_kategori").select("*").order("value");
      if (error) { this.flash("Gagal memuat Kategori Repair: " + error.message, true); return; }
      this.repairKategoriOptions = data || [];
    },
    async fetchRepairPartNoOptions() {
      // Lookup Part No -> Model dari master NG Inline (Line -> Model -> Part No).
      // Part No di popup Repair sendiri otomatis dari Input Produksi
      // (lihat syncRepairPartFromProduction).
      const { data: models, error: modelErr } = await supabaseClient.from("ng_line_models").select("model").eq("mesin", machineKey);
      if (modelErr) { this.flash("Gagal memuat Model NG Inline: " + modelErr.message, true); return; }
      const modelNames = (models || []).map((m) => m.model);
      const map = {};
      const semuaModel = [];
      const catat = (m) => {
        const n = String(m || "").trim();
        if (n && !semuaModel.includes(n)) semuaModel.push(n);
      };
      modelNames.forEach(catat);

      // Lookup Part No -> Model, dipakai buat kolom "Model" di tabel Riwayat
      // Repair (otomatis, bukan isian manual). Kalau 1 part_no kepakai di
      // lebih dari 1 model, diambil yang pertama ketemu.
      if (modelNames.length) {
        const { data: parts, error: partErr } = await supabaseClient.from("ng_model_parts").select("part_no, model").in("model", modelNames);
        if (partErr) { this.flash("Gagal memuat Part No NG Inline: " + partErr.message, true); return; }
        (parts || []).forEach((p) => { if (!map[p.part_no]) map[p.part_no] = p.model; });
      }

      // SEMUA MODEL line ini: daftar di ng_line_models sering belum lengkap.
      // Jadi ditambah juga model dari Part No yang memang dipakai line ini
      // (master Part No di tabel part_numbers), walau modelnya belum
      // didaftarkan di NG Inline.
      const { data: partLine } = await supabaseClient
        .from("part_numbers").select("value").eq("mesin", machineKey);
      const nilaiPart = (partLine || []).map((p) => p.value).filter(Boolean);
      if (nilaiPart.length) {
        const { data: extra } = await supabaseClient
          .from("ng_model_parts").select("part_no, model").in("part_no", nilaiPart);
        (extra || []).forEach((p) => {
          if (!map[p.part_no]) map[p.part_no] = p.model;
          catat(p.model);
        });
      }
      this.repairPartNoModelMap = map;
      this.repairModelOptions = semuaModel;   // dipakai picker Model di rekap
    },
    async fetchRepairLog() {
      const { data, error } = await supabaseClient.from("repair_log").select("*").eq("mesin", machineKey).order("tanggal", { ascending: false }).order("created_at", { ascending: false }).limit(200);
      if (error) { this.flash("Gagal memuat Riwayat Repair: " + error.message, true); return; }
      this.repairLogRows = data || [];
      this.muatRepairPic(this.repairLogRows);
    },

    // =========================================================
    // RECORD REPAIR -- rekap bulanan per titik repair
    // =========================================================
    // Angka-angkanya DIHITUNG dari repair_log bulan yang dipilih, bukan
    // isian tangan:
    //   Total Repair      = jumlah PCS (sum qty), bukan jumlah baris
    //   After Repair OK/NG= pcs yang OK dan yang NG (kolom ok_ng)
    //   QTY REPAIR POINT  = jumlah KEJADIAN repair (jumlah baris)
    //   QTY REPAIR PART   = jumlah PCS (sum qty)
    //   TOTAL PRODUKSI    = sum qty production_log bulan itu
    //   REPAIR RASIO      = QTY REPAIR PART / TOTAL PRODUKSI x 100
    // Kolom "Area" & "Posisi & Kategori" dibiarkan kosong -- belum ada
    // datanya di database (lihat catatan di state rekapBuka).
    rekapBulanIni() {
      const d = new Date();
      return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    },
    // Pilihan tanggal dalam bulan yang dipilih. Kosong = seluruh bulan.
    rekapHariOpsi() {
      const [y, m] = String(this.rekapBulan || "").split("-").map(Number);
      if (!y || !m) return [];
      const akhir = new Date(y, m, 0).getDate();
      const out = [];
      for (let d = 1; d <= akhir; d++) {
        out.push({ nilai: this.rekapBulan + "-" + String(d).padStart(2, "0"), teks: String(d) });
      }
      return out;
    },
    // Tanggal terakhir bulan terpilih -- dipakai batas kalender.
    rekapBulanAkhir() {
      const [y, m] = String(this.rekapBulan || "").split("-").map(Number);
      if (!y || !m) return "";
      return this.rekapBulan + "-" + String(new Date(y, m, 0).getDate()).padStart(2, "0");
    },
    // Ganti bulan -> tanggal yang dipilih ikut dibuang kalau bukan bulan itu.
    async rekapGantiBulan() {
      if (this.rekapTanggal && this.rekapTanggal.slice(0, 7) !== this.rekapBulan) this.rekapTanggal = "";
      await this.rekapMuat();
    },
    rekapNamaBulan(ym) {
      const nama = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
      const [y, m] = String(ym || "").split("-");
      const i = Number(m) - 1;
      if (!y || i < 0 || i > 11) return "-";
      return nama[i] + " " + y;
    },
    // Awal & akhir bulan dalam format tanggal lokal "YYYY-MM-DD"
    rekapRentang(ym) {
      // Kalau satu tanggal dipilih, rentangnya menyempit jadi hari itu saja.
      if (this.rekapTanggal && this.rekapTanggal.slice(0, 7) === ym) {
        const [y, m, d] = this.rekapTanggal.split("-").map(Number);
        const a = new Date(y, m - 1, d);
        return { a: localDateStr(a), b: localDateStr(a), awal: a, akhir: new Date(y, m - 1, d + 1) };
      }
      const [y, m] = String(ym || "").split("-").map(Number);
      const a = new Date(y, m - 1, 1);
      const b = new Date(y, m, 0);          // tanggal 0 bulan depan = hari terakhir bulan ini
      return { a: localDateStr(a), b: localDateStr(b), awal: a, akhir: new Date(y, m, 1) };
    },
    // Daftar Model untuk picker: SATU-SATU, bukan gabungan. Nama view 3D
    // memang sering gabungan ("D40 / D13 / 889F") karena satu file 3D
    // dipakai beberapa model; yang dipakai di sini daftar model asli line
    // ini dari Master Data NG Inline, ditambah pecahan nama view kalau
    // kebetulan ada model yang belum terdaftar di master.
    rekapModelOpsi() {
      const out = [];
      (this.repairModelOptions || []).forEach((m) => {
        const n = String(m || "").trim();
        if (n && !out.includes(n)) out.push(n);
      });
      (this.repairViews || []).forEach((v) => {
        this.rekapPecahLabel(v.label).forEach((n) => { if (!out.includes(n)) out.push(n); });
      });
      return out;
    },
    rekapPecahLabel(label) {
      return String(label || "").split(/[\/,]/).map((s) => s.trim()).filter(Boolean);
    },
    // "Semua Model" dipakai nilai "*" -- bukan string kosong, supaya tidak
    // tertukar dengan "picker belum sempat diisi".
    rekapSemuaModel() {
      return this.rekapModel === "*";
    },
    // Model mana saja yang DITULISI saat mengatur Area. Di "Semua Model"
    // semuanya ditulisi sekaligus -- di lapangan satu file 3D dipakai
    // beberapa model dengan formulir yang sama persis (mis. D40, D13 dan
    // 889F), jadi mengaturnya sekali lebih masuk akal daripada mengulang
    // satu-satu per model.
    rekapModelSasaran() {
      if (!this.rekapSemuaModel()) return [this.rekapModel].filter(Boolean);
      const out = this.rekapModelOpsi();
      return out.length ? out : [];
    },
    // Model yang sedang dihitung: satu, atau semuanya kalau "Semua Model".
    rekapModelAktif() {
      return this.rekapSemuaModel() ? this.rekapModelOpsi() : [this.rekapModel].filter(Boolean);
    },
    // Part No milik satu model, dari Master Data NG Inline.
    // Model "*" -> semua Part No milik line ini.
    rekapPartOpsi(model) {
      const map = this.repairPartNoModelMap || {};
      if (model === "*") return Object.keys(map).sort();
      const m = String(model || "").trim().toUpperCase();
      return Object.keys(map)
        .filter((pn) => String(map[pn] || "").trim().toUpperCase() === m).sort();
    },
    // View 3D mana yang memuat model ini (nama gabungan ikut dicocokkan).
    rekapViewUntuk(model) {
      const m = String(model || "").trim().toUpperCase();
      return (this.repairViews || []).find((v) =>
        this.rekapPecahLabel(v.label).some((n) => n.toUpperCase() === m)) || null;
    },
    // ---- Penempatan kotak angka yang menghindari gambar part ----
    // Gambar Area dibaca sekali ke kisi kasar: tiap sel ditandai "kosong"
    // (warna latar) atau "isi" (bagian part). Kotak angka lalu dicari
    // tempatnya di sel yang kosong, jadi tidak menimpa partnya.
    //
    // Kalau gambar tidak bisa dibaca (mis. server tidak mengizinkan
    // pembacaan piksel), hasilnya null dan penempatan kembali memakai
    // arah tetap seperti sebelumnya -- tidak ada yang rusak.
    async rekapPetaKosong(url) {
      if (!url) return null;
      if (rekapPetaKosongCache.has(url)) return rekapPetaKosongCache.get(url);
      const janji = (async () => {
        // Gambar diambil lewat fetch, BUKAN lewat <img> biasa.
        // Alasannya: <img> di tabel memuat URL yang sama tanpa crossOrigin,
        // dan salinan itu membuat kanvas "tercemar" -- getImageData langsung
        // dilempar dan peta ruang kosongnya tidak pernah jadi. Itu yang
        // bikin kotak angka tetap menimpa part walau penghindarnya ada.
        let bitmap = null;
        try {
          const res = await fetch(url, { mode: "cors", cache: "reload" });
          if (res.ok) bitmap = await createImageBitmap(await res.blob());
        } catch (e) { bitmap = null; }
        if (!bitmap) {
          // Cadangan: lewat <img> dengan crossOrigin.
          bitmap = await new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = url;
          });
        }
        if (!bitmap) return null;
        try {
          const C = 64, R = 48;
          const cv = document.createElement("canvas");
          cv.width = C; cv.height = R;
          const ctx = cv.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(bitmap, 0, 0, C, R);
          const d = ctx.getImageData(0, 0, C, R).data;
          // Warna latar ditebak dari keempat sudut gambar.
          const sudut = [[0, 0], [C - 1, 0], [0, R - 1], [C - 1, R - 1]].map(([x, y]) => {
            const i = (y * C + x) * 4;
            return [d[i], d[i + 1], d[i + 2], d[i + 3]];
          });
          const kosong = new Uint8Array(C * R);
          for (let y = 0; y < R; y++) {
            for (let x = 0; x < C; x++) {
              const i = (y * C + x) * 4;
              if (d[i + 3] < 40) { kosong[y * C + x] = 1; continue; }   // transparan
              const cocok = sudut.some((q) =>
                q[3] >= 40 &&
                Math.abs(d[i] - q[0]) < 30 && Math.abs(d[i + 1] - q[1]) < 30 && Math.abs(d[i + 2] - q[2]) < 30);
              kosong[y * C + x] = cocok ? 1 : 0;
            }
          }
          // Sel di tepi isi part ikut dianggap terpakai, supaya kotaknya
          // tidak menempel mepet ke garis part.
          const asli = kosong.slice();
          for (let y = 0; y < R; y++) {
            for (let x = 0; x < C; x++) {
              if (!asli[y * C + x]) continue;
              let dekat = false;
              for (let dy = -1; dy <= 1 && !dekat; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  const xx = x + dx, yy = y + dy;
                  if (xx < 0 || yy < 0 || xx >= C || yy >= R) continue;
                  if (!asli[yy * C + xx]) { dekat = true; break; }
                }
              }
              if (dekat) kosong[y * C + x] = 0;
            }
          }
          return { C, R, kosong };
        } catch (e) {
          return null;
        }
      })();
      rekapPetaKosongCache.set(url, janji);
      return janji;
    },
    // Cari tempat kotak angka: HARUS di bagian gambar yang kosong,
    // tidak menimpa part. Dicoba dari dekat titiknya, memutar ke segala
    // arah, makin menjauh sampai ketemu.
    rekapCariTempatKotak(peta, tx, ty, sudahAda) {
      const LW = 6.5, LH = 5;                      // setengah ukuran kotak, dalam persen
      const bentrok = (x, y) => sudahAda.some((q) => Math.abs(q.x - x) < LW * 2.1 && Math.abs(q.y - y) < LH * 2.1);
      const kosongDi = (x, y) => {
        if (!peta) return false;                   // tanpa peta, jangan mengaku kosong
        const x0 = Math.floor(((x - LW) / 100) * peta.C), x1 = Math.ceil(((x + LW) / 100) * peta.C);
        const y0 = Math.floor(((y - LH) / 100) * peta.R), y1 = Math.ceil(((y + LH) / 100) * peta.R);
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            if (xx < 0 || yy < 0 || xx >= peta.C || yy >= peta.R) return false;  // keluar bingkai
            if (!peta.kosong[yy * peta.C + xx]) return false;
          }
        }
        return true;
      };

      if (peta) {
        // Disapu rapat: 24 arah x jarak bertahap. Kiri-bawah lebih dulu
        // karena paling enak dibaca (seperti contoh Point A).
        const arah = [];
        for (let i = 0; i < 24; i++) arah.push(135 + i * 15);
        for (let r = 10; r <= 60; r += 3) {
          for (const a of arah) {
            const rad = (a * Math.PI) / 180;
            const x = tx + Math.cos(rad) * r;
            const y = ty + Math.sin(rad) * r * 0.8;
            if (x < LW + 1 || x > 99 - LW || y < LH + 1 || y > 99 - LH) continue;
            if (bentrok(x, y)) continue;
            if (!kosongDi(x, y)) continue;
            return { x: +x.toFixed(2), y: +y.toFixed(2) };
          }
        }
        // Masih belum ketemu -> sapu SELURUH gambar, ambil tempat kosong
        // yang paling dekat dengan titiknya.
        let terbaik = null, terdekat = Infinity;
        for (let y = LH + 1; y <= 99 - LH; y += 2) {
          for (let x = LW + 1; x <= 99 - LW; x += 2) {
            if (bentrok(x, y) || !kosongDi(x, y)) continue;
            const j = (x - tx) * (x - tx) + (y - ty) * (y - ty);
            if (j < terdekat) { terdekat = j; terbaik = { x: +x.toFixed(2), y: +y.toFixed(2) }; }
          }
        }
        if (terbaik) return terbaik;
      }

      // Gambar tidak bisa dibaca (atau benar-benar penuh part): kotak
      // ditaruh di pojok gambar -- pada gambar CAD pojok hampir selalu
      // kosong, jauh lebih aman daripada menempel di sebelah titiknya.
      const pojok = [
        { x: LW + 2, y: 99 - LH - 1 },      // kiri bawah
        { x: 99 - LW - 2, y: 99 - LH - 1 }, // kanan bawah
        { x: LW + 2, y: LH + 2 },           // kiri atas
        { x: 99 - LW - 2, y: LH + 2 },      // kanan atas
        { x: 50, y: 99 - LH - 1 },          // tengah bawah
        { x: 50, y: LH + 2 },               // tengah atas
      ].sort((a, c) => ((a.x - tx) ** 2 + (a.y - ty) ** 2) - ((c.x - tx) ** 2 + (c.y - ty) ** 2));
      for (const q of pojok) if (!bentrok(q.x, q.y)) return { x: +q.x.toFixed(2), y: +q.y.toFixed(2) };
      return pojok[0];
    },
    // Dipanggil tombol "Record Repair". Di Dashboard Line halaman ini tampil
    // di dalam iframe kecil dengan mode solo3d, dan di mode itu SEMUA yang di
    // luar #repair-solo-zone disembunyikan (lihat style.css .repair-solo), jadi
    // lembar rekapnya terbuka tapi tidak pernah kelihatan -- itu sebabnya dulu
    // tombolnya seperti tidak berfungsi. Di sana rekapnya dibuka sebagai
    // halaman penuh di tab baru, bukan dipaksa muat di kotak kecil.
    bukaRecordRepair() {
      let solo = false;
      try { solo = new URLSearchParams(location.search).get("solo3d") === "1"; } catch (e) {}
      if (!solo) return this.bukaRekapRepair();
      // Di Dashboard Line halaman ini cuma iframe kecil (sekitar 300px), jadi
      // lembar rekap tidak mungkin muat di situ. TIDAK membuka tab baru juga
      // -- yang diminta: tetap di Dashboard Line. Jadi induknya diberi tahu,
      // dan dia yang membuka rekap sebagai jendela besar di halamannya sendiri.
      try { window.parent.postMessage({ bukaRecordRepair: true }, "*"); } catch (e) {}
    },
    async bukaRekapRepair() {
      if (!this.rekapBulan) this.rekapBulan = this.rekapBulanIni();
      // Tampilan pertama: SEMUA MODEL -- gambaran se-line dulu, baru
      // dipersempit sendiri ke satu model kalau perlu.
      if (!this.rekapModel) this.rekapModel = "*";
      this.rekapBuka = true;
      // Halaman di belakang dikunci: tanpa ini roda mouse masih
      // menggulung halaman mesin di balik lembar rekap.
      document.body.style.overflow = "hidden";
      await this.rekapMuat();
    },
    tutupRekapRepair() {
      // Mode ?rekap=1 dipakai saat halaman ini jadi iframe jendela besar di
      // Dashboard Line. Tutup di sini berarti menutup jendelanya di induk,
      // bukan menutup apa pun di halaman ini.
      if (document.documentElement.classList.contains("rekap-solo")) {
        try { window.parent.postMessage({ tutupRecordRepair: true }, "*"); } catch (e) {}
      }
      this.rekapBuka = false;
      this.rekapAtur = false;
      document.body.style.overflow = "";
    },
    // Ganti model -> Part No ikut ganti (pilihan lama dibuang kalau bukan
    // milik model baru), lalu rekapnya dimuat ulang.
    async rekapGantiModel() {
      const opsi = this.rekapPartOpsi(this.rekapModel);
      if (this.rekapPart && !opsi.includes(this.rekapPart)) this.rekapPart = "";
      await this.rekapMuat();
    },
    async rekapMuat() {
      if (!this.rekapBulan || !this.rekapModel) { this.rekapData = null; return; }
      // Daftar model 3D adalah kunci seluruh lembar ini: dari situ didapat
      // view_id, lalu Area, Point, gambar posisi dan penandanya. Kalau
      // dipanggil sebelum daftarnya sampai (mis. dibuka otomatis dari
      // halaman lain), ambil dulu -- jangan tampilkan lembar kosong.
      if (!(this.repairViews || []).length) {
        try { await this.fetchRepairViews(); } catch (e) { /* biar jalan apa adanya */ }
      }
      this.rekapSibuk = true;
      try {
        const semua = this.rekapSemuaModel();
        // Model yang namanya belum terpasang di model 3D mana pun (mis.
        // baru terdaftar lewat master Part No) tetap dapat tempat: dipakai
        // model 3D pertama line ini. Tanpa ini lembarnya kosong melompong
        // dan Mode Atur tidak bisa menyimpan apa-apa.
        const view = semua
          ? ((this.repairViews || [])[0] || null)
          : (this.rekapViewUntuk(this.rekapModel) || (this.repairViews || [])[0] || null);
        this.rekapViewId = view ? view.id : "";
        const { a, b, awal, akhir } = this.rekapRentang(this.rekapBulan);

        // Part No yang dihitung: satu yang dipilih, atau semua part model
        // ini (kalau "Semua Model": semua part line ini).
        const partModel = this.rekapPartOpsi(this.rekapModel);
        const partPakai = this.rekapPart ? [this.rekapPart] : partModel;
        // Kalau model ini belum punya daftar Part No di Master Data NG
        // Inline, jangan disaring sama sekali -- lebih baik tampil apa
        // adanya (dengan keterangan) daripada semuanya nol.
        const cocokPart = (pn) => !partPakai.length || partPakai.includes(String(pn || "").trim());

        if (!view) {
          // Model ini belum punya model 3D -> lembarnya kosong, tapi
          // kepala & ringkasannya tetap dihitung di bawah.
          this.rekapTitik = []; this.rekapIdModel = []; this.rekapAreaMaster = []; this.rekapFoto = {};
        }

        // --- Titik milik model ini. Sama seperti fetchRepairPoints: area
        // dibagi antar model yang memakai file 3D yang sama (model_url),
        // jadi titiknya pun diambil dari semua model kembar itu. ---
        // "Semua Model" -> semua model 3D line ini sekaligus.
        let idModel = view ? [view.id] : [];
        if (semua) {
          idModel = (this.repairViews || []).map((v) => v.id);
        } else if (view && view.model_url) {
          const { data: kembar } = await supabaseClient
            .from("repair_views").select("id").eq("model_url", view.model_url);
          if (kembar && kembar.length) idModel = kembar.map((v) => v.id);
        }
        let titik = [];
        if (idModel.length) {
          const { data, error: errTitik } = await supabaseClient
            .from("repair_points").select("*").in("view_id", idModel).order("created_at");
          if (errTitik) { this.flash("Gagal memuat titik repair: " + errTitik.message, true); this.rekapSibuk = false; return; }
          titik = data || [];
        }
        this.rekapTitik = titik;              // dipakai saat Mode Atur
        this.rekapIdModel = idModel;

        // --- Daftar Area (nama + urutan + gambar). Tabel ini yang menentukan
        // baris mana muncul di nomor berapa; titiknya sendiri cuma menyimpan
        // "saya masuk Area apa" di repair_points.area.
        // DISARING PER MODEL: satu file 3D bisa dipakai D40, D13 dan 889F,
        // tapi daftar Area/Point/gambarnya masing-masing sendiri. ---
        // Diambil SEMUA model dulu, baru dipilih. Kalau model yang dibuka
        // belum punya daftarnya sendiri, dipakai daftar model lain di file
        // 3D yang sama sebagai DEFAULT -- jadi pindah model tidak membuat
        // kolom Area, Point dan gambar mendadak kosong. Begitu daftar itu
        // diubah di Mode Atur, barulah disalin jadi milik model ini
        // (lihat rekapPastikanMilikModel).
        const { data: semuaArea } = idModel.length ? await supabaseClient
          .from("repair_area_foto").select("*").in("view_id", idModel)
          : { data: [] };
        let areaMaster = (semuaArea || []).filter((r) => r.model === this.rekapModel);
        this.rekapWarisan = false;
        if (semua) {
          // "Semua Model": daftar Area semua model DIGABUNG. Nama yang sama
          // jadi satu baris. Point diambil yang terbesar (jig fisiknya sama,
          // jadi tidak dijumlah), gambar diambil yang sudah ada.
          const gabung = new Map();
          (semuaArea || []).forEach((r) => {
            if (!r.area) return;
            const ada = gabung.get(r.area);
            if (!ada) { gabung.set(r.area, Object.assign({}, r)); return; }
            if (ada.urutan == null || (r.urutan != null && r.urutan < ada.urutan)) ada.urutan = r.urutan;
            if (r.poin != null && (ada.poin == null || r.poin > ada.poin)) ada.poin = r.poin;
            if (!ada.foto_url && r.foto_url) ada.foto_url = r.foto_url;
          });
          areaMaster = [...gabung.values()];
        } else if (!areaMaster.length && (semuaArea || []).length) {
          // model sumber default: yang daftarnya paling lengkap
          const perModel = new Map();
          (semuaArea || []).forEach((r) => {
            const k = r.model || "";
            if (!perModel.has(k)) perModel.set(k, []);
            perModel.get(k).push(r);
          });
          let pilih = [];
          perModel.forEach((v) => { if (v.length > pilih.length) pilih = v; });
          areaMaster = pilih;
          this.rekapWarisan = pilih.length > 0;
        }
        // --- Penanda titik di atas gambar Area (kotak angka + panah).
        // Satu baris = satu titik yang sudah ditaruh posisinya di gambar.
        // Penanda ini SEKALIGUS menentukan titik itu milik Area mana. ---
        const { data: markerRows, error: errMarker } = idModel.length ? await supabaseClient
          .from("repair_area_titik").select("*").in("view_id", idModel)
          : { data: [], error: null };
        // Kalau tabelnya belum dibuat, jangan diam-diam kosong -- bilang
        // terang-terangan, kalau tidak kelihatannya seperti data hilang.
        if (errMarker) {
          this.flash(/relation|does not exist|schema cache/i.test(errMarker.message || "")
            ? "Tabel repair_area_titik belum ada di Supabase. Jalankan dulu SQL-nya."
            : "Gagal memuat penanda titik: " + errMarker.message, true);
        }
        const marker = (markerRows || []).filter((r) => semua || r.model === this.rekapModel);
        this.rekapMarker = marker;

        const petaPoin = {};
        (areaMaster || []).forEach((m) => { if (m.area) petaPoin[m.area] = m.poin; });
        const master = (areaMaster || []).slice().sort((x, y) => {
          const ux = x.urutan == null ? 9999 : x.urutan, uy = y.urutan == null ? 9999 : y.urutan;
          if (ux !== uy) return ux - uy;
          return String(x.created_at || "").localeCompare(String(y.created_at || ""));
        });
        this.rekapAreaMaster = master;
        const petaFoto = {};
        master.forEach((f) => { if (f.area) petaFoto[f.area] = f.foto_url || ""; });
        this.rekapFoto = petaFoto;

        // --- Catatan repair bulan itu. DISARING PER PART NO: kalau satu
        // Part No dipilih cuma part itu, kalau "Semua Part No" maka semua
        // part milik model yang dipilih. Jadi angka model lain tidak
        // ikut masuk ke lembar ini. ---
        const { data: logSemua, error: errLog } = await supabaseClient
          .from("repair_log").select("*").eq("mesin", machineKey)
          .gte("tanggal", a).lte("tanggal", b);
        if (errLog) { this.flash("Gagal memuat data repair: " + errLog.message, true); this.rekapSibuk = false; return; }
        const log = (logSemua || []).filter((r) => cocokPart(r.part_number));

        // --- Total produksi bulan itu. Disaring per model kalau Part No-nya
        // memang terdaftar di model ini (lewat master NG Inline). Kalau
        // pemetaannya belum ada, dipakai total seluruh line dan diberi
        // keterangan, supaya rasionya tidak diam-diam salah. ---
        const { data: prod, error: errProd } = await supabaseClient
          .from("production_log").select("qty, part_number, waktu_awal").eq("mesin", machineKey)
          .gte("waktu_awal", awal.toISOString()).lt("waktu_awal", akhir.toISOString());
        if (errProd) { this.flash("Gagal memuat produksi: " + errProd.message, true); this.rekapSibuk = false; return; }
        // Produksi dipakai Part No yang sama dengan di atas, supaya rasionya
        // membandingkan hal yang setara. Kalau model yang dipilih belum
        // punya daftar Part No di Master Data NG Inline, dipakai seluruh
        // produksi line dan diberi keterangan di bawah tabel.
        const prodSemua = (prod || []).reduce((t, r) => t + (Number(r.qty) || 0), 0);
        const prodModel = (prod || []).filter((r) => cocokPart(r.part_number)).reduce((t, r) => t + (Number(r.qty) || 0), 0);
        const pakaiSemua = !partModel.length && prodSemua > 0;
        const totalProduksi = pakaiSemua ? prodSemua : prodModel;

        // --- Baris: satu titik = satu baris ---
        const rows = log || [];
        const dipakai = new Set();
        // QTY REPAIR PART diambil dari kolom qty_part. Baris lama belum punya
        // kolom itu, jadi dipakai Qty lama sebagai gantinya -- supaya angka
        // rekap bulan-bulan sebelumnya tidak mendadak jadi nol.
        const pcs = (ls) => ls.reduce((t, r) => t + (Number(r.qty_part == null || r.qty_part === "" ? r.qty : r.qty_part) || 0), 0);
        const okNg = (ls, v) => pcs(ls.filter((r) => String(r.ok_ng || "").toUpperCase() === v));
        // SATU BARIS = SATU AREA (Jig 1, Jig 2, ASSY, TIG & SPINNING, ...),
        // bukan satu titik. Kolom "Point" = BERAPA TITIK di area itu.
        //
        // Urutan baris ditentukan daftar Area (repair_area_foto.urutan) --
        // itulah yang diisi lewat Mode Atur langsung di kolom Area. Area
        // yang cuma nempel di titik tapi belum terdaftar ikut ditambahkan
        // di belakang supaya datanya tidak hilang.
        // Keanggotaan Area: UTAMA dari penanda di gambar (titik yang
        // ditaruh di gambar Jig 1 berarti milik Jig 1). Kalau satu Area
        // belum punya penanda sama sekali, baru dipakai cara lama
        // (repair_points.area), supaya pengaturan lama tetap jalan.
        const petaTitik = new Map((titik || []).map((p) => [p.id, p]));
        const perArea = new Map();
        marker.forEach((m) => {
          const p = petaTitik.get(m.point_id);
          if (!p || !m.area) return;
          if (!perArea.has(m.area)) perArea.set(m.area, []);
          if (!perArea.get(m.area).some((x) => x.id === p.id)) perArea.get(m.area).push(p);
        });
        (titik || []).forEach((p) => {
          const nama = String(p.area || "").trim();
          if (!nama || perArea.has(nama)) return;      // sudah diatur lewat gambar
          if (!perArea.has(nama)) perArea.set(nama, []);
          perArea.get(nama).push(p);
        });
        // Barisnya HANYA dari daftar Area milik model yang dipilih. Satu
        // file 3D dipakai beberapa model, jadi kalau area titik ikut
        // dimasukkan begitu saja, area punya D40 akan nongol juga di D13.
        // Pengecualian: kalau model ini memang belum pernah diatur sama
        // sekali, dipakai area yang menempel di titik -- biar pengisian
        // pertama kali tidak mulai dari kosong melompong.
        const urutanArea = [];
        master.forEach((m) => { if (m.area && !urutanArea.includes(m.area)) urutanArea.push(m.area); });
        if (!urutanArea.length) {
          perArea.forEach((_, nama) => urutanArea.push(nama));
        }
        const logTitik = (p) => rows.filter((r) => (r.point_id && r.point_id === p.id) ||
          (!r.point_id && p.label && String(r.point_label || "") === String(p.label)));
        const baris = urutanArea.map((nama, i) => {
          const milik = perArea.get(nama) || [];
          const punya = [];
          const tanda = [];
          milik.forEach((p, k) => {
            const ls = logTitik(p);
            ls.forEach((r) => { if (!dipakai.has(r.id)) { dipakai.add(r.id); punya.push(r); } });
            // Titik bisa ditaruh di BEBERAPA tempat pada gambar (bentuk
            // kembar: huruf C muncul dua kali). Angkanya tetap satu --
            // datanya memang satu titik -- tapi panahnya ke semua tempat.
            const semua = marker.filter((x) => x.point_id === p.id && x.area === nama &&
                                               x.x_pct != null && x.y_pct != null);
            const jml = pcs(ls);
            // Titik yang baru dihubungkan tanpa posisi tetap terhitung di
            // Total Repair, cuma belum digambar kotaknya.
            if (!semua.length || jml <= 0) return;
            // Satu point = satu gambar = satu kotak = satu panah. Kalau karena
            // data lama masih ada beberapa, yang dipakai cukup yang pertama.
            const posisi = semua.slice(0, 1).map((m) => ({
              x: Number(m.x_pct), y: Number(m.y_pct),
              b: m.bentuk && m.bentuk.t ? m.bentuk : { t: "titik" },
              // jalur disiapkan sebagai teks "x,y x,y ..." supaya <polyline>
              // tinggal memakainya langsung
              garis: m.bentuk && m.bentuk.t === "jalur" && Array.isArray(m.bentuk.p)
                ? m.bentuk.p.map((q) => q[0] + "," + q[1]).join(" ") : "",
            }));
            const ax = posisi.reduce((t, q) => t + q.x, 0) / posisi.length;
            const ay = posisi.reduce((t, q) => t + q.y, 0) / posisi.length;
            const kot = semua.find((m) => m.kotak_x != null && m.kotak_y != null);
            // kx/ky diisi belakangan (lihat penempatan otomatis di bawah),
            // kecuali kalau posisinya memang sudah ditentukan sendiri.
            tanda.push({
              id: p.id, label: p.label || "", jml,
              x: +ax.toFixed(2), y: +ay.toFixed(2), posisi,
              kx: kot ? Number(kot.kotak_x) : null,
              ky: kot ? Number(kot.kotak_y) : null,
            });
          });
          return {
            no: i + 1,
            area: nama,
            // Point DIKETIK sendiri. Kalau belum pernah diisi, dipakai
            // jumlah titik yang sudah ditaruh di gambar Area ini.
            point: petaPoin[nama] != null ? petaPoin[nama] : (milik.length || ""),
            foto: petaFoto[nama] || "",                // gambar Posisi & Kategori
            tanda,                                     // kotak angka + panah
            total: pcs(punya),
            ok: okNg(punya, "OK"),
            ng: okNg(punya, "NG"),
          };
        });
        // Repair yang titiknya belum diberi Area (atau titiknya sudah
        // dihapus) TIDAK dibuatkan baris sendiri -- lembarnya harus bersih
        // seperti formulir aslinya. Tapi jumlahnya tetap dihitung dan
        // dilaporkan sebagai catatan kecil di bawah tabel, supaya tidak ada
        // angka yang hilang diam-diam.
        const sisa = rows.filter((r) => !dipakai.has(r.id));
        // Sebutkan TITIK MANA saja yang belum terhubung ke Area. Tanpa ini
        // catatannya cuma bilang "ada yang belum masuk" tanpa memberi tahu
        // apa yang harus dikerjakan.
        const labelSisa = [];
        sisa.forEach((r) => {
          const p = r.point_id ? petaTitik.get(r.point_id) : null;
          const l = String((p && p.label) || r.point_label || "").trim();
          if (l && !labelSisa.includes(l)) labelSisa.push(l);
        });
        labelSisa.sort();
        // Dibatasi 10 nama saja: kalau semuanya ditulis, catatannya bisa
        // dua-tiga baris dan hasil cetaknya jadi tumpah ke halaman kedua.
        const titikTeks = labelSisa.length > 10
          ? labelSisa.slice(0, 10).join(", ") + " dan " + (labelSisa.length - 10) + " lainnya"
          : labelSisa.join(", ");
        const belumMasuk = { kejadian: sisa.length, pcs: pcs(sisa), titik: titikTeks };
        // --- Tempat kotak angka dicari OTOMATIS di bagian gambar yang
        // kosong, supaya tidak menimpa gambar partnya. Gambarnya dibaca
        // sekali ke kisi kasar lalu di-cache, jadi ini tidak berat. ---
        for (const b of baris) {
          if (!b.foto || !b.tanda || !b.tanda.length) continue;
          const peta = await this.rekapPetaKosong(b.foto);
          const sudahAda = [];
          b.tanda.forEach((t) => {
            if (t.kx != null && t.ky != null) { sudahAda.push({ x: t.kx, y: t.ky }); return; }
            const pos = this.rekapCariTempatKotak(peta, t.x, t.y, sudahAda);
            t.kx = pos.x; t.ky = pos.y;
            sudahAda.push(pos);
          });
        }

        // Lembarnya selalu 11 baris seperti formulir aslinya: sisanya baris
        // kosong, siap ditulis tangan / diisi belakangan.
        const MIN_BARIS = 11;
        while (baris.length < MIN_BARIS) {
          baris.push({ no: baris.length + 1, area: "", point: "", foto: "", tanda: [], total: 0, ok: 0, ng: 0, kosong: true });
        }

        // Kepala lembar MENGIKUTI PICKER DI ATAS: Model = model yang dipilih
        // (bukan nama gabungan file 3D-nya), Part No = part yang dipilih,
        // atau semua part model itu kalau "Semua Part No".
        const partNo = partPakai.length
          ? partPakai
          : [...new Set(rows.map((r) => String(r.part_number || "").trim()).filter(Boolean))];
        const qtyPart = pcs(rows);
        this.rekapData = {
          header: {
            line: machineKey,
            // "Semua Model" ditulis daftar modelnya, bukan kata "semua" --
            // supaya hasil cetaknya jelas mencakup model apa saja.
            model: semua ? (this.rekapModelOpsi().join(" / ") || "-") : (this.rekapModel || "-"),
            partNo: partNo.length ? partNo.join(" / ") : "-",
            bulan: this.rekapTanggal && this.rekapTanggal.slice(0, 7) === this.rekapBulan
              ? (Number(this.rekapTanggal.slice(8, 10)) + " " + this.rekapNamaBulan(this.rekapBulan))
              : this.rekapNamaBulan(this.rekapBulan),
          },
          baris,
          ringkasan: {
            qtyPoint: rows.length,
            qtyPart,
            totalProduksi,
            rasio: totalProduksi > 0 ? (qtyPart / totalProduksi) * 100 : 0,
            produksiSemuaModel: pakaiSemua,
            belumMasuk,
          },
        };
      } finally {
        this.rekapSibuk = false;
      }
    },
    // Tabel dipecah jadi 3 blok bersebelahan seperti contoh, jadi satu
    // halaman cukup walau titiknya banyak. Pembagiannya rata.
    rekapBlok() {
      const b = (this.rekapData && this.rekapData.baris) || [];
      if (!b.length) return [];
      // Minimal 5 baris per blok -- formulir aslinya 11 baris: 5 / 5 / 1.
      // Kalau barisnya lebih banyak, ketiga blok dibagi rata.
      const per = Math.max(5, Math.ceil(b.length / 3));
      const out = [];
      for (let i = 0; i < b.length; i += per) out.push(b.slice(i, i + per));
      while (out.length < 3) out.push([]);
      return out;
    },
    rekapAngka(n) {
      return new Intl.NumberFormat("id-ID").format(Number(n) || 0);
    },
    // ---- Mode Atur (admin): semuanya diedit LANGSUNG di kolom rekap ----
    // Tidak ada panel terpisah: ketik nama Area di kolom Area, klik kolom
    // Point untuk memilih titik mana saja yang masuk Area itu, dan tempel
    // gambar langsung di kolom "Posisi & Kategori".
    //
    // Kolom Point tidak diketik: angkanya = berapa titik yang dipilih.
    // Daftar Area yang sedang tampil mungkin masih MILIK MODEL LAIN
    // (dipakai sebagai default). Begitu mau diubah, salin dulu jadi milik
    // model yang sedang dibuka, supaya model asalnya tidak ikut berubah.
    async rekapPastikanMilikModel() {
      if (!this.rekapWarisan) return;
      const salinan = [];
      this.rekapModelSasaran().forEach((m) => (this.rekapAreaMaster || []).forEach((r) => salinan.push({
        view_id: this.rekapViewId, model: m, area: r.area,
        urutan: r.urutan, poin: r.poin, foto_url: r.foto_url,
      })));
      if (salinan.length) {
        const { error } = await supabaseClient.from("repair_area_foto")
          .upsert(salinan, { onConflict: "view_id,model,area" });
        if (error) { this.flash("Gagal menyalin daftar Area: " + error.message, true); return; }
      }
      this.rekapWarisan = false;
    },
    // Ketik / ubah / kosongkan nama Area langsung di kolomnya.
    //  - baris kosong + nama baru   -> Area baru dibuat di nomor itu
    //  - nama diubah                -> ikut berubah di semua titiknya
    //  - nama dikosongkan           -> Area dihapus, titiknya dilepas
    async rekapTulisArea(lama, nilai, no) {
      const baru = String(nilai || "").trim();
      const lamaBersih = String(lama || "").trim();
      if (baru === lamaBersih) return;
      const vid = this.rekapViewId;
      const ids = this.rekapIdModel && this.rekapIdModel.length ? this.rekapIdModel : [vid];
      await this.rekapPastikanMilikModel();
      try {
        const sasaran = this.rekapModelSasaran();
        if (lamaBersih && !baru) {
          if (!confirm('Hapus baris "' + lamaBersih + '"? Titiknya dilepas, datanya tidak terhapus.')) {
            await this.rekapMuat(); return;
          }
          await supabaseClient.from("repair_points").update({ area: null }).in("view_id", ids).eq("area", lamaBersih);
          await supabaseClient.from("repair_area_foto").delete().in("view_id", ids).in("model", sasaran).eq("area", lamaBersih);
          await supabaseClient.from("repair_area_titik").delete().in("view_id", ids).in("model", sasaran).eq("area", lamaBersih);
        } else if (!lamaBersih && baru) {
          const { error } = await supabaseClient.from("repair_area_foto")
            .upsert(sasaran.map((m) => ({ view_id: vid, model: m, area: baru, urutan: no })),
                    { onConflict: "view_id,model,area" });
          if (error) throw error;
        } else {
          await supabaseClient.from("repair_points").update({ area: baru }).in("view_id", ids).eq("area", lamaBersih);
          const lamaRow = (this.rekapAreaMaster || []).find((m) => m.area === lamaBersih);
          const { error } = await supabaseClient.from("repair_area_foto")
            .upsert(sasaran.map((m) => ({
              view_id: vid, model: m, area: baru, urutan: no,
              poin: lamaRow ? lamaRow.poin : null,
              foto_url: this.rekapFoto[lamaBersih] || null,
            })), { onConflict: "view_id,model,area" });
          if (error) throw error;
          // penanda titik ikut pindah ke nama Area yang baru
          await supabaseClient.from("repair_area_titik")
            .update({ area: baru }).in("view_id", ids).in("model", sasaran).eq("area", lamaBersih);
          await supabaseClient.from("repair_area_foto").delete().in("view_id", ids).in("model", sasaran).eq("area", lamaBersih);
        }
      } catch (e) {
        this.flash("Gagal simpan Area: " + (e.message || e), true);
      }
      await this.fetchRepairPoints(this.repairActiveViewId);
      await this.rekapMuat();
    },
    // Kolom Point: DIKETIK ANGKA biasa, tersimpan di daftar Area.
    async rekapTulisPoint(nama, nilai) {
      if (!nama) return;
      await this.rekapPastikanMilikModel();
      const angka = String(nilai || "").trim();
      const poin = angka === "" ? null : Math.max(0, parseInt(angka, 10) || 0);
      const { error } = await supabaseClient.from("repair_area_foto")
        .upsert(this.rekapModelSasaran().map((m) => ({ view_id: this.rekapViewId, model: m, area: nama, poin })),
                { onConflict: "view_id,model,area" });
      if (error) { this.flash("Gagal simpan Point: " + error.message, true); return; }
      await this.rekapMuat();
    },
    // ---- Menaruh titik di atas gambar Area ----
    // Klik di gambar -> muncul daftar titik -> pilih titiknya. Posisi itu
    // dipakai untuk menggambar kotak angka + panah, DAN menandai bahwa
    // titik itu milik Area tersebut.
    // Area yang BELUM punya gambar tetap harus bisa dihubungkan ke titik --
    // kalau tidak, Total Repair-nya selamanya nol sampai gambarnya
    // diunggah. Jadi kalau belum ada gambar, daftar titiknya langsung
    // dibuka tanpa perlu mengklik posisi (titiknya tersimpan tanpa
    // koordinat; begitu gambarnya ada tinggal ditaruh posisinya).
    // ---- Menggambar di atas foto (Mode Atur) ----
    // Posisi disimpan dalam PERSEN terhadap ukuran gambar, jadi tetap pas
    // walau gambarnya diperbesar atau saat dicetak.
    rekapPosDi(ev, el) {
      const k = el.getBoundingClientRect();
      if (!k.width || !k.height) return null;
      return {
        x: +Math.max(0, Math.min(100, ((ev.clientX - k.left) / k.width) * 100)).toFixed(2),
        y: +Math.max(0, Math.min(100, ((ev.clientY - k.top) / k.height) * 100)).toFixed(2),
      };
    },
    rekapGambarMulai(nama, ev) {
      if (!this.rekapAtur || this.rekapTaruhPos) return;
      const p = this.rekapPosDi(ev, ev.currentTarget);
      if (!p) return;
      ev.preventDefault();
      if (this.rekapAlat === "titik") {
        this.rekapTaruhPos = { area: nama, x: p.x, y: p.y, bentuk: { t: "titik" } };
        return;
      }
      if (this.rekapAlat === "jalur") this.rekapDraft = { area: nama, t: "jalur", p: [[p.x, p.y]] };
      else this.rekapDraft = { area: nama, t: "lingkaran", cx: p.x, cy: p.y, rx: 0, ry: 0 };
      try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) { /* tidak wajib */ }
    },
    rekapGambarGeser(nama, ev) {
      const d = this.rekapDraft;
      if (!d || d.area !== nama) return;
      const p = this.rekapPosDi(ev, ev.currentTarget);
      if (!p) return;
      ev.preventDefault();
      if (d.t === "jalur") {
        const t = d.p[d.p.length - 1];
        // titik terlalu rapat dibuang -- jalurnya jadi ringan & halus
        if (Math.abs(t[0] - p.x) + Math.abs(t[1] - p.y) < 1.2) return;
        d.p = d.p.concat([[p.x, p.y]]);
      } else {
        d.rx = +Math.abs(p.x - d.cx).toFixed(2);
        d.ry = +Math.abs(p.y - d.cy).toFixed(2);
      }
    },
    rekapGambarSelesai(nama, ev) {
      const d = this.rekapDraft;
      if (!d || d.area !== nama) return;
      this.rekapDraft = null;
      if (d.t === "jalur") {
        if (d.p.length < 2) return;                    // cuma sentuhan, bukan garis
        const tx = d.p.reduce((t, q) => t + q[0], 0) / d.p.length;
        const ty = d.p.reduce((t, q) => t + q[1], 0) / d.p.length;
        this.rekapTaruhPos = { area: nama, x: +tx.toFixed(2), y: +ty.toFixed(2), bentuk: { t: "jalur", p: d.p } };
      } else {
        if (d.rx < 1.5 && d.ry < 1.5) return;          // lingkaran terlalu kecil
        this.rekapTaruhPos = { area: nama, x: d.cx, y: d.cy,
                               bentuk: { t: "lingkaran", cx: d.cx, cy: d.cy, rx: d.rx, ry: d.ry } };
      }
    },
    // Jalur yang sedang ditarik, dalam bentuk teks untuk <polyline>.
    rekapDraftGaris() {
      const d = this.rekapDraft;
      if (!d || d.t !== "jalur") return "";
      return d.p.map((q) => q[0] + "," + q[1]).join(" ");
    },
    rekapMulaiTaruh(nama, adaGambar) {
      if (!adaGambar) {
        this.rekapTaruh = "";
        this.rekapTaruhPos = { area: nama, x: null, y: null };
        return;
      }
      this.rekapTaruh = this.rekapTaruh === nama ? "" : nama;
      this.rekapTaruhPos = null;
    },
    // Titik yang belum ditaruh di Area mana pun ditampilkan lebih dulu.
    rekapTitikBelumTaruh(nama) {
      const hitung = {};
      this.rekapMarker.filter((m) => m.area === nama)
        .forEach((m) => { hitung[m.point_id] = (hitung[m.point_id] || 0) + 1; });
      const lain = new Set(this.rekapMarker.filter((m) => m.area !== nama).map((m) => m.point_id));
      return (this.rekapTitik || []).map((p) => ({
        p,
        nama: String(p.label || "").trim() || "#" + ((this.rekapTitik || []).indexOf(p) + 1),
        jumlah: hitung[p.id] || 0,            // berapa kali titik ini sudah ditaruh di Area ini
        disini: !!hitung[p.id],
        diarea: lain.has(p.id) ? (this.rekapMarker.find((m) => m.point_id === p.id) || {}).area : "",
      }));
    },
    // Satu titik BOLEH ditaruh lebih dari sekali di Area yang sama.
    // Ini untuk bentuk kembar: di gambar CAD huruf C sering muncul di dua
    // tempat padahal di model 3D cuma satu area bernama C. Angkanya tetap
    // satu (datanya memang satu), tapi panahnya menunjuk ke semua tempat.
    async rekapSimpanTaruh(point) {
      const pos = this.rekapTaruhPos;
      if (!pos) return;
      await this.rekapPastikanMilikModel();
      // Satu point cuma boleh punya SATU gambar di satu Area, supaya di lembar
      // rekap selalu 1 kotak dengan 1 panah. Gambar lama untuk point yang sama
      // dibuang dulu, jadi yang baru menimpa.
      const { error: eHapus } = await supabaseClient.from("repair_area_titik").delete()
        .in("view_id", this.rekapIdModel || [this.rekapViewId])
        .in("model", this.rekapModelSasaran())
        .eq("area", pos.area).eq("point_id", point.id);
      if (eHapus) { this.flash("Gagal menimpa gambar lama: " + eHapus.message, true); return; }
      const { error } = await supabaseClient.from("repair_area_titik").insert(
        this.rekapModelSasaran().map((m) => ({
          view_id: this.rekapViewId, model: m, area: pos.area,
          point_id: point.id, x_pct: pos.x, y_pct: pos.y,
          bentuk: pos.bentuk || { t: "titik" },
        })));
      if (error) { this.flash("Gagal menaruh titik: " + error.message, true); return; }
      this.rekapTaruhPos = null;
      await this.rekapMuat();
      this.flash("Titik " + (point.label || "") + " ditaruh di " + pos.area + " \u2713");
    },
    // Hapus SATU penanda (bukan semua penanda titik itu). Dicocokkan lewat
    // koordinatnya, karena satu penaruhan menghasilkan satu baris untuk
    // tiap model sasaran dengan koordinat yang sama persis.
    async rekapHapusTaruh(nama, pointId, x, y) {
      let q = supabaseClient.from("repair_area_titik").delete()
        .in("view_id", this.rekapIdModel || [this.rekapViewId])
        .in("model", this.rekapModelSasaran()).eq("area", nama).eq("point_id", pointId);
      if (x != null && y != null) q = q.eq("x_pct", x).eq("y_pct", y);
      const { error } = await q;
      if (error) { this.flash("Gagal hapus titik: " + error.message, true); return; }
      await this.rekapMuat();
    },
    // Semua titik yang sudah ditaruh di satu Area (dipakai daftar di Mode Atur).
    rekapTaruhDiArea(nama) {
      return this.rekapMarker.filter((m) => m.area === nama && m.x_pct != null).map((m) => {
        const p = (this.rekapTitik || []).find((x) => x.id === m.point_id);
        return { kunci: m.id || (m.point_id + "-" + m.x_pct + "-" + m.y_pct),
                 point_id: m.point_id, label: (p && p.label) || "?",
                 x: Number(m.x_pct), y: Number(m.y_pct),
                 b: m.bentuk && m.bentuk.t ? m.bentuk : { t: "titik" } };
      });
    },
    async rekapUnggahFoto(nama, ev) {
      const file = ev && ev.target && ev.target.files && ev.target.files[0];
      if (ev && ev.target) ev.target.value = "";     // biar file yang sama bisa dipilih lagi
      if (!file) return;
      if (!/^image\//.test(file.type)) { this.flash("File harus berupa gambar.", true); return; }
      this.rekapUnggah = nama;
      await this.rekapPastikanMilikModel();
      try {
        const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
        const path = `area/${machineKey}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const { error: upErr } = await supabaseClient.storage.from("repair-photos").upload(path, file);
        if (upErr) throw upErr;
        const { data: pub } = supabaseClient.storage.from("repair-photos").getPublicUrl(path);
        const { error } = await supabaseClient.from("repair_area_foto")
          .upsert(this.rekapModelSasaran().map((m) => ({
            view_id: this.rekapViewId, model: m, area: nama,
            foto_url: pub.publicUrl, updated_at: new Date().toISOString(),
          })), { onConflict: "view_id,model,area" });
        if (error) throw error;
        this.rekapFoto = Object.assign({}, this.rekapFoto, { [nama]: pub.publicUrl });
        await this.rekapMuat();
        this.flash("Gambar Area " + nama + " tersimpan ✓");
      } catch (e) {
        this.flash("Gagal unggah gambar: " + (e.message || e), true);
      } finally {
        this.rekapUnggah = "";
      }
    },
    async rekapHapusFoto(nama) {
      if (!confirm("Hapus gambar Area " + nama + "?")) return;
      await this.rekapPastikanMilikModel();
      const { error } = await supabaseClient.from("repair_area_foto")
        .delete().in("view_id", this.rekapIdModel || [this.rekapViewId])
        .in("model", this.rekapModelSasaran()).eq("area", nama);
      if (error) { this.flash("Gagal hapus gambar: " + error.message, true); return; }
      const salin = Object.assign({}, this.rekapFoto); delete salin[nama];
      this.rekapFoto = salin;
      await this.rekapMuat();
      this.flash("Gambar Area " + nama + " dihapus ✓");
    },
    rekapRasioTeks() {
      const r = this.rekapData && this.rekapData.ringkasan;
      if (!r) return "-";
      return (Math.round(r.rasio * 10) / 10).toString().replace(".", ",") + "%";
    },
    rekapExportExcel() {
      const d = this.rekapData;
      if (!d) return;
      const rows = d.baris.map((r) => ({
        No: r.no,
        Area: r.area,
        Point: r.point,
        "Posisi & Kategori": r.foto ? "(gambar)" : "",
        "Total Repair": r.total,
        "After Repair OK": r.ok,
        "After Repair NG": r.ng,
      }));
      // Ringkasan ditempel sebagai baris terakhir supaya ikut terbawa ke
      // Excel dalam satu lembar (tidak perlu sheet kedua).
      rows.push({ No: "", Area: "", Point: "", "Posisi & Kategori": "", "Total Repair": "", "After Repair OK": "", "After Repair NG": "" });
      rows.push({ No: "", Area: "QTY REPAIR POINT", Point: d.ringkasan.qtyPoint, "Posisi & Kategori": "", "Total Repair": "", "After Repair OK": "", "After Repair NG": "" });
      rows.push({ No: "", Area: "QTY REPAIR PART (Pcs)", Point: d.ringkasan.qtyPart, "Posisi & Kategori": "", "Total Repair": "", "After Repair OK": "", "After Repair NG": "" });
      rows.push({ No: "", Area: "TOTAL PRODUKSI (Pcs)", Point: d.ringkasan.totalProduksi, "Posisi & Kategori": "", "Total Repair": "", "After Repair OK": "", "After Repair NG": "" });
      rows.push({ No: "", Area: "REPAIR RASIO (%)", Point: this.rekapRasioTeks(), "Posisi & Kategori": "", "Total Repair": "", "After Repair OK": "", "After Repair NG": "" });
      const nama = `RECORD_REPAIR_${d.header.line}_${d.header.model}_${this.rekapBulan}`.replace(/[^A-Za-z0-9_\-]/g, "");
      exportRowsToExcel(nama, rows);
    },
    // PDF: pakai mesin cetak yang sudah ada (#dkdPrintArea + body.dkd-printing),
    // isinya SALINAN lembar rekap. Kertas dipaksa mendatar lewat <style>
    // sementara -- tiga blok bersebelahan tidak cukup di kertas berdiri.
    async rekapCetak() {
      if (!this.rekapData) return;
      // Mode Atur dimatikan dulu: kalau tidak, yang tersalin ke kertas
      // adalah kotak ketik & tombol, bukan tulisannya.
      if (this.rekapAtur) {
        this.rekapAtur = false;
        await this.$nextTick();
      }
      const lembar = document.querySelector(".rekap-sheet");
      if (!lembar) { this.flash("Lembar rekap belum siap, coba lagi.", true); return; }
      let area = document.getElementById("dkdPrintArea");
      if (!area) {
        area = document.createElement("div");
        area.id = "dkdPrintArea";
        document.body.appendChild(area);
      }
      area.innerHTML = "";
      const gaya = document.createElement("style");
      gaya.id = "rekapPageStyle";
      gaya.textContent = "@page { size: A4 landscape; margin: 8mm; }";
      document.head.appendChild(gaya);
      const salinan = lembar.cloneNode(true);
      salinan.classList.add("rekap-sheet-print");
      // WAJIB: buang semua atribut Alpine dari salinannya. #dkdPrintArea
      // ditempel di <body>, DI LUAR x-data -- kalau atributnya dibiarkan,
      // Alpine ikut menghidupkan salinan ini dan setiap x-text/x-for gagal
      // ("rekapData is not defined"), lalu isi selnya malah DIKOSONGKAN.
      // Yang dicetak memang cuma potret, jadi tidak butuh Alpine lagi.
      salinan.querySelectorAll("template").forEach((t) => t.remove());
      [salinan, ...salinan.querySelectorAll("*")].forEach((el) => {
        [...el.attributes].forEach((a) => {
          const n = a.name;
          if (n.startsWith("x-") || n.startsWith(":") || n.startsWith("@") || n.startsWith("x-bind") || n.startsWith("x-on")) el.removeAttribute(n);
        });
      });
      area.appendChild(salinan);
      const cleanup = () => {
        document.body.classList.remove("dkd-printing");
        area.innerHTML = "";
        const g = document.getElementById("rekapPageStyle");
        if (g) g.remove();
        window.removeEventListener("afterprint", cleanup);
      };
      document.body.classList.add("dkd-printing");
      window.print();
      window.addEventListener("afterprint", cleanup);
    },
    // Kolom PIC di Riwayat Repair: nama pengisi (dari login saat input), otomatis -- tidak ada di form.
    buildVer() { return DKD_BUILD; },
    // "2026-11-03 01:30" -- tanggal + jam jadi satu (jam kosong -> tanggal saja)
    // NG Inline: jam = JAM STAMP (cap waktu input, created_at). Kalau tidak ada, baru jam kejadian.
    jamStampNg(row) {
      if (row && row.created_at) {
        const d = new Date(row.created_at);
        if (!Number.isNaN(d.getTime())) return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      }
      return this.jamNg(row);
    },
    tanggalJamNg(row) {
      const j = this.jamStampNg(row);
      return (row && row.tanggal ? row.tanggal : "-") + (j && j !== "-" ? " " + j : "");
    },
    // Riwayat Repair: "2026-11-04 09:00" (jam dari kolom jam, atau waktu kejadian)
    tanggalJamRepair(row) {
      const j = this.jamNg(row);
      return (row && row.tanggal ? row.tanggal : "-") + (j && j !== "-" ? " " + j : "");
    },
    // Jam kejadian NG Inline (HH:MM) -- supaya kelihatan siang/malam. Data lama tanpa jam -> '-'.
    jamNg(row) {
      if (!row) return "-";
      if (row.jam) return String(row.jam).slice(0, 5);
      if (row.waktu_kejadian) {
        const d = new Date(row.waktu_kejadian);
        if (!Number.isNaN(d.getTime())) return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      }
      // Data lama (dari Spreadsheet) tidak menyimpan jam kejadian -> pakai cap waktu input (created_at).
      if (row.created_at) {
        const d = new Date(row.created_at);
        if (!Number.isNaN(d.getTime())) return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      }
      return "-";
    },
    repairPicNama(row) {
      return (row && row.created_by && this.repairPic[row.created_by]) || "-";
    },

    openRepairPoint(point, touch) {
      // Koordinat ketukan DITARIK ke garis area dulu sebelum disimpan, jadi
      // yang masuk database sudah menempel di garis merah -- bukan cuma
      // tampilannya yang dirapikan. Gunanya jaga-jaga kalau ketukan meleset
      // sedikit (lebar garis tetap punya ketebalan, jadi titik bisa jatuh
      // agak ke tepi). Perapian saat menggambar tetap dipertahankan sebagai
      // jaring pengaman untuk catatan lama.
      const tarik = touch ? this.tarikKeArea(point, touch) : null;
      this.repairModalTouch = tarik
        ? { x: +Number(tarik.x).toFixed(4), y: +Number(tarik.y).toFixed(4), z: +Number(tarik.z).toFixed(4) }
        : null;
      if (this.repairEditMode) return; // di mode edit, klik ditangani handleRepair3DClick (lihat viewer 3D)
      if (document.documentElement.classList.contains("repair-solo")) return; // tampilan Dashboard Line: hanya lihat
      this.editingRepairId = null;
      this.repairModalPoint = point;
      // Dibuka dari kolom Repair di Input Produksi -> Tanggal & Jam diambil
      // dari blok jam baris itu (rpBatas), bukan jam sekarang. Part No tetap
      // dicari otomatis oleh syncRepairPartFromProduction() di bawah, jadi
      // pasti cocok dengan baris produksi yang bersangkutan.
      const bt = this.rpBatas;
      this.repairForm = {
        tanggal: bt ? bt.tanggal : hariProduksiStr(new Date()),
        jam: bt ? bt.jam : localTimeStr(new Date()),
        part_number: "", qty: "", qty_part: "", kategori_repair: "", ok_ng: "",
      };
      this.repairPartLocked = false; this.repairPartHint = "";
      this.repairModalOpen = true;
      this.syncRepairPartFromProduction();
    },
    editRepairLog(row) {
      const point = this.repairPoints.find((p) => p.id === row.point_id) || { id: row.point_id, label: row.point_label };
      this.editingRepairId = row.id;
      this.repairModalPoint = point;
      this.repairForm = { tanggal: row.tanggal, jam: row.jam || localTimeStr(new Date()), part_number: row.part_number || "", qty: row.qty, qty_part: row.qty_part == null ? "" : row.qty_part, kategori_repair: row.kategori_repair, ok_ng: row.ok_ng || "" };
      this.repairModalOpen = true;
    },
    // Jam diubah: kalau waktu kejadiannya jadi di masa depan, berarti yang dimaksud hari produksi sebelumnya
    // (mis. jam 07:06 mengisi Repair shift 2 jam 03:00) -> tanggal mundur 1 hari.
    repairJamBerubah() {
      const f = this.repairForm;
      const iso = waktuRepairIso(f.tanggal, f.jam);
      if (iso && new Date(iso).getTime() > Date.now() + 5 * 60000) {
        const d = new Date(f.tanggal + "T00:00:00"); d.setDate(d.getDate() - 1);
        f.tanggal = localDateStr(d);
      }
      this.syncRepairPartFromProduction();
    },
    // Keterangan di bawah Tanggal/Jam: hari produksi & shift.
    repairHariInfo() {
      const f = this.repairForm || {};
      if (!f.tanggal || !f.jam) return "";
      const fmt = (t) => { const d = new Date(t + "T00:00:00"); return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" }); };
      const shift = f.jam >= "07:00" && f.jam < "19:30" ? "Shift 1" : "Shift 2";
      let info = "Hari produksi " + fmt(f.tanggal) + " · " + shift;
      if (f.jam < "07:00") { const d = new Date(f.tanggal + "T00:00:00"); d.setDate(d.getDate() + 1); info += " (dini hari " + fmt(localDateStr(d)) + ")"; }
      return info;
    },
    closeRepairModal() {
      this.repairModalOpen = false; this.repairModalPoint = null; this.editingRepairId = null; this.repairModalTouch = null;
    },
    async syncRepairPartFromProduction() {
      // Auto-fill Part No dari Input Produksi berdasarkan tanggal & jam -- sama logikanya dengan NG Inline
      const iso = waktuRepairIso(this.repairForm.tanggal, this.repairForm.jam);
      if (!iso) { this.repairPartLocked = false; this.repairPartHint = ""; return; }

      const { data: prod, error } = await supabaseClient
        .from("production_log")
        .select("part_number")
        .eq("mesin", machineKey)
        .lte("waktu_awal", iso)
        .gte("waktu_akhir", iso)
        .order("waktu_awal", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !prod || !prod.part_number) {
        this.repairForm.part_number = "";
        this.repairPartLocked = false;
        this.repairPartHint = "Tidak ada Input Produksi pada jam ini -- cek kembali Tanggal & Jam.";
        return;
      }

      this.repairForm.part_number = prod.part_number;
      this.repairPartLocked = true;
      this.repairPartHint = `Otomatis dari Input Produksi jam ${this.repairForm.jam} (${prod.part_number}).`;
    },
    // Kolom production_log.repair disetel ulang dari repair_log untuk baris
    // produksi yang memuat jam kejadian itu.
    //
    // Perlu, karena kolom Repair di Input Produksi per jam sudah tidak
    // diketik tangan lagi: tanpa ini, kolom di tabel produksi akan diam di
    // angka lama, dan semua yang membacanya LANGSUNG dari database
    // (dashboard line, Dashboard Exhaust, kiriman ke Spreadsheet) ikut
    // ketinggalan. Aturan penempelannya sama persis dengan Downtime:
    // waktu_awal <= jam kejadian < waktu_akhir.
    async syncRepairKeProduksi(tanggal, jam) {
      const iso = waktuRepairIso(tanggal, jam);
      if (!iso) return;
      try {
        const { data, error } = await supabaseClient.from("production_log")
          .select("id, mesin, stasiun, waktu_awal, waktu_akhir")
          .eq("mesin", machineKey)
          .lte("waktu_awal", iso)
          .gt("waktu_akhir", iso)
          .order("waktu_awal", { ascending: false })
          .limit(1);
        if (error) throw error;
        const baris = (data || [])[0];
        if (!baris) return;   // repair di luar jam produksi: tidak ada baris yang perlu disetel
        const rpRows = await ambilRepairUntukBaris(supabaseClient, machineKey, [baris]);
        const byRow = cocokkanRepairKeBaris([baris], rpRows);
        const total = Math.round(totalPcsRepair(byRow[baris.id]));
        const { error: errUbah } = await supabaseClient.from("production_log")
          .update({ repair: total }).eq("id", baris.id);
        if (errUbah) throw errUbah;
      } catch (err) {
        // Angka di layar tetap benar (dihitung ulang dari repair_log), jadi
        // kegagalan di sini tidak boleh membatalkan simpan Repair-nya.
        console.warn("Gagal menyetel kolom Repair di Input Produksi:", err.message || err);
      }
    },
    // Setelah Repair berubah: tabel produksi dimuat ulang supaya kolom
    // Repair di Input Produksi per jam langsung ikut berubah. Baris yang
    // sedang diketik dilindungi -- pjMuat() membangun ulang semua baris,
    // jadi jangan dijalankan kalau masih ada perubahan yang belum tersimpan.
    async segarkanRepairProduksi() {
      await this.fetchProduction();
      if (this.pjOpen && !this.pjDirty && !this.pjSibuk && !this.pjEdit) this.pjMuat();
    },
    async submitRepairPoint() {
      const f = this.repairForm;
      if (!f.tanggal || !f.jam || !f.part_number || !f.qty || Number(f.qty) <= 0
          || !f.qty_part || Number(f.qty_part) <= 0 || !f.kategori_repair || !f.ok_ng) {
        this.flash("Tanggal, Jam, Part No, Qty Repair Point, Qty Repair Part, Kategori Repair, dan OK/NG wajib diisi.", true); return;
      }
      // Dibuka dari kolom Repair di Input Produksi: jamnya tidak boleh keluar
      // dari blok baris itu, kalau tidak angkanya akan muncul di baris lain.
      if (this.rpBatas && !this.editingRepairId) {
        const w = waktuRepairIso(f.tanggal, f.jam);
        const t = w ? new Date(w).getTime() : NaN;
        if (!Number.isFinite(t) || t < new Date(this.rpBatas.minIso).getTime() || t >= new Date(this.rpBatas.maxIso).getTime()) {
          this.flash("Jam Repair harus berada di dalam blok " + this.rpBatas.label + " pada baris produksi itu.", true); return;
        }
      }
      // Tanggal & jam SEBELUM diubah: kalau jamnya dipindah ke blok lain,
      // kolom Repair blok yang lama juga harus ikut disetel ulang.
      const lama = this.editingRepairId ? (this.repairLogRows || []).find((r) => r.id === this.editingRepairId) : null;
      const asal = lama ? { tanggal: lama.tanggal, jam: lama.jam } : null;
      this.repairSaving = true;
      const payload = {
        mesin: machineKey, tanggal: f.tanggal, jam: f.jam, waktu_kejadian: waktuRepairIso(f.tanggal, f.jam),
        view_id: this.repairActiveViewId, point_id: this.repairModalPoint?.id || null,
        point_label: this.repairModalPoint?.label || null,
        part_number: f.part_number, qty: Number(f.qty), qty_part: Number(f.qty_part), kategori_repair: f.kategori_repair,
        ok_ng: f.ok_ng,
      };
      try {
        if (this.editingRepairId) {
          let r = await supabaseClient.from("repair_log").update(payload).eq("id", this.editingRepairId).select().single();
          if (r.error && /qty_part/.test(r.error.message || "")) {
            // Kolom Qty Repair Part belum ada di database -> simpan tanpa kolom itu dulu.
            const tanpaQp = Object.assign({}, payload); delete tanpaQp.qty_part;
            r = await supabaseClient.from("repair_log").update(tanpaQp).eq("id", this.editingRepairId).select().single();
            if (!r.error) this.flash("Tersimpan, tapi Qty Repair Part belum bisa disimpan (database belum diperbarui).", true);
          }
          if (r.error && /ok_ng/.test(r.error.message || "")) {
            // Kolom OK/NG belum ada di database (SQL-nya belum dijalankan) -> tetap simpan tanpa kolom itu.
            const tanpa = Object.assign({}, payload); delete tanpa.ok_ng;
            r = await supabaseClient.from("repair_log").update(tanpa).eq("id", this.editingRepairId).select().single();
            if (!r.error) this.flash("Tersimpan, tapi OK/NG belum bisa disimpan (database belum diperbarui).", true);
          }
          const { data, error } = r;
          if (error) throw error;
          this.repairLogRows = this.repairLogRows.map((r) => (r.id === data.id ? data : r));
          this.flash("Data Repair berhasil diupdate.");
        } else {
          payload.created_by = this.session.user.id;
          const t = this.repairModalTouch;
          if (t) { payload.touch_x = t.x; payload.touch_y = t.y; payload.touch_z = t.z; }
          let res = await supabaseClient.from("repair_log").insert(payload).select().single(); let tanpaSentuh = false, tanpaOkNg = false;
          if (res.error && /qty_part/.test(res.error.message || "")) {
            // Kolom Qty Repair Part belum ada di database -> simpan tanpa kolom itu dulu.
            delete payload.qty_part;
            res = await supabaseClient.from("repair_log").insert(payload).select().single();
            this.flash("Tersimpan, tapi Qty Repair Part belum bisa disimpan (database belum diperbarui).", true);
          }
          if (res.error && /ok_ng/.test(res.error.message || "")) {
            // Kolom OK/NG belum ada di database (SQL-nya belum dijalankan) -> tetap simpan tanpa kolom itu.
            delete payload.ok_ng;
            res = await supabaseClient.from("repair_log").insert(payload).select().single();
            tanpaOkNg = true;
          }
          if (res.error && t && /touch_/.test(res.error.message || "")) {
            // Kolom posisi sentuh belum ada di database (migration belum dijalankan) -> tetap simpan tanpa posisi.
            delete payload.touch_x; delete payload.touch_y; delete payload.touch_z;
            res = await supabaseClient.from("repair_log").insert(payload).select().single();
            tanpaSentuh = true;
          }
          const { data, error } = res;
          if (error) throw error;
          this.repairLogRows.unshift(data);
          this.muatRepairPic([data]);
          if (tanpaSentuh || tanpaOkNg) this.flash("Repair tersimpan, tapi " + (tanpaOkNg ? "OK/NG" : "posisi sentuh") + " belum bisa disimpan (database belum diperbarui).", true); else this.flash("Data Repair tersimpan.");
        }
        const jamSama = asal && String(asal.jam || "").slice(0, 5) === String(f.jam || "").slice(0, 5) && asal.tanggal === f.tanggal;
        await this.syncRepairKeProduksi(f.tanggal, f.jam);
        if (asal && !jamSama) await this.syncRepairKeProduksi(asal.tanggal, asal.jam);
        this.closeRepairModal();
        this.rpBatas = null;   // konteks "dari Input Produksi" selesai dipakai
        if (this.rekapBuka) this.rekapMuat();   // rekap yang terbuka ikut diperbarui
        await this.segarkanRepairProduksi();
      } catch (err) {
        this.flash("Gagal simpan Repair: " + (err.message || err), true);
      } finally {
        this.repairSaving = false;
      }
    },
    async deleteRepairLog(id) {
      if (!confirm("Hapus data Repair ini?")) return;
      const dibuang = (this.repairLogRows || []).find((r) => r.id === id);
      const { error } = await supabaseClient.from("repair_log").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.repairLogRows = this.repairLogRows.filter((r) => r.id !== id);
      if (dibuang) await this.syncRepairKeProduksi(dibuang.tanggal, dibuang.jam);
      if (this.rekapBuka) this.rekapMuat();
      await this.segarkanRepairProduksi();
    },

    // ---- Master Data: Kategori Repair ----
    async addMasterRepairKategori() {
      const v = (this.newRepairKategoriValue || "").trim(); if (!v) return;
      const { data, error } = await supabaseClient.from("repair_kategori").insert({ value: v }).select().single();
      if (error) { this.flash("Gagal tambah: " + error.message, true); return; }
      this.repairKategoriOptions.push(data);
      this.repairKategoriOptions.sort((a, b) => a.value.localeCompare(b.value));
      this.newRepairKategoriValue = ""; this.flash("Kategori Repair ditambahkan.");
    },
    async deleteMasterRepairKategori(id) {
      if (!confirm("Hapus kategori repair ini?")) return;
      const { error } = await supabaseClient.from("repair_kategori").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.repairKategoriOptions = this.repairKategoriOptions.filter((r) => r.id !== id);
    },

    // ---- Master Data: Point & Model 3D (admin) ----
    toggleRepairEditMode() {
      this.repairEditMode = !this.repairEditMode;
      // Keluar dari Mode Edit -> batalkan pilihan Point & sub-mode Geser/
      // Edit Titik yang mungkin masih aktif, biar gak "nyangkut".
      if (!this.repairEditMode) { this.repairSelectedPointId = null; this.repairPointActionMode = null; }
      // Garis las tampil beda tergantung mode -- selalu keliatan pas lagi
      // Mode Edit (biar admin bisa lihat & kelola semua Point), tapi
      // sengaja DIBUAT INVISIBLE di Mode Lihat biasa sampai di-hover
      // (lihat buildWeldLineMarker) -- jadi perlu gambar ulang tiap kali
      // mode-nya ganti.
      this.rebuildRepairMarkers();
    },
    async deleteRepairPoint(id) {
      if (!confirm("Hapus Point ini?")) return;
      const { error } = await supabaseClient.from("repair_points").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus Point: " + error.message, true); return; }
      this.repairPoints = this.repairPoints.filter((p) => p.id !== id);
      if (this.repairSelectedPointId === id) { this.repairSelectedPointId = null; this.repairPointActionMode = null; }
      this.rebuildRepairMarkers();
    },
    onRepairNewViewFileChange(ev) {
      this.repairNewViewFile = ev.target.files[0] || null;
    },
    async addRepairView() {
      const label = (this.repairNewViewLabel || "").trim();
      if (!label || !this.repairNewViewFile) { this.flash("Nama Part dan file model wajib diisi.", true); return; }
      const ext = (this.repairNewViewFile.name.split(".").pop() || "").toLowerCase();
      if (ext !== "stl" && ext !== "3mf") { this.flash("File model harus format .stl atau .3mf", true); return; }
      this.repairViewUploading = true;
      try {
        const file = this.repairNewViewFile;
        const path = `models/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const { error: upErr } = await supabaseClient.storage.from("repair-models").upload(path, file);
        if (upErr) throw upErr;
        const { data: pub } = supabaseClient.storage.from("repair-models").getPublicUrl(path);
        const nextOrder = this.repairViews.length > 0 ? Math.max(...this.repairViews.map((v) => v.sort_order || 0)) + 1 : 1;
        const { data, error } = await supabaseClient.from("repair_views")
          .insert({ label, model_url: pub.publicUrl, kind: "3d", sort_order: nextOrder, mesin: machineKey, color: this.repairNewViewColor || "#9aa4ad" }).select().single();
        if (error) throw error;
        this.repairViews.push(data);
        this.repairActiveViewId = data.id;
        this.repairPoints = [];
        this.repairNewViewLabel = ""; this.repairNewViewFile = null; this.repairNewViewColor = "#9aa4ad";
        this.flash("Model 3D part baru ditambahkan.");
        await this.initRepair3DViewerIfNeeded();
      } catch (err) {
        this.flash("Gagal upload model 3D: " + (err.message || err), true);
      } finally {
        this.repairViewUploading = false;
      }
    },
    async updateRepairViewColor(view, color) {
      const { error } = await supabaseClient.from("repair_views").update({ color }).eq("id", view.id);
      if (error) { this.flash("Gagal ganti warna: " + error.message, true); return; }
      view.color = color;
      // .3mf sudah bawa warna asli dari file-nya sendiri (per-bagian bisa
      // beda-beda) -- picker warna manual cuma berlaku buat .stl (yang
      // memang gak punya info warna sama sekali), jadi di-skip kalau
      // mesh-nya ternyata Group hasil load .3mf.
      if (repairThreeState && repairThreeState.currentViewId === view.id && repairThreeState.mesh && repairThreeState.mesh.material) {
        repairThreeState.mesh.material.vertexColors = false;
        repairThreeState.mesh.material.color.set(color);
        repairThreeState.mesh.material.needsUpdate = true;
      }
    },
    async deleteRepairView(id) {
      if (!confirm("Hapus model 3D ini beserta semua point-nya?")) return;
      const { error } = await supabaseClient.from("repair_views").delete().eq("id", id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      const cached = repairGeometryCache.get(id);
      if (cached) {
        cached.object.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m.dispose());
        });
        repairGeometryCache.delete(id);
      }
      const deletedView = this.repairViews.find((v) => v.id === id);
      if (deletedView && deletedView.model_url) {
        repairModelBytesPromises.delete(deletedView.model_url);
        if (typeof caches !== "undefined") {
          caches.open("repair-models-v1").then((c) => c.delete(deletedView.model_url)).catch(() => {});
        }
      }
      this.repairViews = this.repairViews.filter((v) => v.id !== id);
      if (this.repairActiveViewId === id) {
        this.repairActiveViewId = this.repairViews[0]?.id || null;
        this.repairPoints = [];
        this.teardownRepair3D();
        if (this.repairActiveViewId) {
          await this.fetchRepairPoints(this.repairActiveViewId);
          await this.initRepair3DViewerIfNeeded();
        }
      }
    },

    // ================= REPAIR 3D VIEWER (Three.js) =================
    // Library Three.js dimuat lewat dynamic import (lazy, baru dipanggil
    // pas tab Repair pertama kali dibuka) supaya halaman tetap ringan
    // kalau user tidak pernah buka tab Repair.
    async ensureThreeLib() {
      if (!window.__threeLib) {
        // 3MFLoader (+ library unzip fflate) TIDAK ikut dimuat di sini --
        // cuma dipakai kalau ada part .3mf, lihat ensureThreeMFLoader().
        const [THREE, loaderMod, controlsMod] = await Promise.all([
          import("https://esm.sh/three@0.160.0"),
          import("https://esm.sh/three@0.160.0/examples/jsm/loaders/STLLoader.js"),
          // TrackballControls dipakai (bukan OrbitControls) SUPAYA rotasi
          // bener-bener bebas tanpa sumbu atas-bawah tetap -- OrbitControls
          // punya "kutub" (atas/bawah) yang bikin putaran vertikal mentok
          // dan harus balik arah. TrackballControls tidak punya batasan itu:
          // muter dari titik A, keliling terus ke segala arah, balik lagi
          // ke A tanpa pernah kejeduk.
          import("https://esm.sh/three@0.160.0/examples/jsm/controls/TrackballControls.js"),
        ]);
        window.__threeLib = { THREE, STLLoader: loaderMod.STLLoader, TrackballControls: controlsMod.TrackballControls };
      }
      return window.__threeLib;
    },
    async ensureThreeMFLoader() {
      const lib = await this.ensureThreeLib();
      if (!lib.ThreeMFLoader) {
        const mfMod = await import("https://esm.sh/three@0.160.0/examples/jsm/loaders/3MFLoader.js");
        lib.ThreeMFLoader = mfMod.ThreeMFLoader;
      }
      return lib.ThreeMFLoader;
    },
    // Unduh file model 3D sebagai ArrayBuffer, dengan:
    // - progress (persen) buat teks overlay loading,
    // - cache PERMANEN di HP/browser (Cache Storage) khusus file hasil upload
    //   Supabase Storage. Nama file upload selalu unik (timestamp + acak,
    //   lihat addRepairView), jadi aman disimpan selamanya: buka tab Repair
    //   berikutnya file diambil dari penyimpanan lokal, tidak unduh ulang.
    //   Cache Storage cuma ada di https/localhost -- kalau dibuka lewat
    //   file:// otomatis jatuh ke unduh biasa.
    getRepairModelBytes(url) {
      if (repairModelBytesPromises.has(url)) return repairModelBytesPromises.get(url);
      const p = (async () => {
        const persistent = typeof caches !== "undefined" && /\/storage\/v1\/object\/public\//.test(url);
        let cache = null;
        if (persistent) {
          try {
            cache = await caches.open("repair-models-v1");
            const hit = await cache.match(url);
            if (hit) return await hit.arrayBuffer();
          } catch { cache = null; }
        }
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} saat mengunduh model 3D`);
        const total = Number(res.headers.get("content-length")) || 0;
        let buf;
        if (res.body && res.body.getReader && total > 0) {
          const reader = res.body.getReader();
          const chunks = []; let loaded = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value); loaded += value.length;
            if (this.repairModelLoading) {
              this.repairModelStatus = `Mengunduh model 3D... ${Math.min(99, Math.round((loaded / total) * 100))}%`;
            }
          }
          const all = new Uint8Array(loaded); let offset = 0;
          chunks.forEach((c) => { all.set(c, offset); offset += c.length; });
          buf = all.buffer;
        } else {
          buf = await res.arrayBuffer();
        }
        if (cache) {
          cache.put(url, new Response(buf.slice(0), { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
        }
        return buf;
      })();
      repairModelBytesPromises.set(url, p);
      // kalau gagal, jangan disimpan -- biar bisa dicoba ulang
      p.catch(() => repairModelBytesPromises.delete(url));
      return p;
    },
    // Unduh file model part yang AKTIF di belakang layar setelah halaman
    // selesai dimuat, supaya pas operator buka tab Repair tinggal
    // menampilkan. Karena ada cache permanen di atas, unduhan beneran cuma
    // terjadi SEKALI per HP per file. Dilewati kalau mode hemat data aktif.
    prefetchActiveRepairModel() {
      if (navigator.connection && navigator.connection.saveData) return;
      const view = this.activeRepairView();
      if (!view || view.kind !== "3d" || !view.model_url) return;
      if (repairGeometryCache.has(view.id)) return;
      this.getRepairModelBytes(view.model_url).catch(() => { /* dicoba lagi pas tab Repair dibuka */ });
    },
    // Dipanggil lewat x-effect tiap kali tab / view aktif berubah.
    async initRepair3DViewerIfNeeded() {
      if (this.tab !== "repair") { this.pauseRepair3D(); return; }
      const view = this.activeRepairView();
      if (!view || view.kind !== "3d" || !view.model_url) { this.pauseRepair3D(); return; }
      await this.$nextTick();
      const container = this.$refs.repair3dCanvas;
      if (!container) return;
      if (repairThreeState && repairThreeState.currentViewId === view.id) {
        this.resumeRepair3D();
        return;
      }
      if (repairLoadInFlightViewId === view.id) return; // sudah sedang dimuat
      await this.loadRepairModel(container, view);
    },
    async loadRepairModel(container, view) {
      const cached = repairGeometryCache.get(view.id);
      repairLoadInFlightViewId = view.id;
      this.repairModelLoading = !cached; // sudah pernah dibuka -> gak usah tampil "Memuat..." lagi
      this.repairModelStatus = "Menyiapkan tampilan 3D...";
      try {
        // Library 3D & file model diambil BARENGAN (dulu berurutan: tunggu
        // library selesai dulu, baru mulai unduh file model).
        const bytesPromise = cached ? null : this.getRepairModelBytes(view.model_url);
        if (bytesPromise) bytesPromise.catch(() => {}); // error ditangani di bawah
        const { THREE, STLLoader, TrackballControls } = await this.ensureThreeLib();

        let mesh, bbox;
        if (cached) {
          mesh = cached.object; bbox = cached.box;
        } else {
          const isThreeMF = /\.3mf(\?|$)/i.test(view.model_url);
          if (isThreeMF) {
            // .3mf SUDAH bawa warna asli dari file CAD-nya (beda sama .stl
            // yang polos tanpa warna) -- jadi material-nya TIDAK disentuh
            // sama sekali di sini, dipakai apa adanya dari file.
            const [ThreeMFLoader, buf] = await Promise.all([this.ensureThreeMFLoader(), bytesPromise]);
            this.repairModelStatus = "Memproses model 3D...";
            mesh = new ThreeMFLoader().parse(buf);
            bbox = new THREE.Box3().setFromObject(mesh);
          } else {
            const buf = await bytesPromise;
            this.repairModelStatus = "Memproses model 3D...";
            const geometry = new STLLoader().parse(buf);
            geometry.computeVertexNormals();
            geometry.computeBoundingBox();
            const hasVertexColors = !!(geometry.attributes && geometry.attributes.color);
            const material = new THREE.MeshStandardMaterial(
              hasVertexColors
                ? { vertexColors: true, metalness: 0.2, roughness: 0.6 }
                : { color: view.color || "#9aa4ad", metalness: 0.2, roughness: 0.6 }
            );
            mesh = new THREE.Mesh(geometry, material);
            bbox = geometry.boundingBox.clone();
          }
          repairGeometryCache.set(view.id, { object: mesh, box: bbox });
          repairModelBytesPromises.delete(view.model_url); // sudah jadi mesh, bytes mentah tidak perlu disimpan
        }

        // Selama menunggu unduhan, operator bisa saja pindah part / pindah
        // tab. Mesh sudah tersimpan di cache, tapi jangan bangun viewer
        // untuk part yang sudah tidak dibuka (nanti ditimpa viewer lain).
        if (this.tab !== "repair" || this.repairActiveViewId !== view.id) return;

        this.teardownRepair3D();
        container.innerHTML = "";

        const width = container.clientWidth || 320;
        const height = container.clientHeight || 360;
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 5000);
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height);
        renderer.setClearColor(0x000000, 0); // transparan
        container.appendChild(renderer.domElement);

        scene.add(new THREE.AmbientLight(0xffffff, 0.75));
        const dir1 = new THREE.DirectionalLight(0xffffff, 0.55); dir1.position.set(1, 1.4, 1); scene.add(dir1);
        const dir2 = new THREE.DirectionalLight(0xffffff, 0.3); dir2.position.set(-1, -0.6, -1); scene.add(dir2);

        // Part yang sudah pernah dibuka sebelumnya (di line/sesi yang sama)
        // dipakai lagi dari cache (lihat di atas) -- gak perlu download &
        // parse ulang file-nya, makanya ganti-ganti tombol part jadi instan.
        const center = new THREE.Vector3(); bbox.getCenter(center);
        const size = new THREE.Vector3(); bbox.getSize(size);
        // Geser mesh biar center-nya di titik (0,0,0) -- titik Repair TETAP
        // disimpan dalam koordinat asli STL (anak dari mesh ini), jadi ikut
        // pindah otomatis kalau transform mesh berubah.
        mesh.position.set(-center.x, -center.y, -center.z);
        scene.add(mesh);

        // --- TrackballControls: rotasi BENER-BENER BEBAS, tanpa "kutub" ---
        // Beda sama OrbitControls yang punya sumbu atas-bawah tetap (jadi
        // putaran vertikal mentok di kutub & harus balik arah),
        // TrackballControls muter berdasarkan rotasi bola bebas (arcball) --
        // bisa digulir terus-menerus ke segala arah, dari titik A keliling
        // penuh balik lagi ke A, tanpa pernah kejeduk/mentok.
        const controls = new TrackballControls(camera, renderer.domElement);
        controls.rotateSpeed = 3.2;
        controls.zoomSpeed = 1.1;
        controls.staticMoving = false;        // ada inertia halus pas dilepas
        controls.dynamicDampingFactor = 0.12; // makin kecil = makin "licin"/lama redanya

        // --- ZOOM BEBAS, TANPA BATAS ---
        controls.minDistance = 0;
        controls.maxDistance = Infinity;

        // Zoom bawaan TrackballControls DIMATIKAN karena selalu menuju titik
        // tengah. Diganti penanganan sendiri (pasangZoomKeKursor) yang menuju
        // titik di bawah kursor / titik tengah cubitan.
        controls.noZoom = true;

        // --- POSISI PART SELALU DI TENGAH (TIDAK BOLEH GESER) ---
        // Pan (geser) dimatikan total -- baik drag klik-kanan di desktop
        // maupun drag 2 jari di HP -- supaya target kamera permanen di
        // titik (0,0,0), pas di tengah part. User cuma bisa PUTAR & ZOOM,
        // part tidak akan pernah "kabur" dari tengah kolom.
        controls.noPan = true;

        // Arah lihat default -- dikembalikan ke sudut diagonal semula
        // (sesuai referensi gambar: besar, di tengah, kelihatan semua sisi
        // part sekaligus). camera.up TIDAK diubah (default 0,1,0).
        const viewDir = new THREE.Vector3(1, 0.65, 1).normalize();

        // Jarak kamera dihitung PAS berdasarkan proyeksi kotak part ke layar
        // (bukan cuma perkiraan bola), jadi part tampil sebesar mungkin
        // memenuhi kolom tanpa kepotong -- basis "right/up" di sini CUMA
        // dipakai buat hitung ukuran, TIDAK memengaruhi camera.up beneran.
        const half = new THREE.Vector3(size.x / 2, size.y / 2, size.z / 2);
        const upHint = Math.abs(viewDir.dot(new THREE.Vector3(0, 1, 0))) > 0.95
          ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
        const right = new THREE.Vector3().crossVectors(upHint, viewDir).normalize();
        const projUp = new THREE.Vector3().crossVectors(viewDir, right).normalize();

        let maxRight = 0, maxUp = 0;
        for (let i = 0; i < 8; i++) {
          const corner = new THREE.Vector3(
            (i & 1 ? half.x : -half.x),
            (i & 2 ? half.y : -half.y),
            (i & 4 ? half.z : -half.z)
          );
          maxRight = Math.max(maxRight, Math.abs(corner.dot(right)));
          maxUp = Math.max(maxUp, Math.abs(corner.dot(projUp)));
        }

        const aspect = width / height;
        const vFovRad = camera.fov * (Math.PI / 180);
        const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
        const paddingFactor = 1.02; // ruang napas tipis di tepi -- part tampil lebih besar
        const distV = maxUp / Math.tan(vFovRad / 2);
        const distH = maxRight / Math.tan(hFovRad / 2);
        const fitDistance = Math.max(distV, distH) * paddingFactor;

        camera.position.copy(viewDir.clone().multiplyScalar(fitDistance));
        camera.up.set(0, 1, 0);
        controls.target.set(0, 0, 0);

        // Kalau admin sudah menyimpan sudut pandang untuk model ini
        // (kolom default_view di repair_views), pakai itu -- menimpa
        // perhitungan otomatis di atas. Lihat migration_repair_default_view.sql
        const dv = view.default_view;
        if (dv && Array.isArray(dv.pos) && Array.isArray(dv.target)) {
          camera.position.set(dv.pos[0], dv.pos[1], dv.pos[2]);
          controls.target.set(dv.target[0], dv.target[1], dv.target[2]);
          if (Array.isArray(dv.up)) camera.up.set(dv.up[0], dv.up[1], dv.up[2]);
        }
        controls.update();

        repairThreeState = {
          THREE, scene, camera, renderer, controls, mesh,
          homeTarget: controls.target.clone(),
          homePos: camera.position.clone(),
          // camera.up WAJIB ikut disimpan: TrackballControls memutar arah
          // "atas" juga (rotasi bebas tanpa kutub). Tanpa ini, Reset
          // mengembalikan posisi & target tapi modelnya tetap miring.
          homeUp: camera.up.clone(),
          raycaster: new THREE.Raycaster(), pointer: new THREE.Vector2(),
          markers: [], container, currentViewId: view.id, animId: null, paused: false,
          // --- state buat gambar garis las (drag-trace) & hover highlight ---
          weldLineMeshes: new Map(), // pointId -> { visible: Mesh, hit: Mesh }
          hoveredPointId: null,
          drawing: false, drawMode: null, drawPath: [], drawNormals: [], previewMesh: null,
          drawCenter: null, drawCenterNormal: null, drawCurrent: null, // buat mode Lingkaran/Kotak
          centerLocal: null, // titik tengah bbox part (lokal) -- di-update tiap rebuildRepairMarkers()
          lastClientX: 0, lastClientY: 0,
          // --- state buat Geser (move) & Edit Titik (reshape per-vertex) Point yang lagi dipilih ---
          vertexHandles: [], // bola biru (Edit Titik) ATAU kotak oranye (Ukuran) -- cuma salah satu yang aktif sekaligus
          moveDragging: false, moveStartLocal: null, moveOrigPoints: null, moveClosed: false, moveNormalRef: null,
          vertexDragging: false, vertexDragPointId: null, vertexDragIndex: null, vertexHandleCount: 0,
          vertexDragBasePoints: null, vertexDragNormalRef: null, vertexDragPlaneCenter: null,
          // --- state buat kotak seleksi Ukuran gaya Excel/PowerPoint (lihat buildBBoxHandles) ---
          bboxInfo: null, // snapshot bbox (centroid/basis u,v/rentang a,b) dari render TERAKHIR -- buat nge-klik handle
          resizeDragging: false, resizeHandleName: null, resizeOrigPoints: null, resizeClosed: false, resizeBBox: null,
          // Preview LIVE selagi geser/edit titik lagi berlangsung (belum tersimpan ke server) --
          // dipakai rebuildRepairMarkers/buildWeldLineMarker buat gambar posisi sementara.
          dragPreviewPointId: null, dragPreviewPoints: null, dragPreviewClosed: false,
          extendTarget: null, // opsi B/C: garis yang sedang di-extend/merge
          maxDim: 1, // di-update tiap rebuildRepairMarkers() -- dipakai buat ukuran preview garis pas drawing
          // Disimpan supaya bisa dipakai reset kamera tiap kali tab Repair
          // dibuka lagi -- lihat resetRepairCameraView() & resumeRepair3D().
          // PENTING: TrackballControls (beda dari OrbitControls) ikut
          // MEMUTAR camera.up tiap kali user muter model bebas -- jadi
          // "up" juga WAJIB disimpan & dikembalikan, bukan cuma posisi &
          // target, kalau enggak tampilan bakal kelihatan "miring" walau
          // posisi kamera sudah balik ke tempat semula.
          initialCameraPos: camera.position.clone(),
          initialCameraUp: camera.up.clone(),
          initialTarget: new THREE.Vector3(0, 0, 0),
        };

        this.attachRepair3DEvents(container);
        this.pasangZoomKeKursor(repairThreeState);
        this.rebuildRepairMarkers();
        this.startRepair3DLoop();
        this.observeRepair3DResize(container);
      } catch (err) {
        this.flash("Gagal memuat model 3D: " + (err.message || err), true);
      } finally {
        // Cuma matikan overlay kalau tidak ada load part LAIN yang sedang
        // berjalan (operator bisa ganti part selagi part ini masih diunduh).
        if (repairLoadInFlightViewId === view.id || repairLoadInFlightViewId === null) {
          repairLoadInFlightViewId = null;
          this.repairModelLoading = false;
          this.repairModelStatus = "";
        }
      }
    },
    startRepair3DLoop() {
      const r = repairThreeState;
      const tick = () => {
        if (!repairThreeState || repairThreeState !== r) return; // sudah di-teardown
        if (!r.paused) {
          // CATATAN: dulu di sini ada r.controls.target.set(0,0,0) yang jalan
          // tiap frame, untuk mengunci part di tengah. Baris itu DIHAPUS
          // karena membatalkan zoom-ke-kursor: target yang baru digeser ke
          // titik tunjukan langsung ditarik balik ke tengah 60x per detik.
          // Penguncian tengah sekarang dilakukan lewat tombol "Tengahkan".
          r.controls.update();
          this.perbaruiRepairDots(r);
          r.renderer.render(r.scene, r.camera);
        }
        r.animId = requestAnimationFrame(tick);
      };
      tick();
    },
    pauseRepair3D() {
      if (repairThreeState) repairThreeState.paused = true;
    },
    resumeRepair3D() {
      if (!repairThreeState) return;
      repairThreeState.paused = false;
      this.resetRepairCameraView();
      this.resizeRepair3D();
    },
    // Balikin kamera ke posisi & sudut AWAL (diagonal, besar, di tengah)
    // setiap kali tab Repair dibuka lagi -- baik pertama kali maupun
    // setelah pindah ke tab lain lalu balik lagi. Tanpa ini, kamera cuma
    // "resume" dari posisi terakhir user puter-puter manual sebelumnya,
    // jadi kelihatan seperti "belum reset" padahal cuma nyisa rotasi lama.
    resetRepairCameraView() {
      const r = repairThreeState; if (!r) return;
      r.camera.position.copy(r.initialCameraPos);
      r.camera.up.copy(r.initialCameraUp);
      r.controls.target.copy(r.initialTarget);
      r.controls.update();
    },
    resizeRepair3D() {
      const r = repairThreeState; if (!r) return;
      const w = r.container.clientWidth || 320, h = r.container.clientHeight || 360;
      r.camera.aspect = w / h; r.camera.updateProjectionMatrix();
      r.renderer.setSize(w, h);
      // TrackballControls nyimpen ukuran & posisi kolom secara internal --
      // wajib dikasih tau tiap kali kolomnya resize, kalau enggak nanti
      // hitungan drag-nya jadi ngaco (beda dari OrbitControls yg gak perlu ini).
      if (r.controls && r.controls.handleResize) r.controls.handleResize();
    },
    observeRepair3DResize(container) {
      const r = repairThreeState; if (!r) return;
      const ro = new ResizeObserver(() => this.resizeRepair3D());
      ro.observe(container);
      r.resizeObserver = ro;
    },
    teardownRepair3D() {
      const r = repairThreeState; if (!r) return;
      if (r.animId) cancelAnimationFrame(r.animId);
      if (r.resizeObserver) r.resizeObserver.disconnect();
      if (r.controls) r.controls.dispose();
      this.clearRepairDrawPreview();
      (r.markers || []).forEach((m) => this.disposeRepairObject(m));
      if (r.weldLineMeshes) r.weldLineMeshes.forEach((wl) => this.disposeRepairObject(wl.visible));
      (r.vertexHandles || []).forEach((m) => this.disposeRepairObject(m));
      // Mesh/Group (termasuk material-nya) SENGAJA tidak di-dispose di sini
      // -- disimpan utuh di repairGeometryCache biar bisa dipakai lagi
      // instan pas user balik ke part ini (lihat loadRepairModel). Cuma
      // dibuang beneran kalau part-nya dihapus (lihat deleteRepairView).
      if (r.lepasZoom) r.lepasZoom();   // lepas pendengar wheel & cubitan
      if (r.renderer) { r.renderer.dispose(); r.renderer.domElement.remove(); }
      repairThreeState = null;
    },
    // Helper buang geometry+material 1 objek repair (sprite bola LAMA
    // ataupun Mesh tube garis las BARU) -- dipakai di teardown & rebuild.
    disposeRepairObject(obj) {
      if (!obj) return;
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    },
    makeRepairMarkerSprite(THREE, label) {
      // Bola kecil bergradasi (bukan garis+lingkaran) -- sengaja dibikin
      // simetris ke segala arah, jadi mau part-nya diputar ke sudut manapun
      // bentuknya selalu keliatan sama persis, gak akan pernah "tiduran"/miring.
      const W = 100, H = 100;
      const canvas = document.createElement("canvas");
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext("2d");
      const cx = W / 2, cy = H / 2, r = 38;

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.4)"; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = "#7f1d1d"; ctx.fill();
      ctx.restore();

      const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r * 1.1);
      grad.addColorStop(0, "#f87171");
      grad.addColorStop(0.55, "#dc2626");
      grad.addColorStop(1, "#8f1f1f");
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = grad; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#ffffff"; ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(cx - r * 0.35, cy - r * 0.45, r * 0.45, r * 0.28, -0.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,255,255,0.35)"; ctx.fill();

      if (label) {
        ctx.fillStyle = "#ffffff"; ctx.font = "bold 30px sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.shadowColor = "rgba(0,0,0,0.35)"; ctx.shadowBlur = 3;
        ctx.fillText(label.slice(0, 2), cx, cy + 1);
        ctx.shadowColor = "transparent";
      }

      const texture = new THREE.CanvasTexture(canvas);
      const mat = new THREE.SpriteMaterial({ map: texture, depthTest: true, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      // Simetris, jadi anchor di tengah (default) sudah pas -- gak perlu
      // digeser ke titik tertentu kayak desain garis/pin sebelumnya.
      sprite.center.set(0.5, 0.5);
      sprite.userData.aspect = 1;
      sprite.userData.isRepairAux = true;
      sprite.renderOrder = 999;
      return sprite;
    },
    // Bikin garis las (tube 3D tipis) buat Point yang punya "path" (jalur
    // hasil drag-trace) -- 1 mesh TIPIS buat tampilan (warna merah), + 1
    // mesh LEBIH GEMUK yang di-invisible-kan (cuma buat target klik/hover,
    // biar gampang kena walau jarinya agak meleset dari garis persis).
    // Terima 1 path RAW (bisa array bare [{x,y,z},...] = format LAMA/garis
    // terbuka, ATAU object {points:[...], closed:true} = format BARU buat
    // garis TERTUTUP/loop -- lingkaran, kotak, atau garis bebas yang balik
    // nyambung ke titik awal). Selalu dikembalikan bentuk seragam supaya
    // kode lain (render, dsb) gak perlu mikirin dua format sekaligus.
    normalizeRepairPath(path) {
      if (!path) return null;
      if (Array.isArray(path)) return path.length ? { points: path, closed: false } : null;
      if (path && Array.isArray(path.points)) return { points: path.points, closed: !!path.closed };
      return null;
    },
    buildWeldLineMarker(THREE, r, pt, maxDim, centerLocal, norm) {
      let normal = null;
      if (pt.nx != null && pt.ny != null && pt.nz != null) {
        normal = new THREE.Vector3(pt.nx, pt.ny, pt.nz);
        if (normal.lengthSq() < 1e-8) normal = null; else normal.normalize();
      }
      // Kalau Point ini lagi di-Geser/di-Edit Titik (belum di-save), pakai
      // jalur PREVIEW sementara (lihat startMoveDrag/extendMoveDrag dkk),
      // bukan jalur asli dari server -- biar keliatan bergerak live.
      const isDragPreview = r.dragPreviewPointId === pt.id && r.dragPreviewPoints;
      const points = isDragPreview ? r.dragPreviewPoints : norm.points;
      const offsetDist = maxDim * 0.006;
      // dorong tiap titik jalur keluar dikit dari permukaan (searah normal)
      // biar gak z-fighting/kedip nempel persis di kulit model.
      const pushed = points.map((p) => {
        let n = normal;
        if (!n) {
          n = new THREE.Vector3(p.x - centerLocal.x, p.y - centerLocal.y, p.z - centerLocal.z);
          if (n.lengthSq() < 1e-8) n.set(0, 0, 1); else n.normalize();
        }
        return new THREE.Vector3(p.x + n.x * offsetDist, p.y + n.y * offsetDist, p.z + n.z * offsetDist);
      });
      const closed = isDragPreview ? r.dragPreviewClosed : norm.closed;
      const curve = new THREE.CatmullRomCurve3(pushed, closed, "centripetal", 0.5);
      const tubularSegments = Math.max(16, Math.min(160, pushed.length * 6));

      // Point yang lagi DIPILIH (buat toolbar Geser/Ukuran/Edit Titik) selalu
      // tampil hijau & jelas, apapun Mode Lihat/Edit-nya. Selain itu: garis
      // INVISIBLE total di Mode Lihat (opacity 0 -- cuma nongol pas di-hover),
      // tapi tetap keliatan tipis di Mode Edit Point biar admin bisa lihat &
      // kelola semua Point yang ada (lihat toggleRepairEditMode).
      const isSelected = this.repairSelectedPointId === pt.id;
      const baseOpacity = isSelected ? WELD_LINE_OPACITY_SELECTED : (this.repairEditMode ? WELD_LINE_OPACITY_EDIT : WELD_LINE_OPACITY_VIEW);
      const lineColor = isSelected ? WELD_LINE_SELECTED_COLOR : WELD_LINE_COLOR;
      const visibleGeo = new THREE.TubeGeometry(curve, tubularSegments, Math.max(maxDim * 0.0022, 0.03), 6, closed);
      const visibleMat = new THREE.MeshBasicMaterial({
        color: lineColor, toneMapped: false,
        transparent: true, opacity: baseOpacity, depthWrite: false,
      });
      const visibleMesh = new THREE.Mesh(visibleGeo, visibleMat);
      visibleMesh.renderOrder = 998;
      visibleMesh.userData.isRepairAux = true;

      // Tube "hit zone" -- LEBIH GEMUK dari yang keliatan, invisible (tidak
      // dirender) tapi TETAP kena raycast (raycaster three.js tidak
      // memfilter berdasar .visible) -- ini yang bikin area klik/hover
      // nyaman dipencet walau garis visualnya sendiri tipis.
      const hitGeo = new THREE.TubeGeometry(curve, tubularSegments, Math.max(maxDim * 0.022, 0.15), 6, closed);
      const hitMesh = new THREE.Mesh(hitGeo, new THREE.MeshBasicMaterial({ visible: false }));
      hitMesh.userData.pointId = pt.id;
      hitMesh.userData.isRepairAux = true;

      r.mesh.add(visibleMesh);
      r.mesh.add(hitMesh);
      r.markers.push(hitMesh);
      // baseOpacity disimpan biar setRepairHover tau harus "balik" ke
      // opacity berapa pas kursor lepas dari garis ini (beda-beda tergantung
      // Mode Lihat/Edit yang aktif waktu garis ini terakhir di-render).
      r.weldLineMeshes.set(pt.id, { visible: visibleMesh, hit: hitMesh, baseOpacity });
    },
    // ================= AREA LAS (jalur sentuh) =================
    // Area las bentuknya MEMANJANG mengikuti jalur lasnya (lihat checksheet:
    // garis merah melengkung), bukan bulatan. Tapi membuatnya TIDAK dengan
    // menggambar sambil menahan jari -- itu yang dulu bikin susah.
    //
    // Caranya sekarang: TAP beberapa titik menyusuri jalur las, lalu tekan
    // Selesai. Jalurnya menyambung sendiri mengikuti titik-titik itu dan
    // dibulatkan halus. Tiap tap berdiri sendiri, jadi gampang dan bisa
    // dibatalkan satu per satu.
    //
    // Disimpan di kolom `path` yang sudah ada (bertipe JSON):
    //   { kind: "area", points: [{x,y,z}, ...], thickness: T }
    // Jadi tidak perlu tabel atau kolom baru, dan riwayat repair tetap
    // nyambung lewat point_id seperti biasa.
    isRepairArea(pt) {
      return !!(pt && pt.path && !Array.isArray(pt.path) && pt.path.kind === "area");
    },
    repairAreaPoints(pt) {
      const arr = pt && pt.path && Array.isArray(pt.path.points) ? pt.path.points : [];
      return arr;
    },
    repairAreaThickness(pt, maxDim) {
      const t = pt && pt.path ? Number(pt.path.thickness) : 0;
      return Number.isFinite(t) && t > 0 ? t : (maxDim || 1) * 0.02;
    },

    // ================= ZOOM MENGIKUTI KURSOR / CUBITAN =================
    // Zoom bawaan TrackballControls selalu menuju titik tengah part, jadi
    // bagian yang mau dilihat malah lari dari layar. Di sini zoom diarahkan
    // ke TITIK DI BAWAH KURSOR (desktop) atau titik tengah CUBITAN (HP).
    //
    // Caranya: tembakkan sinar dari kursor ke model. Titik kena itu jadi
    // poros. Kamera DAN target sama-sama ditarik mendekat/menjauh dari poros
    // itu, jadi titik yang ditunjuk tetap diam di tempat sementara sekitarnya
    // membesar/mengecil.
    //
    // Konsekuensinya part bisa bergeser dari tengah -- itu memang perlu supaya
    // zoom bisa menuju titik yang dipilih. Tombol "Tengahkan" mengembalikannya.
    porosZoom(r, clientX, clientY) {
      const THREE = r.THREE;
      const rect = r.renderer.domElement.getBoundingClientRect();
      r.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      r.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      r.raycaster.setFromCamera(r.pointer, r.camera);
      const kena = r.raycaster.intersectObject(r.mesh, true);
      if (kena.length) return kena[0].point.clone();
      // Tidak kena part -> pakai bidang khayal yang melewati target,
      // menghadap kamera. Supaya zoom di ruang kosong tetap masuk akal.
      const arah = new THREE.Vector3();
      r.camera.getWorldDirection(arah);
      const bidang = new THREE.Plane().setFromNormalAndCoplanarPoint(arah, r.controls.target);
      const titik = new THREE.Vector3();
      return r.raycaster.ray.intersectPlane(bidang, titik) ? titik : r.controls.target.clone();
    },
    terapkanZoom(r, poros, skala) {
      // Batasi supaya tidak menembus ke dalam part atau melesat terlalu jauh
      const jarakBaru = r.camera.position.distanceTo(poros) * skala;
      const minJarak = (r.maxDim || 1) * 0.05;
      const maksJarak = (r.maxDim || 1) * 60;
      if (jarakBaru < minJarak && skala < 1) return;
      if (jarakBaru > maksJarak && skala > 1) return;
      r.camera.position.sub(poros).multiplyScalar(skala).add(poros);
      r.controls.target.sub(poros).multiplyScalar(skala).add(poros);
      r.controls.update();
    },
    pasangZoomKeKursor(r) {
      const el = r.renderer.domElement;

      // --- Desktop: roda mouse ---
      const onWheel = (ev) => {
        ev.preventDefault();
        const poros = this.porosZoom(r, ev.clientX, ev.clientY);
        // deltaY > 0 = gulir ke bawah = menjauh
        const skala = Math.exp(ev.deltaY * 0.0012);
        this.terapkanZoom(r, poros, skala);
      };
      el.addEventListener("wheel", onWheel, { passive: false });

      // --- HP: cubitan 2 jari ---
      let jarakAwal = null;
      const jarakDua = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
      const tengahDua = (t) => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];

      const onTouchStart = (ev) => {
        if (ev.touches.length === 2) jarakAwal = jarakDua(ev.touches);
      };
      const onTouchMove = (ev) => {
        if (ev.touches.length !== 2 || !jarakAwal) return;
        ev.preventDefault();
        const jarakKini = jarakDua(ev.touches);
        if (!jarakKini) return;
        const [cx, cy] = tengahDua(ev.touches);
        const poros = this.porosZoom(r, cx, cy);
        // jari merenggang = jarakKini > jarakAwal = mendekat (skala < 1)
        this.terapkanZoom(r, poros, jarakAwal / jarakKini);
        jarakAwal = jarakKini;
      };
      const onTouchEnd = (ev) => { if (ev.touches.length < 2) jarakAwal = null; };
      el.addEventListener("touchstart", onTouchStart, { passive: true });
      el.addEventListener("touchmove", onTouchMove, { passive: false });
      el.addEventListener("touchend", onTouchEnd, { passive: true });
      el.addEventListener("touchcancel", onTouchEnd, { passive: true });

      r.lepasZoom = () => {
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("touchstart", onTouchStart);
        el.removeEventListener("touchmove", onTouchMove);
        el.removeEventListener("touchend", onTouchEnd);
        el.removeEventListener("touchcancel", onTouchEnd);
      };
    },
    // Kembalikan part ke tengah setelah zoom ke sana-sini
    tengahkanModel() {
      const r = repairThreeState; if (!r) return;
      const geser = r.controls.target.clone().sub(r.homeTarget);
      r.camera.position.sub(geser);
      r.controls.target.copy(r.homeTarget);
      r.controls.update();
    },

    // ---- Admin: kunci sudut pandang yang sedang tampil sebagai bawaan ----
    // Perhitungan otomatis kadang menghasilkan sudut miring yang kurang enak
    // dilihat. Dengan ini admin memutar modelnya dulu ke posisi paling pas,
    // lalu menyimpannya -- posisi itu yang dipakai semua orang saat membuka
    // tab Repair.
    async simpanTampilanAwal() {
      if (!this.isAdmin()) return;
      const r = repairThreeState; if (!r || !this.repairActiveViewId) return;
      const c = r.camera, t = r.controls.target;
      const dv = {
        pos: [c.position.x, c.position.y, c.position.z],
        target: [t.x, t.y, t.z],
        up: [c.up.x, c.up.y, c.up.z],
      };
      const { error } = await supabaseClient.from("repair_views")
        .update({ default_view: dv }).eq("id", this.repairActiveViewId);
      if (error) {
        this.flash("Gagal simpan tampilan: " + error.message
          + (String(error.message).toLowerCase().includes("default_view")
              ? " — kolom default_view belum ada. Jalankan migration_repair_default_view.sql."
              : ""), true);
        return;
      }
      const v = this.repairViews.find((x) => x.id === this.repairActiveViewId);
      if (v) v.default_view = dv;
      r.homeTarget.copy(t);
      r.homePos.copy(c.position);
      r.homeUp.copy(c.up);
      this.flash("Tampilan awal disimpan ✓");
    },
    // Kembali ke sudut pandang bawaan (yang tersimpan, atau hitungan otomatis)
    resetTampilan() {
      const r = repairThreeState; if (!r) return;
      r.camera.position.copy(r.homePos);
      r.controls.target.copy(r.homeTarget);
      r.camera.up.copy(r.homeUp);
      r.camera.lookAt(r.controls.target);
      r.controls.update();
    },

    // ================= SALIN AREA ANTAR MODEL =================
    // Area disimpan per MODEL (kolom view_id di repair_points), bukan per
    // file 3D. Jadi kalau part yang sama didaftarkan lagi -- entah sebagai
    // model lain di line yang sama, atau di line berbeda -- areanya kosong
    // walau file STL-nya persis sama.
    //
    // Daripada menandai ulang satu per satu, areanya bisa disalin.
    // Yang disalin cuma bentuk & namanya; riwayat repair TIDAK ikut
    // (riwayat menempel ke point lama lewat point_id, dan itu memang harus
    // tetap menempel di model asalnya).
    salinDaftar: [],
    salinDariId: "",
    salinSibuk: false,
    async muatDaftarSalin() {
      const { data, error } = await supabaseClient
        .from("repair_views").select("id,mesin,label,model_url").order("mesin").order("label");
      if (error) { this.flash("Gagal memuat daftar model: " + error.message, true); return; }
      // Model yang FILE-nya sama tidak perlu muncul: areanya sudah otomatis
      // terbagi, kalau disalin malah jadi dobel. Yang tersisa di daftar cuma
      // model dengan file BERBEDA -- itu yang masih masuk akal untuk disalin.
      const sekarang = (this.repairViews || []).find((v) => v.id === this.repairActiveViewId);
      const fileSekarang = sekarang ? sekarang.model_url : null;
      this.salinDaftar = (data || []).filter((v) =>
        v.id !== this.repairActiveViewId && !(fileSekarang && v.model_url === fileSekarang));
    },
    async salinArea() {
      if (!this.isAdmin()) return;
      if (!this.salinDariId || !this.repairActiveViewId) { this.flash("Pilih model asalnya dulu.", true); return; }
      const { data: asal, error: e1 } = await supabaseClient
        .from("repair_points").select("*").eq("view_id", this.salinDariId);
      if (e1) { this.flash("Gagal membaca area asal: " + e1.message, true); return; }
      if (!asal || !asal.length) { this.flash("Model itu belum punya area.", true); return; }

      const adaSekarang = this.repairPoints.length;
      if (adaSekarang && !confirm("Model ini sudah punya " + adaSekarang + " area.\n\nArea dari model asal akan DITAMBAHKAN, bukan menggantikan. Lanjutkan?")) return;

      this.salinSibuk = true;
      try {
        // id, view_id, dan created_at sengaja dibuang -- biar baris baru
        // dapat id sendiri dan menempel ke model yang sedang dibuka.
        const salinan = asal.map((p) => {
          const { id, view_id, created_at, ...sisa } = p;
          return { ...sisa, view_id: this.repairActiveViewId };
        });
        const { data, error } = await supabaseClient.from("repair_points").insert(salinan).select();
        if (error) { this.flash("Gagal menyalin: " + error.message, true); return; }
        this.repairPoints = this.repairPoints.concat(data || []);
        this.rebuildRepairMarkers();
        this.flash((data || []).length + " area disalin ✓");
      } finally {
        this.salinSibuk = false;
      }
    },

    // ================= AREA BIDANG (permukaan rata, mis. flange) =================
    // Flange tidak punya jalur las, jadi tiga mode lain (Penuh/Sebagian/
    // Sambung) tidak bisa dipakai -- semuanya bersandar pada lipatan.
    //
    // Mode Bidang bekerja lain: dari satu tap, sistem MENYEBAR ke segitiga
    // tetangga selama arah hadapnya masih mirip. Penyebaran berhenti sendiri
    // di tepi flange, karena di situ arah permukaannya berbelok tajam.
    // Hasilnya area yang bentuknya persis bidang itu, lubang baut ikut bolong.
    //
    // Yang DISIMPAN cuma titik tap + arah hadapnya, bukan daftar segitiganya
    // -- daftar itu bisa ribuan dan akan membengkakkan database. Penyebarannya
    // dihitung ulang saat model dibuka.
    buildFaceGraph(THREE, r) {
      if (r.faceGraph) return r.faceGraph;
      const pusat = [], normal = [], titikSegitiga = [];
      const sisiKeMuka = new Map();
      const kunci = (x, y, z) => x.toFixed(3) + "|" + y.toFixed(3) + "|" + z.toFixed(3);
      const indeksTitik = new Map();
      const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

      r.mesh.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
        const pos = geo.attributes.position;
        for (let i = 0; i < pos.count; i += 3) {
          const id = [];
          for (let k = 0; k < 3; k++) {
            v[k].fromBufferAttribute(pos, i + k);
            const kk = kunci(v[k].x, v[k].y, v[k].z);
            let idx = indeksTitik.get(kk);
            if (idx === undefined) { idx = indeksTitik.size; indeksTitik.set(kk, idx); }
            id.push(idx);
          }
          const n = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0]));
          if (n.lengthSq() < 1e-12) continue;
          n.normalize();
          const f = normal.length;
          normal.push(n);
          pusat.push(new THREE.Vector3((v[0].x + v[1].x + v[2].x) / 3, (v[0].y + v[1].y + v[2].y) / 3, (v[0].z + v[1].z + v[2].z) / 3));
          titikSegitiga.push([v[0].clone(), v[1].clone(), v[2].clone()]);
          for (const [a, b] of [[id[0], id[1]], [id[1], id[2]], [id[2], id[0]]]) {
            const kk = a < b ? a + "-" + b : b + "-" + a;
            const arr = sisiKeMuka.get(kk);
            if (arr) arr.push(f); else sisiKeMuka.set(kk, [f]);
          }
        }
      });
      const tetangga = new Map();
      sisiKeMuka.forEach((muka) => {
        if (muka.length !== 2) return;
        const [a, b] = muka;
        if (!tetangga.has(a)) tetangga.set(a, []);
        if (!tetangga.has(b)) tetangga.set(b, []);
        tetangga.get(a).push(b);
        tetangga.get(b).push(a);
      });
      r.faceGraph = { pusat, normal, titikSegitiga, tetangga };
      return r.faceGraph;
    },

    // Sebarkan dari titik tap ke segitiga sekitarnya selama arah hadapnya
    // masih dalam batas sudut. Balikannya daftar indeks segitiga.
    sebarBidang(THREE, r, titikAwal, batasDerajat) {
      const g = this.buildFaceGraph(THREE, r);
      if (!g.pusat.length) return [];
      let awal = -1, terdekat = Infinity;
      for (let i = 0; i < g.pusat.length; i++) {
        const d = g.pusat[i].distanceToSquared(titikAwal);
        if (d < terdekat) { terdekat = d; awal = i; }
      }
      if (awal < 0) return [];
      const acuan = g.normal[awal];
      const batas = Math.cos((batasDerajat || 20) * Math.PI / 180);
      const hasil = [awal];
      const sudah = new Set([awal]);
      const antre = [awal];
      // dibatasi 60 ribu segitiga supaya tidak pernah menggantung
      while (antre.length && hasil.length < 60000) {
        const kini = antre.pop();
        for (const t of (g.tetangga.get(kini) || [])) {
          if (sudah.has(t)) continue;
          if (g.normal[t].dot(acuan) < batas) continue;   // sudah berbelok -> berhenti
          sudah.add(t); hasil.push(t); antre.push(t);
        }
      }
      return hasil;
    },

    // Bangun bentuk 3D dari daftar segitiga hasil penyebaran
    buildBidangGeometry(THREE, r, pt, maxDim) {
      const g = this.buildFaceGraph(THREE, r);
      const seed = new THREE.Vector3(pt.x, pt.y, pt.z);
      const muka = this.sebarBidang(THREE, r, seed, (pt.path && pt.path.toleransi) || 20);
      if (!muka.length) return null;
      const pos = new Float32Array(muka.length * 9);
      // digeser sedikit keluar permukaan biar tidak berkedip (z-fighting)
      const dorong = maxDim * 0.003;
      let i = 0;
      for (const f of muka) {
        const n = g.normal[f];
        for (const t of g.titikSegitiga[f]) {
          pos[i++] = t.x + n.x * dorong;
          pos[i++] = t.y + n.y * dorong;
          pos[i++] = t.z + n.z * dorong;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      return geo;
    },

    // ---- Peta lipatan model (dihitung sekali, lalu disimpan) ----
    // Di tempat pengelasan, dua permukaan bertemu membentuk LIPATAN tajam.
    // Lipatan itu bisa dihitung dari geometri model. Peta ini dipakai supaya
    // admin cukup TAP SEKALI di jalur las -- sistem yang menelusuri sendiri
    // bentuk jalurnya sampai habis, melengkung mengikuti part.
    //
    // Dihitung sekali per model lalu disimpan di repairThreeState, karena
    // untuk part 36 ribu segitiga prosesnya makan waktu sedetik-dua detik.
    buildRepairCreaseGraph(THREE, r) {
      if (r.creaseGraph) return r.creaseGraph;
      const kunci = (x, y, z) => x.toFixed(3) + "|" + y.toFixed(3) + "|" + z.toFixed(3);
      const titik = [];            // daftar posisi unik
      const indeksTitik = new Map();
      const sisiKeMuka = new Map();  // "a-b" -> [normal muka 1, normal muka 2]
      const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

      r.mesh.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
        const pos = geo.attributes.position;
        for (let i = 0; i < pos.count; i += 3) {
          const id = [];
          for (let k = 0; k < 3; k++) {
            v[k].fromBufferAttribute(pos, i + k);
            o.updateMatrixWorld();
            const kk = kunci(v[k].x, v[k].y, v[k].z);
            let idx = indeksTitik.get(kk);
            if (idx === undefined) { idx = titik.length; indeksTitik.set(kk, idx); titik.push(v[k].clone()); }
            id.push(idx);
          }
          const n = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0]));
          if (n.lengthSq() < 1e-12) continue;
          n.normalize();
          for (const [a, b] of [[id[0], id[1]], [id[1], id[2]], [id[2], id[0]]]) {
            const kk = a < b ? a + "-" + b : b + "-" + a;
            const arr = sisiKeMuka.get(kk);
            if (arr) { if (arr.length < 2) arr.push(n); }
            else sisiKeMuka.set(kk, [n]);
          }
        }
      });

      // Sisi dianggap LIPATAN kalau sudut antar dua mukanya > 40 derajat
      const batas = Math.cos(40 * Math.PI / 180);
      const tetangga = new Map();   // indeks titik -> [indeks titik tetangga]
      sisiKeMuka.forEach((muka, kk) => {
        if (muka.length !== 2) return;
        if (muka[0].dot(muka[1]) >= batas) return;
        const [a, b] = kk.split("-").map(Number);
        if (!tetangga.has(a)) tetangga.set(a, []);
        if (!tetangga.has(b)) tetangga.set(b, []);
        tetangga.get(a).push(b);
        tetangga.get(b).push(a);
      });
      r.creaseGraph = { titik, tetangga };
      return r.creaseGraph;
    },

    // Telusuri jalur las mulai dari titik yang di-tap.
    // Dari titik lipatan terdekat, berjalan ke DUA arah sambil selalu
    // memilih lanjutan yang paling lurus -- supaya di persimpangan tidak
    // membelok ke lipatan lain yang kebetulan bersinggungan.
    traceWeldFrom(THREE, r, lokal) {
      const g = this.buildRepairCreaseGraph(THREE, r);
      if (!g.titik.length) return null;
      // titik lipatan terdekat dengan tap
      let awal = -1, jarakTerdekat = Infinity;
      g.tetangga.forEach((_, idx) => {
        const d = g.titik[idx].distanceToSquared(lokal);
        if (d < jarakTerdekat) { jarakTerdekat = d; awal = idx; }
      });
      if (awal < 0) return null;
      const toleransi = (r.maxDim || 1) * 0.06;
      if (Math.sqrt(jarakTerdekat) > toleransi) return null;   // tap jauh dari lipatan mana pun

      const maksLangkah = 400;
      const jalan = (dariIdx, keIdx) => {
        const hasil = [];
        const dikunjungi = new Set([dariIdx]);
        let sekarang = keIdx, sebelum = dariIdx;
        for (let i = 0; i < maksLangkah; i++) {
          if (dikunjungi.has(sekarang)) break;
          dikunjungi.add(sekarang);
          hasil.push(g.titik[sekarang]);
          const opsi = (g.tetangga.get(sekarang) || []).filter((x) => !dikunjungi.has(x));
          if (!opsi.length) break;
          const arah = new THREE.Vector3().subVectors(g.titik[sekarang], g.titik[sebelum]).normalize();
          let terbaik = null, skorTerbaik = -2;
          for (const o of opsi) {
            const a2 = new THREE.Vector3().subVectors(g.titik[o], g.titik[sekarang]).normalize();
            const skor = arah.dot(a2);
            if (skor > skorTerbaik) { skorTerbaik = skor; terbaik = o; }
          }
          if (terbaik === null || skorTerbaik < 0.2) break;   // belokan terlalu tajam -> berhenti
          sebelum = sekarang; sekarang = terbaik;
        }
        return hasil;
      };

      const cabang = g.tetangga.get(awal) || [];
      if (!cabang.length) return null;
      const arah1 = jalan(awal, cabang[0]);
      const arah2 = cabang.length > 1 ? jalan(awal, cabang[1]) : [];
      const jalur = [...arah2.slice().reverse(), g.titik[awal], ...arah1];
      if (jalur.length < 2) return null;

      // Rapikan: ambil titik tiap jarak tertentu supaya tidak terlalu rapat
      const minJarak = (r.maxDim || 1) * 0.012;
      const rapi = [jalur[0]];
      for (const t of jalur) {
        if (t.distanceTo(rapi[rapi.length - 1]) >= minJarak) rapi.push(t);
      }
      if (rapi[rapi.length - 1] !== jalur[jalur.length - 1]) rapi.push(jalur[jalur.length - 1]);
      return rapi.length >= 2 ? rapi : null;
    },

    // Cari titik lipatan terdekat dari sebuah posisi. -1 kalau terlalu jauh.
    titikLipatanTerdekat(g, lokal, toleransi) {
      let idx = -1, terdekat = Infinity;
      g.tetangga.forEach((_, i) => {
        const d = g.titik[i].distanceToSquared(lokal);
        if (d < terdekat) { terdekat = d; idx = i; }
      });
      if (idx < 0) return -1;
      return Math.sqrt(terdekat) <= toleransi ? idx : -1;
    },

    // Telusuri jalur las HANYA di antara dua titik yang di-tap.
    // Dipakai kalau lasnya cuma diambil sebagian, bukan sepanjang jalur.
    // Memakai Dijkstra di peta lipatan: hasilnya jalur terpendek yang
    // MENYUSURI lipatan, bukan garis lurus menembus part.
    traceWeldBetween(THREE, r, awalLokal, akhirLokal) {
      const g = this.buildRepairCreaseGraph(THREE, r);
      if (!g.titik.length) return null;
      const tol = (r.maxDim || 1) * 0.06;
      const a = this.titikLipatanTerdekat(g, awalLokal, tol);
      const b = this.titikLipatanTerdekat(g, akhirLokal, tol);
      if (a < 0 || b < 0 || a === b) return null;

      const jarak = new Map([[a, 0]]);
      const dari = new Map();
      const antre = [[0, a]];
      let ketemu = false;
      while (antre.length) {
        antre.sort((x, y) => x[0] - y[0]);
        const [d, kini] = antre.shift();
        if (kini === b) { ketemu = true; break; }
        if (d > (jarak.get(kini) ?? Infinity)) continue;
        for (const t of (g.tetangga.get(kini) || [])) {
          const nd = d + g.titik[kini].distanceTo(g.titik[t]);
          if (nd < (jarak.get(t) ?? Infinity)) {
            jarak.set(t, nd); dari.set(t, kini); antre.push([nd, t]);
          }
        }
      }
      if (!ketemu) return null;   // dua tap tidak tersambung lewat lipatan yang sama

      const jalur = [];
      for (let k = b; k !== undefined; k = dari.get(k)) {
        jalur.push(g.titik[k]);
        if (k === a) break;
      }
      jalur.reverse();
      if (jalur.length < 2) return null;
      const minJarak = (r.maxDim || 1) * 0.012;
      const rapi = [jalur[0]];
      for (const t of jalur) if (t.distanceTo(rapi[rapi.length - 1]) >= minJarak) rapi.push(t);
      if (rapi[rapi.length - 1] !== jalur[jalur.length - 1]) rapi.push(jalur[jalur.length - 1]);
      return rapi;
    },

    // Simpan satu area dari daftar titik jalur
    async simpanAreaDariJalur(titikJalur, normal, pesan) {
      const r = repairThreeState; if (!r) return;
      const label = prompt("Nama area las ini (mis. Jig 1 - Point 2):", "") || null;
      const tengah = titikJalur[Math.floor(titikJalur.length / 2)];
      const tebal = (r.maxDim || 1) * (this.repairAreaSize || 0.02);
      const payload = {
        view_id: this.repairActiveViewId,
        x: tengah.x, y: tengah.y, z: tengah.z,
        label,
        path: { kind: "area", points: titikJalur, thickness: tebal },
      };
      if (normal) { payload.nx = normal.x; payload.ny = normal.y; payload.nz = normal.z; }
      const { data, error } = await supabaseClient.from("repair_points").insert(payload).select().single();
      if (error) { this.flash("Gagal simpan area: " + error.message, true); return; }
      this.repairPoints.push(data);
      this.rebuildRepairMarkers();
      this.flash(pesan);
    },

    // ---- Admin: SEKALI TAP di jalur las -> area dibuat otomatis ----
    async tapWeldArea(surfaceHit) {
      const r = repairThreeState; if (!r || !this.repairActiveViewId) return;
      const THREE = r.THREE;

      // ---- Mode SAMBUNG: tiap tap menyambung dari ujung sebelumnya ----
      if (this.repairTraceMode === "sambung") {
        const titikBaru = { x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z };
        if (!this.repairPartialStart) {
          this.repairPartialStart = surfaceHit.local.clone();
          this.repairChainNormal = surfaceHit.normal || null;
          this.repairChainPath = [titikBaru];
          this.repairChainAnchors = [titikBaru];
          this.repairChainSegs = [];
          this.repairDraftPoints = this.repairChainPath.slice();
          this.rebuildRepairMarkers();
          this.flash("Pangkal ditandai. Tap terus menyusuri lasnya.");
          return;
        }
        let seg = null;
        try { seg = this.traceWeldBetween(THREE, r, this.repairPartialStart, surfaceHit.local); } catch (e) { seg = null; }
        if (!seg) {
          this.flash("Tidak tersambung lewat jalur las dari titik sebelumnya. Tap lebih dekat ke lasnya.", true);
          return;
        }
        // titik pertama segmen dibuang supaya tidak dobel dengan ujung sebelumnya
        const tambahan = seg.slice(1).map((t) => ({ x: t.x, y: t.y, z: t.z }));
        this.repairChainPath = this.repairChainPath.concat(tambahan);
        this.repairChainSegs.push(tambahan.length);
        this.repairChainAnchors.push(titikBaru);
        this.repairPartialStart = surfaceHit.local.clone();
        this.repairDraftPoints = this.repairChainPath.slice();
        this.rebuildRepairMarkers();
        this.flash("Tersambung (+" + tambahan.length + " titik). Tap lagi atau tekan Selesai.");
        return;
      }

      // ---- Mode BIDANG: sekali tap, seluruh permukaan jadi area ----
      if (this.repairTraceMode === "bidang") {
        this.flash("Menyebar ke seluruh permukaan...");
        const muka = this.sebarBidang(THREE, r, surfaceHit.local, this.repairBidangToleransi);
        if (!muka.length) { this.flash("Permukaan tidak terbaca di titik itu.", true); return; }
        const label = prompt("Nama area ini (mis. Flange Head):", "") || null;
        const payload = {
          view_id: this.repairActiveViewId,
          x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z,
          label,
          path: { kind: "area", mode: "bidang", toleransi: this.repairBidangToleransi },
        };
        if (surfaceHit.normal) {
          payload.nx = surfaceHit.normal.x; payload.ny = surfaceHit.normal.y; payload.nz = surfaceHit.normal.z;
        }
        const { data, error } = await supabaseClient.from("repair_points").insert(payload).select().single();
        if (error) { this.flash("Gagal simpan area: " + error.message, true); return; }
        this.repairPoints.push(data);
        this.rebuildRepairMarkers();
        this.flash("Area bidang tersimpan (" + muka.length + " segitiga) ✓");
        return;
      }

      // ---- Mode LURUS: tap pangkal & ujung, jalurnya GARIS LURUS ----
      // Dipakai kalau lasnya tidak menempel di lipatan (mis. las di permukaan
      // rata), sehingga penelusuran otomatis tidak menemukan apa-apa.
      // Titik antara dibuat sendiri supaya selangnya tetap menempel rapi.
      if (this.repairTraceMode === "lurus") {
        if (!this.repairPartialStart) {
          this.repairPartialStart = surfaceHit.local.clone();
          this.repairChainNormal = surfaceHit.normal || null;
          this.repairDraftPoints = [{ x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z }];
          this.repairChainAnchors = this.repairDraftPoints.slice();
          this.rebuildRepairMarkers();
          this.flash("Pangkal ditandai. Tap titik ujungnya.");
          return;
        }
        const a = this.repairPartialStart, b = surfaceHit.local;
        this.repairPartialStart = null;
        this.repairDraftPoints = [];
        this.repairChainAnchors = [];
        const panjang = a.distanceTo(b);
        if (panjang < (r.maxDim || 1) * 0.005) {
          this.rebuildRepairMarkers();
          this.flash("Dua titiknya terlalu dekat.", true);
          return;
        }
        // dibagi rata tiap +-1,2% ukuran part, minimal 2 titik
        const jml = Math.max(2, Math.min(80, Math.round(panjang / ((r.maxDim || 1) * 0.012))));
        const titik = [];
        for (let i = 0; i <= jml; i++) {
          const t = i / jml;
          titik.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
        }
        await this.simpanAreaDariJalur(titik, surfaceHit.normal, "Garis lurus tersimpan (" + titik.length + " titik) ✓");
        return;
      }

      // ---- Mode SEBAGIAN: tap pertama = pangkal, tap kedua = ujung ----
      if (this.repairTraceMode === "sebagian") {
        if (!this.repairPartialStart) {
          this.repairPartialStart = surfaceHit.local.clone();
          // titik pangkal ditampilkan sebagai bola biru (pratinjau)
          this.repairDraftPoints = [{ x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z }];
          this.rebuildRepairMarkers();
          this.flash("Pangkal ditandai. Sekarang tap titik ujungnya.");
          return;
        }
        const awal = this.repairPartialStart;
        this.repairPartialStart = null;
        this.repairDraftPoints = [];
        let jalur = null;
        try { jalur = this.traceWeldBetween(THREE, r, awal, surfaceHit.local); } catch (e) { jalur = null; }
        if (!jalur) {
          this.rebuildRepairMarkers();
          this.flash("Dua titik itu tidak tersambung lewat jalur las yang sama. Coba tap lebih dekat ke lasnya.", true);
          return;
        }
        await this.simpanAreaDariJalur(
          jalur.map((t) => ({ x: t.x, y: t.y, z: t.z })),
          surfaceHit.normal,
          "Jalur sebagian tersimpan (" + jalur.length + " titik) ✓"
        );
        return;
      }

      this.flash("Menelusuri jalur las...");
      let jalur = null;
      try { jalur = this.traceWeldFrom(THREE, r, surfaceHit.local); } catch (e) { jalur = null; }

      let titikJalur;
      if (jalur) {
        titikJalur = jalur.map((t) => ({ x: t.x, y: t.y, z: t.z }));
      } else {
        // Tidak ketemu lipatan di dekat situ -> jadikan titik tunggal saja,
        // biar tap-nya tetap menghasilkan sesuatu dan tidak terasa gagal.
        titikJalur = [{ x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z }];
      }
      const label = prompt("Nama area las ini (mis. Jig 1 - Point 2):", "") || null;
      const tengah = titikJalur[Math.floor(titikJalur.length / 2)];
      const tebal = (r.maxDim || 1) * (this.repairAreaSize || 0.02);
      const payload = {
        view_id: this.repairActiveViewId,
        x: tengah.x, y: tengah.y, z: tengah.z,
        label,
        path: { kind: "area", points: titikJalur, thickness: tebal },
      };
      if (surfaceHit.normal) {
        payload.nx = surfaceHit.normal.x; payload.ny = surfaceHit.normal.y; payload.nz = surfaceHit.normal.z;
      }
      const { data, error } = await supabaseClient.from("repair_points").insert(payload).select().single();
      if (error) { this.flash("Gagal simpan area: " + error.message, true); return; }
      this.repairPoints.push(data);
      this.rebuildRepairMarkers();
      this.flash(jalur ? ("Jalur las ketemu (" + titikJalur.length + " titik) ✓") : "Lipatan tidak ketemu di situ — dibuat titik tunggal.");
    },
    // Daftar AREA las yang tersimpan untuk model yang sedang dibuka --
    // yaitu repair_points yang path.kind === "area" (lihat simpanRepairArea
    // / simpanAreaDariJalur / tapWeldArea). Urutannya mengikuti
    // fetchRepairPoints (created_at naik), jadi elemen terakhir = area
    // yang paling baru dibuat. Dipakai penghitung "Area tersimpan" dan
    // tombol "Undo Area Terakhir" di Master Data > Repair.
    repairAreaList() {
      return (this.repairPoints || []).filter((p) => {
        let path = p && p.path;
        if (typeof path === "string") { try { path = JSON.parse(path); } catch { path = null; } }
        return !!(path && path.kind === "area");
      });
    },
    async undoAreaTerakhir() {
      const area = this.repairAreaList();
      if (!area.length) return;
      const last = area[area.length - 1];
      if (!confirm('Hapus area "' + (last.label || "(tanpa nama)") + '"?')) return;
      const { error } = await supabaseClient.from("repair_points").delete().eq("id", last.id);
      if (error) { this.flash("Gagal hapus: " + error.message, true); return; }
      this.repairPoints = this.repairPoints.filter((p) => p.id !== last.id);
      this.rebuildRepairMarkers();
      this.flash("Area terakhir dihapus.");
    },

    // ---- Admin: kumpulkan tap jadi satu jalur ----
    // repairDraftPoints menampung tap-tap yang belum disimpan.
    tapRepairArea(surfaceHit) {
      const r = repairThreeState; if (!r) return;
      this.repairDraftPoints.push({
        x: surfaceHit.local.x, y: surfaceHit.local.y, z: surfaceHit.local.z,
        nx: surfaceHit.normal ? surfaceHit.normal.x : null,
        ny: surfaceHit.normal ? surfaceHit.normal.y : null,
        nz: surfaceHit.normal ? surfaceHit.normal.z : null,
      });
      this.rebuildRepairMarkers();
    },
    undoRepairTap() {
      this.repairDraftPoints.pop();
      this.rebuildRepairMarkers();
    },
    batalRepairArea() {
      this.repairDraftPoints = [];
      this.rebuildRepairMarkers();
    },
    async simpanRepairArea() {
      if (!this.repairActiveViewId) return;
      const titik = this.repairDraftPoints;
      if (!titik.length) { this.flash("Tap dulu di permukaan model.", true); return; }
      const r = repairThreeState; if (!r) return;
      const label = prompt("Nama area las ini (mis. Jig 1 - Point 2):", "") || null;
      const tengah = titik[Math.floor(titik.length / 2)];
      const tebal = (r.maxDim || 1) * (this.repairAreaSize || 0.02);
      const payload = {
        view_id: this.repairActiveViewId,
        x: tengah.x, y: tengah.y, z: tengah.z,
        label,
        path: { kind: "area", points: titik.map((t) => ({ x: t.x, y: t.y, z: t.z })), thickness: tebal },
      };
      if (tengah.nx != null) { payload.nx = tengah.nx; payload.ny = tengah.ny; payload.nz = tengah.nz; }
      const { data, error } = await supabaseClient.from("repair_points").insert(payload).select().single();
      if (error) { this.flash("Gagal simpan area: " + error.message, true); return; }
      this.repairPoints.push(data);
      this.repairDraftPoints = [];
      this.rebuildRepairMarkers();
      this.flash("Area las disimpan.");
    },
    // Ubah tebal area yang sedang dipilih
    async setRepairAreaTebal(pointId, faktor) {
      const pt = this.repairPoints.find((p) => p.id === pointId);
      if (!pt || !this.isRepairArea(pt)) return;
      const r = repairThreeState;
      const thickness = (r && r.maxDim ? r.maxDim : 1) * faktor;
      const path = { ...pt.path, thickness };
      const { error } = await supabaseClient.from("repair_points").update({ path }).eq("id", pointId);
      if (error) { this.flash("Gagal ubah tebal: " + error.message, true); return; }
      pt.path = path;
      this.rebuildRepairMarkers();
    },
    toggleRepairEditModeArea() {
      // Penjagaan di logika, bukan cuma menyembunyikan tombol.
      if (!this.isAdmin()) return;
      this.repairEditMode = !this.repairEditMode;
      if (this.repairEditMode) this.muatDaftarSalin();
      if (!this.repairEditMode) { this.repairDraftPoints = []; this.repairPartialStart = null; }
      this.repairSelectedPointId = null;
      this.rebuildRepairMarkers();
    },
    setRepairTraceMode(mode) {
      this.repairTraceMode = mode;
      this.resetRantai();
    },
    resetRantai() {
      this.repairPartialStart = null;
      this.repairDraftPoints = [];
      this.repairChainPath = [];
      this.repairChainAnchors = [];
      this.repairChainSegs = [];
      this.rebuildRepairMarkers();
    },
    // Buang segmen terakhir (satu tap terakhir), bukan seluruh rantai
    undoSegmenRantai() {
      if (!this.repairChainSegs.length) { this.resetRantai(); return; }
      const buang = this.repairChainSegs.pop();
      this.repairChainPath = this.repairChainPath.slice(0, Math.max(1, this.repairChainPath.length - buang));
      this.repairChainAnchors.pop();
      this.repairDraftPoints = this.repairChainPath.slice();
      this.rebuildRepairMarkers();
    },
    async simpanRantai() {
      if (this.repairChainPath.length < 2) { this.flash("Tap minimal dua titik dulu.", true); return; }
      const jalur = this.repairChainPath.slice();
      const normal = this.repairChainNormal || null;
      this.resetRantai();
      await this.simpanAreaDariJalur(jalur, normal, "Jalur sambungan tersimpan (" + jalur.length + " titik) ✓");
    },
    toggleRepairShowAreas() {
      // Boleh dipakai SEMUA user -- cuma menampilkan, tidak mengubah data.
      this.repairShowAreas = !this.repairShowAreas;
      this.rebuildRepairMarkers();
    },

    // Bangun bentuk 3D area: selang (tube) menyusuri titik-titik jalur las.
    // Kalau cuma 1 tap -> bola kecil. Normalnya TEMBUS PANDANG (opacity 0)
    // tapi tetap kena sentuhan, karena three.js tidak memakai opacity
    // untuk raycast. Menyala saat disentuh atau saat "Tampilkan Area" aktif.
    buildRepairAreaMesh(THREE, r, pt, maxDim) {
      const titik = this.repairAreaPoints(pt);
      const tebal = this.repairAreaThickness(pt, maxDim);
      const terpilih = this.repairEditMode && this.repairSelectedPointId === pt.id;

      // Dibuat DUA lapis:
      //   1. lapis SENTUH  -> setebal aslinya, selamanya tak terlihat.
      //      Ini yang menangkap jari/kursor, jadi mudah kena sasaran.
      //   2. lapis TAMPILAN -> jauh lebih tipis, cuma buat dilihat.
      // Dipisah supaya garisnya bisa dibikin tipis & samar tanpa membuat
      // areanya jadi susah disentuh.
      const bidang = pt.path && pt.path.mode === "bidang";
      const qtyPanas = 0, warnaPanas = 0;   // (Dashboard Line memakai titik sentuh, bukan menyalakan area)
      const buat = (radius, opacity, hanyaSentuh) => {
        let geo;
        if (bidang) {
          geo = this.buildBidangGeometry(THREE, r, pt, maxDim);
          if (!geo) return;
        } else if (titik.length >= 2) {
          const kurva = new THREE.CatmullRomCurve3(titik.map((t) => new THREE.Vector3(t.x, t.y, t.z)));
          const seg = Math.max(16, Math.min(120, titik.length * 12));
          geo = new THREE.TubeGeometry(kurva, seg, radius, 10, false);
        } else {
          const pusat = titik[0] || { x: pt.x, y: pt.y, z: pt.z };
          geo = new THREE.SphereGeometry(radius, 16, 12);
          geo.translate(pusat.x, pusat.y, pusat.z);
        }
        const mat = new THREE.MeshBasicMaterial({
          // Merah tua (#B91C1C) untuk semua bentuk area -- garis las maupun
          // bidang. Sebelumnya pakai merah terang (#EF4444) yang di bidang
          // lebar terlihat lebih muda daripada di garis tipis.
          color: terpilih ? 0x16A34A : (qtyPanas > 0 && !hanyaSentuh ? warnaPanas : 0xB91C1C),
          transparent: true, opacity, depthWrite: false,
        });
        const obj = new THREE.Mesh(geo, mat);
        obj.renderOrder = 999;
        obj.userData.pointId = pt.id;
        obj.userData.isArea = true;
        obj.userData.hitOnly = !!hanyaSentuh;
        r.mesh.add(obj);
        r.markers.push(obj);
      };

      if (bidang) {
        // Bidang: cukup satu lapis. Bentuknya sudah seluas permukaan,
        // jadi tidak perlu lapis sentuh terpisah seperti garis las.
        buat(tebal, terpilih ? 0.55 : (qtyPanas > 0 ? 0.85 : (this.repairShowAreas ? 0.24 : 0)), false);
      } else {
        // Lapis sentuh dibuat SAMA PERSIS dengan lapis tampilan, supaya yang
        // bisa diklik hanya garis merah yang kelihatan. Sebelumnya lapis
        // sentuh dibuat dua kali lebih lebar (radius "tebal" penuh) supaya
        // gampang ditekan jari -- tapi itu bikin ketukan di luar garis merah
        // ikut diterima, sehingga titik repair bisa tersimpan di luar garis.
        const tebalTampil = tebal * (qtyPanas > 0 ? 1.5 : 0.5);
        buat(tebalTampil, 0, true);               // lapis sentuh (tak terlihat)
        buat(tebalTampil,                         // lapis tampilan
             terpilih ? 0.55 : (qtyPanas > 0 ? 0.85 : (this.repairShowAreas ? 0.24 : 0)),
             false);
      }
    },
    // Dipanggil tiap frame: dot selalu berukuran tetap di layar (px), dan
    // digeser sedikit ke arah kamera supaya tidak "tenggelam" di permukaan
    // tempat ia menempel -- tapi tetap TERTUTUP kalau ada bagian model di
    // depannya (titik di sisi belakang tidak kelihatan).
    perbaruiRepairDots(r) {
      if (!r || !r.markers || !r.camera) return;
      const H = (r.renderer && r.renderer.domElement && r.renderer.domElement.clientHeight) || 300;
      // Ukuran titik mengikuti tinggi kotak 3D: kotak kecil -> titik kecil (~7 px) supaya rapi,
      // layar besar -> maksimal 14 px. Di dalam satu tampilan, ukurannya tetap saat zoom.
      const DOT_PX = Math.max(7, Math.min(14, H * 0.03));
      const tanHalf = Math.tan((r.camera.fov * Math.PI / 180) / 2);
      const THREE = r.THREE;
      r.mesh.updateMatrixWorld(true);
      const w = new THREE.Vector3(), arah = new THREE.Vector3();
      const ms = (r.mesh.scale && r.mesh.scale.x) || 1;
      r.markers.forEach((sp) => {
        if (!sp.userData || !sp.userData.isDot) return;
        w.copy(sp.userData.basePos).applyMatrix4(r.mesh.matrixWorld);
        arah.copy(r.camera.position).sub(w);
        const jarak = arah.length() || 1;
        arah.divideScalar(jarak);
        const dunia = (DOT_PX / H) * 2 * jarak * tanHalf * (96 / 40);   // lebar sprite penuh (bulatan 40/96 bagian)
        sp.userData.ukuranDunia = dunia * (40 / 96);
        sp.scale.set(dunia / ms, dunia / ms, 1);
        w.addScaledVector(arah, sp.userData.ukuranDunia * 0.6);
        sp.position.copy(r.mesh.worldToLocal(w));
      });
    },
    // Cari titik TERDEKAT pada garis area (jalur las) dari sebuah posisi.
    // Dipakai supaya bulatan merah selalu menempel di garis merahnya.
    // - Area berbentuk BIDANG dilewati (bentuknya memang lebar, titik di
    //   dalamnya sudah benar).
    // - Area satu titik -> langsung ke titik itu.
    // Perhitungannya: posisi diproyeksikan ke tiap ruas garis, lalu diambil
    // hasil proyeksi yang jaraknya paling dekat.
    tarikKeArea(pt, p) {
      try {
        if (pt && pt.path && pt.path.mode === "bidang") return p;
        const t = this.repairAreaPoints(pt) || [];
        if (!t.length) return p;
        if (t.length === 1) return { x: t[0].x, y: t[0].y, z: t[0].z };
        let terbaik = null, jarakTerbaik = Infinity;
        for (let i = 0; i < t.length - 1; i++) {
          const a = t[i], b = t[i + 1];
          const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
          const len2 = abx * abx + aby * aby + abz * abz;
          let u = len2 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2 : 0;
          u = Math.max(0, Math.min(1, u));          // tetap di dalam ruas
          const q = { x: a.x + abx * u, y: a.y + aby * u, z: a.z + abz * u };
          const dx = p.x - q.x, dy = p.y - q.y, dz = p.z - q.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < jarakTerbaik) { jarakTerbaik = d2; terbaik = q; }
        }
        return terbaik || p;
      } catch (e) { return p; }
    },
    // Titik SENTUH (Dashboard Line): satu bulatan merah kecil di tempat leader menyentuh model saat input Repair.
    // Catatan lama tanpa posisi sentuh digambar di tengah areanya (bulatan oranye).
    buildRepairDots(THREE, r, maxDim) {
      const rows = this.repairHariRows || [];
      // Ukuran dot dihitung ULANG tiap frame (lihat perbaruiRepairDots): selalu
      // ~DOT_PX piksel di layar, berapa pun zoom/ukuran gambar. Dot juga
      // memakai depthTest, jadi titik di sisi belakang model TERTUTUP model.
      const buatSprite = (pos, warna, rowIds, pointId) => {
        const c = document.createElement("canvas"); c.width = c.height = 96;
        const g = c.getContext("2d");
        g.beginPath(); g.arc(48, 48, 20, 0, Math.PI * 2); g.fillStyle = "#ffffff"; g.fill();
        g.beginPath(); g.arc(48, 48, 14, 0, Math.PI * 2); g.fillStyle = warna; g.fill();
        const mat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: true, depthWrite: false, transparent: true, sizeAttenuation: true });
        const sp = new THREE.Sprite(mat);
        sp.position.set(pos.x, pos.y, pos.z);
        sp.renderOrder = 1001;
        sp.userData.pointId = pointId; sp.userData.rowIds = rowIds; sp.userData.isRepairAux = true;
        sp.userData.isDot = true; sp.userData.basePos = new THREE.Vector3(pos.x, pos.y, pos.z);
        r.mesh.add(sp); r.markers.push(sp);
      };
      (this.repairPoints || []).forEach((pt) => {
        const rp = this.repairRowsUntukTitik(pt).filter((x) => rows.includes(x));
        if (!rp.length) return;
        const sentuh = rp.filter((x) => x.touch_x != null && x.touch_y != null && x.touch_z != null);
        const tanpa = rp.filter((x) => !(x.touch_x != null && x.touch_y != null && x.touch_z != null));
        // Titik sentuh DITARIK ke garis merah terdekat sebelum digambar.
        // Ini cuma perapian TAMPILAN -- isi database tidak diubah. Gunanya
        // supaya catatan lama (yang dulu tersimpan agak meleset ke luar
        // garis, atau yang areanya belakangan digeser/diubah ukurannya)
        // tetap tampil menempel di garisnya.
        sentuh.forEach((x) => buatSprite(
          this.tarikKeArea(pt, { x: Number(x.touch_x), y: Number(x.touch_y), z: Number(x.touch_z) }),
          "#dc2626", [x.id], pt.id));
        if (tanpa.length) {
          const arr = this.repairAreaPoints(pt);
          const list = arr.length ? arr : [{ x: pt.x || 0, y: pt.y || 0, z: pt.z || 0 }];
          const n = list.length;
          const pusat = list.reduce((a, t) => ({ x: a.x + t.x / n, y: a.y + t.y / n, z: a.z + t.z / n }), { x: 0, y: 0, z: 0 });
          buatSprite(pusat, "#f59e0b", tanpa.map((x) => x.id), pt.id);
        }
      });
    },

    // Pratinjau jalur yang sedang dibuat (tap-tap belum disimpan) --
    // SELALU terlihat, supaya admin tahu bentuk jalurnya sejauh ini.
    buildRepairDraftMesh(THREE, r, maxDim) {
      const titik = this.repairDraftPoints;
      if (!titik.length) return;
      const tebal = maxDim * (this.repairAreaSize || 0.02);
      // bola kecil HANYA di titik yang benar-benar di-tap (bukan tiap titik
      // jalur), supaya pratinjau rantai panjang tidak penuh bola.
      const anchor = (this.repairChainAnchors && this.repairChainAnchors.length)
        ? this.repairChainAnchors : titik;
      anchor.forEach((t) => {
        const g = new THREE.SphereGeometry(tebal * 0.9, 12, 10);
        const m = new THREE.MeshBasicMaterial({ color: 0x2563EB, transparent: true, opacity: 0.9, depthWrite: false });
        const o = new THREE.Mesh(g, m);
        o.position.set(t.x, t.y, t.z);
        o.renderOrder = 1000;
        r.mesh.add(o); r.markers.push(o);
      });
      // selang penyambungnya
      if (titik.length >= 2) {
        const kurva = new THREE.CatmullRomCurve3(titik.map((t) => new THREE.Vector3(t.x, t.y, t.z)));
        const g = new THREE.TubeGeometry(kurva, Math.max(16, titik.length * 12), tebal, 10, false);
        const m = new THREE.MeshBasicMaterial({ color: 0x2563EB, transparent: true, opacity: 0.5, depthWrite: false });
        const o = new THREE.Mesh(g, m);
        o.renderOrder = 1000;
        r.mesh.add(o); r.markers.push(o);
      }
    },

    rebuildRepairMarkers() {
      const r = repairThreeState; if (!r) return;
      if (this.repairHeatTgl) this.repairHeat = this.hitungRepairHeat();
      const THREE = r.THREE;
      (r.markers || []).forEach((m) => { r.mesh.remove(m); this.disposeRepairObject(m); });
      if (r.weldLineMeshes) {
        r.weldLineMeshes.forEach((wl) => { r.mesh.remove(wl.visible); this.disposeRepairObject(wl.visible); });
      }
      (r.vertexHandles || []).forEach((m) => { r.mesh.remove(m); this.disposeRepairObject(m); });
      r.markers = [];
      r.weldLineMeshes = new Map();
      r.vertexHandles = [];
      r.hoveredPointId = null;
      const bbox = new THREE.Box3().setFromObject(r.mesh);
      const size = new THREE.Vector3(); bbox.getSize(size);
      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      r.maxDim = maxDim; // dipakai lagi pas gambar garis baru (live preview)
      const spriteScale = maxDim * 0.05; // dikecilin dikit lagi dari 0.066
      // dorong marker sedikit keluar dari permukaan (searah normal) biar
      // tidak "z-fighting" (kedip) pas persis nempel permukaan, tapi tetap
      // ketutup badan model kalau posisinya lagi di sisi yang membelakangi kamera.
      const offsetDist = maxDim * 0.018;
      // titik tengah bbox dalam koordinat LOKAL (sama ruang dgn titik point) --
      // dipakai sebagai cadangan arah normal buat Point lama yang belum
      // punya nx/ny/nz tersimpan, DAN buat nentuin arah "keluar" awal pas
      // mulai gambar Lingkaran/Kotak (lihat approxRepairNormal).
      const centerWorld = new THREE.Vector3(); bbox.getCenter(centerWorld);
      const centerLocal = r.mesh.worldToLocal(centerWorld.clone());
      r.centerLocal = centerLocal;

      this.repairPoints.forEach((pt) => {
        // --- BENTUK BARU: area sentuh (cakram tembus pandang) ---
        if (this.isRepairArea(pt)) {
          if (!this.repairHeatTgl || this.repairShowAreas) this.buildRepairAreaMesh(THREE, r, pt, maxDim);
          return;
        }
        // --- Point model LAMA (garis/lingkaran/kotak/bola): TIDAK digambar.
        //     Datanya tetap ada di database, cuma disembunyikan dari layar. ---
        return;
        // eslint-disable-next-line no-unreachable
        const norm = this.normalizeRepairPath(pt.path);
        const minPts = norm && norm.closed ? 3 : 2;
        if (norm && norm.points.length >= minPts) {
          // --- Point BARU: garis las (jalur bebas, lingkaran, atau kotak) ---
          this.buildWeldLineMarker(THREE, r, pt, maxDim, centerLocal, norm);
          return;
        }
        // --- Point LAMA: bola merah tunggal (sebelum fitur garis las) ---
        const sprite = this.makeRepairMarkerSprite(THREE, pt.label);
        sprite.scale.set(spriteScale, spriteScale * sprite.userData.aspect, 1);
        let normal;
        if (pt.nx != null && pt.ny != null && pt.nz != null) {
          normal = new THREE.Vector3(pt.nx, pt.ny, pt.nz);
          if (normal.lengthSq() < 1e-8) normal = null; else normal.normalize();
        }
        if (!normal) {
          normal = new THREE.Vector3(pt.x - centerLocal.x, pt.y - centerLocal.y, pt.z - centerLocal.z);
          if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1); else normal.normalize();
        }
        sprite.position.set(
          (pt.x || 0) + normal.x * offsetDist,
          (pt.y || 0) + normal.y * offsetDist,
          (pt.z || 0) + normal.z * offsetDist
        );
        sprite.userData.pointId = pt.id;
        r.mesh.add(sprite); // anak dari mesh -> otomatis ikut transform centering
        r.markers.push(sprite);
      });

      if (this.repairHeatTgl) this.buildRepairDots(THREE, r, maxDim);
      // Pratinjau jalur yang sedang di-tap (belum disimpan)
      if (this.repairEditMode) this.buildRepairDraftMesh(THREE, r, maxDim);

      // ---- Handle "Edit Titik" (bola kecil biru) -- cuma muncul buat Point
      // yang lagi DIPILIH & sub-mode "reshape" aktif (lihat setRepairActionMode).
      // Jumlahnya SENGAJA DIBATASI (maks ~10) biar gak numpuk & gampang
      // dipencet -- geser satu bola, titik-titik SEKITARNYA di jalur asli
      // ikut ketarik halus (lihat extendVertexDrag), jadi garis tetap mulus
      // walau handle-nya dikit.
      if (this.repairPointActionMode === "reshape" && this.repairSelectedPointId) {
        const selPt = this.repairPoints.find((p) => p.id === this.repairSelectedPointId);
        const selNorm = selPt ? this.normalizeRepairPath(selPt.path) : null;
        if (selPt && selNorm) {
          const isPreview = r.dragPreviewPointId === selPt.id && r.dragPreviewPoints;
          const vpts = isPreview ? r.dragPreviewPoints : selNorm.points;
          const n = vpts.length;
          const targetHandles = Math.min(n, 10);
          const handleIndices = [];
          for (let i = 0; i < targetHandles; i++) {
            const idx = targetHandles > 1 ? Math.round((i * (n - 1)) / (targetHandles - 1)) : 0;
            if (!handleIndices.includes(idx)) handleIndices.push(idx);
          }
          r.vertexHandleCount = handleIndices.length;
          const handleRadius = Math.max(maxDim * 0.016, 0.16);
          handleIndices.forEach((idx) => {
            const p = vpts[idx];
            let hn;
            if (selPt.nx != null && selPt.ny != null && selPt.nz != null) {
              hn = new THREE.Vector3(selPt.nx, selPt.ny, selPt.nz);
              if (hn.lengthSq() < 1e-8) hn = null; else hn.normalize();
            }
            if (!hn) {
              hn = new THREE.Vector3(p.x - centerLocal.x, p.y - centerLocal.y, p.z - centerLocal.z);
              if (hn.lengthSq() < 1e-8) hn.set(0, 0, 1); else hn.normalize();
            }
            const geo = new THREE.SphereGeometry(handleRadius, 14, 12);
            const mat = new THREE.MeshBasicMaterial({ color: VERTEX_HANDLE_COLOR, toneMapped: false, depthTest: false });
            const handle = new THREE.Mesh(geo, mat);
            handle.position.set(p.x + hn.x * offsetDist * 2.6, p.y + hn.y * offsetDist * 2.6, p.z + hn.z * offsetDist * 2.6);
            handle.userData.isRepairAux = true;
            handle.userData.isVertexHandle = true;
            handle.userData.pointId = selPt.id;
            handle.userData.vertexIndex = idx;
            handle.renderOrder = 1000;
            r.mesh.add(handle);
            r.vertexHandles.push(handle);
          });
        }
      }

      // ---- Kotak seleksi ala Excel/PowerPoint (8 handle: 4 sudut + 4 tengah
      // sisi) -- muncul OTOMATIS begitu Point (bentuk jalur) dipilih, selama
      // BUKAN lagi sub-mode "Edit Titik". Seret sudut/sisi = Ukuran, seret
      // badan garisnya sendiri = Geser (lihat buildBBoxHandles di bawah &
      // startResizeDrag/startMoveDrag).
      if (this.repairPointActionMode !== "reshape" && this.repairSelectedPointId) {
        const selPt = this.repairPoints.find((p) => p.id === this.repairSelectedPointId);
        const selNorm = selPt ? this.normalizeRepairPath(selPt.path) : null;
        if (selPt && selNorm) this.buildBBoxHandles(THREE, r, selPt, selNorm, maxDim, centerLocal, offsetDist);
      }
    },
    // Kotak seleksi gaya Excel/PowerPoint: hitung bbox 2D (a,b) di bidang
    // singgung (tangent plane) shape-nya, lalu taruh 8 handle di sudut &
    // tengah sisi kotak itu. Basis (u,v,normal) & rentang a/b disimpan di
    // r.bboxInfo supaya bisa dipakai lagi pas mulai drag (startResizeDrag).
    buildBBoxHandles(THREE, r, pt, norm, maxDim, centerLocal, offsetDist) {
      const isPreview = r.dragPreviewPointId === pt.id && r.dragPreviewPoints;
      const pts = isPreview ? r.dragPreviewPoints : norm.points;
      let normal;
      if (pt.nx != null && pt.ny != null && pt.nz != null) {
        normal = new THREE.Vector3(pt.nx, pt.ny, pt.nz);
        if (normal.lengthSq() < 1e-8) normal = null; else normal.normalize();
      }
      const centroid = pts.reduce((acc, p) => acc.add(new THREE.Vector3(p.x, p.y, p.z)), new THREE.Vector3()).divideScalar(pts.length);
      if (!normal) {
        normal = centroid.clone().sub(centerLocal);
        if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1); else normal.normalize();
      }
      const { u, v } = this.repairTangentBasis(THREE, normal);
      let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      pts.forEach((p) => {
        const rel = new THREE.Vector3(p.x, p.y, p.z).sub(centroid);
        const a = rel.dot(u), b = rel.dot(v);
        if (a < aMin) aMin = a; if (a > aMax) aMax = a;
        if (b < bMin) bMin = b; if (b > bMax) bMax = b;
      });
      // Kasih sedikit "napas" biar handle gak nempel persis di garisnya.
      const pad = Math.max((aMax - aMin) * 0.08, (bMax - bMin) * 0.08, maxDim * 0.01);
      aMin -= pad; aMax += pad; bMin -= pad; bMax += pad;
      const aMid = (aMin + aMax) / 2, bMid = (bMin + bMax) / 2;
      r.bboxInfo = { centroid, u, v, normal, aMin, aMax, bMin, bMax, aMid, bMid };
      const defs = [
        { name: "nw", a: aMin, b: bMax, corner: true },
        { name: "ne", a: aMax, b: bMax, corner: true },
        { name: "se", a: aMax, b: bMin, corner: true },
        { name: "sw", a: aMin, b: bMin, corner: true },
        { name: "n", a: aMid, b: bMax, corner: false },
        { name: "s", a: aMid, b: bMin, corner: false },
        { name: "e", a: aMax, b: bMid, corner: false },
        { name: "w", a: aMin, b: bMid, corner: false },
      ];
      const handleSize = Math.max(maxDim * 0.022, 0.22);
      defs.forEach((d) => {
        const pos3D = centroid.clone().add(u.clone().multiplyScalar(d.a)).add(v.clone().multiplyScalar(d.b));
        const posOut = pos3D.clone().add(normal.clone().multiplyScalar(offsetDist * 3.2));
        const geo = d.corner
          ? new THREE.BoxGeometry(handleSize, handleSize, Math.max(handleSize * 0.35, 0.03))
          : new THREE.BoxGeometry(handleSize * 0.75, handleSize * 0.75, Math.max(handleSize * 0.3, 0.03));
        // depthTest: false -- handle SELALU tampil di atas body model, gak
        // akan "ketelen"/ketutupan permukaan part walau posisinya pas-pasan
        // deket kulit model (ini yang bikin kotaknya sempat keliatan hilang).
        const mat = new THREE.MeshBasicMaterial({ color: BBOX_HANDLE_COLOR, toneMapped: false, depthTest: false });
        const handle = new THREE.Mesh(geo, mat);
        handle.position.copy(posOut);
        handle.lookAt(posOut.clone().add(normal));
        handle.userData.isRepairAux = true;
        handle.userData.isBBoxHandle = true;
        handle.userData.pointId = pt.id;
        handle.userData.handleName = d.name;
        handle.renderOrder = 1000;
        r.mesh.add(handle);
        r.vertexHandles.push(handle);
      });
    },
    // Raycast KHUSUS permukaan model polos (mesh asli-nya doang) --
    // sengaja MEMBUANG semua objek tambahan (sprite bola lama, tube garis
    // las, hit-zone, preview) lewat flag userData.isRepairAux, supaya pas
    // lagi gambar garis baru kursor gak "kesangkut" nabrak garis lain yang
    // sudah ada duluan.
    raycastRepairSurface(ev, container) {
      const r = repairThreeState; if (!r) return null;
      const rect = container.getBoundingClientRect();
      r.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      r.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      r.raycaster.setFromCamera(r.pointer, r.camera);
      const hits = r.raycaster.intersectObject(r.mesh, true)
        .filter((h) => !h.object.isSprite && !(h.object.userData && h.object.userData.isRepairAux));
      if (!hits.length) return null;
      const closest = hits[0];
      return {
        local: r.mesh.worldToLocal(closest.point.clone()),
        normal: closest.face ? closest.face.normal.clone() : null,
      };
    },
    // Raycast KHUSUS Point yang sudah ada (garis las + bola lama) -- dipakai
    // buat deteksi hover & buat cek "pointerdown ini kena Point yang sudah
    // ada apa kena permukaan kosong" (lihat attachRepair3DEvents).
    raycastRepairMarkers(ev, container) {
      const r = repairThreeState; if (!r) return null;
      const rect = container.getBoundingClientRect();
      r.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      r.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      r.raycaster.setFromCamera(r.pointer, r.camera);
      let hits = r.raycaster.intersectObjects(r.markers, false);
      if (hits.some((h) => h.object.userData && h.object.userData.isDot)) {
        // dot yang tertutup bagian model tidak boleh bisa diketuk
        const perm = r.raycaster.intersectObject(r.mesh, true)
          .find((h) => !h.object.isSprite && !(h.object.userData && (h.object.userData.isRepairAux || h.object.userData.isArea)));
        if (perm) hits = hits.filter((h) => !(h.object.userData && h.object.userData.isDot) || h.distance <= perm.distance + (h.object.userData.ukuranDunia || 0));
      }
      return hits.length ? hits[0] : null;
    },
    // Raycast KHUSUS handle tambahan di atas Point yang lagi dipilih --
    // bisa kena bola biru (Edit Titik, userData.isVertexHandle) ATAU kotak
    // oranye (Ukuran ala Excel/PowerPoint, userData.isBBoxHandle), tergantung
    // sub-mode mana yang lagi aktif waktu di-render (lihat rebuildRepairMarkers).
    raycastRepairVertexHandles(ev, container) {
      const r = repairThreeState; if (!r || !r.vertexHandles || !r.vertexHandles.length) return null;
      const rect = container.getBoundingClientRect();
      r.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      r.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      r.raycaster.setFromCamera(r.pointer, r.camera);
      const hits = r.raycaster.intersectObjects(r.vertexHandles, false);
      return hits.length ? hits[0] : null;
    },
    attachRepair3DEvents(container) {
      let downX = 0, downY = 0, downTime = 0;
      const onDown = (ev) => {
        downX = ev.clientX; downY = ev.clientY; downTime = Date.now();
        // Cuma admin yang boleh membuat area; user biasa tap-nya diabaikan
        // di sini (sentuhan ke area sudah ditangani sebagai popup Repair).
        if (!this.repairEditMode || !this.isAdmin()) return;
        // Sub-mode "Edit Titik" aktif & kena bola handle -> mulai geser
        // TITIK ITU SAJA (lihat startVertexDrag), jangan mulai apa-apa lagi.
        if (this.repairPointActionMode === "reshape" && this.repairSelectedPointId) {
          const vHit = this.raycastRepairVertexHandles(ev, container);
          if (vHit && vHit.object.userData.isVertexHandle) { this.startVertexDrag(vHit); return; }
        }
        // Ada Point terpilih & BUKAN sub-mode Edit Titik -> kotak seleksi
        // ala Excel/PowerPoint aktif: kena handle sudut/sisi = Ukuran,
        // kena badan garis Point itu sendiri = Geser.
        if (this.repairPointActionMode !== "reshape" && this.repairSelectedPointId) {
          const bHit = this.raycastRepairVertexHandles(ev, container);
          if (bHit && bHit.object.userData.isBBoxHandle) { this.startResizeDrag(bHit); return; }
          const markerHit = this.raycastRepairMarkers(ev, container);
          if (markerHit && markerHit.object.userData.pointId === this.repairSelectedPointId) {
            this.startMoveDrag();
            return;
          }
        }
        // Kena area yang SUDAH ADA -> biar onUp yang proses (pilih area).
        if (this.raycastRepairMarkers(ev, container)) return;
        // Kena permukaan model KOSONG -> taruh area baru di titik itu.
        // SEKALI TAP, tidak perlu diseret sama sekali.
        const surfaceHit = this.raycastRepairSurface(ev, container);
        if (!surfaceHit) return;
        // Tiap tap menambah satu titik ke jalur yang sedang dibuat.
        // Jalurnya baru tersimpan setelah tombol "Selesai" ditekan.
        this.tapWeldArea(surfaceHit);
      };
      const onMove = (ev) => {
        this.handleRepair3DHover(ev, container);
        const r = repairThreeState;
        if (r && r.drawing) { this.extendRepairDraw(ev, container); return; }
        if (r && r.moveDragging) { this.extendMoveDrag(ev, container); return; }
        if (r && r.vertexDragging) { this.extendVertexDrag(ev, container); return; }
        if (r && r.resizeDragging) { this.extendResizeDrag(ev, container); return; }
      };
      const onUp = (ev) => {
        const r = repairThreeState;
        if (r && r.drawing) {
          if (r.drawMode === "freehand") this.finishRepairDraw();
          else this.finishRepairShapeDraw();
          return;
        }
        if (r && r.moveDragging) { this.finishMoveDrag(); return; }
        if (r && r.vertexDragging) { this.finishVertexDrag(); return; }
        if (r && r.resizeDragging) { this.finishResizeDrag(); return; }
        const dx = ev.clientX - downX, dy = ev.clientY - downY;
        const moved = Math.sqrt(dx * dx + dy * dy);
        // Gerakan kecil & cepat = klik beneran. Gerakan besar/lama = drag putar model, abaikan.
        if (moved > 6 || Date.now() - downTime > 600) return;
        this.handleRepair3DClick(ev, container);
      };
      container.addEventListener("pointerdown", onDown);
      container.addEventListener("pointermove", onMove);
      container.addEventListener("pointerup", onUp);
      container.addEventListener("pointerleave", onUp); // jaga2 kursor kabur keluar kolom pas lagi drag
    },
    // ---- Hover: garis las nyala tipis pas kursor deket/nempel (Mode Edit ATAU Mode Lihat) ----
    handleRepair3DHover(ev, container) {
      const r = repairThreeState; if (!r || r.drawing) return;
      const hit = this.raycastRepairMarkers(ev, container);
      const hoverId = hit && hit.object.userData && hit.object.userData.pointId ? hit.object.userData.pointId : null;
      if (hoverId !== r.hoveredPointId) this.setRepairHover(hoverId);
    },
    setRepairHover(pointId) {
      const r = repairThreeState; if (!r) return;
      // --- Area sentuh: menyala tipis saat kursor/jari mengenainya, lalu
      //     redup lagi saat lepas. Inilah yang bikin operator tahu dia
      //     sudah kena sasaran padahal areanya tidak digambar. ---
      (r.markers || []).forEach((m) => {
        if (!m.userData || !m.userData.isArea || !m.material) return;
        if (m.userData.hitOnly) { m.material.opacity = 0; return; }  // lapis sentuh selalu tak terlihat
        const terpilih = this.repairEditMode && this.repairSelectedPointId === m.userData.pointId;
        if (terpilih) return;   // yang sedang dipilih tetap hijau tegas
        const kena = m.userData.pointId === pointId;
        // Samar dan tipis: cukup buat memastikan "kena", tidak mengotori model.
        // Samar dan tipis -- cukup buat memastikan "kena", tidak mencolok.
        m.material.opacity = kena ? 0.3 : (this.repairShowAreas ? 0.24 : 0);
      });
      // Point yang lagi DIPILIH (toolbar Geser/Ukuran/Edit Titik) selalu
      // tampil hijau tetap -- hover TIDAK menimpa warnanya, biar jelas
      // Point mana yang lagi diedit walau kursor lewat di atasnya.
      if (r.hoveredPointId && r.hoveredPointId !== pointId && r.hoveredPointId !== this.repairSelectedPointId && r.weldLineMeshes.has(r.hoveredPointId)) {
        const wl = r.weldLineMeshes.get(r.hoveredPointId);
        wl.visible.material.color.set(WELD_LINE_COLOR);
        wl.visible.material.opacity = wl.baseOpacity;
      }
      r.hoveredPointId = pointId;
      if (r.container) r.container.style.cursor = pointId ? "pointer" : "";
      if (pointId && pointId !== this.repairSelectedPointId && r.weldLineMeshes.has(pointId)) {
        const wl = r.weldLineMeshes.get(pointId);
        wl.visible.material.color.set(WELD_LINE_HOVER_COLOR);
        wl.visible.material.opacity = WELD_LINE_HOVER_OPACITY;
      }
    },
    // Cadangan arah "keluar" (normal) kalau raycast pas mulai gambar
    // kebetulan gak dapet face normal -- pakai arah dari titik tengah part
    // ke titik yang diklik (sama seperti fallback normal buat bola lama).
    approxRepairNormal(r, localPoint) {
      const THREE = r.THREE;
      const n = new THREE.Vector3(localPoint.x - r.centerLocal.x, localPoint.y - r.centerLocal.y, localPoint.z - r.centerLocal.z);
      return n.lengthSq() < 1e-8 ? new THREE.Vector3(0, 0, 1) : n.normalize();
    },
    // Basis 2 arah (u,v) yang saling tegak lurus & tegak lurus normal --
    // "bidang datar" tempat Lingkaran/Kotak digambar sebelum di-tempel ke
    // kontur permukaan model (lihat snapRepairToSurface).
    repairTangentBasis(THREE, normal) {
      const n = normal.clone().normalize();
      const arbitrary = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const u = new THREE.Vector3().crossVectors(arbitrary, n).normalize();
      const v = new THREE.Vector3().crossVectors(n, u).normalize();
      return { u, v };
    },
    // Tembakin 1 titik "melayang" (hasil hitungan Lingkaran/Kotak di bidang
    // datar) lurus ke arah permukaan model, biar nempel ngikut kontur asli
    // part (bukan cuma bidang datar doang) -- kalau meleset (di luar tepi
    // part), titik mentahnya dipakai apa adanya.
    snapRepairToSurface(r, localPoint, normal) {
      const away = Math.max((r.maxDim || 1) * 0.6, 1);
      const originLocal = localPoint.clone().add(normal.clone().multiplyScalar(away));
      const originWorld = r.mesh.localToWorld(originLocal);
      const dirWorld = normal.clone().negate().transformDirection(r.mesh.matrixWorld).normalize();
      r.raycaster.set(originWorld, dirWorld);
      const hits = r.raycaster.intersectObject(r.mesh, true)
        .filter((h) => !h.object.isSprite && !(h.object.userData && h.object.userData.isRepairAux));
      if (!hits.length) return localPoint.clone();
      return r.mesh.worldToLocal(hits[0].point.clone());
    },
    // Proyeksi kursor ke "bidang datar" tangent (dipakai pas drag Lingkaran/
    // Kotak sempat keluar dari tepi part -- biar radius/ukurannya tetap
    // ngikutin gerakan tangan walau sesaat gak kena permukaan model).
    projectRepairToTangentPlane(r, center, normal, ev, container) {
      const THREE = r.THREE;
      const rect = container.getBoundingClientRect();
      r.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      r.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      r.raycaster.setFromCamera(r.pointer, r.camera);
      const centerWorld = r.mesh.localToWorld(center.clone());
      const normalWorld = normal.clone().transformDirection(r.mesh.matrixWorld).normalize();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normalWorld, centerWorld);
      const hitWorld = new THREE.Vector3();
      const ok = r.raycaster.ray.intersectPlane(plane, hitWorld);
      return ok ? r.mesh.worldToLocal(hitWorld) : center.clone();
    },
    // Bikin titik-titik Lingkaran (di bidang tangent titik tengah), tiap
    // Lingkaran FLAT (tidak ikut kontur permukaan -- tetap bulat sempurna).
    generateRepairCirclePoints(r, center, normal, radius, segments) {
      const THREE = r.THREE;
      const { u, v } = this.repairTangentBasis(THREE, normal);
      const pts = [];
      for (let i = 0; i < segments; i++) {
        const angle = (i / segments) * Math.PI * 2;
        const pt = center.clone()
          .add(u.clone().multiplyScalar(radius * Math.cos(angle)))
          .add(v.clone().multiplyScalar(radius * Math.sin(angle)));
        pts.push(pt); // flat, tidak di-snap ke permukaan
      }
      return pts;
    },
    // Bikin titik-titik Kotak (4 sisi, tiap sisi dibagi beberapa segmen biar
    // ngikut lengkung permukaan) -- "center" = sudut tempat mulai nahan,
    // "current" = sudut seberang tempat dilepas.
    generateRepairSquarePoints(r, center, normal, current, segmentsPerEdge) {
      const THREE = r.THREE;
      const { u, v } = this.repairTangentBasis(THREE, normal);
      const rel = current.clone().sub(center);
      const du = rel.dot(u), dv = rel.dot(v);
      const corners2D = [[0, 0], [du, 0], [du, dv], [0, dv]];
      const pts = [];
      for (let c = 0; c < 4; c++) {
        const [x0, y0] = corners2D[c];
        const [x1, y1] = corners2D[(c + 1) % 4];
        for (let s = 0; s < segmentsPerEdge; s++) {
          const t = s / segmentsPerEdge;
          const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
          const flat = center.clone().add(u.clone().multiplyScalar(x)).add(v.clone().multiplyScalar(y));
          pts.push(this.snapRepairToSurface(r, flat, normal));
        }
      }
      return pts;
    },
    // ---- Mulai gambar Point baru (tahan/pointerdown di permukaan kosong) ----
    // shape: "freehand" (garis bebas, lihat extendFreehandDraw) atau
    // "circle"/"square" (lihat extendRepairShapeDraw).
    // Cari ujung garis terdekat dari titik lokal.
    // Return { pointId, endIndex (0=awal, 1=akhir), pos, points } atau null.
    findNearestEndpoint(localPoint) {
      const r = repairThreeState; if (!r) return null;
      const THREE = r.THREE;
      const threshold = Math.max((r.maxDim || 1) * 0.08, 0.3);
      let best = null, bestDist = Infinity;
      for (const pt of this.repairPoints) {
        const norm = this.normalizeRepairPath(pt.path);
        if (!norm || norm.closed || norm.points.length < 2) continue;
        const pts = norm.points;
        for (const [endIndex, p] of [[0, pts[0]], [1, pts[pts.length - 1]]]) {
          const d = localPoint.distanceTo(new THREE.Vector3(p.x, p.y, p.z));
          if (d < threshold && d < bestDist) {
            bestDist = d;
            best = { pointId: pt.id, endIndex, pos: new THREE.Vector3(p.x, p.y, p.z), points: pts };
          }
        }
      }
      return best;
    },

    // Mulai extend: drawPath dimulai dari ujung garis yang di-snap.
    startExtendDraw(snap, surfaceHit, ev) {
      const r = repairThreeState; if (!r) return;
      r.controls.enabled = false;
      r.drawing = true;
      r.drawMode = "freehand";
      r.extendTarget = snap;
      r.drawPath = [snap.pos.clone()];
      r.drawNormals = [surfaceHit.normal ? surfaceHit.normal.clone() : null];
      r.lastClientX = ev.clientX; r.lastClientY = ev.clientY;
    },

    startRepairDraw(shape, surfaceHit, ev) {
      const r = repairThreeState; if (!r) return;
      r.controls.enabled = false; // matiin putar-model sementara, drag = gambar Point
      r.drawing = true;
      r.drawMode = shape;
      if (shape === "freehand") {
        r.drawPath = [surfaceHit.local.clone()];
        r.drawNormals = [surfaceHit.normal ? surfaceHit.normal.clone() : null];
      } else {
        r.drawCenter = surfaceHit.local.clone();
        r.drawCenterNormal = surfaceHit.normal ? surfaceHit.normal.clone() : this.approxRepairNormal(r, surfaceHit.local);
        r.drawCurrent = surfaceHit.local.clone();
      }
      r.lastClientX = ev.clientX; r.lastClientY = ev.clientY;
    },
    // Router: selama masih diseret, arahkan ke handler yang sesuai bentuknya.
    extendRepairDraw(ev, container) {
      const r = repairThreeState; if (!r || !r.drawing) return;
      if (r.drawMode === "freehand") this.extendFreehandDraw(ev, container);
      else this.extendRepairShapeDraw(ev, container);
    },
    extendFreehandDraw(ev, container) {
      const r = repairThreeState; if (!r || !r.drawing) return;
      const dx = ev.clientX - r.lastClientX, dy = ev.clientY - r.lastClientY;
      if (Math.sqrt(dx * dx + dy * dy) < 10) return;
      const hit = this.raycastRepairSurface(ev, container);
      if (!hit) return;
      r.drawPath.push(hit.local.clone());
      r.drawNormals.push(hit.normal ? hit.normal.clone() : null);
      r.lastClientX = ev.clientX; r.lastClientY = ev.clientY;
      this.updateRepairDrawPreview();
    },
    extendRepairShapeDraw(ev, container) {
      const r = repairThreeState; if (!r || !r.drawing) return;
      const dx = ev.clientX - r.lastClientX, dy = ev.clientY - r.lastClientY;
      if (Math.sqrt(dx * dx + dy * dy) < 4) return; // update lebih rapat drpd freehand, biar ukurannya kerasa responsif
      const hit = this.raycastRepairSurface(ev, container);
      // Kalau kursor sesaat keluar dari tepi part, tetep update pakai
      // proyeksi ke bidang datar -- biar ukurannya tetap ngikutin tangan.
      r.drawCurrent = hit ? hit.local.clone() : this.projectRepairToTangentPlane(r, r.drawCenter, r.drawCenterNormal, ev, container);
      r.lastClientX = ev.clientX; r.lastClientY = ev.clientY;
      this.updateRepairShapePreview();
    },
    async finishRepairDraw() {
      const r = repairThreeState; if (!r) return;
      r.controls.enabled = true;
      r.drawing = false; r.drawMode = null;
      const rawPath = r.drawPath || [];
      const rawNormals = r.drawNormals || [];
      const extendTarget = r.extendTarget || null;
      this.clearRepairDrawPreview();
      r.drawPath = []; r.drawNormals = []; r.extendTarget = null;
      if (rawPath.length < 2) return;

      // ── OPSI B/C: lagi extend garis yang sudah ada ──────────────────────
      if (extendTarget) {
        const lastPt = rawPath[rawPath.length - 1];
        const smoothedSeg = this.smoothRepairPath(rawPath, false);

        // Susun ulang titik existing sesuai ujung mana yang di-snap
        let existingPts = [...extendTarget.points];
        if (extendTarget.endIndex === 0) existingPts = existingPts.reverse();

        // Gabungkan: existing + segmen baru (buang titik pertama yg duplikat)
        let merged = [...existingPts, ...smoothedSeg.slice(1)];

        // Opsi C: cek apakah ujung baru mendekati ujung garis LAIN
        const mergeSnap = this.findNearestEndpoint(lastPt);
        if (mergeSnap && mergeSnap.pointId !== extendTarget.pointId) {
          let otherPts = [...mergeSnap.points];
          if (mergeSnap.endIndex === 1) otherPts = otherPts.reverse();
          merged = [...merged, ...otherPts.slice(1)];
          // Hapus garis lain yang sudah digabung
          await supabaseClient.from("repair_points").delete().eq("id", mergeSnap.pointId);
          this.repairPoints = this.repairPoints.filter((p) => p.id !== mergeSnap.pointId);
          this.flash("Dua garis digabung jadi satu ✓");
        } else {
          this.flash("Garis diperpanjang ✓");
        }

        await this.saveRepairPointGeometry(extendTarget.pointId, merged, false);
        return;
      }

      // ── GAMBAR BARU BIASA (behavior original, tidak diubah) ──────────────
      const closeThreshold = Math.max((r.maxDim || 1) * 0.035, 0.4);
      let workingPath = rawPath;
      const isClosed = rawPath.length > 5 && rawPath[0].distanceTo(rawPath[rawPath.length - 1]) < closeThreshold;
      if (isClosed) {
        while (workingPath.length > 5 && workingPath[workingPath.length - 1].distanceTo(workingPath[0]) < closeThreshold) {
          workingPath = workingPath.slice(0, -1);
        }
      }
      const smoothed = this.smoothRepairPath(workingPath, isClosed);
      const avgNormal = this.averageRepairNormal(rawNormals);
      await this.addRepairPointPath(smoothed, avgNormal, isClosed);
    },
    async finishRepairShapeDraw() {
      const r = repairThreeState; if (!r) return;
      r.controls.enabled = true;
      r.drawing = false;
      const mode = r.drawMode;
      const center = r.drawCenter, normal = r.drawCenterNormal, current = r.drawCurrent;
      r.drawMode = null; r.drawCenter = null; r.drawCurrent = null; r.drawCenterNormal = null;
      this.clearRepairDrawPreview();
      if (!center || !current) return;
      const minSize = (r.maxDim || 1) * 0.01;
      let pts = null;
      if (mode === "circle") {
        const radius = center.distanceTo(current);
        if (radius < minSize) return; // cuma nge-tap doang, radiusnya kegantung -> diabaikan
        pts = this.generateRepairCirclePoints(r, center, normal, radius, 40);
      } else if (mode === "square") {
        if (center.distanceTo(current) < minSize) return;
        pts = this.generateRepairSquarePoints(r, center, normal, current, 8);
      }
      if (!pts || pts.length < 3) return;
      const points = pts.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      await this.addRepairPointPath(points, normal, true);
    },
    // Rata-rata bertetangga (moving average) -- "membaurkan" tiap titik
    // dengan titik-titik di sekitarnya, jadi getar/patahan kecil dari
    // tangan hilang, TANPA mengubah bentuk/arah umum garis. Beda dari
    // Catmull-Rom (yang WAJIB lewat persis tiap titik mentah, jadi tetap
    // ikut kasar kalau titiknya sendiri kasar) -- ini pass duluan SEBELUM
    // dibikin kurva, baik buat preview (live) maupun hasil akhir.
    // windowRadius lebih besar = lebih halus tapi garis makin "dipotong sudutnya".
    smoothRawDrawPoints(rawPath, windowRadius) {
      const THREE = repairThreeState.THREE;
      const n = rawPath.length;
      if (n <= 2) return rawPath.map((p) => p.clone());
      const out = [];
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - windowRadius);
        const hi = Math.min(n - 1, i + windowRadius);
        const sum = new THREE.Vector3();
        for (let j = lo; j <= hi; j++) sum.add(rawPath[j]);
        sum.divideScalar(hi - lo + 1);
        out.push(sum);
      }
      // Ujung awal & akhir dijaga TETAP PERSIS di titik user mulai/lepas
      // jari -- biar garis gak "kepotong pendek" dari titik yang dimaksud.
      out[0] = rawPath[0].clone();
      out[n - 1] = rawPath[n - 1].clone();
      return out;
    },
    // Preview LIVE selagi Bebas lagi diseret (warna kuning) -- biar user
    // lihat langsung jalur yang lagi digambar (SUDAH dihaluskan) sebelum dilepas.
    updateRepairDrawPreview() {
      const r = repairThreeState; if (!r || !r.drawPath || r.drawPath.length < 2) return;
      const THREE = r.THREE;
      this.clearRepairDrawPreview();
      const smoothed = this.smoothRawDrawPoints(r.drawPath, 2);
      const curve = new THREE.CatmullRomCurve3(smoothed, false, "centripetal", 0.5);
      const segs = Math.max(8, Math.min(100, r.drawPath.length * 4));
      const radius = Math.max((r.maxDim || 1) * 0.0055, 0.05);
      const geo = new THREE.TubeGeometry(curve, segs, radius, 6, false);
      const mat = new THREE.MeshBasicMaterial({ color: WELD_LINE_DRAW_COLOR, toneMapped: false, transparent: true, opacity: 0.92 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.isRepairAux = true;
      mesh.renderOrder = 1000;
      r.mesh.add(mesh);
      r.previewMesh = mesh;
    },
    // Preview LIVE selagi Lingkaran/Kotak lagi diseret (warna kuning, SELALU
    // tertutup/loop) -- update tiap gerakan biar ukurannya kerasa langsung.
    updateRepairShapePreview() {
      const r = repairThreeState; if (!r || !r.drawCenter || !r.drawCurrent) return;
      const THREE = r.THREE;
      this.clearRepairDrawPreview();
      let pts = null;
      if (r.drawMode === "circle") {
        const radius = r.drawCenter.distanceTo(r.drawCurrent);
        if (radius < 1e-4) return;
        pts = this.generateRepairCirclePoints(r, r.drawCenter, r.drawCenterNormal, radius, 28);
      } else if (r.drawMode === "square") {
        pts = this.generateRepairSquarePoints(r, r.drawCenter, r.drawCenterNormal, r.drawCurrent, 6);
      }
      if (!pts || pts.length < 3) return;
      const curve = new THREE.CatmullRomCurve3(pts, true, "centripetal", 0.5);
      const segs = Math.max(24, pts.length * 3);
      const radius = Math.max((r.maxDim || 1) * 0.0055, 0.05);
      const geo = new THREE.TubeGeometry(curve, segs, radius, 6, true);
      const mat = new THREE.MeshBasicMaterial({ color: WELD_LINE_DRAW_COLOR, toneMapped: false, transparent: true, opacity: 0.92 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.isRepairAux = true;
      mesh.renderOrder = 1000;
      r.mesh.add(mesh);
      r.previewMesh = mesh;
    },
    clearRepairDrawPreview() {
      const r = repairThreeState; if (!r || !r.previewMesh) return;
      r.mesh.remove(r.previewMesh);
      this.disposeRepairObject(r.previewMesh);
      r.previewMesh = null;
    },
    // Haluskan jalur mentah hasil drag Bebas (kadang zigzag kasar ngikutin
    // getar tangan) buat hasil AKHIR yang disimpan -- 2 tahap: (1) rata-
    // ratakan tetangga (buang getar kasar), (2) alurkan lewat kurva &
    // resample ke jumlah titik yang rapi. "closed" true kalau ini loop
    // hasil deteksi 360 derajat (lihat finishRepairDraw).
    smoothRepairPath(rawPath, closed) {
      const THREE = repairThreeState.THREE;
      if (rawPath.length < 3) return rawPath.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      const eased = this.smoothRawDrawPoints(rawPath, 3);
      const curve = new THREE.CatmullRomCurve3(eased, !!closed, "centripetal", 0.5);
      const n = Math.max(closed ? 14 : 6, Math.min(48, rawPath.length));
      return curve.getSpacedPoints(n).map((p) => ({ x: p.x, y: p.y, z: p.z }));
    },
    averageRepairNormal(normals) {
      const THREE = repairThreeState.THREE;
      const valid = normals.filter(Boolean);
      if (!valid.length) return null;
      const sum = valid.reduce((acc, n) => acc.add(n), new THREE.Vector3());
      return sum.lengthSq() > 1e-8 ? sum.normalize() : null;
    },
    handleRepair3DClick(ev, container) {
      // Klik biasa (bukan drag-gambar) cuma berlaku buat Point yang SUDAH
      // ADA -- buka popup (Mode Lihat) atau PILIH Point itu buat toolbar
      // Geser/Ukuran/Edit Titik/Hapus (Mode Edit, lihat selectRepairPoint).
      // Nambah Point baru sekarang HARUS lewat drag-menyusuri (lihat
      // startRepairDraw dkk), bukan lagi dari klik tunggal di permukaan kosong.
      const hit = this.raycastRepairMarkers(ev, container);
      if (document.documentElement.classList.contains("repair-solo")) {
        // Dashboard Line: ketuk titik bertanda -> kartu isinya; ketuk tempat lain -> tutup.
        if (hit && hit.object.userData && hit.object.userData.pointId) this.repairKartuPos = { x: ev.clientX, y: ev.clientY };
        if (hit && hit.object.userData && hit.object.userData.pointId) this.bukaKartuRepair(hit.object.userData.pointId, false, hit.object.userData.rowIds); else this.repairKartu = null;
        return;
      }
      if (!hit || !hit.object.userData || !hit.object.userData.pointId) {
        // Ketukan kena badan model tapi di luar area repair. Sejak area
        // sentuh dipersempit persis segaris merah, ketukan meleset sedikit
        // tidak lagi diterima -- jadi diberi tahu, supaya tidak dikira
        // aplikasinya tidak merespons. Mode Atur Area dikecualikan (di sana
        // ketukan di permukaan kosong memang dipakai menyusun area).
        if (!this.repairEditMode && this.raycastRepairSurface(ev, container)) {
          this.flash("Ketuk tepat di area repair (garis merah).");
        }
        return;
      }
      const point = this.repairPoints.find((p) => p.id === hit.object.userData.pointId);
      if (!point) return;
      if (this.repairEditMode) { this.selectRepairPoint(point.id); return; }
      // Posisi sentuh pada permukaan model (koordinat lokal model) -> disimpan bersama Repair, ditampilkan di Dashboard Line.
      let touch = null;
      try {
        const r = repairThreeState;
        r.raycaster.setFromCamera(r.pointer, r.camera);
        const hm = r.raycaster.intersectObject(r.mesh, true).find((h) => !(r.markers || []).includes(h.object) && !(h.object.userData && (h.object.userData.isArea || h.object.userData.isRepairAux)));
        const w = hm ? hm.point : hit.point;
        const l = r.mesh.worldToLocal(w.clone());
        touch = { x: +l.x.toFixed(4), y: +l.y.toFixed(4), z: +l.z.toFixed(4) };
      } catch (e) { touch = null; }
      this.openRepairPoint(point, touch);
    },
    // ---- Pilih/batal-pilih Point buat toolbar Ukuran(otomatis)/Edit Titik/Hapus ----
    selectRepairPoint(id) {
      this.repairSelectedPointId = id;
      this.repairPointActionMode = null; // selalu mulai dari sub-mode netral (kotak seleksi) tiap pilih Point baru
      this.rebuildRepairMarkers();
    },
    deselectRepairPoint() {
      this.repairSelectedPointId = null;
      this.repairPointActionMode = null;
      this.rebuildRepairMarkers();
    },
    // Point object yang lagi dipilih (dipakai toolbar HTML) -- null kalau gak ada.
    selectedRepairPointObj() {
      return this.repairPoints.find((p) => p.id === this.repairSelectedPointId) || null;
    },
    // Kotak seleksi (Geser+Ukuran) & Edit Titik cuma masuk akal buat Point
    // BENTUK JALUR (garis las/lingkaran/kotak). Point LAMA (bola tunggal,
    // belum punya path) cuma bisa Digeser (drag langsung) & Dihapus.
    selectedRepairPointHasPath() {
      const p = this.selectedRepairPointObj();
      return !!(p && this.normalizeRepairPath(p.path));
    },
    // Klik tombol "Edit Titik" di toolbar -- klik lagi buat matiin (balik ke
    // kotak seleksi Geser/Ukuran biasa).
    setRepairActionMode(mode) {
      if (!this.selectedRepairPointHasPath()) return;
      this.repairPointActionMode = this.repairPointActionMode === mode ? null : mode;
      this.rebuildRepairMarkers();
    },
    // ---- Geser: seret BADAN garis/bentuknya sendiri (gaya Excel/PowerPoint --
    // klik & tahan di atas shape yang lagi dipilih, lalu seret). Bentuknya
    // digeser sebagai lapisan DATAR yang "mengambang" di atas part -- GAK
    // perlu nembak/ikut kontur permukaan model tiap gerakan, biar gesernya
    // selalu pasti ngikutin tangan walau kursor sempat keluar dari model. ----
    startMoveDrag() {
      const r = repairThreeState; if (!r) return;
      const pt = this.selectedRepairPointObj(); if (!pt) return;
      const THREE = r.THREE;
      const norm = this.normalizeRepairPath(pt.path);
      let startLocal;
      if (norm) {
        startLocal = norm.points.reduce((acc, p) => acc.add(new THREE.Vector3(p.x, p.y, p.z)), new THREE.Vector3()).divideScalar(norm.points.length);
      } else {
        startLocal = new THREE.Vector3(pt.x || 0, pt.y || 0, pt.z || 0);
      }
      r.controls.enabled = false;
      r.moveDragging = true;
      r.moveStartLocal = startLocal;
      r.moveNormalRef = pt.nx != null ? new THREE.Vector3(pt.nx, pt.ny, pt.nz).normalize() : this.approxRepairNormal(r, startLocal);
      if (norm) {
        r.moveOrigPoints = norm.points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
        r.moveClosed = norm.closed;
      } else {
        r.moveOrigPoints = [{ x: pt.x || 0, y: pt.y || 0, z: pt.z || 0 }];
        r.moveClosed = false;
      }
      r.dragPreviewPointId = pt.id;
      r.dragPreviewPoints = r.moveOrigPoints;
      r.dragPreviewClosed = r.moveClosed;
    },
    extendMoveDrag(ev, container) {
      const r = repairThreeState; if (!r || !r.moveDragging) return;
      // Selalu proyeksi ke bidang datar (tangent plane) di posisi & arah
      // normal AWAL Point ini -- TIDAK nembak ke permukaan model, jadi
      // gerakannya konsisten & gak keteteran walau kursor lewat di luar
      // siluet part.
      const newLocal = this.projectRepairToTangentPlane(r, r.moveStartLocal, r.moveNormalRef, ev, container);
      const delta = newLocal.clone().sub(r.moveStartLocal);
      const moved = r.moveOrigPoints.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z }));
      r.dragPreviewPoints = moved;
      this.rebuildRepairMarkers();
    },
    async finishMoveDrag() {
      const r = repairThreeState; if (!r || !r.moveDragging) return;
      r.controls.enabled = true;
      r.moveDragging = false;
      const points = r.dragPreviewPoints;
      const closed = r.dragPreviewClosed;
      r.dragPreviewPointId = null; r.dragPreviewPoints = null;
      const pointId = this.repairSelectedPointId;
      r.moveStartLocal = null; r.moveOrigPoints = null; r.moveNormalRef = null;
      if (!points || !pointId) { this.rebuildRepairMarkers(); return; }
      await this.saveRepairPointGeometry(pointId, points, closed);
      this.flash("Point berhasil digeser.");
    },
    // ---- Ukuran: seret salah satu dari 8 handle kotak seleksi (gaya Excel/
    // PowerPoint) -- sudut = 2 arah sekaligus, tengah sisi = 1 arah saja,
    // sisi/sudut SEBERANGNYA jadi jangkar yang diam. ----
    startResizeDrag(bHit) {
      const r = repairThreeState; if (!r || !r.bboxInfo) return;
      const pt = this.selectedRepairPointObj(); if (!pt) return;
      const norm = this.normalizeRepairPath(pt.path); if (!norm) return;
      r.controls.enabled = false;
      r.resizeDragging = true;
      r.resizeHandleName = bHit.object.userData.handleName;
      r.resizeOrigPoints = norm.points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      r.resizeClosed = norm.closed;
      r.resizeBBox = { ...r.bboxInfo }; // snapshot bbox SAAT MULAI drag, jangan berubah lagi selama diseret
      r.dragPreviewPointId = pt.id;
      r.dragPreviewPoints = r.resizeOrigPoints;
      r.dragPreviewClosed = r.resizeClosed;
    },
    extendResizeDrag(ev, container) {
      const r = repairThreeState; if (!r || !r.resizeDragging) return;
      const box = r.resizeBBox; if (!box) return;
      const THREE = r.THREE;
      // Sama seperti Geser -- selalu di bidang datar (tangent plane) bbox-nya
      // sendiri, TIDAK nembak permukaan model, biar Ukuran selalu ngikutin
      // tangan dengan pasti, apapun posisi kursor relatif ke part-nya.
      const localHit = this.projectRepairToTangentPlane(r, box.centroid, box.normal, ev, container);
      const rel = localHit.clone().sub(box.centroid);
      const a2 = rel.dot(box.u), b2 = rel.dot(box.v);
      // Definisi tiap handle: titik ASLI-nya sendiri (origA/origB) & titik
      // JANGKAR di seberangnya yang harus diam (anchorA/anchorB). Handle
      // sisi (n/s/e/w) cuma bebas gerak di 1 sumbu (freeA atau freeB saja).
      const table = {
        nw: { origA: box.aMin, origB: box.bMax, anchorA: box.aMax, anchorB: box.bMin, freeA: true, freeB: true },
        ne: { origA: box.aMax, origB: box.bMax, anchorA: box.aMin, anchorB: box.bMin, freeA: true, freeB: true },
        se: { origA: box.aMax, origB: box.bMin, anchorA: box.aMin, anchorB: box.bMax, freeA: true, freeB: true },
        sw: { origA: box.aMin, origB: box.bMin, anchorA: box.aMax, anchorB: box.bMax, freeA: true, freeB: true },
        n: { origA: box.aMid, origB: box.bMax, anchorA: null, anchorB: box.bMin, freeA: false, freeB: true },
        s: { origA: box.aMid, origB: box.bMin, anchorA: null, anchorB: box.bMax, freeA: false, freeB: true },
        e: { origA: box.aMax, origB: box.bMid, anchorA: box.aMin, anchorB: null, freeA: true, freeB: false },
        w: { origA: box.aMin, origB: box.bMid, anchorA: box.aMax, anchorB: null, freeA: true, freeB: false },
      };
      const cfg = table[r.resizeHandleName]; if (!cfg) return;
      const MIN_SCALE = 0.05; // cegah shape "kebalik"/nyaris hilang kalau diseret kelewatan
      let scaleA = 1, scaleB = 1;
      if (cfg.freeA) {
        const span = cfg.origA - cfg.anchorA;
        scaleA = Math.abs(span) > 1e-6 ? (a2 - cfg.anchorA) / span : 1;
        if (Math.abs(scaleA) < MIN_SCALE) scaleA = scaleA < 0 ? -MIN_SCALE : MIN_SCALE;
      }
      if (cfg.freeB) {
        const span = cfg.origB - cfg.anchorB;
        scaleB = Math.abs(span) > 1e-6 ? (b2 - cfg.anchorB) / span : 1;
        if (Math.abs(scaleB) < MIN_SCALE) scaleB = scaleB < 0 ? -MIN_SCALE : MIN_SCALE;
      }
      // Titik hasil resize dihitung LANGSUNG di bidang datar bbox (gak
      // ditembak ulang ke permukaan model) -- bentuknya jadi lapisan datar
      // yang membesar/mengecil apa adanya, gak perlu ngikut kontur part.
      const result = r.resizeOrigPoints.map((p) => {
        const relP = new THREE.Vector3(p.x, p.y, p.z).sub(box.centroid);
        const a = relP.dot(box.u), b = relP.dot(box.v);
        const newA = cfg.freeA ? cfg.anchorA + (a - cfg.anchorA) * scaleA : a;
        const newB = cfg.freeB ? cfg.anchorB + (b - cfg.anchorB) * scaleB : b;
        const pos = box.centroid.clone().add(box.u.clone().multiplyScalar(newA)).add(box.v.clone().multiplyScalar(newB));
        return { x: pos.x, y: pos.y, z: pos.z };
      });
      r.dragPreviewPoints = result;
      this.rebuildRepairMarkers();
    },
    async finishResizeDrag() {
      const r = repairThreeState; if (!r || !r.resizeDragging) return;
      r.controls.enabled = true;
      r.resizeDragging = false;
      const points = r.dragPreviewPoints;
      const closed = r.dragPreviewClosed;
      const pointId = this.repairSelectedPointId;
      r.dragPreviewPointId = null; r.dragPreviewPoints = null;
      r.resizeHandleName = null; r.resizeOrigPoints = null; r.resizeBBox = null;
      if (!points || !pointId) { this.rebuildRepairMarkers(); return; }
      await this.saveRepairPointGeometry(pointId, points, closed);
      this.flash("Ukuran Point berhasil diubah.");
    },
    // ---- Edit Titik: geser 1 titik jalur (bola biru) -- titik-titik lain
    // di SEKITARNYA ikut ketarik halus (falloff), biar garis gak patah tajam. ----
    startVertexDrag(vHit) {
      const r = repairThreeState; if (!r) return;
      const pt = this.selectedRepairPointObj(); if (!pt) return;
      const norm = this.normalizeRepairPath(pt.path); if (!norm) return;
      const THREE = r.THREE;
      r.controls.enabled = false;
      r.vertexDragging = true;
      r.vertexDragPointId = pt.id;
      r.vertexDragIndex = vHit.object.userData.vertexIndex;
      r.vertexDragBasePoints = norm.points.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      // Bidang datar acuan buat drag titik ini -- lewat titik yang diseret,
      // searah normal keseluruhan Point-nya (bukan nembak permukaan model).
      r.vertexDragNormalRef = pt.nx != null ? new THREE.Vector3(pt.nx, pt.ny, pt.nz).normalize() : this.approxRepairNormal(r, new THREE.Vector3(r.vertexDragBasePoints[r.vertexDragIndex].x, r.vertexDragBasePoints[r.vertexDragIndex].y, r.vertexDragBasePoints[r.vertexDragIndex].z));
      r.vertexDragPlaneCenter = new THREE.Vector3(r.vertexDragBasePoints[r.vertexDragIndex].x, r.vertexDragBasePoints[r.vertexDragIndex].y, r.vertexDragBasePoints[r.vertexDragIndex].z);
      r.dragPreviewPointId = pt.id;
      r.dragPreviewPoints = r.vertexDragBasePoints;
      r.dragPreviewClosed = norm.closed;
    },
    extendVertexDrag(ev, container) {
      const r = repairThreeState; if (!r || !r.vertexDragging) return;
      // Sama seperti Geser/Ukuran -- proyeksi ke bidang datar, GAK nembak
      // permukaan model, biar gesernya selalu pasti ngikutin tangan.
      const target = this.projectRepairToTangentPlane(r, r.vertexDragPlaneCenter, r.vertexDragNormalRef, ev, container);
      const idx = r.vertexDragIndex;
      const base = r.vertexDragBasePoints;
      const n = base.length;
      const closed = r.dragPreviewClosed;
      const delta = { x: target.x - base[idx].x, y: target.y - base[idx].y, z: target.z - base[idx].z };
      // Radius pengaruh ("falloff") sepanjang jalur -- makin jauh index-nya
      // dari titik yang diseret, makin kecil pengaruhnya, sampai akhirnya 0.
      // Dihitung dari jarak rata-rata antar-handle biar konsisten walau
      // jumlah handle beda-beda (lihat r.vertexHandleCount).
      const falloffRadius = Math.max(2, Math.round(n / Math.max(1, r.vertexHandleCount)) * 1.4);
      const result = base.map((p, j) => {
        let d = Math.abs(j - idx);
        if (closed) d = Math.min(d, n - d);
        if (d > falloffRadius) return { x: p.x, y: p.y, z: p.z };
        const t = d / falloffRadius;
        const w = Math.cos((t * Math.PI) / 2); // 1 pas di titik yg diseret, 0 di ujung radius, mulus di antaranya
        return { x: p.x + delta.x * w, y: p.y + delta.y * w, z: p.z + delta.z * w };
      });
      r.dragPreviewPoints = result;
      this.rebuildRepairMarkers();
    },
    async finishVertexDrag() {
      const r = repairThreeState; if (!r || !r.vertexDragging) return;
      r.controls.enabled = true;
      r.vertexDragging = false;
      const points = r.dragPreviewPoints;
      const closed = r.dragPreviewClosed;
      const pointId = r.vertexDragPointId;
      r.dragPreviewPointId = null; r.dragPreviewPoints = null;
      r.vertexDragPointId = null; r.vertexDragIndex = null; r.vertexDragBasePoints = null;
      r.vertexDragNormalRef = null; r.vertexDragPlaneCenter = null;
      if (!points || !pointId) { this.rebuildRepairMarkers(); return; }
      await this.saveRepairPointGeometry(pointId, points, closed);
      this.flash("Bentuk garis Point berhasil diubah.");
    },
    // ---- Simpan geometri baru (dipakai bareng oleh Geser, Ukuran, & Edit Titik) ----
    async saveRepairPointGeometry(pointId, points, closed) {
      const r = repairThreeState; if (!r) return;
      const THREE = r.THREE;
      const mid = points[Math.floor(points.length / 2)];
      const normals = points.map((p) => this.approxRepairNormal(r, new THREE.Vector3(p.x, p.y, p.z)));
      const avgNormal = this.averageRepairNormal(normals);
      const payload = { x: mid.x, y: mid.y, z: mid.z };
      // Point lama (bola tunggal, cuma 1 titik) sengaja TIDAK dikasih kolom
      // path -- biar tetap "bola merah" seperti semula, cuma posisinya yang
      // pindah (lihat cabang render di rebuildRepairMarkers).
      if (points.length > 1) payload.path = closed ? { points, closed: true } : points;
      if (avgNormal) { payload.nx = avgNormal.x; payload.ny = avgNormal.y; payload.nz = avgNormal.z; }
      const { data, error } = await supabaseClient.from("repair_points").update(payload).eq("id", pointId).select().single();
      if (error) { this.flash("Gagal update Point: " + error.message, true); this.rebuildRepairMarkers(); return; }
      this.repairPoints = this.repairPoints.map((p) => (p.id === data.id ? data : p));
      this.rebuildRepairMarkers();
    },
    // pathPoints: array {x,y,z} sederhana menyusuri jalur/bentuknya.
    // isClosed: true buat loop tertutup (lingkaran, kotak, atau garis bebas
    // yang balik nyambung ke titik awal) -- disimpan format {points, closed}
    // di kolom "path" (jsonb), beda dari format lama (array bare) yang
    // artinya garis TERBUKA (lihat normalizeRepairPath).
    async addRepairPointPath(pathPoints, avgNormal, isClosed) {
      if (!this.repairActiveViewId) return;
      if (!pathPoints || pathPoints.length < 2) return;
      const label = prompt("Label Point ini (boleh kosong):", "") || null;
      const mid = pathPoints[Math.floor(pathPoints.length / 2)];
      const payload = {
        view_id: this.repairActiveViewId,
        x: mid.x, y: mid.y, z: mid.z,
        label,
        path: isClosed ? { points: pathPoints, closed: true } : pathPoints,
      };
      if (avgNormal) { payload.nx = avgNormal.x; payload.ny = avgNormal.y; payload.nz = avgNormal.z; }
      const { data, error } = await supabaseClient.from("repair_points")
        .insert(payload)
        .select().single();
      if (error) { this.flash("Gagal tambah Point: " + error.message, true); return; }
      this.repairPoints.push(data);
      this.rebuildRepairMarkers();
      this.flash(isClosed ? "Point (garis tertutup) ditambahkan." : "Point (garis las) ditambahkan.");
    },

    // Hapus Point/garis terakhir yang ditambahkan (Undo).
    async undoLastRepairPoint() {
      if (!this.repairPoints.length) return;
      const last = this.repairPoints[this.repairPoints.length - 1];
      if (!confirm(`Hapus Point terakhir "${last.label || '(tanpa label)'}"?`)) return;
      const { error } = await supabaseClient.from("repair_points").delete().eq("id", last.id);
      if (error) { this.flash("Gagal undo: " + error.message, true); return; }
      this.repairPoints = this.repairPoints.slice(0, -1);
      if (this.repairSelectedPointId === last.id) { this.repairSelectedPointId = null; this.repairPointActionMode = null; }
      this.rebuildRepairMarkers();
      this.flash("Point terakhir dihapus (Undo) ✓");
    },

    // Edit label/nama Point yang sedang dipilih.
    async renameRepairPoint(pointId) {
      const pt = this.repairPoints.find((p) => p.id === pointId);
      if (!pt) return;
      const newLabel = prompt("Nama Point:", pt.label || "");
      if (newLabel === null) return; // batal
      const { data, error } = await supabaseClient.from("repair_points")
        .update({ label: newLabel || null }).eq("id", pointId).select().single();
      if (error) { this.flash("Gagal rename: " + error.message, true); return; }
      this.repairPoints = this.repairPoints.map((p) => p.id === data.id ? data : p);
      this.rebuildRepairMarkers();
      this.flash("Nama Point diperbarui ✓");
    },
    // Area titik (Jig 1, Jig 2, ASSY, TIG & SPINNING, ...) -- dipakai untuk
    // mengelompokkan baris di rekap Record Repair. Butuh kolom "area" di
    // tabel repair_points (lihat migration_repair_point_area.sql).
    // Urutan baris rekap mengikuti urutan titik dibuat, jadi beri Area
    // mulai dari jig pertama supaya urutannya rapi.
    async setAreaRepairPoint(pointId) {
      const pt = this.repairPoints.find((p) => p.id === pointId);
      if (!pt) return;
      const nama = prompt("Area titik ini (mis. Jig 1, Jig 2, ASSY, TIG & SPINNING):", pt.area || "");
      if (nama === null) return; // batal
      const bersih = String(nama).trim();
      const { data, error } = await supabaseClient.from("repair_points")
        .update({ area: bersih || null }).eq("id", pointId).select().single();
      if (error) { this.flash("Gagal simpan Area: " + error.message, true); return; }
      this.repairPoints = this.repairPoints.map((p) => (p.id === data.id ? data : p));
      this.flash(bersih ? "Area titik: " + bersih + " ✓" : "Area titik dikosongkan ✓");
    },

    logout,
  };
}

// =========================================================
// Indikator scroll horizontal custom untuk .table-wrap.
// Browser di HP (Chrome/Safari mobile) nyembunyiin scrollbar bawaan
// kecuali lagi disentuh, jadi orang nggak sadar tabel itu bisa digeser
// ke samping. Bar biru ini digambar manual & selalu keliatan kalau
// tabelnya memang lebih lebar dari layar.
// =========================================================
(function initTableScrollIndicators() {
  function ensureIndicator(wrap) {
    let ind = wrap._scrollIndicatorEl;
    if (ind) return ind;
    ind = document.createElement("div");
    ind.className = "table-scroll-indicator";
    const thumb = document.createElement("div");
    thumb.className = "table-scroll-indicator-thumb";
    ind.appendChild(thumb);
    wrap.insertAdjacentElement("afterend", ind);
    wrap._scrollIndicatorEl = ind;
    wrap.addEventListener("scroll", () => updateIndicator(wrap), { passive: true });

    // ---- Bar indikator bisa DITEKAN & DIGESER langsung (kayak scrollbar asli) ----
    let dragging = false, startX = 0, startScrollLeft = 0;
    const onDown = (e) => {
      dragging = true;
      startX = e.clientX;
      startScrollLeft = wrap.scrollLeft;
      ind.setPointerCapture && ind.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!dragging) return;
      const { scrollWidth, clientWidth } = wrap;
      const maxScroll = scrollWidth - clientWidth;
      const trackWidth = ind.clientWidth || 1;
      const deltaScroll = ((e.clientX - startX) / trackWidth) * scrollWidth;
      wrap.scrollLeft = Math.max(0, Math.min(maxScroll, startScrollLeft + deltaScroll));
    };
    const onUp = () => { dragging = false; };
    ind.addEventListener("pointerdown", onDown);
    ind.addEventListener("pointermove", onMove);
    ind.addEventListener("pointerup", onUp);
    ind.addEventListener("pointercancel", onUp);
    thumb.style.touchAction = "none";
    ind.style.touchAction = "none";
    ind.style.cursor = "grab";

    // ---- Tabel-nya sendiri juga bisa "tekan-tahan-geser" pakai mouse
    // (touch/jari di HP sudah otomatis bisa geser bawaan browser, ini
    // khusus buat mouse/trackpad di desktop / device emulator). ----
    let dragWrap = false, wrapStartX = 0, wrapStartScroll = 0;
    wrap.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse") return; // biarkan touch pakai swipe bawaan
      dragWrap = true;
      wrapStartX = e.clientX;
      wrapStartScroll = wrap.scrollLeft;
      wrap.style.cursor = "grabbing";
    });
    wrap.addEventListener("pointermove", (e) => {
      if (!dragWrap) return;
      wrap.scrollLeft = wrapStartScroll - (e.clientX - wrapStartX);
    });
    const stopWrapDrag = () => { dragWrap = false; wrap.style.cursor = ""; };
    wrap.addEventListener("pointerup", stopWrapDrag);
    wrap.addEventListener("pointerleave", stopWrapDrag);
    wrap.style.cursor = "grab";

    return ind;
  }
  function updateIndicator(wrap) {
    const ind = ensureIndicator(wrap);
    const thumb = ind.firstElementChild;
    const { scrollWidth, clientWidth, scrollLeft } = wrap;
    if (clientWidth === 0 || scrollWidth <= clientWidth + 2) {
      ind.style.display = "none";
      return;
    }
    ind.style.display = "block";
    const thumbPct = Math.max((clientWidth / scrollWidth) * 100, 8);
    const maxScroll = scrollWidth - clientWidth;
    const scrollPct = maxScroll > 0 ? scrollLeft / maxScroll : 0;
    thumb.style.width = thumbPct + "%";
    thumb.style.marginLeft = scrollPct * (100 - thumbPct) + "%";
  }
  function scanAll() {
    if (document.hidden) return;   // tab tidak terlihat -> tidak perlu menghitung ulang tata letak
    document.querySelectorAll(".table-wrap").forEach(updateIndicator);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanAll);
  } else {
    scanAll();
  }
  // Tabel yang sedang tersembunyi (tab lain / data belum dimuat) punya
  // clientWidth 0 saat pertama dicek, jadi kita cek ulang berkala biar
  // begitu kelihatan / datanya berubah, indikatornya otomatis muncul.
  // Cukup tiap 2 detik: perubahan ukuran sudah ditangkap 'resize' dan 'scroll'. Dulu tiap 0,5 detik,
  // yang memaksa tablet menghitung ulang tata letak terus-menerus.
  setInterval(scanAll, 2000);
  document.addEventListener("visibilitychange", scanAll);
  window.addEventListener("resize", scanAll);
})();
