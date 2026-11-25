import mongoose from 'mongoose'
import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { connectDB } from '@/lib/mongodb'
import { User } from '@/lib/models/User'
import { MANAGER_ROLES } from '@/lib/managerAuth'
import { ALL_ROLES, canManageRole, requireUserManager } from '@/lib/staffAuth'
import { revokeTillDevicesOf } from '@/lib/till/revoke'

type Ctx = { params: Promise<{ id: string }> }

const forbidden = () => NextResponse.json({ error: 'Forbidden' }, { status: 403 })

/**
 * Editing an account. An admin may edit anyone; a manager only staff and
 * delivery accounts, and never give one a role above that. A manager may also
 * edit their OWN name, phone and password, but never their own role, email or
 * active flag. Only name, email, phone, role, isActive and newPassword are read
 * from the body.
 */
export async function PUT(req: NextRequest, { params }: Ctx) {
  try {
    const who = await requireUserManager(req)
    if (who instanceof Response) return who
    await connectDB()
    const { id } = await params
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: 'Non trouvé' }, { status: 404 })
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'Requête illisible' }, { status: 400 })

    const target = (await User.findById(id).select('role email isActive').lean()) as { role?: string; email?: string; isActive?: boolean } | null
    if (!target) return NextResponse.json({ error: 'Non trouvé' }, { status: 404 })

    const own = String(id) === String(who._id)
    if (body.role !== undefined && !ALL_ROLES.includes(String(body.role))) return NextResponse.json({ error: 'Rôle invalide' }, { status: 400 })
    if (who.role === 'manager') {
      // A role CHANGE must land on staff or delivery (an unchanged role is a form echoing the current one).
      if (body.role !== undefined && body.role !== target.role && !canManageRole('manager', body.role)) return forbidden()
      if (own) {
        // Own account: profile and password only.
        if (body.role !== undefined && body.role !== target.role) return forbidden()
        if (body.isActive !== undefined && body.isActive !== target.isActive) return forbidden()
        if (body.email !== undefined && String(body.email).toLowerCase() !== String(target.email ?? '').toLowerCase()) return forbidden()
      } else if (!canManageRole('manager', target.role)) {
        return forbidden()
      }
    }

    const updateData: Record<string, unknown> = {}
    for (const key of ['name', 'email', 'phone', 'role', 'isActive']) if (body[key] !== undefined) updateData[key] = body[key]
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
    if (newPassword) updateData.password = await bcrypt.hash(newPassword, 12)

    const user = await User.findByIdAndUpdate(id, updateData, { new: true, runValidators: true }).select('-password')
    if (!user) return NextResponse.json({ error: 'Non trouvé' }, { status: 404 })
    // The caisses this account paired die with what justified them: a closed or demoted
    // account, or a changed password, revokes them.
    if (newPassword || user.isActive === false || !MANAGER_ROLES.includes(String(user.role))) {
      await revokeTillDevicesOf(user._id, 'compte modifié (désactivé, rétrogradé ou mot de passe changé)')
    }
    return NextResponse.json(user)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

/** Deleting follows the same rule as editing, and nobody deletes their own account. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  try {
    const who = await requireUserManager(req)
    if (who instanceof Response) return who
    await connectDB()
    const { id } = await params
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: 'Non trouvé' }, { status: 404 })
    if (String(id) === String(who._id)) return forbidden()
    const target = (await User.findById(id).select('role').lean()) as { role?: string } | null
    if (target && !canManageRole(who.role, target.role)) return forbidden()
    await revokeTillDevicesOf(id, 'compte supprimé')
    await User.findByIdAndDelete(id)
    return NextResponse.json({ success: true })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
