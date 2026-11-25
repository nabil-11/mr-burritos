import { NextResponse } from 'next/server'

/**
 * Les réponses de /api/till/* : toujours en no-store (un jeton, un résultat de
 * synchro ne se mettent jamais en cache), toujours `{ error, code }` en cas de
 * refus. Le code est ce que la caisse lit ; le message est pour un humain.
 */

export const NO_STORE = { 'Cache-Control': 'no-store' }

export const tillJson = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } })

export const tillFail = (
  status: number,
  code: string,
  error: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) => tillJson({ ...extra, error, code }, status, headers)

export const tooMany = (retryAfter: number) =>
  tillFail(429, 'rate_limited', 'Trop de requêtes, réessayez plus tard', { retryAfter }, { 'Retry-After': String(retryAfter) })

/**
 * The caller's address, as far as it can be trusted.
 *  - x-vercel-forwarded-for when the host sets it (it cannot be forged from outside);
 *  - otherwise the right-most X-Forwarded-For entry minus TRUSTED_PROXY_HOPS (default 1):
 *    what the last trusted proxy appended, never what the client wrote at the left;
 *  - no header: 'unknown' (a route handler has no access to the socket address).
 */
export function clientIp(req: Request): string {
  const vercel = req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (vercel) return vercel.slice(0, 64)
  const entries = (req.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
  if (!entries.length) return 'unknown'
  const hops = Math.max(1, Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? '', 10) || 1)
  return entries[Math.max(0, entries.length - hops)].slice(0, 64)
}

/**
 * Reads a JSON object body of at most `max` bytes. The cap is enforced while
 * reading, not after: an oversized or endless body is cut off, never buffered.
 */
export async function readJsonLimited(
  req: Request,
  max: number
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; res: Response }> {
  const type = req.headers.get('content-type') ?? ''
  if (!type.toLowerCase().includes('application/json')) {
    return { ok: false, res: tillFail(415, 'unsupported_media_type', 'Content-Type: application/json requis') }
  }
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) {
    return { ok: false, res: tillFail(413, 'payload_too_large', `Corps limité à ${max} octets`) }
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = req.body?.getReader()
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => {})
        return { ok: false, res: tillFail(413, 'payload_too_large', `Corps limité à ${max} octets`) }
      }
      chunks.push(value)
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return { ok: false, res: tillFail(400, 'bad_json', 'Corps JSON illisible') }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, res: tillFail(400, 'bad_request', 'Un objet JSON est attendu') }
  }
  return { ok: true, body: parsed as Record<string, unknown> }
}
