import { Schema, model, models } from 'mongoose'

/**
 * Une ligne par changement de carte appliqué depuis une caisse : qui (la caisse,
 * et le nom qu'elle déclare), quoi, avant, après. `priceAlert` marque la ligne
 * qui porte l'alerte « prix modifié » du manager — au plus une par heure.
 */
const TillMenuAuditSchema = new Schema(
  {
    source: { type: String, default: 'till' },
    deviceId: { type: Schema.Types.ObjectId, ref: 'TillDevice', required: true },
    deviceName: { type: String, default: '' },
    claimedBy: { type: String, default: '' },
    claimedAt: { type: Date },
    itemId: { type: String, required: true },
    entity: { type: String, required: true },
    op: { type: String, required: true },
    itemName: { type: String, default: '' },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    at: { type: Date, default: Date.now, index: true },
    priceAlert: { type: Boolean, default: false },
    priceFrom: { type: Number },
    priceTo: { type: Number },
  },
  { versionKey: false }
)

export const TillMenuAudit = models.TillMenuAudit || model('TillMenuAudit', TillMenuAuditSchema)
