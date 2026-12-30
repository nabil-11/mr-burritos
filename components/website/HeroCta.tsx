'use client'

import { useOpenState } from '@/hooks/useOpenState'

/**
 * Le bouton du hero. Ouvert : « Composer mon tacos, dès 9,35 DT ». Fermé :
 * « Préparer ma commande » — le menu reste ouvert, le panier attend
 * l'ouverture. Tant que l'heure n'est pas connue, le libellé « ouvert » : la
 * page arrive du cache et ne sait pas l'heure qu'il est.
 */
export default function HeroCta({ href, openLabel }: { href: string; openLabel: string }) {
  const state = useOpenState()
  const closed = state !== null && !state.open
  return (
    <a className="go hot" href={href}>
      {closed ? 'Préparer ma commande' : openLabel}
    </a>
  )
}
