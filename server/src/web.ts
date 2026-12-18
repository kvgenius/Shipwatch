// What the server does to a request and to the report page, as plain functions so they can be tested without a socket.

import { boardCss, boardScript } from './boardPage'
import { ICONS } from './icons.generated'

/** The page's own security policy has `default-src 'none'`, which also forbids fetch and the event stream; allow this server only. */
const CSP_FROM = "default-src 'none';"
const CSP_TO = "default-src 'none'; connect-src 'self'; worker-src 'self';"

/**
 * The browser side of the buttons and live updates. Runs before the report's own script and gives it what Electron's
 * preload script gives the desktop app: `window.shipwatch` (what the buttons call) and the live updates (the server
 * sends `{m, a}` and this calls `window.shipwatchLive[m](...a)`, the same entry points the app drives).
 */
const bridgeScript = (allowActions: boolean): string => `
(function () {
  var post = function (path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shipwatch': '1' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json() })
  }
  // Merge and Close ask first (the server describes what will happen), then repeat the request with the answer.
  var act = function (path) {
    return function (repo, number) {
      return post(path, { repo: repo, number: number }).then(function (first) {
        if (!first.ask) return first
        if (!window.confirm(first.ask.title + '\\n\\n' + first.ask.detail)) return { ok: false, message: 'Cancelled.' }
        return post(path, { repo: repo, number: number, confirmed: true })
      })
    }
  }
  var bridge = {
    fetchNow: function () { return post('/api/fetch-now') },
    // The Catalog tab: keep a repo's notes on the server, and read the repos from GitHub now.
    saveCatalogMeta: function (id, meta) { return post('/api/catalog/save', { id: id, meta: meta }) },
    syncCatalog: function () { return post('/api/catalog/sync') }
  }
  ${allowActions ? "bridge.mergePr = act('/api/merge'); bridge.closePr = act('/api/close')" : ''}
  window.shipwatch = bridge
  if (!window.EventSource) return
  var source = new EventSource('/events')
  source.onmessage = function (e) {
    try {
      var msg = JSON.parse(e.data)
      var live = window.shipwatchLive
      if (live && typeof live[msg.m] === 'function') live[msg.m].apply(live, msg.a)
    } catch (err) { /* a bad message is skipped */ }
  }
})()
`

/** The report page as the server hands it out: the page's own policy loosened for this server, and the bridge ahead of its script. */
export const servePage = (html: string, allowActions: boolean): string => {
  const withPolicy = html.replace(CSP_FROM, CSP_TO)
  const marker = '<script>window.SHIPWATCH_DATA='
  // The Agent Board's styles and script ride along: the report's own Agent Board tab draws the board into the page.
  const styled = withPolicy.replace('</head>', `<style>${boardCss}</style></head>`)
  const script = `<script>${bridgeScript(allowActions)}</script><script>${boardScript}</script>`
  const at2 = styled.indexOf(marker)
  return at2 < 0 ? styled.replace('</body>', `${script}</body>`) : `${styled.slice(0, at2)}${script}${styled.slice(at2)}`
}

/** The report page's own colour, so the browser bar and the home-screen splash match it. */
const THEME_COLOR = '#0d1117'

/**
 * Where each home-screen file is served and what it is. `/favicon.ico` and `/apple-touch-icon.png` are what browsers ask for with no tag at all.
 *
 * The pages and manifests point at the `-v2` paths. iOS keeps its own cache of touch icons by URL, and deleting the home-screen app does not
 * clear it, so after the icon artwork changed a re-added app still got the old picture. A new URL is the one thing that always gets a fresh
 * fetch: whenever the artwork changes again, bump the suffix here, in `HEAD_TAGS`, the manifest, and the board manifest (boardPage.ts).
 * The unversioned paths stay as aliases for anything that has them saved.
 */
const ICON_ROUTES: Readonly<Record<string, string>> = {
  '/icons/favicon-32-v2.png': 'favicon-32',
  '/icons/apple-touch-icon-v2.png': 'apple-touch-icon',
  '/icons/icon-192-v2.png': 'icon-192',
  '/icons/icon-512-v2.png': 'icon-512',
  '/icons/maskable-512-v2.png': 'maskable-512',
  '/icons/favicon-32.png': 'favicon-32',
  '/favicon.ico': 'favicon-32',
  '/icons/apple-touch-icon.png': 'apple-touch-icon',
  '/apple-touch-icon.png': 'apple-touch-icon',
  '/icons/icon-192.png': 'icon-192',
  '/icons/icon-512.png': 'icon-512',
  '/icons/maskable-512.png': 'maskable-512',
}

/** The icon served at `path` as PNG bytes, or undefined when there is none. */
export const iconFor = (path: string): Buffer | undefined => {
  const name = ICON_ROUTES[path]
  const base64 = name === undefined ? undefined : ICONS[name]
  return base64 === undefined ? undefined : Buffer.from(base64, 'base64')
}

/** The web app manifest: what "Add to Home Screen" and "Install app" read (name, icons, how to open it). */
export const manifestJson = (): string =>
  JSON.stringify({
    name: 'Shipwatch',
    short_name: 'Shipwatch',
    description: 'GitHub builds and pull requests on one page.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: THEME_COLOR,
    theme_color: THEME_COLOR,
    icons: [
      { src: '/icons/icon-192-v2.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  })

const HEAD_TAGS =
  '<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32-v2.png">' +
  '<link rel="apple-touch-icon" href="/icons/apple-touch-icon-v2.png">' +
  '<link rel="manifest" href="/manifest.webmanifest">' +
  `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_COLOR}">` +
  '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">' +
  '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">' +
  '<meta name="apple-mobile-web-app-title" content="Shipwatch">'

/**
 * Makes any page this server hands out installable: the icon, manifest and colour tags in its head, and the page's
 * policy opened just enough for them (this server's own icons and manifest, nothing else). Run last, on every page
 * (the report, the loading page and the error page), so the home-screen icon never depends on which one was open.
 */
export const withHomeScreen = (html: string): string => {
  const withTags = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">${HEAD_TAGS}`)
  const hasImgSrc = /img-src /.test(withTags)
  const opened = withTags.replace("default-src 'none';", `default-src 'none'; manifest-src 'self';${hasImgSrc ? '' : " img-src 'self';"}`)
  return opened.replace("img-src data:", "img-src 'self' data:")
}

/** One message on the event stream. */
export const eventLine = (method: string, args: readonly unknown[]): string => `data: ${JSON.stringify({ m: method, a: args })}\n\n`

export type Verdict = { ok: true } | { ok: false; status: number; message: string }

/**
 * Whether a request that changes something may go ahead. The server is reached from the tailnet through
 * `tailscale serve`, but a web page open in the same browser could still try to post to it, so a request must carry
 * the header only this page sends (a cross-site page cannot add it without a permission check the server refuses)
 * and, when the browser says where it came from, that must be this server's own address.
 */
export const checkWrite = (req: { method: string; header: (name: string) => string | undefined }): Verdict => {
  if (req.method !== 'POST') return { ok: false, status: 405, message: 'POST only.' }
  if (req.header('x-shipwatch') !== '1') return { ok: false, status: 403, message: 'Missing the Shipwatch header.' }
  const origin = req.header('origin')
  if (origin !== undefined) {
    let host: string
    try {
      host = new URL(origin).host
    } catch {
      return { ok: false, status: 403, message: 'Bad origin.' }
    }
    const own = [req.header('x-forwarded-host'), req.header('host')].filter((h): h is string => !!h)
    if (!own.includes(host)) return { ok: false, status: 403, message: 'This request came from another site.' }
  }
  return { ok: true }
}
