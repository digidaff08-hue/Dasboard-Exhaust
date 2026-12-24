// =========================================================
// Service Worker — bikin app bisa di-"install" ke homescreen HP
// + cache tampilan (shell) supaya buka app tetap cepat walau
// sinyal di lapangan lemah. Data tetap butuh koneksi (via Supabase),
// ini cuma men-cache HTML/CSS/JS-nya, bukan data produksi.
// =========================================================
// Naikkan versi ini tiap ada perubahan besar supaya cache lama dibuang.
const CACHE_NAME = "v491-sidebar-huruf";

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

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // pakai addAll dengan catch supaya 1 file gagal tidak gagalkan semua
      Promise.allSettled(SHELL_FILES.map((f) => cache.add(f)))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Strategi: network-first untuk HTML (supaya selalu dapat versi terbaru kalau
// online), fallback ke cache kalau offline. Untuk request ke Supabase
// (data produksi/downtime) TIDAK di-cache — harus selalu langsung ke server.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Jangan campur tangan request ke Supabase / domain lain
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== "GET") return;

  event.respondWith(
    // cache: "no-cache" -> selalu tanya server dulu (bukan memakai salinan lama di cache browser/aplikasi terinstal)
    fetch(event.request, { cache: "no-cache" })
      .then((response) => {
        // Cuma simpan respons sukses penuh (200). Dulu halaman error (404/500)
        // ikut tersimpan dan bisa muncul saat offline; respons 206 (partial,
        // mis. file .stl dimuat sebagian) juga bikin cache.put() error.
        if (response.ok && response.status === 200 && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || Response.error())
      )
  );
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