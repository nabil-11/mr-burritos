import { Types } from 'mongoose'
import { Order } from '@/lib/models/Order'
import { Recette } from '@/lib/models/Recette'
import { PlatformPayout } from '@/lib/models/PlatformPayout'
import { Category } from '@/lib/models/Category'
import { Product } from '@/lib/models/Product'
import { Supplement } from '@/lib/models/Supplement'
import { Sequence } from '@/lib/models/Sequence'
import { TillApplied } from '@/lib/models/TillApplied'
import { TillMenuAudit } from '@/lib/models/TillMenuAudit'
import { hit } from './rateLimit'
import { isDuplicateKey, nextOrderNumber } from '@/lib/orderNumber'
import { refrozenTotals } from '@/lib/recette'
import {
  HEX24,
  ItemError,
  KEY_RE,
  ORDER_NUMBER_RE,
  TOTAL_KEYS,
  isObj,
  parseEvent,
  parseMenuChange,
  parseOrder,
  parsePayout,
  parseRecette,
  type Obj,
  type ParsedMovement,
} from './validate'
import type { TillDeviceAuth } from './auth'

/**
 * Ce que /api/till/push fait de chaque élément du lot.
 *
 * Trois règles tiennent tout :
 *
 *  1. Insert-if-missing. Un document que le serveur a déjà (même `_id`) n'est
 *     jamais réécrit par la copie de la caisse : la réponse est « exists ».
 *     L'historique que la caisse a importé du serveur garde donc ses données ;
 *     la caisse en a effacé les coordonnées clients, le serveur non.
 *  2. Rejouable. Envoyer deux fois le même lot ne change rien la seconde fois.
 *     Les envois qui ne se rejouent pas d'eux-mêmes (un événement, un
 *     pointage, un changement de carte) passent par le registre TillApplied.
 *  3. Un élément refusé ne fait pas tomber les autres : chacun a son issue.
 */

export const LIMITS = {
  maxItems: 200,
  maxBodyBytes: 1_048_576,
  maxMovementsPerRecette: 500,
  maxOrderIdsPerPayout: 1000,
  maxKeyLength: 80,
  maxMenuChangesPerCall: 50,
  menuChangesPerMinute: 30,
  requestsPerMinute: 120,
}

export const KINDS = ['order', 'orderEvent', 'recette', 'payout', 'menuChange'] as const
export type Kind = (typeof KINDS)[number]

export type Status = 'created' | 'exists' | 'updated' | 'rejected'

export interface Outcome {
  key: string
  kind: string
  status: Status
  reason?: string
  message?: string
  retryable?: boolean
  id?: string
  serverNumber?: string
  localNumber?: string
  check?: { ok: boolean; mismatches: Mismatch[]; foreignOrders: number }
  note?: string
  /** menuChange: the item's updatedAt on the server after the change — send it back as `baseUpdatedAt` next time. */
  updatedAt?: string | null
  /** menuChange `stale`: the server's updatedAt for the item. */
  serverUpdatedAt?: string | null
  retryAfter?: number
}

interface Mismatch {
  field: string
  frozen: number
  server: number
}

interface Ctx {
  device: TillDeviceAuth
  /** Recettes whose orders were touched: their stored server check is refreshed once at the end. */
  touched: Set<string>
  /** menuChange items seen in this call, for the per-call cap. */
  menuCount: number
}

type Partial_ = Partial<Outcome> & { status: Status }

const authorOf = (ctx: Ctx, by: string) => ({ kind: 'till' as const, deviceId: ctx.device._id, by: by || ctx.device.name })

const reject = (code: string, message: string, retryable = false) => new ItemError(code, message, retryable)

const dupField = (err: unknown): string | null => {
  const e = err as { keyPattern?: Record<string, unknown> } | null
  return Object.keys(e?.keyPattern ?? {})[0] ?? null
}

// ── registre ────────────────────────────────────────────────────────────────

/** Runs `fn` at most once per `id`: the first caller reserves it, a replay answers « exists ». A refusal or a crash gives the reservation back. */
async function ledgered(id: string, kind: Kind, ctx: Ctx, summary: string, fn: () => Promise<Partial_>): Promise<Partial_> {
  try {
    await TillApplied.create({ _id: id, kind, deviceId: ctx.device._id, summary: summary.slice(0, 200) })
  } catch (err) {
    if (isDuplicateKey(err)) return { status: 'exists' }
    throw err
  }
  try {
    const res = await fn()
    return res
  } catch (err) {
    await TillApplied.deleteOne({ _id: id }).catch(() => {})
    throw err
  }
}

