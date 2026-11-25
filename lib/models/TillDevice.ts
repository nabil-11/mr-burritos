import { Schema, model, models } from 'mongoose'

/**
 * Une caisse appairée à ce serveur.
 *
 * Le jeton n'est jamais gardé : seul son sha256 l'est. Perdu, il ne se relit
 * pas — on révoque l'appareil et on appaire de nouveau. Un appareil révoqué
 * garde sa ligne (on sait ce qu'il a écrit) mais son jeton ne sert plus à rien.
 */
const TillDeviceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    tokenHash: { type: String, required: true },
    pairedBy: {
      user: { type: Schema.Types.ObjectId, ref: 'User' },
      email: { type: String, default: '' },
    },
    pairedAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: String, default: '' },
    // Identifiant d'installation que la caisse déclare : appairer de nouveau la même
    // installation révoque l'appareil précédent.
    installId: { type: String, default: '' },
    // Ce que cette caisse a le droit de faire en plus d'envoyer ses ventes.
    // menu : modifier la carte en ligne (décision du manager qui appaire, ou PATCH plus tard).
    caps: { menu: { type: Boolean, default: false } },
  },
  { timestamps: true }
)

export const TillDevice = models.TillDevice || model('TillDevice', TillDeviceSchema)
