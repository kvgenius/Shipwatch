// The server's own settings: environment variables (set by the systemd unit from /etc/shipwatch/server.env). What the
// report shows (owner, forks, stale days...) is the same optional `config.json` the desktop app reads, kept in the data
// folder, and the GitHub token only ever comes from the environment (the app's `readConfig` already does that).

export type ServerSettings = {
  /** Where board.json, stats.json and config.json live. */
  dataDir: string
  host: string
  port: number
  /** Folder holding the logo shown in the report's header. */
  assetsDir: string
  /** Whether the report's Merge and Close buttons work. Off unless the owner turns it on. */
  allowActions: boolean
  /** Bearer token the gateway's board tools send. Empty means the agent door of the board stays shut. */
  boardToken: string
  /** How long a worker may be quiet on a card it holds before the backstop flags the card. */
  boardStallMs: number
  /** How the board names the person it waits on ("Needs <name>"). Neutral by default. */
  boardOwnerName: string
}

/** Loopback only: the server has no sign-in of its own, so it is published with `tailscale serve`, never directly. */
export const isLoopback = (host: string): boolean => host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)

const asPort = (v: string | undefined, fallback: number): number => {
  if (v === undefined || v.trim() === '') return fallback
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`SHIPWATCH_PORT must be a whole number from 1024 to 65535, not "${v}".`)
  return n
}

const asMinutes = (v: string | undefined, fallback: number): number => {
  if (v === undefined || v.trim() === '') return fallback
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || n > 1440) throw new Error(`SHIPWATCH_BOARD_STALL_MINUTES must be a whole number from 1 to 1440, not "${v}".`)
  return n
}

/** Settings from the environment. Throws a plain message for a value that must not be used (a non-loopback address, a bad port). */
export const readSettings = (env: Record<string, string | undefined>): ServerSettings => {
  const host = (env.SHIPWATCH_HOST ?? '').trim() || '127.0.0.1'
  if (!isLoopback(host) && env.SHIPWATCH_ALLOW_NON_LOOPBACK !== '1') {
    throw new Error(
      `SHIPWATCH_HOST is "${host}". Shipwatch has no sign-in of its own, so it only listens on a loopback address; publish it with "tailscale serve" (never "tailscale funnel").`,
    )
  }
  return {
    dataDir: (env.SHIPWATCH_DATA_DIR ?? '').trim() || '/var/lib/shipwatch',
    host,
    port: asPort(env.SHIPWATCH_PORT, 8780),
    assetsDir: (env.SHIPWATCH_ASSETS_DIR ?? '').trim() || '/usr/lib/shipwatch-server/assets',
    allowActions: env.SHIPWATCH_ALLOW_ACTIONS === '1',
    boardToken: (env.SHIPWATCH_BOARD_TOKEN ?? '').trim(),
    boardStallMs: asMinutes(env.SHIPWATCH_BOARD_STALL_MINUTES, 30) * 60_000,
    boardOwnerName: (env.SHIPWATCH_BOARD_OWNER_NAME ?? '').trim().slice(0, 40) || 'Owner',
  }
}
