// The full report: one self-contained HTML page (no network, no files beside it) holding the dashboard and
// the stats with filters, sorting and a drill-down per repo. The Claude pane writes it to disk and opens it;
// the app shows the same page. Pure text in, text out.
//
// The page's script is src/report/client.ts, bundled into reportClient.generated.ts by
// scripts/build-report.mjs (CI checks that it is up to date), so the numbers and charts on the page are
// computed by the same core code as everywhere else.

import { REPORT_CLIENT_JS } from './reportClient.generated'
import { THEMES_CSS } from './themes.generated'
import type { ApiLimits } from './budget'
import type { CatalogData } from './catalog'
import type { Subscription } from './value'
import type { Board, RecentPr, RepoEffort, StatsBoard } from './types'

/**
 * Where a part of the report stands when the page is made, for a host that fills it in after the page is up (the
 * app shows what it already knows first and updates behind it). Absent means that part is complete as given.
 */
export type StatsStatus =
  | { state: 'loading'; text: string; fraction?: number }
  | { state: 'error'; text: string }

/** The same shape, for the dashboard's own update (the page says the repos shown are saved ones). */
export type BoardStatus = StatsStatus

/** What the page is generated from. Everything the page shows is derived from this, nothing is fetched. */
export type ReportData = {
  /** Epoch ms the data was taken; the page's date ranges count back from here, and it says so when it is old. */
  generatedAt: number
  board: Pick<Board, 'owner' | 'repos'>
  stats: Pick<StatsBoard, 'prs' | 'repos' | 'you'> & {
    /** The date (YYYY-MM-DD) the merged-PR history held starts, so the value view can say when a period is only partly covered. */
    coveredFrom?: string
  }
  /** The AI subscriptions from the settings (a name, price and renewal day each); the page can change them and remembers its own. */
  subscriptions?: Subscription[]
  /** Set while the stats are still loading (or failed part way); the Stats tab says so. */
  statsStatus?: StatsStatus
  /** Set while the dashboard shown is a saved one being updated (or the update failed); a banner says so. */
  boardStatus?: BoardStatus
  /**
   * Session time and tokens per repo, from Claude Code's history on this computer, for the Builds tab. Absent when the
   * host cannot read that history, or finds none for these repos: the tab then shows what GitHub holds alone.
   */
  effort?: Record<string, RepoEffort>
  /** PRs opened in the last hour with where each stands, for the ship clock's rim; absent means not known. */
  recentPrs?: RecentPr[]
  /** When the dashboard is next read, epoch ms; `null` while it is being read now; absent when the page is not kept up to date (no countdown shown). */
  nextRefreshAt?: number | null
  /** What is left of GitHub's allowances, for the readout in the header; absent means not known. */
  api?: ApiLimits
  /** A small image as a `data:` address, shown beside the title. Optional; the pane's report has none. */
  logo?: string
  /**
   * Whether the host offers the Agent Board: shows a tab that mounts the board inside this page (the host's script provides
   * `window.shipwatchBoard`). The app and the Claude pane have no board and leave it out, so they show no such tab.
   */
  agentBoard?: boolean
  /**
   * The repo catalog (every repo the account can see, with the user's notes): shows a Catalog tab. Only a host that keeps it
   * supplies this (the app); the others leave it out and show no such tab. Editing needs the host's `window.shipwatch`.
   */
  catalog?: CatalogData
  /** How reading the catalog from GitHub is going; absent when it is idle. */
  catalogStatus?: StatsStatus
}

const BS = String.fromCharCode(92)

/** JSON that is safe inside a <script> element: nothing in it can close the tag or start a comment. */
export const jsonForScript = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</g, `${BS}u003c`)
    .split(String.fromCharCode(0x2028))
    .join(`${BS}u2028`)
    .split(String.fromCharCode(0x2029))
    .join(`${BS}u2029`)

