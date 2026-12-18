import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createService, realDeps } from './service'
import type { ServiceDeps } from './service'
import { readSettings } from './settings'
import type { ServerSettings } from './settings'
import { checkWrite, eventLine, iconFor, manifestJson, servePage, withHomeScreen } from './web'
import { cleanCatalog, mergeRepos } from '../../src/core/catalog'
import type { GhRepo } from '../../src/core/catalog'

const ghRepo = (id: string): GhRepo => {
  const [owner, name] = id.split('/') as [string, string]
  return { id, owner, name, description: '', isPrivate: false, language: '', url: `https://github.com/${id}`, isArchived: false, isFork: false, pushedAt: 0, updatedAt: 0 } as unknown as GhRepo
}

test('settings: loopback only, sensible defaults, bad values refused with a plain message', () => {
  const s = readSettings({})
  assert.equal(s.host, '127.0.0.1')
  assert.equal(s.port, 8780)
  assert.equal(s.dataDir, '/var/lib/shipwatch')
  assert.equal(s.allowActions, false)
  assert.equal(readSettings({ SHIPWATCH_ALLOW_ACTIONS: '1' }).allowActions, true)
  assert.equal(readSettings({ SHIPWATCH_HOST: '::1' }).host, '::1')
  assert.throws(() => readSettings({ SHIPWATCH_HOST: '0.0.0.0' }), /loopback/)
  assert.doesNotThrow(() => readSettings({ SHIPWATCH_HOST: '0.0.0.0', SHIPWATCH_ALLOW_NON_LOOPBACK: '1' }))
  assert.throws(() => readSettings({ SHIPWATCH_PORT: '80' }), /1024/)
  assert.throws(() => readSettings({ SHIPWATCH_PORT: 'abc' }), /1024/)
})

const REPORT =
  '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:"></head>' +
  '<body><div id="app"></div><script>window.SHIPWATCH_DATA={}</script><script>/* client */</script></body></html>'

test('the served page lets the page reach this server only, and the bridge comes before the report script', () => {
  const page = servePage(REPORT, false)
  assert.match(page, /default-src 'none'; connect-src 'self';/)
  assert.ok(page.indexOf('window.shipwatch = bridge') < page.indexOf('window.SHIPWATCH_DATA'))
  assert.ok(!page.includes('bridge.mergePr ='), 'no Merge or Close without the setting')
  const withActions = servePage(REPORT, true)
  assert.ok(withActions.includes("bridge.mergePr = act('/api/merge')"))
  assert.ok(withActions.includes("bridge.closePr = act('/api/close')"))
})

