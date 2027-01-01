"use strict";

const CACHE_NAME = "apex-grand-prix-v2";
const APP_SHELL = ["/", "/index.html", "/styles.css", "/game.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith("apex-grand-prix-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !APP_SHELL.includes(url.pathname)
  ) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, copy))
          );
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(url.pathname);
        if (cached) return cached;
        if (request.mode === "navigate") {
          return caches.match("/index.html");
        }
        return Response.error();
      })
  );
});
