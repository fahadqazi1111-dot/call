/* ============================================================
 * CALL — offline service worker (native app only)
 * callapp.in registers this ONLY inside the CALL Capacitor app
 * (Android/iOS WebView). Website visitors never register it, so
 * the web version keeps its normal online-only behaviour.
 *
 * Goal: the app shell (HTML documents, static assets, RSC payloads)
 * loads even with zero connectivity, so the SPA can boot from
 * cache, hydrate IndexedDB-cached chats/messages and feel like a
 * native offline app — never the raw "Web page not available".
 *
 * Strategies:
 *  - navigation (HTML)      → network-first, cached copy on failure,
 *                             final fallback to any cached shell ("/")
 *  - static assets           → cache-first (content-hashed, immutable)
 *  - RSC / other same-origin GET → network-first, cached fallback
 *  - /api/* and cross-origin → untouched (never fake server data)
 * ============================================================ */

const VERSION = 'call-offline-v2'
const SHELL_CACHE = `${VERSION}-shell`
const ASSET_CACHE = `${VERSION}-assets`
const DOC_CACHE = `${VERSION}-docs`

const KNOWN_ASSET_PREFIXES = ['/_next/static/', '/logo', '/gifts/', '/sounds/', '/favicon', '/call-app-bridge.js']

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))
      // Prime the app-shell caches: the FIRST session usually registers the
      // SW after the initial document + chunks already loaded (before the SW
      // controlled the page), so both caches would otherwise stay empty
      // until the next navigation. Warm them now — every offline relaunch can
      // then boot the full SPA.
      try {
        const docs = await caches.open(DOC_CACHE)
        const assets = await caches.open(ASSET_CACHE)
        const shellPaths = ['/', '/chats', '/calls', '/rooms', '/live', '/contacts', '/profile', '/login']
        await Promise.all(
          shellPaths.map(async (path) => {
            try {
              const res = await fetch(path, { credentials: 'same-origin', redirect: 'follow' })
              if (res && res.ok) await docs.put(path, res)
            } catch (e) {
              /* offline already — retry next activate */
            }
          })
        )
        // The site-served Capacitor bridge fallback MUST be cached — the
        // app's native Google sign-in / contacts / push-tap depend on it,
        // including relaunches while offline.
        try {
          const bridgeRes = await fetch('/call-app-bridge.js', { credentials: 'same-origin' })
          if (bridgeRes && bridgeRes.ok) {
            const variants = assetUrlVariants(new URL('/call-app-bridge.js', self.location.origin))
            await Promise.all(variants.map((v) => assets.put(v, bridgeRes.clone())))
          }
        } catch (e) {
          /* best-effort */
        }
        // Extract every /_next/ asset referenced by the cached shell HTML and
        // cache those chunks too (they never pass through the SW otherwise).
        try {
          const docKeys = await docs.keys()
          const seen = new Set()
          for (const req of docKeys) {
            const res = await docs.match(req)
            if (!res) continue
            const html = await res.clone().text()
            const urls = (html.match(/\/_next\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+/g) || []).map((u) =>
              u.replace(/["'<>)\s\\]+$/, '')
            )
            for (const u of urls) {
              if (seen.has(u)) continue
              seen.add(u)
              try {
                const r = await fetch(u, { credentials: 'same-origin' })
                if (r && r.ok) {
                  const variants = assetUrlVariants(new URL(u, self.location.origin))
                  await Promise.all(variants.map((v) => assets.put(v, r.clone())))
                }
              } catch (e) {
                /* best-effort */
              }
            }
          }
        } catch (e) {
          /* best-effort */
        }
      } catch (e) {
        /* priming is best-effort */
      }
      await self.clients.claim()
    })()
  )
})

function isStaticAsset(url) {
  return KNOWN_ASSET_PREFIXES.some((p) => url.pathname.startsWith(p)) || url.pathname.startsWith('/_next/')
}

/** Next.js dev/build chunk URLs can appear HTML-ENCODED or DECODED
 *  (e.g. %5Broot-of-the-server%5D vs [root-of-the-server]) — cache and
 *  match BOTH forms so lookups never miss on encoding. */
function assetUrlVariants(url) {
  const set = new Set()
  try {
    set.add(url.href)
    const decoded = decodeURIComponent(url.pathname + url.search)
    set.add(new URL(decoded, self.location.origin).href)
    set.add(new URL(encodeURIComponent(decoded).replace(/%2F/g, '/'), self.location.origin).href)
  } catch (e) {
    /* ignore */
  }
  return [...set]
}

/** Any cached HTML document of the app shell — every AppRoot route serves
 *  the same component tree, so any cached document can boot the SPA. */
async function anyCachedDocument() {
  const cache = await caches.open(DOC_CACHE)
  const keys = await cache.keys()
  const order = ['/', '/chats', '/login', '/profile']
  for (const path of order) {
    const hit = keys.find((r) => new URL(r.url).pathname === path)
    if (hit) return cache.match(hit)
  }
  return keys.length ? cache.match(keys[0]) : null
}

async function cacheClone(cacheName, request, response) {
  try {
    const cache = await caches.open(cacheName)
    cache.put(request, response.clone())
  } catch (e) {
    /* quota / private mode — ignore */
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  // Never touch cross-origin or the API — the app-layer IndexedDB cache
  // owns the data story and API responses must never be replayed stale.
  if (url.origin !== self.location.origin) return
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return

  // --- static assets: cache-first ---
  if (isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const assets = await caches.open(ASSET_CACHE)
        let hit = null
        for (const v of assetUrlVariants(url)) {
          hit = await assets.match(v, { ignoreSearch: true })
          if (hit) break
        }
        if (hit) return hit
        try {
          const res = await fetch(req)
          if (res && res.ok) {
            const variants = assetUrlVariants(url)
            await Promise.all(variants.map((v) => assets.put(v, res.clone())))
            return res
          }
          return res
        } catch (e) {
          return new Response('', { status: 504 })
        }
      })()
    )
    return
  }

  // --- documents (navigations) & RSC payloads: network-first ---
  const isNavigation = req.mode === 'navigate'
  const isRSC = req.headers.has('RSC') || url.searchParams.has('_rsc')
  if (!isNavigation && !isRSC) return

  event.respondWith(
    (async () => {
      try {
        const res = await fetch(req)
        if (res && res.ok) return cacheClone(DOC_CACHE, req, res)
        return res
      } catch (e) {
        // offline — fall back to the exact cached response, then any shell
        if (isNavigation) {
          const docs = await caches.open(DOC_CACHE)
          const exact = await docs.match(req)
          if (exact) return exact
          const shell = await anyCachedDocument()
          if (shell) return shell
          return new Response(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
              '<title>CALL</title><style>body{font-family:system-ui;background:#0B1B40;color:#fff;display:flex;height:100vh;align-items:center;justify-content:center;margin:0}p{text-align:center;padding:0 24px;font-size:14px}</style></head>' +
              '<body><p>Cannot connect to the internet.<br>Connect to Wi&#8209;Fi or mobile data and reopen CALL.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          )
        }
        // RSC payload miss — the app layer skips soft navigation while
        // offline (see urlRouter), so this only affects exotic flows.
        return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } })
      }
    })()
  )
})
