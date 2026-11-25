import { createHash } from 'node:crypto'
import { TillRateLimit } from '@/lib/models/TillRateLimit'

/**
 * Fenêtres fixes, comptées en base (voir lib/models/TillRateLimit) : valables
 * quel que soit le nombre d'instances du serveur et l'hébergeur.
 */

const bucketOf = (windowSec: number, now = Date.now()) => Math.floor(now / 1000 / windowSec)
const idOf = (key: string, windowSec: number, now = Date.now()) => `${key}:${bucketOf(windowSec, now)}`
const retryAfterOf = (windowSec: number, now = Date.now()) =>
  Math.max(1, (bucketOf(windowSec, now) + 1) * windowSec - Math.floor(now / 1000))

/** A key made of a person-supplied value (an email) is stored hashed. */
export const hashKey = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32)

/** Counts one hit; `ok` is false once the window's count passes `limit`. */
export async function hit(key: string, limit: number, windowSec: number) {
  const now = Date.now()
  const row = (await TillRateLimit.findOneAndUpdate(
    { _id: idOf(key, windowSec, now) },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucketOf(windowSec, now) + 2) * windowSec * 1000) } },
    { upsert: true, returnDocument: 'after' }
  ).lean()) as { count?: number } | null
  const count = row?.count ?? 1
  return { ok: count <= limit, count, retryAfter: retryAfterOf(windowSec, now) }
}

/** Reads the window's count without counting. */
export async function peek(key: string, windowSec: number) {
  const now = Date.now()
  const row = (await TillRateLimit.findOne({ _id: idOf(key, windowSec, now) }).lean()) as { count?: number } | null
  return { count: row?.count ?? 0, retryAfter: retryAfterOf(windowSec, now) }
}

/** Gives the window's attempts back (a successful login clears its failures). */
export async function reset(key: string, windowSec: number) {
  await TillRateLimit.deleteOne({ _id: idOf(key, windowSec) }).catch(() => {})
}
