import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { EMPTY_META, NO_FILTER, cleanCatalog, cleanMeta, facets, filterRepos, mergeRepos, parseTags, sortRepos, withMeta, EMPTY_CATALOG } from '../../src/core/catalog'
import type { CatalogRepo, GhRepo } from '../../src/core/catalog'
import { fetchCatalogRepos } from '../../src/core/catalogFetch'
import { loadCatalog, saveRepoMeta, syncCatalog } from '../../src/core/catalogService'
import type { IO } from '../../src/core/ports'

import { FileStore } from './adapters'

const gh = (id: string, over: Partial<GhRepo> = {}): GhRepo => {
  const [owner, name] = id.split('/') as [string, string]
  return { id, owner, name, description: '', isPrivate: false, language: '', url: `https://github.com/${id}`, pushedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', isArchived: false, isFork: false, ...over }
}
const held = (id: string, over: Partial<CatalogRepo> = {}): CatalogRepo => ({ ...gh(id), lastSeenAt: 1, ...over })

const node = (id: string, extra: object = {}) => {
  const [owner, name] = id.split('/')
  return { nameWithOwner: id, name, owner: { login: owner }, description: null, isPrivate: false, url: `https://github.com/${id}`, pushedAt: '2026-02-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z', isArchived: false, isFork: false, primaryLanguage: { name: 'TypeScript' }, ...extra }
}
/** An IO whose GitHub answers each GraphQL request with the next of `pages`. */
const pagedIO = (pages: unknown[][], seen: Array<Record<string, unknown>> = []): IO => {
  let i = 0
  return {
    run: async () => ({ exitCode: 1, stdout: '', stderr: '' }),
    fetch: async (_u, init) => {
      seen.push(JSON.parse(init?.body ?? '{}').variables)
      const nodes = pages[i++] ?? []
      const more = i < pages.length
      return { status: 200, ok: true, text: JSON.stringify({ data: { viewer: { login: 'me', repositories: { pageInfo: { hasNextPage: more, endCursor: `c${i}` }, nodes } } } }) }
    },
  }
}
const ACCESS = { source: 'token' as const, token: 't' }

test('fetching reads every page, personal and organization repos alike, and maps the fields', async () => {
  const seen: Array<Record<string, unknown>> = []
  const io = pagedIO([[node('me/a'), node('kvgenius/b', { isPrivate: true, primaryLanguage: null, description: 'Hi' })], [node('me/c', { isFork: true, isArchived: true })]], seen)
  const repos = await fetchCatalogRepos(io, ACCESS)
  assert.deepEqual(repos.map(r => r.id), ['me/a', 'kvgenius/b', 'me/c'])
  assert.equal(repos[1]!.owner, 'kvgenius')
  assert.equal(repos[1]!.isPrivate, true)
  assert.equal(repos[1]!.language, '')
  assert.equal(repos[1]!.description, 'Hi')
  assert.equal(repos[2]!.isFork && repos[2]!.isArchived, true)
  assert.deepEqual(seen.map(v => v.after), [null, 'c1'])
})

test('a failed read throws instead of returning a partial list', async () => {
  const io: IO = { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }), fetch: async () => ({ status: 200, ok: true, text: JSON.stringify({ errors: [{ message: 'Bad credentials' }] }) }) }
  await assert.rejects(fetchCatalogRepos(io, ACCESS), /Bad credentials/)
})

