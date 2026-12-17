// The script inside the Shipwatch report page. It reads the data the page was generated with and draws the
// dashboard and the stats with filters, sorting and a drill-down per repo. All numbers and charts come from
// the core (aggregate, charts), the same code the Claude pane uses; this file is only the page around them.
//
// Bundled by scripts/build-report.mjs into src/core/reportClient.generated.ts. Do not import a host API.

import { barsSvg, chartColor, donutSvg, legendSvg, linesSvg, weeksSvg } from '../core/charts'
import { ACTIVE_GAP_MS } from '../core/effort'
import { buildProfiles, spanLabel, tokenLabel } from '../core/profile'
import type { BuildProfile } from '../core/profile'
import type { ReportData } from '../core/report'
import { THEME_IDS } from '../core/themes.generated'
import { RANGES, YOU, actorLabel, aggregate, aisIn, bucketFor, commitSeries, compact, earliestKnown, hiddenInView, humansIn, rangeLabel, rangeSince, reposCreatedSince } from '../core/stats'
import type { Level, PrView, RepoView, StatsMode } from '../core/types'
import { DEFAULT_BILLING, DEFAULT_SUBSCRIPTIONS, cleanRenewalDay, costPerPr, dollars, elapsedFraction, isCovered, linesChanged, linesPerDollar, parseSubscriptions, periodDays, recentPeriods, valueIn } from '../core/value'
import type { Subscription } from '../core/value'
import { catalogPanel } from './catalogPanel'
import type { CatalogPanel } from './catalogPanel'
import { clockPanel } from './clockPanel'

const data = (window as unknown as { SHIPWATCH_DATA: ReportData }).SHIPWATCH_DATA

const LEVEL_ORDER: Record<Level, number> = { fail: 0, running: 1, ready: 2, pending: 3, recent: 4, draft: 5, idle: 6 }
const LEVEL_LABEL: Record<Level, string> = {
  fail: 'Failing',
  running: 'Building',
  ready: 'Ready to merge',
  pending: 'Awaiting release',
  recent: 'Merged',
  draft: 'Draft only',
  idle: 'Quiet',
}
/**
 * The pills a repo wears. Most states are one pill. A repo with nothing to act on says how far its work got:
 * Released (the release has caught up with the default branch), or Merged (it has not); and when nothing has
 * moved for days it also wears Quiet, so it can be Released and Quiet, or Merged and Quiet.
 */
const pillsOf = (r: RepoView): Array<{ text: string; cls: string }> => {
  if (r.level !== 'recent' && r.level !== 'idle') return [{ text: LEVEL_LABEL[r.level], cls: r.level }]
  const progress = r.steps[3] === 'done' ? [{ text: 'Released', cls: 'released' }] : r.steps[2] === 'done' ? [{ text: 'Merged', cls: 'recent' }] : []
  return r.level === 'recent' ? progress : [...progress, { text: LEVEL_LABEL.idle, cls: 'idle' }]
}

const STEP_NAMES = ['PR', 'Build', 'Merged', 'Released']

type Sort = { key: string; dir: 1 | -1 }

type State = {
  view: 'dashboard' | 'stats' | 'builds' | 'catalog' | 'agentboard' | 'settings'
  range: (typeof RANGES)[number]
  mode: StatsMode
  humans: StatsMode
  hidden: string[]
  /** The repos being looked at; empty means all of them. */
  repos: string[]
  q: string
  /** 'all', or the text of one pill (see `pillsOf`). */
  level: string
  /** Show draft PRs (and PRs titled "do not merge") and the repos that have only those; off unless asked for. */
  drafts: boolean
  sort: Sort
  dashSort: Sort
  buildSort: Sort
}

const state: State = {
  // /board is the Agent Board tab opened by address (a bookmark, the installed app's start page).
  view: data.agentBoard && location.pathname === '/board' ? 'agentboard' : data.board.repos.length > 0 ? 'dashboard' : 'stats',
  range: 365,
  mode: 'combined',
  humans: 'combined',
  hidden: [],
  repos: [],
  q: '',
  level: 'all',
  drafts: storedDrafts(),
  sort: { key: 'commits', dir: -1 },
  dashSort: { key: 'level', dir: 1 },
  buildSort: { key: 'last', dir: -1 },
}

// Whether to include drafts is remembered between visits; storage can be unavailable, so it is optional.
const DRAFTS_KEY = 'shipwatch-drafts'
function storedDrafts(): boolean {
  try {
    return localStorage.getItem(DRAFTS_KEY) === '1'
  } catch {
    return false
  }
}
function rememberDrafts(on: boolean): void {
  try {
    localStorage.setItem(DRAFTS_KEY, on ? '1' : '0')
  } catch {
    // Not remembered; still applied for this page.
  }
}

// The AI subscriptions: the settings give the starting list, and what is changed in the page is remembered here (when
// storage is available) and wins over them until it is reset.
const SUBS_KEY = 'shipwatch-subscriptions'
function storedSubscriptions(): Subscription[] | undefined {
  try {
    return parseSubscriptions(JSON.parse(localStorage.getItem(SUBS_KEY) ?? 'null'))
  } catch {
    return undefined
  }
}
function rememberSubscriptions(list: Subscription[] | undefined): void {
  try {
    if (list) localStorage.setItem(SUBS_KEY, JSON.stringify(list))
    else localStorage.removeItem(SUBS_KEY)
  } catch {
    // Not remembered; still applied for this page.
  }
}
let chosenSubscriptions: Subscription[] | undefined = storedSubscriptions()

type Child = Node | string | null | false | undefined

const el = (tag: string, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElement => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue
    if (k === 'class') node.className = String(v)
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v as EventListener)
    else node.setAttribute(k, String(v))
  }
  for (const kid of kids) if (kid) node.append(kid)
  return node
}

/** The width the wide charts are drawn at: the page's content box, so they line up with the tables and text. */
const chartWidth = (): number => Math.max(320, Math.round(root.clientWidth - 32))

/** A chart: markup from the core's chart functions, which escape everything they were given. */
const raw = (html: string): HTMLElement => {
  const box = el('div', { class: 'svg' })
  box.innerHTML = html
  return box
}

