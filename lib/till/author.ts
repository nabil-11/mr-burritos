import { Schema, type Types } from 'mongoose'

/**
 * Qui a écrit un document venu de la caisse : le type d'appareil, lequel
 * (l'id du TillDevice) et le nom que la caisse a déclaré (caissier). Posé sur
 * tout ce que /api/till/push crée ou modifie, jamais sur ce qui existait déjà.
 */
export interface TillAuthor {
  kind: 'till'
  deviceId: Types.ObjectId
  by: string
}

export const TillAuthorSchema = new Schema(
  {
    kind: { type: String, enum: ['till'], default: 'till' },
    deviceId: { type: Schema.Types.ObjectId, ref: 'TillDevice', required: true },
    by: { type: String, default: '' },
  },
  { _id: false }
)