// ── commandes ───────────────────────────────────────────────────────────────

/** An order date and a number day this close to the server's own are believable. */
const SEQUENCE_DAYS_WINDOW = 2
/** A rank further than this above the day's counter is not one the caisse could have reached. */
const SEQUENCE_RANK_SLACK = 2000

/**
 * Whether the caisse's number may be kept as the server's `orderNumber` — and
 * the daily counter raised to it, so the website is never handed that number
 * afterwards. Only a number whose day AND order date are within ±2 days of the
 * server's date, and whose rank is at most 2000 above the day's counter, is
 * believed: for a live order, anything else (a skewed clock, a forged number
 * that would burn the day's counter) keeps the caisse number as `localNumber`
 * only and takes a number from the server. History is handled by the caller
 * (kept when free, counter raised only when this believes it).
 */
async function trustedNumber(orderNumber: string, createdAt: Date): Promise<{ id: string; rank: number } | null> {
  const m = ORDER_NUMBER_RE.exec(orderNumber)
  if (!m) return null
  const [, y, mo, d, rank] = m
  const probe = Date.UTC(Number(y), Number(mo) - 1, Number(d))
  const check = new Date(probe)
  if (check.getUTCMonth() !== Number(mo) - 1 || check.getUTCDate() !== Number(d)) return null
  const n = Number(rank)
  if (!Number.isInteger(n) || n < 1 || n > 99_999) return null
  const DAY = 86_400_000
  const now = Date.now()
  if (Math.abs(Math.floor(probe / DAY) - Math.floor(now / DAY)) > SEQUENCE_DAYS_WINDOW) return null
  if (Math.abs(createdAt.getTime() - now) > SEQUENCE_DAYS_WINDOW * DAY) return null
  const id = `order-${y}-${mo}-${d}`
  const current = (await Sequence.findById(id).lean()) as { seq?: number } | null
  if (n > (current?.seq ?? 0) + SEQUENCE_RANK_SLACK) return null
  return { id, rank: n }
}

async function applyOrder(doc: Obj, ctx: Ctx): Promise<Partial_> {
  // An order the server already holds is `exists` whatever its shape: the caisse's copy of
  // history (blanked customer, odd lines) is never validated against, nor written over, the server's.
  if (typeof doc._id === 'string' && HEX24.test(doc._id) && (await Order.exists({ _id: doc._id }))) {
    return { status: 'exists', id: doc._id }
  }
  const p = parseOrder(doc)
  const id = p.fields._id

  const base = { ...p.fields, author: authorOf(ctx, p.createdBy) }
  // History (an order dated before this caisse was paired) comes from this very server or from
  // the caisse's own earlier life: its number is kept whenever it is free, so that moving to a new
  // server changes no number. Only a REAL collision (the number is taken) falls back to a server
  // number. The daily counter is raised only for a believable number (see trustedNumber), which
  // history almost never is.
  const history = p.fields.createdAt.getTime() < ctx.device.pairedAt.getTime()
  const trusted = await trustedNumber(p.orderNumber, p.fields.createdAt)
  const keep = history || trusted !== null
  let orderNumber = keep ? p.orderNumber : await nextOrderNumber(p.fields.createdAt)
  let localNumber: string | undefined = keep ? undefined : p.orderNumber
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await Order.create({ ...base, orderNumber, ...(localNumber ? { localNumber } : {}) })
      if (trusted) await Sequence.updateOne({ _id: trusted.id }, { $max: { seq: trusted.rank } }, { upsert: true }).catch(() => {})
      if (p.fields.recette) ctx.touched.add(p.fields.recette)
      return {
        status: 'created',
        id,
        serverNumber: orderNumber,
        ...(localNumber ? { localNumber, note: 'numero_du_serveur' } : {}),
      }
    } catch (err) {
      if (!isDuplicateKey(err)) throw err
      const field = dupField(err)
      if (field === '_id') return { status: 'exists', id }
      if (field !== 'orderNumber') throw err
      // The website was handed this number before the caisse's order arrived.
      localNumber = p.orderNumber
      orderNumber = await nextOrderNumber(p.fields.createdAt)
    }
  }
  throw reject('server_error', 'Impossible de numéroter la commande', true)
}