/** How long ago, as of now (not as of when the data was read, which may have been saved a while back). */
const ago = (iso: string): string => {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return ''
  const m = Math.floor(ms / 60000)
  if (m < 60) return `${Math.max(1, m)}m ago`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

const button = (label: string, active: boolean, onclick: () => void): HTMLElement =>
  el('button', { class: active ? 'btn on' : 'btn', onclick }, label)

/** One of the two tabs under the header; the selected one is marked for screen readers as well as by its look. */
const tab = (label: string, selected: boolean, onclick: () => void, extra: Child = null): HTMLElement =>
  el('button', { class: selected ? 'tab on' : 'tab', role: 'tab', 'aria-selected': selected ? 'true' : 'false', onclick }, label, extra)

/** When the data was read, short: the time alone when it was today, else the date and time. */
const updatedLabel = (ms: number): string => {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

/** Switches tab. With the Agent Board offered the address follows (/board or /), so a reload or bookmark lands on the same tab. */
const showView = (view: State['view']): void => {
  // Another tab starts at its top; tapping the open tab again (on a phone, the bar at the bottom) also scrolls back up.
  if (view !== state.view || window.scrollY > 0) window.scrollTo(0, 0)
  state.view = view
  if (data.agentBoard) {
    try {
      const path = view === 'agentboard' ? '/board' : '/'
      if (location.pathname !== path) history.pushState(null, '', path)
    } catch {
      // The address could not be changed (a page opened from a file); the tab still switches.
    }
  }
  draw()
}

/** What the app offers the page for the catalog (its own `window.shipwatch`); a host without it shows the notes read-only. */
type Bridge = {
  saveCatalogMeta?: (id: string, meta: unknown) => Promise<{ ok: boolean; message?: string; catalog?: NonNullable<ReportData['catalog']> }>
  syncCatalog?: () => Promise<{ ok: boolean; message?: string }>
}
/** Kept between redraws, so its search, filters and open notes survive a redraw of the rest of the page. */
let catalogView: CatalogPanel | undefined
const catalog = (): HTMLElement => {
  const bridge = (window as unknown as { shipwatch?: Bridge }).shipwatch ?? {}
  catalogView ??= catalogPanel(data.catalog!, { save: bridge.saveCatalogMeta, sync: bridge.syncCatalog })
  return catalogView.element
}

/** The board's own script (the host adds it) draws into this box; it is empty when the host's script is missing. */
const agentBoard = (): HTMLElement => {
  const box = el('div', { class: 'ab' })
  const board = (window as unknown as { shipwatchBoard?: { mount: (root: HTMLElement) => void } }).shipwatchBoard
  if (board) board.mount(box)
  else box.append(el('p', { class: 'dim' }, 'The Agent Board is not available here.'))
  return box
}

/** A column heading that sorts by its column: a real button inside, so it works from the keyboard, and `aria-sort` on the sorted one. */
const th = (label: string, key: string, sort: Sort, set: (key: string) => void): HTMLElement =>
  el(
    'th',
    { class: 'sortable', 'aria-sort': sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined },
    el('button', { type: 'button', onclick: () => set(key) }, label + (sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : '')),
  )

/** A table row that opens something: clickable, and reachable with Tab and opened with Enter or Space. */
const clickRow = (cls: string, open: () => void): Record<string, unknown> => ({
  class: cls,
  tabindex: '0',
  onclick: open,
  onkeydown: (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      open()
    }
  },
})

/** A table in a box of its own that scrolls sideways when it is wider than the screen, so the page itself never does. */
const scrollBox = (table: HTMLElement): HTMLElement => el('div', { class: 'tablewrap' }, table)

/** Two or more buttons that pick one of a few options, drawn joined together. */
const segmented = (label: string, options: Array<{ text: string; on: boolean; pick: () => void }>): HTMLElement =>
  el('span', { class: 'seg', role: 'group', 'aria-label': label }, ...options.map(o => el('button', { class: o.on ? 'btn on' : 'btn', 'aria-pressed': o.on ? 'true' : 'false', onclick: o.pick }, o.text)))

const compare = (x: string | number, y: string | number): number => (x < y ? -1 : x > y ? 1 : 0)

/** Only the standalone app and the server offer a way to act on a PR (the preload script or the served page adds this); a report opened from a file has none. */
const bridge = (
  window as unknown as {
    shipwatch?: {
      mergePr?: (repo: string, number: number) => Promise<{ ok: boolean; message: string }>
      closePr?: (repo: string, number: number) => Promise<{ ok: boolean; message: string }>
      fetchNow?: () => Promise<{ ok: boolean; message: string }>
    }
  }
).shipwatch

/**
 * The buttons against an open PR: Merge when it could be merged (not set aside, no conflict, no failing check) and
 * Close always. The app asks the user to confirm and re-reads the PR from GitHub, so these are only the way in, not
 * the decision. They share one line for what the app said back.
 */
const prActions = (repo: string, p: PrView): Child => {
  if (!bridge) return null
  const note = el('span', { class: 'dim small', role: 'status', 'aria-live': 'polite' })
  const buttons: HTMLElement[] = []
  const button = (label: string, title: string, ask: () => Promise<{ ok: boolean; message: string }>, cls = 'btn sm'): HTMLElement => {
    const btn = el('button', { class: cls, title, 'aria-label': `${label}: #${p.number} ${p.title}` }, label)
    btn.addEventListener('click', async () => {
      buttons.forEach(b => b.setAttribute('disabled', ''))
      note.textContent = ' Working...'
      let said = 'Could not reach the app.'
      try {
        said = (await ask()).message
      } catch {
        // Keep the message above.
      }
      buttons.forEach(b => b.removeAttribute('disabled'))
      note.textContent = ` ${said}`
    })
    buttons.push(btn)
    return btn
  }
  const out: Child[] = []
  const mergePr = bridge.mergePr
  if (mergePr && !p.parked && !p.hasConflict && p.checks !== 'failing') {
    const waiting = p.checks === 'running'
    out.push(button(waiting ? 'Merge when checks pass' : 'Merge', waiting ? 'Merges when its checks pass' : 'Merge this PR', () => mergePr(repo, p.number), waiting ? 'btn sm' : 'btn sm go'))
  }
  const closePr = bridge.closePr
  if (closePr) out.push(button('Close', 'Close this PR without merging it', () => closePr(repo, p.number), 'btn sm quiet'))
  return out.length ? el('span', { class: 'acts' }, ...out, note) : null
}

// ---- Dashboard ---------------------------------------------------------------------------------------------

function dashboard(): HTMLElement {
  const needle = state.q.toLowerCase()
  // Drafts and "do not merge" PRs are left out unless asked for: repos with only those are hidden, and such PRs are
  // not listed against the others.
  const draftOnly = data.board.repos.filter(r => r.level === 'draft').length
  const inView = data.board.repos.filter(r => state.drafts || r.level !== 'draft')
  const openPrs = (r: RepoView): PrView[] => (state.drafts ? r.prs : r.prs.filter(p => !p.parked))
  const repos = inView.filter(r => (state.level === 'all' || pillsOf(r).some(p => p.text === state.level)) && r.name.toLowerCase().includes(needle))
  const keyOf: Record<string, (r: RepoView) => string | number> = {
    level: r => LEVEL_ORDER[r.level],
    name: r => r.name.toLowerCase(),
    prs: r => openPrs(r).length,
    pushed: r => -Date.parse(r.pushedAt || '1970-01-01'),
  }
  const pick = keyOf[state.dashSort.key] ?? keyOf.level!
  repos.sort((a, b) => compare(pick(a), pick(b)) * state.dashSort.dir)

  const setSort = (key: string) => {
    state.dashSort = { key, dir: state.dashSort.key === key ? (-state.dashSort.dir as 1 | -1) : 1 }
    draw()
  }
  // One filter button per pill, in the order the levels sort; a repo wearing two pills counts under both.
  const counts = new Map<string, number>()
  for (const r of [...inView].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])) for (const p of pillsOf(r)) counts.set(p.text, (counts.get(p.text) ?? 0) + 1)

  return el(
    'section',
    {},
    clockPanel(() => (state.drafts ? data.recentPrs : data.recentPrs?.filter(p => !p.parked))),
    el(
      'div',
      { class: 'filters' },
      el('input', {
        class: 'search',
        type: 'search',
        placeholder: 'Filter repos',
        'aria-label': 'Filter repos by name',
        autocomplete: 'off',
        spellcheck: 'false',
        value: state.q,
        oninput: (e: Event) => {
          state.q = (e.target as HTMLInputElement).value
          drawKeepFocus('.search')
        },
      }),
      el(
        'div',
        { class: 'row wrap scroller', role: 'group', 'aria-label': 'Show repos by status' },
        button(`All ${inView.length}`, state.level === 'all', () => ((state.level = 'all'), draw())),
        ...[...counts].map(([l, n]) => button(`${l} ${n}`, state.level === l, () => ((state.level = l), draw()))),
      ),
      el('span', { class: 'grow' }),
      el(
        'label',
        { class: 'check', title: 'Draft PRs and PRs titled "do not merge" are left out of the list, the clock and each repo\'s status unless this is on.' },
        el('input', {
          type: 'checkbox',
          checked: state.drafts ? 'checked' : undefined,
          onchange: (e: Event) => {
            state.drafts = (e.target as HTMLInputElement).checked
            if (!state.drafts && state.level === LEVEL_LABEL.draft) state.level = 'all'
            rememberDrafts(state.drafts)
            draw()
          },
        }),
        ` Include drafts${state.drafts || draftOnly === 0 ? '' : ` (${draftOnly} draft-only ${draftOnly === 1 ? 'repo' : 'repos'} hidden)`}`,
      ),
    ),
    scrollBox(el(
      'table',
      { class: 'repos' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          th('Status', 'level', state.dashSort, setSort),
          th('Repo', 'name', state.dashSort, setSort),
          el('th', {}, 'Where it is'),
          th('Open PRs', 'prs', state.dashSort, setSort),
          th('Last push', 'pushed', state.dashSort, setSort),
        ),
      ),
      el(
        'tbody',
        {},
        ...repos.map(r =>
          el(
            'tr',
            { class: `lv-${r.level}` },
            el('td', { class: 'pills' }, ...(r.isInfra ? [el('span', { class: `pill ${r.level}` }, 'Runner outage')] : pillsOf(r).map(p => el('span', { class: `pill ${p.cls}` }, p.text)))),
            el('td', { class: 'repo' }, el('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.name), r.headline ? el('div', { class: 'dim' }, r.headline) : null),
            el('td', { class: 'where' }, el('div', { class: 'steps', 'aria-label': 'Where it is' }, ...r.steps.map((s, i) => el('span', { class: `step ${s}`, title: `${STEP_NAMES[i]}: ${s}` }, STEP_NAMES[i])))),
            el(
              'td',
              { class: openPrs(r).length ? 'prs' : 'prs none' },
              ...(openPrs(r).length
                ? openPrs(r).map(p =>
                    el(
                      'div',
                      { class: 'pr' },
                      el('span', {}, el('a', { href: p.url, target: '_blank', rel: 'noopener' }, `#${p.number}`), ` ${p.title}`, p.isDraft ? el('span', { class: 'dim' }, ' · draft') : p.parked ? el('span', { class: 'dim' }, ' · set aside') : null),
                      prActions(r.name, p),
                    ),
                  )
                : [el('span', { class: 'dim' }, '-')]),
            ),
            el('td', { class: 'dim push', title: r.pushedAt ? `Last push ${new Date(r.pushedAt).toLocaleString()}` : undefined }, ago(r.pushedAt)),
          ),
        ),
      ),
    )),
    repos.length === 0 ? el('p', { class: 'dim' }, 'No repos match.') : null,
  )
}

