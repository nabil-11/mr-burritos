/**
 * La carte telle que le composeur en a besoin : les wraps à composer, et la
 * liste unique de leurs viandes, sauces et suppléments. Tout vient de la base ;
 * ici on ne fait que choisir le dessin qui ressemble à chaque nom. Un article
 * ajouté dans le back-office apparaît donc seul, avec un dessin voisin.
 */
import type { BuilderCategory, BuilderProduct, BuilderSupplement } from '../ProductBuilder'
import type { StationState } from './station'
import { normalizeName } from '@/lib/commerce'
import { lookFor } from '@/lib/foodLayers'
import { groupSupplements } from '@/lib/supplements'

export interface KitchenItem {
  key: string
  label: string
  /** Ce que c'est, en deux mots : « Crispy » ne dit pas que ce sont des nuggets. */
  hint?: string
  /** Le dessin (position dans les tables de la scène). */
  art: number
  color: string
  cap: string
  /** Le supplément à facturer, selon le wrap choisi. */
  bySlug: Record<string, BuilderSupplement>
}

export interface KitchenBase {
  slug: string
  engine: StationState['base']
  category: BuilderCategory
  product: BuilderProduct
  /** M, XL, XXL. */
  sizes: BuilderSupplement[]
}

export interface KitchenModel {
  bases: KitchenBase[]
  meats: KitchenItem[]
  sauces: KitchenItem[]
  extras: KitchenItem[]
}

export interface KitchenState {
  /** Position dans `bases`. */
  base: number
  size: number
  meats: number[]
  sauces: number[]
  extras: Record<number, number>
}

const ENGINES: Record<string, StationState['base']> = { tacos: 'tacos', burritos: 'burrito' }

/** Noms normalisés (lib/commerce) → position du dessin. */
const MEAT_ART: Record<string, number> = {
  crispy: 0, nuggets: 0, 'spicy chicken': 1, 'escalope grillee': 1, 'cordon bleu': 2,
  'chicken crispy': 3, 'escalope panee': 3, 'boulette de fromage': 4, 'viande hachee': 5, steak: 5,
}
// À VALIDER PAR LE GÉRANT — la précision écrite sous chaque viande.
const MEAT_HINT: Record<string, string> = {
  crispy: 'nuggets', 'spicy chicken': 'escalope grillée', 'cordon bleu': 'pané au fromage',
  'chicken crispy': 'escalope panée', 'viande hachee': 'bœuf',
}
const EXTRA_ART: Record<string, number> = {
  'fromage slice': 0, cheddar: 0, oeuf: 1, nachos: 2, 'fromage gruyere': 3, frites: 4, 'fromage raclette': 5,
  'mozzarella fondu': 6, mozzarella: 6, bacon: 7, 'portion viande au choix': 8, guacamole: 9,
}
const SAUCE_LOOK: Record<string, [color: string, cap: string]> = {
  olive: ['#7d9229', '#2f4a12'], 'spicy sauce': ['#b81c0e', '#7d0f06'], 'sauce burrito': ['#d35a24', '#15110e'],
  mayonnaise: ['#f6e6bf', '#f5a800'], bbq: ['#4b1d0c', '#15110e'],
}
const DEFAULT_MEAT = 3
const DEFAULT_EXTRA = 3

/** Au-delà, les bacs ne tiennent plus sur le plan de travail. */
const LIMITS = { meats: 8, sauces: 8, extras: 14 }

function merge(bases: { slug: string; list: BuilderSupplement[] }[], look: (key: string, s: BuilderSupplement) => Omit<KitchenItem, 'key' | 'label' | 'bySlug'>) {
  const items = new Map<string, KitchenItem>()
  for (const { slug, list } of bases) {
    for (const s of list) {
      const key = normalizeName(s.name.fr).replace(/œ/g, 'oe')
      const item = items.get(key) ?? { key, label: s.name.fr.replace(/\s+/g, ' ').trim(), bySlug: {}, ...look(key, s) }
      // La base liste parfois deux fois le même article (Nachos, Frites) : le premier compte.
      item.bySlug[slug] ??= s
      items.set(key, item)
    }
  }
  return [...items.values()]
}

/**
 * null quand la carte ne se prête pas au plan de travail (pas trois tailles à
 * 1, 2 et 3 viandes, trop d'articles) : le site garde alors le composeur pas à
 * pas, qui accepte tout.
 */