test('merging updates what GitHub says, adds new repos, and keeps vanished ones marked', () => {
  const before = [held('me/a', { description: 'old' }), held('me/gone')]
  const after = mergeRepos(before, [gh('me/a', { description: 'new' }), gh('kvgenius/n')], 100)
  assert.deepEqual(after.map(r => r.id), ['kvgenius/n', 'me/a', 'me/gone'])
  assert.equal(after.find(r => r.id === 'me/a')!.description, 'new')
  assert.equal(after.find(r => r.id === 'me/a')!.lastSeenAt, 100)
  assert.equal(after.find(r => r.id === 'me/gone')!.missingSince, 100)
  // The first miss is remembered, not moved by later syncs.
  assert.equal(mergeRepos(after, [gh('me/a')], 200).find(r => r.id === 'me/gone')!.missingSince, 100)
  // A repo that comes back is no longer marked.
  assert.equal(mergeRepos(after, [gh('me/a'), gh('me/gone')], 300).find(r => r.id === 'me/gone')!.missingSince, undefined)
})

test('an empty read does not mark every repo as gone', () => {
  const out = mergeRepos([held('me/a')], [], 5)
  assert.equal(out[0]!.missingSince, undefined)
})

test('notes are cleaned, tags are normalised, and empty notes are not kept', () => {
  assert.deepEqual(parseTags(' Game, tool ,game,, '), ['game', 'tool'])
  assert.deepEqual(cleanMeta({ notes: 5, tags: 'a,b', status: 'nonsense', category: '  x ' }), { notes: '', tags: ['a', 'b'], category: 'x', status: '' })
  assert.deepEqual(cleanMeta(null), EMPTY_META)
  const d = withMeta(EMPTY_CATALOG, 'me/a', { notes: 'n', status: 'active' })
  assert.equal(d.meta['me/a']!.notes, 'n')
  assert.deepEqual(withMeta(d, 'me/a', {}).meta, {})
})

test('filtering searches names, notes and tags, and the filters combine', () => {
  const repos = [
    held('me/alpha', { language: 'Go', description: 'web server' }),
    held('kvgenius/beta', { isPrivate: true, isArchived: true, language: 'TypeScript' }),
    held('me/gamma', { isFork: true, missingSince: 9 }),
  ]
  const meta = { 'me/alpha': cleanMeta({ notes: 'needs a rewrite', tags: ['cli'], status: 'paused' }) }
  const ids = (f: Partial<typeof NO_FILTER>) => filterRepos(repos, meta, { ...NO_FILTER, ...f }).map(r => r.id)
  assert.deepEqual(ids({}), ['me/alpha', 'kvgenius/beta', 'me/gamma'])
  assert.deepEqual(ids({ q: 'REWRITE' }), ['me/alpha'])
  assert.deepEqual(ids({ q: 'web server go' }), ['me/alpha'])
  assert.deepEqual(ids({ tag: 'cli' }), ['me/alpha'])
  assert.deepEqual(ids({ owner: 'kvgenius' }), ['kvgenius/beta'])
  assert.deepEqual(ids({ visibility: 'private' }), ['kvgenius/beta'])
  assert.deepEqual(ids({ archived: 'hide' }), ['me/alpha', 'me/gamma'])
  assert.deepEqual(ids({ forks: 'only' }), ['me/gamma'])
  assert.deepEqual(ids({ missing: 'only' }), ['me/gamma'])
  assert.deepEqual(ids({ status: 'none' }), ['kvgenius/beta', 'me/gamma'])
  assert.deepEqual(ids({ status: 'paused' }), ['me/alpha'])
  assert.deepEqual(facets(repos, meta), { owners: ['kvgenius', 'me'], languages: ['Go', 'TypeScript'], tags: ['cli'] })
})

test('sorting puts blanks last in either direction and breaks ties by name', () => {
  const repos = [held('me/b', { pushedAt: '2026-03-01' }), held('me/a', { pushedAt: '2026-03-01' }), held('me/c', { pushedAt: '' }), held('me/d', { pushedAt: '2026-05-01' })]
  assert.deepEqual(sortRepos(repos, {}, 'pushed', -1).map(r => r.id), ['me/d', 'me/a', 'me/b', 'me/c'])
  assert.deepEqual(sortRepos(repos, {}, 'pushed', 1).map(r => r.id), ['me/a', 'me/b', 'me/d', 'me/c'])
})