// ---- Stats -------------------------------------------------------------------------------------------------

/** Commits over time as one line per who, counted on the day their PR merged. */
function commitsOverTime(agg: ReturnType<typeof aggregate>, sinceMs: number, color: (actor: string) => string): HTMLElement {
  const spanDays = (data.generatedAt - sinceMs) / 86_400_000
  const bucket = bucketFor(spanDays)
  const actors = agg.actors.map(a => a.actor)
  const { labels, values } = commitSeries(agg.days, actors, bucket, sinceMs, data.generatedAt)
  const per = bucket === 'day' ? 'day' : bucket === 'week' ? 'week' : 'month'
  return el(
    'div',
    {},
    el('h3', {}, `Commits per ${per}`, el('span', { class: 'dim' }, ' · by the day their PR merged')),
    raw(linesSvg(labels, actors.map(a => ({ label: actorLabel(a), color: color(a), values: values[a] ?? [] })), chartWidth(), 210)),
  )
}

/** PRs merged per day, week or month across the chosen range, stacked by who, empty stretches included. */
function prsOverTime(agg: ReturnType<typeof aggregate>, sinceMs: number, color: (actor: string) => string): HTMLElement {
  const bucket = bucketFor((data.generatedAt - sinceMs) / 86_400_000)
  const who = [...new Set(agg.prDays.flatMap(d => Object.keys(d.prs)))].sort((x, y) => (x === YOU ? -1 : y === YOU ? 1 : 0))
  const { labels, values } = commitSeries(agg.prDays.map(d => ({ date: d.date, commits: d.prs })), who, bucket, sinceMs, data.generatedAt)
  // Months carry their year already; days and weeks show it only when the range crosses a year.
  const crossesYear = labels.length > 0 && labels[0]!.slice(0, 4) !== labels[labels.length - 1]!.slice(0, 4)
  const text = (l: string): string => (bucket === 'month' || crossesYear ? l : l.slice(5))
  const columns = labels.map((l, i) => ({
    label: text(l),
    parts: who.map(a => ({ label: actorLabel(a), value: values[a]![i] ?? 0, color: color(a) })),
  }))
  return el(
    'div',
    {},
    el('h3', {}, `PRs merged per ${bucket}`, el('span', { class: 'dim' }, ` · ${rangeLabel(state.range)}`)),
    raw(weeksSvg(columns, chartWidth(), 170, bucket === 'day' ? 'Day' : bucket === 'week' ? 'Week of' : 'Month')),
  )
}

// ---- What the subscription got you -------------------------------------------------------------------------

/**
 * The AI subscriptions against what shipped: one block per subscription (the AI's name, its price and renewal day), each
 * with the payment periods (renewal day to renewal day) and what the work attributed to that AI came to per dollar. The
 * list ignores the range and repo filters above it: a payment period is the range here. The name is an author label from
 * the stats, so another AI needs no code, only an entry.
 */
