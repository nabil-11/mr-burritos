import { ORDER_SOURCES } from '@/lib/orderSource'
import { MOVEMENT_KINDS, type MovementKind } from '@/lib/movementKinds'
import { PAYOUT_METHODS, type PayoutMethod } from '@/lib/platformSettlement'
import nextConfig from '../../next.config'

/**
 * Lecture stricte de ce que la caisse pousse. Rien ici ne touche la base : une
 * fonction prend un `doc` inconnu et rend une copie propre, ou lève un
 * `ItemError` — le refus de CET élément, pas du lot entier.
 *
 * Règles communes : un id est 24 caractères hexadécimaux minuscules, un
 * montant est un nombre fini borné (jamais une chaîne), une date est une
 * chaîne ISO raisonnable, un texte est coupé à sa longueur maximale. Un champ
 * inconnu est ignoré, jamais recopié.
 */

export class ItemError extends Error {
  code: string
  /** True when sending the same item again later can succeed (a missing parent, a clash with a server-side open recette). */
  retryable: boolean
  /** Extra fields carried into the item's outcome (e.g. the server's updatedAt on a stale menu change). */
  extra: Record<string, unknown>
  constructor(code: string, message: string, retryable = false, extra: Record<string, unknown> = {}) {
    super(message)
    this.code = code
    this.retryable = retryable
    this.extra = extra
  }
}

const bad = (message: string) => new ItemError('invalid_item', message)

export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

export const HEX24 = /^[a-f0-9]{24}$/
export const KEY_RE = /^[A-Za-z0-9._:-]{1,80}$/
export const ORDER_NUMBER_RE = /^MB-(\d{4})(\d{2})(\d{2})-(\d{4,6})$/

const MIN_DATE = Date.UTC(2020, 0, 1)
/** A clock a day and a half ahead is a skewed till, not a time traveller. */
const FUTURE_SLACK_MS = 36 * 3600_000

export function hex(v: unknown, what: string): string {
  if (typeof v !== 'string' || !HEX24.test(v)) throw bad(`${what} : identifiant invalide`)
  return v
}
export const hexOrNull = (v: unknown, what: string): string | null => (v === null || v === undefined ? null : hex(v, what))

export function text(v: unknown, max: number, what: string, opts: { required?: boolean } = {}): string {
  if (v === null || v === undefined) {
    if (opts.required) throw bad(`${what} requis`)
    return ''
  }
  if (typeof v !== 'string') throw bad(`${what} : texte attendu`)
  const t = v.trim().slice(0, max)
  if (opts.required && !t) throw bad(`${what} requis`)
  return t
}

export function num(v: unknown, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(`${what} : nombre entre ${min} et ${max} attendu`)
  return v
}
export const numOpt = (v: unknown, what: string, min: number, max: number): number | undefined =>
  v === undefined || v === null ? undefined : num(v, what, min, max)

export function int(v: unknown, what: string, min: number, max: number): number {
  const n = num(v, what, min, max)
  if (!Number.isInteger(n)) throw bad(`${what} : entier attendu`)
  return n
}

export function date(v: unknown, what: string): Date {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  if (!Number.isFinite(t) || t < MIN_DATE || t > Date.now() + FUTURE_SLACK_MS) throw bad(`${what} : date ISO raisonnable attendue`)
  return new Date(t)
}
export const dateOpt = (v: unknown, what: string): Date | null => (v === undefined || v === null ? null : date(v, what))

export const bool = (v: unknown): boolean => v === true

/** The name a till declares for who did it, bounded. */
export function nameOf(v: unknown): string {
  const raw = isObj(v) ? v.name : v
  return typeof raw === 'string' ? raw.trim().slice(0, 80) : ''
}

const loc = (v: unknown, what: string): { fr: string; ar: string } => {
  if (!isObj(v)) throw bad(`${what} : nom { fr, ar } attendu`)
  const fr = text(v.fr, 120, `${what} (fr)`, { required: true })
  const ar = text(v.ar, 120, `${what} (ar)`) || fr
  return { fr, ar }
}
const locOpt = (v: unknown, what: string) => {
  if (!isObj(v)) return { fr: '', ar: '' }
  return { fr: text(v.fr, 120, what), ar: text(v.ar, 120, what) }
}

// ── order ───────────────────────────────────────────────────────────────────

export const ORDER_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'] as const

