// =========================================================
// Service Worker — bikin app bisa di-"install" ke homescreen HP
// + cache tampilan (shell) supaya buka app tetap cepat walau
// sinyal di lapangan lemah. Data tetap butuh koneksi (via Supabase),
// ini cuma men-cache HTML/CSS/JS-nya, bukan data produksi.
// =========================================================
// Naikkan versi ini tiap ada perubahan besar supaya cache lama dibuang.
const CACHE_NAME = "v498-sw-cepat";
// Berkas dari luar (font Google, CDN) disimpan terpisah: alamatnya
// sudah memuat nomor versi, jadi tidak perlu dibuang tiap rilis.
const CACHE_LUAR = "luar-v1";
const HOST_LUAR = ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net", "esm.sh"];

// Halaman yang dipakai di lapangan (tablet Input Produksi). Saat
// service worker baru dipasang, halaman ini DAN semua script/CSS yang
// dipanggilnya (persis dengan ?v=... -nya) ikut disimpan di perangkat,
// jadi pembukaan pertama pun tidak perlu menunggu internet.
const HALAMAN_LAPANGAN = [
  "/login.html",
  "/input-produksi.html",
  "/input-attendance.html",
  "/machines/e-02.html",
  "/machines/e-03.html",
  "/machines/e-04.html",
  "/machines/e-05.html",
  "/machines/e-06.html",
  "/machines/e-07.html",
];

const SHELL_FILES = [
  "/login.html",
  "/index.html",
  "/dashboard-exhaust.html",
  "/input-produksi.html",
  "/input-attendance.html",
  "/data-dashboard.html",
  "/perencanaan-produksi.html",
  "/dashboard-line.html",
  "/dekidaka-line.html",
  "/assets/dashboard-line.js",
  "/data-karyawan.html",
  "/pengaturan.html",
  "/data-mentah.html",
  "/andon.html",
  "/reset-password.html",
  "/manifest.json",
  "/assets/style.css",
  "/assets/plan-mesin.css",
  "/assets/supabaseClient.js",
  "/assets/cuti-jatah.js",
  "/assets/pengaturan.js",
  "/assets/realtime.js",
  "/assets/utils.js",
  "/assets/dashboard-exhaust.css",
  "/assets/dashboard-exhaust.js",
  "/assets/produksi-join.js",
  "/assets/stock-balance.js",
  "/assets/plan-produksi.js",
  "/assets/loading-capacity.js",
  "/assets/plan-result.js",
  "/assets/machine-page.js",
  "/assets/andon.js",
  "/machines/e-02.html",
  "/machines/e-03.html",
  "/machines/e-04.html",
  "/machines/e-05.html",
  "/machines/e-06.html",
  "/machines/e-07.html",
  // Pustaka luar (Alpine, Supabase, Chart.js, dll) sekarang disimpan di
  // server sendiri. Dulu diambil dari cdn.jsdelivr.net dan TIDAK ikut
  // tersimpan di sini -- service worker sengaja melewati domain lain --
  // sehingga saat jaringan putus halaman bisa blank total karena Alpine
  // tidak pernah jalan. Dengan ikut dicache, app benar-benar bisa dibuka
  // tanpa jaringan.
  "/assets/vendor/alpine-3.17.5.min.js",
  "/assets/vendor/supabase-2.119.2.js",
  "/assets/vendor/chart-4.6.2.umd.min.js",
  "/assets/vendor/chartjs-plugin-datalabels-2.2.0.min.js",
  "/assets/vendor/xlsx-0.18.5.full.min.js",
  "/assets/vendor/jspdf-2.5.1.umd.min.js",
  "/assets/vendor/html2canvas-1.4.1.min.js",
  "/assets/vendor/pusher-8.4.0.min.js",
];