function valueSection(): HTMLElement {
  const subs = chosenSubscriptions ?? parseSubscriptions(data.subscriptions) ?? DEFAULT_SUBSCRIPTIONS
  const change = (next: Subscription[] | undefined) => {
    chosenSubscriptions = next
    rememberSubscriptions(next)
    draw()
  }
  const replaceAt = (i: number, patch: Partial<Subscription>) => change(subs.map((x, k) => (k === i ? { ...x, ...patch } : x)))
  const known = [...new Set(['Claude', ...aisIn(data.stats.prs)])]
  const used = new Set(subs.map(x => x.name.toLowerCase()))
  const addable = known.filter(n => !used.has(n.toLowerCase()))
  const held = data.stats.prs.reduce((min, p) => (p.mergedAt < min ? p.mergedAt : min), '9999')
  const coveredFrom = data.stats.coveredFrom || (data.stats.prs.length > 0 ? held.slice(0, 10) : undefined)
  const loading = data.statsStatus?.state === 'loading'
  const now = data.generatedAt
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  const tile = (n: string, label: string) => el('div', { class: 'tile' }, el('div', { class: 'big' }, n), el('div', { class: 'dim' }, label))

  const block = (sub: Subscription, i: number): HTMLElement => {
    const { name, priceUsd, renewalDay } = sub
    const rows = recentPeriods(now, renewalDay, 7).map((p, k) => ({ p, v: valueIn(data.stats.prs, p, name), current: k === 0, partial: !isCovered(p, coveredFrom) || (loading && k > 0) }))
    const cur = rows[0]!
    const fmt = (n: number | undefined, f: (x: number) => string): string => (n === undefined ? '-' : f(n))
    const perPr = (r: (typeof rows)[number]) => fmt(costPerPr(r.v, priceUsd), dollars)
    const perDollar = (r: (typeof rows)[number]) => fmt(linesPerDollar(r.v, priceUsd), n => compact(Math.round(n)))
    const pct = Math.round(elapsedFraction(cur.p, now) * 100)
    return el(
      'div',
      {},
      el(
        'div',
        { class: 'row wrap' },
        el('input', {
          class: 'search',
          list: 'shipwatch-ais',
          value: name,
          'aria-label': 'AI name',
          style: 'min-width:0;width:130px;font-weight:600',
          onchange: (e: Event) => {
            const n = (e.target as HTMLInputElement).value.trim()
            if (n && !subs.some((x, k) => k !== i && x.name.toLowerCase() === n.toLowerCase())) replaceAt(i, { name: n })
            else draw()
          },
        }),
        el(
          'label',
          { class: 'check' },
          'Price per period $',
          el('input', {
            class: 'search',
            type: 'number',
            min: '0',
            step: '0.01',
            value: String(priceUsd),
            style: 'min-width:0;width:80px',
            onchange: (e: Event) => {
              const n = Number((e.target as HTMLInputElement).value)
              replaceAt(i, { priceUsd: Number.isFinite(n) && n >= 0 ? n : priceUsd })
            },
          }),
        ),
        el(
          'label',
          { class: 'check' },
          'Renews on day',
          el('input', {
            class: 'search',
            type: 'number',
            min: '1',
            max: '31',
            step: '1',
            value: String(renewalDay),
            style: 'min-width:0;width:70px',
            onchange: (e: Event) => replaceAt(i, { renewalDay: cleanRenewalDay((e.target as HTMLInputElement).value) ?? renewalDay }),
          }),
          ' of the month',
        ),
        subs.length > 1 ? el('button', { class: 'x', title: `Stop tracking ${name}`, onclick: () => change(subs.filter((_, k) => k !== i)) }, '×') : null,
      ),
      el(
        'div',
        { class: 'tiles' },
        tile(String(cur.v.prs), 'PRs merged this period'),
        tile(`+${compact(cur.v.adds)} −${compact(cur.v.dels)}`, 'lines changed this period'),
        tile(perPr(cur), 'per merged PR'),
        tile(perDollar(cur), 'lines changed per $'),
      ),
      el('p', { class: 'dim' }, `This period: ${day(cur.p.start)} to ${day(cur.p.end - 1)} (${pct}% through its ${periodDays(cur.p)} days)${priceUsd > 0 ? `, ${dollars(priceUsd)} per period` : ''}. The cost per PR and per line is the whole period's price, so it falls as the period fills.`),
      el(
        'table',
        {},
        el('thead', {}, el('tr', {}, el('th', {}, 'Period'), el('th', {}, 'PRs'), el('th', {}, 'Commits'), el('th', {}, 'Lines'), el('th', {}, 'Per PR'), el('th', {}, 'Lines per $'))),
        el(
          'tbody',
          {},
          ...rows.map(r =>
            el(
              'tr',
              {},
              el('td', {}, `${day(r.p.start)} to ${day(r.p.end - 1)}`, r.current ? el('span', { class: 'dim' }, ' · now') : null, r.partial ? el('span', { class: 'dim', title: 'The merged-PR history held does not cover all of this period (or is still loading), so these figures are low.' }, ' · partial') : null),
              el('td', {}, String(r.v.prs)),
              el('td', {}, compact(r.v.commits)),
              el('td', {}, `+${compact(r.v.adds)} −${compact(r.v.dels)} (${compact(linesChanged(r.v))})`),
              el('td', {}, perPr(r)),
              el('td', {}, perDollar(r)),
            ),
          ),
        ),
      ),
    )
  }

  return el(
    'div',
    {},
    el('h3', {}, 'AI subscription value', el('span', { class: 'dim' }, ' · per payment period, work attributed to each AI')),
    el('datalist', { id: 'shipwatch-ais' }, ...known.map(n => el('option', { value: n }))),
    ...subs.map(block),
    el(
      'div',
      { class: 'row wrap' },
      button('Add an AI', false, () => change([...subs, { name: addable[0] ?? 'New AI', ...DEFAULT_BILLING }])),
      chosenSubscriptions ? button('Use the settings', false, () => change(undefined)) : null,
    ),
    el('p', { class: 'dim' }, 'Counts PRs with at least one commit attributed to that AI, and those commits\' lines, by the PR\'s merge date (UTC). The name is the AI as Stats labels it. Work not committed with that AI as author or Co-Authored-By is not counted.'),
  )
}

// ---- Stats still loading -----------------------------------------------------------------------------------
// The app shows the dashboard first and reads the long stats history afterwards, handing the page what it has
// as it arrives (see `shipwatchLive` at the end). Until then the Stats tab says what is going on.

type Status = NonNullable<ReportData['statsStatus']>

/**
 * "Fetch now" under any notice that says Shipwatch will try again, or has paused, to keep within GitHub's allowance:
 * the app goes ahead right away, using the share of the allowance it normally keeps for other tools. Only the app
 * can (a report opened in a browser has no way to).
 */
function fetchNowControl(): HTMLElement[] {
  if (!bridge?.fetchNow) return []
  const ask = bridge.fetchNow
  const note = el('span', { class: 'dim' })
  const btn = el('button', { class: 'btn', title: "Goes ahead now instead of waiting, using the part of GitHub's hourly allowance kept free for your other tools" }, 'Fetch now')
  btn.addEventListener('click', async () => {
    btn.setAttribute('disabled', '')
    note.textContent = ' Working...'
    let said = 'Could not reach the app.'
    try {
      said = (await ask()).message
    } catch {
      // Keep the message above.
    }
    btn.removeAttribute('disabled')
    note.textContent = ` ${said}`
  })
  return [el('div', { class: 'row' }, btn, note, el('span', { class: 'dim' }, 'Uses the allowance kept free for your other tools.'))]
}

/** One part of the notice: a title, what is happening, and a bar while it loads. */
const part = (st: Status, title: string, ...rest: Child[]): HTMLElement => el('div', { class: 'part' }, el('strong', {}, title), el('div', st.state === 'error' ? {} : { class: 'dim' }, st.text || 'Starting...'), ...rest)

const indeterminate = (): HTMLElement => {
  const bar = el('div', { class: 'meter' }, el('div'))
  bar.setAttribute('data-indeterminate', '1')
  return bar
}

/**
 * The one notice under the header, on every tab: what is happening with the dashboard update and with the stats
 * history, in one box, with one "Fetch now" that goes ahead with whatever is waiting.
 */
