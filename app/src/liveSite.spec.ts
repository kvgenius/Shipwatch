import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cleanEffort } from '../../src/core/effort'
import { readConfig } from './config'
import { isLivePage, liveOrigin, repoNamesFrom } from './liveSite'

test('the live address comes from config.json or the environment, and only http(s) counts', () => {
  assert.equal(readConfig({}, {}).liveUrl, '')
  assert.equal(readConfig({ liveUrl: 'https://holocron.example.ts.net:8780' }, {}).liveUrl, 'https://holocron.example.ts.net:8780')
  assert.equal(readConfig({ liveUrl: 'https://a.example' }, { SHIPWATCH_LIVE_URL: 'https://b.example' }).liveUrl, 'https://b.example')
  assert.equal(liveOrigin('https://holocron.example.ts.net:8780/board'), 'https://holocron.example.ts.net:8780')
  assert.equal(liveOrigin(''), '')
  assert.equal(liveOrigin('file:///C:/x.html'), '', 'not a server')
  assert.equal(liveOrigin('javascript:alert(1)'), '')
  assert.equal(liveOrigin('not a url'), '')
})

test('in live mode the window stays on the live server (and its own error page)', () => {
  const origin = 'https://holocron.example.ts.net:8780'
  assert.equal(isLivePage('https://holocron.example.ts.net:8780/', origin), true)
  assert.equal(isLivePage('https://holocron.example.ts.net:8780/board', origin), true)
  assert.equal(isLivePage('data:text/html,error', origin), true)
  assert.equal(isLivePage('https://holocron.example.ts.net:8101/', origin), false, 'another service on the same machine')
  assert.equal(isLivePage('https://evil.example/', origin), false)
  assert.equal(isLivePage('file:///C:/report.html', origin), false)
})

test('repo names from the server are read safely', () => {
  assert.deepEqual(repoNamesFrom({ names: ['a', 'b', 3, ''] }), ['a', 'b'])
  assert.deepEqual(repoNamesFrom({}), [])
  assert.deepEqual(repoNamesFrom(null), [])
})

test('an uploaded effort table is kept only when every entry is sound', () => {
  const entry = { activeMs: 1, sessions: 1, tokens: 1, firstAt: 1, lastAt: 2 }
  assert.deepEqual(cleanEffort({ Shipwatch: entry }), { Shipwatch: entry })
  assert.deepEqual(cleanEffort({}), {})
  assert.equal(cleanEffort({ Shipwatch: { ...entry, tokens: -1 } }), undefined)
  assert.equal(cleanEffort({ Shipwatch: { ...entry, tokens: Number.NaN } }), undefined)
  assert.equal(cleanEffort({ 'a/b': entry }), undefined, 'a bare repo name, not a path')
  assert.equal(cleanEffort([entry]), undefined)
  assert.equal(cleanEffort('x'), undefined)
})
