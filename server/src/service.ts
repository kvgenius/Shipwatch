// The Shipwatch server: the desktop app's refresh loop (app/src/main.ts) without a window. It reads GitHub through the
// same collectors, keeps the same files in its data folder, builds the same report page with the core, and serves that
// page over HTTP on a loopback address. Live updates go to open pages over an event stream instead of into a window.
// Merge and Close are the app's own handlers (app/src/merge.ts), reached through a two-step ask-then-do request.

import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { InfraVerdicts } from '../../src/core/boardService'
import { pace } from '../../src/core/budget'
import type { ApiLimits, Budget } from '../../src/core/budget'
import type { IO } from '../../src/core/ports'
import { boardLag, fetchRecentPrs } from '../../src/core/recent'
import { renderReport } from '../../src/core/report'
import type { BoardStatus, ReportData, StatsStatus } from '../../src/core/report'
import { STATS_FRESH_MS } from '../../src/core/statsService'
import type { RecentPr } from '../../src/core/types'

import { FileStore, nodeIO } from '../../app/src/adapters'
import { HOUR_MS, RateLimited, collectDashboard, collectStats, loadSavedDashboard, saveDashboard, savedStats } from '../../app/src/collect'
import type { CollectDeps, DashboardRead } from '../../app/src/collect'
import { readConfig } from '../../app/src/config'
import { throttled } from '../../app/src/live'
import { closeFromReport, mergeFromReport } from '../../app/src/merge'
import type { MergeResult, Question } from '../../app/src/merge'
import { errorPage, loadingPage, progressFraction } from '../../app/src/pages'

import type { ServerSettings } from './settings'
import { Board } from './board'
import { handleBoard, loadBoardState, realPost, saveBoardState, sendWakes, tokenOk } from './boardApi'
import { manifest, serviceWorker } from './boardPage'
import { checkWrite, eventLine, iconFor, manifestJson, servePage, withHomeScreen } from './web'

/** How often the dashboard is read again by itself (stretched when GitHub's allowance runs low), and how soon after a failed read. */
const REFRESH_MS = 2 * 60_000
const RETRY_AFTER_ERROR_MS = 5 * 60_000
const MAX_BODY = 32_768

/** What the service calls out to; tests replace these. */
export type ServiceDeps = {
  io: IO
  env: Record<string, string | undefined>
  now: () => number
  collectDashboard: typeof collectDashboard
  collectStats: typeof collectStats
  mergeFromReport: typeof mergeFromReport
  closeFromReport: typeof closeFromReport
  /** Turn the timers off (tests drive the loop by hand). */
  timers: boolean
  /** How a manager's wake address is called. */
  post: (url: string, body: string) => Promise<unknown>
}

export const realDeps = (env: Record<string, string | undefined>): ServiceDeps => ({
  io: nodeIO(),
  env,
  now: Date.now,
  collectDashboard,
  collectStats,
  mergeFromReport,
  closeFromReport,
  timers: true,
  post: realPost,
})

export type Service = {
  server: Server
  /** Read GitHub now and update the page; resolves when that read is done. */
  refresh: () => Promise<void>
  /** Run the crash backstop now. */
  sweepBoard: () => Promise<void>
  stop: () => void
}

