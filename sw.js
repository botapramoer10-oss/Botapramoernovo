const V = "bpm-v55";
const SHELL = ["./", "index.html", "manifest.webmanifest", "icon-192-v3.png", "icon-512-v3.png", "apple-touch-icon.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Rede primeiro (sempre a versão nova do site); sem internet, usa a cópia guardada.
self.addEventListener("fetch", e => {
  const r = e.request;
  const u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(r).then(res => { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); return res; })
      .catch(() => caches.match(r).then(m => m || caches.match("index.html")))
  );
});

// aviso de lançamento
self.addEventListener("push", e => {
  e.waitUntil(fetch("/api/push/latest", { cache: "no-store" }).then(r => r.json()).catch(() => ({})).then(m =>
    {
      const capa = m.id ? "/api/push/capa?id=" + encodeURIComponent(m.id) : "";
      return self.registration.showNotification("Lançamento na Bota pra Moer", {
        body: m.t ? m.t + (m.a ? " – " + m.a : "") : "Tem música nova no site.",
        icon: capa || "/icon-192-v5.png", image: capa || undefined, badge: "/icon-192-v5.png", tag: "lancamento", renotify: true
      });
    }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(l => l.length ? l[0].focus() : self.clients.openWindow("/")));
});
