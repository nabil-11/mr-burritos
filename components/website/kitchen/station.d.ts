/** Ce que le composeur montre au plan de travail 3D : des positions dans ses listes, jamais des prix. */
export interface StationState {
  base: 'tacos' | 'burrito'
  /** 0 = M, 1 = XL, 2 = XXL. */
  size: number
  /** Une entrée par portion. */
  meats: number[]
  sauces: number[]
  /** Position de l'extra → nombre de portions. */
  extras: Record<number, number>
}

export interface Station {
  sync(state: StationState): void
  /** Photo de la composition en cours, pour le panier (data URL). */
  shot(): string
  /** Emballe la composition ; `label` est écrit sur l'étiquette. */
  pack(label: string): void
  dispose(): void
  dbg(): { items: string[]; t: number; flying: number; packing: boolean; vis: boolean; drag: boolean }
}

export type StationSound = 'drop' | 'squirt' | 'roll' | 'sizzle' | 'paper' | 'done'

/** null quand l'appareil n'a pas de 3D : le dessin à plat reste en place. */
export function mountStation(options: {
  box: HTMLElement
  logo: string
  /** Pour chaque article affiché, le dessin qui le représente. */
  tables: { meats: number[]; extras: number[]; sauces: { color: string; cap: string }[] }
  /** Famille de la police manuscrite, telle que next/font l'a nommée. */
  font: string
  /** Quand la première image peut s'afficher ; jusque-là, le dessin à plat reste en place. */
  onReady?: (station: Omit<Station, 'dispose'>) => void
  sfx?: (sound: StationSound) => void
}): Station | null
