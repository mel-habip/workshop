// Minimal service worker: makes the app installable and fast to open.
// Static files are network-first with a cache fallback when offline. /api/ is never touched.
const CACHE = 'workshop-v1';
const SHELL = ['/', '/index.html', '/css/app.css', '/js/core.js', '/js/main.js', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(networkFirst(event.request));
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request))
      ?? (request.mode === 'navigate' ? await cache.match('/index.html') : undefined)
      ?? Response.error();
  }
}

/* ---------- Notifications (server/notify.js sends, this shows) ---------- */

const ICON = '/icons/curls-192.png';

self.addEventListener('push', (event) => {
  let n = {};
  try { n = event.data.json(); } catch { /* shown with the fallback text: Chrome requires something visible */ }
  event.waitUntil(show(n));
});

async function show(n) {
  // The rest timer is already on screen while the app is open. (Chrome allows showing nothing only then.)
  if (n.kind === 'rest' && (await self.clients.matchAll({ type: 'window' })).some((c) => c.visibilityState === 'visible')) return;
  await self.registration.showNotification(n.title || "Mel's Workshop", {
    body: n.body || '',
    tag: n.tag || 'workshop',
    renotify: true, // a new one with the same tag replaces the old one but still alerts
    icon: ICON,
    data: { url: n.url || '/', date: n.date },
    actions: n.fast ? [{ action: 'fast', title: "I'm fasting" }] : [],
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, date } = event.notification.data || {};
  event.waitUntil(event.action === 'fast' ? markFasted(date) : openApp(url || '/'));
});

async function openApp(url) {
  const [client] = await self.clients.matchAll({ type: 'window' });
  if (!client) return self.clients.openWindow(url);
  try {
    await client.navigate(url);
    return await client.focus();
  } catch {
    return self.clients.openWindow(url);
  }
}

const send = (method, path, body) => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The fasting button works without opening the app. If the laptop can't be reached (Tailscale off) or the
// day has food after all, open the Food screen instead of pretending it worked.
async function markFasted(date) {
  try {
    const res = await send('PUT', `/api/food/day/${date}`, { fasted: true });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await send('POST', '/api/notify/seen', {});
    await self.registration.showNotification('🌙 Marked as a fasted day', { tag: 'meals', icon: ICON, silent: true, data: { url: '/#food' } });
  } catch {
    await openApp('/#food');
  }
}

// Chrome replaced the subscription: tell the server the new address.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const { public_key: key } = await (await fetch('/api/notify')).json();
    const sub = event.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await send('POST', '/api/notify/subscribe', { subscription: sub.toJSON() });
  })());
});
