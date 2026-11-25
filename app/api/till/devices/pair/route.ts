import { NextRequest } from 'next/server'
import bcrypt from 'bcryptjs'
import { Types } from 'mongoose'
import { connectDB } from '@/lib/mongodb'
import { User } from '@/lib/models/User'
import { TillDevice } from '@/lib/models/TillDevice'
import { MANAGER_ROLES } from '@/lib/managerAuth'
import { newToken } from '@/lib/till/auth'
import { clientIp, readJsonLimited, tillFail, tillJson, tooMany } from '@/lib/till/http'
import { hashKey, hit, reset } from '@/lib/till/rateLimit'

/**
 * POST /api/till/devices/pair — a manager or admin pairs a caisse.
 *
 * Credentials are checked the way /api/auth/login checks them, plus what a
 * login that hands out a long-lived key needs: rate limits (per address and
 * per email, failures counted), the same answer for an unknown email and a
 * wrong password, a role check AFTER the password (a staff account is refused
 * with 403, never given a token), a cap on active devices. The token is in
 * this response and nowhere else, ever.
 */

const WINDOW_SEC = 15 * 60
const PER_IP = 30
const ATTEMPTS_PER_EMAIL = 5
const PAIRINGS_PER_USER_PER_HOUR = 5
const MAX_ACTIVE_DEVICES = 20
const MAX_BODY = 4 * 1024
const INSTALL_ID_RE = /^[A-Za-z0-9._-]{8,64}$/

let dummyHash: string | null = null

export async function POST(req: NextRequest) {
  try {
    await connectDB()

    // No address known (no proxy header): one shared bucket would lock everybody out, so only the per-email and per-user limits apply.
    const addr = clientIp(req)
    if (addr !== 'unknown') {
      const ip = await hit(`pair-ip:${addr}`, PER_IP, WINDOW_SEC)
      if (!ip.ok) return tooMany(ip.retryAfter)
    }

    const read = await readJsonLimited(req, MAX_BODY)
    if (!read.ok) return read.res
    const { name: rawName, email: rawEmail, password, allowMenu, installId: rawInstall } = read.body
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
    if (!name || name.length > 60) return tillFail(400, 'bad_request', 'Nom de caisse requis (60 caractères au plus)')
    if (!email || email.length > 200 || typeof password !== 'string' || !password || password.length > 200) {
      return tillFail(400, 'bad_request', 'E-mail et mot de passe requis')
    }
    if (allowMenu !== undefined && typeof allowMenu !== 'boolean') return tillFail(400, 'bad_request', 'allowMenu : booléen attendu')
    if (rawInstall !== undefined && (typeof rawInstall !== 'string' || !INSTALL_ID_RE.test(rawInstall))) {
      return tillFail(400, 'bad_request', 'installId : 8 à 64 caractères [A-Za-z0-9._-]')
    }

    // The attempt is counted BEFORE the password is checked (bcrypt is the costly part
    // and the guess is what the limit is for); a successful pairing gives it back.
    const attemptKey = `pair-email:${hashKey(email)}`
    const attempt = await hit(attemptKey, ATTEMPTS_PER_EMAIL, WINDOW_SEC)
    if (!attempt.ok) return tooMany(attempt.retryAfter)

    const user = (await User.findOne({ email, isActive: true })
      .select('name email password role')
      .lean()) as { _id: Types.ObjectId; name?: string; email: string; password: string; role?: string } | null
    // A comparison runs even for an unknown email, so timing does not tell them apart.
    dummyHash ??= bcrypt.hashSync('till-pair-dummy', 10)
    const valid = await bcrypt.compare(password, user?.password ?? dummyHash)
    if (!user || !valid) return tillFail(401, 'invalid_credentials', 'Identifiants invalides')
    if (!MANAGER_ROLES.includes(String(user.role))) {
      return tillFail(403, 'forbidden', 'Seul un manager ou un administrateur peut appairer une caisse')
    }

    const perUser = await hit(`pair-user:${user._id}`, PAIRINGS_PER_USER_PER_HOUR, 3600)
    if (!perUser.ok) return tooMany(perUser.retryAfter)

    if ((await TillDevice.countDocuments({ revokedAt: null })) >= MAX_ACTIVE_DEVICES) {
      return tillFail(409, 'too_many_devices', 'Trop de caisses appairées : révoquez-en une')
    }

    const _id = new Types.ObjectId()
    const { token, hash } = newToken(_id)
    const installId = typeof rawInstall === 'string' ? rawInstall : ''
    await TillDevice.create({
      _id,
      name,
      tokenHash: hash,
      installId,
      caps: { menu: allowMenu === true },
      pairedBy: { user: user._id, email: user.email },
      pairedAt: new Date(),
    })
    // The same installation pairing again replaces its earlier device.
    if (installId) {
      await TillDevice.updateMany(
        { installId, revokedAt: null, _id: { $ne: _id } },
        { $set: { revokedAt: new Date(), revokedBy: 'repairing (same installId)' } }
      )
    }
    await reset(attemptKey, WINDOW_SEC)
    return tillJson(
      { deviceId: String(_id), token, name, caps: { menu: allowMenu === true }, serverTime: new Date().toISOString() },
      201
    )
  } catch {
    return tillFail(500, 'server_error', 'Erreur serveur')
  }
}
