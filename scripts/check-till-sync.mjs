/**
 * Mr. Burritos — vérification du serveur de synchro de la caisse (/api/till/*)
 *
 * Lance avec : npm run check:till-sync
 *
 * Ce script parle HTTP à un serveur LOCAL et écrit dans une base LOCALE, rien
 * d'autre. Il ne lit jamais .env et refuse tout autre hôte ou port. Avant de
 * le lancer :
 *
 *   1. un mongod local sur le port 27099 ;
 *   2. le serveur, construit et lancé sur le port 3099 (jamais 3000), avec cette base :
 *        MONGO_URL=mongodb://127.0.0.1:27099/mrb_till_sync_check
 *        JWT_SECRET=till-sync-check-secret
 *        FIREBASE_SERVICE_ACCOUNT_JSON=
 *        npx next build && npx next start -p 3099
 *
 * Les documents de la base `mrb_till_sync_check` sont effacés à chaque lancement (les index restent). Le script échoue
 * (code 1) au premier écart.
 */

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

const BASE = 'http://127.0.0.1:3099'
const MONGO = 'mongodb://127.0.0.1:27099/mrb_till_sync_check'
const SECRET = 'till-sync-check-secret'

const hex = () => randomBytes(12).toString('hex')
const oid = (h) => new mongoose.Types.ObjectId(h)
const sha = (s) => createHash('sha256').update(s).digest('hex')
let passed = 0
const section = (name) => console.log(`ok  ${name}`)
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString()
const dayStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const dayDash = new Date().toISOString().slice(0, 10)
const num = (n) => `MB-${dayStamp}-${String(n).padStart(4, '0')}`

if (new URL(BASE).port === '3000') throw new Error('port 3000 interdit')

// ── base locale ─────────────────────────────────────────────────────────────
let conn
try {
  conn = await mongoose.createConnection(MONGO, { serverSelectionTimeoutMS: 3000 }).asPromise()
} catch {
  console.error('mongod local introuvable sur 127.0.0.1:27099 — voir l’en-tête du script.')
  process.exit(1)
}
const db = conn.db
const col = (name) => db.collection(name)
// Documents are wiped, indexes kept: the running server built its unique indexes once, at its first use.
for (const c of await db.listCollections().toArray()) await col(c.name).deleteMany({})
await col('orders').createIndex({ orderNumber: 1 }, { unique: true })
await col('recettes').createIndex({ number: 1 }, { unique: true })
await col('recettes').createIndex({ status: 1 }, { unique: true, partialFilterExpression: { status: 'open' } })
await col('categories').createIndex({ slug: 1 }, { unique: true })
await col('tillratelimits').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })

const mkUser = async (name, email, role, password, isActive = true) => {
  const _id = new mongoose.Types.ObjectId()
  await col('users').insertOne({ _id, name, email, role, isActive, password: await bcrypt.hash(password, 4), createdAt: new Date(), updatedAt: new Date() })
  return { id: String(_id), email, role, jwt: jwt.sign({ userId: String(_id), email, role }, SECRET, { expiresIn: '1h' }) }
}
const manager = await mkUser('Manager', 'manager@test.local', 'manager', 'manager-pass')
await mkUser('Admin', 'admin@test.local', 'admin', 'admin-pass')
const staff = await mkUser('Staff', 'staff@test.local', 'staff', 'staff-pass')
await mkUser('Gone', 'gone@test.local', 'manager', 'gone-pass', false)
const boss = await mkUser('Boss', 'boss@test.local', 'admin', 'boss-pass')
const rider = await mkUser('Rider', 'rider@test.local', 'delivery', 'rider-pass')

// ── http ────────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const usage = new Map()
/** A paired device may make 120 requests a minute: stay under it, except in the test that probes the limit. */
async function throttle(token) {
  if (!token || !token.startsWith('mbt_')) return
  const bucket = Math.floor(Date.now() / 60000)
  const u = usage.get(token)
  if (!u || u.bucket !== bucket) return void usage.set(token, { bucket, n: 1 })
  if (u.n >= 100) {
    await sleep((bucket + 1) * 60000 - Date.now() + 200)
    return void usage.set(token, { bucket: Math.floor(Date.now() / 60000), n: 1 })
  }
  u.n++
}
async function call(method, path, { token, body, raw, headers = {}, free } = {}) {
  if (!free) await throttle(token)
  const h = { ...headers }
  if (token) h.authorization = `Bearer ${token}`
  let payload
  if (raw !== undefined) payload = raw
  else if (body !== undefined) {
    h['content-type'] ??= 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(BASE + path, { method, headers: h, body: payload })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, headers: res.headers, text }
}
const pairBody = (over = {}) => ({ name: 'Caisse test', email: 'manager@test.local', password: 'manager-pass', ...over })
let keepLimits = false
const pair = async (over, headers) => {
  if (!keepLimits) await col('tillratelimits').deleteMany({ _id: { $regex: '^pair-(user|email):' } })
  return call('POST', '/api/till/devices/pair', { body: pairBody(over), headers })
}
const push = async (token, batch) => call('POST', '/api/till/push', { token, body: { batch } })
const one = async (token, kind, doc, key = `${kind}-${hex()}`) => {
  const r = await push(token, [{ kind, key, doc }])
  assert.equal(r.status, 200, `push ${kind}: ${r.text.slice(0, 300)}`)
  return r.json.results[0]
}

// Is the server really the one we think it is?
{
  const r = await call('GET', '/api/till/ping')
  assert.equal(r.status, 401, 'serveur de test inaccessible sur 3099 (ou route absente)')
}