// Ambil daftar script/CSS yang dipanggil sebuah halaman (src="..." / href="...").
function berkasDipanggil(html, halaman) {
  const out = new Set();
  const re = /<(?:script|link)\b[^>]*?(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1];
    if (!/\.(js|css)(\?|$)/i.test(raw)) continue;
    try {
      const u = new URL(raw, self.location.origin + halaman);
      if (u.origin === self.location.origin) out.add(u.pathname + u.search);
    } catch (e) {}
  }
  return [...out];
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // pakai allSettled supaya 1 file gagal tidak gagalkan semua
    await Promise.allSettled(SHELL_FILES.map((f) => cache.add(f)));
    await Promise.allSettled(HALAMAN_LAPANGAN.map(async (hal) => {
      const res = await fetch(hal, { cache: "no-cache" });
      if (!res.ok) return;
      await cache.put(hal, res.clone());
      const daftar = berkasDipanggil(await res.text(), hal);
      await Promise.allSettled(daftar.map((b) => cache.add(new Request(b, { cache: "no-cache" }))));
    }));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== CACHE_LUAR).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Strategi (supaya cepat di lapangan walau sinyal lemah):
//  - Berkas aplikasi sendiri (HTML/JS/CSS/gambar): kalau sudah tersimpan di
//    perangkat, LANGSUNG dipakai dari perangkat (tidak menunggu internet),
//    sambil diam-diam mengambil versi terbaru di belakang untuk pembukaan
//    berikutnya. Belum tersimpan -> ambil dari internet lalu disimpan.
//    Rilis baru (CACHE_NAME naik) -> simpanan lama dibuang & diisi ulang,
//    jadi semua berkas selalu dari versi yang sama.
//  - Font Google & CDN (alamat berversi): disimpan sekali, dipakai seterusnya.
//  - Request ke Supabase / Apps Script / domain lain: TIDAK disentuh sama
//    sekali -- data produksi tetap langsung (realtime) ke server.
function simpan(cacheNama, req, res) {
  if (res && (res.ok && res.status === 200 && (res.type === "basic" || res.type === "cors") || res.type === "opaque")) {
    const copy = res.clone();
    caches.open(cacheNama).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Font Google & CDN berversi: pakai simpanan, ambil dari internet hanya sekali.
  if (url.origin !== self.location.origin) {
    if (!HOST_LUAR.includes(url.hostname)) return;   // Supabase dll: tidak disentuh
    event.respondWith(
      caches.open(CACHE_LUAR).then((c) => c.match(req)).then((ada) =>
        ada || fetch(req).then((res) => simpan(CACHE_LUAR, req, res))
      )
    );
    return;
  }
  if (url.pathname === "/service-worker.js") return;

  // Ambil versi terbaru dari server (di belakang layar kalau sudah ada simpanan).
  // cache: "no-cache" -> selalu tanya server, bukan salinan lama di cache browser.
  const baru = fetch(req, { cache: "no-cache" }).then((res) => simpan(CACHE_NAME, req, res));
  event.waitUntil(baru.then(() => {}, () => {}));
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const ada = await cache.match(req);
    if (ada) return ada;                       // langsung dari perangkat, tidak menunggu internet
    try {
      return await baru;
    } catch (e) {
      // Offline & belum ada simpanan persis: coba versi lain dari alamat yang sama
      // (mis. halaman mesin dibuka dengan ?tab=...).
      const mirip = await cache.match(req, { ignoreSearch: true });
      return mirip || Response.error();
    }
  })());
});

// Notifikasi Andon diketuk -> buka / fokuskan halaman Andon
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/andon.html";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.includes("/andon") && "focus" in c) return c.focus();
      }
      return self.clients.openWindow ? self.clients.openWindow(url) : null;
    })
  );
});

// ===== Notifikasi push Andon (dikirim Edge Function andon-push) =====
// Tetap muncul walau layar HP mati/terkunci & halaman Andon tertutup.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: "Andon", body: event.data ? event.data.text() : "" }; }
  const judul = d.title || "📞 Panggilan Andon";
  event.waitUntil(self.registration.showNotification(judul, {
    body: d.body || "",
    tag: d.tag || "andon",
    renotify: true,                 // bunyi & getar lagi walau tag sama
    requireInteraction: true,       // tidak hilang sendiri sampai disentuh
    icon: "/assets/icons/icon-192.png",
    badge: "/assets/icons/icon-192.png",
    vibrate: [900, 300, 900, 300, 900, 300, 900],
    data: { url: d.url || "/andon.html" },
  }));
});