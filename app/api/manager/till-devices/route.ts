import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/mongodb'
import { TillDevice } from '@/lib/models/TillDevice'
import { failJson, requireManager } from '@/lib/managerAuth'

/**
 * GET /api/manager/till-devices — the paired caisses, newest first, revoked
 * ones included (so one can see what a revoked caisse once was). Never any
 * token or hash.
 */
export async function GET(req: NextRequest) {
  try {
    const who = await requireManager(req)
    if (who instanceof Response) return who
    await connectDB()
    const rows = (await TillDevice.find({})
      .select('name pairedBy pairedAt lastSeenAt revokedAt revokedBy caps installId')
      .sort({ pairedAt: -1 })
      .limit(100)
      .lean()) as {
      _id: unknown
      name: string
      pairedBy?: { email?: string }
      pairedAt?: Date
      lastSeenAt?: Date | null
      revokedAt?: Date | null
      revokedBy?: string
      caps?: { menu?: boolean }
      installId?: string
    }[]
    return NextResponse.json(
      {
        devices: rows.map((d) => ({
          id: String(d._id),
          name: d.name,
          pairedBy: d.pairedBy?.email ?? '',
          pairedAt: d.pairedAt ?? null,
          lastSeenAt: d.lastSeenAt ?? null,
          revokedAt: d.revokedAt ?? null,
          revokedBy: d.revokedBy ?? '',
          caps: { menu: d.caps?.menu === true },
          installId: d.installId ?? '',
        })),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch {
    return failJson(500, 'server_error', 'Erreur serveur')
  }
}
