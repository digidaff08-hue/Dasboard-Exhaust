/* =====================================================================
 * LOADING CAPACITY -- sub tab di Perencanaan Produksi.
 *
 * Tiga tabel Supabase (SQL: loading_capacity.sql):
 *   loading_capacity_kolom : per line + Before/After -> Capacity, Shift 1 (OT 3 jam),
 *                            Shift 2 (OT 2 jam). HOT = satu kolom (sisi '-').
 *   loading_capacity_part  : daftar part + /Jam (angka tetap, bisa diubah).
 *   loading_capacity_isi   : isian manual per part x line x Before/After.
 * Forecast = Forecast lokal + Forecast export (forecast_part_bulanan) BULAN BERJALAN.
 * Yang bisa mengubah: admin (role / jabatan), sama dengan aturan RLS lc_admin().
 *
 * Dipasang ke perencanaanPage() lewat ...loadingCapacityMixin(). Sengaja hanya
 * berisi METHOD (tanpa getter): spread object menyalin nilai getter sekali saja.
 * ===================================================================== */
// Warna batang per part (mengikuti contoh grafik "CAPACITY" di sheet).
const LC_WARNA = {
  "14110-74U50": "#f9cb9c", "25051-BZ180": "#b6d7a8", "25051-BZ010": "#ffe599",
  "25051-BZ110": "#3fe0e8", "25051-BZ140-T": "#d5a6bd", "25051-BZ150-T": "#16e016",
  "25051-BZ140": "#f6b26b", "25051-0Y060": "#6fbf73", "25051-0Y050": "#2ef2f2",
  "25051-BZ260": "#ee8070", "25051-BZ060": "#8ea2f2", "14110-74U00": "#45b5c4",
  "14110-73R10": "#f57c1f", "14110-73R20": "#b4a7d6", "14110-52P00": "#2e9e4f",
};
const LC_WARNA_CADANGAN = ["#9fc5e8", "#c27ba0", "#76a5af", "#e69138", "#a4c2f4", "#d9d2e9"];
// Instans Chart disimpan DI LUAR data Alpine: kalau ikut dibungkus proxy reaktif,
// Chart.js jadi sangat lambat / error.
let _lcChart = null;

