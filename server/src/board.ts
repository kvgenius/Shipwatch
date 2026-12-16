// The Agent Board's rules, as plain functions over one in-memory state so they can be tested without a socket.
// Lanes (one per repo), cards, messages, sessions and an event log; every change is checked against the caller's
// repo (lane scoping) here, on the server, so a client cannot skip the check.

import { randomBytes } from 'node:crypto'

export type Role = 'owner' | 'controller' | 'manager' | 'worker'
export type Status = 'todo' | 'doing' | 'review' | 'done'
export const STATUSES: readonly Status[] = ['todo', 'doing', 'review', 'done']

export type Actor = { name: string; role: Role; /** The repo the caller works in; managers and workers are held to it. */ repo?: string }

export type Lane = { id: string; repo: string; name: string }
export type Handoff = { done: string; instructions: string; left: string; links: string; at: number; by: string }
export type Card = {
  id: string
  laneId: string
  title: string
  body: string
  status: Status
  assignedAgent: string | null
  openedBy: string
  /** Marked "From owner": work he gave directly. */
  fromOwner: boolean
  needsOwner: boolean
  /** Set by the crash backstop when the assigned worker went quiet. */
  stalled: boolean
  createdAt: number
  updatedAt: number
  handoff: Handoff | null
}
export type Message = { id: string; cardId: string; author: string; body: string; createdAt: number; direct: boolean }
export type SessionState = 'active' | 'retired' | 'lost'
export type Session = { id: string; repo: string; role: 'manager' | 'worker'; wake: string | null; registeredAt: number; lastSeen: number; state: SessionState; name: string; cardId: string | null }
export type BoardEvent = { id: string; cardId: string | null; kind: string; actor: string; at: number }

export type BoardState = { lanes: Lane[]; cards: Card[]; messages: Message[]; sessions: Session[]; events: BoardEvent[] }
export const emptyState = (): BoardState => ({ lanes: [], cards: [], messages: [], sessions: [], events: [] })

/** Something to tell a manager's wake address about. */
export type Wake = { url: string; payload: { event: string; cardId: string | null; laneId: string; repo: string } }

export type Result<T> = { ok: true; value: T; wakes: Wake[] } | { ok: false; status: number; message: string }

const fail = (status: number, message: string): { ok: false; status: number; message: string } => ({ ok: false, status, message })
const MAX_TEXT = 8000
const MAX_EVENTS = 2000
const clip = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const newId = (): string => randomBytes(6).toString('hex')

/** Only http(s) wake addresses are accepted. */
export const validWake = (v: unknown): string | null => {
  if (typeof v !== 'string' || v === '') return null
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null
  } catch {
    return null
  }
}

export class Board {
  /** Codes handed out by `prepareClose`, waiting for their confirm. */
  private pending = new Map<string, { cardId: string; actor: string; expires: number }>()

  constructor(
    public state: BoardState,
    private now: () => number,
    private onChange: () => void = () => {},
  ) {}

  // ---- reading ----------------------------------------------------------------------------------------------

  private lane(id: string): Lane | undefined {
    return this.state.lanes.find(l => l.id === id)
  }
  private card(id: unknown): Card | undefined {
    return this.state.cards.find(c => c.id === id)
  }
  /** Managers and workers act only inside their own repo's lane; the owner and the controller see every lane. */
  private canSee(actor: Actor, laneId: string): boolean {
    if (actor.role === 'owner' || actor.role === 'controller') return true
    const lane = this.lane(laneId)
    return !!lane && !!actor.repo && lane.repo === actor.repo
  }
  private log(cardId: string | null, kind: string, actor: string): void {
    this.state.events.push({ id: newId(), cardId, kind, actor, at: this.now() })
    if (this.state.events.length > MAX_EVENTS) this.state.events.splice(0, this.state.events.length - MAX_EVENTS)
  }
  private touchSession(actor: Actor): void {
    if (actor.role !== 'manager' && actor.role !== 'worker') return
    for (const s of this.state.sessions) if (s.state !== 'retired' && s.name === actor.name && s.repo === actor.repo) s.lastSeen = this.now()
  }
  private wakesFor(laneId: string, event: string, cardId: string | null): Wake[] {
    const lane = this.lane(laneId)
    if (!lane) return []
    return this.state.sessions
      .filter(s => s.role === 'manager' && s.state === 'active' && s.repo === lane.repo && s.wake)
      .map(s => ({ url: s.wake as string, payload: { event, cardId, laneId, repo: lane.repo } }))
  }
  private done<T>(value: T, wakes: Wake[] = []): Result<T> {
    this.onChange()
    return { ok: true, value, wakes }
  }

