import { NextRequest } from 'next/server'
import { requireTillDevice } from '@/lib/till/auth'
import { readJsonLimited, tillFail, tillJson } from '@/lib/till/http'
import { LIMITS, processBatch } from '@/lib/till/push'

/**
 * POST /api/till/push — the caisse sends what it recorded.
 *
 *   { batch: [ { kind, key, doc }, … ] }       200 items, 1 MB at most
 *   → 200 { ok, serverTime, results: [ { key, kind, status, … } ] }
 *
 * `status` is created | exists | updated | rejected, one per item, in order. A
 * bad item is rejected on its own line and never fails the batch; only a
 * malformed request does (400/413/415) or a bad token (401). Sending the same
 * batch twice is harmless. The exact contract is in the caisse's integration
 * notes; the rules each kind follows are in lib/till/push.ts.
 */
export async function POST(req: NextRequest) {
  try {
    const device = await requireTillDevice(req)
    if (device instanceof Response) return device

    const read = await readJsonLimited(req, LIMITS.maxBodyBytes)
    if (!read.ok) return read.res
    const batch = read.body.batch
    if (!Array.isArray(batch) || batch.length === 0) {
      return tillFail(400, 'bad_request', 'batch : tableau non vide attendu')
    }
    if (batch.length > LIMITS.maxItems) {
      return tillFail(413, 'batch_too_large', `Au plus ${LIMITS.maxItems} éléments par lot`, { maxItems: LIMITS.maxItems })
    }

    const results = await processBatch(batch, device)
    const count = (s: string) => results.filter((r) => r.status === s).length
    return tillJson({
      ok: true,
      serverTime: new Date().toISOString(),
      counts: { created: count('created'), exists: count('exists'), updated: count('updated'), rejected: count('rejected') },
      results,
    })
  } catch {
    return tillFail(500, 'server_error', 'Erreur serveur')
  }
}
