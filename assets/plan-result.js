/* =====================================================================
 * PLAN RESULT -- membagi plan harian (subs PLAN PRODUKSI) ke line dan shift.
 *
 * Ini salinan LOGIKA dari Apps Script "SCRIPT A" (generatePlanResult +
 * updateShiftPlan), bukan versi baru. Urutan langkah dan semua keanehan
 * kecilnya sengaja dipertahankan supaya hasilnya sama persis dengan
 * spreadsheet:
 *
 *   1. tiap part ditaruh di DEFAULT LINE-nya (angka negatif ikut
 *      dijumlahkan apa adanya, sama seperti script)
 *   2. line yang melebihi kapasitas: part ber-WATARI dipindah ke line
 *      lain yang masih punya sisa kapasitas (part terbesar dulu); tidak
 *      dipindah bila jumlahnya lebih kecil dari kapasitas per jam line tujuan
 *   3. line yang masih melebihi kapasitas diskalakan turun (metode sisa
 *      terbesar); part 25051-0Y060 tidak ikut diskalakan
 *   4. dibulatkan ke genap (angka ganjil dikurangi 1), kecuali 25051-0Y060
 *   5. BACKLOG = plan - hasil; sisa kapasitas line diisi dari backlog part
 *      yang sudah ada di line itu (kelipatan 2)
 *   PERBEDAAN DARI SCRIPT A: plan MINUS (stok berlebih = tidak perlu
 *   produksi) tidak dihitung sebagai beban line / kapasitas Shift 1 dan
 *   tidak pernah jadi backlog; angkanya hanya ditampilkan.
 *   6. tiap line dipecah ke SHIFT 1 dan SHIFT 2: item diurutkan dari GAP
 *      terbesar, masuk Shift 1 sampai kapasitas Shift 1 line itu habis,
 *      sisanya ke Shift 2 (satu item boleh terbelah)
 *
 *      gap = Forecast hari itu - (stok kemarin - delivery hari ini)
 *      gap tidak diketahui (data kurang) -> diurutkan paling akhir
 *
 * Modul ini MURNI hitungan: tidak membaca database dan tidak menyentuh
 * tampilan. Masukannya disiapkan oleh dashboard-exhaust.js.
 * ===================================================================== */

const PR_PART_KHUSUS = "25051-0Y060";

/**
 * Bagi plan satu hari ke line.
 *
 *   o.parts     : daftar part (urutan sheet A4:A18), unik
 *   o.lines     : ["E-02", ... "E-07"]
 *   o.master    : { part: { defaultLine, watari } }   watari = "NO" | "E-03,E-04"
 *   o.kapasitas : { line: pcs/hari }   (sudah dipilih normal / Jum'at)
 *   o.perJam    : { line: pcs/jam }
 *   o.plan      : { part: qty }        plan harian dari Plan Produksi
 *
 * Hasil:
 *   matrix  : { part: { line: angka | null } }   null = sel kosong di sheet
 *   backlog : { part: angka }                    0 = kosong
 *   planAwal: { part: angka }
 */