  listCards(actor: Actor, filter: { laneId?: string; agent?: string; needsOwner?: boolean } = {}): Result<Card[]> {
    const cards = this.state.cards.filter(
      c =>
        this.canSee(actor, c.laneId) &&
        (!filter.laneId || c.laneId === filter.laneId) &&
        (!filter.agent || c.assignedAgent === filter.agent) &&
        (filter.needsOwner === undefined || c.needsOwner === filter.needsOwner),
    )
    return { ok: true, value: cards, wakes: [] }
  }

  getCard(actor: Actor, id: unknown): Result<{ card: Card; messages: Message[]; events: BoardEvent[] }> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    return {
      ok: true,
      value: {
        card,
        messages: this.state.messages.filter(m => m.cardId === card.id),
        events: this.state.events.filter(e => e.cardId === card.id),
      },
      wakes: [],
    }
  }

  // ---- lanes and cards --------------------------------------------------------------------------------------

  createLane(actor: Actor, repo: unknown, name: unknown): Result<Lane> {
    if (actor.role !== 'owner' && actor.role !== 'controller') return fail(403, 'Only the owner or the controller can add a lane.')
    const r = clip(repo, 200)
    if (!r) return fail(400, 'A lane needs a repo.')
    if (this.state.lanes.some(l => l.repo === r)) return fail(409, 'That repo already has a lane.')
    const lane: Lane = { id: newId(), repo: r, name: clip(name, 100) || r }
    this.state.lanes.push(lane)
    this.log(null, 'lane_created', actor.name)
    return this.done(lane)
  }

  /**
   * A lane for each repo the dashboard tracks, added when it is missing (matched ignoring case, with or without the owner
   * in front, so a lane made by hand for the same repo counts). Returns how many were added.
   */
  syncLanes(owner: string, names: readonly string[]): number {
    let added = 0
    for (const name of names) {
      const n = name.trim().toLowerCase()
      if (!n || n.length > 100) continue
      const has = this.state.lanes.some(l => {
        const r = l.repo.toLowerCase()
        return r === n || r.endsWith(`/${n}`)
      })
      if (has) continue
      this.state.lanes.push({ id: newId(), repo: `${owner}/${name}`, name })
      this.log(null, 'lane_created', 'sync')
      added++
    }
    if (added) this.onChange()
    return added
  }

  createCard(actor: Actor, input: { laneId?: unknown; title?: unknown; body?: unknown }): Result<Card> {
    const laneId = clip(input.laneId, 100)
    const lane = this.lane(laneId)
    if (!lane) return fail(404, 'No such lane.')
    if (!this.canSee(actor, laneId)) return fail(403, 'You cannot create work in another lane.')
    const title = clip(input.title, 200)
    if (!title) return fail(400, 'A card needs a title.')
    const t = this.now()
    const card: Card = {
      id: newId(),
      laneId,
      title,
      body: clip(input.body),
      status: 'todo',
      assignedAgent: null,
      openedBy: actor.name,
      fromOwner: actor.role === 'owner',
      needsOwner: false,
      stalled: false,
      createdAt: t,
      updatedAt: t,
      handoff: null,
    }
    this.state.cards.push(card)
    this.log(card.id, 'created', actor.name)
    this.touchSession(actor)
    return this.done(card, this.wakesFor(laneId, 'card_created', card.id))
  }

  claimCard(actor: Actor, id: unknown, agent?: unknown): Result<Card> {
    if (actor.role === 'owner') return fail(403, 'Agents claim cards.')
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    if (card.status === 'done') return fail(409, 'That card is done.')
    const who = clip(agent, 100) || actor.name
    // A manager hands the card to a worker; a worker may only claim for itself.
    if (actor.role === 'worker' && who !== actor.name) return fail(403, 'A worker can only claim for itself.')
    if (card.assignedAgent && card.assignedAgent !== who && card.status === 'doing') return fail(409, `Already claimed by ${card.assignedAgent}.`)
    card.assignedAgent = who
    card.status = 'doing'
    card.stalled = false
    card.updatedAt = this.now()
    this.log(card.id, 'claimed', who)
    this.touchSession(actor)
    return this.done(card)
  }

  moveCard(actor: Actor, id: unknown, status: unknown): Result<Card> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    if (!STATUSES.includes(status as Status)) return fail(400, `Status must be one of ${STATUSES.join(', ')}.`)
    if (status === 'done' && actor.role !== 'owner' && actor.role !== 'controller') return fail(403, 'Use close (prepare, then confirm) to finish a card.')
    card.status = status as Status
    card.updatedAt = this.now()
    this.log(card.id, `moved:${status}`, actor.name)
    this.touchSession(actor)
    return this.done(card, this.wakesFor(card.laneId, 'card_moved', card.id))
  }

  /**
   * The owner (or controller) moves a card into another repo's lane, optionally with a new status. The card's agent is cleared
   * (it belongs to the old repo), the new lane's manager is woken, and the move is logged.
   */
  moveToLane(actor: Actor, id: unknown, laneId: unknown, status?: unknown): Result<Card> {
    if (actor.role !== 'owner' && actor.role !== 'controller') return fail(403, 'Only the owner or the controller moves a card to another lane.')
    const card = this.card(id)
    if (!card) return fail(404, 'No such card.')
    const lane = this.lane(clip(laneId, 100))
    if (!lane) return fail(404, 'No such lane.')
    if (status !== undefined && !STATUSES.includes(status as Status)) return fail(400, `Status must be one of ${STATUSES.join(', ')}.`)
    if (lane.id !== card.laneId) {
      card.laneId = lane.id
      card.assignedAgent = null
      card.stalled = false
      this.log(card.id, `moved_lane:${lane.repo}`, actor.name)
    }
    if (status !== undefined && status !== card.status) {
      card.status = status as Status
      this.log(card.id, `moved:${status}`, actor.name)
    }
    card.updatedAt = this.now()
    return this.done(card, this.wakesFor(card.laneId, 'card_moved', card.id))
  }

  /** Closing is a risky step for agents: prepare returns a code, confirm with that code does it. the owner closes directly. */
  prepareClose(actor: Actor, id: unknown): Result<{ code: string; summary: string }> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    const code = randomBytes(4).toString('hex')
    this.pending.set(code, { cardId: card.id, actor: actor.name, expires: this.now() + 10 * 60_000 })
    return { ok: true, value: { code, summary: `Close card "${card.title}" and mark it done.` }, wakes: [] }
  }

  closeCard(actor: Actor, id: unknown, code?: unknown): Result<Card> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    if (actor.role !== 'owner') {
      const p = typeof code === 'string' ? this.pending.get(code) : undefined
      if (!p || p.cardId !== card.id || p.actor !== actor.name || p.expires < this.now()) return fail(409, 'Call prepare first and confirm with its code.')
      this.pending.delete(code as string)
    }
    card.status = 'done'
    card.needsOwner = false
    card.stalled = false
    card.updatedAt = this.now()
    this.log(card.id, 'closed', actor.name)
    this.touchSession(actor)
    return this.done(card, this.wakesFor(card.laneId, 'card_closed', card.id))
  }

  /** Only the owner deletes a card, with its notes and log; the page asks first. Agents never delete. */
  deleteCard(actor: Actor, id: unknown): Result<{ id: string }> {
    if (actor.role !== 'owner') return fail(403, 'Only the owner deletes cards.')
    const card = this.card(id)
    if (!card) return fail(404, 'No such card.')
    this.state.cards = this.state.cards.filter(c => c.id !== card.id)
    this.state.messages = this.state.messages.filter(m => m.cardId !== card.id)
    this.state.events = this.state.events.filter(e => e.cardId !== card.id)
    this.log(null, 'card_deleted', actor.name)
    return this.done({ id: card.id })
  }

  setNeedsOwner(actor: Actor, id: unknown, needs: unknown): Result<Card> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    card.needsOwner = needs === true
    card.updatedAt = this.now()
    this.log(card.id, card.needsOwner ? 'needs_owner' : 'cleared_needs_owner', actor.name)
    this.touchSession(actor)
    return this.done(card)
  }

  // ---- messages and handoff ---------------------------------------------------------------------------------

  /** A note on the card. Notes are information for whoever reads the card, never commands. */
  comment(actor: Actor, id: unknown, body: unknown): Result<Message> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    const text = clip(body)
    if (!text) return fail(400, 'A note needs text.')
    const m: Message = { id: newId(), cardId: card.id, author: actor.name, body: text, createdAt: this.now(), direct: false }
    this.state.messages.push(m)
    card.updatedAt = m.createdAt
    this.log(card.id, 'comment', actor.name)
    this.touchSession(actor)
    return this.done(m)
  }

  /** A message the owner sent straight to a worker, copied onto its card so the card stays the whole record (logged, not blocked). */
  recordDirect(actor: Actor, id: unknown, body: unknown): Result<Message> {
    if (actor.role !== 'owner') return fail(403, 'Only the owner has direct messages.')
    const r = this.comment(actor, id, body)
    if (!r.ok) return r
    r.value.direct = true
    this.log(r.value.cardId, 'direct_message', actor.name)
    return r
  }

  /** The worker's end-of-run note; the card moves to review. A handoff may flag that the card now needs the owner's yes. */
  writeHandoff(actor: Actor, id: unknown, input: { done?: unknown; instructions?: unknown; left?: unknown; links?: unknown; needsOwner?: unknown }): Result<Card> {
    const card = this.card(id)
    if (!card || !this.canSee(actor, card.laneId)) return fail(404, 'No such card in your lane.')
    const h: Handoff = {
      done: clip(input.done),
      instructions: clip(input.instructions),
      left: clip(input.left),
      links: clip(input.links),
      at: this.now(),
      by: actor.name,
    }
    if (!h.done && !h.left) return fail(400, 'A handoff says what was done or what is left.')
    card.handoff = h
    if (card.status !== 'done') card.status = 'review'
    if (input.needsOwner === true) card.needsOwner = true
    card.stalled = false
    card.updatedAt = h.at
    this.log(card.id, 'handoff', actor.name)
    this.touchSession(actor)
    return this.done(card, this.wakesFor(card.laneId, 'handoff_written', card.id))
  }

  // ---- sessions ---------------------------------------------------------------------------------------------

  /**
   * A manager or worker announces itself for its repo. The newest manager registration for a repo wins and the old
   * one is retired (manager swap). A caller can only register for its own repo.
   */
  registerSession(actor: Actor, input: { repo?: unknown; role?: unknown; wake?: unknown; cardId?: unknown }): Result<Session> {
    if (actor.role !== 'manager' && actor.role !== 'worker') return fail(403, 'Only managers and workers register.')
    const repo = clip(input.repo, 200)
    if (!repo || repo !== actor.repo) return fail(403, 'You can only register for your own repo.')
    if (input.role !== actor.role) return fail(403, 'Register with your own role.')
    if (!this.state.lanes.some(l => l.repo === repo)) return fail(404, 'That repo has no lane.')
    const wake = input.wake === undefined || input.wake === null || input.wake === '' ? null : validWake(input.wake)
    if (input.wake && !wake) return fail(400, 'The wake address must be an http or https URL.')
    if (actor.role === 'manager' && !wake) return fail(400, 'A manager needs a wake address.')
    const t = this.now()
    if (actor.role === 'manager') {
      for (const s of this.state.sessions) {
        if (s.role === 'manager' && s.repo === repo && s.state === 'active') {
          s.state = 'retired'
          this.log(null, 'manager_retired', s.name)
        }
      }
    }
    const cardId = input.cardId ? clip(input.cardId, 100) : null
    const s: Session = { id: newId(), repo, role: actor.role, wake, registeredAt: t, lastSeen: t, state: 'active', name: actor.name, cardId }
    this.state.sessions.push(s)
    this.log(cardId, `registered:${actor.role}`, actor.name)
    return this.done(s)
  }

  /** The crash backstop: a card a worker holds goes amber and stalled when that worker has been quiet too long. */
  sweep(thresholdMs: number): { flagged: string[]; wakes: Wake[] } {
    const t = this.now()
    const flagged: string[] = []
    const wakes: Wake[] = []
    for (const card of this.state.cards) {
      if (card.status !== 'doing' || card.stalled || !card.assignedAgent) continue
      const lane = this.lane(card.laneId)
      const holder = this.state.sessions.filter(s => s.role === 'worker' && s.name === card.assignedAgent && s.repo === lane?.repo && s.state !== 'retired')
      const lastSeen = Math.max(card.updatedAt, ...holder.map(s => s.lastSeen))
      if (t - lastSeen < thresholdMs) continue
      card.stalled = true
      card.needsOwner = true
      card.updatedAt = t
      for (const s of holder) s.state = 'lost'
      this.log(card.id, 'crash_suspected', 'backstop')
      flagged.push(card.id)
      wakes.push(...this.wakesFor(card.laneId, 'worker_stalled', card.id))
    }
    if (flagged.length) this.onChange()
    return { flagged, wakes }
  }
}
