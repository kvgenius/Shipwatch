import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { test } from 'node:test'

// Runs the real scripts/board-worker-hook.mjs as a child process (cwd is server/ under `npm test`).
const SCRIPT = resolve(process.cwd(), '..', 'scripts', 'board-worker-hook.mjs')

const run = (mode: string, env: Record<string, string>) =>
  new Promise<{ code: number | null; out: string; err: string }>(done => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SHIPWATCH_BOARD_')))
    const p = spawn(process.execPath, [SCRIPT, mode], { env: { ...clean, ...env } })
    let out = ''
    let err = ''
    p.stdout.on('data', d => (out += d))
    p.stderr.on('data', d => (err += d))
    p.on('close', code => done({ code, out, err }))
  })

const fakeServer = async (handler: (tool: string) => { status: number; json: unknown }) => {
  const calls: string[] = []
  const srv = createServer((req, res) => {
    const tool = (req.url ?? '').split('/').pop() ?? ''
    calls.push(tool)
    req.resume()
    req.on('end', () => {
      const r = handler(tool)
      res.writeHead(r.status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(r.json))
    })
  })
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, calls, close: () => srv.close() }
}

const worker = (url: string) => ({
  SHIPWATCH_BOARD_URL: url,
  SHIPWATCH_BOARD_TOKEN: 'test-token',
  SHIPWATCH_BOARD_REPO: 'Shipwatch',
  SHIPWATCH_BOARD_AGENT: 'w1',
  SHIPWATCH_BOARD_CARD: 'c1',
})

test('board hook: not a board worker is a silent no-op for start and stop', async () => {
  for (const mode of ['start', 'stop']) {
    const r = await run(mode, {})
    assert.deepEqual(r, { code: 0, out: '', err: '' })
    const partial = await run(mode, { SHIPWATCH_BOARD_URL: 'http://127.0.0.1:1', SHIPWATCH_BOARD_TOKEN: 'x' })
    assert.deepEqual(partial, { code: 0, out: '', err: '' })
  }
})

test('board hook: a worker whose card is not in its lane is stopped at start', async () => {
  const s = await fakeServer(() => ({ status: 404, json: { ok: false, message: 'No such card in your lane.' } }))
  try {
    const r = await run('start', worker(s.url))
    assert.equal(r.code, 2)
    assert.match(r.err, /not in the lane/)
    assert.deepEqual(s.calls, ['board_get_card'])
  } finally {
    s.close()
  }
})

test('board hook: a worker in its lane starts, registers and the stop writes the handoff', async () => {
  const s = await fakeServer(() => ({ status: 200, json: { ok: true, result: { card: { title: 'Do it' } } } }))
  try {
    const start = await run('start', worker(s.url))
    assert.equal(start.code, 0)
    assert.match(start.out, /Card: Do it/)
    const stop = await run('stop', worker(s.url))
    assert.equal(stop.code, 0)
    assert.deepEqual(s.calls, ['board_get_card', 'board_register_session', 'board_write_handoff'])
  } finally {
    s.close()
  }
})

test('board hook: an unreachable server never blocks a worker, at start or stop', async () => {
  const s = await fakeServer(() => ({ status: 200, json: {} }))
  const url = s.url
  s.close()
  for (const mode of ['start', 'stop']) {
    const r = await run(mode, worker(url))
    assert.equal(r.code, 0)
    assert.match(r.err, /not reachable/)
  }
})

test('board hook: a server error or bad token at start or stop does not block either', async () => {
  const s = await fakeServer(() => ({ status: 503, json: { ok: false, message: 'shut' } }))
  try {
    for (const mode of ['start', 'stop']) assert.equal((await run(mode, worker(s.url))).code, 0)
  } finally {
    s.close()
  }
})