function fillStatusBanner(box: HTMLElement): void {
  const board = data.boardStatus
  const st = data.statsStatus
  box.className = board?.state === 'error' || st?.state === 'error' ? 'banner bad' : 'banner'
  const parts: HTMLElement[] = []
  if (board) {
    // The dashboard on screen is the one saved last time; this says so, and what is happening about it.
    const saved = `Showing what was saved ${new Date(data.generatedAt).toLocaleString()}.`
    parts.push(
      board.state === 'error'
        ? part(board, 'Could not update from GitHub', el('div', { class: 'dim' }, `${saved} It will try again by itself.`))
        : part({ ...board, text: board.text }, 'Updating from GitHub...', indeterminate(), el('div', { class: 'dim' }, saved)),
    )
  }
  if (st) {
    const held = data.stats.prs.reduce((min, p) => (p.mergedAt < min ? p.mergedAt : min), '9999')
    const heldNote = data.stats.prs.length > 0 ? `Showing what is saved so far (back to ${held.slice(0, 10)}).` : 'Nothing is saved yet.'
    if (st.state === 'error') {
      parts.push(part(st, 'Stats are incomplete', el('div', { class: 'dim' }, `${heldNote} What has loaded is kept; it carries on from there.`)))
    } else {
      const meter = el('div', { class: 'meter' }, el('div'))
      if (typeof st.fraction === 'number') (meter.firstElementChild as HTMLElement).style.width = `${Math.round(st.fraction * 100)}%`
      else meter.setAttribute('data-indeterminate', '1')
      parts.push(part(st, 'Loading your history from GitHub...', meter, el('div', { class: 'dim' }, `${heldNote} Longer ranges fill in as it goes; it only reads what it does not already have.`)))
    }
  }
  box.replaceChildren(...parts, ...fetchNowControl())
}

/** The notice under the header while the dashboard update or the stats load is running, waiting or has failed. */
function statusBanner(): HTMLElement | null {
  if (!data.boardStatus && !data.statsStatus) return null
  const box = el('div', { id: 'status-banner' })
  fillStatusBanner(box)
  return box
}

// ---- GitHub allowance readout ------------------------------------------------------------------------------
// A small chip in the header: how many of GitHub's GraphQL points are left, so it is easy to see if something is
// using them up. The app reads it from the endpoint that costs nothing, every half minute.

function apiChipText(): { text: string; tone: string; title: string } | null {
  const g = data.api?.graphql
  if (!g) return null
  const share = g.limit > 0 ? g.remaining / g.limit : 1
  const reset = new Date(g.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const core = data.api?.core
  return {
    text: `GitHub API ~${g.remaining.toLocaleString()} / ${g.limit.toLocaleString()}`,
    tone: share < 0.1 ? 'critical' : share < 0.3 ? 'low' : 'ok',
    title:
      `GraphQL points left this hour (an estimate, not exact): about ${g.remaining.toLocaleString()} of ${g.limit.toLocaleString()}, resetting at ${reset}.` +
      (core ? ` REST: ${core.remaining.toLocaleString()} of ${core.limit.toLocaleString()}.` : '') +
      ' Taken from the numbers GitHub returns with each read, so it uses no extra points.',
  }
}

// ---- Next refresh countdown --------------------------------------------------------------------------------
// A chip in the header counting down to the app's next read of the dashboard (it can be a long wait when GitHub
// asked to be left alone), and saying so while that read is happening. Only the app keeps it up to date.

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${sec}`
}

function refreshChipText(): string | null {
  const at = data.nextRefreshAt
  if (at === undefined) return null
  if (at === null || at <= Date.now()) return 'Refreshing...'
  return `Next refresh in ${clock(at - Date.now())}`
}

function refreshChip(): HTMLElement | null {
  const text = refreshChipText()
  if (text === null) return null
  const at = data.nextRefreshAt
  const title = typeof at === 'number' ? `The dashboard is read again at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : 'Reading the dashboard from GitHub now.'
  return el('span', { class: 'chip-api', 'data-live': 'refresh', title }, text)
}

// The countdown and the allowance appear more than once (the header's chips, and the phone's ticker with two copies of its
// items so it can loop), so they are found by `data-live` and every copy is updated, never by id.
const liveNodes = (kind: 'refresh' | 'api'): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`[data-live="${kind}"]`))

setInterval(() => {
  const text = refreshChipText()
  if (text !== null) for (const node of liveNodes('refresh')) node.textContent = text
}, 1000)

function apiChip(): HTMLElement | null {
  const c = apiChipText()
  if (!c) return null
  return el('span', { class: 'chip-api', 'data-live': 'api', 'data-tone': c.tone, title: c.title }, c.text)
}

/**
 * The phone's status ticker, scrolling along just above the tab bar: when the data was read, the countdown to the next
 * read and the GitHub allowance. Two copies of the items run end to end so the loop has no gap. The same information is in
 * the header (visually hidden on a phone), so the ticker itself is hidden from screen readers rather than read twice.
 * It is not drawn at desktop width, where the header shows the chips.
 */
function ticker(): HTMLElement {
  const items = (): HTMLElement[] => {
    const out = [el('span', { class: 'tk', title: `Read from GitHub ${new Date(data.generatedAt).toLocaleString()}` }, `Updated ${updatedLabel(data.generatedAt)}`)]
    const refresh = refreshChipText()
    if (refresh !== null) out.push(el('span', { class: 'tk', 'data-live': 'refresh' }, refresh))
    const api = apiChipText()
    if (api) out.push(el('span', { class: 'tk', 'data-live': 'api', 'data-tone': api.tone, title: api.title }, api.text))
    return out
  }
  return el('div', { class: 'ticker', 'aria-hidden': 'true' }, el('div', { class: 'track' }, el('div', { class: 'grp' }, ...items()), el('div', { class: 'grp' }, ...items())))
}

function toggleRepo(repo: string): void {
  state.repos = state.repos.includes(repo) ? state.repos.filter(r => r !== repo) : [...state.repos, repo]
  draw()
}

