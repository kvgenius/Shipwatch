import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Board, emptyState } from './board'
import type { Actor, Card } from './board'
import { handleBoard, loadBoardState } from './boardApi'
import { createService, realDeps } from './service'
import { servePage } from './web'

let clock = 1_000_000
const fresh = () => new Board(emptyState(), () => clock)
const owner: Actor = { name: 'Owner', role: 'owner' }
const ctrl: Actor = { name: 'Claude', role: 'controller' }
const mgr = (repo: string, name = 'mgr'): Actor => ({ name, role: 'manager', repo })
const wrk = (repo: string, name = 'w1'): Actor => ({ name, role: 'worker', repo })
const ok = <T>(r: { ok: boolean }): T => {
  assert.equal(r.ok, true, JSON.stringify(r))
  return (r as unknown as { value: T }).value
}

function setup() {
  const b = fresh()
  const a = ok<{ id: string }>(b.createLane(owner, 'o/a', 'A'))
  const c = ok<{ id: string }>(b.createLane(ctrl, 'o/b', 'B'))
  return { b, a, c }
}

test('lanes: only the owner or the controller add them, one per repo', () => {
  const { b } = setup()
  assert.equal(b.createLane(mgr('o/a'), 'o/z', 'Z').ok, false)
  assert.equal(b.createLane(owner, 'o/a', 'again').ok, false)
})

test('lane scoping: a manager or worker sees and changes only its own repo\'s cards and cannot create work elsewhere', () => {
  const { b, a, c } = setup()
  const card = ok<Card>(b.createCard(ctrl, { laneId: a.id, title: 'Do A' }))
  const other = ok<Card>(b.createCard(ctrl, { laneId: c.id, title: 'Do B' }))
  assert.deepEqual(ok<Card[]>(b.listCards(wrk('o/a'))).map(x => x.id), [card.id])
  assert.equal(ok<Card[]>(b.listCards(ctrl)).length, 2)
  assert.equal(b.getCard(wrk('o/a'), other.id).ok, false)
  assert.equal(b.claimCard(mgr('o/a'), other.id).ok, false)
  assert.equal(b.comment(wrk('o/a'), other.id, 'hi').ok, false)
  assert.equal(b.writeHandoff(wrk('o/a'), other.id, { done: 'x' }).ok, false)
  const r = b.createCard(wrk('o/a'), { laneId: c.id, title: 'sneaky' })
  assert.equal(r.ok, false)
  assert.equal(b.state.cards.length, 2)
  assert.equal(b.listCards({ name: 'x', role: 'worker' }).ok && ok<Card[]>(b.listCards({ name: 'x', role: 'worker' })).length, 0, 'no repo, no cards')
})

test('a card wakes its lane\'s manager; Owner\'s own cards are marked From owner', () => {
  const { b, a } = setup()
  const reg = b.registerSession(mgr('o/a'), { repo: 'o/a', role: 'manager', wake: 'http://100.64.0.1:9000/wake' })
  assert.equal(reg.ok, true)
  const made = b.createCard(owner, { laneId: a.id, title: 'Direct' })
  assert.equal(made.ok && made.value.fromOwner, true)
  assert.deepEqual(made.ok && made.wakes.map(w => [w.url, w.payload.event]), [['http://100.64.0.1:9000/wake', 'card_created']])
  const noWake = b.createCard(ctrl, { laneId: setup().a.id, title: 'x' })
  assert.equal(noWake.ok, false)
})