// ── 1. appairage ────────────────────────────────────────────────────────────
let TOKEN
let DEVICE
let TOKEN_B
{
  assert.equal((await call('POST', '/api/till/devices/pair', { raw: 'pas du json', headers: { 'content-type': 'application/json' } })).status, 400)
  assert.equal((await call('POST', '/api/till/devices/pair', { raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await pair({ name: '' })).status, 400, 'nom requis')
  assert.equal((await pair({ password: undefined })).status, 400, 'mot de passe requis')

  const wrong = await pair({ password: 'mauvais' })
  assert.equal(wrong.status, 401)
  assert.equal(wrong.json.code, 'invalid_credentials')
  const unknown = await pair({ email: 'personne@test.local' })
  assert.equal(unknown.status, 401)
  assert.equal(unknown.json.code, wrong.json.code, 'même réponse pour e-mail inconnu et mauvais mot de passe')
  assert.equal(unknown.json.error, wrong.json.error)
  assert.equal((await pair({ email: 'gone@test.local', password: 'gone-pass' })).status, 401, 'compte désactivé')

  const st = await pair({ email: 'staff@test.local', password: 'staff-pass' })
  assert.equal(st.status, 403, 'le personnel ne peut pas appairer')
  assert.equal(st.json.code, 'forbidden')
  assert.ok(!st.text.includes('mbt_'), 'aucun jeton pour un compte staff')
  assert.equal(await col('tilldevices').countDocuments({}), 0, 'refusé : rien d’écrit')
  section('appairage : corps invalide, mauvais mot de passe, inconnu, désactivé, staff refusés')

  const ok = await pair({ allowMenu: true })
  assert.equal(ok.status, 201, ok.text)
  assert.deepEqual(ok.json.caps, { menu: true })
  assert.match(ok.json.token, /^mbt_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/)
  assert.ok(ok.json.token.startsWith(`mbt_${ok.json.deviceId}_`))
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  TOKEN = ok.json.token
  DEVICE = ok.json.deviceId
  const row = await col('tilldevices').findOne({ _id: oid(DEVICE) })
  assert.equal(row.tokenHash, sha(TOKEN), 'seul le sha256 est gardé')
  assert.ok(!JSON.stringify(row).includes(TOKEN.slice(29)), 'le secret n’est nulle part en base')
  assert.equal(row.name, 'Caisse test')
  assert.equal(row.pairedBy.email, 'manager@test.local')
  assert.equal(row.revokedAt, null)
  assert.equal(row.caps.menu, true)
  const ad = await pair({ email: 'ADMIN@test.local', password: 'admin-pass', name: 'Caisse admin' })
  assert.equal(ad.status, 201, 'un admin appaire aussi (e-mail insensible à la casse)')
  section('appairage : manager et admin reçoivent un jeton mbt_, no-store, sha256 seul en base')
}

// ── 2. le jeton de caisse ne vaut rien ailleurs, et inversement ─────────────
{
  assert.equal((await call('GET', '/api/manager/till-devices', { token: TOKEN })).status, 401, 'requireManager refuse le jeton de caisse')
  assert.equal((await call('GET', '/api/manager/alerts', { token: TOKEN })).status, 401)
  const payout = await call('POST', '/api/platform-payouts', { token: TOKEN, body: { company: 'Glovo' } })
  assert.equal(payout.status, 401, 'requireAuth refuse le jeton de caisse')
  assert.equal((await call('GET', '/api/auth/me', { token: TOKEN })).status, 401)
  assert.equal((await call('GET', '/api/till/ping', { token: manager.jwt })).status, 401, 'un JWT de session n’ouvre pas /api/till')
  assert.equal((await call('GET', '/api/till/ping', { token: `mbt_${DEVICE}_${'A'.repeat(43)}` })).status, 401, 'jeton falsifié')
  assert.equal((await call('GET', '/api/till/ping', { token: `mbt_${hex()}_${'A'.repeat(43)}` })).status, 401, 'appareil inconnu')
  assert.equal((await call('GET', '/api/till/ping', { headers: { cookie: `token=${TOKEN}` } })).status, 401, 'pas de cookie')
  section('jetons isolés : le jeton de caisse est invalide pour requireAuth/requireManager, un JWT l’est pour /api/till')
}

// ── 3. ping ─────────────────────────────────────────────────────────────────
{
  const r = await call('GET', '/api/till/ping', { token: TOKEN })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(r.json.deviceName, 'Caisse test')
  assert.equal(r.json.deviceId, DEVICE)
  assert.ok(Math.abs(Date.parse(r.json.serverTime) - Date.now()) < 5000)
  assert.equal(r.json.limits.maxItems, 200)
  assert.equal(r.json.limits.maxBodyBytes, 1048576)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const seen = await col('tilldevices').findOne({ _id: oid(DEVICE) })
  assert.ok(seen.lastSeenAt, 'lastSeenAt mis à jour')
  section('ping : ok, serverTime, deviceName, limites, no-store, lastSeenAt')
}

// ── 4. limites et validation du lot ─────────────────────────────────────────
{
  assert.equal((await call('POST', '/api/till/push', { body: { batch: [] } })).status, 401, 'sans jeton')
  assert.equal((await call('POST', '/api/till/push', { token: TOKEN, raw: '{}', headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await call('POST', '/api/till/push', { token: TOKEN, raw: '{pas json', headers: { 'content-type': 'application/json' } })).status, 400)
  assert.equal((await call('POST', '/api/till/push', { token: TOKEN, raw: '[]', headers: { 'content-type': 'application/json' } })).status, 400)
  assert.equal((await push(TOKEN, [])).status, 400, 'lot vide')
  assert.equal((await call('POST', '/api/till/push', { token: TOKEN, body: { batch: 'x' } })).status, 400)

  const exactly200 = Array.from({ length: 200 }, (_, i) => ({ kind: 'nope', key: `k${i}`, doc: {} }))
  const r200 = await push(TOKEN, exactly200)
  assert.equal(r200.status, 200, '200 éléments : accepté')
  assert.equal(r200.json.results.length, 200)
  const r201 = await push(TOKEN, [...exactly200, { kind: 'nope', key: 'k200', doc: {} }])
  assert.equal(r201.status, 413)
  assert.equal(r201.json.code, 'batch_too_large')

  const big = await call('POST', '/api/till/push', { token: TOKEN, body: { batch: [{ kind: 'order', key: 'big', doc: { pad: 'a'.repeat(1_200_000) } }] } })
  assert.equal(big.status, 413)
  assert.equal(big.json.code, 'payload_too_large')
  // Without a Content-Length (chunked), the cap is still enforced while reading.
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"batch":[{"kind":"order","key":"s","doc":{"pad":"'))
      c.enqueue(new TextEncoder().encode('a'.repeat(1_200_000)))
      c.enqueue(new TextEncoder().encode('"}}]}'))
      c.close()
    },
  })
  const chunked = await fetch(BASE + '/api/till/push', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: stream, duplex: 'half' })
  assert.equal(chunked.status, 413, 'corps en morceaux : coupé à la lecture')

  const mixed = await push(TOKEN, [
    { kind: 'bogus', key: 'a1', doc: {} },
    { kind: 'order', key: 'bad key!', doc: {} },
    { kind: 'order', key: 'a3', doc: 'pas un objet' },
    { kind: 'order', key: 'a4', doc: { _id: 'pas-un-id' } },
    { kind: 'order', key: 'a5', doc: { _id: 'A'.repeat(24) } },
  ])
  assert.equal(mixed.status, 200, 'un élément invalide ne fait pas tomber le lot')
  assert.deepEqual(mixed.json.results.map((r) => r.status), ['rejected', 'rejected', 'rejected', 'rejected', 'rejected'])
  assert.equal(mixed.json.results[0].reason, 'unknown_kind')
  assert.equal(mixed.json.results[1].reason, 'invalid_item')
  assert.equal(mixed.json.results[3].reason, 'invalid_item')
  assert.equal(mixed.json.results[4].reason, 'invalid_item', 'id en majuscules refusé')
  assert.equal(mixed.json.results[3].retryable, false)
  assert.equal(await col('orders').countDocuments({}), 0)
  section('limites : 200 ok, 201 → 413, > 1 Mo → 413 (aussi en morceaux), types, ids, issue par élément')
}

// ── helpers de documents ────────────────────────────────────────────────────
let seqCounter = 0
const mkOrder = (over = {}) => {
  const total = over.total ?? 10
  return {
    _id: hex(),
    orderNumber: num(5000 + ++seqCounter),
    type: 'pickup',
    status: 'delivered',
    source: 'counter',
    items: [{ product: hex(), productName: { fr: 'Tacos', ar: 'Tacos' }, quantity: 1, unitPrice: total, supplements: [], notes: '' }],
    subtotal: total,
    discount: { label: '', rate: 0, amount: 0 },
    surcharge: { label: '', amount: 0 },
    total,
    deliveryFee: 0,
    payment: { method: 'cash', received: total, change: 0 },
    customer: { name: 'Comptoir', phone: '—' },
    recette: null,
    createdAt: iso(-60_000),
    createdBy: { name: 'Sami' },
    ...over,
  }
}

// ── 5. commandes : création, rejeu, insert-if-missing, numéros ──────────────
{
  const fixedAt = new Date(Date.now() - 3_600_000).toISOString()
  const o = mkOrder({ orderNumber: num(101), total: 12.5, createdAt: fixedAt })
  const r1 = await one(TOKEN, 'order', o)
  assert.equal(r1.status, 'created')
  assert.equal(r1.id, o._id)
  assert.equal(r1.serverNumber, num(101), 'le numéro de la caisse est gardé')
  assert.equal(r1.localNumber, undefined)
  const saved = await col('orders').findOne({ _id: oid(o._id) })
  assert.equal(saved.orderNumber, num(101))
  assert.equal(saved.total, 12.5)
  assert.equal(saved.createdAt.toISOString(), fixedAt, 'createdAt de la caisse conservé')
  assert.equal(saved.source, 'counter')
  assert.equal(String(saved.author.deviceId), DEVICE)
  assert.equal(saved.author.kind, 'till')
  assert.equal(saved.author.by, 'Sami')
  assert.equal(saved.payment.method, 'cash')
  const seq = await col('sequences').findOne({ _id: `order-${dayDash}` })
  assert.equal(seq?.seq, 101, 'le compteur du serveur est relevé au numéro de la caisse')
  assert.equal(saved.tillEvents, undefined)

  const r2 = await one(TOKEN, 'order', o)
  assert.equal(r2.status, 'exists', 'même commande, même lot : rien de plus')
  assert.equal(await col('orders').countDocuments({ _id: oid(o._id) }), 1)
  const batchTwice = [{ kind: 'order', key: 'dup-1', doc: mkOrder({ orderNumber: num(102) }) }]
  assert.equal((await push(TOKEN, batchTwice)).json.results[0].status, 'created')
  assert.equal((await push(TOKEN, batchTwice)).json.results[0].status, 'exists', 'le même lot deux fois')
  assert.equal((await push(TOKEN, [batchTwice[0], batchTwice[0]])).json.counts.exists, 2)
  section('commandes : créée telle quelle (numéro, createdAt, auteur), rejouée = exists, compteur relevé')

  // History imported from the server: same _id, caisse copy has its customer blanked.
  const hid = hex()
  await col('orders').insertOne({
    _id: oid(hid), orderNumber: num(7), customer: { name: 'Vrai Client', phone: '+21655123456', email: 'c@x.tn', address: '12 rue des Fleurs' },
    items: [], subtotal: 20, total: 20, type: 'pickup', source: 'website', status: 'delivered', notes: 'sans oignon',
    createdAt: new Date('2026-09-01T12:00:00Z'), updatedAt: new Date('2026-09-01T12:00:00Z'),
  })
  const blanked = mkOrder({ _id: hid, orderNumber: num(7), total: 19, customer: { name: null, phone: null, address: null }, notes: null, createdAt: '2026-09-01T12:00:00.000Z' })
  const r3 = await one(TOKEN, 'order', blanked)
  assert.equal(r3.status, 'exists')
  const kept = await col('orders').findOne({ _id: oid(hid) })
  assert.equal(kept.customer.name, 'Vrai Client', 'le serveur garde ses coordonnées clients')
  assert.equal(kept.customer.phone, '+21655123456')
  assert.equal(kept.customer.address, '12 rue des Fleurs')
  assert.equal(kept.notes, 'sans oignon')
  assert.equal(kept.total, 20, 'jamais écrasé par la copie de la caisse')
  assert.equal(kept.author, undefined)
  section('insert-if-missing : une commande que le serveur a déjà (même _id) n’est jamais réécrite')

  // A brand-new order whose customer details were blanked (older than 30 days): stand-ins, no crash.
  const anon = mkOrder({ orderNumber: num(103), customer: { name: null, phone: null, address: null }, notes: null })
  assert.equal((await one(TOKEN, 'order', anon)).status, 'created')
  const anonRow = await col('orders').findOne({ _id: oid(anon._id) })
  assert.equal(anonRow.customer.name, 'Client anonymisé')
  assert.equal(anonRow.customer.phone, '—')

  // Number collision: the website was handed MB-…-0005 before the caisse's own 0005 arrived.
  const webId = hex()
  await col('orders').insertOne({
    _id: oid(webId), orderNumber: num(5), customer: { name: 'Web', phone: '1' }, items: [], subtotal: 9, total: 9,
    type: 'pickup', source: 'website', status: 'pending', createdAt: new Date(), updatedAt: new Date(),
  })
  // As if the server had issued 5 and nothing above: the fallback must climb past the clash.
  await col('sequences').updateOne({ _id: `order-${dayDash}` }, { $set: { seq: 5 } }, { upsert: true })
  const clash = mkOrder({ orderNumber: num(5), total: 7 })
  const rc = await one(TOKEN, 'order', clash)
  assert.equal(rc.status, 'created', 'la commande de la caisse n’est pas perdue')
  assert.notEqual(rc.serverNumber, num(5))
  assert.equal(rc.localNumber, num(5))
  assert.equal(rc.note, 'numero_du_serveur')
  const clashRow = await col('orders').findOne({ _id: oid(clash._id) })
  assert.equal(clashRow.orderNumber, rc.serverNumber)
  assert.equal(clashRow.localNumber, num(5))
  assert.match(clashRow.orderNumber, new RegExp(`^MB-${dayStamp}-\\d{4}$`), 'numéro du serveur du même jour')
  const webRow = await col('orders').findOne({ _id: oid(webId) })
  assert.equal(webRow.orderNumber, num(5), 'la commande du site garde son numéro')
  assert.equal((await one(TOKEN, 'order', clash)).status, 'exists')
  // And the server never hands the caisse's number out again.
  const after = await col('sequences').findOne({ _id: `order-${dayDash}` })
  assert.ok(after.seq >= 6, 'compteur au-dessus des deux numéros')
  // L3: a till order never keeps the customer's email.
  const withMail = mkOrder({ orderNumber: num(104), customer: { name: 'Sami', phone: '55123456', email: 'client@example.tn', address: 'Rue 1' } })
  assert.equal((await one(TOKEN, 'order', withMail)).status, 'created')
  assert.equal((await col('orders').findOne({ _id: oid(withMail._id) })).customer.email, '', 'email jamais gardé')

  section('numéros : collision avec un numéro du serveur → numéro du serveur + localNumber, jamais de doublon')

  // L2: the daily counter is raised only for a believable number; history keeps its number when free.
  const old = new Date(Date.now() - 10 * 86_400_000)
  old.setUTCHours(12, 0, 0, 0)
  const oldDay = old.toISOString().slice(0, 10)
  const oldNumber = `MB-${oldDay.replace(/-/g, '')}-0042`
  const oldOrder = mkOrder({ orderNumber: oldNumber, createdAt: old.toISOString() })
  const ro = await one(TOKEN, 'order', oldOrder)
  assert.equal(ro.status, 'created')
  assert.equal(ro.serverNumber, oldNumber, 'historique (avant l’appairage) : le numéro de la caisse est gardé')
  assert.equal(ro.localNumber, undefined)
  assert.equal((await col('orders').findOne({ _id: oid(oldOrder._id) })).orderNumber, oldNumber)
  assert.equal(await col('sequences').findOne({ _id: `order-${oldDay}` }), null, 'le compteur d’un jour ancien n’est pas touché')

  // A real collision on a history number falls back to localNumber.
  const oldNumber2 = `MB-${oldDay.replace(/-/g, '')}-0043`
  await col('orders').insertOne({ _id: oid(hex()), orderNumber: oldNumber2, customer: { name: 'X', phone: '1' }, items: [], subtotal: 1, total: 1, type: 'pickup', source: 'website', status: 'delivered', createdAt: old, updatedAt: old })
  const clashOld = mkOrder({ orderNumber: oldNumber2, createdAt: old.toISOString() })
  const rco = await one(TOKEN, 'order', clashOld)
  assert.equal(rco.status, 'created')
  assert.equal(rco.localNumber, oldNumber2, 'vraie collision : numéro du serveur + localNumber')
  assert.notEqual(rco.serverNumber, oldNumber2)

  // A history order of today with an absurd rank: number kept (it is free), counter NOT raised.
  await col('sequences').updateOne({ _id: `order-${dayDash}` }, { $set: { seq: 50 } }, { upsert: true })
  const histToday = mkOrder({ orderNumber: num(9877), createdAt: iso(-3_600_000) })
  const rh = await one(TOKEN, 'order', histToday)
  assert.equal(rh.serverNumber, num(9877))
  assert.equal(rh.localNumber, undefined)
  assert.equal((await col('sequences').findOne({ _id: `order-${dayDash}` })).seq, 50, 'rang 9877 non crédible : compteur intact')

  // A LIVE order (dated after the pairing) with the same absurd rank is not believed.
  const far = mkOrder({ orderNumber: num(9876), createdAt: iso(5000) })
  const rf = await one(TOKEN, 'order', far)
  assert.equal(rf.localNumber, num(9876), 'commande en direct, rang 9876 pour un compteur à 50 : refusé comme numéro du serveur')
  assert.ok((await col('sequences').findOne({ _id: `order-${dayDash}` })).seq < 9000, 'le compteur n’a pas été brûlé')
  const near = mkOrder({ orderNumber: num(1500), createdAt: iso(5000) })
  const rn = await one(TOKEN, 'order', near)
  assert.equal(rn.serverNumber, num(1500), 'rang 1500 (≤ 50 + 2000) : gardé')
  assert.equal(rn.localNumber, undefined)
  assert.equal((await col('sequences').findOne({ _id: `order-${dayDash}` })).seq, 1500)
  // History of the current day within the window raises the counter like any believable number.
  const histNear = mkOrder({ orderNumber: num(1600), createdAt: iso(-3_600_000) })
  assert.equal((await one(TOKEN, 'order', histNear)).serverNumber, num(1600))
  assert.equal((await col('sequences').findOne({ _id: `order-${dayDash}` })).seq, 1600)
  await col('sequences').updateOne({ _id: `order-${dayDash}` }, { $set: { seq: 50 } })
  section('numéros : l’historique garde son numéro s’il est libre (localNumber seulement en vraie collision) ; compteur relevé seulement pour une date à ±2 jours et un rang ≤ compteur + 2000')
}

// ── 6. événements de commande ───────────────────────────────────────────────
{
  const o = mkOrder({ orderNumber: num(201), status: 'pending', payment: { method: 'cash', received: 10, change: 0 } })
  await one(TOKEN, 'order', o)
  const ev = (kind, extra = {}) => ({ orderId: o._id, kind, at: iso(-30_000), by: { name: 'Sami' }, ...extra })

  const unknownOrder = await one(TOKEN, 'orderEvent', { ...ev('prepare'), orderId: hex() })
  assert.equal(unknownOrder.status, 'rejected')
  assert.equal(unknownOrder.reason, 'order_unknown')
  assert.equal(unknownOrder.retryable, true)

  const prep = await one(TOKEN, 'orderEvent', ev('prepare', { preparationDuration: 15 }))
  assert.equal(prep.status, 'updated')
  let row = await col('orders').findOne({ _id: oid(o._id) })
  assert.equal(row.status, 'preparing')
  assert.equal(row.preparationDuration, 15)
  assert.equal(row.autoReady, true)
  assert.equal((await one(TOKEN, 'orderEvent', ev('prepare', { preparationDuration: 15 }))).status, 'exists', 'rejeu')

  const noReason = await one(TOKEN, 'orderEvent', ev('cancel'))
  assert.equal(noReason.status, 'rejected')
  assert.equal(noReason.reason, 'invalid_item', 'motif obligatoire')

  const cancel = await one(TOKEN, 'orderEvent', ev('cancel', { reason: 'Client parti' }))
  assert.equal(cancel.status, 'updated')
  row = await col('orders').findOne({ _id: oid(o._id) })
  assert.equal(row.status, 'cancelled')
  assert.ok(row.cancelledAt)
  assert.equal(row.tillEvents.length, 2)
  assert.equal(row.tillEvents[1].reason, 'Client parti')
  assert.equal(String(row.tillEvents[1].deviceId), DEVICE)
  assert.equal((await one(TOKEN, 'orderEvent', ev('cancel', { reason: 'Client parti' }))).status, 'exists', 'rejeu')
  assert.equal(await col('tillapplieds').countDocuments({ _id: `oe:${o._id}:cancel` }), 1)

  const done = mkOrder({ orderNumber: num(202), status: 'delivered' })
  await one(TOKEN, 'order', done)
  const late = await one(TOKEN, 'orderEvent', { orderId: done._id, kind: 'cancel', at: iso(), by: { name: 'Sami' }, reason: 'trop tard' })
  assert.equal(late.status, 'rejected')
  assert.equal(late.reason, 'bad_state', 'on n’annule pas ce que le serveur a déjà livré')
  assert.equal((await col('orders').findOne({ _id: oid(done._id) })).status, 'delivered')
  assert.equal(await col('tillapplieds').countDocuments({ _id: `oe:${done._id}:cancel` }), 0, 'refus : réservation rendue')
  section('événements : prepare/cancel appliqués une fois, motif obligatoire, commande inconnue = retryable, bad_state')

  // M1: a caisse moves only its own orders (and the history that predates it, never to cancel it).
  const B = await pair({ name: 'Caisse B' })
  assert.equal(B.status, 201)
  TOKEN_B = B.json.token
  const ownOrder = mkOrder({ orderNumber: num(203), status: 'pending' })
  await one(TOKEN, 'order', ownOrder)
  const foreign = await one(TOKEN_B, 'orderEvent', { orderId: ownOrder._id, kind: 'prepare', at: iso(-1000), by: { name: 'B' } })
  assert.equal(foreign.status, 'rejected')
  assert.equal(foreign.reason, 'forbidden', 'la commande d’une autre caisse n’est pas touchée')
  assert.equal((await col('orders').findOne({ _id: oid(ownOrder._id) })).status, 'pending')
  assert.equal(await col('tillapplieds').countDocuments({ _id: `oe:${ownOrder._id}:prepare` }), 0)
  const histId = hex()
  await col('orders').insertOne({ _id: oid(histId), orderNumber: num(8), customer: { name: 'Histo', phone: '1' }, items: [], subtotal: 5, total: 5, type: 'pickup', source: 'website', status: 'pending', createdAt: new Date('2026-01-05T10:00:00Z'), updatedAt: new Date('2026-01-05T10:00:00Z') })
  const hc = await one(TOKEN, 'orderEvent', { orderId: histId, kind: 'cancel', at: iso(-1000), by: { name: 'Sami' }, reason: 'test' })
  assert.equal(hc.reason, 'forbidden', 'l’historique du serveur ne s’annule pas depuis la caisse')
  assert.equal((await col('orders').findOne({ _id: oid(histId) })).status, 'pending')
  const hp = await one(TOKEN, 'orderEvent', { orderId: histId, kind: 'prepare', at: iso(-1000), by: { name: 'Sami' } })
  assert.equal(hp.status, 'updated', 'un événement qui avance l’historique antérieur à la caisse est accepté')
  const fresh = hex()
  await col('orders').insertOne({ _id: oid(fresh), orderNumber: num(9), customer: { name: 'Web', phone: '1' }, items: [], subtotal: 5, total: 5, type: 'pickup', source: 'website', status: 'pending', createdAt: new Date(Date.now() + 60_000), updatedAt: new Date() })
  const fe = await one(TOKEN, 'orderEvent', { orderId: fresh, kind: 'prepare', at: iso(-1000), by: { name: 'Sami' } })
  assert.equal(fe.reason, 'forbidden', 'une commande du serveur postérieure à l’appairage n’est pas à la caisse')
  section('événements : réservés à la caisse qui a poussé la commande ; historique antérieur : avancer oui, annuler non')
}

// ── 7. recettes, mouvements, totaux figés et vérification ───────────────────
const TOTALS_OK = {
  orders: 2, cancelled: 0, inProgress: 0, revenue: 15.5, net: 15.5, discounts: 0, surcharges: 0, deliveryFees: 0, commission: 0,
  cashSales: 10, cardSales: 5.5, achats: 3, depenses: 0, apports: 0, retraits: 0,
  platformDue: 0, platformPaid: 0, platformCash: 0, unsettled: 0, collected: 15.5, receivable: 0,
  cashExpected: 7, solde: 12.5, byCompany: [],
  byType: { delivery: { count: 0, revenue: 0 }, pickup: { count: 2, revenue: 15.5 } },
  bySource: { website: { count: 0, revenue: 0 }, counter: { count: 2, revenue: 15.5 }, kiosk: { count: 0, revenue: 0 }, unknown: { count: 0, revenue: 0 } },
}
const mkMove = (over = {}) => ({ _id: hex(), kind: 'achat', label: 'Pain', amount: 3, note: '', employee: null, createdAt: iso(-50_000), createdBy: { name: 'Sami' }, ...over })
const mkRecette = (over = {}) => ({
  _id: hex(), number: `R-${dayStamp}-01`, status: 'open', openedAt: iso(-3_600_000), openedBy: { name: 'Sami' }, openingFloat: 50, notes: '', ...over,
})
{
  // An open recette; the movement kind is gone: movements travel inside the recette.
  const R1 = mkRecette({ number: `R-${dayStamp}-01` })
  const ro = await one(TOKEN, 'recette', R1)
  assert.equal(ro.status, 'created')
  assert.equal(ro.serverNumber, R1.number)
  assert.equal((await one(TOKEN, 'recette', R1)).status, 'exists', 'recette ouverte rejouée')
  let rec = await col('recettes').findOne({ _id: oid(R1._id) })
  assert.equal(rec.status, 'open')
  assert.equal(String(rec.author.deviceId), DEVICE)

  const achat = mkMove({ label: 'Pain', amount: 3 })
  const depense = mkMove({ kind: 'depense', label: 'Livreur', amount: 2 })
  const noMove = await one(TOKEN, 'movement', { recetteId: R1._id, movement: achat })
  assert.equal(noMove.status, 'rejected')
  assert.equal(noMove.reason, 'unknown_kind', 'le genre movement n’existe plus')
  assert.equal((await col('recettes').findOne({ _id: oid(R1._id) })).mouvements.length, 0)
  section('recette ouverte : créée, rejouée ; le genre movement est supprimé (unknown_kind)')

  // Two orders of this recette, then the Z with MATCHING totals.
  await one(TOKEN, 'order', mkOrder({ orderNumber: num(301), total: 10, recette: R1._id, payment: { method: 'cash', received: 10, change: 0 } }))
  await one(TOKEN, 'order', mkOrder({ orderNumber: num(302), total: 5.5, recette: R1._id, payment: { method: 'card' } }))
  const closeDoc = { ...R1, status: 'closed', closedAt: iso(-1000), closedBy: { name: 'Sami' }, closingCash: 57, totals: TOTALS_OK, mouvements: [achat, { ...depense, cancelledAt: iso(-40_000), cancelledBy: { name: 'Sami' }, cancelReason: 'erreur de saisie' }] }
  const closed = await one(TOKEN, 'recette', closeDoc)
  assert.equal(closed.status, 'updated', 'la recette ouverte se ferme')
  assert.ok(closed.check, 'la vérification du serveur est rendue')
  assert.deepEqual(closed.check.mismatches, [], JSON.stringify(closed.check.mismatches))
  assert.equal(closed.check.ok, true)
  rec = await col('recettes').findOne({ _id: oid(R1._id) })
  assert.equal(rec.status, 'closed')
  assert.equal(rec.closingCash, 57)
  assert.equal(rec.totals.revenue, 15.5)
  assert.equal(rec.totals.cashExpected, 7)
  assert.equal(rec.totals.solde, 12.5)
  assert.equal(rec.tillCheck.ok, true)
  assert.equal(rec.tillCheck.server.revenue, 15.5, 'les totaux du serveur sont à côté, pas à la place')
  assert.equal((await one(TOKEN, 'recette', closeDoc)).status, 'exists', 'recette close rejouée')
  const withExtra = await one(TOKEN, 'recette', { ...closeDoc, mouvements: [...closeDoc.mouvements, mkMove()] })
  assert.equal(withExtra.status, 'exists', 'rien ne se glisse dans une recette close')
  assert.equal((await col('recettes').findOne({ _id: oid(R1._id) })).mouvements.length, 2)
  const cm = (await col('recettes').findOne({ _id: oid(R1._id) })).mouvements
  assert.ok(cm.find((m) => String(m._id) === depense._id).cancelledAt, 'la ligne annulée garde son annulation')
  assert.equal(String(cm[0].author.deviceId), DEVICE)
  section('recette close, totaux justes : figés tels quels, vérification serveur ok, rejeu = exists, ajout refusé après Z')

  // A closed recette inserted in one piece, with WRONG frozen totals.
  const R2 = mkRecette({ number: `R-${dayStamp}-02`, status: 'closed', closedAt: iso(-2000), closedBy: { name: 'Sami' }, closingCash: 20 })
  await one(TOKEN, 'order', mkOrder({ orderNumber: num(311), total: 8, recette: R2._id, payment: { method: 'cash', received: 8, change: 0 } }))
  const wrong = { ...TOTALS_OK, orders: 1, revenue: 9, net: 9, cashSales: 9, cardSales: 0, achats: 0, collected: 9, cashExpected: 9, solde: 9, byType: { delivery: { count: 0, revenue: 0 }, pickup: { count: 1, revenue: 9 } } }
  const r2 = await one(TOKEN, 'recette', { ...R2, totals: wrong, mouvements: [] })
  assert.equal(r2.status, 'created')
  assert.equal(r2.check.ok, false, 'écart signalé')
  const fields = r2.check.mismatches.map((m) => m.field)
  for (const f of ['revenue', 'net', 'cashSales', 'collected', 'cashExpected', 'solde']) assert.ok(fields.includes(f), `écart sur ${f}`)
  const mRevenue = r2.check.mismatches.find((m) => m.field === 'revenue')
  assert.equal(mRevenue.frozen, 9)
  assert.equal(mRevenue.server, 8)
  const row2 = await col('recettes').findOne({ _id: oid(R2._id) })
  assert.equal(row2.totals.revenue, 9, 'JAMAIS réécrit : le total de la caisse reste 9')
  assert.equal(row2.totals.cashExpected, 9)
  assert.equal(row2.tillCheck.ok, false)
  assert.equal(row2.tillCheck.server.revenue, 8)
  section('recette close, totaux faux : stockés tels quels, écarts listés, total de la caisse jamais réécrit')

  // The Z arrives BEFORE its order: the check is refreshed when the order lands.
  const R3 = mkRecette({ number: `R-${dayStamp}-03`, status: 'closed', closedAt: iso(-3000), closedBy: { name: 'Sami' }, closingCash: 20 })
  const totals3 = { ...TOTALS_OK, orders: 1, revenue: 6, net: 6, cashSales: 6, cardSales: 0, achats: 0, collected: 6, cashExpected: 6, solde: 6, byType: { delivery: { count: 0, revenue: 0 }, pickup: { count: 1, revenue: 6 } } }
  const r3 = await one(TOKEN, 'recette', { ...R3, totals: totals3, mouvements: [] })
  assert.equal(r3.check.ok, false, 'sans sa commande, le serveur ne retrouve pas le total')
  await one(TOKEN, 'order', mkOrder({ orderNumber: num(321), total: 6, recette: R3._id, payment: { method: 'cash', received: 6, change: 0 } }))
  assert.equal((await col('recettes').findOne({ _id: oid(R3._id) })).tillCheck.ok, true, 'la vérification est rafraîchie quand la commande arrive')
  section('vérification rafraîchie : une commande qui arrive après le Z met la vérification à jour')

  // A web order taken into a till recette: reported as foreign, not as a till error.
  const R4 = mkRecette({ number: `R-${dayStamp}-04`, status: 'closed', closedAt: iso(-4000), closedBy: { name: 'Sami' }, closingCash: 20 })
  await one(TOKEN, 'recette', { ...R4, totals: { ...TOTALS_OK, orders: 0, revenue: 0, net: 0, cashSales: 0, cardSales: 0, achats: 0, collected: 0, cashExpected: 0, solde: 0, byType: { delivery: { count: 0, revenue: 0 }, pickup: { count: 0, revenue: 0 } } }, mouvements: [] })
  await col('orders').insertOne({ _id: oid(hex()), orderNumber: num(9001), customer: { name: 'Web', phone: '1' }, items: [], subtotal: 4, total: 4, type: 'pickup', source: 'website', status: 'delivered', recette: oid(R4._id), createdAt: new Date(), updatedAt: new Date() })
  await one(TOKEN, 'order', mkOrder({ orderNumber: num(331), total: 1, recette: R4._id }))
  const row4 = await col('recettes').findOne({ _id: oid(R4._id) })
  assert.equal(row4.tillCheck.foreignOrders, 1, 'commande du site comptée à part')

  // A recette the server already holds (same _id): never overwritten.
  const holdId = hex()
  await col('recettes').insertOne({
    _id: oid(holdId), number: `R-20260901-01`, status: 'closed', openedAt: new Date('2026-09-01T08:00:00Z'), closedAt: new Date('2026-09-01T20:00:00Z'),
    openingFloat: 10, closingCash: 100, totals: { orders: 3, revenue: 77, net: 77, cashExpected: 77 }, mouvements: [], createdAt: new Date(), updatedAt: new Date(),
  })
  const copy = mkRecette({ _id: holdId, number: `R-20260901-01`, status: 'closed', openedAt: '2026-09-01T08:00:00.000Z', closedAt: '2026-09-01T20:00:00.000Z', closedBy: { name: 'X' }, closingCash: 5 })
  const rh = await one(TOKEN, 'recette', { ...copy, totals: { ...TOTALS_OK, revenue: 1 }, mouvements: [] })
  assert.equal(rh.status, 'exists')
  const kept = await col('recettes').findOne({ _id: oid(holdId) })
  assert.equal(kept.totals.revenue, 77)
  assert.equal(kept.closingCash, 100)
  assert.equal(kept.tillCheck, undefined)
  assert.equal(kept.author, undefined)
  section('recette déjà connue du serveur (même _id) : jamais réécrite, aucune vérification posée')

  // Number clash: the server issued R-…-05 to another recette before.
  const other = hex()
  await col('recettes').insertOne({ _id: oid(other), number: `R-${dayStamp}-05`, status: 'closed', openedAt: new Date(), closedAt: new Date(), totals: { orders: 0, revenue: 0, net: 0, cashExpected: 0 }, mouvements: [], createdAt: new Date(), updatedAt: new Date() })
  const R5 = mkRecette({ number: `R-${dayStamp}-05`, status: 'closed', closedAt: iso(-5000), closedBy: { name: 'Sami' }, closingCash: 0 })
  const r5 = await one(TOKEN, 'recette', { ...R5, totals: { ...TOTALS_OK, orders: 0, revenue: 0, net: 0, cashSales: 0, cardSales: 0, achats: 0, collected: 0, cashExpected: 0, solde: 0, byType: {}, bySource: {} }, mouvements: [] })
  assert.equal(r5.status, 'created')
  assert.equal(r5.localNumber, R5.number)
  assert.notEqual(r5.serverNumber, R5.number)
  const row5 = await col('recettes').findOne({ _id: oid(R5._id) })
  assert.equal(row5.localNumber, R5.number)
  assert.equal(row5.number, r5.serverNumber)
  assert.equal((await col('recettes').findOne({ _id: oid(other) })).number, `R-${dayStamp}-05`)
  section('numéro de recette déjà pris : stocké sous un autre numéro, localNumber garde celui de la caisse')

  // A recette opened on the server by someone else blocks a second open one.
  const serverOpen = hex()
  await col('recettes').insertOne({ _id: oid(serverOpen), number: `R-${dayStamp}-77`, status: 'open', openedAt: new Date(), mouvements: [], createdAt: new Date(), updatedAt: new Date() })
  const blocked = await one(TOKEN, 'recette', mkRecette({ number: `R-${dayStamp}-06` }))
  assert.equal(blocked.status, 'rejected')
  assert.equal(blocked.reason, 'server_recette_open')
  assert.equal(blocked.retryable, true)
  await col('recettes').deleteOne({ _id: oid(serverOpen) })
  section('recette ouverte côté serveur : l’ouverture de la caisse est refusée (retryable), pas écrasée')

  // Invalid frozen totals are refused, not stored.
  const badTotals = await one(TOKEN, 'recette', { ...mkRecette({ number: `R-${dayStamp}-08`, status: 'closed', closedAt: iso(-100) }), totals: { orders: 'beaucoup' }, mouvements: [] })
  assert.equal(badTotals.status, 'rejected')
  assert.equal(badTotals.reason, 'invalid_item')
  const badMove = await one(TOKEN, 'recette', { ...mkRecette({ number: `R-${dayStamp}-09` }), mouvements: [mkMove({ amount: -5 })] })
  assert.equal(badMove.reason, 'invalid_item')
  section('recette : totaux ou montants invalides refusés élément par élément')

  // Orders whose recette the server does not know yet (the caisse pushes a recette only once closed).
  const closedWith = (n, totalOrders) => ({
    ...mkRecette({ number: `R-${dayStamp}-${n}`, status: 'closed', closedAt: iso(-100), closedBy: { name: 'Sami' }, closingCash: 20 }),
    totals: { ...TOTALS_OK, orders: totalOrders.length, revenue: totalOrders.reduce((s, x) => s + x, 0), net: totalOrders.reduce((s, x) => s + x, 0), cashSales: totalOrders.reduce((s, x) => s + x, 0), cardSales: 0, achats: 0, collected: totalOrders.reduce((s, x) => s + x, 0), cashExpected: totalOrders.reduce((s, x) => s + x, 0), solde: totalOrders.reduce((s, x) => s + x, 0), byType: {}, bySource: {} },
    mouvements: [],
  })
  const cashOrder = (n, total, recette) => mkOrder({ orderNumber: num(n), total, recette, payment: { method: 'cash', received: total, change: 0 } })
  {
    // Same batch: the two orders, then the Z.
    const Ra = closedWith(11, [4, 6])
    const oa1 = cashOrder(901, 4, Ra._id)
    const oa2 = cashOrder(902, 6, Ra._id)
    assert.equal(await col('recettes').countDocuments({ _id: oid(Ra._id) }), 0)
    const same = await push(TOKEN, [
      { kind: 'order', key: 'a1', doc: oa1 },
      { kind: 'order', key: 'a2', doc: oa2 },
      { kind: 'recette', key: 'ra', doc: Ra },
    ])
    assert.deepEqual(same.json.results.map((r) => r.status), ['created', 'created', 'created'])
    assert.equal(same.json.results[2].check.ok, true, JSON.stringify(same.json.results[2].check))
    assert.equal((await col('recettes').findOne({ _id: oid(Ra._id) })).tillCheck.ok, true)
    // Replaying the whole batch changes nothing.
    assert.deepEqual((await push(TOKEN, [
      { kind: 'order', key: 'a1', doc: oa1 }, { kind: 'order', key: 'a2', doc: oa2 }, { kind: 'recette', key: 'ra', doc: Ra },
    ])).json.results.map((r) => r.status), ['exists', 'exists', 'exists'])

    // Orders in batch N (recette unknown), the Z in batch N+1.
    const Rb = closedWith(12, [7])
    const ob = cashOrder(903, 7, Rb._id)
    const first = await push(TOKEN, [{ kind: 'order', key: 'b1', doc: ob }])
    assert.equal(first.json.results[0].status, 'created', 'une commande dont la recette est inconnue est acceptée')
    assert.equal(String((await col('orders').findOne({ _id: oid(ob._id) })).recette), Rb._id)
    assert.equal(await col('recettes').countDocuments({ _id: oid(Rb._id) }), 0)
    const second = await push(TOKEN, [{ kind: 'recette', key: 'rb', doc: Rb }])
    assert.equal(second.json.results[0].status, 'created')
    assert.equal(second.json.results[0].check.ok, true, JSON.stringify(second.json.results[0].check))
    assert.equal(second.json.results[0].check.foreignOrders, 0)
    assert.equal((await col('recettes').findOne({ _id: oid(Rb._id) })).totals.revenue, 7)
    section('commandes avant leur recette close : même lot et lots successifs, vérification juste')
  }
}

// ── 8. versements plateformes ───────────────────────────────────────────────
{
  const glovo = (n, total) => mkOrder({ orderNumber: num(n), total, type: 'delivery', deliveryFee: 0, payment: undefined, deliveryCompany: { companyId: null, name: 'Glovo', commission: 20, paid: false } })
  const g1 = glovo(401, 20)
  const g2 = glovo(402, 30)
  delete g1.payment
  delete g2.payment
  await one(TOKEN, 'order', g1)
  await one(TOKEN, 'order', g2)
  const payId = hex()
  const payout = { _id: payId, kind: 'payout', company: { companyId: null, name: 'Glovo' }, amount: 40, expected: 40, gap: 0, orderCount: 2, from: iso(-86_400_000), to: iso(-1000), method: 'transfer', reference: 'Glovo S38', note: '', recordedBy: 'Sami', createdAt: iso(-500), orderIds: [g1._id, g2._id] }

  const missing = await one(TOKEN, 'payout', { ...payout, _id: hex(), orderIds: [g1._id, hex()] })
  assert.equal(missing.reason, 'order_unknown')
  assert.equal(missing.retryable, true)
  assert.equal(await col('platformpayouts').countDocuments({}), 0, 'refus : aucun versement écrit')

  const p1 = await one(TOKEN, 'payout', payout)
  assert.equal(p1.status, 'created')
  const prow = await col('platformpayouts').findOne({ _id: oid(payId) })
  assert.equal(prow.amount, 40)
  assert.equal(prow.company.name, 'Glovo')
  assert.equal(prow.reference, 'Glovo S38')
  assert.equal(String(prow.author.deviceId), DEVICE)
  for (const g of [g1, g2]) {
    const o = await col('orders').findOne({ _id: oid(g._id) })
    assert.equal(o.deliveryCompany.paid, true)
    assert.equal(String(o.deliveryCompany.payout), payId)
    assert.equal(o.deliveryCompany.payoutRef, 'Glovo S38')
  }
  assert.equal((await one(TOKEN, 'payout', payout)).status, 'exists', 'versement rejoué')
  assert.equal(await col('platformpayouts').countDocuments({}), 1)

  const revId = hex()
  const reversal = { _id: revId, kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: payId, orderIds: [g1._id, g2._id], recordedBy: 'Sami', createdAt: iso(-100), reason: 'annulation' }
  const rv = await one(TOKEN, 'payout', reversal)
  assert.equal(rv.status, 'updated')
  for (const g of [g1, g2]) {
    const o = await col('orders').findOne({ _id: oid(g._id) })
    assert.equal(o.deliveryCompany.paid, false, 'créance rouverte')
    assert.equal(o.deliveryCompany.payout, null)
  }
  const reversed = await col('platformpayouts').findOne({ _id: oid(payId) })
  assert.ok(reversed, 'le versement n’est pas supprimé')
  assert.ok(reversed.reversedAt, 'il est marqué annulé')
  assert.equal((await one(TOKEN, 'payout', reversal)).status, 'exists', 'annulation rejouée')

  // After the reversal, replaying the original does not re-settle the orders... the ledger/row answer first.
  assert.equal((await one(TOKEN, 'payout', payout)).status, 'exists')
  assert.equal((await col('orders').findOne({ _id: oid(g1._id) })).deliveryCompany.paid, false)

  // A pointage (no amount): marks paid without a payout row, once.
  const pointId = hex()
  const pointage = { _id: pointId, kind: 'pointage', company: { companyId: null, name: 'Glovo' }, orderIds: [g1._id], recordedBy: 'Sami', createdAt: iso(-50), reference: '' }
  assert.equal((await one(TOKEN, 'payout', pointage)).status, 'created')
  assert.equal((await col('orders').findOne({ _id: oid(g1._id) })).deliveryCompany.paid, true)
  assert.equal((await col('orders').findOne({ _id: oid(g1._id) })).deliveryCompany.payout, null)
  assert.equal((await one(TOKEN, 'payout', pointage)).status, 'exists')
  const unpoint = { _id: hex(), kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: pointId, orderIds: [g1._id], recordedBy: 'Sami', createdAt: iso(-10) }
  assert.equal((await one(TOKEN, 'payout', unpoint)).status, 'updated')
  assert.equal((await col('orders').findOne({ _id: oid(g1._id) })).deliveryCompany.paid, false)
  assert.equal((await one(TOKEN, 'payout', pointage)).status, 'exists', 'le pointage rejoué ne repointe pas après son annulation')
  assert.equal((await col('orders').findOne({ _id: oid(g1._id) })).deliveryCompany.paid, false)
  // Reversed payouts no longer count in the existing payouts screen's list and total.
  const listed = await call('GET', '/api/platform-payouts', { token: staff.jwt })
  assert.equal(listed.status, 200)
  assert.ok(!listed.json.payouts.some((x) => x.id === payId), 'le versement annulé n’est plus listé')
  assert.equal(listed.json.totals.payoutsAmount, 0)
  assert.equal(listed.json.totals.payoutsCount, 0)
  const pay2 = { _id: hex(), kind: 'payout', company: { companyId: null, name: 'Glovo' }, amount: 25, expected: 24, gap: 1, orderCount: 1, method: 'transfer', reference: 'Glovo S39', recordedBy: 'Sami', createdAt: iso(-5), orderIds: [g2._id] }
  assert.equal((await one(TOKEN, 'payout', pay2)).status, 'created')
  const listed2 = await call('GET', '/api/platform-payouts', { token: staff.jwt })
  assert.equal(listed2.json.totals.payoutsCount, 1, 'un versement non annulé compte')
  assert.equal(listed2.json.totals.payoutsAmount, 25)
  assert.equal(listed2.json.payouts[0].id, pay2._id)
  section('versements annulés à la caisse : exclus de la liste et de payoutsAmount de /api/platform-payouts')
  // M2: every payout write is scoped to the caisse that owns it.
  const m2a = glovo(411, 20)
  const m2b = glovo(412, 30)
  delete m2a.payment
  delete m2b.payment
  await one(TOKEN, 'order', m2a)
  await one(TOKEN, 'order', m2b)
  const foreignPay = await one(TOKEN_B, 'payout', { _id: hex(), kind: 'payout', company: { companyId: null, name: 'Glovo' }, amount: 1, expected: 1, gap: 0, orderCount: 1, recordedBy: 'B', createdAt: iso(-5), orderIds: [m2a._id] })
  assert.equal(foreignPay.reason, 'forbidden', 'une caisse ne règle pas les commandes d’une autre')
  assert.equal((await col('orders').findOne({ _id: oid(m2a._id) })).deliveryCompany.paid, false)
  const foreignPoint = await one(TOKEN_B, 'payout', { _id: hex(), kind: 'pointage', company: { companyId: null, name: 'Glovo' }, orderIds: [m2a._id], recordedBy: 'B', createdAt: iso(-5) })
  assert.equal(foreignPoint.reason, 'forbidden')

  const qId = hex()
  assert.equal((await one(TOKEN, 'payout', { _id: qId, kind: 'pointage', company: { companyId: null, name: 'Glovo' }, orderIds: [m2a._id], recordedBy: 'Sami', createdAt: iso(-5) })).status, 'created')
  const stamped = await col('orders').findOne({ _id: oid(m2a._id) })
  assert.equal(String(stamped.deliveryCompany.tillPointage), qId, 'le pointage marque les commandes qu’il règle')
  assert.equal(stamped.deliveryCompany.payout, null)
  const pId = hex()
  assert.equal((await one(TOKEN, 'payout', { _id: pId, kind: 'payout', company: { companyId: null, name: 'Glovo' }, amount: 30, expected: 30, gap: 0, orderCount: 1, recordedBy: 'Sami', createdAt: iso(-4), orderIds: [m2b._id] })).status, 'created')

  const stranger = await one(TOKEN_B, 'payout', { _id: hex(), kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: qId, orderIds: [m2a._id], recordedBy: 'B', createdAt: iso(-3) })
  assert.equal(stranger.reason, 'forbidden', 'annuler le pointage d’une autre caisse : refusé')
  const unknownRev = await one(TOKEN, 'payout', { _id: hex(), kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: hex(), orderIds: [m2a._id], recordedBy: 'Sami', createdAt: iso(-3) })
  assert.equal(unknownRev.reason, 'forbidden', 'annuler un versement inconnu : refusé')
  assert.equal((await col('orders').findOne({ _id: oid(m2a._id) })).deliveryCompany.paid, true)

  // A reversal reopens only the orders carrying the reversed id.
  const mixed = await one(TOKEN, 'payout', { _id: hex(), kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: pId, orderIds: [m2a._id, m2b._id], recordedBy: 'Sami', createdAt: iso(-2) })
  assert.equal(mixed.status, 'updated')
  assert.equal((await col('orders').findOne({ _id: oid(m2b._id) })).deliveryCompany.paid, false, 'celle du versement annulé est rouverte')
  assert.equal((await col('orders').findOne({ _id: oid(m2a._id) })).deliveryCompany.paid, true, 'celle d’un autre pointage reste réglée')

  // History: a server-held payout and its orders (no author, older than the pairing) can be reversed — the row itself is not marked.
  const hp = hex()
  const ho = hex()
  await col('platformpayouts').insertOne({ _id: oid(hp), company: { name: 'Glovo' }, amount: 10, expected: 10, gap: 0, orderCount: 1, method: 'transfer', createdAt: new Date('2026-02-01T00:00:00Z'), updatedAt: new Date('2026-02-01T00:00:00Z') })
  await col('orders').insertOne({ _id: oid(ho), orderNumber: num(10), customer: { name: 'H', phone: '1' }, items: [], subtotal: 10, total: 10, type: 'delivery', source: 'counter', status: 'delivered', deliveryCompany: { name: 'Glovo', commission: 20, paid: true, payout: oid(hp), payoutRef: 'x' }, createdAt: new Date('2026-01-31T00:00:00Z'), updatedAt: new Date() })
  const hr = await one(TOKEN, 'payout', { _id: hex(), kind: 'reversal', company: { companyId: null, name: 'Glovo' }, reverses: hp, orderIds: [ho], recordedBy: 'Sami', createdAt: iso(-1) })
  assert.equal(hr.status, 'updated')
  assert.equal((await col('orders').findOne({ _id: oid(ho) })).deliveryCompany.paid, false)
  assert.equal((await col('platformpayouts').findOne({ _id: oid(hp) })).reversedAt, undefined, 'une ligne du serveur n’est jamais marquée par la caisse')
  section('versements : écritures limitées à la caisse (forbidden), tillPointage, annulation ciblée, historique rouvert sans marquer la ligne')
  section('versements : créé + commandes pointées, rejeu, annulation (marquée, pas supprimée), pointage et son annulation')
}

// ── 9. carte ────────────────────────────────────────────────────────────────
{
  const cat = hex()
  const prod = hex()
  const sup = hex()
  const OLD = new Date('2026-01-01T00:00:00Z')
  const OLDISO = OLD.toISOString()
  await col('categories').insertOne({ _id: oid(cat), name: { fr: 'Tacos', ar: 'Tacos' }, slug: 'tacos', order: 0, isActive: true, createdAt: OLD, updatedAt: OLD })
  await col('products').insertOne({ _id: oid(prod), name: { fr: 'Tacos M', ar: 'Tacos M' }, price: 10, category: oid(cat), supplements: [], isAvailable: true, isActive: true, createdAt: OLD, updatedAt: OLD })
  await col('supplements').insertOne({ _id: oid(sup), name: { fr: 'Harissa', ar: 'Harissa' }, price: 0.5, type: 'sauce', isActive: true, createdAt: OLD, updatedAt: OLD })
  const mc = (over) => ({ id: `mc-${hex()}`, at: iso(-1000), by: { name: 'Sami' }, baseUpdatedAt: null, ...over })
  const upd = (fields, base, over = {}) => mc({ entity: 'product', op: 'update', entityId: prod, baseUpdatedAt: base, fields, ...over })

  // H2: a caisse without the menu capability cannot touch the menu.
  const NM = await pair({ name: 'Sans menu' })
  assert.deepEqual(NM.json.caps, { menu: false })
  const denied = await one(NM.json.token, 'menuChange', upd({ price: 99 }, OLDISO))
  assert.equal(denied.status, 'rejected')
  assert.equal(denied.reason, 'forbidden')
  assert.equal((await col('products').findOne({ _id: oid(prod) })).price, 10)
  assert.equal(await col('tillmenuaudits').countDocuments({}), 0, 'refus : aucune trace, aucun changement')
  assert.equal((await call('PATCH', `/api/manager/till-devices/${NM.json.deviceId}`, { body: { caps: { menu: true } } })).status, 401, 'PATCH sans jeton')
  assert.equal((await call('PATCH', `/api/manager/till-devices/${NM.json.deviceId}`, { token: staff.jwt, body: { caps: { menu: true } } })).status, 403, 'PATCH réservé aux managers')
  assert.equal((await call('PATCH', `/api/manager/till-devices/${NM.json.deviceId}`, { token: manager.jwt, body: { caps: { menu: 'oui' } } })).status, 400)
  const patched = await call('PATCH', `/api/manager/till-devices/${NM.json.deviceId}`, { token: manager.jwt, body: { caps: { menu: true } } })
  assert.equal(patched.status, 200)
  assert.deepEqual(patched.json.caps, { menu: true })
  assert.equal((await col('tilldevices').findOne({ _id: oid(NM.json.deviceId) })).caps.menu, true)
  await call('PATCH', `/api/manager/till-devices/${NM.json.deviceId}`, { token: manager.jwt, body: { caps: { menu: false } } })
  assert.equal((await one(NM.json.token, 'menuChange', upd({ price: 99 }, OLDISO))).reason, 'forbidden', 'capacité retirée : de nouveau refusé')

  // An update that names the updatedAt the caisse saw.
  const price = upd({ price: 12, isAvailable: false, image: 'caisse-photo:abc.jpg', bogus: 1 }, OLDISO)
  const r1 = await one(TOKEN, 'menuChange', price)
  assert.equal(r1.status, 'updated', JSON.stringify(r1))
  assert.ok(r1.updatedAt && r1.updatedAt !== OLDISO, 'le nouvel updatedAt est rendu')
  let p = await col('products').findOne({ _id: oid(prod) })
  assert.equal(p.price, 12)
  assert.equal(p.isAvailable, false)
  assert.equal(p.image ?? '', '', 'une photo locale de la caisse n’est jamais copiée')
  assert.equal(p.bogus, undefined)
  assert.equal(p.name.fr, 'Tacos M', 'seuls les champs nommés changent')
  assert.equal((await one(TOKEN, 'menuChange', price)).status, 'exists', 'changement rejoué')

  const audit = await col('tillmenuaudits').find({}).toArray()
  assert.equal(audit.length, 1)
  assert.equal(audit[0].source, 'till')
  assert.equal(String(audit[0].deviceId), DEVICE)
  assert.equal(audit[0].claimedBy, 'Sami')
  assert.equal(audit[0].itemId, prod)
  assert.equal(audit[0].before.price, 10)
  assert.equal(audit[0].after.price, 12)
  assert.equal(audit[0].priceAlert, true)

  // The caisse's view is out of date: refused, with the server's updatedAt to start over from.
  const stale = await one(TOKEN, 'menuChange', upd({ price: 1 }, OLDISO))
  assert.equal(stale.status, 'rejected')
  assert.equal(stale.reason, 'stale', 'une copie périmée de la caisse n’écrase rien')
  assert.equal(stale.serverUpdatedAt, r1.updatedAt)
  assert.equal((await col('products').findOne({ _id: oid(prod) })).price, 12)
  assert.equal((await one(TOKEN, 'menuChange', { id: `mc-${hex()}`, at: iso(-1000), by: { name: 'Sami' }, entity: 'product', op: 'update', entityId: prod, fields: { price: 2 } })).reason, 'invalid_item', 'baseUpdatedAt obligatoire')
  assert.equal((await one(TOKEN, 'menuChange', upd({ price: 2 }, null))).reason, 'stale', 'null : valable seulement pour un élément que la caisse crée')

  // at: no more than 5 minutes ahead.
  assert.equal((await one(TOKEN, 'menuChange', upd({ price: 2 }, r1.updatedAt, { at: iso(10 * 60_000) }))).reason, 'invalid_item')

  // A second price change within the hour: applied and audited, but no second alert.
  const r2 = await one(TOKEN, 'menuChange', upd({ price: 13 }, r1.updatedAt))
  assert.equal(r2.status, 'updated')
  const rows = await col('tillmenuaudits').find({}).sort({ at: 1 }).toArray()
  assert.equal(rows.length, 2)
  assert.equal(rows.filter((x) => x.priceAlert).length, 1, 'au plus une alerte de prix par heure')
  const alerts = await call('GET', '/api/manager/alerts', { token: manager.jwt })
  assert.equal(alerts.status, 200)
  const priceAlerts = alerts.json.alerts.filter((a) => a.kind === 'menu.price_changed')
  assert.equal(priceAlerts.length, 1)
  assert.match(priceAlerts[0].message, /Tacos M/)

  // Images: only the hosts next.config lists.
  const img = await one(TOKEN, 'menuChange', upd({ image: 'https://res.cloudinary.com/demo/image/upload/a.jpg' }, r2.updatedAt))
  assert.equal(img.status, 'updated')
  assert.equal((await col('products').findOne({ _id: oid(prod) })).image, 'https://res.cloudinary.com/demo/image/upload/a.jpg')
  const bad = await one(TOKEN, 'menuChange', upd({ image: 'https://evil.example/pixel.png', isActive: true }, img.updatedAt))
  assert.equal(bad.status, 'updated')
  assert.equal((await col('products').findOne({ _id: oid(prod) })).image, 'https://res.cloudinary.com/demo/image/upload/a.jpg', 'hôte hors liste : image ignorée')
  const onlyBad = await one(TOKEN, 'menuChange', upd({ image: 'http://res.cloudinary.com/a.jpg' }, bad.updatedAt))
  assert.equal(onlyBad.reason, 'invalid_item', 'rien de valide à modifier')

  // « supprimer » hides, on the version the caisse saw.
  const del = await one(TOKEN, 'menuChange', mc({ entity: 'supplement', op: 'delete', entityId: sup, baseUpdatedAt: OLDISO }))
  assert.equal(del.status, 'updated')
  assert.equal(del.note, 'masque_au_lieu_de_supprime')
  const s = await col('supplements').findOne({ _id: oid(sup) })
  assert.ok(s, 'jamais supprimé')
  assert.equal(s.isActive, false)

  // Creation: no base to compare, never overwrites.
  const newCat = hex()
  const created = await one(TOKEN, 'menuChange', mc({ entity: 'category', op: 'create', entityId: newCat, fields: { name: { fr: 'Burgers', ar: 'Burgers' }, slug: 'burgers', order: 3 } }))
  assert.equal(created.status, 'created')
  assert.ok(created.updatedAt)
  assert.equal((await col('categories').findOne({ _id: oid(newCat) })).slug, 'burgers')
  const taken = await one(TOKEN, 'menuChange', mc({ entity: 'category', op: 'create', entityId: hex(), fields: { name: { fr: 'Autre', ar: 'Autre' }, slug: 'burgers' } }))
  assert.equal(taken.reason, 'slug_taken')
  const cp = await one(TOKEN, 'menuChange', mc({ entity: 'product', op: 'create', entityId: hex(), fields: { name: { fr: 'Burger', ar: 'Burger' }, price: 9, category: newCat } }))
  assert.equal(cp.status, 'created')
  const orphan = await one(TOKEN, 'menuChange', mc({ entity: 'product', op: 'create', entityId: hex(), fields: { name: { fr: 'X', ar: 'X' }, price: 1, category: hex() } }))
  assert.equal(orphan.reason, 'entity_unknown')
  assert.equal(orphan.retryable, true)
  const existingCreate = await one(TOKEN, 'menuChange', mc({ entity: 'category', op: 'create', entityId: cat, fields: { name: { fr: 'Copie', ar: 'Copie' }, slug: 'copie' } }))
  assert.equal(existingCreate.status, 'exists')
  assert.equal((await col('categories').findOne({ _id: oid(cat) })).name.fr, 'Tacos', 'création d’un élément déjà connu : jamais d’écrasement')
  const cur = (await col('products').findOne({ _id: oid(prod) })).updatedAt.toISOString()
  const hide = await one(TOKEN, 'menuChange', mc({ entity: 'product', op: 'hide', entityId: prod, baseUpdatedAt: cur }))
  assert.equal(hide.status, 'updated')
  assert.equal((await col('products').findOne({ _id: oid(prod) })).isActive, false)
  assert.equal((await one(TOKEN, 'menuChange', mc({ entity: 'product', op: 'update', entityId: hex(), baseUpdatedAt: cur, fields: { price: 3 } }))).reason, 'entity_unknown')
  assert.equal((await one(TOKEN, 'menuChange', upd({ price: -3 }, hide.updatedAt))).reason, 'invalid_item')
  assert.equal(await col('tillmenuaudits').countDocuments({ itemId: prod }), 5, 'une ligne d’audit par changement appliqué, aucune pour les refus')
  section('carte : capacité menu, PATCH manager, baseUpdatedAt (stale), at ≤ +5 min, audit, alerte de prix 1/h, hôtes d’images, masquer au lieu de supprimer')

  // Per call: 50 changes at most; per minute: 30 per device.
  const C = await pair({ name: 'Menu C', allowMenu: true })
  const ghost = (i) => ({ kind: 'menuChange', key: `g${i}`, doc: mc({ entity: 'product', op: 'update', entityId: hex(), baseUpdatedAt: OLDISO, fields: { price: 1 } }) })
  const r51 = await push(C.json.token, Array.from({ length: 51 }, (_, i) => ghost(i)))
  assert.equal(r51.status, 200)
  assert.equal(r51.json.results[0].reason, 'entity_unknown')
  assert.equal(r51.json.results[29].reason, 'entity_unknown')
  assert.equal(r51.json.results[30].reason, 'rate_limited', '30 par minute et par caisse')
  assert.equal(r51.json.results[30].retryable, true)
  assert.equal(r51.json.results[50].reason, 'too_many_menu_changes', '50 par appel')
  assert.equal(r51.json.results[50].retryable, true)
  assert.ok(!r51.json.results.slice(0, 50).some((r) => r.reason === 'too_many_menu_changes'))
  section('carte : au plus 50 changements par appel et 30 par minute et par caisse')
}

// ── 9b. relevés plateforme : commandes sans lignes ──────────────────────────
{
  const releve = (n, total, over = {}) => {
    const o = mkOrder({ orderNumber: num(n), total, items: [], type: 'delivery', deliveryCompany: { companyId: null, name: 'Glovo', commission: 20, paid: false }, ...over })
    delete o.payment
    return o
  }
  const r1 = releve(951, 120)
  const created = await one(TOKEN, 'order', r1)
  assert.equal(created.status, 'created', JSON.stringify(created))
  const row = await col('orders').findOne({ _id: oid(r1._id) })
  assert.deepEqual(row.items, [])
  assert.equal(row.total, 120)
  assert.equal(row.deliveryCompany.name, 'Glovo')
  assert.equal((await one(TOKEN, 'order', r1)).status, 'exists', 'relevé rejoué')

  const noKey = releve(952, 80)
  delete noKey.items
  assert.equal((await one(TOKEN, 'order', noKey)).status, 'created', 'sans clé items du tout')

  const payoutId = hex()
  const p = await one(TOKEN, 'payout', { _id: payoutId, kind: 'payout', company: { companyId: null, name: 'Glovo' }, amount: 160, expected: 160, gap: 0, orderCount: 2, method: 'transfer', reference: 'Glovo S40', recordedBy: 'Sami', createdAt: iso(-5), orderIds: [r1._id, noKey._id] })
  assert.equal(p.status, 'created', 'un versement qui vise des relevés est accepté')
  assert.equal((await col('orders').findOne({ _id: oid(r1._id) })).deliveryCompany.paid, true)
  assert.equal(String((await col('orders').findOne({ _id: oid(noKey._id) })).deliveryCompany.payout), payoutId)

  const plain = mkOrder({ orderNumber: num(953), items: [], total: 24 })
  assert.equal((await one(TOKEN, 'order', plain)).status, 'created', 'sans lignes ni plateforme : accepté (vente historique)')
  assert.deepEqual((await col('orders').findOne({ _id: oid(plain._id) })).items, [])
  const web = releve(954, 30, { source: 'website' })
  assert.equal((await one(TOKEN, 'order', web)).status, 'created', 'relevé venu du site : accepté')
  assert.equal((await one(TOKEN, 'order', releve(955, 10, { items: Array.from({ length: 101 }, () => ({})) }))).reason, 'invalid_item', '101 lignes : refusé')
  assert.equal((await one(TOKEN, 'order', releve(956, -5))).reason, 'invalid_item', 'la validation des montants reste')

  // An order the server holds is `exists` before any shape check.
  const heldId = hex()
  await col('orders').insertOne({ _id: oid(heldId), orderNumber: num(957), customer: { name: 'Vrai', phone: '1' }, items: [], subtotal: 5, total: 5, type: 'pickup', source: 'counter', status: 'delivered', createdAt: new Date(), updatedAt: new Date() })
  const garbage = await one(TOKEN, 'order', { _id: heldId, orderNumber: 'n importe quoi', type: 'x', total: 'beaucoup', items: 'rien' })
  assert.equal(garbage.status, 'exists', 'déjà connue du serveur : exists, même si la copie de la caisse est illisible')
  assert.equal((await col('orders').findOne({ _id: oid(heldId) })).total, 5)
  const garbageNew = await one(TOKEN, 'order', { _id: hex(), orderNumber: 'n importe quoi', type: 'x', total: 'beaucoup', items: 'rien' })
  assert.equal(garbageNew.reason, 'invalid_item', 'inconnue du serveur et illisible : refusée')
  section('relevés plateforme et ventes sans lignes : acceptés ; déjà connues du serveur : exists avant toute validation ; > 100 lignes refusé')
}

// ── 10. révocation ──────────────────────────────────────────────────────────
{
  const b = await pair({ name: 'Caisse 2' })
  assert.equal(b.status, 201)
  const T2 = b.json.token
  const D2 = b.json.deviceId
  assert.equal((await call('GET', '/api/till/ping', { token: T2 })).status, 200)

  const list = await call('GET', '/api/manager/till-devices', { token: manager.jwt })
  assert.equal(list.status, 200)
  assert.ok(list.json.devices.length >= 3)
  assert.ok(!list.text.includes(T2) && !list.text.includes('tokenHash'), 'jamais de jeton ni de hash dans la liste')

  assert.equal((await call('POST', `/api/manager/till-devices/${D2}/revoke`)).status, 401, 'sans jeton')
  assert.equal((await call('POST', `/api/manager/till-devices/${D2}/revoke`, { token: staff.jwt })).status, 403, 'le personnel ne révoque pas')
  assert.equal((await call('POST', `/api/manager/till-devices/${D2}/revoke`, { token: T2 })).status, 401, 'une caisse ne se révoque pas avec son jeton')
  assert.equal((await call('POST', '/api/manager/till-devices/pas-un-id/revoke', { token: manager.jwt })).status, 404)
  assert.equal((await call('POST', `/api/manager/till-devices/${hex()}/revoke`, { token: manager.jwt })).status, 404)
  assert.equal((await call('GET', '/api/till/ping', { token: T2 })).status, 200, 'les refus n’ont rien révoqué')

  const rev = await call('POST', `/api/manager/till-devices/${D2}/revoke`, { token: manager.jwt })
  assert.equal(rev.status, 200)
  assert.equal(rev.json.ok, true)
  assert.equal(rev.json.revokedBy, 'manager@test.local')
  const first = (await col('tilldevices').findOne({ _id: oid(D2) })).revokedAt
  assert.ok(first)
  const ping = await call('GET', '/api/till/ping', { token: T2 })
  assert.equal(ping.status, 401)
  assert.equal(ping.json.code, 'device_revoked')
  const pushed = await push(T2, [{ kind: 'order', key: 'k', doc: mkOrder() }])
  assert.equal(pushed.status, 401)
  assert.equal(pushed.json.code, 'device_revoked')
  await call('POST', `/api/manager/till-devices/${D2}/revoke`, { token: manager.jwt })
  assert.equal(+(await col('tilldevices').findOne({ _id: oid(D2) })).revokedAt, +first, 'idempotent : la première date reste')
  assert.equal((await call('GET', '/api/till/ping', { token: TOKEN })).status, 200, 'l’autre caisse n’est pas touchée')
  section('révocation (route manager) : 401 device_revoked, idempotente, réservée aux managers, l’autre caisse intacte')

  // The script, against the same local database only.
  const c = await pair({ name: 'Caisse script' })
  const env = { ...process.env, MONGO_URL: MONGO, JWT_SECRET: SECRET }
  // Asynchronous on purpose: a blocked event loop lets idle keep-alive sockets die under the next fetch.
  const run = (args) =>
    new Promise((resolve) =>
      execFile(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/revoke-till-device.ts', ...args], { env, encoding: 'utf8' }, (err, stdout, stderr) =>
        resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
      )
    )
  const listed = await run(['--list'])
  assert.equal(listed.status, 0, listed.stderr)
  assert.ok(listed.stdout.includes(c.json.deviceId))
  assert.ok(!listed.stdout.includes(c.json.token), 'le script n’affiche jamais un jeton')
  const done = await run([c.json.deviceId])
  assert.equal(done.status, 0, done.stderr)
  assert.match(done.stdout, /1 caisse\(s\) révoquée\(s\)/)
  const gone = await call('GET', '/api/till/ping', { token: c.json.token })
  assert.equal(gone.json.code, 'device_revoked')
  assert.match((await run([c.json.deviceId])).stdout, /Déjà révoquée/)
  assert.notEqual((await run(['pas-un-id'])).status, 0)
  section('script revoke-till-device : --list sans jeton, révocation, idempotent, id invalide refusé')
}

// ── 11. limites de débit ────────────────────────────────────────────────────
{
  // Per email: 5 attempts (counted before the password is checked), then 429.
  keepLimits = true
  for (let i = 0; i < 5; i++) assert.equal((await pair({ email: 'lock@test.local', password: 'non' })).status, 401)
  const locked = await pair({ email: 'lock@test.local', password: 'non' })
  assert.equal(locked.status, 429)
  assert.equal(locked.json.code, 'rate_limited')
  assert.ok(Number(locked.headers.get('retry-after')) >= 1)
  assert.equal((await pair({ email: 'manager@test.local', password: 'manager-pass', name: 'Après verrou' })).status, 201, 'un autre compte n’est pas verrouillé')
  keepLimits = false

  // Per device: 120 requests a minute.
  const d = await pair({ name: 'Caisse débit' })
  const statuses = []
  for (let i = 0; i < 130; i++) statuses.push((await call('GET', '/api/till/ping', { token: d.json.token, free: true })).status)
  assert.ok(statuses.slice(0, 100).every((s) => s === 200))
  assert.ok(statuses.includes(429), 'la limite par caisse mord')
  assert.equal(statuses.filter((s) => s === 200).length <= 121, true)
  assert.equal((await call('GET', '/api/till/ping', { token: TOKEN })).status, 200, 'la limite est par caisse')

  // Per address: 30 pairing attempts per 15 minutes.
  await col('tillratelimits').deleteMany({})
  const codes = []
  // The left-most entries are the client's own claim; only the right-most (the proxy's) counts.
  for (let i = 0; i < 34; i++) codes.push((await pair({ email: `x${i}@test.local`, password: 'non' }, { 'x-forwarded-for': `spoof-${i}, 8.8.8.8` })).status)
  assert.ok(codes.includes(429), 'la limite par adresse mord')
  assert.equal(codes.filter((c) => c === 401).length, 30)
  await col('tillratelimits').deleteMany({})
  section('limites de débit : par e-mail (5 échecs), par caisse (120/min), par adresse (30 essais / 15 min)')
}

// ── 13. sécurité : plateformes, pairage, durée de vie, CORS ──────────────────
{
  // H1: the payouts screen is for staff, manager and admin — not anonymous, not a rider, not a caisse token.
  assert.equal((await call('GET', '/api/platform-payouts')).status, 401, 'GET anonyme refusé')
  assert.equal((await call('GET', '/api/platform-payouts', { token: TOKEN })).status, 401, 'jeton de caisse refusé')
  assert.equal((await call('GET', '/api/platform-payouts', { token: rider.jwt })).status, 403, 'livreur refusé')
  assert.equal((await call('GET', '/api/platform-payouts', { token: staff.jwt })).status, 200, 'staff : lecture ok (la caisse en ligne)')
  assert.equal((await call('GET', '/api/platform-payouts', { token: manager.jwt })).status, 200)
  assert.equal((await call('POST', '/api/platform-payouts', { body: { orderIds: [hex()] } })).status, 401)
  assert.equal((await call('POST', '/api/platform-payouts', { token: rider.jwt, body: { orderIds: [hex()] } })).status, 403, 'livreur : écriture refusée')
  const staffPost = await call('POST', '/api/platform-payouts', { token: staff.jwt, body: {} })
  assert.equal(staffPost.status, 400, 'staff : écriture permise (la caisse en ligne règle les plateformes)')
  assert.equal((await call('DELETE', `/api/platform-payouts/${hex()}`)).status, 401)
  assert.equal((await call('DELETE', `/api/platform-payouts/${hex()}`, { token: rider.jwt })).status, 403)
  section('plateformes : GET/POST/DELETE refusés sans session, au livreur et au jeton de caisse ; staff, manager, admin gardent l’accès')

  // L1: no CORS on the sync API, while the rest of /api keeps its own.
  const pre = await fetch(BASE + '/api/till/ping', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } })
  assert.equal(pre.headers.get('access-control-allow-origin'), null, 'pas de CORS sur /api/till')
  const ping = await call('GET', '/api/till/ping', { token: TOKEN, headers: { origin: 'https://evil.example' } })
  assert.equal(ping.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(BASE + '/api/auth/me', { method: 'OPTIONS' })).headers.get('access-control-allow-origin'), '*', 'le reste de /api est inchangé')
  section('CORS : aucun en-tête sur /api/till/*, inchangé ailleurs')

  // M4: the attempt is counted before the password is checked, and a success gives it back.
  const locky = await mkUser('Locky', 'locky@test.local', 'manager', 'locky-pass')
  void locky
  await col('tillratelimits').deleteMany({})
  keepLimits = true
  for (let i = 0; i < 5; i++) assert.equal((await pair({ email: 'locky@test.local', password: 'non', name: 'x' })).status, 401)
  const stillLocked = await pair({ email: 'locky@test.local', password: 'locky-pass', name: 'x' })
  assert.equal(stillLocked.status, 429, 'verrouillé : même le bon mot de passe est refusé (compté avant bcrypt)')
  await mkUser('Locky2', 'locky2@test.local', 'manager', 'locky2-pass')
  for (let i = 0; i < 4; i++) assert.equal((await pair({ email: 'locky2@test.local', password: 'non', name: 'x' })).status, 401)
  assert.equal((await pair({ email: 'locky2@test.local', password: 'locky2-pass', name: 'Locky2' })).status, 201, '5e essai juste : accepté')
  for (let i = 0; i < 5; i++) assert.equal((await pair({ email: 'locky2@test.local', password: 'non', name: 'x' })).status, 401, 'le succès a remis le compteur à zéro')
  keepLimits = false

  // M4: the client address. The host's own header wins; otherwise only the right-most X-Forwarded-For entry counts.
  await col('tillratelimits').deleteMany({})
  keepLimits = true
  const viaVercel = []
  for (let i = 0; i < 32; i++) viaVercel.push((await pair({ email: `v${i}@test.local`, password: 'non' }, { 'x-vercel-forwarded-for': '7.7.7.7', 'x-forwarded-for': `spoof-${i}` })).status)
  assert.equal(viaVercel.filter((c) => c === 401).length, 30)
  assert.ok(viaVercel.slice(30).every((c) => c === 429), 'x-vercel-forwarded-for fait foi, pas le X-Forwarded-For envoyé par le client')
  assert.equal((await pair({ email: 'v99@test.local', password: 'non' }, { 'x-vercel-forwarded-for': '7.7.7.8' })).status, 401, 'une autre adresse a son propre compteur')
  keepLimits = false
  section('pairage : tentative comptée avant bcrypt et remise à zéro au succès ; adresse = x-vercel-forwarded-for, sinon l’entrée de droite du X-Forwarded-For')

  // M4: at most 5 pairings an hour per user.
  await col('tilldevices').updateMany({}, { $set: { revokedAt: new Date(), revokedBy: 'test' } })
  await col('tillratelimits').deleteMany({})
  keepLimits = true
  const hourly = []
  for (let i = 0; i < 6; i++) hourly.push((await pair({ name: `Horaire ${i}` })).status)
  assert.deepEqual(hourly, [201, 201, 201, 201, 201, 429], '5 appairages par heure et par utilisateur')
  keepLimits = false
  assert.equal((await pair({ email: 'admin@test.local', password: 'admin-pass', name: 'Autre utilisateur' })).status, 201, 'un autre utilisateur a son propre quota')
  section('pairage : 5 appairages par heure et par utilisateur')

  // M4: the login route is rate-limited too, before bcrypt.
  await col('tillratelimits').deleteMany({})
  const login = (email, password) => call('POST', '/api/auth/login', { body: { email, password } })
  for (let i = 0; i < 10; i++) assert.equal((await login('nobody@test.local', 'non')).status, 401)
  const lim = await login('nobody@test.local', 'non')
  assert.equal(lim.status, 429)
  assert.ok(Number(lim.headers.get('retry-after')) >= 1)
  assert.equal((await login('manager@test.local', 'manager-pass')).status, 200, 'un autre compte se connecte')
  for (let i = 0; i < 4; i++) assert.equal((await login('manager@test.local', 'non')).status, 401)
  assert.equal((await login('manager@test.local', 'manager-pass')).status, 200)
  for (let i = 0; i < 9; i++) assert.equal((await login('manager@test.local', 'non')).status, 401, 'la connexion réussie a remis le compteur à zéro')
  section('connexion : limitée par e-mail (10 essais / 15 min, comptés avant bcrypt), remise à zéro au succès')

  // M5: idle devices, repeated installations, closed accounts.
  await col('tillratelimits').deleteMany({})
  const idle = await pair({ name: 'Inactive' })
  assert.equal((await call('GET', '/api/till/ping', { token: idle.json.token })).status, 200)
  await col('tilldevices').updateOne({ _id: oid(idle.json.deviceId) }, { $set: { lastSeenAt: new Date(Date.now() - 100 * 86_400_000) } })
  const stale = await call('GET', '/api/till/ping', { token: idle.json.token })
  assert.equal(stale.status, 401)
  assert.equal(stale.json.code, 'device_revoked')
  assert.equal(stale.json.reason, 'idle_90_days')
  const never = await pair({ name: 'Jamais vue' })
  await col('tilldevices').updateOne({ _id: oid(never.json.deviceId) }, { $set: { pairedAt: new Date(Date.now() - 100 * 86_400_000), lastSeenAt: null } })
  assert.equal((await call('GET', '/api/till/ping', { token: never.json.token })).json.reason, 'idle_90_days', 'jamais vue depuis l’appairage : même règle')
  const recent = await pair({ name: 'Récente' })
  await col('tilldevices').updateOne({ _id: oid(recent.json.deviceId) }, { $set: { lastSeenAt: new Date(Date.now() - 80 * 86_400_000) } })
  assert.equal((await call('GET', '/api/till/ping', { token: recent.json.token })).status, 200, '80 jours : encore bon')

  const first = await pair({ name: 'Install 1', installId: 'install-aaaaaaaa' })
  const other = await pair({ name: 'Autre install', installId: 'install-bbbbbbbb' })
  const second = await pair({ name: 'Install 1 bis', installId: 'install-aaaaaaaa' })
  assert.equal(second.status, 201)
  assert.equal((await call('GET', '/api/till/ping', { token: first.json.token })).json.code, 'device_revoked', 'même installation : l’ancien appareil est révoqué')
  assert.equal((await call('GET', '/api/till/ping', { token: second.json.token })).status, 200)
  assert.equal((await call('GET', '/api/till/ping', { token: other.json.token })).status, 200, 'une autre installation n’est pas touchée')
  assert.equal((await pair({ installId: 'x' })).status, 400, 'installId invalide')

  const pairWith = async (email, password) => (await pair({ email, password, name: `Compte ${email}` })).json
  const accounts = {}
  for (const key of ['off', 'demoted', 'pwd', 'del', 'calm']) {
    await mkUser(key, `${key}@test.local`, 'manager', `${key}-pass`)
    accounts[key] = { id: String((await col('users').findOne({ email: `${key}@test.local` }))._id), device: await pairWith(`${key}@test.local`, `${key}-pass`) }
  }
  const put = (key, body) => call('PUT', `/api/users/${accounts[key].id}`, { token: boss.jwt, body })
  const alive = async (key) => (await call('GET', '/api/till/ping', { token: accounts[key].device.token })).status
  for (const key of Object.keys(accounts)) assert.equal(await alive(key), 200)
  assert.equal((await put('calm', { name: 'Nouveau nom' })).status, 200)
  assert.equal(await alive('calm'), 200, 'une modification anodine ne révoque rien')
  assert.equal((await put('off', { isActive: false })).status, 200)
  assert.equal(await alive('off'), 401, 'compte désactivé : caisses révoquées')
  assert.equal((await put('demoted', { role: 'staff' })).status, 200)
  assert.equal(await alive('demoted'), 401, 'compte rétrogradé sous manager : caisses révoquées')
  assert.equal((await put('pwd', { newPassword: 'nouveau-secret' })).status, 200)
  assert.equal(await alive('pwd'), 401, 'mot de passe changé : caisses révoquées')
  assert.equal((await call('DELETE', `/api/users/${accounts.del.id}`, { token: boss.jwt })).status, 200)
  assert.equal(await alive('del'), 401, 'compte supprimé : caisses révoquées')
  assert.equal(await alive('calm'), 200)
  section('durée de vie : inactive 90 jours, même installId, compte désactivé / rétrogradé / mot de passe changé / supprimé')
}

