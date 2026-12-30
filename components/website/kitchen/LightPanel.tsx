'use client'

import { memo } from 'react'

const AMBIENCES = [
  ['cuisine', 'Cuisine'],
  ['jour', 'Plein jour'],
  ['soir', 'Soirée'],
] as const

type Range = [name: string, label: string, min: number, max: number, step: number]
const GROUPS: [title: string, ranges: Range[]][] = [
  ['Lumière', [['i', 'Intensité', 0.3, 1.6, 0.01], ['k', 'Couleur', 2.5, 8, 0.1], ['d', 'Direction', 0, 360, 1], ['h', 'Hauteur', 30, 85, 1]]],
  ['Reflets et matières', [['v', 'Environnement', 0, 2, 0.01], ['r', 'Reflets', 0, 1.6, 0.01], ['g', 'Rugosité', 0.4, 1.8, 0.01], ['m', 'Métal', 0, 1, 0.01]]],
  ['Image et ombres', [['e', 'Exposition', 0.6, 1.5, 0.01], ['b', 'Halo', 0, 1, 0.01], ['s', 'Douceur des ombres', 0.2, 2, 0.01], ['o', 'Occlusion ambiante', 0, 1.2, 0.01]]],
]

/**
 * Les réglages de lumière. Tout est piloté par la scène (station.js) : elle
 * montre le bouton quand la 3D est là, remplit les curseurs et retient le
 * choix. `memo` sans propriété : React n'y retouche donc jamais.
 */
export default memo(function LightPanel() {
  return (
    <>
      <button type="button" className="son lumB" id="lumB" aria-expanded="false" aria-controls="lum" aria-label="Régler la lumière" hidden>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.900 4.900l1.800 1.800M17.300 17.300l1.800 1.800M4.900 19.100l1.800-1.800M17.300 6.700l1.800-1.800" />
        </svg>
        <span>Lumière</span>
      </button>
      <div className="lum" id="lum" role="group" aria-label="Lumière de la cuisine" hidden>
        <div className="lh">
          <b>Lumière</b>
          <button type="button" aria-label="Fermer">×</button>
        </div>
        <div className="amb">
          {AMBIENCES.map(([id, label]) => (
            <button key={id} type="button" data-l={id}>{label}</button>
          ))}
        </div>
        {GROUPS.map(([title, ranges], i) => (
          <details key={title} open={i === 0}>
            <summary>{title}</summary>
            <div className="rg">
              {ranges.map(([name, label, min, max, step]) => (
                <label key={name}>
                  {label}
                  <output />
                  <input type="range" name={name} min={min} max={max} step={step} />
                </label>
              ))}
            </div>
          </details>
        ))}
        <button type="button" className="rz" data-rz="">Réglages d’origine</button>
      </div>
    </>
  )
})
