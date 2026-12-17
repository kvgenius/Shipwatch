import { cleanCatalog, isRepoId, mergeRepos, withMeta } from './catalog'
import type { CatalogData } from './catalog'
import { fetchCatalogRepos } from './catalogFetch'
import type { Access, IO, Store } from './ports'

const KEY = 'shipwatch.catalog'

/** A sync younger than this is not repeated just because the dashboard was read again. */
export const CATALOG_FRESH_MS = 30 * 60_000

/** What is held from earlier sessions (empty if nothing, or if the file cannot be read). */
export const loadCatalog = async (store: Store): Promise<CatalogData> => cleanCatalog(await store.get(KEY))

/**
 * Reads the account's repos from GitHub and merges them into what is held. The user's notes are not touched, and
 * a repo GitHub no longer returns stays, marked missing. If the read fails nothing is written.
 */
export const syncCatalog = async (deps: { io: IO; access: Access; store: Store; now: number; onPage?: (loaded: number) => void }): Promise<CatalogData> => {
  const fresh = await fetchCatalogRepos(deps.io, deps.access, deps.onPage)
  // Read after the fetch, not before, so notes saved while GitHub was being read are not lost.
  return serial(async () => {
    const held = await loadCatalog(deps.store)
    const next: CatalogData = { ...held, repos: mergeRepos(held.repos, fresh, deps.now), syncedAt: deps.now }
    await deps.store.set(KEY, next)
    return next
  })
}

/** One chain of read-change-write steps, so two quick ones (an edit and a sync) cannot each read the old data and one overwrite the other. */
let saving: Promise<unknown> = Promise.resolve()
const serial = <T>(run: () => Promise<T>): Promise<T> => {
  const result = saving.then(run, run)
  saving = result.catch(() => {})
  return result
}

/** Keeps one repo's notes. Rejects an id that is not `owner/name`. Returns what is held after. */
export const saveRepoMeta = (store: Store, id: unknown, meta: unknown): Promise<CatalogData> =>
  serial(async () => {
    if (!isRepoId(id)) throw new Error('Not a repository name.')
    const next = withMeta(await loadCatalog(store), id, meta)
    await store.set(KEY, next)
    return next
  })