test('cleaning loaded data drops what is unreadable and never throws', () => {
  assert.deepEqual(cleanCatalog('junk'), EMPTY_CATALOG)
  const d = cleanCatalog({ repos: [{ id: 'bad' }, { id: 'me/a', missingSince: 4 }, null], meta: { 'me/a': { notes: 'x' }, nope: { notes: 'y' }, 'me/b': { notes: '' } }, syncedAt: 7 })
  assert.deepEqual(d.repos.map(r => r.id), ['me/a'])
  assert.equal(d.repos[0]!.missingSince, 4)
  assert.deepEqual(Object.keys(d.meta), ['me/a'])
  assert.equal(d.syncedAt, 7)
})

test('notes survive a sync and a restart, and a deleted repo keeps them and stays listed', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'shipwatch-')), 'catalog.json')
  let store = new FileStore(path)
  const first = await syncCatalog({ io: pagedIO([[node('me/a'), node('kvgenius/b')]]), access: ACCESS, store, now: 10 })
  assert.equal(first.repos.length, 2)
  assert.equal(first.syncedAt, 10)

  const saved = await saveRepoMeta(store, 'kvgenius/b', { notes: 'keep me', tags: ['x'], category: 'tool', status: 'active' })
  assert.equal(saved.meta['kvgenius/b']!.notes, 'keep me')
  await assert.rejects(saveRepoMeta(store, 'not-a-repo', { notes: 'x' }), /Not a repository/)

  // kvgenius/b is deleted on GitHub; me/a changes.
  store = new FileStore(path)
  const second = await syncCatalog({ io: pagedIO([[node('me/a', { description: 'changed' })]]), access: ACCESS, store, now: 20 })
  const b = second.repos.find(r => r.id === 'kvgenius/b')!
  assert.equal(b.missingSince, 20)
  assert.equal(second.meta['kvgenius/b']!.notes, 'keep me')
  assert.equal(second.repos.find(r => r.id === 'me/a')!.description, 'changed')

  // Everything is still there after a fresh load from disk.
  const again = await loadCatalog(new FileStore(path))
  assert.equal(again.meta['kvgenius/b']!.category, 'tool')
  assert.equal(again.repos.length, 2)
})

test('a failed sync leaves what was held exactly as it was', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'shipwatch-')), 'catalog.json')
  const store = new FileStore(path)
  await syncCatalog({ io: pagedIO([[node('me/a')]]), access: ACCESS, store, now: 1 })
  const bad: IO = { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }), fetch: async () => ({ status: 502, ok: false, text: '' }) }
  await assert.rejects(syncCatalog({ io: bad, access: ACCESS, store, now: 2 }))
  const after = await loadCatalog(store)
  assert.equal(after.syncedAt, 1)
  assert.equal(after.repos[0]!.missingSince, undefined)
})

test('edits made while a sync is reading GitHub are not lost', async () => {
  const store = new FileStore(join(await mkdtemp(join(tmpdir(), 'shipwatch-')), 'catalog.json'))
  await syncCatalog({ io: pagedIO([[node('me/a')]]), access: ACCESS, store, now: 1 })
  let release!: () => void
  const slow: IO = {
    run: async () => ({ exitCode: 1, stdout: '', stderr: '' }),
    fetch: async () => {
      await new Promise<void>(r => (release = r))
      return { status: 200, ok: true, text: JSON.stringify({ data: { viewer: { repositories: { pageInfo: { hasNextPage: false }, nodes: [node('me/a')] } } } }) }
    },
  }
  const syncing = syncCatalog({ io: slow, access: ACCESS, store, now: 2 })
  await new Promise(r => setTimeout(r, 10))
  await saveRepoMeta(store, 'me/a', { notes: 'written mid-sync' })
  release()
  const done = await syncing
  assert.equal(done.meta['me/a']!.notes, 'written mid-sync')
})
