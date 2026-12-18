// The desktop app as a window onto the live Shipwatch server (the Holocron), so every screen shows the same page and a
// feature built once shows up everywhere. Plain functions, so they can be tested without Electron. The app falls back
// to building the page itself only when no live address is set.

/** The live server's address as given (config.json `liveUrl` or SHIPWATCH_LIVE_URL): its origin, or '' when it is not a usable http(s) address. */
export const liveOrigin = (value: string): string => {
  if (!value) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : ''
  } catch {
    return ''
  }
}

/** Whether the window may go to `url`: the live server's own pages, and the app's own error page. */
export const isLivePage = (url: string, origin: string): boolean => {
  if (url.startsWith('data:')) return true
  try {
    return !!origin && new URL(url).origin === origin
  } catch {
    return false
  }
}

/** Headers the live server asks of anything that changes data (see the server's `checkWrite`). */
export const WRITE_HEADERS: Readonly<Record<string, string>> = { 'Content-Type': 'application/json', 'X-Shipwatch': '1' }

/** The repo names the live server tracks, from its `/api/repo-names` answer; [] for anything else. */
export const repoNamesFrom = (json: unknown): string[] => {
  const names = json && typeof json === 'object' ? (json as { names?: unknown }).names : undefined
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && n !== '') : []
}

/** How often this computer's session time and tokens are sent to the live server. */
export const EFFORT_UPLOAD_MS = 10 * 60_000
/** How soon to try the live server again after it could not be reached. */
export const LIVE_RETRY_MS = 30_000
