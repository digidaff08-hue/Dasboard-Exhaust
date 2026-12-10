// =====================================================================
// SATU SUMBER ATURAN SISA CUTI TAHUNAN
// PT Futaba Industrial Indonesia — Dashboard Exhaust
//
// Dipakai BERDUA oleh data-karyawan.html (tab Jatah Cuti Tahunan) dan
// input-attendance.html (kartu Sisa Cuti). Sebelum berkas ini ada, dua
// halaman itu menghitung dengan cara yang berbeda dan hasilnya memang
// beda -- TEGUH SANTOSO pernah tertulis sisa 10 di satu halaman dan
// sisa 4 di halaman lain pada hari yang sama.
//
// ── ATURANNYA ────────────────────────────────────────────────────────
//   jatah    = jumlah cuti_jatah SEMUA periode yang SUDAH BERJALAN
//   terpakai = semua Cuti Tahunan sejak 1 April periode pertama
//              sampai akhir periode yang sedang berjalan
//   sisa     = jatah - terpakai
//
// Periodenya tahun fiskal: 1 April sampai 31 Maret. Jadi "26-27" berarti
// 1 Apr 2026 - 31 Mar 2027, dan cuti tanggal 8 Januari 2027 itu MASIH
// periode 26-27, bukan periode baru.
//
// ── KENAPA "YANG SUDAH BERJALAN" ─────────────────────────────────────
// Rumus lama di data-karyawan.html menjumlahkan KEEMPAT kolom jatah,
// termasuk periode yang belum tiba. Hari ini hasilnya kebetulan benar
// karena kolom periode depan masih kosong. Tapi begitu jatah 27-28
// diisi -- misalnya waktu kartunya turun lebih awal -- sisa cuti semua
// orang melonjak di tengah periode 26-27, seolah mereka mendapat jatah
// tahun depan lebih cepat. Pembatasan ini yang mencegahnya.
//
// ── KENAPA TIDAK ADA ANGKA BAWAAN ────────────────────────────────────
// Rumus lama di input-attendance.html memakai 12 hari kalau karyawan
// belum punya baris di cuti_jatah. Itu angka karangan: ada 25 orang
// yang jatahnya memang belum pernah diisi, dan mereka tampil seolah
// punya 12 hari. Sekarang `adaJatah` bernilai false untuk mereka, dan
// halaman menampilkan "jatah belum diatur" -- bukan angka palsu.
// =====================================================================

const CUTI_JATAH_VERSI = "v1";

// Daftar periode. HARUS sama dengan CT_PERIODE di data-karyawan.html.
// `key` = tahun awal periode, dan itu juga nilai kolom cuti_jatah.tahun.
const CUTI_PERIODE = [
  { key: 2025, label: "25-26" },
  { key: 2026, label: "26-27" },
  { key: 2027, label: "27-28" },
  { key: 2028, label: "28-29" },
];