export function parseOrder(doc: Obj) {
  const _id = hex(doc._id, '_id')
  const orderNumber = text(doc.orderNumber, 40, 'orderNumber', { required: true })
  if (!ORDER_NUMBER_RE.test(orderNumber)) throw bad('orderNumber : format MB-AAAAMMJJ-NNNN attendu')
  const type = doc.type === 'delivery' ? 'delivery' : doc.type === 'pickup' ? 'pickup' : null
  if (!type) throw bad("type : 'delivery' ou 'pickup' attendu")
  const status = String(doc.status ?? 'pending')
  if (!(ORDER_STATUSES as readonly string[]).includes(status)) throw bad('status invalide')
  const source = doc.source === undefined || doc.source === null ? 'counter' : String(doc.source)
  if (!(ORDER_SOURCES as readonly string[]).includes(source)) throw bad('source invalide')

  // 0 to 100 lines: a platform statement (the day's Glovo total keyed in at the till) has none,
  // and neither do a few historical counter sales; all of them are real sales that the
  // caisse's recette totals include, so refusing them would only leave a gap in the check.
  const rawItems = doc.items === undefined || doc.items === null ? [] : doc.items
  if (!Array.isArray(rawItems) || rawItems.length > 100) throw bad('items : 100 lignes au plus')
  const items = rawItems.map((raw, i) => {
    if (!isObj(raw)) throw bad(`items[${i}] illisible`)
    const supplements = Array.isArray(raw.supplements) ? raw.supplements : []
    if (supplements.length > 60) throw bad(`items[${i}] : trop de suppléments`)
    return {
      product: hex(raw.product ?? raw.productId, `items[${i}].product`),
      productName: locOpt(raw.productName, `items[${i}].productName`),
      quantity: int(raw.quantity, `items[${i}].quantity`, 1, 999),
      unitPrice: num(raw.unitPrice, `items[${i}].unitPrice`, 0, 10000),
      supplements: supplements.map((s, j) => {
        if (!isObj(s)) throw bad(`items[${i}].supplements[${j}] illisible`)
        const id = hexOrNull(s.supplement ?? s._id, `items[${i}].supplements[${j}]`)
        return { ...(id ? { supplement: id } : {}), name: locOpt(s.name, 'supplement.name'), price: num(s.price ?? 0, 'supplement.price', 0, 10000) }
      }),
      notes: text(raw.notes, 300, 'notes'),
    }
  })

  const customerIn = isObj(doc.customer) ? doc.customer : {}
  // The caisse blanks customer details after 30 days (null): the server's model
  // wants a name and a phone, so a stand-in is stored — and since this only ever
  // runs for an order the server does not hold yet, no real detail is replaced.
  const anonymised = customerIn.name === null || customerIn.phone === null
  const lat = numOpt(customerIn.latitude, 'latitude', -90, 90)
  const lng = numOpt(customerIn.longitude, 'longitude', -180, 180)
  const customer = {
    name: text(customerIn.name, 80, 'customer.name') || (anonymised ? 'Client anonymisé' : 'Comptoir'),
    phone: text(customerIn.phone, 30, 'customer.phone') || '—',
    // The email is never stored for a till order (the caisse drops it itself; the server does not keep it either).
    email: '',
    address: text(customerIn.address, 300, 'customer.address'),
    ...(lat !== undefined && lng !== undefined ? { latitude: lat, longitude: lng } : {}),
  }

  const discountIn = isObj(doc.discount) ? doc.discount : {}
  const surchargeIn = isObj(doc.surcharge) ? doc.surcharge : {}
  const promoIn = isObj(doc.promo) ? doc.promo : {}
  const correctionIn = isObj(doc.correction) ? doc.correction : {}
  const dcIn = isObj(doc.deliveryCompany) ? doc.deliveryCompany : {}
  const dcName = text(dcIn.name, 60, 'deliveryCompany.name')
  const paid = dcName ? dcIn.paid === true : false
  const deliveryCompany = {
    companyId: hexOrNull(dcIn.companyId, 'deliveryCompany.companyId'),
    name: dcName,
    commission: dcName ? num(dcIn.commission ?? 0, 'deliveryCompany.commission', 0, 100) : 0,
    paid,
    paidAt: paid ? dateOpt(dcIn.paidAt, 'deliveryCompany.paidAt') : null,
    paidBy: paid ? text(dcIn.paidBy, 80, 'deliveryCompany.paidBy') : '',
    payout: paid ? hexOrNull(dcIn.payout, 'deliveryCompany.payout') : null,
    payoutRef: paid ? text(dcIn.payoutRef, 120, 'deliveryCompany.payoutRef') : '',
  }

  let payment: { method?: string; received?: number; change?: number } | undefined
  if (isObj(doc.payment) && doc.payment.method !== undefined && doc.payment.method !== null) {
    const method = String(doc.payment.method)
    if (!['cash', 'card', 'other'].includes(method)) throw bad('payment.method invalide')
    payment = {
      method,
      ...(numOpt(doc.payment.received, 'payment.received', 0, 1e6) !== undefined ? { received: doc.payment.received as number } : {}),
      ...(numOpt(doc.payment.change, 'payment.change', 0, 1e6) !== undefined ? { change: doc.payment.change as number } : {}),
    }
  }

  const createdAt = date(doc.createdAt, 'createdAt')
  const createdBy = isObj(doc.createdBy) ? nameOf(doc.createdBy) : ''
  const fields = {
    _id,
    customer,
    items,
    subtotal: num(doc.subtotal, 'subtotal', 0, 1e6),
    discount: { label: text(discountIn.label, 80, 'discount.label'), rate: num(discountIn.rate ?? 0, 'discount.rate', 0, 100), amount: num(discountIn.amount ?? 0, 'discount.amount', 0, 1e6) },
    promo: { code: text(promoIn.code, 40, 'promo.code'), amount: num(promoIn.amount ?? 0, 'promo.amount', 0, 1e6) },
    surcharge: { label: text(surchargeIn.label, 80, 'surcharge.label'), amount: num(surchargeIn.amount ?? 0, 'surcharge.amount', 0, 1e6) },
    total: num(doc.total, 'total', 0, 1e6),
    type,
    source,
    status,
    deliveryCompany,
    deliveryFee: num(doc.deliveryFee ?? 0, 'deliveryFee', 0, 10),
    deliveryZone: text(doc.deliveryZone, 80, 'deliveryZone'),
    feeInTotal: bool(doc.feeInTotal),
    ref: text(doc.ref, 40, 'ref'),
    correction: { amount: num(correctionIn.amount ?? 0, 'correction.amount', -1e6, 1e6), label: text(correctionIn.label, 120, 'correction.label') },
    reference: text(doc.reference, 80, 'reference'),
    notes: text(doc.notes, 500, 'notes'),
    confirmedAt: dateOpt(doc.confirmedAt, 'confirmedAt') ?? undefined,
    readyAt: dateOpt(doc.readyAt, 'readyAt') ?? undefined,
    deliveredAt: dateOpt(doc.deliveredAt, 'deliveredAt') ?? undefined,
    cancelledAt: dateOpt(doc.cancelledAt, 'cancelledAt') ?? undefined,
    autoSettled: bool(doc.autoSettled),
    preparationDuration: doc.preparationDuration === undefined || doc.preparationDuration === null ? 30 : int(doc.preparationDuration, 'preparationDuration', 1, 600),
    autoReady: bool(doc.autoReady),
    ...(payment ? { payment } : {}),
    recette: hexOrNull(doc.recette, 'recette'),
    createdAt,
  }
  return { fields, orderNumber, createdBy, clientKey: typeof doc.clientKey === 'string' ? doc.clientKey.slice(0, 80) : '' }
}