const IN_PLAY = ['pending', 'confirmed', 'preparing']

async function applyOrderEvent(doc: Obj, ctx: Ctx): Promise<Partial_> {
  const e = parseEvent(doc)
  const order = (await Order.findById(e.orderId).select('status type recette author createdAt').lean()) as {
    status: string
    type: string
    recette?: Types.ObjectId | null
    author?: { deviceId?: unknown }
    createdAt?: Date
  } | null
  if (!order) throw reject('order_unknown', 'Commande inconnue du serveur : envoyez-la d\'abord', true)
  // An order's history is written by the caisse that pushed it. The one exception is the
  // history imported from the server before this caisse was paired: it may be moved
  // forward (prepared, ready, delivered) but never cancelled from here.
  const own = Boolean(order.author?.deviceId) && String(order.author?.deviceId) === ctx.device.id
  const history = !order.author?.deviceId && order.createdAt !== undefined && new Date(order.createdAt) < ctx.device.pairedAt
  if (!own && !(history && e.kind !== 'cancel')) {
    throw reject('forbidden', 'Cette commande appartient à une autre caisse (ou à l\'historique : annulation impossible)')
  }

  return ledgered(`oe:${e.orderId}:${e.kind}`, 'orderEvent', ctx, `${e.kind} ${e.orderId}`, async () => {
    const entry = { kind: e.kind, at: e.at, by: e.by || ctx.device.name, deviceId: ctx.device._id, reason: e.reason }
    const done = async (filter: Obj, set: Obj): Promise<Partial_> => {
      const res = await Order.updateOne({ _id: e.orderId, ...filter }, { $set: set, $push: { tillEvents: entry } })
      if (!res.modifiedCount) throw reject('bad_state', 'La commande a changé d\'état entre-temps')
      if (order.recette) ctx.touched.add(String(order.recette))
      return { status: 'updated', id: e.orderId }
    }
    const state = order.status
    switch (e.kind) {
      case 'cancel':
        if (state === 'cancelled') return { status: 'exists', id: e.orderId }
        if (!IN_PLAY.includes(state)) throw reject('bad_state', `Commande déjà ${state === 'delivered' ? 'livrée' : 'prête'} sur le serveur : annulation refusée`)
        return done({ status: { $in: IN_PLAY } }, { status: 'cancelled', cancelledAt: e.at })
      case 'prepare': {
        if (state === 'cancelled') throw reject('bad_state', 'Commande annulée sur le serveur')
        if (!['pending', 'confirmed'].includes(state)) return { status: 'exists', id: e.orderId }
        const delivery = order.type === 'delivery'
        return done(
          { status: { $in: ['pending', 'confirmed'] } },
          { status: delivery ? 'confirmed' : 'preparing', confirmedAt: e.at, preparationDuration: e.preparationDuration, autoReady: !delivery }
        )
      }
      case 'ready':
        if (state === 'cancelled') throw reject('bad_state', 'Commande annulée sur le serveur')
        if (!IN_PLAY.includes(state)) return { status: 'exists', id: e.orderId }
        return done({ status: { $in: IN_PLAY } }, { status: 'ready', readyAt: e.at })
      case 'delivered':
        if (state === 'cancelled') throw reject('bad_state', 'Commande annulée sur le serveur')
        if (state === 'delivered') return { status: 'exists', id: e.orderId }
        return done({ status: { $in: [...IN_PLAY, 'ready'] } }, { status: 'delivered', deliveredAt: e.at })
    }
  })
}

// ── recettes ────────────────────────────────────────────────────────────────

const subdocOf = (m: ParsedMovement, ctx: Ctx) => ({
  _id: m._id,
  kind: m.kind,
  label: m.label,
  amount: m.amount,
  note: m.note,
  employee: m.employee,
  createdAt: m.createdAt,
  createdBy: m.createdBy,
  cancelledAt: m.cancelledAt,
  ...(m.cancelledAt ? { cancelledBy: m.cancelledBy, cancelReason: m.cancelReason } : {}),
  author: authorOf(ctx, m.createdBy.name),
})

