// The build fills in the version and the files, see vite.config.ts.
// Only the app shell is cached. Requests to /api never pass through here.
const CACHE = `shell-${'__VERSION__'}`
const FILES = ['__FILES__']

self.addEventListener('install', (event) => {
  self.skipWaiting()
  // "reload" goes past the browser cache, so that the parts of the shell always fit together.
  const requests = FILES.map((file) => new Request(file, { cache: 'reload' }))
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  if (request.method !== 'GET' || origin !== self.location.origin || pathname.startsWith('/api')) return
  if (request.mode === 'navigate') {
    // The network first: this is how a new version arrives.
    event.respondWith(fetch(request).catch(() => caches.match('/')))
  } else if (FILES.includes(pathname)) {
    event.respondWith(caches.match(pathname).then((cached) => cached ?? fetch(request)))
  }
})
