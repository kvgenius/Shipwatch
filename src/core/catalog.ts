// The repo catalog: every GitHub repo the signed-in user can see (their own and their organizations'), with
// the user's own notes kept beside it. Pure logic only: what GitHub says about a repo (`GhRepo`) is merged into
// what is already held (`mergeRepos`), and what the user writes (`RepoMeta`) is kept apart from it, so a sync
// can never touch it. The fetching is catalogFetch.ts; keeping it between sessions is catalogService.ts.

/** What GitHub says about one repo. */
export type GhRepo = {
  /** `owner/name`, GitHub's own unique name for it: the key everything else is filed under. */
  id: string
  owner: string
  name: string
  description: string
  isPrivate: boolean
  language: string
  url: string
  pushedAt: string
  updatedAt: string
  isArchived: boolean
  isFork: boolean
}

/** A repo as held: GitHub's facts, and when it was last seen there. */
export type CatalogRepo = GhRepo & {
  /** Epoch ms of the sync that last saw it on GitHub. */
  lastSeenAt: number
  /** Epoch ms of the first sync that did NOT see it (deleted, renamed, transferred, or access lost); absent while it is there. */
  missingSince?: number
}

/** The statuses a repo can be given. Empty means none chosen. */
export const STATUSES = ['active', 'maintained', 'experimental', 'paused', 'abandoned', 'done'] as const
export type RepoStatus = (typeof STATUSES)[number] | ''

/** What the user keeps about a repo. Never written by a sync. */
export type RepoMeta = {
  notes: string
  tags: string[]
  /** A free-text grouping (for instance "game", "tool", "client work"). */
  category: string
  status: RepoStatus
}

export const EMPTY_META: RepoMeta = { notes: '', tags: [], category: '', status: '' }

/** What is kept between sessions. */
export type CatalogData = {
  repos: CatalogRepo[]
  /** The user's notes, by repo id. A repo's notes stay here whether or not GitHub still has the repo. */
  meta: Record<string, RepoMeta>
  /** Epoch ms of the last completed sync; 0 if never. */
  syncedAt: number
}

export const EMPTY_CATALOG: CatalogData = { repos: [], meta: {}, syncedAt: 0 }

export const MAX_NOTES = 20_000
export const MAX_TAGS = 30
export const MAX_TAG_LENGTH = 40
export const MAX_CATEGORY = 80

/** Tags from text: split on commas, trimmed, lower case, no empties or repeats. */
export const parseTags = (text: string | readonly string[]): string[] => {
  const parts = typeof text === 'string' ? text.split(',') : text
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parts) {
    const t = String(p).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH)
    if (t && !seen.has(t)) {
      seen.add(t)
      out.push(t)
    }
  }
  return out.slice(0, MAX_TAGS)
}

/** Whatever was handed in (a saved file, a message from the page), made into a valid `RepoMeta`. */
export const cleanMeta = (v: unknown): RepoMeta => {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const status = typeof o.status === 'string' && (STATUSES as readonly string[]).includes(o.status) ? (o.status as RepoStatus) : ''
  return {
    notes: typeof o.notes === 'string' ? o.notes.slice(0, MAX_NOTES) : '',
    tags: Array.isArray(o.tags) || typeof o.tags === 'string' ? parseTags(o.tags as string | string[]) : [],
    category: typeof o.category === 'string' ? o.category.trim().slice(0, MAX_CATEGORY) : '',
    status,
  }
}

export const isEmptyMeta = (m: RepoMeta): boolean => !m.notes && m.tags.length === 0 && !m.category && !m.status

/** A repo id is `owner/name`: both parts non-empty, nothing else. */
export const isRepoId = (id: unknown): id is string => typeof id === 'string' && /^[^/\s]+\/[^/\s]+$/.test(id)

/** The data with one repo's notes replaced. Notes that are all empty are dropped, so the file holds only what was written. */
export const withMeta = (data: CatalogData, id: string, meta: unknown): CatalogData => {
  const clean = cleanMeta(meta)
  const next = { ...data.meta }
  if (isEmptyMeta(clean)) delete next[id]
  else next[id] = clean
  return { ...data, meta: next }
}

/**
 * Brings the held repos up to date with a fresh read of GitHub. Every repo GitHub returned is held as it now is.
 * A held repo GitHub did not return is KEPT and marked `missingSince` (the first time it was missed), so it stays
 * visible with its notes; it comes back to normal if GitHub returns it again. An empty read changes nothing about
 * what is missing: it is more likely a failed or restricted read than every repo being deleted at once.
 */
export const mergeRepos = (held: readonly CatalogRepo[], fresh: readonly GhRepo[], now: number): CatalogRepo[] => {
  const byId = new Map<string, CatalogRepo>()
  for (const r of held) byId.set(r.id, r)
  const out: CatalogRepo[] = fresh.map(r => ({ ...r, lastSeenAt: now }))
  if (fresh.length === 0) return held.map(r => ({ ...r }))
  const seen = new Set(fresh.map(r => r.id))
  for (const r of held) {
    if (seen.has(r.id)) continue
    out.push({ ...r, missingSince: r.missingSince ?? now })
  }
  return out.sort((a, b) => a.id.toLowerCase().localeCompare(b.id.toLowerCase()))
}

