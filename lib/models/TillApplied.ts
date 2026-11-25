import { Schema, model, models } from 'mongoose'

/**
 * Le registre de ce que la caisse a déjà fait écrire au serveur, pour les
 * envois qui ne sont pas rejouables d'eux-mêmes : un événement de commande, un
 * pointage ou une annulation de versement, un changement de carte.
 *
 * `_id` est l'identité naturelle de l'envoi (« oe:<commande>:cancel »,
 * « mc:<id> »…). L'insérer est la réservation : un second envoi identique
 * trouve la ligne et répond « exists » sans rien refaire. C'est aussi le
 * journal : qui, quand, quoi.
 */
const TillAppliedSchema = new Schema(
  {
    _id: { type: String, required: true },
    kind: { type: String, required: true },
    deviceId: { type: Schema.Types.ObjectId, ref: 'TillDevice', required: true },
    at: { type: Date, default: Date.now },
    summary: { type: String, default: '' },
  },
  { versionKey: false }
)

export const TillApplied = models.TillApplied || model('TillApplied', TillAppliedSchema)
