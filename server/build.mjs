// Bundles the server (and the Shipwatch core and app collectors it imports) into ONE CommonJS file with every
// dependency inlined, which the release workflow turns into a single self-contained program (Node SEA).
// APP_VERSION (set by the release) is baked in; without it the version reads "dev". `--tests` bundles *.spec.ts.

import { build } from 'esbuild'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const common = { bundle: true, platform: 'node', target: 'node24', format: 'cjs', logLevel: 'info' }

if (process.argv.includes('--tests')) {
  const tests = readdirSync('src')
    .filter(f => f.endsWith('.spec.ts'))
    .map(f => join('src', f))
  await build({ ...common, entryPoints: tests, outdir: 'dist-test', outExtension: { '.js': '.spec.js' } })
} else {
  await build({
    ...common,
    entryPoints: { 'shipwatch-server': 'src/main.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.cjs' },
    define: { 'process.env.APP_VERSION': JSON.stringify(process.env.APP_VERSION || 'dev') },
    minify: false,
  })
}