/**
 * The server's own addition of what it holds for a closed till recette, set
 * next to the caisse's frozen figures — never in place of them. `foreignOrders`
 * counts orders stamped into the recette that this till did not push (a web
 * order taken while it was open): they explain a gap that is not an error.
 */
async function computeCheck(recette: { _id: unknown; closedAt?: Date | null; mouvements?: unknown[]; totals?: Obj | null }) {
  const orders = (await Order.find({ recette: recette._id })
    .select('status type source total deliveryFee discount surcharge deliveryCompany payment createdAt author')
    .lean()) as (Obj & { author?: { deviceId?: unknown } })[]
  const frozen = (recette.totals ?? {}) as Record<string, unknown>
  type Args = Parameters<typeof refrozenTotals>
  const meta = { closedAt: recette.closedAt, mouvements: (recette.mouvements ?? []) as NonNullable<Args[0]['mouvements']> }
  const compare = (list: typeof orders) => {
    const server = refrozenTotals(meta, list as unknown as Args[1]) as unknown as Record<string, number>
    const mismatches: Mismatch[] = []
    for (const field of TOTAL_KEYS) {
      const f = frozen[field]
      if (typeof f !== 'number') continue
      const s = Number(server[field] ?? 0)
      if (Math.abs(f - s) > 0.005) mismatches.push({ field, frozen: f, server: s })
    }
    return { server, mismatches }
  }
  const all = compare(orders)
  const foreign = orders.filter((o) => !o.author?.deviceId).length
  const tillOnly = foreign ? compare(orders.filter((o) => o.author?.deviceId)) : null
  return {
    at: new Date(),
    ok: all.mismatches.length === 0,
    mismatches: all.mismatches,
    foreignOrders: foreign,
    ...(tillOnly ? { okTillOnly: tillOnly.mismatches.length === 0, mismatchesTillOnly: tillOnly.mismatches } : {}),
    orderCount: orders.length,
    server: all.server,
  }
}

async function storeCheck(id: string, deviceId: unknown) {
  const rec = (await Recette.findOne({ _id: id, status: 'closed', 'author.deviceId': deviceId })
    .select('closedAt mouvements totals')
    .lean()) as { _id: unknown; closedAt?: Date | null; mouvements?: unknown[]; totals?: Obj | null } | null
  if (!rec) return null
  const check = await computeCheck(rec)
  await Recette.updateOne({ _id: id, 'author.deviceId': deviceId }, { $set: { tillCheck: check } })
  return check
}

/** Adds the movements the server lacks to an open recette, and applies the cancellations it lacks. Returns how many lines changed. */
async function reconcileMovements(recetteId: string, moves: ParsedMovement[], ctx: Ctx): Promise<number> {
  let changed = 0
  for (const m of moves) {
    const added = await Recette.findOneAndUpdate(
      { _id: recetteId, status: 'open', 'author.deviceId': ctx.device._id, 'mouvements._id': { $ne: m._id } },
      { $push: { mouvements: subdocOf(m, ctx) } },
      { runValidators: true }
    )
    if (added) changed++
    if (m.cancelledAt) changed += await cancelMovementLine(recetteId, ctx, m._id, m.cancelledAt, m.cancelledBy?.name ?? '', m.cancelReason ?? '')
  }
  return changed
}

async function cancelMovementLine(recetteId: string, ctx: Ctx, movementId: string, at: Date, by: string, reason: string): Promise<number> {
  const res = await Recette.updateOne(
    {
      _id: recetteId,
      status: 'open',
      'author.deviceId': ctx.device._id,
      mouvements: { $elemMatch: { _id: movementId, cancelledAt: null, 'author.deviceId': ctx.device._id } },
    },
    { $set: { 'mouvements.$.cancelledAt': at, 'mouvements.$.cancelledBy': { name: by }, 'mouvements.$.cancelReason': reason } }
  )
  return res.modifiedCount
}

const checkSummary = (c: Awaited<ReturnType<typeof computeCheck>>): Outcome['check'] => ({
  ok: c.ok,
  mismatches: c.mismatches.slice(0, 30),
  foreignOrders: c.foreignOrders,
})

