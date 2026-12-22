/* ═══════════════════════════════════════════════════════════════════
 * Aturan stok welding exhaust — SATU sumber untuk dua tempat
 *
 *   perencanaan-produksi.html    tabel DATA IN & OUT
 *   assets/dashboard-exhaust.js  grafik CONTROL STOCK WELDING EXHAUST
 *
 * Dua-duanya menampilkan angka yang sama. Kalau rumusnya ditulis dua
 * kali, suatu hari yang satu diperbaiki dan yang lain tidak, lalu tabel
 * dan grafik berselisih tanpa ada yang tahu sebabnya. Karena itu rumus
 * balance, batas hari, dan cara mengambil lapis harian tinggal di sini
 * saja.
 * ═══════════════════════════════════════════════════════════════════ */

/** Hari produksi tanggal d dimulai pukul 07:00. Sebelum jamnya tiba,
 *  hari itu belum berjalan — kosong di situ berarti "belum", bukan "nol". */
function sbHariSudahJalan(tahun, bulan, d) {
  return Date.now() >= new Date(tahun, bulan - 1, d, 7, 0, 0).getTime();
}

/** Hari terakhir yang sudah berjalan di bulan itu: 0 untuk bulan yang
 *  belum datang, tanggal hari ini untuk bulan berjalan, dan hari terakhir
 *  bulan itu untuk bulan yang sudah lewat. */
function sbHariTerakhirBerjalan(tahun, bulan) {
  const jumlahHari = new Date(tahun, bulan, 0).getDate();
  for (let d = jumlahHari; d >= 1; d--) {
    if (sbHariSudahJalan(tahun, bulan, d)) return d;
  }
  return 0;
}

/**
 * Balance = stok berjalan, bergulir hari ke hari.
 *
 *   Balance(1) = END STOCK + IN(1) - OUT Lokal(1) - OUT Export(1)
 *   Balance(d) = Balance(d-1) + IN(d) - OUT Lokal(d) - OUT Export(d)
 *
 * END STOCK dianggap posisi stok SEBELUM tanggal 1 (sisa akhir bulan
 * lalu). Kalau suatu saat ternyata maksudnya target akhir bulan ini,
 * yang diubah cukup fungsi ini — bukan dua halaman.
 *
 * @param {*} endStock  nilai END STOCK apa adanya dari database
 * @param {object} lapis  { in_produksi:{d:qty}, out_lokal:{...}, out_export:{...} }
 * @returns {object|null} { d: nilai } atau null kalau tidak punya dasar hitung
 */
