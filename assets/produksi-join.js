// =========================================================
// SATU SUMBER ATURAN untuk 3 hal yang dulu jawabannya beda-beda
// di tiap halaman:
//
//   1. NG Inline nempel ke baris produksi yang mana?
//   2. Downtime sebuah baris produksi berapa menit?
//   3. Repair sebuah baris produksi berapa pcs?
//
// File ini dimuat SEBELUM assets/machine-page.js (halaman tiap line)
// dan juga oleh data-mentah.html, supaya halaman Performance, Riwayat
// Produksi, Data Mentah (Produksi & Nippo), dan file Excel hasil export
// SELALU memberi angka yang sama. Dulu tiap tempat punya caranya
// sendiri-sendiri, jadi satu perbaikan tidak pernah ikut ke tempat lain.
//
// Pasangan SQL-nya: migration_ng_hari_produksi.sql
// (fungsi public.ng_waktu_kejadian & public.ng_hari_produksi).
// =========================================================

// Penanda versi. Dipakai halaman untuk menampilkan "build" yang sedang
// jalan, supaya kalau ada angka yang terasa aneh kita bisa langsung tahu
// file-nya sudah ter-update atau belum -- tanpa perlu buka DevTools.
const PRODUKSI_JOIN_VERSI = "v83";
if (typeof window !== "undefined") window.PRODUKSI_JOIN_VERSI = PRODUKSI_JOIN_VERSI;

