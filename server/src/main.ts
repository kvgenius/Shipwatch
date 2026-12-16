// `shipwatch-server`: the entry point of the headless build. `--version` prints the version and exits (the release's
// smoke test relies on it); with no arguments it serves the report on a loopback address until stopped.

import { mkdir } from 'node:fs/promises'

import { createService, realDeps } from './service'
import { readSettings } from './settings'


/** Baked in by the bundler from APP_VERSION (the release tag); "dev" when built by hand. */
const VERSION = process.env.APP_VERSION ?? 'dev'

const HELP = `shipwatch-server ${VERSION}

Usage: shipwatch-server [--version | --help]

Serves the Shipwatch report on http://127.0.0.1:8780 (loopback only; publish it with "tailscale serve").
Settings come from the environment (see /etc/shipwatch/server.env): GITHUB_TOKEN, SHIPWATCH_OWNER, SHIPWATCH_PORT,
SHIPWATCH_DATA_DIR, SHIPWATCH_ALLOW_ACTIONS.
`

async function main(): Promise<void> {
  const arg = process.argv[2]
  if (arg === '--version' || arg === '-v') return void process.stdout.write(`shipwatch-server ${VERSION}\n`)
  if (arg === '--help' || arg === '-h') return void process.stdout.write(HELP)
  if (arg !== undefined) {
    process.stderr.write(`Unknown argument "${arg}".\n\n${HELP}`)
    process.exit(2)
  }

  const settings = readSettings(process.env)
  await mkdir(settings.dataDir, { recursive: true })
  const service = createService(settings, realDeps(process.env))
  await new Promise<void>((resolve, reject) => {
    service.server.once('error', reject)
    service.server.listen(settings.port, settings.host, resolve)
  })
  process.stdout.write(`Shipwatch server ${VERSION} listening on http://${settings.host}:${settings.port} (data: ${settings.dataDir}). Publish it with "tailscale serve", never Funnel.\n`)
  if (!process.env.GITHUB_TOKEN) process.stdout.write('GITHUB_TOKEN is not set: GitHub will refuse the first read. Put it in /etc/shipwatch/server.env.\n')
  void service.refresh()
  const stop = (): void => {
    service.stop()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

main().catch(err => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
