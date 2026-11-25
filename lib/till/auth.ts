import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Types } from 'mongoose'
import { connectDB } from '@/lib/mongodb'
import { TillDevice } from '@/lib/models/TillDevice'
import { tillFail, tooMany } from './http'
import { hit } from './rateLimit'

/**
 * Le jeton d'une caisse appairée : `mbt_<idAppareil en hex>_<base64url de 32 octets>`.
 *
 * Ce n'est pas un JWT et ne le deviendra pas : `requireAuth`, `requireManager`
 * et tout ce qui lit un jeton de session le refusent (la signature ne
 * s'évalue pas), et inversement ce fichier ne lit jamais un JWT. Il n'est
 * utilisé QUE par /api/till/* ; aucune route existante ne l'importe.
 *
 * Seul le sha256 est conservé. Le jeton ne vit que dans la réponse de
 * l'appairage et dans le coffre de la caisse.
 */

export const TOKEN_RE = /^mbt_([a-f0-9]{24})_([A-Za-z0-9_-]{43})$/

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export function newToken(deviceId: Types.ObjectId) {
  const token = `mbt_${deviceId.toHexString()}_${randomBytes(32).toString('base64url')}`
  return { token, hash: hashToken(token) }
}

export interface TillDeviceAuth {
  _id: Types.ObjectId
  id: string
  name: string
  pairedAt: Date
  caps: { menu: boolean }
}

/** Requests per minute a paired device may make (all /api/till routes together). */
export const DEVICE_RATE_PER_MIN = 120
/** lastSeenAt is refreshed at most this often: a heartbeat must not be a write per request. */
const SEEN_EVERY_MS = 60_000
/** A caisse unseen for this long is refused: its token has been in a drawer, not in use. */
export const IDLE_LIMIT_MS = 90 * 86_400_000

/**
 * Who is calling: a paired, non-revoked, recently seen device, or a Response to return.
 * 401 `unauthorized` (missing, malformed, unknown or forged token),
 * 401 `device_revoked` (revoked, or idle for more than 90 days: `reason: "idle_90_days"`),
 * 429 `rate_limited`. A database failure is thrown.
 */
export async function requireTillDevice(req: Request): Promise<TillDeviceAuth | Response> {
  const header = req.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const match = TOKEN_RE.exec(token)
  if (!match) return tillFail(401, 'unauthorized', 'Jeton de caisse manquant ou invalide')

  await connectDB()
  const device = (await TillDevice.findById(match[1])
    .select('name tokenHash revokedAt lastSeenAt pairedAt caps')
    .lean()) as {
    _id: Types.ObjectId
    name: string
    tokenHash: string
    revokedAt?: Date | null
    lastSeenAt?: Date | null
    pairedAt?: Date
    caps?: { menu?: boolean }
  } | null
  const given = Buffer.from(hashToken(token), 'hex')
  const stored = Buffer.from(device?.tokenHash ?? '', 'hex')
  if (!device || stored.length !== given.length || !timingSafeEqual(stored, given)) {
    return tillFail(401, 'unauthorized', 'Jeton de caisse manquant ou invalide')
  }
  if (device.revokedAt) return tillFail(401, 'device_revoked', 'Cette caisse a été révoquée : appairez-la de nouveau')
  const pairedAt = device.pairedAt ? new Date(device.pairedAt) : new Date(0)
  const lastActive = device.lastSeenAt ? new Date(device.lastSeenAt) : pairedAt
  if (Date.now() - lastActive.getTime() > IDLE_LIMIT_MS) {
    return tillFail(401, 'device_revoked', 'Caisse inactive depuis plus de 90 jours : appairez-la de nouveau', { reason: 'idle_90_days' })
  }

  const rate = await hit(`dev:${device._id}`, DEVICE_RATE_PER_MIN, 60)
  if (!rate.ok) return tooMany(rate.retryAfter)

  if (!device.lastSeenAt || Date.now() - new Date(device.lastSeenAt).getTime() > SEEN_EVERY_MS) {
    await TillDevice.updateOne({ _id: device._id, revokedAt: null }, { $set: { lastSeenAt: new Date() } }).catch(() => {})
  }
  return { _id: device._id, id: String(device._id), name: device.name, pairedAt, caps: { menu: device.caps?.menu === true } }
}
