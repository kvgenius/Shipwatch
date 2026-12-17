import type { GhRepo } from './catalog'
import { graphql } from './github'
import type { Access, IO } from './ports'

// Every repo the signed-in account can see: its own, those of the organizations it belongs to, and those it is
// a collaborator on. `viewer` is whoever the connection signs in as, so nothing here names an account or an org.
const QUERY = `
query($after:String){
  viewer{
    login
    repositories(first:100, after:$after, ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER], orderBy:{field:NAME,direction:ASC}){
      pageInfo{ hasNextPage endCursor }
      nodes{
        nameWithOwner name owner{ login } description isPrivate url pushedAt updatedAt isArchived isFork
        primaryLanguage{ name }
      }
    }
  }
}`

/** Pages of 100 read at most, so a runaway answer cannot loop for ever (2,000 repos). */
const MAX_PAGES = 20

/** All the repos the account can see. Throws if GitHub refuses part way: a partial list is never returned. */
export const fetchCatalogRepos = async (io: IO, access: Access, onPage?: (loaded: number) => void): Promise<GhRepo[]> => {
  const found: GhRepo[] = []
  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const out = await graphql(io, access, QUERY, { after })
    const repos = out?.data?.viewer?.repositories
    if (!repos) throw new Error(out?.errors?.[0]?.message ?? 'GitHub did not return your repositories')
    for (const n of repos.nodes ?? []) {
      if (!n?.nameWithOwner || !n.owner?.login) continue
      found.push({
        id: n.nameWithOwner,
        owner: n.owner.login,
        name: n.name,
        description: n.description ?? '',
        isPrivate: !!n.isPrivate,
        language: n.primaryLanguage?.name ?? '',
        url: n.url ?? '',
        pushedAt: n.pushedAt ?? '',
        updatedAt: n.updatedAt ?? '',
        isArchived: !!n.isArchived,
        isFork: !!n.isFork,
      })
    }
    onPage?.(found.length)
    if (!repos.pageInfo?.hasNextPage) return found
    after = repos.pageInfo.endCursor
  }
  throw new Error(`More than ${MAX_PAGES * 100} repositories: the catalog stops there rather than show a partial list.`)
}