// ── 14. comptes : seul un admin crée et édite sans limite ───────────────────
{
  const admin = boss
  const mgr = manager
  const create = (token, body) => call('POST', '/api/users', { token, body })
  const edit = (token, id, body) => call('PUT', `/api/users/${id}`, { token, body })
  const base = (over = {}) => ({ name: 'Nouveau', email: `n${hex().slice(0, 8)}@test.local`, password: 'secret-pass', phone: '1', ...over })
  const roleOf = async (id) => (await col('users').findOne({ _id: oid(id) })).role

  // Who may call at all.
  assert.equal((await create(undefined, base())).status, 401, 'anonyme refusé')
  assert.equal((await create(TOKEN, base())).status, 401, 'jeton de caisse refusé')
  assert.equal((await create(staff.jwt, base({ role: 'admin' }))).status, 403, 'staff : refusé (c’était l’escalade)')
  assert.equal((await create(rider.jwt, base())).status, 403)
  assert.equal((await edit(staff.jwt, staff.id, { role: 'admin' })).status, 403, 'staff ne se promeut pas')
  assert.equal(await roleOf(staff.id), 'staff')
  assert.equal((await call('GET', '/api/users', { token: staff.jwt })).status, 403)
  assert.equal((await call('GET', '/api/users')).status, 401)

  // A manager: staff and delivery only.
  assert.equal((await create(mgr.jwt, base({ role: 'admin' }))).status, 403, 'manager ne crée pas d’admin')
  assert.equal((await create(mgr.jwt, base({ role: 'manager' }))).status, 403, 'ni de manager')
  assert.equal((await create(mgr.jwt, base({ role: 'nimportequoi' }))).status, 403)
  const s1 = await create(mgr.jwt, base({ role: 'staff' }))
  assert.equal(s1.status, 201, JSON.stringify(s1.json))
  assert.equal(s1.json.password, undefined, 'jamais de mot de passe dans la réponse')
  const d1 = await create(mgr.jwt, base({ role: 'delivery' }))
  assert.equal(d1.status, 201)
  const dflt = await create(mgr.jwt, base())
  assert.equal(dflt.status, 201)
  assert.equal(dflt.json.role, 'staff', 'rôle par défaut : staff')
  assert.equal((await create(mgr.jwt, { ...base(), password: undefined })).status, 400)
  // Mass assignment: nothing but the known fields is copied.
  const ma = await create(mgr.jwt, { ...base({ role: 'staff' }), isActive: false, _id: hex(), isAdmin: true })
  assert.equal(ma.status, 201)
  const maRow = await col('users').findOne({ email: ma.json.email })
  assert.equal(maRow.isActive, true)
  assert.equal(maRow.isAdmin, undefined)

  assert.equal((await edit(mgr.jwt, s1.json._id, { name: 'Renommé', role: 'delivery' })).status, 200, 'manager édite un staff')
  assert.equal(await roleOf(s1.json._id), 'delivery')
  assert.equal((await edit(mgr.jwt, s1.json._id, { role: 'manager' })).status, 403, 'manager ne promeut personne manager')
  assert.equal((await edit(mgr.jwt, s1.json._id, { role: 'admin' })).status, 403)
  assert.equal(await roleOf(s1.json._id), 'delivery')
  const otherMgr = await mkUser('Autre manager', 'autre-manager@test.local', 'manager', 'am-pass')
  assert.equal((await edit(mgr.jwt, otherMgr.id, { name: 'Pris' })).status, 403, 'manager n’édite pas un autre manager')
  assert.equal((await edit(mgr.jwt, otherMgr.id, { newPassword: 'pris-le-compte' })).status, 403)
  assert.equal((await edit(mgr.jwt, admin.id, { newPassword: 'pris-le-compte' })).status, 403, 'ni un admin')
  assert.equal((await edit(mgr.jwt, admin.id, { isActive: false })).status, 403)
  assert.equal((await col('users').findOne({ _id: oid(admin.id) })).isActive, true)
  // Own account: profile and password yes, role / email / active flag no.
  assert.equal((await edit(mgr.jwt, mgr.id, { role: 'staff' })).status, 403, 'manager ne change pas son propre rôle')
  assert.equal((await edit(mgr.jwt, mgr.id, { role: 'admin' })).status, 403)
  assert.equal((await edit(mgr.jwt, mgr.id, { isActive: false })).status, 403)
  assert.equal((await edit(mgr.jwt, mgr.id, { email: 'autre@test.local' })).status, 403)
  assert.equal(await roleOf(mgr.id), 'manager')
  assert.equal((await edit(mgr.jwt, mgr.id, { name: 'Manager', phone: '2', role: 'manager', email: 'manager@test.local' })).status, 200, 'le formulaire qui renvoie les valeurs actuelles passe')
  assert.equal((await edit(mgr.jwt, hex(), { name: 'x' })).status, 404)
  assert.equal((await edit(mgr.jwt, 'pas-un-id', { name: 'x' })).status, 404)
  assert.equal((await edit(mgr.jwt, s1.json._id, { role: 'nimportequoi' })).status, 400)

  // An admin manages everyone.
  const a1 = await create(admin.jwt, base({ role: 'admin' }))
  assert.equal(a1.status, 201, 'un admin crée un admin')
  assert.equal((await create(admin.jwt, base({ role: 'manager' }))).status, 201)
  assert.equal((await edit(admin.jwt, s1.json._id, { role: 'manager' })).status, 200)
  assert.equal(await roleOf(s1.json._id), 'manager')
  assert.equal((await edit(admin.jwt, otherMgr.id, { name: 'Renommé par admin' })).status, 200)
  assert.equal((await call('GET', '/api/users', { token: admin.jwt })).status, 200)
  assert.equal((await call('GET', '/api/users', { token: mgr.jwt })).status, 200)

  // Delete: same rules, never oneself.
  const victim = await create(mgr.jwt, base({ role: 'staff' }))
  assert.equal((await call('DELETE', `/api/users/${victim.json._id}`, { token: staff.jwt })).status, 403)
  assert.equal((await call('DELETE', `/api/users/${otherMgr.id}`, { token: mgr.jwt })).status, 403, 'manager ne supprime pas un manager')
  assert.equal((await call('DELETE', `/api/users/${admin.id}`, { token: mgr.jwt })).status, 403)
  assert.equal((await call('DELETE', `/api/users/${mgr.id}`, { token: mgr.jwt })).status, 403, 'personne ne supprime son propre compte')
  assert.equal((await call('DELETE', `/api/users/${victim.json._id}`, { token: mgr.jwt })).status, 200)
  assert.equal(await col('users').countDocuments({ _id: oid(victim.json._id) }), 0)
  assert.equal(await col('users').countDocuments({ _id: oid(otherMgr.id) }), 1)
  section('comptes : création et édition réservées aux admin/manager (rôle lu en base) ; manager limité à staff et delivery, jamais son rôle ; admin sans limite ; champs connus seulement')
}

// ── 12. rien d'autre n'a bougé ──────────────────────────────────────────────
{
  const none = await col('orders').findOne({ 'customer.name': 'Vrai Client', author: { $exists: true } })
  assert.equal(none, null)
  const applied = await col('tillapplieds').countDocuments({})
  assert.ok(applied > 0)
  section('journal : le registre des envois non rejouables est tenu')
}

console.log('\nTout est vert : synchro caisse -> serveur conforme.')
passed = 1
await conn.close()
process.exit(passed ? 0 : 1)