async function applyRecette(doc: Obj, ctx: Ctx): Promise<Partial_> {
  const p = parseRecette(doc)
  const id = p.fields._id
  const existing = (await Recette.findById(id).select('status author').lean()) as {
    status: string
    author?: { deviceId?: unknown }
  } | null

  if (existing) {
    // Closed, or opened by something other than THIS caisse: the server's copy stands.
    if (existing.status === 'closed' || String(existing.author?.deviceId ?? '') !== ctx.device.id) return { status: 'exists', id }
    const changed = await reconcileMovements(id, p.mouvements, ctx)
    if (!p.closed) return { status: changed ? 'updated' : 'exists', id }
    const closed = await Recette.findOneAndUpdate(
      { _id: id, status: 'open', 'author.deviceId': ctx.device._id },
      {
        $set: {
          status: 'closed',
          closedAt: p.closed.closedAt,
          closedBy: p.closed.closedBy,
          closingCash: p.closed.closingCash,
          notes: p.fields.notes,
          totals: p.closed.totals,
          pushedAt: new Date(),
        },
      },
      { runValidators: true }
    )
    if (!closed) return { status: 'exists', id }
    const check = await storeCheck(id, ctx.device._id)
    return { status: 'updated', id, ...(check ? { check: checkSummary(check) } : {}) }
  }

  const author = authorOf(ctx, p.closed ? p.closed.closedBy.name : p.fields.openedBy.name)
  const base = {
    ...p.fields,
    mouvements: p.mouvements.map((m) => subdocOf(m, ctx)),
    author,
    pushedAt: new Date(),
    ...(p.closed ? { ...p.closed } : { totals: null }),
  }
  // A number the server already issued to another recette (a till session opened
  // here before) cannot be reused: the recette is stored under `<number>-C…` and
  // keeps the caisse's number as `localNumber`.
  const candidates = [p.fields.number, ...['-C', '-C2', '-C3', '-C4'].map((s) => `${p.fields.number}${s}`)]
  for (let i = 0; i < candidates.length; i++) {
    try {
      await Recette.create({ ...base, number: candidates[i], ...(i > 0 ? { localNumber: p.fields.number } : {}) })
      const check = p.closed ? await storeCheck(id, ctx.device._id) : null
      return {
        status: 'created',
        id,
        serverNumber: candidates[i],
        ...(i > 0 ? { localNumber: p.fields.number, note: 'numero_du_serveur' } : {}),
        ...(check ? { check: checkSummary(check) } : {}),
      }
    } catch (err) {
      if (!isDuplicateKey(err)) throw err
      const field = dupField(err)
      if (field === '_id') return { status: 'exists', id }
      if (field === 'status') throw reject('server_recette_open', 'Une autre recette est déjà ouverte sur le serveur', true)
      if (field !== 'number') throw err
    }
  }
  throw reject('server_error', 'Impossible de numéroter la recette', true)
}

// ── versements plateformes ──────────────────────────────────────────────────

/**
 * The orders this caisse may settle: the ones it pushed itself, and the history
 * that predates its pairing (no author, older than the pairing) — never an
 * order another caisse pushed.
 */
const eligibleOrders = (ctx: Ctx) => ({
  $or: [{ 'author.deviceId': ctx.device._id }, { author: { $exists: false }, createdAt: { $lt: ctx.device.pairedAt } }],
})

async function requireOrders(ids: string[], ctx: Ctx) {
  const found = await Order.countDocuments({ _id: { $in: ids } })
  if (found < ids.length) throw reject('order_unknown', `${ids.length - found} commande(s) inconnue(s) du serveur : envoyez-les d'abord`, true)
  const mine = await Order.countDocuments({ _id: { $in: ids }, ...eligibleOrders(ctx) })
  if (mine < ids.length) throw reject('forbidden', `${ids.length - mine} commande(s) appartiennent à une autre caisse`)
}

async function touchRecettesOf(ids: string[], ctx: Ctx) {
  const rs = (await Order.distinct('recette', { _id: { $in: ids } })) as unknown[]
  for (const r of rs) if (r) ctx.touched.add(String(r))
}