test('workflow: claim, handoff moves it to review and can turn it amber; closing by an agent needs prepare then confirm', () => {
  const { b, a } = setup()
  const card = ok<Card>(b.createCard(ctrl, { laneId: a.id, title: 'T' }))
  ok(b.claimCard(wrk('o/a'), card.id))
  assert.equal(card.status, 'doing')
  assert.equal(b.claimCard(wrk('o/a', 'w2'), card.id).ok, false, 'already held')
  assert.equal(b.writeHandoff(wrk('o/a'), card.id, {}).ok, false)
  ok(b.writeHandoff(wrk('o/a'), card.id, { done: 'did it', instructions: 'Owner said wait', left: 'deploy', links: 'pr', needsOwner: true }))
  assert.equal(card.status, 'review')
  assert.equal(card.needsOwner, true)
  assert.equal(card.handoff?.instructions, 'Owner said wait')
  assert.equal(b.moveCard(wrk('o/a'), card.id, 'done').ok, false)
  assert.equal(b.closeCard(wrk('o/a'), card.id).ok, false)
  const prep = ok<{ code: string }>(b.prepareClose(wrk('o/a'), card.id))
  assert.equal(b.closeCard(wrk('o/a', 'other'), card.id, prep.code).ok, false, 'code is for the caller who prepared')
  ok(b.closeCard(wrk('o/a'), card.id, prep.code))
  assert.equal(card.status, 'done')
  assert.equal(b.closeCard(wrk('o/a'), card.id, prep.code).ok, false, 'one use')
})

test('direct messages from the owner are logged on the card; agents cannot send them', () => {
  const { b, a } = setup()
  const card = ok<Card>(b.createCard(ctrl, { laneId: a.id, title: 'T' }))
  const m = ok<{ direct: boolean }>(b.recordDirect(owner, card.id, 'use the other branch'))
  assert.equal(m.direct, true)
  assert.equal(b.recordDirect(ctrl, card.id, 'x').ok, false)
})

test('manager swap: the newest registration wins and the old manager is retired', () => {
  const { b } = setup()
  const first = ok<{ id: string }>(b.registerSession(mgr('o/a', 'old'), { repo: 'o/a', role: 'manager', wake: 'http://h/1' }))
  const second = ok<{ id: string }>(b.registerSession(mgr('o/a', 'new'), { repo: 'o/a', role: 'manager', wake: 'http://h/2' }))
  const states = Object.fromEntries(b.state.sessions.map(s => [s.id, s.state]))
  assert.equal(states[first.id], 'retired')
  assert.equal(states[second.id], 'active')
  assert.equal(b.registerSession(mgr('o/a'), { repo: 'o/b', role: 'manager', wake: 'http://h' }).ok, false, 'own repo only')
  assert.equal(b.registerSession(mgr('o/a'), { repo: 'o/a', role: 'manager', wake: 'file:///etc/passwd' }).ok, false)
  assert.equal(b.registerSession(mgr('o/a'), { repo: 'o/a', role: 'manager' }).ok, false, 'a manager needs a wake address')
})

test('crash backstop: a worker quiet past the threshold gets its card flagged amber and stalled, and the manager is told', () => {
  const { b, a } = setup()
  ok(b.registerSession(mgr('o/a'), { repo: 'o/a', role: 'manager', wake: 'http://h/wake' }))
  const card = ok<Card>(b.createCard(ctrl, { laneId: a.id, title: 'T' }))
  ok(b.registerSession(wrk('o/a'), { repo: 'o/a', role: 'worker', cardId: card.id }))
  ok(b.claimCard(wrk('o/a'), card.id))
  clock += 10 * 60_000
  assert.deepEqual(b.sweep(30 * 60_000).flagged, [])
  clock += 25 * 60_000
  const r = b.sweep(30 * 60_000)
  assert.deepEqual(r.flagged, [card.id])
  assert.equal(card.stalled && card.needsOwner, true)
  assert.equal(r.wakes[0]?.payload.event, 'worker_stalled')
  assert.deepEqual(b.sweep(30 * 60_000).flagged, [], 'flagged once')
})