// ---------- dasar ----------
function pjLocalDateStr(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Hari produksi mulai jam 07:00 WIB. Jadi "hari produksi" sebuah titik
// waktu = tanggal dari (waktu - 7 jam). Dipakai untuk NG maupun baris
// produksi, supaya shift 2 yang lewat tengah malam tetap dianggap satu
// hari dengan shift yang melahirkannya.
function pjHariProduksiDariWaktu(waktu) {
  const d = waktu instanceof Date ? waktu : new Date(waktu);
  if (!d || Number.isNaN(d.getTime())) return null;
  return pjLocalDateStr(new Date(d.getTime() - 7 * 60 * 60 * 1000));
}

// ---------- NG Inline ----------

// Titik waktu kejadian sebuah baris NG Inline:
//   waktu_kejadian -> kalau kosong: tanggal + jam -> kalau jam juga
//   kosong (data lama): tanggal jam 12:00, supaya hari produksinya sama
//   persis dengan perilaku lama yang cuma memakai kolom tanggal
//   (data lama TIDAK ikut bergeser hari).
// Kembar dengan fungsi SQL public.ng_waktu_kejadian().
function ngWaktuKejadian(n) {
  if (!n) return null;
  if (n.waktu_kejadian) {
    const d = new Date(n.waktu_kejadian);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (!n.tanggal) return null;
  const jam = String(n.jam || "12:00").slice(0, 5); // kolom `time` bisa balik 'HH:MM:SS'
  const d = new Date(`${n.tanggal}T${jam}:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Hari produksi sebuah baris NG Inline ('YYYY-MM-DD').
// Kembar dengan fungsi SQL public.ng_hari_produksi().
function ngHariProduksi(n) {
  const w = ngWaktuKejadian(n);
  if (!w) return n && n.tanggal ? String(n.tanggal) : null;
  return pjHariProduksiDariWaktu(w);
}

// Tempelkan baris-baris NG Inline ke baris produksi, bertingkat:
//   1) production_log_id -- dipakai HANYA kalau menunjuk ke baris yang
//      memang ada di daftar `rows` (link bisa menunjuk ke hari lain).
//   2) jam kejadian jatuh di dalam jendela waktu salah satu baris.
//   3) part number yang sama, DAN baris itu berada di hari produksi yang
//      sama dengan NG-nya. Syarat "hari produksi sama" ini penting:
//      daftar `rows` bisa berisi ratusan baris lintas banyak hari (tab
//      Riwayat Produksi, Data Mentah), jadi tanpa itu NG bisa nyasar ke
//      hari lain yang kebetulan memakai part number sama.
//      Kalau dalam 1 hari part itu dipakai beberapa baris, NG ditempel
//      ke baris dengan Qty terbesar (run utamanya).
// Balikan: { byRow: {idBarisProduksi: qty}, takTerpasang: qty }
function cocokkanNgKeBarisProduksi(ngRows, rows) {
  const byRow = {};
  let takTerpasang = 0;
  const daftar = rows || [];
  const idSet = new Set(daftar.map((r) => r.id));
  const normPart = (v) => String(v || "").trim().toUpperCase();

  (ngRows || []).forEach((n) => {
    const qty = Number(n.qty) || 0;
    if (!qty) return;

    if (n.production_log_id && idSet.has(n.production_log_id)) {
      byRow[n.production_log_id] = (byRow[n.production_log_id] || 0) + qty;
      return;
    }

    const w = ngWaktuKejadian(n);
    if (w) {
      const t = w.getTime();
      const row = daftar.find((r) => {
        if (n.mesin && r.mesin && n.mesin !== r.mesin) return false;
        const mulai = new Date(r.waktu_awal).getTime();
        const selesai = new Date(r.waktu_akhir).getTime();
        return t >= mulai && t < selesai;
      });
      if (row) { byRow[row.id] = (byRow[row.id] || 0) + qty; return; }
    }

    const part = normPart(n.part_number);
    const hariNg = ngHariProduksi(n);
    if (part && hariNg) {
      const kandidat = daftar.filter((r) => {
        if (n.mesin && r.mesin && n.mesin !== r.mesin) return false;
        if (normPart(r.part_number) !== part) return false;
        return pjHariProduksiDariWaktu(r.waktu_awal) === hariNg;
      });
      if (kandidat.length) {
        const row = kandidat.reduce((a, b) => ((Number(b.qty) || 0) > (Number(a.qty) || 0) ? b : a));
        byRow[row.id] = (byRow[row.id] || 0) + qty;
        return;
      }
    }

    takTerpasang += qty;
  });

  return { byRow, takTerpasang };
}

// Ambil baris NG Inline untuk rentang HARI PRODUKSI tertentu.
//
// Catatan penting soal cara ambilnya: query-nya menyaring pakai kolom
// `tanggal` saja -- kolom yang PASTI ada sejak schema_ng_inline.sql.
// Kolom jam/waktu_kejadian/production_log_id TIDAK boleh disebut di
// filter maupun di daftar select, karena kalau salah satunya belum ada
// di database, PostgREST menolak SELURUH query dan datanya balik kosong
// TANPA pesan error -- itu yang dulu bikin kolom "NG Inline" selalu 0 di
// banyak halaman sekaligus.
// Makanya: select("*") + rentang tanggal dilebarkan 1 hari di kedua
// ujung (NG jam 01:30 milik hari produksi kemarin, tanggalnya hari ini),
// lalu penyaringan hari produksinya dikerjakan di sini.
//
// `mesin` boleh 1 nama line (string) atau daftar line (array).
async function ambilNgInlineHariProduksi(client, mesin, dariStr, sampaiStr) {
  if (!dariStr || !sampaiStr) return [];
  const geser = (s, hari) => {
    const d = new Date(`${s}T00:00:00`);
    d.setDate(d.getDate() + hari);
    return pjLocalDateStr(d);
  };
  let q = client.from("ng_inline_log").select("*")
    .gte("tanggal", geser(dariStr, -1))
    .lte("tanggal", geser(sampaiStr, 1));
  if (Array.isArray(mesin)) q = q.in("mesin", mesin);
  else if (mesin) q = q.eq("mesin", mesin);
  const res = await q;
  if (res.error) {
    console.error("Gagal memuat NG Inline:", res.error);
    return [];
  }
  return (res.data || []).filter((n) => {
    const h = ngHariProduksi(n);
    return h && h >= dariStr && h <= sampaiStr;
  });
}

// ---------- Downtime ----------

// Downtime per baris produksi DIHITUNG dari tabel downtime_log, BUKAN
// dari kolom production_log.downtime_menit.
//
// Kolom lama itu praktis selalu 0: dia hanya terisi lewat trigger
// sync_production_downtime_menit (schema_welding.sql) yang butuh
// downtime_log.production_log_id. Sejak patch_fix_downtime_validation_trigger.sql,
// downtime di-link ke Input Produksi BARU dulu (production_log_new_id),
// jadi kolom di tabel lama tidak pernah ikut terisi. Akibatnya semua
// laporan yang membacanya menampilkan 0 / "-" walau Rekap Downtime jelas
// ada isinya.
//
// Aturan penempelan: sebuah downtime milik baris produksi yang jendela
// waktunya MEMUAT JAM MULAI downtime itu. Dipakai sama persis di semua
// tempat, termasuk di SQL performance_aggregate, supaya tidak ada
// downtime yang terhitung dua kali di dua baris yang bersebelahan.
// Balikan: { idBarisProduksi: [barisDowntime, ...] }
function cocokkanDowntimeKeBaris(rows, dtRows) {
  const byRow = {};
  (rows || []).forEach((r) => { byRow[r.id] = []; });
  (dtRows || []).forEach((d) => {
    const t = new Date(d.waktu_awal).getTime();
    if (Number.isNaN(t)) return;
    const row = (rows || []).find((r) => {
      if (r.mesin && d.mesin && r.mesin !== d.mesin) return false;
      if (r.stasiun && d.stasiun && r.stasiun !== d.stasiun) return false;
      const mulai = new Date(r.waktu_awal).getTime();
      const selesai = new Date(r.waktu_akhir).getTime();
      return t >= mulai && t < selesai;
    });
    if (row) byRow[row.id].push(d);
  });
  return byRow;
}

// Total menit dari sekumpulan baris downtime_log.
function totalMenitDowntime(list) {
  return (list || []).reduce((sum, d) => {
    const menit = (new Date(d.waktu_akhir).getTime() - new Date(d.waktu_awal).getTime()) / 60000;
    return sum + (menit > 0 ? menit : 0);
  }, 0);
}

// Ambil baris downtime_log yang jam mulainya berada di rentang waktu
// baris-baris produksi yang diberikan. `mesin` boleh string atau array.
async function ambilDowntimeUntukBaris(client, mesin, rows, kolomTambahan) {
  const daftar = (rows || []).filter((r) => r.waktu_awal && r.waktu_akhir);
  if (!daftar.length) return [];
  const mulai = Math.min(...daftar.map((r) => new Date(r.waktu_awal).getTime()));
  const selesai = Math.max(...daftar.map((r) => new Date(r.waktu_akhir).getTime()));
  if (!Number.isFinite(mulai) || !Number.isFinite(selesai)) return [];
  const kolom = "mesin, stasiun, waktu_awal, waktu_akhir" + (kolomTambahan ? ", " + kolomTambahan : "");
  let q = client.from("downtime_log").select(kolom)
    .gte("waktu_awal", new Date(mulai).toISOString())
    .lt("waktu_awal", new Date(selesai).toISOString());
  if (Array.isArray(mesin)) q = q.in("mesin", mesin);
  else if (mesin) q = q.eq("mesin", mesin);
  const res = await q;
  if (res.error) {
    console.error("Gagal memuat downtime:", res.error);
    return [];
  }
  return res.data || [];
}

// ---------- Repair ----------

// Titik waktu kejadian sebuah baris repair_log. Aturannya sama persis
// dengan NG Inline: waktu_kejadian -> tanggal + jam -> (jam kosong)
// tanggal jam 12:00 supaya hari produksinya tidak bergeser.
function repairWaktuKejadian(r) {
  return ngWaktuKejadian(r);
}

// Hari produksi sebuah baris repair_log ('YYYY-MM-DD').
function repairHariProduksi(r) {
  return ngHariProduksi(r);
}

// Tempelkan baris-baris repair_log ke baris produksi.
//
// Aturannya DISAMAKAN dengan Downtime: sebuah repair milik baris produksi
// yang jendela waktunya MEMUAT jam kejadian repair itu. Sengaja tidak
// memakai jalur cadangan "part number sama" seperti NG Inline -- kolom
// Repair di Input Produksi per jam harus menunjuk blok jam yang pasti,
// kalau tidak satu repair bisa terhitung di dua blok yang bersebelahan.
// Balikan: { idBarisProduksi: [barisRepair, ...] }
function cocokkanRepairKeBaris(rows, rpRows) {
  const byRow = {};
  (rows || []).forEach((r) => { byRow[r.id] = []; });
  (rpRows || []).forEach((p) => {
    const w = repairWaktuKejadian(p);
    if (!w) return;
    const t = w.getTime();
    const row = (rows || []).find((r) => {
      if (r.mesin && p.mesin && r.mesin !== p.mesin) return false;
      const mulai = new Date(r.waktu_awal).getTime();
      const selesai = new Date(r.waktu_akhir).getTime();
      return t >= mulai && t < selesai;
    });
    if (row) byRow[row.id].push(p);
  });
  return byRow;
}

// Total PCS dari sekumpulan baris repair_log.
//
// Yang dihitung kolom qty_part (Qty Repair Part = jumlah barang). Kolom
// qty itu Qty Repair POINT (jumlah titik repair di satu barang), jadi
// tidak boleh dijumlahkan sebagai pcs. Data lama yang qty_part-nya masih
// kosong memakai qty seperti sebelumnya, supaya angkanya tidak hilang.
function totalPcsRepair(list) {
  return (list || []).reduce((sum, p) => {
    const v = p.qty_part === null || p.qty_part === undefined || p.qty_part === "" ? p.qty : p.qty_part;
    return sum + (Number(v) || 0);
  }, 0);
}

// Ambil baris repair_log yang jam kejadiannya berada di rentang waktu
// baris-baris produksi yang diberikan. `mesin` boleh string atau array.
//
// Penyaringannya pakai kolom `tanggal` saja -- kolom yang PASTI ada sejak
// schema awal -- dan select("*"), persis alasan yang sama dengan NG
// Inline: kalau kolom qty_part / jam / waktu_kejadian disebut di select
// atau filter padahal belum ada di database, PostgREST menolak SELURUH
// query dan datanya balik kosong TANPA pesan error. Rentang tanggalnya
// dilebarkan 1 hari di kedua ujung (repair jam 01:30 milik hari produksi
// kemarin, tanggalnya hari ini), lalu dipangkas lagi di sini.
async function ambilRepairUntukBaris(client, mesin, rows) {
  const daftar = (rows || []).filter((r) => r.waktu_awal && r.waktu_akhir);
  if (!daftar.length) return [];
  const mulai = Math.min(...daftar.map((r) => new Date(r.waktu_awal).getTime()));
  const selesai = Math.max(...daftar.map((r) => new Date(r.waktu_akhir).getTime()));
  if (!Number.isFinite(mulai) || !Number.isFinite(selesai)) return [];
  const geser = (ms, hari) => pjLocalDateStr(new Date(ms + hari * 24 * 60 * 60 * 1000));
  let q = client.from("repair_log").select("*")
    .gte("tanggal", geser(mulai, -1))
    .lte("tanggal", geser(selesai, 1));
  if (Array.isArray(mesin)) q = q.in("mesin", mesin);
  else if (mesin) q = q.eq("mesin", mesin);
  const res = await q;
  if (res.error) {
    console.error("Gagal memuat Repair:", res.error);
    return [];
  }
  return (res.data || []).filter((p) => {
    const w = repairWaktuKejadian(p);
    if (!w) return false;
    const t = w.getTime();
    return t >= mulai && t < selesai;
  });
}


// ---------- Jadwal blok jam & break resmi ----------

// Blok jam Dekidaka. INI SATU-SATUNYA salinannya: assets/machine-page.js
// memakai tabel ini juga lewat `const DKD_TIME_TABLE = JADWAL_BLOK_JAM`,
// jadi jadwal di halaman line dan di Data Mentah tidak mungkin beda.
// (assets/dashboard-line.js masih punya salinan sendiri bernama BLOK --
// bentuknya lain dan dipakai untuk label grafik, belum disatukan.)
//
// PLANNED STOP 30 menit per shift (tidak dihitung jam kerja), dibagi dua:
//   - 15 menit di awal  : 07:00-07:15 (karena itu blok 1 mulai 07:15)
//   - 15 menit di akhir blok 8 : Senin-Kamis 15:45-16:00, Jumat 16:15-16:30,
//     Shift 2 04:15-04:30.
// Karena blok 8 berhenti sebelum planned stop, jeda sesudah blok 8 berisi
// planned stop + break (Senin-Kamis 15:45-16:15 = 15' planned stop + 15'
// break 16:00-16:15). Jam break-nya sendiri tidak berubah.
const JADWAL_BLOK_JAM = {
  1:  { senKam1: ["07:15", "08:00"], jumat1: ["07:15", "08:00"], shift2: ["19:40", "20:30"] },
  2:  { senKam1: ["08:00", "09:00"], jumat1: ["08:00", "09:00"], shift2: ["20:30", "21:30"] },
  3:  { senKam1: ["09:00", "09:30"], jumat1: ["09:00", "09:30"], shift2: ["21:40", "22:40"] },
  4:  { senKam1: ["09:40", "11:00"], jumat1: ["09:40", "11:00"], shift2: ["22:40", "23:40"] },
  5:  { senKam1: ["11:00", "11:50"], jumat1: ["11:00", "11:30"], shift2: ["00:20", "01:30"] },
  6:  { senKam1: ["12:30", "13:30"], jumat1: ["12:40", "13:30"], shift2: ["01:30", "02:20"] },
  7:  { senKam1: ["13:30", "14:30"], jumat1: ["13:30", "14:30"], shift2: ["02:30", "03:30"] },
  8:  { senKam1: ["14:40", "15:45"], jumat1: ["14:40", "16:15"], shift2: ["03:30", "04:15"] },
  9:  { senKam1: ["16:15", "17:15"], jumat1: ["16:45", "17:15"], shift2: ["05:00", "06:00"] },
  10: { senKam1: ["17:15", "18:15"], jumat1: ["17:15", "18:15"], shift2: ["06:00", "07:00"] },
  11: { senKam1: ["18:30", "19:30"], jumat1: ["18:30", "19:30"], shift2: null },
};

function pjJamKeMenit(t) { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; }

// Jendela break resmi = JEDA ANTAR BLOK pada jadwal di atas. Break memang
// tidak pernah ditulis sebagai jadwal tersendiri; yang ada cuma blok kerja,
// dan sisa waktu di antaranya itulah breaknya.
//
// Shift 1 Senin-Kamis menghasilkan: 09:30-09:40 (10'), 11:50-12:30 (40'),
// 14:30-14:40 (10'), 15:45-16:15 (30' = planned stop 15' + break 15'),
// 18:15-18:30 (15').
function pjJendelaBreak(kunci) {
  const blok = [];
  for (let i = 1; i <= 11; i++) {
    const v = JADWAL_BLOK_JAM[i] && JADWAL_BLOK_JAM[i][kunci];
    if (!v) continue;
    let a = pjJamKeMenit(v[0]), z = pjJamKeMenit(v[1]);
    // Shift 2 menyeberang tengah malam: jam sebelum 19:00 itu hari berikutnya.
    if (kunci === "shift2") { if (a < 19 * 60) a += 1440; if (z <= 19 * 60) z += 1440; }
    blok.push([a, z]);
  }
  blok.sort((p, q) => p[0] - q[0]);
  const jeda = [];
  for (let i = 1; i < blok.length; i++) {
    if (blok[i][0] > blok[i - 1][1]) jeda.push([blok[i - 1][1], blok[i][0]]);
  }
  return jeda;
}

// Berapa menit dari rentang [mulai, selesai] yang jatuh di jadwal break resmi.
//
// Dipakai Nippo Lama: satu baris per jam hampir tidak pernah menyentuh break
// (breaknya justru jadi JEDA antar baris), jadi kolom Break-nya selalu 0.
// Begitu baris-baris itu diringkas jadi satu rentang panjang, breaknya ikut
// tertelan ke dalam -- di sinilah menitnya dihitung.
//
// Aturannya sama persis dengan computeBreakMinutes() di machine-page.js,
// dan tabel jadwalnya memang satu, cuma penentuan shift & hari patokannya
// ditulis mandiri supaya fungsi ini bisa dipakai di halaman yang tidak
// memuat machine-page.js (Data Mentah).
function menitBreakDalamRentang(mulai, selesai) {
  const a = mulai instanceof Date ? mulai : new Date(mulai);
  const z = selesai instanceof Date ? selesai : new Date(selesai);
  if (Number.isNaN(a.getTime()) || Number.isNaN(z.getTime()) || z <= a) return 0;

  const jam = a.getHours(), men = a.getMinutes();
  const shift1 = jam >= 7 && (jam < 19 || (jam === 19 && men < 30));
  // Patokan tanggal = hari produksi. Shift 2 yang mulai dini hari (00:20,
  // 01:30, ...) masih milik hari sebelumnya, jadi patokannya mundur sehari.
  const patok = new Date(a.getTime() - (!shift1 && jam < 7 ? 24 * 3600 * 1000 : 0));
  patok.setHours(0, 0, 0, 0);
  const kunci = shift1 ? (patok.getDay() === 5 ? "jumat1" : "senKam1") : "shift2";

  let total = 0;
  for (const [m1, m2] of pjJendelaBreak(kunci)) {
    // setMinutes menerima angka lebih dari 59, jadi 1460 = besok 00:20.
    const w1 = new Date(patok); w1.setMinutes(m1);
    const w2 = new Date(patok); w2.setMinutes(m2);
    const os = Math.max(w1.getTime(), a.getTime());
    const oe = Math.min(w2.getTime(), z.getTime());
    if (oe > os) total += (oe - os) / 60000;
  }
  return Math.round(total);
}
