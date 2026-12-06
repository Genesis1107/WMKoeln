// ═══════════════════════════════════════════════════════════════
// Service Worker – WM Köln (Beerenweine, Weihnachtsmarkt Köln)
// Zweck: App-Start auch ohne Netz (z. B. im Lager).
// Scope: nur /WMKoeln/ – die Marktfahrer-App (/Marktabrechnung/) ist
// davon nicht betroffen und umgekehrt.
// Strategie:
//   · App-Seite (Navigation, index.html): Network-first mit Zeitlimit –
//     neue Versionen kommen sofort, ohne/schwaches Netz greift der Cache.
//   · Supabase-JS (CDN), Icons, Manifest: Cache-first mit
//     Hintergrund-Aktualisierung.
//   · Supabase-API: wird NIE angefasst (kein Cache, kein Intercept).
// Wichtig: Caches gelten für die ganze Domain genesis1107.github.io.
// Dieser Worker räumt deshalb NUR eigene Caches (Präfix "wmkoeln-") auf.
// ═══════════════════════════════════════════════════════════════
const PREFIX = 'wmkoeln-';
const CACHE = PREFIX + 'v0.13';
const NETZ_ZEITLIMIT_MS = 4000;
const SHELL = [
  './',
  './index.html',
  './wmkoeln.webmanifest',
  './wmkoeln-192.png',
  './wmkoeln-512.png',
  './wmkoeln-180.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        // nur eigene alte Versionen löschen – fremde Caches (Marktfahrer-App) bleiben
        keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Antwort im Cache ablegen (füllt den Cache auch neu, falls ein anderer
// Worker derselben Domain ihn gelöscht hat)
function ablegen(request, response) {
  if (!response || !(response.ok || response.type === 'opaque')) return;
  const kopie = response.clone();
  caches.open(CACHE).then((c) => c.put(request, kopie)).catch(() => {});
}

// Network-first mit Zeitlimit: bei hängendem Netz (1 Balken) nach
// NETZ_ZEITLIMIT_MS den Cache nehmen, die Netzantwort aktualisiert
// den Cache trotzdem im Hintergrund.
function netzZuerst(request, fallbackUrl) {
  return new Promise((resolve) => {
    let fertig = false;
    const ausCache = () => caches.match(request, { ignoreSearch: true })
      .then((r) => r || caches.match(fallbackUrl));
    const timer = setTimeout(() => {
      ausCache().then((r) => { if (r && !fertig) { fertig = true; resolve(r); } });
    }, NETZ_ZEITLIMIT_MS);
    fetch(request)
      .then((res) => {
        clearTimeout(timer);
        ablegen(request, res);
        if (!fertig) { fertig = true; resolve(res); }
      })
      .catch(() => {
        clearTimeout(timer);
        ausCache().then((r) => {
          if (fertig) return;
          fertig = true;
          resolve(r || new Response('Keine Verbindung und keine gespeicherte Fassung vorhanden.',
            { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
        });
      });
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname.endsWith('supabase.co')) return;

  // App-Seite: Network-first
  const istApp = e.request.mode === 'navigate'
    || (url.origin === self.location.origin && /\/WMKoeln\/(index\.html)?$/.test(url.pathname));
  if (istApp) {
    e.respondWith(netzZuerst(e.request, './index.html'));
    return;
  }

  // Shell-Dateien & CDN: Cache-first, im Hintergrund aktualisieren
  const istShell = url.origin === self.location.origin || url.hostname === 'cdn.jsdelivr.net';
  if (istShell) {
    e.respondWith(
      caches.match(e.request).then((treffer) => {
        const netz = fetch(e.request).then((res) => { ablegen(e.request, res); return res; }).catch(() => null);
        return treffer || netz.then((res) => res || new Response('', { status: 504 }));
      })
    );
  }
});
