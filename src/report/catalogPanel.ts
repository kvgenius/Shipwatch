// The Catalog tab: every repo the account can see, with search, filters, sorting, and the user's own notes per
// repo. It draws only inside its own box (so typing in the search box never redraws the rest of the page), and
// keeps its own view state. Saving goes through `save`, which the host supplies (the app writes to disk); without
// it the notes show but cannot be edited.

import { EMPTY_META, NO_FILTER, STATUSES, cleanMeta, facets, filterRepos, parseTags, sortRepos } from '../core/catalog'
import type { CatalogData, CatalogFilter, CatalogRepo, CatalogSortKey, RepoMeta } from '../core/catalog'

export type CatalogHost = {
  /** Keeps one repo's notes; resolves to what is held after, or says why not. */
  save?: (id: string, meta: RepoMeta) => Promise<{ ok: boolean; message?: string; catalog?: CatalogData }>
  /** Reads the repos from GitHub again now. */
  sync?: () => Promise<{ ok: boolean; message?: string }>
}

type Child = Node | string | null | false | undefined
const el = (tag: string, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElement => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue
    if (k === 'class') node.className = String(v)
    else if (k === 'value') (node as HTMLInputElement).value = String(v)
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v as EventListener)
    else node.setAttribute(k, String(v))
  }
  for (const kid of kids) if (kid) node.append(kid)
  return node
}

const STATUS_LABEL = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : 'No status')

