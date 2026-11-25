import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { connectDB } from '@/lib/mongodb'
import { User } from '@/lib/models/User'
import { signToken } from '@/lib/auth'
import { clientIp } from '@/lib/till/http'
import { hashKey, hit, reset } from '@/lib/till/rateLimit'

// Attempts are counted before the password is hashed-compared, per address and per email.
const WINDOW_SEC = 15 * 60
const PER_IP = 60
const PER_EMAIL = 10

const tooMany = (retryAfter: number) =>
  NextResponse.json({ error: 'Trop de tentatives, réessayez plus tard', code: 'rate_limited', retryAfter }, { status: 429, headers: { ...CORS, 'Retry-After': String(retryAfter) } })

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS })
}

export async function POST(req: NextRequest) {
  try {
    await connectDB()
    const { email, password } = await req.json()

    // No address known (no proxy header): the per-address limit would be one bucket for everybody, so it is skipped.
    const addr = clientIp(req)
    if (addr !== 'unknown') {
      const byIp = await hit(`login-ip:${addr}`, PER_IP, WINDOW_SEC)
      if (!byIp.ok) return tooMany(byIp.retryAfter)
    }
    const emailKey = `login-email:${hashKey(String(email ?? '').toLowerCase())}`
    const byEmail = await hit(emailKey, PER_EMAIL, WINDOW_SEC)
    if (!byEmail.ok) return tooMany(byEmail.retryAfter)

    const user = await User.findOne({ email: email.toLowerCase(), isActive: true })
    if (!user) return NextResponse.json({ error: 'Identifiants invalides' }, { status: 401, headers: CORS })

    const valid = await bcrypt.compare(password, user.password)
    if (!valid) return NextResponse.json({ error: 'Identifiants invalides' }, { status: 401, headers: CORS })

    await reset(emailKey, WINDOW_SEC)
    const token = signToken({ userId: user._id.toString(), email: user.email, role: user.role })

    const res = NextResponse.json(
      { token, user: { id: user._id, name: user.name, email: user.email, role: user.role } },
      { headers: CORS }
    )
    res.cookies.set('token', token, { httpOnly: true, maxAge: 60 * 60 * 24 * 7 })
    return res
  } catch {
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500, headers: CORS })
  }
}
