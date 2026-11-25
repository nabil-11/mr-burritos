/**
 * Mr. Burritos — révoquer une caisse appairée
 * Lance avec : npm run revoke-till-device -- --list
 *              npm run revoke-till-device -- <idAppareil>
 *              npm run revoke-till-device -- --all
 *
 * La base visée est celle de MONGO_URL (l'environnement, sinon .env). Aucun
 * jeton n'est lu ni affiché : on ne voit que le nom, l'id et les dates. Une
 * caisse révoquée répond 401 `device_revoked` à son prochain envoi ; ce
 * qu'elle a déjà poussé reste. Idempotent : révoquer deux fois garde la
 * première date.
 */

import 'dotenv/config'
import mongoose from 'mongoose'
import { connectDB } from '../lib/mongodb'
import { TillDevice } from '../lib/models/TillDevice'

type Row = { _id: unknown; name: string; pairedAt?: Date; lastSeenAt?: Date | null; revokedAt?: Date | null }

const when = (d?: Date | null) => (d ? new Date(d).toISOString() : '-')

async function main() {
  const arg = process.argv[2]
  if (!arg) {
    console.error('Usage : --list | --all | <idAppareil>')
    process.exitCode = 2
    return
  }
  await connectDB()

  if (arg === '--list') {
    const rows = (await TillDevice.find({}).select('name pairedAt lastSeenAt revokedAt').sort({ pairedAt: -1 }).lean()) as Row[]
    if (!rows.length) console.log('Aucune caisse appairée.')
    for (const r of rows) {
      console.log(`${String(r._id)}  ${r.revokedAt ? 'REVOQUEE' : 'active  '}  ${r.name}  appairée ${when(r.pairedAt)}  vue ${when(r.lastSeenAt)}`)
    }
    return
  }

  const filter = arg === '--all' ? { revokedAt: null } : /^[a-f0-9]{24}$/.test(arg) ? { _id: arg, revokedAt: null } : null
  if (!filter) {
    console.error('Identifiant invalide : 24 caractères hexadécimaux attendus.')
    process.exitCode = 2
    return
  }
  const res = await TillDevice.updateMany(filter, { $set: { revokedAt: new Date(), revokedBy: 'script revoke-till-device' } })
  if (arg !== '--all' && !res.matchedCount) {
    const there = await TillDevice.exists({ _id: arg })
    console.log(there ? 'Déjà révoquée.' : 'Caisse introuvable.')
    process.exitCode = there ? 0 : 1
    return
  }
  console.log(`${res.modifiedCount} caisse(s) révoquée(s).`)
}

main()
  .catch((err) => {
    console.error('Échec :', err instanceof Error ? err.message : 'erreur inconnue')
    process.exitCode = 1
  })
  .finally(() => mongoose.disconnect())
