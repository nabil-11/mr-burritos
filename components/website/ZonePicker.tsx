'use client'

import { useState } from 'react'
import { DELIVERY_ZONES, FREE_DELIVERY_FROM } from '@/lib/commerce'
import { formatDTShort } from '@/lib/format'

/** « On livre chez vous ? » : le quartier touché, son prix en grand. Les mêmes zones que le panier. */
export default function ZonePicker() {
  const [id, setId] = useState(DELIVERY_ZONES[0].id)
  const zone = DELIVERY_ZONES.find((z) => z.id === id) ?? DELIVERY_ZONES[0]
  return (
    <div className="wrap">
      <div>
        <h2>On livre chez vous&nbsp;?</h2>
        <p style={{ marginTop: 12, fontSize: 18 }}>Choisissez votre quartier, le prix ne bougera plus.</p>
        <div className="zones" role="group" aria-label="Votre quartier">
          {DELIVERY_ZONES.map((z) => (
            <button key={z.id} type="button" aria-pressed={z.id === id} onClick={() => setId(z.id)}>
              {z.label}
            </button>
          ))}
        </div>
      </div>
      <div className="fee" aria-live="polite">
        <b className={zone.confirmByPhone ? 'word' : undefined}>{zone.confirmByPhone ? 'On vous appelle' : formatDTShort(zone.fee)}</b>
        <p>
          {zone.confirmByPhone
            ? 'Le prix est confirmé par téléphone, avant de préparer.'
            : FREE_DELIVERY_FROM !== null
              ? `Et offerte dès ${formatDTShort(FREE_DELIVERY_FROM)} de commande, remise déduite.`
              : 'Payez à la réception.'}
        </p>
      </div>
    </div>
  )
}