export function kitchenModel(categories: BuilderCategory[]): KitchenModel | null {
  const composable = categories.filter((c) => c.base)
  const bases: KitchenBase[] = []
  for (const category of composable) {
    const engine = ENGINES[category.slug]
    const { sizes } = groupSupplements(category.base!.supplements)
    if (!engine || sizes.length !== 3 || sizes.some((s, i) => (s.meatCount ?? 1) !== i + 1)) return null
    bases.push({ slug: category.slug, engine, category, product: category.base!, sizes })
  }
  if (!bases.length) return null

  const pick = (type: 'viandes' | 'sauces' | 'extras') =>
    bases.map((b) => ({ slug: b.slug, list: groupSupplements(b.product.supplements)[type] }))
  const model: KitchenModel = {
    bases,
    meats: merge(pick('viandes'), (key, s) => ({ art: MEAT_ART[key] ?? DEFAULT_MEAT, hint: MEAT_HINT[key], color: lookFor(s.name.fr).color, cap: '' })),
    sauces: merge(pick('sauces'), (key, s) => {
      const [color, cap] = SAUCE_LOOK[key] ?? [lookFor(s.name.fr).color, '#15110e']
      return { art: 0, color, cap }
    }),
    extras: merge(pick('extras'), (key, s) => ({ art: EXTRA_ART[key] ?? DEFAULT_EXTRA, color: lookFor(s.name.fr).color, cap: '' })),
  }
  if (!model.meats.length) return null
  if ((Object.keys(LIMITS) as (keyof typeof LIMITS)[]).some((k) => model[k].length > LIMITS[k])) return null
  return model
}

export const emptyState = (base = 0): KitchenState => ({ base, size: 0, meats: [], sauces: [], extras: {} })

/** Les suppléments à mettre au panier : taille, viandes, sauces, extras — une entrée par portion. */
export function selection(model: KitchenModel, s: KitchenState): BuilderSupplement[] {
  const b = model.bases[s.base]
  const of = (list: KitchenItem[], i: number) => list[i]?.bySlug[b.slug]
  return [
    b.sizes[s.size],
    ...s.meats.map((i) => of(model.meats, i)),
    ...s.sauces.map((i) => of(model.sauces, i)),
    ...Object.entries(s.extras).flatMap(([i, n]) => Array.from({ length: n }, () => of(model.extras, Number(i)))),
  ].filter((x): x is BuilderSupplement => !!x)
}

/** L'inverse : une ligne du panier ou une signature, remise sur le plan de travail. */
export function stateFrom(model: KitchenModel, productId: string, supplements: { _id: string; name: { fr: string } }[]): KitchenState | null {
  const base = model.bases.findIndex((b) => b.product._id === productId)
  if (base < 0) return null
  const { slug, sizes } = model.bases[base]
  const state = emptyState(base)
  const find = (list: KitchenItem[], s: { _id: string; name: { fr: string } }) =>
    list.findIndex((it) => it.bySlug[slug] && (it.bySlug[slug]._id === s._id || it.key === normalizeName(s.name.fr).replace(/œ/g, 'oe')))
  for (const s of supplements) {
    const size = sizes.findIndex((x) => x._id === s._id)
    if (size >= 0) {
      state.size = size
      continue
    }
    const m = find(model.meats, s)
    const a = find(model.sauces, s)
    const e = find(model.extras, s)
    if (m >= 0) state.meats.push(m)
    else if (a >= 0) state.sauces.push(a)
    else if (e >= 0) state.extras[e] = (state.extras[e] ?? 0) + 1
  }
  state.meats = state.meats.slice(0, state.size + 1)
  return state
}

/** Changer de wrap garde ce que l'autre propose aussi. */
export function switchBase(model: KitchenModel, s: KitchenState, base: number): KitchenState {
  const { slug } = model.bases[base]
  const has = (list: KitchenItem[]) => (i: number) => !!list[i]?.bySlug[slug]
  return {
    ...s,
    base,
    meats: s.meats.filter(has(model.meats)),
    sauces: s.sauces.filter(has(model.sauces)),
    extras: Object.fromEntries(Object.entries(s.extras).filter(([i]) => has(model.extras)(Number(i)))),
  }
}