function loadingCapacityMixin() {
  return {
    lcKolom: [],          // [{ line, sisi, urutan, capacity, shift1, shift2 }]
    lcPart: [],           // [{ part_number, urutan, per_jam }]
    lcIsi: {},            // lcIsi[part][line|sisi] = angka
    lcForecast: {},       // lcForecast[part] = jumlah lokal + export
    lcLoading: false,
    lcError: "",
    lcPeriode: "",        // "YYYY-MM-01" bulan yang dipilih
    lcMonth: new Date().getMonth() + 1,
    lcYear: new Date().getFullYear(),

    lcBisaEdit() {
      const p = this.profile || {};
      return String(p.role || "").toLowerCase() === "admin" || String(p.jabatan || "").toLowerCase() === "admin";
    },
    lcPeriodeTeks() {
      if (!this.lcPeriode) return "";
      const [y, m] = this.lcPeriode.split("-").map(Number);
      return this.BULAN_LABELS[m - 1] + " " + y;
    },
    // Kolom dikelompokkan per line untuk baris judul (E-02 = Before + After).
    lcGrup() {
      const out = [];
      for (const k of this.lcKolom) {
        const akhir = out[out.length - 1];
        if (akhir && akhir.line === k.line) akhir.kolom.push(k);
        else out.push({ line: k.line, kolom: [k] });
      }
      return out;
    },
    lcAwalGrup(k) {
      const i = this.lcKolom.indexOf(k);
      return i <= 0 || this.lcKolom[i - 1].line !== k.line;
    },
    lcKunci(k) { return k.line + "|" + k.sisi; },
    lcTeks(v) {
      if (v === null || v === undefined || v === "") return "";
      const n = Number(v);
      return Number.isFinite(n) ? String(n).replace(".", ",") : "";
    },
    lcForecastTeks(part) {
      const v = this.lcForecast[String(part || "").trim().toUpperCase()];
      return v === undefined ? "" : Number(v).toLocaleString("en-US");
    },
    lcIsiTeks(part, k) {
      const p = this.lcIsi[part];
      return this.lcTeks(p ? p[this.lcKunci(k)] : null);
    },

    // Ganti bulan: tabel & grafik TIDAK disembunyikan selama memuat (supaya tidak kedip);
    // angka langsung berganti begitu data bulan baru datang. Tulisan "Memuat data..."
    // hanya muncul saat pertama kali dibuka (tabel belum ada).
    async fetchLoadingCapacity() {
      const tiket = (this._lcTiket = (this._lcTiket || 0) + 1);   // pilih bulan cepat berturut-turut: yang terakhir yang dipakai
      this.lcLoading = true;
      this.lcError = "";
      this.lcSel = null; this.lcEdit = null;
      this.lcUndo = []; this.lcRedo = [];      // undo tidak menyeberang ke bulan lain
      this.lcPeriode = this.lcYear + "-" + String(this.lcMonth).padStart(2, "0") + "-01";
      try {
        const [kolom, part, isi, fc] = await Promise.all([
          supabaseClient.from("loading_capacity_kolom").select("*").order("urutan", { ascending: true }),
          supabaseClient.from("loading_capacity_part").select("*").order("urutan", { ascending: true }),
          supabaseClient.from("loading_capacity_isi").select("part_number,line,sisi,nilai").eq("periode", this.lcPeriode),
          supabaseClient.from("forecast_part_bulanan")
            .select("part_number,total_forecast,total_forecast_export").eq("periode", this.lcPeriode),
        ]);
        if (tiket !== this._lcTiket) return;
        const gagal = kolom.error || part.error || isi.error;
        if (gagal) {
          this.lcError = /does not exist|schema cache|relation/i.test(gagal.message || "")
            ? "Tabel Loading Capacity belum ada di database. Jalankan dulu SQL loading_capacity."
            : "Gagal memuat Loading Capacity: " + gagal.message;
          return;
        }
        this.lcKolom = kolom.data || [];
        this.lcPart = part.data || [];
        const peta = {};
        for (const r of (isi.data || [])) {
          (peta[r.part_number] || (peta[r.part_number] = {}))[r.line + "|" + r.sisi] = r.nilai;
        }
        this.lcIsi = peta;
        // Forecast: satu part bisa punya beberapa baris (FIID lokal & ekspor) -> dijumlah.
        const f = {};
        if (!fc.error) {
          for (const r of (fc.data || [])) {
            const pn = String(r.part_number || "").trim().toUpperCase();
            if (!pn) continue;
            const a = Number(r.total_forecast), b = Number(r.total_forecast_export);
            const ada = Number.isFinite(a) && r.total_forecast !== null || Number.isFinite(b) && r.total_forecast_export !== null;
            if (!ada) continue;
            f[pn] = (f[pn] || 0) + (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0);
          }
        } else {
          this.lcError = "Forecast gagal dimuat: " + fc.error.message + " -- kolom Forecast dikosongkan.";
        }
        this.lcForecast = f;
      } finally {
        if (tiket === this._lcTiket) {
          this.lcLoading = false;
          this.lcGambar();
        }
      }
    },

    // ===== Grafik CAPACITY (sebelah kanan tabel) =====
    // Batang bertumpuk = isian per part di tiap kolom (Before/After per line, HOT),
    // garis hitam = Capacity, merah = Shift 1 (OT 3 jam), biru = Shift 2 (OT 2 jam).
    // Tiap garis punya "stack" sendiri supaya tidak ikut ditumpuk dengan batang.
    lcGambar() {
      setTimeout(() => {
        const cv = document.getElementById("lc-grafik");
        if (!cv || typeof Chart === "undefined") return;
        if (_lcChart) { _lcChart.destroy(); _lcChart = null; }
        const kolom = this.lcKolom;
        const label = kolom.map((k) => (k.sisi === "-" ? k.line : (k.sisi === "before" ? "Before" : "After")));
        const angka = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
        const ds = [];
        // Angka garis Shift hanya di titik terakhir yang berisi, ditaruh di kanan ujung garis.
        const labelUjung = (warna) => ({
          display: (c) => { const d = c.dataset.data; let t = d.length - 1; while (t >= 0 && d[t] === null) t--; return c.dataIndex === t; },
          align: "right", anchor: "center", offset: 6, color: warna, font: { size: 10, weight: "bold" },
          clamp: true, clip: false,
        });
        ds.push({ type: "line", label: "Shift 2 ( OT 2 Jam )", data: kolom.map((k) => angka(k.shift2)),
          borderColor: "#3b2bd9", borderWidth: 2, pointRadius: 0, fill: false, order: 0, stack: "garis-s2", datalabels: labelUjung("#3b2bd9") });
        ds.push({ type: "line", label: "Shift 1 ( OT 3 Jam )", data: kolom.map((k) => angka(k.shift1)),
          borderColor: "#ef3b2c", borderWidth: 2, pointRadius: 0, fill: false, order: 0, stack: "garis-s1", datalabels: labelUjung("#ef3b2c") });
        ds.push({ type: "line", label: "Capacity", data: kolom.map((k) => angka(k.capacity)),
          borderColor: "#000", backgroundColor: "#000", borderWidth: 1.5, pointStyle: "rectRot", pointRadius: 4,
          fill: false, order: 0, spanGaps: false, stack: "garis-cap",
          datalabels: { display: (c) => c.dataset.data[c.dataIndex] !== null, align: "top", anchor: "end", offset: 4,
            color: "#000", font: { size: 10 }, backgroundColor: "rgba(255,255,255,.85)", padding: { top: 0, bottom: 0, left: 2, right: 2 } } });
        // Posisi angka di dalam potongan batang. Kalau menabrak titik / angka Capacity di kolom
        // yang sama, angka digeser ke bawah atau ke atas (tetap di dalam batangnya).
        // Potongan yang terlalu tipis untuk angka: angka tidak ditampilkan (lihat tooltip / tabel).
        const TINGGI = 12;
        const posisiAngka = (c) => hitungPosisi(c.chart, c.datasetIndex, c.dataIndex);
        const hitungPosisi = (chart, di, i) => {
          const c = { chart, dataIndex: i };
          const v = chart.data.datasets[di].data[i]; if (!v) return null;
          const el = chart.getDatasetMeta(di).data[i]; if (!el) return null;
          const atas = Math.min(el.y, el.base), bawah = Math.max(el.y, el.base);
          if (bawah - atas < TINGGI) return null;
          const tengah = (atas + bawah) / 2, h = TINGGI / 2;
          const cap = angka(kolom[c.dataIndex] && kolom[c.dataIndex].capacity);
          if (cap === null) return { align: "center", offset: 0 };
          const py = c.chart.scales.y.getPixelForValue(cap);
          const zAtas = py - 26, zBawah = py + 6;                  // angka Capacity (di atas titik) + titiknya
          if (tengah + h <= zAtas || tengah - h >= zBawah) return { align: "center", offset: 0 };
          const turun = zBawah + h + 1, naik = zAtas - h - 1;    // calon titik tengah baru
          const bisaTurun = turun + h <= bawah, bisaNaik = naik - h >= atas;
          if (bisaTurun && (!bisaNaik || turun - tengah <= tengah - naik)) return { align: "bottom", offset: turun - tengah - h };
          if (bisaNaik) return { align: "top", offset: tengah - naik - h };
          return null;
        };
        let cad = 0;
        // Urutan batang = urutan part di tabel (part pertama paling bawah).
        for (const p of this.lcPart) {
          const isi = this.lcIsi[p.part_number] || {};
          const data = kolom.map((k) => angka(isi[k.line + "|" + k.sisi]));
          if (!data.some((v) => v)) continue;          // part tanpa isian tidak ikut legenda
          const warna = LC_WARNA[p.part_number] || LC_WARNA_CADANGAN[cad++ % LC_WARNA_CADANGAN.length];
          ds.push({ type: "bar", label: p.part_number, data, backgroundColor: warna, stack: "isi", order: 1,
            barPercentage: 0.85, categoryPercentage: 0.9,
            datalabels: {
              display: (c) => { const t = posisiAngka(c); return t ? "auto" : false; },
              anchor: "center",
              align: (c) => { const t = posisiAngka(c); return t ? t.align : "center"; },
              offset: (c) => { const t = posisiAngka(c); return t ? t.offset : 0; },
              color: "#000", font: { size: 10, weight: "bold" },
              textStrokeColor: "rgba(255,255,255,.9)", textStrokeWidth: 2 } });
        }
        const grupLabel = {
          id: "lcGrup",
          afterDraw: (chart) => {
            const x = chart.scales.x, ctx = chart.ctx, y = chart.chartArea.bottom + 48;
            ctx.save();
            ctx.font = "11px Arial"; ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
            let i = 0;
            while (i < kolom.length) {
              let j = i;
              while (j + 1 < kolom.length && kolom[j + 1].line === kolom[i].line) j++;
              if (kolom[i].sisi !== "-") {
                const a = x.getPixelForValue(i), b = x.getPixelForValue(j);
                const w = Math.max(40, (b - a) + (x.width / kolom.length) * 0.8);
                const tengah = (a + b) / 2;
                ctx.strokeRect(tengah - w / 2, y - 12, w, 24);
                ctx.fillText(kolom[i].line, tengah, y);
              }
              i = j + 1;
            }
            ctx.restore();
          },
        };
        // Angka potongan batang yang tidak muat di dalam batangnya (terlalu tipis / menabrak
        // angka Capacity) ditulis di SAMPING KANAN batang, disusun supaya tidak saling tumpuk.
        const angkaSamping = {
          id: "lcSamping",
          afterDatasetsDraw: (chart) => {
            const ctx = chart.ctx, area = chart.chartArea;
            ctx.save();
            ctx.font = "bold 9px Arial"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
            for (let i = 0; i < kolom.length; i++) {
              const daftar = [];
              chart.data.datasets.forEach((d, di) => {
                if (d.type !== "bar" || !chart.isDatasetVisible(di)) return;
                const v = d.data[i]; if (!v) return;
                if (hitungPosisi(chart, di, i)) return;              // sudah tampil di dalam batang
                const el = chart.getDatasetMeta(di).data[i]; if (!el) return;
                daftar.push({ v, x: el.x + el.width / 2 + 3, y: (el.y + el.base) / 2 });
              });
              if (!daftar.length) continue;
              // Susun dari bawah ke atas, jarak minimal 11px antar angka.
              daftar.sort((a, b) => b.y - a.y);
              for (let k = 1; k < daftar.length; k++) if (daftar[k].y > daftar[k - 1].y - 11) daftar[k].y = daftar[k - 1].y - 11;
              const lebih = daftar[0].y - (area.bottom - 5);
              if (lebih > 0) daftar.forEach((t) => { t.y -= lebih; });
              for (const t of daftar) {
                const teks = String(t.v).replace(".", ",");
                const w = ctx.measureText(teks).width;
                ctx.fillStyle = "rgba(255,255,255,.92)"; ctx.fillRect(t.x - 1, t.y - 5.5, w + 3, 11);   // latar putih: garis tidak menimpa angka
                ctx.fillStyle = "#000"; ctx.fillText(teks, t.x + 0.5, t.y);
              }
            }
            ctx.restore();
          },
        };
        const plugins = [grupLabel, angkaSamping];
        if (typeof ChartDataLabels !== "undefined") plugins.push(ChartDataLabels);
        _lcChart = new Chart(cv, {
          type: "bar",
          data: { labels: label, datasets: ds },
          plugins,
          options: {
            responsive: true, maintainAspectRatio: false, animation: false,
            layout: { padding: { bottom: 58, top: 6, right: 30 } },
            plugins: {
              title: { display: true, text: "CAPACITY " + (this.lcPeriodeTeks().split(" ")[0] || "").toUpperCase(),
                color: "#000", font: { size: 15, weight: "bold" } },
              legend: { position: "top", labels: { boxWidth: 14, boxHeight: 6, font: { size: 10 }, color: "#000" } },
              // Tooltip hanya untuk batang / titik yang ditunjuk kursor.
              tooltip: { mode: "nearest", intersect: true, filter: (it) => it.raw !== null && it.raw !== 0,
                callbacks: { title: (it) => { const k = it.length ? kolom[it[0].dataIndex] : null; return !k ? "" : (k.sisi === "-" ? k.line : k.line + " " + (k.sisi === "before" ? "Before" : "After")); } } },
            },
            scales: {
              x: { stacked: true, grid: { display: false }, ticks: { color: "#000", font: { size: 10 } } },
              y: { stacked: true, beginAtZero: true, suggestedMax: 1000, ticks: { stepSize: 250, color: "#000", font: { size: 10 } },
                grid: { color: "rgba(0,0,0,.08)" } },
              y2: { position: "right", beginAtZero: true, suggestedMax: 1000, ticks: { stepSize: 250, color: "#000", font: { size: 10 } },
                grid: { display: false },
                afterDataLimits: (sc) => { const y = sc.chart.scales.y; if (y) { sc.min = y.min; sc.max = y.max; } } },
            },
          },
        });
      }, 0);
    },

    // Angka diketik -> langsung tersimpan saat pindah sel / Enter. Kosong = dikosongkan.
    lcBaca(el) { return this.pvNum(el.value); },

    // ===== Grid ala Excel (meniru tabel Input Overtime) =====
    // Baris r: 0-2 = Capacity / Shift 1 / Shift 2, 3.. = part (lcPart[r-3]).
    // Kolom c: 0 = /Jam, 1 = Forecast, 2 = Item, 3.. = lcKolom[c-3].
    // Klik = pilih sel, seret / Shift+klik / Shift+panah = blok, panah/Enter/Tab = geser,
    // langsung ketik / klik 2x / F2 = mode ketik, Ctrl+C / Ctrl+X / Ctrl+V dengan Excel,
    // Delete = kosongkan blok, Ctrl+Z / Ctrl+Y = undo / redo. Tersimpan otomatis.
    lcSel: null,          // { ar, ac, fr, fc }  a = jangkar, f = ujung blok
    lcEdit: null,         // { r, c } sel yang sedang diketik
    lcUndo: [],
    lcRedo: [],
    _lcSeret: false,
    LC_FIELD: ["capacity", "shift1", "shift2"],
    // Baris TOTAL / WH / DOT ikut grid (bisa dipilih & di-copy), tapi tidak bisa diketik.
    lcJmlBaris() { return 3 + this.lcPart.length + 3; },
    lcBarisKaki(r) { const i = r - 3 - this.lcPart.length; return i >= 0 ? ["TOTAL", "WH", "DOT"][i] : null; },
    // TOTAL = jumlah isian part di kolom itu.
    // WH    = SUM(isian / /Jam) -- part yang /Jam-nya kosong tidak ikut.
    // DOT   = WH <= 15 -> kosong, selain itu WH - 15.
    // Kolom yang isiannya kosong semua -> kosong.
    lcKaki(nm, k) {
      let total = 0, wh = 0, ada = false;
      for (const p of this.lcPart) {
        const v = (this.lcIsi[p.part_number] || {})[this.lcKunci(k)];
        if (v === null || v === undefined || v === "") continue;
        const n = Number(v); if (!Number.isFinite(n)) continue;
        ada = true; total += n;
        const j = Number(p.per_jam);
        if (p.per_jam !== null && p.per_jam !== "" && Number.isFinite(j) && j > 0) wh += n / j;
      }
      if (!ada) return null;
      const bulat = (x) => Math.round(x * 100) / 100;
      if (nm === "TOTAL") return total;
      if (nm === "WH") return bulat(wh);
      return wh <= 15 ? null : Math.round(wh - 15);   // DOT: bilangan bulat (dibulatkan)
    },
    lcKakiTeks(nm, k) {
      const v = this.lcKaki(nm, k);
      if (v === null) return "";
      if (nm === "TOTAL") return this.lcTeks(v);
      if (nm === "DOT") return String(v);
      return v.toFixed(2).replace(".", ",");
    },
    lcJmlKolom() { return 3 + this.lcKolom.length; },
    lcRentang() {
      const s = this.lcSel; if (!s) return null;
      return { r1: Math.min(s.ar, s.fr), r2: Math.max(s.ar, s.fr), c1: Math.min(s.ac, s.fc), c2: Math.max(s.ac, s.fc) };
    },
    lcKelas(r, c) {
      const s = this.lcSel; if (!s) return "";
      const g = this.lcRentang();
      const di = r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2;
      const banyak = g.r1 !== g.r2 || g.c1 !== g.c2;
      return (di && banyak ? "lc-pilih " : "") + (r === s.fr && c === s.fc ? "lc-aktif" : "");
    },
    lcBisaIsiSel(r, c) {
      if (!this.lcBisaEdit()) return false;
      if (this.lcBarisKaki(r)) return false;
      return r < 3 ? c >= 3 : (c === 0 || c >= 3);
    },
    lcSedangEdit(r, c) { const e = this.lcEdit; return !!e && e.r === r && e.c === c; },
    // Nilai mentah sel (angka / null). Untuk kolom teks (Item) dikembalikan teksnya.
    lcNilai(r, c) {
      const ada = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
      if (r < 3) {
        if (c === 2) return ["Capacity", "Shift 1 ( OT 3 Jam )", "Shift 2 ( OT 2 Jam )"][r];
        if (c < 3) return null;
        const k = this.lcKolom[c - 3]; return k ? ada(k[this.LC_FIELD[r]]) : null;
      }
      const kaki = this.lcBarisKaki(r);
      if (kaki) { if (c === 2) return kaki; if (c < 3) return null; const k = this.lcKolom[c - 3]; return k ? this.lcKaki(kaki, k) : null; }
      const p = this.lcPart[r - 3]; if (!p) return null;
      if (c === 0) return ada(p.per_jam);
      if (c === 1) { const v = this.lcForecast[String(p.part_number || "").trim().toUpperCase()]; return v === undefined ? null : v; }
      if (c === 2) return p.part_number;
      const k = this.lcKolom[c - 3]; if (!k) return null;
      return ada((this.lcIsi[p.part_number] || {})[this.lcKunci(k)]);
    },
    _lcWrap() { return document.querySelector("#lc-panel .lc-wrap"); },
    _lcTd(r, c) { const w = this._lcWrap(); return w && w.querySelector(`td[data-r="${r}"][data-c="${c}"]`); },
    _lcInp(r, c) { const td = this._lcTd(r, c); return td && td.querySelector("input"); },
    _lcDari(e) { const td = e.target.closest && e.target.closest("td[data-c]"); return td ? { r: +td.dataset.r, c: +td.dataset.c } : null; },
    lcPilih(r, c) {
      r = Math.max(0, Math.min(this.lcJmlBaris() - 1, r)); c = Math.max(0, Math.min(this.lcJmlKolom() - 1, c));
      this.lcSel = { ar: r, ac: c, fr: r, fc: c };
      const w = this._lcWrap(); if (!w) return;
      if (document.activeElement !== w) w.focus({ preventScroll: true });
      const td = this._lcTd(r, c); if (td) td.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    lcMulaiEdit(r, c, ganti) {
      if (!this.lcBisaIsiSel(r, c)) return;
      this.lcEdit = { r, c };
      // Kotak dibuka & difokus saat itu juga supaya ketikan cepat tidak kehilangan huruf.
      const inp = this._lcInp(r, c); if (!inp) return;
      inp.readOnly = false;
      if (ganti !== undefined) inp.value = ganti;
      inp.focus();
      const L = inp.value.length; try { inp.setSelectionRange(L, L); } catch (e) {}
    },
    lcSelesaiEdit(r, c, batal) {
      if (!this.lcSedangEdit(r, c)) return;
      this.lcEdit = null;
      const inp = this._lcInp(r, c);
      const lama = this.lcNilai(r, c);
      if (inp) {
        inp.readOnly = true;
        if (!batal) {
          const n = this.pvNum(inp.value);
          if (n !== lama) { this.lcTerapkan([{ r, c, n }]); }
        }
        inp.value = this.lcTeks(this.lcNilai(r, c));
      }
    },
    // Ubah banyak sel sekaligus: tampilan langsung berubah, lalu disimpan ke database.
    async lcTerapkan(daftar, asal) {
      if (!this.lcBisaEdit()) return;
      const ubah = [];
      for (const x of daftar) {
        if (!this.lcBisaIsiSel(x.r, x.c)) continue;
        const lama = this.lcNilai(x.r, x.c);
        if (lama === x.n) continue;
        ubah.push({ r: x.r, c: x.c, n: x.n, lama });
      }
      if (!ubah.length) return;
      if (asal !== "undo" && asal !== "redo") { this.lcUndo.push(ubah); if (this.lcUndo.length > 100) this.lcUndo.shift(); if (asal !== "redo") this.lcRedo = []; }
      const now = new Date().toISOString();
      const kolomUbah = new Map(), partUbah = new Map(), upsert = [], hapus = [];
      const isiBaru = { ...this.lcIsi };
      for (const x of ubah) {
        if (x.r < 3) {
          const k = this.lcKolom[x.c - 3]; const fld = this.LC_FIELD[x.r];
          k[fld] = x.n;
          const o = kolomUbah.get(k) || {}; o[fld] = x.n; kolomUbah.set(k, o);
        } else if (x.c === 0) {
          const p = this.lcPart[x.r - 3]; p.per_jam = x.n; partUbah.set(p, x.n);
        } else {
          const p = this.lcPart[x.r - 3], k = this.lcKolom[x.c - 3];
          const b = { ...(isiBaru[p.part_number] || {}) };
          if (x.n === null) { delete b[this.lcKunci(k)]; hapus.push({ p, k }); }
          else { b[this.lcKunci(k)] = x.n; upsert.push({ periode: this.lcPeriode, part_number: p.part_number, line: k.line, sisi: k.sisi, nilai: x.n, updated_at: now }); }
          isiBaru[p.part_number] = b;
        }
      }
      this.lcIsi = isiBaru;
      this.lcKolom = [...this.lcKolom];
      this.lcPart = [...this.lcPart];
      this.lcGambar();
      const tugas = [];
      for (const [k, o] of kolomUbah) tugas.push(supabaseClient.from("loading_capacity_kolom").update({ ...o, updated_at: now }).eq("line", k.line).eq("sisi", k.sisi));
      for (const [p, n] of partUbah) tugas.push(supabaseClient.from("loading_capacity_part").update({ per_jam: n, updated_at: now }).eq("part_number", p.part_number));
      if (upsert.length) tugas.push(supabaseClient.from("loading_capacity_isi").upsert(upsert, { onConflict: "periode,part_number,line,sisi" }));
      for (const h of hapus) tugas.push(supabaseClient.from("loading_capacity_isi").delete().eq("periode", this.lcPeriode).eq("part_number", h.p.part_number).eq("line", h.k.line).eq("sisi", h.k.sisi));
      const hasil = await Promise.all(tugas);
      const gagal = hasil.find((h) => h && h.error);
      if (gagal) {
        this.flash("Gagal simpan Loading Capacity: " + gagal.error.message + " -- data dimuat ulang.", true);
        await this.fetchLoadingCapacity();
      }
    },
    lcUndoKan() {
      const u = this.lcUndo.pop(); if (!u) return;
      this.lcRedo.push(u);
      this.lcTerapkan(u.map((x) => ({ r: x.r, c: x.c, n: x.lama })), "undo");
    },
    lcRedoKan() {
      const u = this.lcRedo.pop(); if (!u) return;
      this.lcUndo.push(u);
      this.lcTerapkan(u.map((x) => ({ r: x.r, c: x.c, n: x.n })), "redo");
    },
    lcDown(e) {
      if (e.button !== 0) return;
      const t = this._lcDari(e); if (!t) return;
      if (this.lcSedangEdit(t.r, t.c)) return;           // klik di dalam kotak yang sedang diketik
      e.preventDefault();
      if (this.lcEdit) { const x = this.lcEdit; this.lcSelesaiEdit(x.r, x.c); }
      if (e.shiftKey && this.lcSel) { this.lcSel.fr = t.r; this.lcSel.fc = t.c; this._lcWrap().focus({ preventScroll: true }); return; }
      this.lcPilih(t.r, t.c);
      this._lcSeret = true;
      const lepas = () => { this._lcSeret = false; window.removeEventListener("mouseup", lepas); };
      window.addEventListener("mouseup", lepas);
    },
    lcOver(e) {
      if (!this._lcSeret || !this.lcSel) return;
      const t = this._lcDari(e); if (!t) return;
      if (t.r !== this.lcSel.fr || t.c !== this.lcSel.fc) { this.lcSel.fr = t.r; this.lcSel.fc = t.c; }
    },
    lcDbl(e) {
      const t = this._lcDari(e); if (!t || !this.lcBisaIsiSel(t.r, t.c)) return;
      this.lcPilih(t.r, t.c);
      this.lcMulaiEdit(t.r, t.c);
    },
    _lcTeksBlok() {
      const g = this.lcRentang(); const out = [];
      for (let r = g.r1; r <= g.r2; r++) {
        const sel = [];
        for (let c = g.c1; c <= g.c2; c++) {
          const v = this.lcNilai(r, c);
          sel.push(typeof v === "number" ? this.lcTeks(v) : String(v == null ? "" : v));
        }
        out.push(sel.join("\t"));
      }
      return out.join("\r\n");
    },
    lcCopy(e) {
      if (this.lcEdit || !this.lcSel) return;            // sedang mengetik: salin bawaan browser
      e.preventDefault();
      e.clipboardData.setData("text/plain", this._lcTeksBlok());
    },
    lcCut(e) {
      if (this.lcEdit || !this.lcSel) return;
      e.preventDefault();
      e.clipboardData.setData("text/plain", this._lcTeksBlok());
      this.lcHapusBlok();
    },
    lcHapusBlok() {
      const g = this.lcRentang(); if (!g) return;
      const d = [];
      for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) d.push({ r, c, n: null });
      this.lcTerapkan(d);
    },
    // Angka hasil copy Excel. "1.200" / "12.500" (titik + tepat 3 angka) = ribuan,
    // selain itu mengikuti aturan tempel yang sama dengan grid lain di halaman ini.
    lcAngkaTempel(v) {
      const t = String(v == null ? "" : v).trim();
      if (/^\d{1,3}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ""));
      return this.pvNum(this.pvParsePasted(t));
    },
    lcPaste(e) {
      if (this.lcEdit || !this.lcSel) return;            // sedang mengetik: tempel ke dalam kotak
      e.preventDefault();
      if (!this.lcBisaEdit()) return;
      let data = ((e.clipboardData && e.clipboardData.getData("text/plain")) || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (data.endsWith("\n")) data = data.slice(0, -1);
      const grid = data.split("\n").map((b) => b.split("\t"));
      const dR = grid.length, dC = Math.max(...grid.map((b) => b.length));
      const g = this.lcRentang();
      const sR = g.r2 - g.r1 + 1, sC = g.c2 - g.c1 + 1;
      // Seperti Excel: blok tujuan lebih besar & kelipatan ukuran salinan -> salinan diulang.
      const ulang = (sR > dR || sC > dC) && sR % dR === 0 && sC % dC === 0;
      const tR = ulang ? sR : dR, tC = ulang ? sC : dC;
      const nb = this.lcJmlBaris(), nk = this.lcJmlKolom();
      const d = [];
      for (let i = 0; i < tR; i++) {
        const r = g.r1 + i; if (r >= nb) break;
        for (let j = 0; j < tC; j++) {
          const c = g.c1 + j; if (c >= nk) break;
          const v = (grid[i % dR] || [])[j % dC];
          if (v === undefined) continue;
          d.push({ r, c, n: this.lcAngkaTempel(v) });
        }
      }
      this.lcTerapkan(d);
      this.lcSel = { ar: g.r1, ac: g.c1, fr: Math.min(nb - 1, g.r1 + tR - 1), fc: Math.min(nk - 1, g.c1 + tC - 1) };
      this._lcWrap().focus({ preventScroll: true });
    },
    lcKey(e) {
      const k = e.key;
      const nb = this.lcJmlBaris(), nk = this.lcJmlKolom();
      // ---- Mode ketik ----
      if (this.lcEdit) {
        const x = this.lcEdit;
        if (k === "Enter" || k === "Tab" || k === "ArrowUp" || k === "ArrowDown") {
          e.preventDefault();
          this.lcSelesaiEdit(x.r, x.c);
          const d = k === "Tab" ? [0, e.shiftKey ? -1 : 1] : (k === "ArrowUp" || (k === "Enter" && e.shiftKey)) ? [-1, 0] : [1, 0];
          this.lcPilih(x.r + d[0], x.c + d[1]);
        } else if (k === "Escape") {
          e.preventDefault(); this.lcSelesaiEdit(x.r, x.c, true); this.lcPilih(x.r, x.c);
        }
        return;                                          // tombol lain: mengetik biasa
      }
      // ---- Mode pilih ----
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const kk = k.toLowerCase();
        if (kk === "z" && !e.shiftKey) { e.preventDefault(); this.lcUndoKan(); return; }
        if (kk === "y" || (kk === "z" && e.shiftKey)) { e.preventDefault(); this.lcRedoKan(); return; }
        if (kk === "a") { e.preventDefault(); this.lcSel = { ar: 0, ac: 0, fr: nb - 1, fc: nk - 1 }; return; }
      }
      if (!this.lcSel) return;
      const s = this.lcSel;
      const g = this.lcRentang(); const banyak = g.r1 !== g.r2 || g.c1 !== g.c2;
      const geser = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[k];
      if (geser && e.shiftKey) {
        e.preventDefault();
        s.fr = Math.max(0, Math.min(nb - 1, s.fr + geser[0])); s.fc = Math.max(0, Math.min(nk - 1, s.fc + geser[1]));
        const td = this._lcTd(s.fr, s.fc); if (td) td.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      if (geser || k === "Enter" || k === "Tab") {
        e.preventDefault();
        const d = geser || (k === "Tab" ? [0, e.shiftKey ? -1 : 1] : [e.shiftKey ? -1 : 1, 0]);
        this.lcPilih(s.fr + d[0], s.fc + d[1]); return;
      }
      if (k === "Delete" || k === "Backspace") { e.preventDefault(); this.lcHapusBlok(); return; }
      if (k === "Escape" && banyak) { this.lcPilih(s.fr, s.fc); return; }
      if (k === "F2") { e.preventDefault(); this.lcPilih(s.fr, s.fc); this.lcMulaiEdit(s.fr, s.fc); return; }
      // Langsung mengetik: isi lama diganti huruf yang diketik (seperti Excel).
      if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && this.lcBisaIsiSel(s.fr, s.fc)) {
        e.preventDefault();
        this.lcPilih(s.fr, s.fc);
        this.lcMulaiEdit(s.fr, s.fc, k);
      }
    },
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { loadingCapacityMixin };