export function createService(settings: ServerSettings, deps: ServiceDeps): Service {
  const file = (name: string): string => join(settings.dataDir, name)
  const infraVerdicts: InfraVerdicts = new Map()
  const clients = new Set<ServerResponse>()

  let isRefreshing = false
  let isLoadingStats = false
  let statsStatus: StatsStatus | null = null
  let statsLoadedAt = 0
  let spendReserveNow = false
  let endPause: (() => void) | undefined
  let lastRead: DashboardRead | undefined
  let lastApi: ApiLimits | undefined
  let boardStatus: BoardStatus | null = null
  let refreshTimer: NodeJS.Timeout | undefined
  let recentTimer: NodeJS.Timeout | undefined
  let heartbeat: NodeJS.Timeout | undefined
  let recentBackoffUntil = 0
  let nextRefreshAt: number | null | undefined
  /** The account and open PRs (as `repo#number`) of the report being served: the only PRs Merge and Close may act on. */
  let onScreen: { owner: string; prs: Set<string> } | undefined
  let lastError: string | undefined
  /** PR changes (`repo#number:state`) the clock showed before the list did, already answered with an early read. */
  const chasedLag = new Set<string>()

  // The Agent Board: its state is loaded from the data folder before the first request that needs it, and saved after every change.
  let board: Board | undefined
  const boardReady = async (): Promise<Board> => {
    if (!board) {
      const state = await loadBoardState(file('agent-board.json'))
      const b = new Board(state, deps.now, () => void saveBoardState(file('agent-board.json'), state).catch(() => undefined))
      board ??= b
    }
    return board
  }

  const push = (method: string, ...args: unknown[]): void => {
    const line = eventLine(method, args)
    for (const c of clients) c.write(line)
  }

  const loadConfig = async (): Promise<ReturnType<typeof readConfig>> => {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(file('config.json'), 'utf8'))
    } catch {
      // No settings file: defaults.
    }
    return readConfig(parsed, deps.env)
  }

  const readLogo = async (): Promise<string | undefined> => {
    try {
      return `data:image/png;base64,${(await readFile(join(settings.assetsDir, 'logo.png'))).toString('base64')}`
    } catch {
      return undefined
    }
  }

  const pausableWait = (ms: number): Promise<void> =>
    new Promise(resolve => {
      const done = (): void => {
        clearTimeout(timer)
        if (endPause === done) endPause = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      endPause = done
    })

  const shouldLoadStats = (): boolean => spendReserveNow || deps.now() - statsLoadedAt >= STATS_FRESH_MS

  const setNextRefresh = (at: number | null): void => {
    nextRefreshAt = at
    push('setNextRefresh', at)
  }

  const scheduleRefresh = (ms: number): void => {
    if (!deps.timers) return
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void refresh(), ms)
    setNextRefresh(deps.now() + ms)
  }

  const noteBudget = (b: Budget | undefined): void => {
    if (!b) return
    lastApi = { graphql: { remaining: b.remaining, limit: b.limit, resetAt: b.resetAt } }
    push('setApi', lastApi)
  }

  const baseDeps = async (): Promise<CollectDeps> => ({ io: deps.io, store: new FileStore(file('stats.json')), config: await loadConfig(), infraVerdicts, now: deps.now() })

  /** The page for what the server knows right now: the dashboard in memory, else the one saved last time. */
  const currentPage = async (): Promise<string> => {
    const base = await baseDeps()
    const saved = lastRead
      ? { owner: lastRead.owner, repos: lastRead.repos, recent: lastRead.recent, at: base.now }
      : await loadSavedDashboard(file('board.json'))
    if (!saved) return lastError ? errorPage(lastError, 'Fix that and Shipwatch tries again by itself; then reload this page.') : refreshingPage()
    const stats = await savedStats(base, saved.owner)
    const data: ReportData = {
      generatedAt: saved.at,
      board: { owner: saved.owner, repos: saved.repos },
      stats: { prs: stats.prs, repos: stats.repos, you: stats.you },
      statsStatus: isLoadingStats ? (statsStatus ?? undefined) : undefined,
      boardStatus: boardStatus ?? (lastError ? { state: 'error', text: lastError } : undefined),
      recentPrs: saved.recent,
      api: lastApi,
      nextRefreshAt,
      logo: await readLogo(),
      agentBoard: true,
    }
    onScreen = { owner: saved.owner, prs: new Set(saved.repos.flatMap(r => r.prs.map(p => `${r.name}#${p.number}`))) }
    return servePage(renderReport(data), settings.allowActions)
  }

  /** The first start, before anything is saved: the loading page, reloading itself until the first read is in. */
  const refreshingPage = (): string => loadingPage().replace('<title>', '<meta http-equiv="refresh" content="5"><title>')

  async function loadStatsInBackground(base: CollectDeps, read: DashboardRead): Promise<void> {
    isLoadingStats = true
    try {
      statsStatus = { state: 'loading', text: 'Starting...' }
      push('setStatus', statsStatus)
      const start = await savedStats(base, read.owner)
      const sendPartial = throttled(2000, (stats: ReportData['stats']) => push('setStats', stats))
      const { stats, error } = await deps.collectStats(
        {
          ...base,
          spendReserve: () => spendReserveNow,
          wait: pausableWait,
          onProgress: text => {
            statsStatus = { state: 'loading', text, fraction: progressFraction(text) }
            push('setStatus', statsStatus)
          },
        },
        read,
        start,
        sendPartial,
      )
      push('setStats', { prs: stats.prs, repos: stats.repos, you: stats.you })
      statsStatus = error ? { state: 'error', text: error } : null
      push('setStatus', statsStatus)
      if (!error) statsLoadedAt = deps.now()
    } catch (err) {
      statsStatus = { state: 'error', text: err instanceof Error ? err.message : String(err) }
      push('setStatus', statsStatus)
    } finally {
      isLoadingStats = false
      spendReserveNow = false
    }
  }

  async function refresh(): Promise<void> {
    if (isRefreshing) return
    isRefreshing = true
    setNextRefresh(null)
    try {
      const base = await baseDeps()
      boardStatus = { state: 'loading', text: 'Reading repos from GitHub...' }
      push('setBoardStatus', boardStatus)
      let read: DashboardRead
      try {
        read = await deps.collectDashboard({ ...base, onProgress: text => push('setBoardStatus', (boardStatus = { state: 'loading', text })) })
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        boardStatus = { state: 'error', text: lastError }
        push('setBoardStatus', boardStatus)
        scheduleRefresh(err instanceof RateLimited ? err.retryInMs : RETRY_AFTER_ERROR_MS)
        return
      }
      lastError = undefined
      lastRead = read
      await saveDashboard(file('board.json'), { owner: read.owner, repos: read.repos, recent: read.recent, at: base.now })
      onScreen = { owner: read.owner, prs: new Set(read.repos.flatMap(r => r.prs.map(p => `${r.name}#${p.number}`))) }
      push('setBoard', { owner: read.owner, repos: read.repos }, base.now, read.recent ?? null)
      boardStatus = null
      push('setBoardStatus', null)
      if (deps.timers) recentTimer ??= setInterval(() => void updateRecent(), 60_000)
      noteBudget(read.budget)
      if (!isLoadingStats && shouldLoadStats()) void loadStatsInBackground({ ...base, onProgress: undefined }, read)
      scheduleRefresh(pace(read.budget, deps.now(), REFRESH_MS).delayMs)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      scheduleRefresh(RETRY_AFTER_ERROR_MS)
    } finally {
      isRefreshing = false
      if (!isLoadingStats) spendReserveNow = false
    }
  }

  async function updateRecent(): Promise<void> {
    if (!lastRead || isRefreshing || deps.now() < recentBackoffUntil) return
    try {
      const recent: RecentPr[] = await fetchRecentPrs(deps.io, lastRead.access, lastRead.owner, deps.now() - HOUR_MS, noteBudget)
      lastRead = { ...lastRead, recent }
      push('setRecent', recent)
      const behind = boardLag(lastRead.repos, recent).filter(k => !chasedLag.has(k))
      if (behind.length > 0) {
        for (const k of behind) chasedLag.add(k)
        if (refreshTimer) clearTimeout(refreshTimer)
        void refresh()
      }
    } catch {
      recentBackoffUntil = deps.now() + RETRY_AFTER_ERROR_MS
    }
  }

  /** Merge or Close from the page: first call answers with what will happen, the repeat (`confirmed`) does it. */
  async function act(kind: 'merge' | 'close', body: unknown): Promise<{ status: number; json: unknown }> {
    if (!settings.allowActions) return { status: 403, json: { ok: false, message: 'Merge and Close are turned off on this server (SHIPWATCH_ALLOW_ACTIONS).' } }
    if (!onScreen) return { status: 409, json: { ok: false, message: 'Nothing is on the report yet. Reload and try again.' } }
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    const confirmed = b.confirmed === true
    let asked: Question | undefined
    const run = kind === 'merge' ? deps.mergeFromReport : deps.closeFromReport
    const result: MergeResult = await run(
      {
        io: deps.io,
        config: await loadConfig(),
        owner: onScreen.owner,
        known: onScreen.prs,
        confirm: async q => {
          if (confirmed) return true
          asked = q
          return false
        },
      },
      b.repo,
      b.number,
    )
    if (asked) return { status: 200, json: { ok: false, ask: asked, message: 'Waiting for your answer.' } }
    if (result.changed) {
      if (refreshTimer) clearTimeout(refreshTimer)
      void refresh()
    }
    return { status: 200, json: { ok: result.ok, message: result.message } }
  }

  function fetchNow(): { ok: boolean; message: string } {
    spendReserveNow = true
    endPause?.()
    if (isRefreshing) return { ok: true, message: isLoadingStats ? 'Going on now, without pausing.' : 'Already trying; going on without pausing.' }
    if (isLoadingStats) return { ok: true, message: 'Going on now, without pausing.' }
    if (refreshTimer) clearTimeout(refreshTimer)
    void refresh()
    return { ok: true, message: 'Trying now.' }
  }

  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise(resolve => {
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BODY) req.destroy()
        else chunks.push(c)
      })
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {})
        } catch {
          resolve({})
        }
      })
      req.on('error', () => resolve({}))
    })

  const send = (res: ServerResponse, status: number, type: string, body: string, extra: Record<string, string> = {}): void => {
    res.writeHead(status, {
      ...extra,
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    })
    res.end(body)
  }
  const sendJson = (res: ServerResponse, status: number, json: unknown): void => send(res, status, 'application/json; charset=utf-8', JSON.stringify(json))

  const header = (req: IncomingMessage, name: string): string | undefined => (Array.isArray(req.headers[name]) ? req.headers[name]![0] : (req.headers[name] as string | undefined))

  const sendBoardAsset = async (res: ServerResponse, path: string): Promise<boolean> => {
    if (path === '/board/manifest.webmanifest') send(res, 200, 'application/manifest+json', manifest)
    else if (path === '/board-sw.js' || path === '/board/sw.js') send(res, 200, 'text/javascript; charset=utf-8', serviceWorker, { 'Service-Worker-Allowed': '/' })
    else if (path === '/board/icon.png' || path === '/board/logo.png') {
      try {
        const png = await readFile(join(settings.assetsDir, 'logo.png'))
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(png)
      } catch {
        send(res, 404, 'text/plain; charset=utf-8', 'Not found\n')
      }
    } else return false
    return true
  }

  /** The board's two doors: the page (acts as the owner, needs the page header) and the agent tools (need the board token). */
  async function boardRequest(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const m = /^\/api\/board\/(ui|agent)\/([a-z_]+)$/.exec(path)
    if (!m) return sendJson(res, 404, { ok: false, message: 'Not found.' })
    const door = m[1] as 'ui' | 'agent'
    const verdict = checkWrite({ method: req.method ?? '', header: name => header(req, name) })
    if (door === 'ui' && !verdict.ok) return sendJson(res, verdict.status, { ok: false, message: verdict.message })
    if (door === 'agent') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: 'POST only.' })
      if (!settings.boardToken) return sendJson(res, 403, { ok: false, message: 'The agent door is shut: set SHIPWATCH_BOARD_TOKEN.' })
      if (!tokenOk(settings.boardToken, header(req, 'authorization'))) return sendJson(res, 401, { ok: false, message: 'Bad or missing board token.' })
    }
    const board = await boardReady()
    // A lane for every repo the dashboard tracks, so the page never starts empty and new repos get one without a visit to "New lane".
    if (door === 'ui' && m[2] === 'state') {
      const tracked = lastRead ?? (await loadSavedDashboard(file('board.json')))
      if (tracked) board.syncLanes(tracked.owner, tracked.repos.map(r => r.name))
    }
    const r = handleBoard(board, door, m[2]!, await readBody(req), settings.boardOwnerName)
    if (r.wakes.length) void sendWakes(r.wakes, deps.post)
    sendJson(res, r.status, r.json)
  }

  const server = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0]!
      if (req.method === 'GET' && path === '/board') return send(res, 200, 'text/html; charset=utf-8', withHomeScreen(await currentPage()))
      if (req.method === 'GET' && path.startsWith('/board') && (await sendBoardAsset(res, path))) return
      if (path.startsWith('/api/board/')) return boardRequest(req, res, path)
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) return send(res, 200, 'text/html; charset=utf-8', withHomeScreen(await currentPage()))
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, 'text/plain; charset=utf-8', 'ok\n')
      if (req.method === 'GET' && path === '/manifest.webmanifest') return send(res, 200, 'application/manifest+json; charset=utf-8', manifestJson())
      const icon = req.method === 'GET' && path ? iconFor(path) : undefined
      if (icon) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': icon.length, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' })
        return void res.end(icon)
      }
      if (req.method === 'GET' && path === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        res.write(': connected\n\n')
        clients.add(res)
        req.on('close', () => clients.delete(res))
        return
      }
      if (path === '/api/fetch-now' || path === '/api/merge' || path === '/api/close') {
        const verdict = checkWrite({ method: req.method ?? '', header: name => (Array.isArray(req.headers[name]) ? req.headers[name]![0] : (req.headers[name] as string | undefined)) })
        if (!verdict.ok) return sendJson(res, verdict.status, { ok: false, message: verdict.message })
        if (path === '/api/fetch-now') return sendJson(res, 200, fetchNow())
        const { status, json } = await act(path === '/api/merge' ? 'merge' : 'close', await readBody(req))
        return sendJson(res, status, json)
      }
      send(res, 404, 'text/plain; charset=utf-8', 'Not found\n')
    })().catch(err => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
      else res.end()
    })
  })

  /** The crash backstop: every minute, cards whose worker has gone quiet are flagged and the lane's manager is told. */
  let sweeper: NodeJS.Timeout | undefined
  const sweepBoard = async (): Promise<void> => {
    const { wakes } = (await boardReady()).sweep(settings.boardStallMs)
    if (wakes.length) await sendWakes(wakes, deps.post)
  }
  if (deps.timers) sweeper = setInterval(() => void sweepBoard().catch(() => undefined), 60_000)

  if (deps.timers) heartbeat = setInterval(() => { for (const c of clients) c.write(': keep-alive\n\n') }, 25_000)

  return {
    server,
    refresh,
    sweepBoard,
    stop: () => {
      for (const t of [refreshTimer, recentTimer, heartbeat, sweeper]) if (t) clearTimeout(t)
      for (const c of clients) c.end()
      server.close()
    },
  }
}