/** A link only when it is an ordinary web address (the page's own rule for what may open). */
const safeUrl = (u: string): string => (/^https:\/\//i.test(u) ? u : '')

const ago = (iso: string): string => {
  const ms = Date.now() - Date.parse(iso)
  if (!iso || !Number.isFinite(ms)) return '–'
  const d = Math.floor(ms / 86_400_000)
  if (d < 1) return 'today'
  if (d < 60) return `${d}d ago`
  if (d < 730) return `${Math.floor(d / 30)}mo ago`
  return `${Math.floor(d / 365)}y ago`
}

export type CatalogPanel = { element: HTMLElement; update: (data: CatalogData, status?: { state: string; text: string } | null) => void }

export const catalogPanel = (initial: CatalogData, host: CatalogHost): CatalogPanel => {
  let data = initial
  let busy: { state: string; text: string } | null = null
  let filter: CatalogFilter = { ...NO_FILTER, archived: 'all' }
  let sort: { key: CatalogSortKey; dir: 1 | -1 } = { key: 'pushed', dir: -1 }
  /** The repo whose notes are open, and a message about its last save. */
  let open = ''
  let message = ''
  const box = el('section', { class: 'catalog' })

  const set = (patch: Partial<CatalogFilter>, keep?: string): void => {
    filter = { ...filter, ...patch }
    render(keep)
  }

  const select = (label: string, key: keyof CatalogFilter, options: Array<[string, string]>): HTMLElement =>
    el(
      'label',
      { class: 'check' },
      label,
      el(
        'select',
        { class: 'theme', 'aria-label': label, onchange: (e: Event) => set({ [key]: (e.target as HTMLSelectElement).value } as Partial<CatalogFilter>) },
        ...options.map(([v, t]) => el('option', { value: v, selected: String(filter[key]) === v ? 'selected' : undefined }, t)),
      ),
    )

  const th = (label: string, key: CatalogSortKey): HTMLElement =>
    el(
      'th',
      { class: 'sortable', 'aria-sort': sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined },
      el(
        'button',
        {
          type: 'button',
          onclick: () => {
            sort = { key, dir: sort.key === key ? (sort.dir === 1 ? -1 : 1) : key === 'pushed' || key === 'updated' ? -1 : 1 }
            render()
          },
        },
        label + (sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''),
      ),
    )

  const editor = (r: CatalogRepo): HTMLElement => {
    const m = data.meta[r.id] ?? EMPTY_META
    const notes = el('textarea', { rows: '5', class: 'search', style: 'width:100%', 'aria-label': 'Notes', value: m.notes }) as HTMLTextAreaElement
    const tags = el('input', { class: 'search', 'aria-label': 'Tags', placeholder: 'tags, separated by commas', value: m.tags.join(', ') }) as HTMLInputElement
    const category = el('input', { class: 'search', 'aria-label': 'Category', placeholder: 'category (e.g. game, tool)', value: m.category }) as HTMLInputElement
    const status = el(
      'select',
      { class: 'theme', 'aria-label': 'Status' },
      el('option', { value: '' }, 'No status'),
      ...STATUSES.map(s => el('option', { value: s, selected: m.status === s ? 'selected' : undefined }, STATUS_LABEL(s))),
    ) as HTMLSelectElement
    const note = el('span', { class: 'dim small', role: 'status' }, message)
    const saveBtn = el(
      'button',
      {
        class: 'btn go sm',
        disabled: host.save ? undefined : 'disabled',
        onclick: async () => {
          if (!host.save) return
          const meta = cleanMeta({ notes: notes.value, tags: parseTags(tags.value), category: category.value, status: status.value })
          message = 'Saving...'
          note.textContent = message
          try {
            const res = await host.save(r.id, meta)
            if (res.ok && res.catalog) data = res.catalog
            message = res.ok ? 'Saved.' : (res.message ?? 'Could not save.')
          } catch (err) {
            message = err instanceof Error ? err.message : 'Could not save.'
          }
          render()
        },
      },
      'Save',
    )
    return el(
      'div',
      { class: 'banner' },
      r.missingSince !== undefined
        ? el('p', { class: 'small', style: 'color:var(--fail)' }, `GitHub no longer returns this repo (not seen since ${new Date(r.lastSeenAt).toLocaleDateString()}): deleted, renamed, moved, or you lost access. Your notes are kept.`)
        : null,
      host.save ? null : el('p', { class: 'dim small' }, 'Notes can only be edited in the Shipwatch app.'),
      el('div', { class: 'row wrap' }, status, category, tags),
      notes,
      el('div', { class: 'row' }, saveBtn, el('button', { class: 'btn sm quiet', onclick: () => ((open = ''), (message = ''), render()) }, 'Close'), note),
    )
  }

  const row = (r: CatalogRepo): HTMLElement[] => {
    const m = data.meta[r.id] ?? EMPTY_META
    const url = safeUrl(r.url)
    const gone = r.missingSince !== undefined
    const tr = el(
      'tr',
      {
        class: 'click' + (open === r.id ? ' sel' : ''),
        tabindex: '0',
        onclick: (e: Event) => {
          if ((e.target as HTMLElement).closest('a')) return
          open = open === r.id ? '' : r.id
          message = ''
          render()
        },
        onkeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            open = open === r.id ? '' : r.id
            message = ''
            render()
          }
        },
      },
      el(
        'td',
        { style: 'font-weight:600' },
        url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, r.name) : r.name,
        el('div', { class: 'dim small' }, r.owner),
      ),
      el('td', { class: 'dim' }, r.description || '–'),
      el(
        'td',
        { class: 'pills' },
        el('span', { class: r.isPrivate ? 'pill draft' : 'pill ready' }, r.isPrivate ? 'private' : 'public'),
        r.isArchived ? el('span', { class: 'pill' }, 'archived') : null,
        r.isFork ? el('span', { class: 'pill pending' }, 'fork') : null,
        gone ? el('span', { class: 'pill fail', title: 'GitHub no longer returns this repo' }, 'gone from GitHub') : null,
      ),
      el('td', {}, r.language || '–'),
      el('td', { title: r.pushedAt }, ago(r.pushedAt)),
      el('td', {}, m.status ? STATUS_LABEL(m.status) : '–', m.category ? el('div', { class: 'dim small' }, m.category) : null),
      el('td', { class: 'small' }, m.tags.join(', ') || (m.notes ? '' : '–'), m.notes ? el('span', { class: 'dim', title: 'Has notes' }, ' 📝') : null),
    )
    if (open !== r.id) return [tr]
    return [tr, el('tr', {}, el('td', { colspan: '7' }, editor(r)))]
  }

  /** `keep` is the selector of a box to give focus back to (the search box, which redraws on each key). */
  function render(keep?: string): void {
    const f = facets(data.repos, data.meta)
    const shown = sortRepos(filterRepos(data.repos, data.meta, filter), data.meta, sort.key, sort.dir)
    const missing = data.repos.filter(r => r.missingSince !== undefined).length
    const at = keep ? (box.querySelector<HTMLInputElement>(keep)?.selectionStart ?? null) : null
    const tri = (): Array<[string, string]> => [['all', 'Show'], ['hide', 'Hide'], ['only', 'Only']]
    box.replaceChildren(
      ...[
      el(
        'div',
        { class: 'row wrap' },
        el('h3', { style: 'margin:0' }, 'Repo catalog'),
        el('span', { class: 'dim small' }, `${shown.length} of ${data.repos.length} repos` + (missing ? `, ${missing} gone from GitHub` : '') + (data.syncedAt ? ` · synced ${new Date(data.syncedAt).toLocaleString()}` : ' · not synced yet')),
        el('span', { class: 'grow' }),
        host.sync
          ? el(
              'button',
              {
                class: 'btn sm',
                disabled: busy?.state === 'loading' ? 'disabled' : undefined,
                onclick: async () => {
                  busy = { state: 'loading', text: 'Reading your repositories from GitHub...' }
                  render()
                  const res = await host.sync!().catch(err => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
                  // The host's `update` will have replaced the data and status when it succeeded.
                  if (!res.ok) busy = { state: 'error', text: res.message ?? 'Could not read GitHub.' }
                  else if (busy?.state === 'loading') busy = null
                  render()
                },
              },
              'Sync from GitHub',
            )
          : null,
      ),
      busy ? el('div', { class: busy.state === 'error' ? 'banner bad' : 'banner', role: 'status' }, busy.text) : null,
      el(
        'div',
        { class: 'filters' },
        el('input', { class: 'search', id: 'catalog-q', type: 'search', 'aria-label': 'Search the catalog', placeholder: 'Search name, description, notes, tags...', value: filter.q, oninput: (e: Event) => set({ q: (e.target as HTMLInputElement).value }, '#catalog-q') }),
        select('Owner', 'owner', [['', 'All'], ...f.owners.map((o): [string, string] => [o, o])]),
        select('Visibility', 'visibility', [['all', 'All'], ['public', 'Public'], ['private', 'Private']]),
        select('Language', 'language', [['', 'All'], ...f.languages.map((o): [string, string] => [o, o])]),
        select('Status', 'status', [['', 'All'], ['none', 'No status'], ...STATUSES.map((s): [string, string] => [s, STATUS_LABEL(s)])]),
        f.tags.length > 0 ? select('Tag', 'tag', [['', 'All'], ...f.tags.map((o): [string, string] => [o, o])]) : null,
        select('Archived', 'archived', tri()),
        select('Forks', 'forks', tri()),
        missing > 0 ? select('Gone', 'missing', tri()) : null,
      ),
      data.repos.length === 0
        ? el('p', { class: 'dim' }, data.syncedAt ? 'No repositories were returned.' : 'Nothing here yet. Use "Sync from GitHub" to read your repositories.')
        : el(
            'div',
            { class: 'tablewrap' },
            el(
              'table',
              { class: 'compact' },
              el('thead', {}, el('tr', {}, th('Repo', 'name'), el('th', {}, 'Description'), el('th', {}, 'Flags'), th('Language', 'language'), th('Last push', 'pushed'), th('Status', 'status'), el('th', {}, 'Tags'))),
              el('tbody', {}, ...shown.flatMap(row)),
            ),
          ),
      shown.length === 0 && data.repos.length > 0 ? el('p', { class: 'dim' }, 'No repos match.') : null,
      ].filter((n): n is HTMLElement => n !== null),
    )
    if (keep) {
      const again = box.querySelector<HTMLInputElement>(keep)
      if (again) {
        again.focus()
        if (at !== null) again.setSelectionRange(at, at)
      }
    }
  }

  render()
  return {
    element: box,
    update(next, status) {
      data = next
      busy = status ?? null
      // Do not redraw under someone who is typing notes: the tab picks the new data up when it is next drawn.
      if (!box.contains(document.activeElement) || !(document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement)) render()
    },
  }
}
