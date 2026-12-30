import type { KitchenItem } from './model'

type Drawn = Pick<KitchenItem, 'label' | 'art' | 'color'>

/** Le contenu d'un `<svg viewBox="0 0 60 60">`. `id` doit être unique dans la page. */
export function iconSvg(kind: 'm' | 's' | 'e', item: Drawn, id: number): string
/** Le contenu d'un `<svg viewBox="0 0 540 600">` : la composition en coupe. */
export function foodSvg(base: 'tacos' | 'burrito', size: number, meats: Drawn[], sauces: Drawn[], extras: [Drawn, number][]): string
export function esc(s: unknown): string