// ── recette ─────────────────────────────────────────────────────────────────

export interface ParsedMovement {
  _id: string
  kind: MovementKind
  label: string
  amount: number
  note: string
  employee: { id: string; name: string; reason: 'avance' | 'salaire' } | null
  createdAt: Date
  createdBy: { name: string }
  cancelledAt: Date | null
  cancelledBy?: { name: string }
  cancelReason?: string
}

export function parseMovement(raw: unknown, where = 'movement'): ParsedMovement {
  if (!isObj(raw)) throw bad(`${where} illisible`)
  const kind = String(raw.kind)
  if (!(MOVEMENT_KINDS as readonly string[]).includes(kind)) throw bad(`${where}.kind : achat, depense, apport ou retrait attendu`)
  let employee: ParsedMovement['employee'] = null
  if (isObj(raw.employee)) {
    employee = {
      id: hex(raw.employee.id, `${where}.employee.id`),
      name: text(raw.employee.name, 80, `${where}.employee.name`, { required: true }),
      reason: raw.employee.reason === 'salaire' ? 'salaire' : 'avance',
    }
  }
  const cancelledAt = dateOpt(raw.cancelledAt, `${where}.cancelledAt`)
  return {
    _id: hex(raw._id, `${where}._id`),
    kind: kind as MovementKind,
    label: text(raw.label, 80, `${where}.label`, { required: true }),
    amount: num(raw.amount, `${where}.amount`, 0.01, 100_000),
    note: text(raw.note, 200, `${where}.note`),
    employee,
    createdAt: date(raw.createdAt, `${where}.createdAt`),
    createdBy: { name: nameOf(raw.createdBy) },
    cancelledAt,
    ...(cancelledAt ? { cancelledBy: { name: nameOf(raw.cancelledBy) }, cancelReason: text(raw.cancelReason, 300, `${where}.cancelReason`) } : {}),
  }
}

