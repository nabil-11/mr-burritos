import mongoose from 'mongoose'
import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/mongodb'
import { User } from '@/lib/models/User'
import { getTokenFromRequest } from '@/lib/auth'

/**
 * La garde des routes que le personnel du comptoir utilise aussi (les
 * règlements plateformes : le back-office, la caisse en ligne) : un compte
 * actif de rôle admin, manager ou staff. Un livreur, un jeton de caisse
 * appairée, un compte fermé ou introuvable : refusé. Le rôle vient de la base,
 * jamais du jeton.
 *
 * Même forme d'erreur que `requireAuth` de ces routes : `{ error }`, 401 ou 403.
 */

export const STAFF_ROLES = ['admin', 'manager', 'staff']

export async function requireStaff(req: NextRequest): Promise<{ _id: unknown; role: string; email: string } | Response> {
  const payload = getTokenFromRequest(req)
  const refuse = (status: number, error: string) =>
    NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
  if (!payload || !mongoose.isValidObjectId(payload.userId)) return refuse(401, 'Unauthorized')
  await connectDB()
  const user = await User.findOne({ _id: payload.userId, isActive: true })
    .select('role email')
    .lean<{ _id: unknown; role?: string; email?: string } | null>()
  if (!user) return refuse(401, 'Unauthorized')
  if (!STAFF_ROLES.includes(String(user.role))) return refuse(403, 'Forbidden')
  return { _id: user._id, role: String(user.role), email: String(user.email ?? '') }
}

/**
 * Who may manage accounts: an active admin or manager, role read from the
 * database. What each may do is `canManageRole` below.
 */
export async function requireUserManager(req: NextRequest): Promise<{ _id: unknown; role: 'admin' | 'manager' } | Response> {
  const who = await requireStaff(req)
  if (who instanceof Response) return who
  if (who.role !== 'admin' && who.role !== 'manager') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }
  return { _id: who._id, role: who.role }
}

export const ALL_ROLES = ['admin', 'manager', 'staff', 'delivery']
/** The roles a manager may create or edit: never admin, never another manager. */
export const MANAGER_MAY_MANAGE = ['staff', 'delivery']

/** An admin manages every role; a manager only staff and delivery accounts. */
export const canManageRole = (actor: 'admin' | 'manager', role: unknown) =>
  ALL_ROLES.includes(String(role)) && (actor === 'admin' || MANAGER_MAY_MANAGE.includes(String(role)))
