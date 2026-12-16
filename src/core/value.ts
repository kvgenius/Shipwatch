import type { PrSummary } from './types'

// What a Claude subscription gets you, period by period. The subscription is billed once a month on a fixed day,
// so a "payment period" runs from one renewal day to the next, and the question is how much shipped inside it:
// merged PRs, commits and lines that Claude is named on (see the attribution notes in stats.ts), against the price.
//
// Periods are cut on UTC dates, like the rest of the stats. Pure functions; the page and the tests share them.

const DAY_MS = 86_400_000

/** The settings: what the plan costs per period and the day of the month it renews on. */
export type Billing = {
  /** Price of one payment period, in dollars. 0 or absent means unknown: the page then shows counts without a cost. */
  priceUsd: number
  /** Day of the month the subscription renews (1 to 31; a month without that day renews on its last day). */
  renewalDay: number
}

/** One AI subscription: whose work it pays for (the name the stats attribute commits to), and its price and renewal day. */
export type Subscription = Billing & {
  /** The AI's name as Stats labels it (`Claude`, `Copilot`, `Cursor`...), or any name added through `aiNames`. */
  name: string
}

/** What the settings start as when nothing is set: the Claude Pro plan, billed on the 14th. Every one of them can be changed. */
export const DEFAULT_BILLING: Billing = { priceUsd: 20, renewalDay: 14 }
export const DEFAULT_SUBSCRIPTIONS: Subscription[] = [{ name: 'Claude', ...DEFAULT_BILLING }]

/**
 * Subscriptions from a setting: a list of `{ name, priceUsd, renewalDay }` (the app's config.json) or text of
 * `Name:price:day` entries separated by commas (a plugin option), e.g. `Claude:20:14, Copilot:10:1`. A price or day that
 * is missing or not valid falls back to the defaults; an entry with no name is dropped; a name is kept once. Nothing
 * usable gives undefined, so the caller can use the defaults.
 */
export const parseSubscriptions = (input: unknown): Subscription[] | undefined => {
  const entries: unknown[] =
    typeof input === 'string'
      ? input
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => {
            const [name, price, day] = s.split(':').map(p => p.trim())
            return { name, priceUsd: price === undefined || price === '' ? undefined : Number(price), renewalDay: day }
          })
      : Array.isArray(input)
        ? input
        : []
  const out: Subscription[] = []
  for (const e of entries) {
    const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {}
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    if (!name || out.some(s => s.name.toLowerCase() === name.toLowerCase())) continue
    const price = typeof o.priceUsd === 'number' && Number.isFinite(o.priceUsd) && o.priceUsd >= 0 ? o.priceUsd : DEFAULT_BILLING.priceUsd
    out.push({ name, priceUsd: price, renewalDay: cleanRenewalDay(o.renewalDay) ?? DEFAULT_BILLING.renewalDay })
  }
  return out.length > 0 ? out : undefined
}

export type Period = {
  /** First instant of the period, epoch ms (UTC midnight of the renewal day). */
  start: number
  /** First instant of the next period; the period is `start` up to but not including `end`. */
  end: number
}

export type Value = {
  prs: number
  commits: number
  adds: number
  dels: number
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

/** UTC midnight of `day` in the given month (month may be -1 or 12 and wraps), the day clamped to the month's length. */
const renewalOn = (year: number, month: number, day: number): number => {
  const first = new Date(Date.UTC(year, month, 1))
  const y = first.getUTCFullYear()
  const m = first.getUTCMonth()
  return Date.UTC(y, m, Math.min(day, daysInMonth(y, m)))
}

/** A renewal day as a whole number from 1 to 31; anything else is not a day. */
export const cleanRenewalDay = (day: unknown): number | undefined => {
  const n = typeof day === 'number' ? day : typeof day === 'string' && day.trim() !== '' ? Number(day) : NaN
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : undefined
}

/** The payment period `now` falls in. */
export const periodAt = (now: number, renewalDay: number): Period => {
  const d = new Date(now)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth()
  const thisMonth = renewalOn(y, m, renewalDay)
  const start = thisMonth <= now ? thisMonth : renewalOn(y, m - 1, renewalDay)
  const s = new Date(start)
  return { start, end: renewalOn(s.getUTCFullYear(), s.getUTCMonth() + 1, renewalDay) }
}

/** The period before `p`. */
export const periodBefore = (p: Period, renewalDay: number): Period => {
  const s = new Date(p.start)
  return { start: renewalOn(s.getUTCFullYear(), s.getUTCMonth() - 1, renewalDay), end: p.start }
}

/** The current period and the `count - 1` before it, newest first. */
export const recentPeriods = (now: number, renewalDay: number, count: number): Period[] => {
  const out: Period[] = []
  let p = periodAt(now, renewalDay)
  for (let i = 0; i < count; i++) {
    out.push(p)
    p = periodBefore(p, renewalDay)
  }
  return out
}

/**
 * What `actor` shipped in a period: PRs merged with at least one of its commits, and those commits and their lines.
 * `actor` is the name the stats attribute commits to; the subscription here is Claude's.
 */
export const valueIn = (prs: readonly PrSummary[], period: Period, actor = 'Claude'): Value => {
  const v: Value = { prs: 0, commits: 0, adds: 0, dels: 0 }
  for (const pr of prs) {
    const at = Date.parse(pr.mergedAt)
    if (!(at >= period.start && at < period.end)) continue
    const mine = pr.by[actor]
    if (!mine) continue
    v.prs += 1
    v.commits += mine[0]
    v.adds += mine[1]
    v.dels += mine[2]
  }
  return v
}

/** Lines added and removed together: the same "lines changed" the Stats tiles show. */
export const linesChanged = (v: Value): number => v.adds + v.dels

/** What one merged PR cost, or undefined when there is no price or no PR. */
export const costPerPr = (v: Value, priceUsd: number): number | undefined => (priceUsd > 0 && v.prs > 0 ? priceUsd / v.prs : undefined)

/** Lines changed per dollar of the period's price, or undefined when there is no price or no lines. */
export const linesPerDollar = (v: Value, priceUsd: number): number | undefined =>
  priceUsd > 0 && linesChanged(v) > 0 ? linesChanged(v) / priceUsd : undefined

/** How far through a period `now` is, 0 to 1. */
export const elapsedFraction = (p: Period, now: number): number => Math.min(1, Math.max(0, (now - p.start) / (p.end - p.start)))

/** Days a period spans (28 to 31). */
export const periodDays = (p: Period): number => Math.round((p.end - p.start) / DAY_MS)

/**
 * Whether the merged-PR history held reaches back to the start of `p`. `coveredFrom` is the date (YYYY-MM-DD) the held
 * history starts; absent means not known, taken as complete.
 */
export const isCovered = (p: Period, coveredFrom: string | undefined): boolean => !coveredFrom || Date.parse(`${coveredFrom}T00:00:00Z`) <= p.start

/** `12.5` -> `$12.50`; `1234.5` -> `$1,234.50`. */
export const dollars = (n: number): string => `$${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