function prDistribusi(o) {
  const lines = o.lines;
  const parts = [...new Set(o.parts)];
  const masterMap = o.master || {};
  const capacities = {};
  lines.forEach((l) => { capacities[l] = Number(o.kapasitas && o.kapasitas[l]) || 0; });
  const hourlyCapacities = {};
  lines.forEach((l) => { hourlyCapacities[l] = Number(o.perJam && o.perJam[l]) || 0; });

  const result = {};
  parts.forEach((part) => {
    result[part] = {};
    lines.forEach((line) => { result[part][line] = 0; });
  });
  const lineLoad = {};
  lines.forEach((line) => { lineLoad[line] = 0; });

  const planInitial = {};
  Object.keys(o.plan || {}).forEach((partNo) => {
    const qty = Number(o.plan[partNo]) || 0;
    if (!qty) return;
    planInitial[partNo] = (planInitial[partNo] || 0) + qty;
    if (!masterMap[partNo]) return;
    const defaultLine = masterMap[partNo].defaultLine;
    if (!defaultLine) return;
    if (!result[partNo]) return;
    if (result[partNo][defaultLine] === undefined) return;
    // PERBEDAAN DARI SCRIPT A (permintaan pengguna): plan MINUS berarti stok
    // berlebih = tidak perlu produksi. Angkanya tetap ditaruh di line
    // (supaya terlihat), tetapi TIDAK dihitung sebagai beban line, jadi
    // tidak membuka kapasitas palsu. Script A menjumlahkannya.
    result[partNo][defaultLine] += qty;
    lineLoad[defaultLine] = (lineLoad[defaultLine] || 0) + Math.max(0, qty);
  });

  // ---- langkah 2: pindah ke watari bila line melebihi kapasitas ----
  Object.keys(capacities).forEach((line) => {
    const currentLoad = Number(lineLoad[line] || 0);
    const cap = Number(capacities[line] || 0);
    let overload = currentLoad - cap;
    if (!(overload > 0)) return;

    const candidates = [];
    Object.keys(result).forEach((part) => {
      const qty = Number(result[part][line] || 0);
      if (qty <= 0) return;
      const watari = masterMap[part] ? String(masterMap[part].watari || "").trim() : "";
      if (watari && watari.toUpperCase() !== "NO") candidates.push({ part, qty });
    });
    candidates.sort((a, b) => b.qty - a.qty);

    for (const c of candidates) {
      if (overload <= 0) break;
      const watariLines = String(masterMap[c.part].watari).trim().split(",").map((x) => x.trim());
      const targets = [];
      watariLines.forEach((target) => {
        if (!capacities[target]) return;
        const remain = capacities[target] - lineLoad[target];
        if (remain > 0) targets.push({ line: target, remain });
      });
      targets.sort((a, b) => b.remain - a.remain);

      for (const t of targets) {
        if (overload <= 0) break;
        const moveQty = Math.min(overload, t.remain, result[c.part][line]);
        if (moveQty <= 0) continue;
        const minHourlyLimit = hourlyCapacities[t.line] || 0;
        if (moveQty < minHourlyLimit) continue;
        result[c.part][line] -= moveQty;
        result[c.part][t.line] += moveQty;
        lineLoad[line] -= moveQty;
        lineLoad[t.line] += moveQty;
        overload -= moveQty;
      }
    }
  });

  // ---- langkah 3: skala ke kapasitas ----
  const producedDisplay = {};
  parts.forEach((part) => {
    producedDisplay[part] = {};
    lines.forEach((line) => {
      producedDisplay[part][line] = Number(result[part] && result[part][line] ? result[part][line] : 0);
    });
  });

  lines.forEach((line) => {
    const cap = Number(capacities[line] || 0);
    const assigned = [];
    let totalAssigned = 0;
    parts.forEach((part) => {
      const q = Number(result[part][line] || 0);
      if (q > 0) {
        if (part === PR_PART_KHUSUS) return;
        assigned.push({ part, qty: q });
        totalAssigned += q;
      }
    });
    const qtySpecial = Number(result[PR_PART_KHUSUS] && result[PR_PART_KHUSUS][line] ? result[PR_PART_KHUSUS][line] : 0);
    let adjustedCap = cap - Math.max(0, qtySpecial);
    if (adjustedCap < 0) adjustedCap = 0;
    if (totalAssigned <= adjustedCap) return;

    const scale = adjustedCap / totalAssigned;
    const scaled = assigned.map((p) => {
      const exact = p.qty * scale;
      const flo = Math.floor(exact);
      return { part: p.part, original: p.qty, flo, frac: exact - flo };
    });
    const sumFlo = scaled.reduce((s, x) => s + x.flo, 0);
    let remainder = adjustedCap - sumFlo;
    scaled.sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < scaled.length && remainder > 0; i++) {
      scaled[i].flo += 1;
      remainder -= 1;
    }
    scaled.forEach((s) => { producedDisplay[s.part][line] = s.flo; });
  });

  // ---- langkah 4-5: genap, backlog ----
  // matrix sementara memakai "" untuk sel kosong supaya perilaku
  // `Number("") || 0` di script ikut sama.
  const outputMatrix = [];
  const backlogArray = [];
  const planAwalArray = [];
  parts.forEach((part) => {
    const row = [];
    let producedSum = 0;
    const defaultLine = masterMap[part] ? masterMap[part].defaultLine : "";
    lines.forEach((line) => {
      let v = Number(producedDisplay[part] && producedDisplay[part][line] ? producedDisplay[part][line] : 0);
      if (part !== PR_PART_KHUSUS) {
        if (v % 2 !== 0) v = v - 1;
      }
      const isDefaultLine = defaultLine && line === defaultLine;
      row.push((v === 0 && !isDefaultLine) ? "" : v);
      producedSum += v;
    });
    outputMatrix.push(row);
    const plan = Number(planInitial[part] || 0);
    // plan minus tidak pernah jadi backlog
    const backlog = plan > 0 ? Math.max(0, plan - producedSum) : 0;
    backlogArray.push([backlog === 0 ? "" : backlog]);
    planAwalArray.push([plan]);
  });

  lines.forEach((line, lineIdx) => {
    const cap = Number(capacities[line] || 0);
    if (!cap) return;
    let totalProdLine = 0;
    // angka minus tidak mengurangi total line (tidak membuka sisa kapasitas)
    parts.forEach((part, partIdx) => { totalProdLine += Math.max(0, Number(outputMatrix[partIdx][lineIdx]) || 0); });
    let sisaKapasitas = cap - totalProdLine;
    if (sisaKapasitas < 2) return;

    const kandidat = [];
    parts.forEach((part, partIdx) => {
      const backlogPart = Number(backlogArray[partIdx][0]) || 0;
      if (backlogPart <= 0) return;
      const adaDiLineIni = Number(producedDisplay[part] && producedDisplay[part][line]
        ? producedDisplay[part][line] : 0) > 0;
      if (!adaDiLineIni) return;
      kandidat.push({ partIdx, backlogPart });
    });
    kandidat.sort((a, b) => b.backlogPart - a.backlogPart);

    for (const k of kandidat) {
      if (sisaKapasitas < 2) break;
      const tambah = Math.min(
        Math.floor(sisaKapasitas / 2) * 2,
        Math.floor(k.backlogPart / 2) * 2
      );
      if (tambah <= 0) continue;
      outputMatrix[k.partIdx][lineIdx] = (Number(outputMatrix[k.partIdx][lineIdx]) || 0) + tambah;
      backlogArray[k.partIdx][0] = (Number(backlogArray[k.partIdx][0]) || 0) - tambah;
      if (backlogArray[k.partIdx][0] === 0) backlogArray[k.partIdx][0] = "";
      sisaKapasitas -= tambah;
    }
  });

  const matrix = {}, backlog = {}, planAwal = {};
  parts.forEach((part, i) => {
    matrix[part] = {};
    lines.forEach((line, j) => {
      const v = outputMatrix[i][j];
      matrix[part][line] = v === "" ? null : v;
    });
    backlog[part] = Number(backlogArray[i][0]) || 0;
    planAwal[part] = planAwalArray[i][0];
  });
  return { matrix, backlog, planAwal };
}