const TOTAL_NUMBERS = [
  'orders', 'cancelled', 'inProgress', 'revenue', 'net', 'discounts', 'surcharges', 'deliveryFees', 'commission',
  'cashSales', 'cardSales', 'achats', 'depenses', 'apports', 'retraits', 'platformDue', 'platformPaid', 'platformCash',
  'unsettled', 'collected', 'receivable', 'solde', 'cashExpected',
] as const
const TOTAL_REQUIRED = ['orders', 'cancelled', 'revenue', 'net', 'cashExpected'] as const
export const TOTAL_KEYS: readonly string[] = TOTAL_NUMBERS

/** The frozen totals as the caisse computed them, restricted to the keys the server model holds; nothing is rounded or recomputed. */
export function parseTotals(raw: unknown): Obj {
  if (!isObj(raw)) throw bad('totals : objet attendu pour une recette clôturée')
  const out: Obj = {}
  for (const key of TOTAL_NUMBERS) {
    if (raw[key] === undefined || raw[key] === null) {
      if ((TOTAL_REQUIRED as readonly string[]).includes(key)) throw bad(`totals.${key} requis`)
      continue
    }
    out[key] = num(raw[key], `totals.${key}`, -1e9, 1e9)
  }
  if (Array.isArray(raw.byCompany)) {
    if (raw.byCompany.length > 50) throw bad('totals.byCompany : trop de lignes')
    out.byCompany = raw.byCompany.map((c, i) => {
      if (!isObj(c)) throw bad(`totals.byCompany[${i}] illisible`)
      const line: Obj = { name: text(c.name, 60, 'byCompany.name', { required: true }) }
      for (const k of ['count', 'revenue', 'commission', 'net', 'cash', 'due', 'settled']) line[k] = num(c[k] ?? 0, `byCompany.${k}`, -1e9, 1e9)
      line.rate = c.rate === null || c.rate === undefined ? null : num(c.rate, 'byCompany.rate', 0, 100)
      return line
    })
  }
  const buckets = (v: unknown, keys: string[], what: string) => {
    const bucketsOut: Obj = {}
    if (!isObj(v)) return bucketsOut
    for (const k of keys) {
      const b = v[k]
      if (isObj(b)) bucketsOut[k] = { count: num(b.count ?? 0, `${what}.${k}.count`, 0, 1e9), revenue: num(b.revenue ?? 0, `${what}.${k}.revenue`, -1e9, 1e9) }
    }
    return bucketsOut
  }
  out.byType = buckets(raw.byType, ['delivery', 'pickup'], 'byType')
  out.bySource = buckets(raw.bySource, ['website', 'counter', 'kiosk', 'unknown'], 'bySource')
  return out
}

export function parseRecette(doc: Obj) {
  const _id = hex(doc._id, '_id')
  const number = text(doc.number, 40, 'number', { required: true })
  if (!/^R-\d{8}-\d{2,4}$/.test(number)) throw bad('number : format R-AAAAMMJJ-NN attendu')
  const status = doc.status === 'closed' ? 'closed' : doc.status === 'open' ? 'open' : null
  if (!status) throw bad("status : 'open' ou 'closed' attendu")
  const openedAt = date(doc.openedAt, 'openedAt')
  const rawMoves = doc.mouvements === undefined || doc.mouvements === null ? [] : doc.mouvements
  if (!Array.isArray(rawMoves) || rawMoves.length > 500) throw bad('mouvements : 500 lignes au plus')
  const mouvements = rawMoves.map((m, i) => parseMovement(m, `mouvements[${i}]`))
  if (new Set(mouvements.map((m) => m._id)).size !== mouvements.length) throw bad('mouvements : identifiants en double')
  const fields = {
    _id,
    number,
    status,
    openedAt,
    openedBy: { name: nameOf(doc.openedBy) },
    openingFloat: num(doc.openingFloat ?? 0, 'openingFloat', 0, 1e6),
    notes: text(doc.notes, 300, 'notes'),
  } as { _id: string; number: string; status: 'open' | 'closed'; openedAt: Date; openedBy: { name: string }; openingFloat: number; notes: string }
  const closed =
    status === 'closed'
      ? (() => {
          const closedAt = date(doc.closedAt, 'closedAt')
          if (closedAt.getTime() < openedAt.getTime()) throw bad('closedAt avant openedAt')
          return {
            closedAt,
            closedBy: { name: nameOf(doc.closedBy) },
            closingCash: doc.closingCash === null || doc.closingCash === undefined ? null : num(doc.closingCash, 'closingCash', 0, 1e6),
            totals: parseTotals(doc.totals),
          }
        })()
      : null
  return { fields, mouvements, closed }
}

