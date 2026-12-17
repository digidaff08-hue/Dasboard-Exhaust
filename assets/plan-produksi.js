/* =====================================================================
 * PLAN PRODUKSI -- hitung rencana produksi harian per part.
 *
 * Dasarnya (sudah dikonfirmasi pengguna):
 *
 *   plan = Delivery + Std Stock - stok acuan
 *
 *   stok acuan:  tanggal 1      -> END STOCK
 *                tanggal 2 dst  -> BALANCE hari sebelumnya (DATA IN & OUT)
 *
 * ditambah tiga hal dari script Apps Script "GENERATE DATA PLAN HARIAN
 * v6.3", yang rumus lengkapnya:
 *
 *   plan = -floor( (stok acuan - Delivery - StdStock - extra) / SPQ ) * SPQ
 *
 *   1. SPQ     : kekurangan dibulatkan KE ATAS ke kelipatan SPQ.
 *   2. extra   : buffer dari Delivery H+1, H+2, H+3, dibandingkan dengan
 *                FORECAST hari itu ("standar" di script):
 *       - Delivery hari ini ADA : tiap hari H+k yang Delivery-nya lebih
 *                tinggi dari forecast, SELISIHNYA masuk ke extra
 *                (part mode-total: Delivery-nya utuh).
 *       - Delivery hari ini = 0 : H+1 masuk MENTAH; H+2 dan H+3 seperti
 *                di atas. Ketiganya DILEWATI kalau stok di hari itu
 *                sudah di atas forecast hari itu (filter v6.3). Stok
 *                tidak diketahui -> tidak dilewati.
 *   3. Forecast ikut lewat extra itu, BUKAN sebagai suku yang
 *      dijumlahkan sendiri. Yang dijumlahkan langsung adalah Std Stock
 *      (di script bernama `fc`).
 *
 * Sumber angka:
 *   Delivery  -> subs Delivery Plan   (delivery_plan, kunci FIID)
 *   Std Stock -> subs Forecast        (forecast_part_harian 'std_stock')
 *   Forecast  -> subs Forecast        (forecast_part_harian 'forecast')
 *   END STOCK, SPQ -> forecast_part_bulanan
 *   Balance   -> subs DATA IN & OUT   (sbHitungBalance)
 *
 * Plan bisa NEGATIF: artinya stok sudah melebihi kebutuhan. Angkanya
 * tetap ditampilkan apa adanya (sama dengan hasil script Apps Script).
 * ===================================================================== */

// Part yang memakai TOTAL (delivery utuh) untuk buffer, bukan selisih
// terhadap forecast. Sama dengan TOTAL_MODE_PARTS_ di script.
const PP_MODE_TOTAL = ["25051-0Y060"];

function ppAngka(v) {
  // Kosong diperiksa SEBELUM Number(): Number(null) dan Number("") = 0,
  // dan 0 itu angka sah -- part tanpa END STOCK akan kelihatan punya stok 0.
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Plan satu part untuk satu hari. Angka >= 0, atau null kalau stok
 * acuannya belum ada (END STOCK kosong, atau Balance hari sebelumnya
 * belum terhitung).
 *
 *   d      : tanggal (1-based)
 *   jumlah : jumlah hari bulan itu
 *   c      : { dp, stdStock, forecast, stok, endStock, spq, modeTotal }
 *            dp / stdStock / forecast = { tgl: angka }
 *            stok = { tgl: balance AKHIR hari }
 */
function ppPlanHari(d, jumlah, c) {
  const acuan = d === 1 ? ppAngka(c.endStock) : ppAngka(c.stok && c.stok[d - 1]);
  if (acuan === null) return null;

  const dpDi = (x) => ppAngka(c.dp && c.dp[x]) || 0;
  const fcDi = (x) => ppAngka(c.forecast && c.forecast[x]) || 0;
  const stdDi = (x) => ppAngka(c.stdStock && c.stdStock[x]) || 0;

  const dp = dpDi(d);
  const stdStock = stdDi(d);
  const spq = Number(c.spq) || 1;          // jangan sampai bagi nol

  // Delivery hari ke-(d+k), atau null kalau lewat akhir bulan.
  const masaDepan = (k) => (d + k > jumlah ? null : { hari: d + k, dp: dpDi(d + k) });

  // Stok di hari (d+k) -- stok akhir hari sebelumnya -- sudah di atas
  // forecast hari itu? Stok tidak diketahui -> JANGAN lewati (main aman).
  const stokDiAtasForecast = (f, k) => {
    const s = ppAngka(c.stok && c.stok[d + k - 1]);
    if (s === null) return false;
    return s > fcDi(f.hari);
  };

  let extra = 0;
  const masuk = (f) => {
    const fc = fcDi(f.hari);
    if (!(f.dp > fc)) return;
    extra += c.modeTotal ? f.dp : f.dp - fc;
  };

  const f1 = masaDepan(1), f2 = masaDepan(2), f3 = masaDepan(3);
  if (dp > 0) {
    for (const f of [f1, f2, f3]) if (f) masuk(f);
  } else {
    if (f1 && !stokDiAtasForecast(f1, 1)) extra += f1.dp;      // MENTAH
    if (f2 && !stokDiAtasForecast(f2, 2)) masuk(f2);
    if (f3 && !stokDiAtasForecast(f3, 3)) masuk(f3);
  }

  const mentah = Math.floor((acuan - dp - stdStock - extra) / spq) * spq * -1;
  return mentah === 0 ? 0 : mentah;     // minus tetap ditampilkan (stok berlebih); hindari -0
}

/**
 * Hitung seluruh part untuk satu bulan.
 *
 *   o.jumlahHari : jumlah hari bulan itu
 *   o.batasHari  : hari terakhir yang SUDAH BERJALAN. Plan ditampilkan
 *                  sampai batasHari + 1 (besok); tanggal 1 selalu dihitung.
 *   o.bagian     : [{ fiid, part_number, spq, end_stock }]
 *   o.dp / o.stdStock / o.forecast / o.stok : { fiid: { tgl: angka } }
 *
 * Hasil: { fiid: { tgl: angka | null } }
 */
function ppHitungPlan(o) {
  const hasil = {};
  for (const r of o.bagian) {
    const c = {
      dp: o.dp[r.fiid], stdStock: o.stdStock[r.fiid], forecast: o.forecast[r.fiid],
      stok: o.stok[r.fiid], endStock: r.end_stock, spq: r.spq,
      modeTotal: PP_MODE_TOTAL.indexOf(String(r.part_number || "").trim()) !== -1,
    };
    const baris = {};
    for (let d = 1; d <= o.jumlahHari; d++) {
      if (d > 1 && d - 1 > o.batasHari) { baris[d] = null; continue; }
      baris[d] = ppPlanHari(d, o.jumlahHari, c);
    }
    hasil[r.fiid] = baris;
  }
  return hasil;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { ppHitungPlan, ppPlanHari, ppAngka, PP_MODE_TOTAL };
}