// Tanggal lokal 'YYYY-MM-DD'. Sengaja tidak lewat toISOString(), yang
// memakai UTC dan bisa menggeser tanggal satu hari di zona WIB.
function cutiTglStr(d) {
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function cutiPeriodeMulai(key)   { return key + "-04-01"; }
function cutiPeriodeSelesai(key) { return (key + 1) + "-03-31"; }

// Periode yang sedang berjalan pada tanggal `pada`. Balikan: objek dari
// CUTI_PERIODE, atau null kalau tanggalnya di luar semua periode.
function cutiPeriodeAktif(pada) {
  const t = cutiTglStr(pada || new Date());
  for (const p of CUTI_PERIODE) {
    if (t >= cutiPeriodeMulai(p.key) && t <= cutiPeriodeSelesai(p.key)) return p;
  }
  return null;
}

// Periode yang tanggal mulainya SUDAH lewat pada tanggal `pada`.
// Inilah yang boleh ikut dijumlahkan jatahnya.
function cutiPeriodeBerjalan(pada) {
  const t = cutiTglStr(pada || new Date());
  return CUTI_PERIODE.filter((p) => cutiPeriodeMulai(p.key) <= t);
}

// Rentang tanggal cuti yang dihitung: dari awal periode pertama sampai
// akhir periode yang sedang berjalan. { dari, sampai } atau null kalau
// belum ada periode yang mulai.
function cutiRentang(pada) {
  const jalan = cutiPeriodeBerjalan(pada);
  if (!jalan.length) return null;
  return {
    dari: cutiPeriodeMulai(jalan[0].key),
    sampai: cutiPeriodeSelesai(jalan[jalan.length - 1].key),
  };
}

// Rentang tanggal untuk MENGAMBIL data dari database. Sengaja selebar
// seluruh daftar periode, bukan cuma yang sudah berjalan -- supaya
// angkanya tidak perlu diambil ulang tiap ganti hari, dan penyaringan
// yang sebenarnya tetap dikerjakan hitungSisaCuti().
function cutiRentangAmbil() {
  return {
    dari: cutiPeriodeMulai(CUTI_PERIODE[0].key),
    sampai: cutiPeriodeSelesai(CUTI_PERIODE[CUTI_PERIODE.length - 1].key),
  };
}

// Hanya Cuti Tahunan yang memotong jatah. Cuti Khusus, Izin, dan Sakit
// tidak. Data lama bisa punya jenis_cuti lain (Besar / Melahirkan /
// Lainnya) -- itu juga tidak memotong.
function cutiMemotongJatah(r) {
  return r && r.jenis_cuti === "Cuti Tahunan";
}

/**
 * Hitung sisa cuti semua orang sekaligus.
 *
 * @param jatahRows  baris cuti_jatah      : { nik, tahun, jatah }
 * @param cutiRows   baris attendance_leave: { nik, jenis_cuti, jumlah_hari, tanggal }
 *                   (sudah disaring jenis = 'cuti' di pemanggil)
 * @param pada       tanggal acuan, default hari ini
 * @returns { [nik]: { jatah, terpakai, sisa, adaJatah, periode } }
 *          adaJatah = false berarti jatahnya BELUM PERNAH DIATUR, dan
 *          angka jatah/sisa-nya jangan ditampilkan sebagai angka.
 */
function hitungSisaCuti(jatahRows, cutiRows, pada) {
  const jalan = cutiPeriodeBerjalan(pada);
  const kunciJalan = {};
  jalan.forEach((p) => { kunciJalan[p.key] = true; });
  const rentang = cutiRentang(pada);

  const hasil = {};
  const ambil = (nik) => {
    if (!hasil[nik]) {
      hasil[nik] = { jatah: 0, terpakai: 0, sisa: 0, adaJatah: false,
                     periode: jalan.map((p) => p.label) };
    }
    return hasil[nik];
  };

  (jatahRows || []).forEach((r) => {
    if (!kunciJalan[Number(r.tahun)]) return;      // periode belum tiba
    const b = ambil(r.nik);
    b.jatah += Number(r.jatah) || 0;
    b.adaJatah = true;
  });

  if (rentang) {
    (cutiRows || []).forEach((r) => {
      if (!cutiMemotongJatah(r)) return;
      const t = String(r.tanggal || "").slice(0, 10);
      if (t < rentang.dari || t > rentang.sampai) return;
      ambil(r.nik).terpakai += Number(r.jumlah_hari == null ? 1 : r.jumlah_hari) || 0;
    });
  }

  Object.keys(hasil).forEach((nik) => {
    hasil[nik].sisa = hasil[nik].jatah - hasil[nik].terpakai;
  });
  return hasil;
}

// Baris kosong untuk karyawan yang sama sekali tidak punya data.
function sisaCutiKosong(pada) {
  return { jatah: 0, terpakai: 0, sisa: 0, adaJatah: false,
           periode: cutiPeriodeBerjalan(pada).map((p) => p.label) };
}