// ── events, payouts ─────────────────────────────────────────────────────────

export const EVENT_KINDS = ['prepare', 'ready', 'delivered', 'cancel'] as const
export type EventKind = (typeof EVENT_KINDS)[number]

export function parseEvent(doc: Obj) {
  const kind = String(doc.kind)
  if (!(EVENT_KINDS as readonly string[]).includes(kind)) throw bad('kind : prepare, ready, delivered ou cancel attendu')
  const reason = text(doc.reason, 200, 'reason')
  if (kind === 'cancel' && !reason) throw bad('reason : motif obligatoire pour une annulation')
  return {
    orderId: hex(doc.orderId, 'orderId'),
    kind: kind as EventKind,
    at: date(doc.at, 'at'),
    by: nameOf(doc.by ?? doc.byName),
    reason,
    preparationDuration: doc.preparationDuration === undefined || doc.preparationDuration === null ? 30 : int(doc.preparationDuration, 'preparationDuration', 1, 180),
  }
}

export const PAYOUT_KINDS = ['payout', 'pointage', 'reversal'] as const

export function parsePayout(doc: Obj) {
  const kind = String(doc.kind)
  if (!(PAYOUT_KINDS as readonly string[]).includes(kind)) throw bad('kind : payout, pointage ou reversal attendu')
  const company = isObj(doc.company) ? doc.company : {}
  const orderIds = doc.orderIds === undefined || doc.orderIds === null ? [] : doc.orderIds
  if (!Array.isArray(orderIds) || orderIds.length > 1000) throw bad('orderIds : 1000 identifiants au plus')
  const ids = [...new Set(orderIds.map((v, i) => hex(v, `orderIds[${i}]`)))]
  const method = PAYOUT_METHODS.includes(doc.method as PayoutMethod) ? (doc.method as PayoutMethod) : 'transfer'
  const base = {
    _id: hex(doc._id, '_id'),
    kind: kind as (typeof PAYOUT_KINDS)[number],
    company: { companyId: hexOrNull(company.companyId, 'company.companyId'), name: text(company.name, 60, 'company.name', { required: true }) },
    orderIds: ids,
    createdAt: date(doc.createdAt, 'createdAt'),
    recordedBy: text(doc.recordedBy, 80, 'recordedBy'),
    reference: text(doc.reference, 80, 'reference'),
    note: text(doc.note, 300, 'note'),
    method,
  }
  if (kind === 'reversal') return { ...base, reverses: hex(doc.reverses, 'reverses') }
  if (!ids.length) throw bad('orderIds : au moins une commande attendue')
  if (kind === 'pointage') return { ...base, reverses: null }
  return {
    ...base,
    reverses: null,
    amount: num(doc.amount, 'amount', 0, 1e7),
    expected: num(doc.expected, 'expected', 0, 1e7),
    gap: num(doc.gap, 'gap', -1e7, 1e7),
    orderCount: int(doc.orderCount ?? ids.length, 'orderCount', 0, 100000),
    from: dateOpt(doc.from, 'from'),
    to: dateOpt(doc.to, 'to'),
  }
}

// ── menu ────────────────────────────────────────────────────────────────────

export const MENU_ENTITIES = ['category', 'product', 'supplement'] as const
export type MenuEntity = (typeof MENU_ENTITIES)[number]
export const MENU_OPS = ['create', 'update', 'hide', 'delete'] as const
export const SUPPLEMENT_TYPES = ['sauce', 'size', 'viande', 'extra']
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Only an https address on a host the site itself is configured to display
 * (images.remotePatterns of next.config) is kept: the caisse's own caisse-photo: files mean
 * nothing to a server, and an arbitrary host would be a tracking pixel in the site.
 */
