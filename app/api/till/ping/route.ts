import { NextRequest } from 'next/server'
import { requireTillDevice } from '@/lib/till/auth'
import { tillFail, tillJson } from '@/lib/till/http'
import { LIMITS } from '@/lib/till/push'

/**
 * GET /api/till/ping — "is this server reachable, and does it still accept me?"
 * The caisse calls it before a push round and when pairing is in doubt: 200 with the
 * server clock and the push limits, 401 `unauthorized` / `device_revoked` otherwise.
 */
export async function GET(req: NextRequest) {
  try {
    const device = await requireTillDevice(req)
    if (device instanceof Response) return device
    return tillJson({
      ok: true,
      serverTime: new Date().toISOString(),
      deviceId: device.id,
      deviceName: device.name,
      apiVersion: 1,
      limits: LIMITS,
    })
  } catch {
    return tillFail(500, 'server_error', 'Erreur serveur')
  }
}
