import { Schema, model, models } from 'mongoose'

/**
 * Compteurs de limitation de débit, une ligne par fenêtre. En base plutôt qu'en
 * mémoire : l'appairage doit tenir aussi quand le serveur tourne en plusieurs
 * instances, et ne dépend d'aucun hébergeur. Mongo purge les lignes échues.
 */
const TillRateLimitSchema = new Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
)
TillRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const TillRateLimit = models.TillRateLimit || model('TillRateLimit', TillRateLimitSchema)