const IMAGE_HOSTS = new Set(
  (nextConfig.images?.remotePatterns ?? [])
    .filter((p) => (p.protocol ?? 'https') === 'https' && !p.hostname.includes('*'))
    .map((p) => p.hostname.toLowerCase())
)
export const imageOf = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > 2000) return undefined
  let url: URL
  try {
    url = new URL(v.trim())
  } catch {
    return undefined
  }
  return url.protocol === 'https:' && !url.username && !url.password && IMAGE_HOSTS.has(url.hostname.toLowerCase()) ? url.toString() : undefined
}

/** The fields a menu change may carry, validated; absent keys stay absent so an update names only what it changes. */
export function menuFields(entity: MenuEntity, raw: unknown, creating: boolean): Obj {
  const f = isObj(raw) ? raw : {}
  const out: Obj = {}
  if (f.name !== undefined || creating) out.name = loc(f.name, 'name')
  if (f.isActive !== undefined) out.isActive = f.isActive === true
  const image = imageOf(f.image)
  if (image !== undefined) out.image = image
  if (entity === 'category') {
    if (f.order !== undefined) out.order = int(f.order, 'order', 0, 100000)
    if (creating) {
      const slug = text(f.slug, 60, 'slug', { required: true }).toLowerCase()
      if (!SLUG_RE.test(slug)) throw bad('slug invalide')
      out.slug = slug
    }
  } else if (entity === 'product') {
    if (f.price !== undefined || creating) out.price = num(f.price, 'price', 0, 10000)
    if (f.compareAtPrice !== undefined) out.compareAtPrice = f.compareAtPrice === null ? null : num(f.compareAtPrice, 'compareAtPrice', 0, 10000)
    if (f.description !== undefined) out.description = locOpt(f.description, 'description')
    if (f.category !== undefined || creating) out.category = hex(f.category, 'category')
    if (f.supplements !== undefined) {
      if (!Array.isArray(f.supplements) || f.supplements.length > 200) throw bad('supplements : liste attendue')
      out.supplements = [...new Set(f.supplements.map((s, i) => hex(s, `supplements[${i}]`)))]
    }
    for (const k of ['isAvailable', 'isBase']) if (f[k] !== undefined) out[k] = f[k] === true
  } else {
    if (f.price !== undefined || creating) out.price = num(f.price, 'price', 0, 10000)
    if (f.type !== undefined) {
      if (!SUPPLEMENT_TYPES.includes(String(f.type))) throw bad('type invalide')
      out.type = String(f.type)
    }
    if (f.meatCount !== undefined) out.meatCount = int(f.meatCount, 'meatCount', 1, 20)
    const layer = imageOf(f.layerImage)
    if (layer !== undefined) out.layerImage = layer
  }
  return out
}

export function parseMenuChange(doc: Obj) {
  const id = typeof doc.id === 'string' && KEY_RE.test(doc.id) ? doc.id : null
  if (!id) throw bad('id : identifiant de changement invalide')
  const entity = String(doc.entity)
  if (!(MENU_ENTITIES as readonly string[]).includes(entity)) throw bad('entity : category, product ou supplement attendu')
  const op = String(doc.op)
  if (!(MENU_OPS as readonly string[]).includes(op)) throw bad('op : create, update, hide ou delete attendu')
  const at = date(doc.at, 'at')
  if (at.getTime() > Date.now() + 5 * 60_000) throw bad('at : plus de 5 minutes dans le futur')
  const entityId = hex(doc.entityId, 'entityId')
  const e = entity as MenuEntity
  // The server's updatedAt the caisse last saw for this item (null: it never saw it, i.e. it created it).
  let baseUpdatedAt: Date | null = null
  if (op !== 'create') {
    if (!('baseUpdatedAt' in doc)) throw bad('baseUpdatedAt : requis (ISO, ou null pour un élément créé à la caisse)')
    if (doc.baseUpdatedAt !== null) {
      const t = typeof doc.baseUpdatedAt === 'string' ? Date.parse(doc.baseUpdatedAt) : NaN
      if (!Number.isFinite(t)) throw bad('baseUpdatedAt : date ISO ou null attendu')
      baseUpdatedAt = new Date(t)
    }
  }
  const fields = op === 'create' ? menuFields(e, doc.fields, true) : op === 'update' ? menuFields(e, doc.fields, false) : {}
  if (op === 'update' && Object.keys(fields).length === 0) throw bad('fields : rien à modifier')
  return { id, entity: e, op: op as (typeof MENU_OPS)[number], at, entityId, fields, by: nameOf(doc.by), baseUpdatedAt }
}
