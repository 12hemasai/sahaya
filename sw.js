"use strict";

const CACHE_NAME = "sahaya-shell-v37";
const APP_SHELL = ["/", "/style.css", "/app.js", "/i18n.js", "/reminder-intents.js", "/sos-links.js", "/manifest.webmanifest", "/icon.svg"];
const AUDIO_MANIFEST = "/audio/manifest.json";

// Pre-recorded voice clips listed in /audio/manifest.json are cached at install so VANI's
// fixed phrases play offline. Missing or failed clips never block installation.
async function cacheVoiceClips(cache) {
  try {
    const response = await fetch(`${AUDIO_MANIFEST}?__sahaya=${CACHE_NAME}`, { cache: "reload" });
    if (!response.ok) return;
    await cache.put(AUDIO_MANIFEST, response.clone());
    const manifest = await response.json();
    const files = Object.values(manifest?.phrases || {}).filter((file) => /^[a-z0-9][a-z0-9-]{0,80}\.mp3$/.test(file));
    await Promise.all(files.map(async (file) => {
      try {
        const clip = await fetch(`/audio/${file}`);
        if (clip.ok) await cache.put(`/audio/${file}`, clip);
      } catch { /* cached later on first use */ }
    }));
  } catch { /* no manifest yet */ }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      for (const path of APP_SHELL) {
        const response = await fetch(`${path}?__sahaya=${CACHE_NAME}`, { cache: "reload" });
        if (!response.ok) throw new Error(`Could not cache app shell file: ${path}`);
        await cache.put(path, response);
      }
      await cacheVoiceClips(cache);
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("sahaya-shell-") && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function networkFirst(event, cacheKey) {
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok && response.type === "basic") {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)));
      }
      return response;
    }).catch(() => caches.match(cacheKey)),
  );
}

// Audio elements often ask for a byte range; answer it from the full cached clip so clips play offline.
async function rangeResponse(request, response) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  if (!match) return response;
  const body = await response.arrayBuffer();
  const size = body.byteLength;
  const start = match[1] === "" ? Math.max(0, size - Number(match[2] || 0)) : Number(match[1]);
  const end = match[1] !== "" && match[2] !== "" ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "audio/mpeg",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}

function voiceClip(event, pathname) {
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    let cached = await cache.match(pathname);
    if (!cached) {
      const response = await fetch(pathname);
      if (!response.ok) return response;
      await cache.put(pathname, response.clone());
      cached = response;
    }
    return event.request.headers.has("range") ? rangeResponse(event.request, cached) : cached;
  })());
}

function cacheFirst(event) {
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (response.ok && response.type === "basic") {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)));
      }
      return response;
    })),
  );
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Voice clips: the manifest is checked online first (new recordings), clips come from the cache.
  if (url.pathname === AUDIO_MANIFEST) return networkFirst(event, AUDIO_MANIFEST);
  if (url.pathname.startsWith("/audio/")) return voiceClip(event, url.pathname);

  const isAppShell =
    url.pathname === "/" ||
    url.pathname === "/index.html" ||
    url.pathname === "/style.css" ||
    url.pathname === "/app.js" ||
    url.pathname === "/reminder-intents.js" ||
    url.pathname === "/sos-links.js" ||
    url.pathname === "/i18n.js";
  if (isAppShell) return networkFirst(event, url.pathname === "/" ? "/" : url.pathname);
  cacheFirst(event);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const appClient = clients.find((client) => new URL(client.url).origin === self.location.origin);
      if (appClient) return appClient.focus();
      return self.clients.openWindow("/");
    }),
  );
});
