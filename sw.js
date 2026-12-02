// Soundcheck service worker. Scope: /soundcheck/ (served from there).
// Strategy:
//  - app shell (index.html) → network-first, fall back to cache (offline).
//  - same-origin static assets (fonts, icons, manifest, design system) →
//    cache-first (they're effectively immutable).
//  - everything cross-origin (api.6minutes.club, the image proxy, CARTO tiles,
//    YouTube/SoundCloud SDKs, unpkg) → passthrough; we never cache live data.
// Bump VERSION to invalidate the shell cache on a meaningful release.
const VERSION = "sc-1796250485417";
const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./icons/icon-192.png",
  "./fonts/bricolage.woff2",
  "./fonts/inter.woff2",
  "./fonts/archivo.woff2",
];
const DATA = "sc-data";   // the last /api/day feed per date+city, so an installed app opens with gigs offline
// ponytail: one entry per date+city ever opened and never pruned (a few KB each); trim on activate if it grows.
// When the shell can't load at all (first launch offline, cache evicted).
const OFFLINE = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>soundcheck</title>' +
  '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#16102a;color:#fdf3ec;font:600 17px/1.4 system-ui,sans-serif;text-align:center;padding:24px">' +
  "You're offline. soundcheck will load when you're back online.</body>";

self.addEventListener("install", (e) => {
  // Cache shell files individually (not addAll) so one missing/renamed asset
  // can't fail the whole install.
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))
        // The hashed bundle (app.<hash>.js/.css) is named by build-seo, after this file
        // is written — so read its name out of the live shell instead of hard-coding it.
        .then(() => fetch("./").then((r) => r.text()).then((html) =>
          Promise.allSettled([...new Set(html.match(/\/app\.[0-9a-f]+\.(?:js|css)/g) || [])].map((u) => c.add(u))))
        ).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== DATA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // The day feed: network-first, last copy kept for offline. Everything else
  // cross-origin (API, CDN, tiles, players) passes straight through.
  if (url.pathname === "/api/day" && /(^|\.)soundcheck\.club$/.test(url.hostname)) {
    e.respondWith(fetch(req).then((r) => {
      if (r.ok) { const cp = r.clone(); caches.open(DATA).then((c) => c.put(req, cp)); }
      return r;
    }).catch(() => caches.open(DATA).then((c) => c.match(req)).then((hit) => hit || Response.error())));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Navigations: network-first (so updates land), cached shell when offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((r) => { const cp = r.clone(); caches.open(VERSION).then((c) => c.put("./index.html", cp)); return r; })
        .catch(() => caches.match("./index.html").then((hit) => hit ||
          new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })))
    );
    return;
  }

  // Static assets: cache-first, fill the cache on first hit.
  e.respondWith(
    caches.match(req).then((hit) =>
      hit || fetch(req).then((r) => {
        if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(req, cp)); }
        return r;
      }).catch(() => hit)
    )
  );
});

// ── Web Push: "an artist you follow announced a gig in your city" ──
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) {}
  e.waitUntil(self.registration.showNotification(d.title || "soundcheck", {
    body: d.body || "",
    icon: "./icons/icon-192.png",
    badge: "./icons/icon-192.png",
    data: { url: d.url || "./" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ("focus" in c) { c.navigate(url); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
