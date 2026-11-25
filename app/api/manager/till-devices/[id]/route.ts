import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/mongodb'
import { TillDevice } from '@/lib/models/TillDevice'
import { failJson, requireManager } from '@/lib/managerAuth'
import { readBody } from '@/lib/managerWrite'

type Ctx = { params: Promise<{ id: string }> }

/**
 * PATCH /api/manager/till-devices/[id] — what a paired caisse is allowed to do.
 *
 *   { "caps": { "menu": true | false } }
 *
 * `menu`: may this caisse change the online menu (prices, availability...)?
 * Decided by a manager, when pairing (`allowMenu`) or here later. Bearer only
 * (a write); a revoked device cannot be edited.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  try {
    const who = await requireManager(req, { bearerOnly: true })
    if (who instanceof Response) return who
    const { id } = await params
    if (!/^[a-f0-9]{24}$/.test(id)) return failJson(404, 'not_found', 'Caisse introuvable')
    const body = await readBody(req)
    const caps = body && typeof body.caps === 'object' && body.caps !== null ? (body.caps as Record<string, unknown>) : null
    if (!caps || typeof caps.menu !== 'boolean') return failJson(400, 'bad_request', 'caps.menu : booléen attendu')
    await connectDB()
    const device = (await TillDevice.findOneAndUpdate(
      { _id: id, revokedAt: null },
      { $set: { 'caps.menu': caps.menu } },
      { returnDocument: 'after' }
    )
      .select('name caps')
      .lean()) as { name: string; caps?: { menu?: boolean } } | null
    if (!device) return failJson(404, 'not_found', 'Caisse introuvable ou révoquée')
    return NextResponse.json({ ok: true, id, name: device.name, caps: { menu: device.caps?.menu === true } }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return failJson(500, 'server_error', 'Erreur serveur')
  }
}