function stats(): HTMLElement {
  const s = data.stats
  const ais = aisIn(s.prs)
  const people = humansIn(s.prs)
  const sinceMs = rangeSince(state.range, data.generatedAt, earliestKnown(s.repos, s.prs))
  const inScope = state.repos.length > 0 ? s.prs.filter(p => state.repos.includes(p.repo)) : s.prs
  const hiddenNow = hiddenInView(state.hidden, state.mode, state.humans)
  const agg = aggregate(inScope, sinceMs, state.mode, hiddenNow, state.humans)
  // The By-repo chart and table keep listing every repo while some are picked, so more can be added to the comparison.
  const repoAgg = state.repos.length > 0 ? aggregate(s.prs, sinceMs, state.mode, hiddenNow, state.humans) : agg
  const created = reposCreatedSince(s.repos, sinceMs)
  const sum = (pick: (a: (typeof agg.actors)[number]) => number) => agg.actors.reduce((n, a) => n + pick(a), 0)
  const commits = sum(a => a.commits)
  const you = agg.actors.find(a => a.actor === YOU)?.commits ?? 0
  const color = (a: string) => chartColor(a, ais, people)

  const setSort = (key: string) => {
    state.sort = { key, dir: state.sort.key === key ? (-state.sort.dir as 1 | -1) : -1 }
    draw()
  }
  const commitsOf = (r: (typeof repoAgg.repos)[number]) => r.actors.reduce((n, a) => n + a.commits, 0)
  const keyOf: Record<string, (r: (typeof repoAgg.repos)[number]) => string | number> = {
    repo: r => r.repo.toLowerCase(),
    prs: r => r.prs,
    commits: commitsOf,
    adds: r => r.actors.reduce((n, a) => n + a.adds, 0),
    dels: r => r.actors.reduce((n, a) => n + a.dels, 0),
    you: r => (r.actors.find(a => a.actor === YOU)?.commits ?? 0) / Math.max(1, commitsOf(r)),
  }
  const pick = keyOf[state.sort.key] ?? keyOf.commits!
  const repoRows = [...repoAgg.repos].sort((a, b) => compare(pick(a), pick(b)) * state.sort.dir)

  const tile = (n: string, label: string) => el('div', { class: 'tile' }, el('div', { class: 'big' }, n), el('div', { class: 'dim' }, label))

  return el(
    'section',
    {},
    el(
      'div',
      { class: 'row wrap scroller', role: 'group', 'aria-label': 'Date range' },
      ...RANGES.map(d => button(rangeLabel(d), state.range === d, () => ((state.range = d), draw()))),
    ),
    el('div', { class: 'dim small' }, `${new Date(sinceMs).toLocaleDateString()} to ${new Date(data.generatedAt).toLocaleDateString()}`),
    el(
      'div',
      { class: 'row wrap' },
      el('span', { class: 'label' }, 'AI'),
      segmented('How to show the AIs', [
        { text: 'Together', on: state.mode === 'combined', pick: () => ((state.mode = 'combined'), draw()) },
        { text: 'Each AI', on: state.mode === 'separate', pick: () => ((state.mode = 'separate'), draw()) },
      ]),
      // One switch per AI, only while they are shown one by one.
      ...(state.mode === 'separate' ? ais : []).map(ai =>
        button(`${state.hidden.includes(ai) ? '○' : '●'} ${ai}`, !state.hidden.includes(ai), () => {
          state.hidden = state.hidden.includes(ai) ? state.hidden.filter(h => h !== ai) : [...state.hidden, ai]
          draw()
        }),
      ),
    ),
    people.length > 0
      ? el(
          'div',
          { class: 'row wrap' },
          el('span', { class: 'label' }, 'Other people'),
          segmented('How to show other people', [
            { text: 'Together', on: state.humans === 'combined', pick: () => ((state.humans = 'combined'), draw()) },
            { text: 'Each person', on: state.humans === 'separate', pick: () => ((state.humans = 'separate'), draw()) },
          ]),
          ...(state.humans === 'separate' ? people : []).map(h =>
            button(`${state.hidden.includes(h) ? '○' : '●'} ${actorLabel(h)}`, !state.hidden.includes(h), () => {
              state.hidden = state.hidden.includes(h) ? state.hidden.filter(x => x !== h) : [...state.hidden, h]
              draw()
            }),
          ),
        )
      : null,
    state.repos.length > 0
      ? el(
          'div',
          { class: 'row wrap' },
          el('span', { class: 'label' }, 'Only'),
          ...state.repos.map(r => el('span', { class: 'chip' }, r, el('button', { class: 'x', title: `Stop looking at ${r}`, 'aria-label': `Stop looking at ${r}`, onclick: () => toggleRepo(r) }, '×'))),
          state.repos.length > 1 ? button('Clear', false, () => ((state.repos = []), draw())) : null,
        )
      : null,
    el(
      'div',
      { class: 'tiles' },
      tile(String(agg.prs), 'PRs merged'),
      tile(compact(commits), 'commits'),
      tile(`+${compact(sum(a => a.adds))} −${compact(sum(a => a.dels))}`, 'lines changed'),
      tile(String(created.length), 'repos created'),
    ),
    commits === 0 ? el('p', { class: 'dim' }, 'Nothing merged in this range.') : null,
    commits > 0
      ? el(
          'div',
          { class: 'row wrap top' },
          raw(donutSvg(agg.actors.map(a => ({ label: actorLabel(a.actor), value: a.commits, color: color(a.actor) })), `${Math.round((you / commits) * 100)}%`, 'You, by commits')),
          el(
            'div',
            { class: 'fill' },
            raw(legendSvg(agg.actors.map(a => ({ label: actorLabel(a.actor), color: color(a.actor) })), 260)),
            scrollBox(el(
              'table',
              { class: 'compact' },
              el('thead', {}, el('tr', {}, el('th', {}, 'Who'), el('th', {}, 'Share'), el('th', {}, 'Commits'), el('th', {}, 'Lines'), el('th', {}, 'PRs'))),
              el(
                'tbody',
                {},
                ...agg.actors.map(a =>
                  el(
                    'tr',
                    {},
                    el('td', {}, el('span', { class: 'dot', style: `background:${color(a.actor)}` }), actorLabel(a.actor)),
                    el('td', {}, `${Math.round((a.commits / commits) * 100)}%`),
                    el('td', {}, compact(a.commits)),
                    el('td', {}, `+${compact(a.adds)} −${compact(a.dels)}`),
                    el('td', {}, String(a.prs)),
                  ),
                ),
              ),
            )),
          ),
        )
      : null,
    valueSection(),
    agg.mixed > 0 ? el('p', { class: 'dim' }, `${agg.mixed} PR${agg.mixed === 1 ? ' has' : 's have'} commits from more than one of the above.`) : null,
    el('p', { class: 'dim small' }, "Attributed by each commit's author and Co-Authored-By lines, not by who typed the code. Lines are added and removed in commits, so a commit that rewrites an earlier one counts again."),
    agg.days.length > 0 ? commitsOverTime(agg, sinceMs, color) : null,
    agg.prDays.length > 0 ? prsOverTime(agg, sinceMs, color) : null,
    repoRows.length > 0
      ? el(
          'div',
          {},
          el('h3', {}, 'By repo', el('span', { class: 'dim' }, ' · pick repos to look at them alone or side by side')),
          el(
            'div',
            {
              onclick: (e: Event) => {
                const repo = (e.target as Element).closest('[data-pick]')?.getAttribute('data-pick')
                if (repo) toggleRepo(repo)
              },
            },
            raw(
              barsSvg(
                repoRows.slice(0, 12).map(r => ({
                  label: r.repo,
                  parts: r.actors.map(a => ({ label: actorLabel(a.actor), value: a.commits, color: color(a.actor) })),
                  note: `${r.prs} PR${r.prs === 1 ? '' : 's'}`,
                  pick: r.repo,
                  selected: state.repos.includes(r.repo),
                  faded: state.repos.length > 0 && !state.repos.includes(r.repo),
                })),
                chartWidth(),
              ),
            ),
          ),
          scrollBox(el(
            'table',
            { class: 'sticky1' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                th('Repo', 'repo', state.sort, setSort),
                th('PRs', 'prs', state.sort, setSort),
                th('Commits', 'commits', state.sort, setSort),
                th('Added', 'adds', state.sort, setSort),
                th('Removed', 'dels', state.sort, setSort),
                th('You', 'you', state.sort, setSort),
              ),
            ),
            el(
              'tbody',
              {},
              ...repoRows.map(r => {
                const c = commitsOf(r)
                const mine = r.actors.find(a => a.actor === YOU)?.commits ?? 0
                return el(
                  'tr',
                  { ...clickRow(state.repos.includes(r.repo) ? 'click sel' : 'click', () => toggleRepo(r.repo)), 'aria-pressed': state.repos.includes(r.repo) ? 'true' : 'false' },
                  el('td', {}, r.repo),
                  el('td', {}, String(r.prs)),
                  el('td', {}, compact(c)),
                  el('td', {}, `+${compact(r.actors.reduce((n, a) => n + a.adds, 0))}`),
                  el('td', {}, `−${compact(r.actors.reduce((n, a) => n + a.dels, 0))}`),
                  el('td', {}, c ? `${Math.round((mine / c) * 100)}%` : '-'),
                )
              }),
            ),
          )),
        )
      : null,
    created.length > 0
      ? el('div', {}, el('h3', {}, 'Repos created'), el('p', {}, created.map(r => `${r.name} (${r.createdAt.slice(0, 10)})${r.isArchived ? ' archived' : ''}`).join(' · ')))
      : null,
  )
}