test('the agent door never accepts the owner as the caller; the ui door acts as the owner', () => {
  const { b, a } = setup()
  const bad = handleBoard(b, 'agent', 'board_list_cards', { actor: { name: 'x', role: 'owner' } })
  assert.equal(bad.status, 400)
  assert.equal(handleBoard(b, 'agent', 'board_list_cards', { actor: { name: 'w', role: 'worker' } }).status, 400, 'worker must send repo')
  const made = handleBoard(b, 'ui', 'create_card', { laneId: a.id, title: 'From page' })
  assert.equal(made.status, 200)
  assert.equal(b.state.cards[0]?.fromOwner, true)
  const byRepo = handleBoard(b, 'agent', 'board_create_card', { actor: { name: 'Claude', role: 'controller' }, repo: 'o/a', title: 'by repo' })
  assert.equal(byRepo.status, 200)
  assert.equal(handleBoard(b, 'agent', 'nope', { actor: { name: 'Claude', role: 'controller' } }).status, 404)
})

async function http(settingsOver: { boardToken: string }, posts: string[] = []) {
  const dataDir = await mkdtemp(join(tmpdir(), 'shipwatch-board-'))
  const service = createService(
    { dataDir, host: '127.0.0.1', port: 0, assetsDir: dataDir, allowActions: false, boardStallMs: 60_000, boardOwnerName: 'Owner', ...settingsOver },
    { ...realDeps({}), timers: false, post: async (url, body) => void posts.push(`${url} ${body}`) },
  )
  await new Promise<void>(resolve => service.server.listen(0, '127.0.0.1', resolve))
  return { service, dataDir, base: `http://127.0.0.1:${(service.server.address() as AddressInfo).port}` }
}
const call = (url: string, body: unknown, headers: Record<string, string>) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