async function applyPayout(doc: Obj, ctx: Ctx): Promise<Partial_> {
  const p = parsePayout(doc)
  const by = p.recordedBy || ctx.device.name
  await requireOrders(p.orderIds, ctx)

  if (p.kind === 'payout' && 'amount' in p) {
    try {
      await PlatformPayout.create({
        _id: p._id,
        company: p.company,
        amount: p.amount,
        expected: p.expected,
        gap: p.gap,
        orderCount: p.orderCount,
        from: p.from,
        to: p.to,
        method: p.method,
        reference: p.reference,
        note: p.note,
        recordedBy: by,
        createdAt: p.createdAt,
        author: authorOf(ctx, by),
      })
    } catch (err) {
      if (isDuplicateKey(err)) return { status: 'exists', id: p._id }
      throw err
    }
    await stampPaid(ctx, p, { payout: p._id, pointage: null }, by)
    await touchRecettesOf(p.orderIds, ctx)
    return { status: 'created', id: p._id }
  }

  if (p.kind === 'pointage') {
    return ledgered(`po:${p._id}`, 'payout', ctx, `pointage ${p.company.name}`, async () => {
      const n = await stampPaid(ctx, p, { payout: null, pointage: p._id }, by)
      await touchRecettesOf(p.orderIds, ctx)
      return { status: n ? 'created' : 'exists', id: p._id }
    })
  }

  // reversal — of a payout row or of a pointage; never of something another caisse wrote.
  const rid = p.reverses as string
  const row = (await PlatformPayout.findById(rid).select('author createdAt').lean()) as {
    author?: { deviceId?: unknown }
    createdAt?: Date
  } | null
  const rowIsMine = Boolean(row?.author?.deviceId) && String(row?.author?.deviceId) === ctx.device.id
  const rowIsHistory = Boolean(row) && !row?.author?.deviceId && row?.createdAt !== undefined && new Date(row.createdAt) < ctx.device.pairedAt
  const pointageIsMine = Boolean(await TillApplied.exists({ _id: `po:${rid}`, deviceId: ctx.device._id }))
  if (!rowIsMine && !rowIsHistory && !pointageIsMine) {
    throw reject('forbidden', 'Versement ou pointage inconnu de cette caisse : annulation refusée')
  }
  return ledgered(`po:${p._id}`, 'payout', ctx, `reversal ${rid}`, async () => {
    // Only orders that carry THIS payout's id or THIS pointage's id come back.
    const reopened = await Order.updateMany(
      {
        _id: { $in: p.orderIds },
        'deliveryCompany.paid': true,
        $and: [{ $or: [{ 'deliveryCompany.payout': rid }, { 'deliveryCompany.tillPointage': rid }] }, eligibleOrders(ctx)],
      },
      {
        $set: {
          'deliveryCompany.paid': false,
          'deliveryCompany.paidAt': null,
          'deliveryCompany.paidBy': '',
          'deliveryCompany.payout': null,
          'deliveryCompany.payoutRef': '',
        },
        $unset: { 'deliveryCompany.tillPointage': '' },
      }
    )
    // The payout row is marked, never deleted — and only a row this caisse wrote.
    const marked = rowIsMine
      ? await PlatformPayout.updateOne({ _id: rid, 'author.deviceId': ctx.device._id, reversedAt: null }, { $set: { reversedAt: p.createdAt, reversedBy: by } })
      : { modifiedCount: 0 }
    await touchRecettesOf(p.orderIds, ctx)
    return { status: reopened.modifiedCount || marked.modifiedCount ? 'updated' : 'exists', id: p._id }
  })
}

/** Marks the orders as settled by the platform; an order already settled is left as it is. */
async function stampPaid(
  ctx: Ctx,
  p: { company: { name: string }; createdAt: Date; reference: string; orderIds: string[] },
  by_: { payout: string | null; pointage: string | null },
  by: string
) {
  const res = await Order.updateMany(
    {
      _id: { $in: p.orderIds },
      'deliveryCompany.paid': { $ne: true },
      'deliveryCompany.name': { $nin: ['', null] },
      ...eligibleOrders(ctx),
    },
    {
      $set: {
        'deliveryCompany.paid': true,
        'deliveryCompany.paidAt': p.createdAt,
        'deliveryCompany.paidBy': by,
        'deliveryCompany.payout': by_.payout,
        'deliveryCompany.payoutRef': p.reference || (by_.payout ? `Versement ${p.company.name}` : ''),
        ...(by_.pointage ? { 'deliveryCompany.tillPointage': by_.pointage } : {}),
      },
    }
  )
  return res.modifiedCount
}