// ---- Page --------------------------------------------------------------------------------------------------

/**
 * The Builds tab: every app's profile side by side, to compare how long each took to get where it is. What went in
 * (calendar days, days with work, and, when the app can read Claude Code's history, session time and tokens) against
 * what it came to (PRs, commits, lines, releases). A row opens that repo's stats.
 */
function builds(): HTMLElement {
  const releases: Record<string, number> = {}
  for (const r of data.board.repos) if (typeof r.releases === 'number') releases[r.name] = r.releases
  const list = buildProfiles(data.stats.prs, data.stats.repos, data.effort, releases)
  const withEffort = !!data.effort && Object.keys(data.effort).length > 0
  const hours = (p: BuildProfile): number => (p.effort ? p.effort.activeMs / 3_600_000 : -1)
  const keyOf: Record<string, (p: BuildProfile) => string | number> = {
    repo: p => p.repo.toLowerCase(),
    started: p => p.startedAt,
    last: p => p.lastMergeAt,
    calendar: p => p.calendarDays,
    days: p => p.activeDays,
    time: hours,
    tokens: p => p.effort?.tokens ?? -1,
    prs: p => p.prs,
    commits: p => p.commits,
    ai: p => p.aiShare,
    lines: p => p.netLines,
    releases: p => p.releases ?? -1,
    rate: p => p.linesPerHour ?? -1,
  }
  const pick = keyOf[state.buildSort.key] ?? keyOf.last!
  const rows = [...list].sort((a, b) => compare(pick(a), pick(b)) * state.buildSort.dir)
  const setSort = (key: string) => {
    state.buildSort = { key, dir: state.buildSort.key === key ? (-state.buildSort.dir as 1 | -1) : -1 }
    draw()
  }
  const sum = (pickN: (p: BuildProfile) => number) => list.reduce((n, p) => n + pickN(p), 0)
  const tile = (n: string, label: string) => el('div', { class: 'tile' }, el('div', { class: 'big' }, n), el('div', { class: 'dim' }, label))
  const maxDays = Math.max(1, ...list.map(p => p.calendarDays))
  const maxHours = Math.max(0.01, ...list.map(hours))
  const bar = (fraction: number) => el('div', { class: 'topbar' }, el('i', { style: `width:${Math.max(2, Math.round(fraction * 100))}%` }))
  const cell = (text: string, fraction?: number) => el('td', {}, text, fraction === undefined ? null : bar(fraction))
  const head = (label: string, key: string, title: string) => {
    const t = th(label, key, state.buildSort, setSort)
    t.title = title
    return t
  }

  return el(
    'section',
    {},
    el('p', { class: 'dim' }, 'How long each app took to get where it is, against what it came to. Pick a row for that repo’s stats.'),
    el(
      'div',
      { class: 'tiles' },
      tile(String(list.length), 'apps'),
      withEffort ? tile(spanLabel(sum(p => p.effort?.activeMs ?? 0)), 'session time with Claude Code') : null,
      withEffort ? tile(tokenLabel(sum(p => p.effort?.tokens ?? 0)), 'AI tokens') : null,
      tile(String(sum(p => p.prs)), 'PRs merged'),
      tile(compact(sum(p => p.netLines)), 'net lines'),
    ),
    withEffort
      ? null
      : el(
          'p',
          { class: 'dim' },
          'Session time and tokens come from Claude Code’s history on this computer, and none was found for these repos; this view shows what GitHub holds.',
        ),
    list.length === 0
      ? el('p', { class: 'dim' }, 'Nothing merged yet, so there is nothing to profile.')
      : scrollBox(el(
          'table',
          { class: 'sticky1' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              head('App', 'repo', 'The repository'),
              head('Started', 'started', 'When the repository was created'),
              head('Calendar', 'calendar', 'Days from the repository’s creation to its last merged PR'),
              head('Days worked', 'days', 'Days on which a PR merged'),
              withEffort ? head('Session time', 'time', `Time in Claude Code sessions on this computer; a break of more than ${ACTIVE_GAP_MS / 60_000} minutes is not counted`) : null,
              withEffort ? head('Tokens', 'tokens', 'Tokens the AI took in and wrote (new input, output and cache writes)') : null,
              head('PRs', 'prs', 'Pull requests merged'),
              head('Commits', 'commits', 'Commits in those PRs, automation left out'),
              head('AI', 'ai', 'Share of those commits with an AI named on them'),
              head('Net lines', 'lines', 'Lines added less lines removed'),
              head('Releases', 'releases', 'Releases published'),
              withEffort ? head('Lines/hour', 'rate', 'Net lines per hour of session time') : null,
            ),
          ),
          el(
            'tbody',
            {},
            ...rows.map(p =>
              el(
                'tr',
                clickRow('click', () => {
                  state.repos = [p.repo]
                  showView('stats')
                }),
                el('td', { style: 'font-weight:600' }, p.repo),
                cell(p.startedAt ? new Date(p.startedAt).toLocaleDateString() : '–'),
                cell(p.calendarDays ? `${p.calendarDays} d` : '–', p.calendarDays / maxDays),
                cell(String(p.activeDays)),
                withEffort ? cell(p.effort ? spanLabel(p.effort.activeMs) : '–', p.effort ? hours(p) / maxHours : undefined) : null,
                withEffort ? cell(p.effort ? tokenLabel(p.effort.tokens) : '–') : null,
                cell(String(p.prs)),
                cell(String(p.commits)),
                cell(p.commits > 0 ? `${Math.round(p.aiShare * 100)}%` : '–'),
                cell(compact(p.netLines)),
                cell(p.releases === undefined ? '–' : String(p.releases)),
                withEffort ? cell(p.linesPerHour === undefined ? '–' : compact(Math.round(p.linesPerHour))) : null,
              ),
            ),
          ),
        )),
  )
}

const root = document.getElementById('app')!

// A VisualAssault theme is chosen on the Settings tab and remembered; storage can be unavailable, so it is optional.
const THEME_KEY = 'shipwatch-theme'
const themeLabel = (id: string): string => id.replace(/-theme$/, '').split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
const storedTheme = (): string => {
  try {
    const t = localStorage.getItem(THEME_KEY) ?? ''
    return THEME_IDS.includes(t) ? t : ''
  } catch {
    return ''
  }
}
const applyTheme = (id: string): void => {
  document.body.className = id
  try {
    if (id) localStorage.setItem(THEME_KEY, id)
    else localStorage.removeItem(THEME_KEY)
  } catch {
    // Not remembered; still applied for this page.
  }
}
applyTheme(storedTheme())