/** What the page filters by. Empty/`all` means no restriction. */
export type CatalogFilter = {
  q: string
  owner: string
  visibility: 'all' | 'public' | 'private'
  language: string
  status: string
  tag: string
  /** `hide` leaves out archived repos, `only` shows only them. */
  archived: 'all' | 'hide' | 'only'
  forks: 'all' | 'hide' | 'only'
  /** `only` shows just the ones GitHub no longer has. */
  missing: 'all' | 'hide' | 'only'
}

export const NO_FILTER: CatalogFilter = { q: '', owner: '', visibility: 'all', language: '', status: '', tag: '', archived: 'all', forks: 'all', missing: 'all' }

const flag = (mode: 'all' | 'hide' | 'only', value: boolean): boolean => (mode === 'all' ? true : mode === 'hide' ? !value : value)

/** The repos that pass the filter. Search looks at the name, owner, description, language, notes, tags and category. */
export const filterRepos = (repos: readonly CatalogRepo[], meta: Record<string, RepoMeta>, f: CatalogFilter): CatalogRepo[] => {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean)
  return repos.filter(r => {
    const m = meta[r.id] ?? EMPTY_META
    if (f.owner && r.owner !== f.owner) return false
    if (f.visibility === 'public' && r.isPrivate) return false
    if (f.visibility === 'private' && !r.isPrivate) return false
    if (f.language && r.language !== f.language) return false
    if (f.status === 'none' ? m.status !== '' : f.status && m.status !== f.status) return false
    if (f.tag && !m.tags.includes(f.tag)) return false
    if (!flag(f.archived, r.isArchived) || !flag(f.forks, r.isFork) || !flag(f.missing, r.missingSince !== undefined)) return false
    if (words.length === 0) return true
    const hay = [r.id, r.description, r.language, m.notes, m.category, m.status, ...m.tags].join('\n').toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

export type CatalogSortKey = 'name' | 'owner' | 'pushed' | 'updated' | 'language' | 'status'

/** The repos in the order asked for; ties fall back to the name. Dates sort newest first when `dir` is -1. */
export const sortRepos = (repos: readonly CatalogRepo[], meta: Record<string, RepoMeta>, key: CatalogSortKey, dir: 1 | -1): CatalogRepo[] => {
  const val = (r: CatalogRepo): string => {
    switch (key) {
      case 'owner': return r.owner.toLowerCase()
      case 'pushed': return r.pushedAt
      case 'updated': return r.updatedAt
      case 'language': return r.language.toLowerCase()
      case 'status': return (meta[r.id] ?? EMPTY_META).status
      default: return r.name.toLowerCase()
    }
  }
  return repos.slice().sort((a, b) => {
    const x = val(a)
    const y = val(b)
    // A blank (no language, no status, never pushed) always goes last, whichever way it is sorted.
    if (!x !== !y) return x ? -1 : 1
    const c = x < y ? -1 : x > y ? 1 : 0
    return c !== 0 ? c * dir : a.id.toLowerCase().localeCompare(b.id.toLowerCase())
  })
}

/** The distinct values to offer in the filters. */
export const facets = (repos: readonly CatalogRepo[], meta: Record<string, RepoMeta>): { owners: string[]; languages: string[]; tags: string[] } => {
  const owners = new Set<string>()
  const languages = new Set<string>()
  const tags = new Set<string>()
  for (const r of repos) {
    owners.add(r.owner)
    if (r.language) languages.add(r.language)
    for (const t of (meta[r.id] ?? EMPTY_META).tags) tags.add(t)
  }
  const sorted = (s: Set<string>): string[] => [...s].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
  return { owners: sorted(owners), languages: sorted(languages), tags: sorted(tags) }
}

/** What was loaded or sent, made into valid catalog data (anything unreadable is dropped, never thrown). */
export const cleanCatalog = (v: unknown): CatalogData => {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const repos: CatalogRepo[] = []
  for (const r of Array.isArray(o.repos) ? o.repos : []) {
    if (!r || typeof r !== 'object' || !isRepoId((r as { id?: unknown }).id)) continue
    const x = r as Record<string, unknown>
    const s = (k: string): string => (typeof x[k] === 'string' ? (x[k] as string) : '')
    const id = x.id as string
    repos.push({
      id,
      owner: s('owner') || id.split('/')[0]!,
      name: s('name') || id.split('/')[1]!,
      description: s('description'),
      isPrivate: x.isPrivate === true,
      language: s('language'),
      url: s('url'),
      pushedAt: s('pushedAt'),
      updatedAt: s('updatedAt'),
      isArchived: x.isArchived === true,
      isFork: x.isFork === true,
      lastSeenAt: typeof x.lastSeenAt === 'number' ? x.lastSeenAt : 0,
      ...(typeof x.missingSince === 'number' ? { missingSince: x.missingSince } : {}),
    })
  }
  const meta: Record<string, RepoMeta> = {}
  const rawMeta = o.meta && typeof o.meta === 'object' ? (o.meta as Record<string, unknown>) : {}
  for (const [id, m] of Object.entries(rawMeta)) {
    if (!isRepoId(id)) continue
    const clean = cleanMeta(m)
    if (!isEmptyMeta(clean)) meta[id] = clean
  }
  return { repos, meta, syncedAt: typeof o.syncedAt === 'number' ? o.syncedAt : 0 }
}