// ── carte ───────────────────────────────────────────────────────────────────

const pick = (src: Record<string, unknown> | null, keys: string[]) => {
  const out: Record<string, unknown> = {}
  for (const k of keys) if (src && k in src) out[k] = src[k]
  return out
}

/**
 * A menu change from a caisse that the manager allowed to edit the online menu
 * (`caps.menu`, decided when pairing or later by PATCH). It never deletes (a
 * « delete » hides) and it never overrides an edit it has not seen: the caisse
 * sends the server's `updatedAt` it last saw (`baseUpdatedAt`, null for what it
 * created itself) and any difference is `stale`. Every applied change leaves a
 * TillMenuAudit row; a price change raises a manager alert (one an hour at most).
 */
async function applyMenuChange(doc: Obj, ctx: Ctx): Promise<Partial_> {
  if (!ctx.device.caps.menu) throw reject('forbidden', "Cette caisse n'est pas autorisée à modifier la carte en ligne")
  const c = parseMenuChange(doc)
  if (++ctx.menuCount > LIMITS.maxMenuChangesPerCall) {
    throw reject('too_many_menu_changes', `Au plus ${LIMITS.maxMenuChangesPerCall} changements de carte par appel`, true)
  }
  const rate = await hit(`menu:${ctx.device.id}`, LIMITS.menuChangesPerMinute, 60)
  if (!rate.ok) throw new ItemError('rate_limited', 'Trop de changements de carte à la minute', true, { retryAfter: rate.retryAfter })

  const Model = c.entity === 'category' ? Category : c.entity === 'product' ? Product : Supplement
  return ledgered(`mc:${c.id}`, 'menuChange', ctx, `${c.op} ${c.entity} ${c.entityId}`, async () => {
    const current = (await Model.findById(c.entityId).lean()) as (Record<string, unknown> & { updatedAt?: Date; isActive?: boolean; price?: number; name?: { fr?: string } }) | null

    // The audit row first, taken back if the change itself fails: no change without its trace.
    const audit = async (before: unknown, after: unknown, price?: { from: number; to: number }) => {
      let priceAlert = false
      if (price) priceAlert = !(await TillMenuAudit.exists({ priceAlert: true, at: { $gte: new Date(Date.now() - 3_600_000) } }))
      const row = await TillMenuAudit.create({
        source: 'till',
        deviceId: ctx.device._id,
        deviceName: ctx.device.name,
        claimedBy: c.by,
        claimedAt: c.at,
        itemId: c.entityId,
        entity: c.entity,
        op: c.op,
        itemName: String((c.fields.name as { fr?: string } | undefined)?.fr ?? current?.name?.fr ?? '').slice(0, 120),
        before,
        after,
        priceAlert,
        ...(price ? { priceFrom: price.from, priceTo: price.to } : {}),
      })
      return row._id
    }
    const stamp = async () => {
      const fresh = (await Model.findById(c.entityId).select('updatedAt').lean()) as { updatedAt?: Date } | null
      return fresh?.updatedAt ? new Date(fresh.updatedAt).toISOString() : null
    }
    const withAudit = async (before: unknown, after: unknown, apply: () => Promise<void>, price?: { from: number; to: number }) => {
      const auditId = await audit(before, after, price)
      try {
        await apply()
      } catch (err) {
        await TillMenuAudit.deleteOne({ _id: auditId }).catch(() => {})
        throw err
      }
    }

    if (c.op === 'create') {
      if (current) return { status: 'exists', id: c.entityId }
      if (c.entity === 'product' && !(await Category.exists({ _id: c.fields.category }))) {
        throw reject('entity_unknown', 'Catégorie inconnue du serveur', true)
      }
      await withAudit(null, c.fields, async () => {
        try {
          await Model.create({ _id: c.entityId, ...c.fields })
        } catch (err) {
          if (isDuplicateKey(err) && dupField(err) === 'slug') throw reject('slug_taken', 'Ce lien de catégorie est déjà pris sur le serveur')
          throw err
        }
      })
      return { status: 'created', id: c.entityId, updatedAt: await stamp() }
    }

    if (!current) throw reject('entity_unknown', 'Élément de carte inconnu du serveur')
    const serverTs = current.updatedAt ? new Date(current.updatedAt).getTime() : null
    const baseTs = c.baseUpdatedAt ? c.baseUpdatedAt.getTime() : null
    if (serverTs !== baseTs) {
      throw new ItemError('stale', "L'élément a changé sur le serveur depuis la dernière version vue par la caisse", false, {
        serverUpdatedAt: serverTs === null ? null : new Date(serverTs).toISOString(),
      })
    }

    if (c.op === 'update') {
      if (c.entity === 'product' && c.fields.category && !(await Category.exists({ _id: c.fields.category }))) {
        throw reject('entity_unknown', 'Catégorie inconnue du serveur', true)
      }
      const keys = Object.keys(c.fields)
      const price =
        typeof c.fields.price === 'number' && typeof current.price === 'number' && c.fields.price !== current.price
          ? { from: current.price, to: c.fields.price }
          : undefined
      await withAudit(pick(current, keys), c.fields, async () => {
        await Model.updateOne({ _id: c.entityId }, { $set: c.fields }, { runValidators: true })
      }, price)
      return { status: 'updated', id: c.entityId, updatedAt: await stamp() }
    }

    // hide, delete: the item is hidden, never removed.
    if (current.isActive === false) return { status: 'exists', id: c.entityId, updatedAt: await stamp() }
    await withAudit({ isActive: current.isActive ?? true }, { isActive: false }, async () => {
      await Model.updateOne({ _id: c.entityId }, { $set: { isActive: false } })
    })
    return { status: 'updated', id: c.entityId, updatedAt: await stamp(), ...(c.op === 'delete' ? { note: 'masque_au_lieu_de_supprime' } : {}) }
  })
}

