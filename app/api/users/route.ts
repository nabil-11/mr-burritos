import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { connectDB } from '@/lib/mongodb'
import { User } from '@/lib/models/User'
import { canManageRole, requireUserManager } from '@/lib/staffAuth'

/**
 * Accounts. Reading and writing them is for an admin or a manager (role read
 * from the database, not from the token); an admin manages every role, a
 * manager only staff and delivery accounts. Only the fields below are read from
 * the body: nothing else is ever copied onto an account.
 */

export async function GET(req: NextRequest) {
  try {
    const who = await requireUserManager(req)
    if (who instanceof Response) return who
    await connectDB()
    const users = await User.find().select('-password').sort({ createdAt: -1 })
    return NextResponse.json(users)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const who = await requireUserManager(req)
    if (who instanceof Response) return who
    await connectDB()
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body.password !== 'string' || !body.password) {
      return NextResponse.json({ error: 'Mot de passe requis' }, { status: 400 })
    }
    const role = body.role === undefined ? 'staff' : body.role
    if (!canManageRole(who.role, role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const hashed = await bcrypt.hash(body.password, 12)
    const user = await User.create({
      name: body.name,
      email: body.email,
      phone: body.phone,
      role,
      password: hashed,
    })
    const { password: _p, ...safe } = user.toObject()
    void _p
    return NextResponse.json(safe, { status: 201 })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Erreur serveur'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