function sbHitungBalance(endStock, lapis, tahun, bulan) {
  // Kosongnya diperiksa SEBELUM Number(): Number(null) dan Number("")
  // dua-duanya 0, dan Number.isFinite(0) itu true. Tanpa pemeriksaan ini
  // part yang END STOCK-nya belum diisi tetap dapat balance, dihitung
  // dari nol, dan kelihatan seperti angka sah.
  if (endStock === null || endStock === undefined || String(endStock).trim() === "") return null;
  const awal = Number(endStock);
  if (!Number.isFinite(awal)) return null;

  const isi = lapis || {};
  // Sampai hari yang sudah berjalan, dan diperpanjang kalau ada
  // PERGERAKAN di hari sesudahnya (rencana kirim yang sudah diisi).
  //
  // Angka NOL tidak memperpanjang. Sheet mengisi 0 sampai tanggal 31
  // untuk hari tanpa kiriman, dan kalau 0 dianggap data, garis balance
  // tertarik mendatar sampai akhir bulan padahal belum ada apa-apa di
  // sana. Yang memperpanjang cuma angka yang benar-benar bergerak.
  let batas = sbHariTerakhirBerjalan(tahun, bulan);
  for (const nama of ["in_produksi", "out_lokal", "out_export"]) {
    const l = isi[nama];
    if (!l) continue;
    for (const k of Object.keys(l)) {
      const n = Number(l[k]);
      if (Number.isFinite(n) && n !== 0) batas = Math.max(batas, Number(k));
    }
  }
  if (!batas) return null;

  const ambil = (nama, d) => {
    const v = isi[nama] ? isi[nama][d] : undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const hasil = {};
  let jalan = awal;
  for (let d = 1; d <= batas; d++) {
    jalan += ambil("in_produksi", d) - ambil("out_lokal", d) - ambil("out_export", d);
    hasil[d] = jalan;
  }
  return hasil;
}

/**
 * Nilai sel IN ( Produksi ) untuk satu hari.
 *
 * Tidak ada baris produksi pada hari yang SUDAH berjalan memang berarti
 * nol — mesin tidak jalan. Tapi pada hari yang belum tiba, kosong
 * berarti "belum", bukan "nol": menulis 0 di tanggal 20 saat hari ini
 * tanggal 12 sama dengan mengarang.
 *
 * Dipakai bersama oleh tabel DATA IN & OUT dan Control Delivery.
 *
 * @returns {number|null} null berarti sel dibiarkan kosong
 */
function sbNilaiIn(nilai, tahun, bulan, d) {
  const n = Number(nilai);
  if (nilai !== null && nilai !== undefined && nilai !== "" && Number.isFinite(n)) return n;
  return sbHariSudahJalan(tahun, bulan, d) ? 0 : null;
}

/**
 * Ambil lapis harian dari forecast_part_harian.
 *
 * PostgREST memotong hasil di 1.000 baris TANPA pesan apa pun. 19 part x
 * 6 lapis x 31 hari sudah 3.534 sel, jadi tanpa paging dua pertiga
 * datanya hilang diam-diam. Ini pernah terjadi sungguhan.
 *
 * @returns {{data: object|null, error: *}} data = { fiid: { jenis: { d: qty } } }
 */
async function sbAmbilHarian(client, daftarJenis, mulai, sampai) {
  const UKURAN = 1000, BATAS = 60;
  const hasil = {};
  for (let putaran = 0; putaran < BATAS; putaran++) {
    const dari = putaran * UKURAN;
    const { data, error } = await client
      .from("forecast_part_harian")
      .select("fiid,tanggal,jenis,qty")
      .in("jenis", daftarJenis)
      .gte("tanggal", mulai).lte("tanggal", sampai)
      .order("fiid", { ascending: true })
      .order("tanggal", { ascending: true })
      .order("jenis", { ascending: true })
      .range(dari, dari + UKURAN - 1);
    if (error) return { data: null, error };
    const potongan = data || [];
    for (const r of potongan) {
      const d = Number(String(r.tanggal).slice(8, 10));
      if (!d) continue;
      const part = hasil[r.fiid] || (hasil[r.fiid] = {});
      (part[r.jenis] || (part[r.jenis] = {}))[d] = r.qty;
    }
    if (potongan.length < UKURAN) break;
  }
  return { data: hasil, error: null };
}

/**
 * Ambil rencana kirim dari tabel delivery_plan (tab Sheet1 di
 * spreadsheet). Kuncinya kolom `uniq`, yang isinya FIID.
 *
 * @returns {{data: object|null, error: *}} data = { fiid: { d: qty } }
 */
async function sbAmbilDeliveryPlan(client, daftarFiid, mulai, sampai) {
  const UKURAN = 1000, BATAS = 60;
  const hasil = {};
  for (let putaran = 0; putaran < BATAS; putaran++) {
    const dari = putaran * UKURAN;
    let q = client.from("delivery_plan")
      .select("uniq,tanggal,qty")
      .gte("tanggal", mulai).lte("tanggal", sampai)
      .order("uniq", { ascending: true })
      .order("tanggal", { ascending: true })
      .range(dari, dari + UKURAN - 1);
    if (daftarFiid && daftarFiid.length) q = q.in("uniq", daftarFiid);
    const { data, error } = await q;
    if (error) return { data: null, error };
    const potongan = data || [];
    for (const r of potongan) {
      const d = Number(String(r.tanggal).slice(8, 10));
      if (!d) continue;
      (hasil[r.uniq] || (hasil[r.uniq] = {}))[d] = r.qty;
    }
    if (potongan.length < UKURAN) break;
  }
  return { data: hasil, error: null };
}

/**
 * Ambil IN ( Produksi ) dari production_log, dikelompokkan per part
 * number per hari produksi.
 *
 * Hari produksi dimulai 07:00, jadi shift 2 yang jalan sampai lewat
 * tengah malam tetap terhitung di hari yang melahirkannya. Aturannya
 * diambil dari assets/produksi-join.js supaya sama dengan halaman line
 * dan Data Mentah.
 *
 * @returns {{data: object|null, error: *}} data = { part_number: { d: qty } }
 */
// Jumlah produksi nyata per part per hari, dari production_log.
//
// INI SATU-SATUNYA sumber angka produksi: subs TOTAL PRODUKSI memakainya
// langsung, dan IN ( Produksi ) di DATA IN & OUT (juga ACT PROD di
// Control Delivery dan Plan Produksi) mengambil dari sini juga -- jadi
// angkanya pasti sama dengan Total Produksi.
//
// Aturan (sama dengan Total Produksi di Data Mentah):
//   - hanya line E-02 .. E-07 (atau `lines` bila diberikan)
//   - hari produksi mulai 07:00 WIB
//   - kode part 2 karakter atau kurang diabaikan
//
// KOREKSI MANUAL (tabel total_produksi_manual): angka yang diketik di
// subs TOTAL PRODUKSI menggantikan jumlah dari data aplikasi pada
// part + tanggal itu. production_log tidak diubah. Koreksi hanya dipakai
// bila semua line diminta (lines kosong): angka satu line saja tidak
// boleh ditimpa angka gabungan semua line.
//
// Hasil: { data: {pn:{tgl:qty}} (sudah dikoreksi), asli: {...} (sebelum
// dikoreksi), manual: {pn:{tgl:qty}}, manualError: pesan | null, error }
const SB_LINES_PRODUKSI = ["E-02", "E-03", "E-04", "E-05", "E-06", "E-07"];
async function sbAmbilProduksi(client, tahun, bulan, lines) {
  if (typeof pjHariProduksiDariWaktu !== "function") {
    return { data: null, error: { message: "assets/produksi-join.js belum ter-update." } };
  }
  const daftarLine = lines && lines.length ? lines : SB_LINES_PRODUKSI;
  const awal  = new Date(tahun, bulan - 1, 1, 7, 0, 0).toISOString();
  const akhir = new Date(tahun, bulan,     1, 7, 0, 0).toISOString();
  const UKURAN = 1000, BATAS = 200;
  const hasil = {};
  for (let putaran = 0; putaran < BATAS; putaran++) {
    const dari = putaran * UKURAN;
    const { data, error } = await client
      .from("production_log")
      .select("part_number,qty,waktu_awal")
      .in("mesin", daftarLine)
      .gte("waktu_awal", awal).lt("waktu_awal", akhir)
      .order("waktu_awal", { ascending: true })
      .order("id", { ascending: true })        // urutan stabil antar halaman
      .range(dari, dari + UKURAN - 1);
    if (error) return { data: null, error };
    const potongan = data || [];
    for (const r of potongan) {
      const pn = String(r.part_number || "").trim();
      if (pn.length <= 2) continue;            // kosong / kode pendek
      const q = Number(r.qty);
      if (!Number.isFinite(q) || q === 0) continue;
      const hari = pjHariProduksiDariWaktu(r.waktu_awal);
      if (!hari) continue;
      const d = Number(hari.slice(8, 10));
      (hasil[pn] || (hasil[pn] = {}))[d] = (hasil[pn][d] || 0) + q;
    }
    if (potongan.length < UKURAN) break;
  }
  // ---- koreksi manual ----
  const asli = JSON.parse(JSON.stringify(hasil));
  const manual = {};
  let manualError = null;
  if (!(lines && lines.length)) {
    const mulai = tahun + "-" + String(bulan).padStart(2, "0") + "-01";
    const sampai = new Date(tahun, bulan, 0);
    const akhirTgl = tahun + "-" + String(bulan).padStart(2, "0") + "-" + String(sampai.getDate()).padStart(2, "0");
    for (let putaran = 0; putaran < BATAS; putaran++) {
      const dari = putaran * UKURAN;
      const { data, error } = await client
        .from("total_produksi_manual")
        .select("part_number,tanggal,qty")
        .gte("tanggal", mulai).lte("tanggal", akhirTgl)
        .order("part_number", { ascending: true }).order("tanggal", { ascending: true })
        .range(dari, dari + UKURAN - 1);
      if (error) { manualError = error.message; break; }   // tabel belum dibuat -> angka asli saja
      const potongan = data || [];
      for (const r of potongan) {
        const pn = String(r.part_number || "").trim();
        const q = Number(r.qty);
        if (!pn || !Number.isFinite(q)) continue;
        const d = Number(String(r.tanggal).slice(8, 10));
        (manual[pn] || (manual[pn] = {}))[d] = q;
        (hasil[pn] || (hasil[pn] = {}))[d] = q;
      }
      if (potongan.length < UKURAN) break;
    }
    if (manualError) for (const pn of Object.keys(manual)) delete manual[pn];
  }
  return { data: hasil, asli, manual, manualError, error: null };
}

// ═══════════ MODE SIMULASI (IN ( Produksi )) ═══════════
// Angka simulasi disimpan di database (tabel plan_simulasi_status / plan_simulasi_in)
// supaya semua komputer melihat hal yang sama. Data asli di production_log tidak
// pernah diubah. Keluar dari mode simulasi menghapus semua angka simulasi.

/** Tanggal hari produksi sekarang ("YYYY-MM-DD"). Hari produksi mulai 07:00,
 *  jadi pukul 03:00 masih termasuk hari kemarin. */
function sbTanggalProduksiKini() {
  const x = new Date(Date.now() - 7 * 3600 * 1000);
  return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0");
}

/** Hari yang boleh diubah saat simulasi: hari produksi ini dan sesudahnya. */
function sbHariBolehSimulasi(tahun, bulan, d) {
  const tgl = tahun + "-" + String(bulan).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  return tgl >= sbTanggalProduksiKini();
}

/** Status ringan (untuk pemeriksaan berkala): { aktif, versi, error }. */
async function sbStatusSimulasi(client) {
  const { data, error } = await client.from("plan_simulasi_status").select("versi").eq("id", 1).maybeSingle();
  if (error) return { aktif: false, versi: 0, error };
  return { aktif: !!data, versi: data ? Number(data.versi) || 0 : 0, error: null };
}

/**
 * Ambil status + angka simulasi untuk satu bulan.
 * @returns {{aktif:boolean, oleh:string, sejak:string|null, versi:number,
 *            nilai:object, error:*}}  nilai = { fiid: { d: qty } }
 *  Tabel belum dibuat -> aktif false (aplikasi jalan seperti biasa).
 */
async function sbAmbilSimulasi(client, tahun, bulan) {
  const kosong = { aktif: false, oleh: "", sejak: null, versi: 0, nilai: {}, error: null };
  const st = await client.from("plan_simulasi_status").select("oleh_nama,sejak,versi").eq("id", 1).maybeSingle();
  if (st.error) return { ...kosong, error: st.error };
  if (!st.data) return kosong;
  const mulai = tahun + "-" + String(bulan).padStart(2, "0") + "-01";
  const akhir = tahun + "-" + String(bulan).padStart(2, "0") + "-" + String(new Date(tahun, bulan, 0).getDate()).padStart(2, "0");
  const UKURAN = 1000, BATAS = 60, nilai = {};
  for (let putaran = 0; putaran < BATAS; putaran++) {
    const dari = putaran * UKURAN;
    const { data, error } = await client.from("plan_simulasi_in")
      .select("fiid,tanggal,qty")
      .gte("tanggal", mulai).lte("tanggal", akhir)
      .order("fiid", { ascending: true }).order("tanggal", { ascending: true })
      .range(dari, dari + UKURAN - 1);
    if (error) return { ...kosong, error };
    const potongan = data || [];
    for (const r of potongan) {
      const d = Number(String(r.tanggal).slice(8, 10));
      if (!d) continue;
      (nilai[r.fiid] || (nilai[r.fiid] = {}))[d] = Number(r.qty);
    }
    if (potongan.length < UKURAN) break;
  }
  return { aktif: true, oleh: st.data.oleh_nama || "", sejak: st.data.sejak || null, versi: Number(st.data.versi) || 0, nilai, error: null };
}

/** IN ( Produksi ) yang berlaku: angka simulasi menimpa data asli, per hari. */
function sbInGabungSimulasi(inAsli, simFiid) {
  const asli = inAsli || {};
  if (!simFiid) return { ...asli };
  return { ...asli, ...simFiid };
}