/** The Settings tab: for now the theme. The choice is applied at once and kept on this device (see `applyTheme`). */
const settings = (): HTMLElement =>
  el(
    'section',
    { class: 'settings' },
    el('h3', {}, 'Settings'),
    el(
      'div',
      { class: 'row' },
      el('label', { for: 'theme', class: 'label' }, 'Theme'),
      el(
        'select',
        { id: 'theme', class: 'theme', onchange: (e: Event) => applyTheme((e.target as HTMLSelectElement).value) },
        el('option', { value: '' }, 'Default theme'),
        ...THEME_IDS.map(id => el('option', { value: id, selected: id === document.body.className ? 'selected' : undefined }, themeLabel(id))),
      ),
    ),
    el('p', { class: 'dim small' }, 'The theme is remembered on this device.'),
  )

function draw(): void {
  const owner = data.board.owner || data.stats.you || 'GitHub'
  const statsLoading = data.statsStatus?.state === 'loading'
  root.replaceChildren(
    el(
      'header',
      { class: 'topbar' },
      el(
        'div',
        { class: data.logo ? 'title has-logo' : 'title' },
        data.logo ? el('img', { class: 'logo', src: data.logo, alt: '' }) : null,
        // The logo spells out "Shipwatch", so the name is hidden from sight but stays in the page for screen readers (see .has-logo .brand in the core's styles).
        el('h1', {}, owner, el('span', { class: 'brand' }, ' · Shipwatch')),
        el('span', { class: 'dim small updated', title: `Read from GitHub ${new Date(data.generatedAt).toLocaleString()}` }, `Updated ${updatedLabel(data.generatedAt)}`),
      ),
      el('span', { class: 'grow' }),
      el('div', { class: 'chips' }, refreshChip(), apiChip()),
    ),
    // The views are tabs: one row of their own, equal columns across the full width.
    el(
      'nav',
      { class: 'tabs', role: 'tablist', 'aria-label': 'Views' },
      tab('Dashboard', state.view === 'dashboard', () => showView('dashboard')),
      tab('Stats', state.view === 'stats', () => showView('stats'), statsLoading ? el('span', { class: 'busy', role: 'img', title: 'Still loading', 'aria-label': 'still loading' }) : null),
      tab('Builds', state.view === 'builds', () => showView('builds')),
      ...(data.catalog ? [tab('Catalog', state.view === 'catalog', () => showView('catalog'))] : []),
      // The server's Agent Board: a tab like the others, drawn by the host's script into this same page.
      ...(data.agentBoard ? [tab('Agent Board', state.view === 'agentboard', () => showView('agentboard'))] : []),
      tab('Settings', state.view === 'settings', () => showView('settings')),
    ),
    ticker(),
    ...(data.boardStatus || data.statsStatus ? [statusBanner()!] : []),
    state.view === 'agentboard' ? agentBoard() : state.view === 'catalog' && data.catalog ? catalog() : state.view === 'settings' ? settings() : state.view === 'dashboard' ? dashboard() : state.view === 'builds' ? builds() : stats(),
  )
}

/** Redraws after a keystroke in the filter box without losing the caret. */
function drawKeepFocus(selector: string): void {
  const at = document.querySelector<HTMLInputElement>(selector)?.selectionStart ?? null
  draw()
  const after = document.querySelector<HTMLInputElement>(selector)
  if (after) {
    after.focus()
    if (at !== null) after.setSelectionRange(at, at)
  }
}

window.addEventListener('popstate', () => {
  if (!data.agentBoard) return
  state.view = location.pathname === '/board' ? 'agentboard' : state.view === 'agentboard' ? (data.board.repos.length > 0 ? 'dashboard' : 'stats') : state.view
  draw()
})
draw()

// The charts are drawn at the page's width, so a resized window redraws the Stats tab to fit.
let drawnWidth = chartWidth()
let resizeTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    const w = chartWidth()
    if (w === drawnWidth) return
    drawnWidth = w
    if (state.view === 'stats') draw()
  }, 150)
})

/**
 * What the host calls to fill the stats in after the page is up: `setStats` with the history so far (the page
 * keeps its tab, filters and range), `setStatus` with how loading is going (or nothing when it is done).
 * Progress updates only repaint the notice, so a long load does not keep redrawing the page under the reader.
 */
;(window as unknown as { shipwatchLive: unknown }).shipwatchLive = {
  setStats(stats: ReportData['stats']): void {
    data.stats = stats
    draw()
  },
  /** Session time and tokens read from Claude Code's history; the Builds tab picks them up. */
  setEffort(effort: NonNullable<ReportData['effort']>): void {
    data.effort = effort
    if (state.view === 'builds') draw()
  },
  /** A freshly read dashboard replaces the saved one on screen; the tab, filters and sort stay as they are. */
  setBoard(board: ReportData['board'], generatedAt: number, recent: ReportData['recentPrs'] | null): void {
    data.board = board
    data.generatedAt = generatedAt
    if (recent) data.recentPrs = recent
    draw()
  },
  /** The catalog was read again from GitHub (or changed): the tab takes it without being redrawn under the reader. */
  setCatalog(next: NonNullable<ReportData['catalog']>, status: ReportData['catalogStatus'] | null): void {
    const hadTab = !!data.catalog
    data.catalog = next
    data.catalogStatus = status ?? undefined
    if (hadTab && catalogView) catalogView.update(next, status)
    else draw()
  },
  /** How updating the dashboard is going; null once the dashboard on screen is current. */
  setBoardStatus(status: ReportData['boardStatus'] | null): void {
    const before = data.boardStatus?.state
    data.boardStatus = status ?? undefined
    const box = document.getElementById('status-banner')
    if (box && (data.boardStatus || data.statsStatus) && before === status?.state) fillStatusBanner(box)
    else draw()
  },
  /** The last hour's PRs; the clock picks them up on its next tick. */
  setRecent(recent: NonNullable<ReportData['recentPrs']>): void {
    data.recentPrs = recent
  },
  /** When the dashboard is next read (epoch ms), or null while it is being read; the countdown in the header follows it. */
  setNextRefresh(at: number | null): void {
    const had = data.nextRefreshAt !== undefined
    data.nextRefreshAt = at
    const nodes = liveNodes('refresh')
    const text = refreshChipText()
    if (nodes.length > 0 && text !== null) {
      const title = typeof at === 'number' ? `The dashboard is read again at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : 'Reading the dashboard from GitHub now.'
      for (const node of nodes) {
        node.textContent = text
        node.title = title
      }
    } else if (!had) {
      draw()
    }
  },
  /** What is left of GitHub's allowances; only the chip in the header is repainted. */
  setApi(api: NonNullable<ReportData['api']>): void {
    data.api = api
    const c = apiChipText()
    const nodes = liveNodes('api')
    if (c && nodes.length > 0) {
      for (const node of nodes) {
        node.dataset.tone = c.tone
        node.title = c.title
        node.textContent = c.text
      }
    } else {
      draw()
    }
  },
  setStatus(status: ReportData['statsStatus'] | null): void {
    const before = data.statsStatus?.state
    data.statsStatus = status ?? undefined
    const box = document.getElementById('status-banner')
    if (box && (data.boardStatus || data.statsStatus) && before === status?.state) fillStatusBanner(box)
    else draw()
  },
}