// ── lot ─────────────────────────────────────────────────────────────────────

const APPLY: Record<Kind, (doc: Obj, ctx: Ctx) => Promise<Partial_>> = {
  order: applyOrder,
  orderEvent: applyOrderEvent,
  recette: applyRecette,
  payout: applyPayout,
  menuChange: applyMenuChange,
}

function failed(key: string, kind: string, code: string, message: string, retryable: boolean, extra: Record<string, unknown> = {}): Outcome {
  return { key, kind, status: 'rejected', reason: code, message, retryable, ...extra }
}

/** The outcome of one item: never throws. */
async function processItem(raw: unknown, ctx: Ctx): Promise<Outcome> {
  const item = isObj(raw) ? raw : {}
  const key = typeof item.key === 'string' && KEY_RE.test(item.key) ? item.key : ''
  const kind = typeof item.kind === 'string' ? item.kind : ''
  if (!key) return failed(String(item.key ?? '').slice(0, 80), kind, 'invalid_item', 'key : 1 à 80 caractères [A-Za-z0-9._:-] attendus', false)
  if (!(KINDS as readonly string[]).includes(kind)) return failed(key, kind, 'unknown_kind', `kind inconnu : ${kind.slice(0, 40)}`, false)
  if (!isObj(item.doc)) return failed(key, kind, 'invalid_item', 'doc : objet attendu', false)
  try {
    const res = await APPLY[kind as Kind](item.doc, ctx)
    return { key, kind, ...res }
  } catch (err) {
    if (err instanceof ItemError) return failed(key, kind, err.code, err.message, err.retryable, err.extra)
    const e = err as { name?: string; message?: string }
    if (e?.name === 'ValidationError' || e?.name === 'CastError') {
      return failed(key, kind, 'invalid_item', String(e.message ?? 'invalide').slice(0, 200), false)
    }
    return failed(key, kind, 'server_error', 'Erreur serveur : réessayez', true)
  }
}

const MAX_RECHECKS = 20

/** Processes a validated batch in order, one item after the other: a recette must be able to follow its orders. */
export async function processBatch(batch: unknown[], device: TillDeviceAuth): Promise<Outcome[]> {
  const ctx: Ctx = { device, touched: new Set(), menuCount: 0 }
  const results: Outcome[] = []
  for (const raw of batch) results.push(await processItem(raw, ctx))
  // Orders (or their cancellation, or a payout) that reached a closed recette
  // after its Z refresh the server's check of it, so the check always reads the
  // latest state. The frozen totals are never touched.
  let n = 0
  for (const id of ctx.touched) {
    if (n++ >= MAX_RECHECKS) break
    if (HEX24.test(id)) await storeCheck(id, device._id).catch(() => {})
  }
  return results
}
