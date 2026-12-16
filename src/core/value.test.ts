import { expect, test } from 'claude-code/testing'

import type { PrSummary } from './types'
import { DEFAULT_BILLING, DEFAULT_SUBSCRIPTIONS, cleanRenewalDay, costPerPr, dollars, isCovered, linesPerDollar, parseSubscriptions, periodAt, periodBefore, recentPeriods, valueIn } from './value'

const at = (iso: string): number => Date.parse(`${iso}T00:00:00Z`)
const pr = (id: string, mergedAt: string, by: PrSummary['by']): PrSummary => ({ id, repo: 'r', mergedAt, by })

test('the defaults are the Pro plan on the 14th', () => {
  expect(DEFAULT_BILLING).toEqual({ priceUsd: 20, renewalDay: 14 })
})

test('a period runs from one renewal day to the next', () => {
  const p = periodAt(at('2026-12-16') + 5 * 3_600_000, 14)
  expect(p).toEqual({ start: at('2026-12-14'), end: at('2027-01-14') })
  // Before the renewal day this month, the period began last month.
  expect(periodAt(at('2026-12-10'), 14)).toEqual({ start: at('2026-11-14'), end: at('2026-12-14') })
  // The renewal instant itself belongs to the new period.
  expect(periodAt(at('2026-12-14'), 14).start).toBe(at('2026-12-14'))
  expect(periodBefore(p, 14)).toEqual({ start: at('2026-11-14'), end: at('2026-12-14') })
})

test('a renewal day a month does not have falls on its last day', () => {
  expect(periodAt(at('2026-03-05'), 31)).toEqual({ start: at('2026-02-28'), end: at('2026-03-31') })
  expect(recentPeriods(at('2026-03-05'), 31, 2).map(p => p.start)).toEqual([at('2026-02-28'), at('2026-01-31')])
})

test('recent periods are newest first and meet end to start, across a year boundary', () => {
  const ps = recentPeriods(at('2027-01-20'), 14, 3)
  expect(ps.map(p => p.start)).toEqual([at('2027-01-14'), at('2026-12-14'), at('2026-11-14')])
  for (let i = 0; i < ps.length - 1; i++) expect(ps[i + 1]!.end).toBe(ps[i]!.start)
})

test('value counts only PRs with Claude commits, inside the period', () => {
  const p = { start: at('2026-11-14'), end: at('2026-12-14') }
  const prs = [
    pr('1', '2026-11-14T00:00:00Z', { Claude: [2, 100, 10], You: [1, 5, 5] }),
    pr('2', '2026-12-01T10:00:00Z', { Claude: [1, 50, 0] }),
    pr('3', '2026-12-01T10:00:00Z', { You: [4, 999, 999] }),
    pr('4', '2026-12-14T00:00:00Z', { Claude: [9, 9, 9] }),
    pr('5', '2026-11-13T23:59:59Z', { Claude: [9, 9, 9] }),
  ]
  expect(valueIn(prs, p)).toEqual({ prs: 2, commits: 3, adds: 150, dels: 10 })
  expect(valueIn(prs, p, 'Copilot')).toEqual({ prs: 0, commits: 0, adds: 0, dels: 0 })
})

test('cost per PR and lines per dollar need a price and some work', () => {
  const v = { prs: 4, commits: 9, adds: 300, dels: 100 }
  expect(costPerPr(v, 20)).toBe(5)
  expect(linesPerDollar(v, 20)).toBe(20)
  expect(costPerPr(v, 0)).toBeUndefined()
  expect(costPerPr({ ...v, prs: 0 }, 20)).toBeUndefined()
  expect(linesPerDollar({ prs: 0, commits: 0, adds: 0, dels: 0 }, 20)).toBeUndefined()
})

test('renewal days and coverage are checked', () => {
  expect(cleanRenewalDay(14)).toBe(14)
  expect(cleanRenewalDay('31')).toBe(31)
  for (const bad of [0, 32, 1.5, '', 'x', null, undefined]) expect(cleanRenewalDay(bad)).toBeUndefined()
  const p = { start: at('2026-11-14'), end: at('2026-12-14') }
  expect(isCovered(p, '2026-11-01')).toBe(true)
  expect(isCovered(p, '2026-11-20')).toBe(false)
  expect(isCovered(p, undefined)).toBe(true)
  expect(dollars(5)).toBe('$5.00')
  expect(dollars(1234.5)).toBe('$1,234.50')
})

test('subscriptions are read from text or a list, with defaults for what is missing', () => {
  expect(DEFAULT_SUBSCRIPTIONS).toEqual([{ name: 'Claude', priceUsd: 20, renewalDay: 14 }])
  expect(parseSubscriptions('Claude:100:3, Copilot:10:1')).toEqual([
    { name: 'Claude', priceUsd: 100, renewalDay: 3 },
    { name: 'Copilot', priceUsd: 10, renewalDay: 1 },
  ])
  // A missing or invalid price or day takes the default; no name drops the entry; a name is kept once, case aside.
  expect(parseSubscriptions('Cursor, :5:2, Claude:x:40, claude:1:1')).toEqual([
    { name: 'Cursor', priceUsd: 20, renewalDay: 14 },
    { name: 'Claude', priceUsd: 20, renewalDay: 14 },
  ])
  expect(parseSubscriptions([{ name: 'Gemini', priceUsd: 0, renewalDay: 9 }, 7, null])).toEqual([{ name: 'Gemini', priceUsd: 0, renewalDay: 9 }])
  for (const none of ['', '  ,  ', [], null, undefined, 5, {}]) expect(parseSubscriptions(none)).toBeUndefined()
})