// Pengurutan gap: terbesar dulu, gap kosong (null) paling akhir.
function prUrutGap(a, b) {
  if (a.gap === null && b.gap === null) return 0;
  if (a.gap === null) return 1;
  if (b.gap === null) return -1;
  return b.gap - a.gap;
}

/**
 * gap satu part. Satu saja dari tiga angka kosong -> null.
 *   gap = forecast - (stokKemarin - delivery)
 * Dibulatkan 2 desimal seperti numOrNullShift di script.
 */
function prGap(delivery, stokKemarin, forecast) {
  const bulat = (v) => {
    if (v === "" || v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : Math.round(n * 100) / 100;
  };
  const d = bulat(delivery), s = bulat(stokKemarin), f = bulat(forecast);
  if (d === null || s === null || f === null) return null;
  return f - (s - d);
}

/**
 * Bagi hasil per line ke Shift 1 dan Shift 2.
 *
 *   o.parts    : urutan part (sama dengan prDistribusi)
 *   o.lines    : ["E-02", ...]
 *   o.matrix   : hasil prDistribusi().matrix
 *   o.gap      : { part: angka | null }
 *   o.capShift1: { line: kapasitas Shift 1 }
 *
 * Hasil: { shift1: { part: { line: qty|null } }, shift2: {...} }
 */
function prShift(o) {
  const lines = o.lines;
  const items = [...new Set(o.parts)].filter(Boolean).map((part) => ({
    item: part,
    perLine: lines.map((line) => {
      const v = o.matrix[part] ? o.matrix[part][line] : null;
      if (v === "" || v === null || v === undefined) return null;
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    }),
    gap: o.gap && o.gap[part] !== undefined ? o.gap[part] : null,
  }));

  const shift1 = {}, shift2 = {};
  items.forEach((it) => {
    shift1[it.item] = {}; shift2[it.item] = {};
    lines.forEach((l) => { shift1[it.item][l] = null; shift2[it.item][l] = null; });
  });

  for (let li = 0; li < lines.length; li++) {
    const lineName = lines[li];
    const kapasitasShift1 = o.capShift1 && Object.prototype.hasOwnProperty.call(o.capShift1, lineName)
      ? o.capShift1[lineName] : Infinity;
    const kandidat = items
      .filter((it) => it.perLine[li] !== null && it.perLine[li] !== 0)
      .map((it) => ({ item: it.item, qty: it.perLine[li], gap: it.gap }));
    kandidat.sort(prUrutGap);

    let kumulatif = 0;
    kandidat.forEach((k) => {
      // angka minus ditampilkan di Shift 1 tetapi tidak memakai kapasitas Shift 1
      if (k.qty < 0) { shift1[k.item][lineName] = k.qty; return; }
      const sisa = kapasitasShift1 - kumulatif;
      if (sisa <= 0) {
        shift2[k.item][lineName] = k.qty;
      } else if (k.qty <= sisa) {
        shift1[k.item][lineName] = k.qty;
        kumulatif += k.qty;
      } else {
        shift1[k.item][lineName] = sisa;
        shift2[k.item][lineName] = k.qty - sisa;
        kumulatif = kapasitasShift1;
      }
    });
  }
  return { shift1, shift2 };
}

/**
 * Hasil distribusi -> baris seperti isi tabel production_plan_harian
 * dan production_plan_backlog, supaya tampilan yang sudah ada tidak
 * perlu tahu asalnya.
 */
function prJadiBaris(tanggal, lines, dist, shift) {
  const plan = [], backlog = [];
  Object.keys(shift.shift1).forEach((part) => {
    lines.forEach((mesin) => {
      [[1, shift.shift1], [2, shift.shift2]].forEach(([s, peta]) => {
        const q = peta[part][mesin];
        if (q === null || q === undefined || q === 0) return;
        plan.push({ tanggal, part_number: part, mesin, shift: s, qty_rencana: q, otomatis: true });
      });
    });
  });
  Object.keys(dist.backlog).forEach((part) => {
    const b = dist.backlog[part];
    if (b) backlog.push({ tanggal, part_number: part, backlog: b, otomatis: true });
  });
  return { plan, backlog };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { prDistribusi, prShift, prGap, prJadiBaris, prUrutGap, PR_PART_KHUSUS };
}