test('every page gets the home-screen tags, and its policy opens only for this server\'s icons and manifest', () => {
  const report = withHomeScreen(servePage(REPORT, false))
  assert.match(report, /<meta charset="utf-8">/)
  assert.match(report, /rel="apple-touch-icon" href="\/icons\/apple-touch-icon-v2\.png"/, 'versioned, so iOS fetches the current artwork instead of its cached icon')
  assert.match(report, /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(report, /name="theme-color"/)
  assert.match(report, /manifest-src 'self'/)
  assert.match(report, /img-src 'self' data:/)
  assert.match(report, /connect-src 'self'/, 'the report keeps reaching this server')
  const loading = withHomeScreen('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>x</title>')
  assert.match(loading, /rel="apple-touch-icon"/)
  assert.match(loading, /default-src 'none'; manifest-src 'self'; img-src 'self'; style-src/)
  assert.doesNotMatch(loading + report, /img-src [^"]*https?:/, 'no outside image source is allowed')
})

test('the manifest names the app and points at icons the server has', () => {
  const m = JSON.parse(manifestJson()) as { name: string; display: string; start_url: string; icons: { src: string; sizes: string; purpose: string }[] }
  assert.equal(m.name, 'Shipwatch')
  assert.equal(m.display, 'standalone')
  assert.equal(m.start_url, '/')
  assert.deepEqual(m.icons.map(i => i.purpose).sort(), ['any', 'any', 'maskable'])
  for (const icon of m.icons) {
    const png = iconFor(icon.src)
    assert.ok(png, `${icon.src} is served`)
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${icon.src} is a PNG`)
    const [w, h] = icon.sizes.split('x').map(Number)
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [w, h], `${icon.src} is ${icon.sizes}`)
  }
  assert.equal(iconFor('/icons/nope.png'), undefined)
})

test('events are one JSON message each', () => {
  assert.equal(eventLine('setApi', [{ a: 1 }]), 'data: {"m":"setApi","a":[{"a":1}]}\n\n')
})

const req = (method: string, headers: Record<string, string>) => ({ method, header: (n: string) => headers[n] })

test('a change needs POST, the page header, and (when the browser says) this server as its origin', () => {
  assert.deepEqual(checkWrite(req('GET', {})), { ok: false, status: 405, message: 'POST only.' })
  assert.equal(checkWrite(req('POST', {})).ok, false)
  assert.equal(checkWrite(req('POST', { 'x-shipwatch': '1' })).ok, true)
  assert.equal(checkWrite(req('POST', { 'x-shipwatch': '1', origin: 'https://holocron.example.ts.net:8780', host: 'holocron.example.ts.net:8780' })).ok, true)
  assert.equal(
    checkWrite(req('POST', { 'x-shipwatch': '1', origin: 'https://holocron.example.ts.net:8780', host: '127.0.0.1:8780', 'x-forwarded-host': 'holocron.example.ts.net:8780' })).ok,
    true,
  )
  assert.equal(checkWrite(req('POST', { 'x-shipwatch': '1', origin: 'https://evil.example', host: 'holocron.example.ts.net:8780' })).ok, false)
  assert.equal(checkWrite(req('POST', { 'x-shipwatch': '1', origin: 'not a url' })).ok, false)
})

const stubs = (over: Partial<ServiceDeps> = {}): ServiceDeps => ({
  ...realDeps({}),
  timers: false,
  collectDashboard: async () => ({ owner: 'octo', repos: [], access: { source: 'token', token: 't' } }),
  collectStats: async (_deps, _read, start) => ({ stats: start, error: null }) as Awaited<ReturnType<ServiceDeps['collectStats']>>,
  // No GitHub in tests: the catalog sync files two made-up repos.
  syncCatalog: async d => {
    const held = cleanCatalog(await d.store.get('shipwatch.catalog'))
    const next = { ...held, repos: mergeRepos(held.repos, [ghRepo('octo/alpha'), ghRepo('octo/beta')], d.now), syncedAt: d.now }
    await d.store.set('shipwatch.catalog', next)
    return next
  },
  ...over,
})

async function started(settingsOver: Partial<ServerSettings> = {}, depsOver: Partial<ServiceDeps> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'shipwatch-server-'))
  const service = createService({ dataDir, host: '127.0.0.1', port: 0, assetsDir: dataDir, allowActions: false, boardToken: '', boardStallMs: 30 * 60_000, boardOwnerName: 'Owner', ...settingsOver }, stubs(depsOver))
  await new Promise<void>(resolve => service.server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(service.server.address() as AddressInfo).port}`
  return { service, base }
}

const post = (url: string, body: unknown, headers: Record<string, string> = { 'X-Shipwatch': '1' }) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

test('the server answers health, shows the report after the first read, and refuses unknown paths', async () => {
  const { service, base } = await started()
  try {
    assert.equal((await fetch(`${base}/healthz`)).status, 200)
    assert.equal((await fetch(`${base}/nope`)).status, 404)
    assert.match(await (await fetch(base)).text(), /refresh/, 'before the first read the page reloads itself')
    await service.refresh()
    const page = await fetch(base)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('x-frame-options'), 'DENY')
    const html = await page.text()
    assert.match(html, /octo - Shipwatch/)
    assert.match(html, /connect-src 'self'/)
    assert.match(html, /rel="apple-touch-icon"/)
    assert.ok(html.includes('"agentBoard":true'), 'the Agent Board is a tab inside the page')
    assert.ok(!html.includes('position:fixed;right:12px;bottom:12px'), 'the floating corner link is gone')
    const manifest = await fetch(`${base}/manifest.webmanifest`)
    assert.equal(manifest.status, 200)
    assert.match(manifest.headers.get('content-type') ?? '', /application\/manifest\+json/)
    for (const path of ['/icons/apple-touch-icon-v2.png', '/icons/favicon-32-v2.png', '/icons/icon-192-v2.png', '/icons/icon-512-v2.png', '/icons/maskable-512-v2.png', '/icons/apple-touch-icon.png', '/apple-touch-icon.png', '/favicon.ico', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png']) {
      const r = await fetch(`${base}${path}`)
      assert.equal(r.status, 200, path)
      assert.equal(r.headers.get('content-type'), 'image/png', path)
      assert.equal(Buffer.from(await r.arrayBuffer()).subarray(1, 4).toString(), 'PNG', path)
    }
  } finally {
    service.stop()
  }
})

test('a failed first read shows why instead of a blank page', async () => {
  const { service, base } = await started(
    {},
    {
      collectDashboard: async () => {
        throw new Error('Bad credentials')
      },
    },
  )
  try {
    await service.refresh()
    assert.match(await (await fetch(base)).text(), /Bad credentials/)
  } finally {
    service.stop()
  }
})

test('changes are refused without the header or from another site, and fetch-now works with it', async () => {
  const { service, base } = await started()
  try {
    assert.equal((await post(`${base}/api/fetch-now`, {}, {})).status, 403)
    assert.equal((await post(`${base}/api/fetch-now`, {}, { 'X-Shipwatch': '1', Origin: 'https://evil.example' })).status, 403)
    assert.equal((await fetch(`${base}/api/fetch-now`)).status, 405)
    const ok = await post(`${base}/api/fetch-now`, {})
    assert.equal(ok.status, 200)
    assert.equal(((await ok.json()) as { ok: boolean }).ok, true)
  } finally {
    service.stop()
  }
})

test('merge and close are off by default', async () => {
  const { service, base } = await started()
  try {
    await service.refresh()
    const r = await post(`${base}/api/merge`, { repo: 'a', number: 1 })
    assert.equal(r.status, 403)
    assert.match(((await r.json()) as { message: string }).message, /turned off/)
  } finally {
    service.stop()
  }
})

test('merge asks first, then does it only when the page repeats the request as confirmed', async () => {
  let merged = 0
  const mergeFromReport: ServiceDeps['mergeFromReport'] = async (d, repo, number) => {
    const ok = await d.confirm({ title: `Merge ${String(repo)}#${String(number)}?`, detail: 'x', action: 'Merge' })
    if (!ok) return { ok: false, message: 'Cancelled.', changed: false }
    merged++
    return { ok: true, message: 'Merged.', changed: false }
  }
  const { service, base } = await started({ allowActions: true }, { mergeFromReport })
  try {
    await service.refresh()
    const first = (await (await post(`${base}/api/merge`, { repo: 'a', number: 1 })).json()) as { ok: boolean; ask?: { title: string } }
    assert.equal(first.ok, false)
    assert.equal(first.ask?.title, 'Merge a#1?')
    assert.equal(merged, 0)
    const second = (await (await post(`${base}/api/merge`, { repo: 'a', number: 1, confirmed: true })).json()) as { ok: boolean; message: string }
    assert.deepEqual(second, { ok: true, message: 'Merged.' })
    assert.equal(merged, 1)
  } finally {
    service.stop()
  }
})

test('the catalog lives on the server: synced after a read, shown on the page, and the page can keep notes', async () => {
  const { service, base } = await started()
  try {
    await service.refresh()
    await new Promise(r => setTimeout(r, 50)) // the sync runs behind the read
    const html = await (await fetch(base)).text()
    assert.ok(html.includes('"id":"octo/alpha"'), 'the catalog is in the page, so it shows a Catalog tab')
    assert.ok(html.includes("post('/api/catalog/save'"), 'the page can save notes to this server')
    assert.equal((await post(`${base}/api/catalog/save`, { id: 'octo/alpha', meta: { notes: 'hi' } }, {})).status, 403, 'needs the page header')
    const saved = (await (await post(`${base}/api/catalog/save`, { id: 'octo/alpha', meta: { notes: 'hi', tags: ['x'] } })).json()) as { ok: boolean }
    assert.equal(saved.ok, true)
    assert.ok((await (await fetch(base)).text()).includes('"notes":"hi"'), 'the note is kept and shown on the next load')
    const bad = (await (await post(`${base}/api/catalog/save`, { id: 'not a repo', meta: {} })).json()) as { ok: boolean }
    assert.equal(bad.ok, false)
  } finally {
    service.stop()
  }
})

test('old desktop notes come in once, never over notes already on the server', async () => {
  const { service, base } = await started()
  try {
    await service.refresh()
    await post(`${base}/api/catalog/save`, { id: 'octo/alpha', meta: { notes: 'server' } })
    const r = (await (await post(`${base}/api/catalog/import`, { meta: { 'octo/alpha': { notes: 'desktop' }, 'octo/beta': { notes: 'desktop beta' }, 'bad id': { notes: 'x' } } })).json()) as { ok: boolean; imported: number }
    assert.deepEqual([r.ok, r.imported], [true, 1])
    const html = await (await fetch(base)).text()
    assert.ok(html.includes('"notes":"server"') && !html.includes('"notes":"desktop"'), 'the server copy wins')
    assert.ok(html.includes('"notes":"desktop beta"'))
  } finally {
    service.stop()
  }
})

test('the desktop app can send session time and tokens, and gets the repo names to match them against', async () => {
  const { service, base } = await started()
  try {
    await service.refresh()
    await new Promise(r => setTimeout(r, 50))
    const names = (await (await fetch(`${base}/api/repo-names`)).json()) as { names: string[] }
    assert.deepEqual(names.names.sort(), ['alpha', 'beta'])
    const entry = { activeMs: 3_600_000, sessions: 2, tokens: 1234, firstAt: 1, lastAt: 2 }
    assert.equal((await post(`${base}/api/effort`, { effort: { alpha: entry } }, {})).status, 403, 'needs the header')
    const bad = (await (await post(`${base}/api/effort`, { effort: { alpha: { activeMs: -1 } } })).json()) as { ok: boolean }
    assert.equal(bad.ok, false, 'a bad table is refused whole')
    const ok = (await (await post(`${base}/api/effort`, { effort: { alpha: entry } })).json()) as { ok: boolean }
    assert.equal(ok.ok, true)
    assert.ok((await (await fetch(base)).text()).includes('"tokens":1234'), 'the Builds tab gets the numbers')
  } finally {
    service.stop()
  }
})

test('open pages get live updates over the event stream', async () => {
  const { service, base } = await started()
  try {
    const res = await fetch(`${base}/events`)
    assert.equal(res.headers.get('content-type'), 'text/event-stream')
    const reader = res.body!.getReader()
    await reader.read() // ": connected"
    await service.refresh()
    const text = new TextDecoder().decode((await reader.read()).value)
    assert.match(text, /^data: \{"m":"set/)
    await reader.cancel()
  } finally {
    service.stop()
  }
})