const CSS = `
:root{--bg:#fff;--fg:#1f2328;--dim:#656d76;--line:#d0d7de;--card:#f6f8fa;--accent:#0969da;--on:#0969da;--onfg:#fff;
--fail:#cf222e;--running:#9a6700;--ready:#1a7f37;--pending:#8250df;--merged:#8250df;--draft:#6e7781;--idle:#8c959f}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--dim:#8d96a0;--line:#30363d;--card:#161b22;--accent:#58a6ff;--on:#1f6feb;--onfg:#fff;
--fail:#f85149;--running:#d29922;--ready:#3fb950;--pending:#a371f7;--merged:#a371f7;--draft:#8b949e;--idle:#6e7681}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;-webkit-tap-highlight-color:transparent}
#app{max-width:1200px;margin:0 auto;padding:16px max(16px,env(safe-area-inset-right)) 40px max(16px,env(safe-area-inset-left))}
h1{font-size:20px;margin:0;line-height:1.2}h3{margin:24px 0 8px;font-size:15px}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.dim{color:var(--dim)}.small{font-size:12px}.grow{flex:1}.row{display:flex;gap:8px;align-items:center;margin:8px 0}.wrap{flex-wrap:wrap}.top{align-items:flex-start;gap:24px}
.btn{font:inherit;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer;white-space:nowrap}
.btn:hover{border-color:var(--accent)}.btn:disabled{opacity:.55;cursor:default}
.btn.on{background:var(--on);color:var(--onfg);border-color:var(--on)}
.btn.sm{font-size:12px;padding:2px 8px}.btn.quiet{background:none;color:var(--dim)}.btn.quiet:hover{color:var(--fail);border-color:var(--fail)}
.btn.go{border-color:var(--ready);color:var(--ready)}.btn.go:hover{background:var(--ready);color:var(--bg)}
.seg{display:inline-flex}.seg .btn{border-radius:0}.seg .btn:first-child{border-radius:6px 0 0 6px}.seg .btn:last-child{border-radius:0 6px 6px 0}.seg .btn+.btn{margin-left:-1px}
.label{color:var(--dim);font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;margin-right:2px}
.search{font:inherit;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 10px;min-width:180px}
.tablewrap{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:8px 0}.tablewrap>table{margin:0}
table{width:100%;border-collapse:collapse;margin:8px 0}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--dim);white-space:nowrap}
th.sortable button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;white-space:nowrap}th.sortable button:hover{color:var(--fg)}
tr.click{cursor:pointer}tr.click:hover,tr.click:focus-visible{background:var(--card)}tr.click:focus-visible{outline-offset:-2px}tr.sel{background:var(--card)}
table.compact{width:100%}.fill{flex:1;min-width:min(340px,100%)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:12px 0}.tile{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 16px;min-width:0}
.big{font-size:22px;font-weight:600;line-height:1.25}
header.topbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:0 0 6px}header.topbar .title{display:flex;align-items:baseline;gap:4px 10px;flex-wrap:wrap;min-width:0}
header.topbar .chips{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.pr{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;padding:2px 0}.pr+.pr{margin-top:4px}.pr .acts{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap}
.filters{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}.filters>.row{margin-top:0;margin-bottom:0}
.ship-clock{display:grid;grid-template-columns:auto 1fr;grid-template-areas:"dial head" "dial list" "dial more";grid-template-rows:auto auto 1fr;column-gap:20px;align-items:start;margin:8px 0 16px;padding:12px 16px;border:1px solid var(--line);border-radius:8px;background:var(--card)}
.ship-clock .sc-dial{grid-area:dial;line-height:0;align-self:center}.ship-clock .sc-dial svg{width:180px;height:180px}
.ship-clock .sc-head{grid-area:head}.ship-clock .sc-list{grid-area:list;min-width:0}.ship-clock .sc-more{grid-area:more;margin-top:6px}
.ship-clock .sc-line{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:1px 0}
.ship-clock summary{cursor:pointer;color:var(--dim);font-size:12px;width:max-content}.ship-clock summary:hover{color:var(--fg)}
.tab .busy{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--running);margin-left:6px;vertical-align:middle;animation:pulse 1.2s ease-in-out infinite}
@keyframes pulse{50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){.tab .busy,.meter[data-indeterminate]>div{animation:none}}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;color:#fff;background:var(--idle);white-space:nowrap}
.pill.fail{background:var(--fail)}.pill.running{background:var(--running)}.pill.ready{background:var(--ready)}.pill.pending{background:var(--pending)}.pill.draft{background:var(--draft)}.pill.recent{background:var(--merged)}.pill.released{background:#2dbdb6}td.pills{white-space:nowrap;width:1%}td.pills .pill{vertical-align:middle}td.pills .pill+.pill{margin-left:6px}
.steps{display:flex;flex-wrap:wrap;gap:6px}td.where{min-width:270px}
.step{display:inline-block;font-size:12px;line-height:18px;padding:0 7px;border-radius:4px;border:1px solid var(--line);color:var(--dim);white-space:nowrap}
.step.done{color:var(--ready);border-color:var(--ready)}.step.running{color:var(--running);border-color:var(--running)}.step.failed{color:var(--fail);border-color:var(--fail)}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
.chip{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:2px 4px 2px 10px}.x{font:inherit;background:none;border:0;color:var(--dim);cursor:pointer;padding:0 6px}
.bar{height:4px;border-radius:2px;background:var(--line);margin-top:3px;min-width:56px}.bar>i{display:block;height:100%;border-radius:2px;background:var(--accent)}
.svg{max-width:100%;overflow-x:auto}.svg svg{max-width:100%;height:auto}
.banner{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:10px 14px;margin:8px 0}.banner.bad{border-color:var(--fail)}.banner .part+.part{margin-top:10px;padding-top:10px;border-top:1px solid var(--line)}
.meter{height:6px;border-radius:3px;background:var(--line);overflow:hidden;margin:8px 0}.meter>div{height:100%;width:0;background:var(--ready);transition:width .4s}
.meter[data-indeterminate]>div{width:30%;animation:slide 1.2s ease-in-out infinite}@keyframes slide{0%{margin-left:-30%}100%{margin-left:100%}}
.tabs{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;margin:4px 0 14px;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:10;background:var(--bg)}
a.tab{text-decoration:none}
.tab{font:inherit;text-align:center;padding:10px 12px;background:none;color:var(--dim);border:0;border-bottom:3px solid transparent;margin-bottom:-1px;cursor:pointer;white-space:nowrap}
.tab:hover{background:var(--card);color:var(--fg)}.tab.on{color:var(--fg);font-weight:600;border-bottom-color:var(--accent)}.tab:focus-visible{outline-offset:-2px}
label.check{display:inline-flex;align-items:center;gap:6px;color:var(--dim);cursor:pointer}label.check input{accent-color:var(--accent);width:16px;height:16px;margin:0}
/* Phones and the installed app on a phone: one column, the tabs as a bar along the bottom within thumb reach, the
   dashboard's rows as cards, and wide tables scrolling inside their own box instead of widening the page. */
.ticker{display:none}
@keyframes ticker{to{transform:translateX(-50%)}}
@media (max-width:720px){
#app{--tabbar:49px;padding-top:max(12px,env(safe-area-inset-top));padding-bottom:calc(104px + env(safe-area-inset-bottom))}
h1{font-size:18px}h3{font-size:14px}
header.topbar{gap:8px}header.topbar .title{flex:1 1 100%}header.topbar .grow{display:none}header.topbar .chips{flex:1 1 auto}
/* With the logo, the phone's header is the logo itself, a banner across the top: the title row dissolves so the picture, the "Updated" line and the chips are the header's own rows, and the owner's name is kept for screen readers only. The logo is wide and its lettering sits under it, so it is capped at 75 px tall and centred; at the full width of the screen it would take over the page. */
header.topbar .title.has-logo{display:contents}
header.topbar .logo{flex:0 0 100%;width:100%;height:75px;object-fit:contain;margin:0}
header.topbar .title.has-logo h1{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.tabs{position:fixed;left:0;right:0;bottom:0;top:auto;margin:0;border-bottom:0;border-top:1px solid var(--line);background:var(--card);padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);z-index:50}
.tab{box-sizing:border-box;height:var(--tabbar);display:flex;align-items:center;justify-content:center;padding:0 2px;font-size:13px;border-bottom:0;border-top:3px solid transparent;margin:0}.tab.on{border-top-color:var(--accent);background:none}.tab:hover{background:none}
/* When the data was read, the countdown to the next read and the GitHub allowance run along a ticker pinned just above the tab bar, where a thumb never covers it and it never scrolls away. The bar's height is fixed (--tabbar) so the ticker can sit exactly on it. The header's own copies stay for screen readers only (the ticker is hidden from them). */
header.topbar .updated,header.topbar .chips{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ticker{display:block;position:fixed;left:0;right:0;bottom:calc(var(--tabbar) + 1px + env(safe-area-inset-bottom));z-index:49;overflow:hidden;background:var(--card);border-top:1px solid var(--line);font-size:12px;color:var(--dim)}
.ticker .track{display:flex;width:max-content;animation:ticker 12s linear infinite}
.ticker:active .track{animation-play-state:paused}
.ticker .grp{display:flex;flex:none;min-width:100vw}
.tk{white-space:nowrap;padding:7px 0}.tk::after{content:"\\2022";margin:0 22px;opacity:.5}
.tk[data-tone="low"]{color:var(--running)}.tk[data-tone="critical"]{color:var(--fail)}
@media (prefers-reduced-motion:reduce){.ticker{overflow-x:auto}.ticker .track{animation:none}.ticker .grp+.grp{display:none}}
.scroller{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin-left:-16px;margin-right:-16px;padding:2px 16px;scroll-padding:0 16px}.scroller::-webkit-scrollbar{display:none}.scroller>*{flex:none}
.filters .search{flex:1 1 100%;min-width:0}
input,select,textarea{font-size:16px}
.big{font-size:19px}.tiles{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.tile{padding:8px 12px}
.ship-clock{grid-template-columns:96px 1fr;grid-template-areas:"dial head" "list list" "more more";column-gap:14px;padding:12px}
.ship-clock .sc-dial svg{width:96px;height:96px}.ship-clock .sc-head{align-self:center}.ship-clock .sc-list{margin-top:8px}
table.repos,table.repos tbody{display:block}table.repos thead{display:none}
table.repos tr{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"repo push" "pills pills" "where where" "prs prs";gap:6px 10px;padding:12px;margin:0 0 10px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
table.repos td{display:block;padding:0;border:0;min-width:0}
table.repos td.repo{grid-area:repo;font-size:15px}table.repos td.push{grid-area:push;font-size:12px}table.repos td.pills{grid-area:pills;width:auto;white-space:normal}
table.repos td.where{grid-area:where;min-width:0}table.repos td.prs{grid-area:prs;border-top:1px solid var(--line);padding-top:8px}table.repos td.prs.none{display:none}
.pr{padding:4px 0}.pr .acts{width:100%}
table.sticky1 th:first-child,table.sticky1 td:first-child{position:sticky;left:0;background:var(--bg);z-index:1;box-shadow:1px 0 0 var(--line)}
table.sticky1 tr.click:hover td:first-child,table.sticky1 tr.sel td:first-child{background:var(--card)}
table.sticky1 td:first-child{white-space:nowrap;max-width:42vw;overflow:hidden;text-overflow:ellipsis}.row.top{gap:12px}.row.top>.svg:first-child svg{width:150px}
}
@media (pointer:coarse){.btn,.search,select.theme{min-height:40px}.btn.sm{min-height:34px;padding:4px 12px}.seg .btn{min-height:40px}}
.chip-api{font-size:12px;padding:2px 9px;border:1px solid var(--line);border-radius:10px;color:var(--dim);white-space:nowrap}
.chip-api[data-tone="low"]{color:var(--running);border-color:var(--running)}.chip-api[data-tone="critical"]{color:var(--fail);border-color:var(--fail)}
.logo{height:36px;width:auto;margin-right:4px}
/* The logo is the wide telescope mark. On a desktop-width page it is bigger (so the lettering reads) and the title row is centred on it instead of hanging off the text baseline; the phone layout above is unchanged. */
@media (min-width:721px){.logo{height:60px;margin-right:10px}header.topbar .title{align-items:center}}
/* The logo already says "Shipwatch", so on every width the name beside it is visually hidden (still read aloud). */
header.topbar .title.has-logo .brand{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
select.theme{font:inherit;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 8px}
/* Charts take their text colour from the page so they stay readable on any theme. */
body{--chart-fg:var(--fg);--chart-strong:var(--fg);--chart-dim:var(--dim);--clock-a:var(--accent);--clock-b:var(--merged)}
/* A VisualAssault theme (a body class from the vendored sheet below) re-points the page's own colours at the shared tokens. */
body[class$="-theme"]{--bg:var(--color-bg);--fg:var(--color-text);--dim:var(--color-text-muted);--line:var(--color-border);--card:var(--color-surface);
--accent:var(--color-accent-blue);--on:var(--color-primary-action);--onfg:var(--color-primary-action-text,var(--color-text));
--fail:var(--color-accent-red);--ready:var(--color-accent-green);--running:var(--color-accent-blue);--pending:var(--color-accent-muted);--draft:var(--color-text-muted);--idle:var(--color-accent-muted)}
body[class$="-theme"] .pill{color:var(--color-bg)}
${THEMES_CSS}
`

/** The report page for `data`. */
export const renderReport = (data: ReportData): string => {
  const title = `${data.board.owner || data.stats.you || 'GitHub'} - Shipwatch`
  const safeTitle = title.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:\">" +
    `<title>${safeTitle}</title><style>${CSS}</style></head><body><div id="app"></div>` +
    `<script>window.SHIPWATCH_DATA=${jsonForScript(data)}</script>` +
    `<script>${REPORT_CLIENT_JS.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
  )
}

/** The command that opens `path` in the default program: `start` on Windows, `open` on a Mac, `xdg-open` elsewhere. */
export const openArgv = (isWindows: boolean, isMac: boolean, path: string): string[] =>
  isWindows ? ['cmd', '/c', 'start', '', path.replace(/\//g, String.fromCharCode(92))] : [isMac ? 'open' : 'xdg-open', path]