test('over HTTP: the page and PWA files are served; the ui door needs the page header; the agent door needs the token and wakes the manager', async () => {
  const posts: string[] = []
  const { service, base } = await http({ boardToken: 'secret-token' }, posts)
  try {
    const page = await fetch(`${base}/board`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /apple-touch-icon/, 'the board is the dashboard page, opened on its tab')
    assert.equal(JSON.parse(await (await fetch(`${base}/board/manifest.webmanifest`)).text()).display, 'standalone')
    const sw = await fetch(`${base}/board-sw.js`)
    assert.equal(sw.status, 200)
    assert.match(sw.headers.get('content-type') ?? '', /javascript/)
    const served = servePage('<html><head><meta charset="utf-8"></head><body><script>window.SHIPWATCH_DATA={}</script></body></html>', false)
    assert.match(served, /window\.shipwatchBoard=/)
    assert.doesNotMatch(served, /prompt\(|alert\(/, 'forms are in-page dialogs, not browser popups')
    assert.ok(served.indexOf('shipwatchBoard=') < served.indexOf('window.SHIPWATCH_DATA='), 'the board script is ready before the page draws')
    assert.equal((await fetch(`${base}/icons/apple-touch-icon-v2.png`)).status, 200)
    assert.match(JSON.stringify(JSON.parse(await (await fetch(`${base}/board/manifest.webmanifest`)).text()).icons), /icon-512-v2\.png/, 'the board manifest points at the versioned icons')

    assert.equal((await call(`${base}/api/board/ui/state`, {}, {})).status, 403, 'page header required')
    const lane = (await (await call(`${base}/api/board/ui/create_lane`, { repo: 'o/a', name: 'A' }, { 'X-Shipwatch': '1' })).json()) as { result: { id: string } }

    const noTok = await call(`${base}/api/board/agent/board_register_session`, {}, {})
    assert.equal(noTok.status, 401)
    const auth = { Authorization: 'Bearer secret-token' }
    assert.equal((await call(`${base}/api/board/agent/board_list_cards`, {}, { Authorization: 'Bearer wrong-token' })).status, 401)
    const reg = await call(`${base}/api/board/agent/board_register_session`, { actor: { name: 'm', role: 'manager', repo: 'o/a' }, repo: 'o/a', role: 'manager', wake: 'http://127.0.0.1:1/wake' }, auth)
    assert.equal(reg.status, 200)
    await call(`${base}/api/board/ui/create_card`, { laneId: lane.result.id, title: 'T' }, { 'X-Shipwatch': '1' })
    await new Promise(r => setTimeout(r, 50))
    assert.equal(posts.length, 1)
    assert.match(posts[0]!, /card_created/)
    const state = (await (await call(`${base}/api/board/ui/state`, {}, { 'X-Shipwatch': '1' })).json()) as { state: { sessions: { wake: string }[] } }
    assert.equal(state.state.sessions[0]?.wake, 'set', 'the wake address is not sent back to the page')
  } finally {
    service.stop()
  }
})

test('over HTTP: with no board token configured the agent door is shut', async () => {
  const { service, base } = await http({ boardToken: '' })
  try {
    assert.equal((await call(`${base}/api/board/agent/board_list_cards`, {}, { Authorization: 'Bearer ' })).status, 403)
  } finally {
    service.stop()
  }
})

test('only the owner deletes a card, with its notes; the page names the owner from settings', () => {
  const { b, a } = setup()
  const card = ok<{ id: string }>(b.createCard(owner, { laneId: a.id, title: 'Test card' }))
  ok(b.comment(owner, card.id, 'note'))
  assert.equal(b.deleteCard(wrk('o/a'), card.id).ok, false)
  ok(b.deleteCard(owner, card.id))
  assert.equal(b.state.cards.length, 0)
  assert.equal(b.state.messages.length, 0)
  const state = handleBoard(b, 'ui', 'state', {}, 'Sam').json as { ownerName: string }
  assert.equal(state.ownerName, 'Sam')
})

test('a saved board with the old flag names loads with the neutral ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'shipwatch-board-'))
  const file = join(dir, 'b.json')
  await writeFile(file, JSON.stringify({ lanes: [], cards: [{ id: '1', needsSam: true, fromSam: true }], messages: [], sessions: [], events: [] }))
  const st = await loadBoardState(file)
  assert.deepEqual(st.cards[0], { id: '1', needsOwner: true, fromOwner: true })
})

test('a lane appears for every tracked repo once, matching hand-made lanes with or without the owner', () => {
  const b = fresh()
  ok(b.createLane(owner, 'Shipwatch', 'ShipWatch'))
  assert.equal(b.syncLanes('octo', ['Shipwatch', 'api', 'web']), 2)
  assert.equal(b.syncLanes('octo', ['shipwatch', 'API', 'web']), 0, 'second pass adds nothing')
  assert.deepEqual(b.state.lanes.map(l => l.repo), ['Shipwatch', 'octo/api', 'octo/web'])
})

test('only the owner or controller moves a card to another lane; its agent is cleared and the new manager woken', () => {
  const b = fresh()
  const a = ok<{ id: string }>(b.createLane(owner, 'o/a', 'A'))
  const c = ok<{ id: string }>(b.createLane(owner, 'o/c', 'C'))
  ok(b.registerSession(mgr('o/c'), { repo: 'o/c', role: 'manager', wake: 'http://127.0.0.1:9/wake' }))
  const card = ok<Card>(b.createCard(owner, { laneId: a.id, title: 'Travel' }))
  ok(b.claimCard(wrk('o/a'), card.id, 'w1'))
  assert.equal(b.moveToLane(wrk('o/a'), card.id, c.id).ok, false)
  const r = b.moveToLane(owner, card.id, c.id, 'review')
  const moved = ok<Card>(r)
  assert.deepEqual([moved.laneId, moved.status, moved.assignedAgent], [c.id, 'review', null])
  assert.equal(r.ok && r.wakes[0]?.payload.repo, 'o/c')
  assert.equal(b.moveToLane(owner, card.id, 'nope').ok, false)
})

test('the Board page hides lanes with no open work unless asked, and shows them while a card is dragged', async () => {
  const { boardScript } = await import('./boardPage')
  assert.match(boardScript, /c\.status!=='done'&&visible\(c\)/)
  assert.match(boardScript, /!work&&!KEEP\.empty&&!DRAGGING/)
  assert.match(boardScript, /Empty lanes/)
  assert.match(boardScript, /DRAGGING=true;draw\(\)/)
})
