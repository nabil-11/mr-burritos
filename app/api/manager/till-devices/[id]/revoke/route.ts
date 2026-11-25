import { NextRequest, NextResponse } from 'next/server'
import mongoose from 'mongoose'
import { connectDB } from '@/lib/mongodb'
import { TillDevice } from '@/lib/models/TillDevice'
import { failJson, requireManager } from '@/lib/managerAuth'

type Ctx = { params: Promise<{ id: string }> }

/**
 * POST /api/manager/till-devices/[id]/revoke — cut a caisse off.
 *
 * Bearer only (a write: no cookie). Idempotent: revoking a revoked device
 * keeps its first revocation date. From then on the device's token answers
 * 401 `device_revoked`; what it already pushed stays.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  try {
    const who = await requireManager(req, { bearerOnly: true })
    if (who instanceof Response) return who
    const { id } = await params
    if (!/^[a-f0-9]{24}$/.test(id) || !mongoose.isValidObjectId(id)) return failJson(404, 'not_found', 'Caisse introuvable')
    await connectDB()
    const now = new Date()
    await TillDevice.updateOne({ _id: id, revokedAt: null }, { $set: { revokedAt: now, revokedBy: who.email } })
    const device = (await TillDevice.findById(id).select('name revokedAt revokedBy').lean()) as {
      name: string
      revokedAt?: Date | null
      revokedBy?: string
    } | null
    if (!device) return failJson(404, 'not_found', 'Caisse introuvable')
    return NextResponse.json(
      { ok: true, id, name: device.name, revokedAt: device.revokedAt ?? null, revokedBy: device.revokedBy ?? '' },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch {
    return failJson(500, 'server_error', 'Erreur serveur')
  }
}
