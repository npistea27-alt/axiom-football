const CACHE = "axiom-football-shell-v33";
const CORE = [
  "./",
  "./index.html",
  "./styles.css",
  "./config.js",
  "./app.js",
  "./pwa-analytics.js",
  "./engine/bootstrap.js",
  "./engine/match-analysis.js",
  "./engine/manual-model.js",
  "./engine/dashboard-metrics.js",
  "./engine/odds-comparison.js",
  "./engine/team-strength.js",
  "./engine/team-resolver.js",
  "./engine/historical-browser.js",
  "./engine/metrics.js",
  "./engine/historical-store.js",
  "./engine/historical-ingestion.js",
  "./engine/budget-ledger.js",
  "./engine/validate-historical-data.js",
  "./engine/manual-import.js",
  "./engine/match-stats-schema.js",
  "./engine/market-models.js",
  "./engine/market-catalog.js",
  "./engine/match-report.js",
  "./engine/report-export.js",
  "./engine/report-request.js",
  "./engine/report-intake.js",
  "./engine/leagues.js",
  "./engine/report-log.js",
  "./engine/time-zone.js",
  "./engine/family-validation.js",
  "./engine/dataset-store.js",
  "./engine/ingestion-manifest.js",
  "./engine/backtest.js",
  "./engine/model-validation.js",
  "./engine/dixon-coles.js",
  "./engine/form-model.js",
  "./engine/value-engine.js",
  "./manifest.webmanifest",
  "./assets/icon.svg",
  "./assets/icon-180.png",
  "./assets/favicon.ico",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/logo.svg",
  "./assets/ball-mark.svg"
];

const NETWORK_FIRST_EXT = /\.(?:html|js|css|webmanifest)$/i;

self.addEventListener("install", (event) => {
  self.skipWaiting();
  // addAll aborta la instalación entera si un solo recurso falla o se repite.
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.allSettled(CORE.map((entry) => cache.add(entry))))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    // Solo una navegación puede caer al shell: devolver HTML como JS o CSS
    // convierte un fallo de red en un error de sintaxis del motor.
    if (request.mode === "navigate") {
      const shell = await cache.match("./index.html");
      if (shell) return shell;
    }
    return Response.error();
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  const isNavigation = event.request.mode === "navigate";
  const isShellFile = url.pathname.endsWith("/") || NETWORK_FIRST_EXT.test(url.pathname);

  if (isNavigation || isShellFile) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  event.respondWith(cacheFirst(event.request));
});
