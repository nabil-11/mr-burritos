'use client'

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react'
import { formatDT, formatDTShort } from '@/lib/format'
import { applyWebPromo } from '@/lib/promo'
import { configuredPrice } from '@/lib/supplements'
import type { ResolvedSuggestion } from '@/lib/menuExtras'
import { shortSize, type BuilderPick } from '../ProductBuilder'
import TornEdge from '../TornEdge'
import LightPanel from './LightPanel'
import { foodSvg, iconSvg } from './foodArt'
import logo from './img/logo.webp'
import { emptyState, selection, stateFrom, switchBase, type KitchenItem, type KitchenModel, type KitchenState } from './model'
import { createSounds } from './sounds'
import type { Station, StationState } from './station'

export interface KitchenHandle {
  /** Ouvre le composeur sur un wrap (« #menu-burritos »). */
  openBase(slug: string): void
  /** Remet une ligne du panier sur le plan de travail ; `false` si elle ne s'y prête pas. */
  edit(line: { id: string; productId: string; selectedSupplements: { _id: string; name: { fr: string } }[] }): boolean
}

/** Une composition prête d'avance : un bouton la pose sur la galette. */
export interface KitchenPreset {
  name: string
  productId: string
  supplements: { _id: string; name: { fr: string } }[]
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`
const TILT = { m: [-1.6, 1.2, -0.7, 1.8], s: [-2, 1.4, -1, 1.8, -1.4] }
const count = (list: number[], i: number) => list.reduce((n, x) => n + (x === i ? 1 : 0), 0)
const tilt = (deg: number) => ({ '--r': `${deg}deg` }) as CSSProperties

/** Le dessin à plat d'un bac ; la 3D le cache dès qu'elle est là. */
function FlatIcon({ kind, item, id }: { kind: 'm' | 's' | 'e'; item: KitchenItem; id: number }) {
  const html = useMemo(() => iconSvg(kind, item, id), [kind, item, id])
  return <svg viewBox="0 0 60 60" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
}

/**
 * Le composeur : un plan de travail où l'on touche (ou glisse) les bacs.
 * React tient l'état, les prix et les boutons ; la scène 3D dessine, chargée
 * seulement quand le composeur approche de l'écran. Sans 3D, les mêmes boutons
 * et un dessin en coupe.
 *
 * Une viande de plus que la taille n'en donne : le wrap passe à la taille
 * au-dessus. Rien n'est ajouté au panier sans le compte exact de viandes.
 */
export default function Kitchen({
  ref,
  model,
  presets,
  offers,
  hasDrink,
  onAdd,
  onOffer,
}: {
  ref?: Ref<KitchenHandle>
  model: KitchenModel
  presets: KitchenPreset[]
  /** « Avec ça ? », juste après un ajout. */
  offers: ResolvedSuggestion[]
  hasDrink: boolean
  /** `replaces` : la ligne du panier que cette composition met à jour. */
  onAdd: (pick: BuilderPick, image: string | null, replaces: string | null) => void
  onOffer: (offer: ResolvedSuggestion) => void
}) {
  const presetState = useCallback((p: KitchenPreset) => stateFrom(model, p.productId, p.supplements), [model])
  const [state, setState] = useState<KitchenState>(() => (presets[0] && presetState(presets[0])) || emptyState())
  const [hint, setHint] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [offering, setOffering] = useState(false)
  const [tab, setTab] = useState<'m' | 's' | 'e'>('m')
  const [flat, setFlat] = useState(false)
  const [sound, setSound] = useState(false)

  const counterRef = useRef<HTMLDivElement>(null)
  const station = useRef<Station | null>(null)
  const sounds = useRef<ReturnType<typeof createSounds> | null>(null)
  const latest = useRef<StationState | null>(null)

  const base = model.bases[state.base]
  const { slug, product, sizes } = base
  const quota = state.size + 1
  const missing = quota - state.meats.length
  const full = state.meats.length >= sizes.length
  const chosen = useMemo(() => selection(model, state), [model, state])
  const price = configuredPrice(product.price, chosen)
  const name = `${product.name.fr} ${shortSize(sizes[state.size].name.fr)}`

  /* ── La scène ── */
  const scene = useMemo<StationState>(
    () => ({ base: base.engine, size: state.size, meats: state.meats, sauces: state.sauces, extras: state.extras }),
    [base.engine, state]
  )
  useEffect(() => {
    latest.current = scene
    station.current?.sync(scene)
  }, [scene])

  useEffect(() => {
    const box = counterRef.current
    if (!box) return
    let gone = false
    let started = false
    let scene3d: Station | null = null
    // Sur un réseau lent, les dessins à plat d'abord ; la 3D prendra leur place.
    let late: ReturnType<typeof setTimeout> | undefined
    const start = async () => {
      if (started || gone) return
      started = true
      late = setTimeout(() => setFlat(true), 2500)
      const saver = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
      try {
        if (saver) throw new Error('économie de données')
        const { mountStation } = await import('./station')
        if (gone) return
        const mounted = mountStation({
          box,
          logo: logo.src,
          font: getComputedStyle(box).getPropertyValue('--font-marker').trim() || 'cursive',
          tables: {
            meats: model.meats.map((m) => m.art),
            extras: model.extras.map((e) => e.art),
            sauces: model.sauces.map(({ color, cap }) => ({ color, cap })),
          },
          sfx: (s) => sounds.current?.play(s),
          onReady: () => {
            clearTimeout(late)
            station.current = scene3d
            if (latest.current) scene3d?.sync(latest.current)
          },
        })
        if (!mounted) throw new Error('pas de 3D')
        scene3d = mounted
        // De quoi préparer les bonnes matières ; elle ne se montre qu'à onReady.
        if (latest.current) mounted.sync(latest.current)
      } catch {
        if (!gone) setFlat(true)
      }
    }
    const near = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void start(), { rootMargin: '300px' })
    const whenIdle = () => near.observe(box)
    if (document.readyState === 'complete') whenIdle()
    else window.addEventListener('load', whenIdle, { once: true })

    // Tant qu'on compose, la barre « Voir le panier » du téléphone s'efface (design.css).
    const root = document.documentElement
    const busy = new IntersectionObserver(([e]) => root.toggleAttribute('data-composer', e.isIntersecting), { rootMargin: '-35% 0px -12% 0px' })
    busy.observe(box)
    return () => {
      gone = true
      clearTimeout(late)
      window.removeEventListener('load', whenIdle)
      near.disconnect()
      busy.disconnect()
      root.removeAttribute('data-composer')
      scene3d?.dispose()
      station.current = null
      sounds.current?.close()
      sounds.current = null
    }
  }, [model])

  /* ── Les gestes ── */
  const change = (next: KitchenState, message = '') => {
    setState(next)
    setHint(message)
    setOffering(false)
  }
  const sizeName = (i: number) => shortSize(sizes[i].name.fr)

  const pickSize = (size: number) => {
    const cut = state.meats.length > size + 1
    change({ ...state, size, meats: state.meats.slice(0, size + 1) }, cut ? `En ${sizeName(size)}, on garde ${plural(size + 1, 'viande')}.` : '')
  }
  const addMeat = (i: number) => {
    if (full) return
    const meats = [...state.meats, i]
    if (meats.length > quota) return change({ ...state, meats, size: meats.length - 1 }, `${meats.length} viandes : il passe en ${sizeName(meats.length - 1)}.`)
    change({ ...state, meats }, meats.length === sizes.length ? 'Trois viandes, c’est le maximum.' : '')
  }
  const removeMeat = (i: number) => {
    const at = state.meats.lastIndexOf(i)
    change({ ...state, meats: state.meats.filter((_, k) => k !== at) })
  }
  const toggleSauce = (i: number) =>
    change({ ...state, sauces: state.sauces.includes(i) ? state.sauces.filter((x) => x !== i) : [...state.sauces, i] })
  const setExtra = (i: number, n: number) => {
    const extras = { ...state.extras, [i]: n }
    if (n < 1) delete extras[i]
    change({ ...state, extras })
  }
  const load = (next: KitchenState) => {
    setEditing(null)
    change(next)
  }

  const add = () => {
    if (missing > 0) return
    let image: string | null = null
    try {
      image = station.current?.shot() ?? null
    } catch {
      // pas de photo : le panier montrera celle de la carte
    }
    onAdd({ product, supplements: chosen, quantity: 1, label: name }, image, editing)
    station.current?.pack(name)
    setOffering(!editing && !hasDrink && offers.length > 0)
    setEditing(null)
    setHint('')
    setState(emptyState(state.base))
  }

  useImperativeHandle(ref, () => ({
    openBase(wanted) {
      const i = model.bases.findIndex((b) => b.slug === wanted)
      if (i >= 0) setState((s) => switchBase(model, s, i))
    },
    edit(line) {
      const next = stateFrom(model, line.productId, line.selectedSupplements)
      if (!next) return false
      setState(next)
      setEditing(line.id)
      setOffering(false)
      setHint('Changez ce que vous voulez, puis mettez à jour.')
      return true
    },
  }), [model])

  const toggleSound = () => {
    sounds.current ??= createSounds()
    setSound(sounds.current.toggle())
  }

  /** « Retirer » disparaît à zéro : le clavier retourne sur le bac. */
  const less = (n: number, label: string, onLess: () => void) => (
    <button
      type="button"
      className="less"
      hidden={n === 0}
      aria-label={`Retirer ${label}, ${plural(n, 'choisi')}`}
      onClick={(e) => {
        if (n === 1) (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus({ preventScroll: true })
        onLess()
      }}
    >
      {n || ''}
    </button>
  )

  const quick = (
    <>
      {presets.map((p) => (
        <button
          key={p.name}
          type="button"
          onClick={() => {
            const next = presetState(p)
            if (next) load(next)
          }}
        >
          {p.name}
        </button>
      ))}
      <button type="button" onClick={() => load(emptyState(state.base))}>Vider</button>
    </>
  )

  const flatFood = useMemo(
    () =>
      flat
        ? foodSvg(
            base.engine,
            state.size,
            state.meats.map((i) => model.meats[i]),
            state.sauces.map((i) => model.sauces[i]),
            Object.entries(state.extras).map(([i, n]) => [model.extras[Number(i)], n])
          )
        : '',
    [flat, base.engine, state, model]
  )
  const extrasCount = Object.values(state.extras).reduce((a, b) => a + b, 0)
  const tabs = [
    ['m', 'Viandes', state.meats.length],
    ['s', 'Sauces', state.sauces.length],
    ['e', 'Extras', extrasCount],
  ] as const

  return (
    <section className="band night" id="composer" data-menu-section={slug}>
      <TornEdge color="#15110e" seed={91} />
      <div className="wrap">
        <div className="head">
          <div>
            <h2>
              Garnissez votre <span>{product.name.fr.toLowerCase()}</span>
            </h2>
            <p className="lead">Touchez un bac ou glissez-le sur la galette. Une viande de plus et il passe à la taille au-dessus.</p>
          </div>
          <div className="picks">
            {model.bases.length > 1 && (
              <div className="seg" role="group" aria-label="La base">
                {model.bases.map((b, i) => (
                  <button key={b.slug} type="button" aria-pressed={i === state.base} onClick={() => change(switchBase(model, state, i))}>
                    {b.product.name.fr}
                  </button>
                ))}
              </div>
            )}
            <div className="seg" id="sizes" role="group" aria-label="La taille">
              {sizes.map((s, i) => (
                <button key={s._id} type="button" aria-pressed={i === state.size} onClick={() => pickSize(i)}>
                  <i>{sizeName(i)}</i>
                  <span>
                    {plural(i + 1, 'viande')}, {formatDTShort(configuredPrice(product.price, [s]))}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="counter" id="counter" ref={counterRef}>
        <div className={`grp g-m ${tab === 'm' ? 'act' : ''}`}>
          <h3>
            Les viandes<small>{state.meats.length} sur {quota}</small>
          </h3>
          <div className="trays" id="meats">
            {model.meats.map((m, i) => {
              const n = count(state.meats, i)
              return (
                <div key={m.key} className={`tray ${n ? 'on' : ''}`} style={tilt(TILT.m[i % 4])} hidden={!m.bySlug[slug]}>
                  <button type="button" data-m={i} disabled={full} aria-label={`Ajouter ${m.label}${m.hint ? `, ${m.hint}` : ''}`} onClick={() => addMeat(i)}>
                    {flat && <FlatIcon kind="m" item={m} id={1 + i} />}
                    <span className="tape">
                      {m.label}
                      {m.hint && <small>{m.hint}</small>}
                    </span>
                  </button>
                  {less(n, m.label, () => removeMeat(i))}
                </div>
              )
            })}
          </div>
        </div>

        <div className={`grp g-s ${tab === 's' ? 'act' : ''}`}>
          <h3>
            Les sauces<small>offertes</small>
          </h3>
          <div className="bots" id="sauces" style={{ '--n': Math.max(5, model.sauces.length) } as CSSProperties}>
            {model.sauces.map((s, i) => {
              const on = state.sauces.includes(i)
              return (
                <div key={s.key} className={`tray ${on ? 'on' : ''}`} style={tilt(TILT.s[i % 5])} hidden={!s.bySlug[slug]}>
                  <button type="button" data-a={i} aria-pressed={on} onClick={() => toggleSauce(i)}>
                    {flat && <FlatIcon kind="s" item={s} id={60 + i} />}
                    <span className="tape">{s.label}</span>
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="spot" id="spot">
          {flat && <svg viewBox="0 0 540 600" role="img" aria-label="Votre composition" dangerouslySetInnerHTML={{ __html: flatFood }} />}
          <div className="quick">{quick}</div>
        </div>

        <div className={`grp g-e ${tab === 'e' ? 'act' : ''}`}>
          <h3>Les suppléments</h3>
          <div className="trays" id="extras">
            {model.extras.map((x, i) => {
              const n = state.extras[i] ?? 0
              const cost = x.bySlug[slug]?.price ?? 0
              const costText = cost > 0 ? formatDT(cost, { sign: true }) : 'offert'
              return (
                <div key={x.key} className={`tray ${n ? 'on' : ''}`} style={tilt(TILT.m[i % 4])} hidden={!x.bySlug[slug]}>
                  <button type="button" data-e={i} aria-label={`Ajouter ${x.label}, ${costText}`} onClick={() => setExtra(i, n + 1)}>
                    {flat && <FlatIcon kind="e" item={x} id={20 + i} />}
                    <span className="tape">
                      {x.label}
                      <small>{costText}</small>
                    </span>
                  </button>
                  {less(n, x.label, () => setExtra(i, n - 1))}
                </div>
              )
            })}
          </div>
        </div>

        <div className="tabs" role="group" aria-label="Ingrédients">
          {tabs.map(([id, label, n]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}
              <b>{n || ''}</b>
            </button>
          ))}
        </div>
        <button type="button" className="son" aria-pressed={sound} aria-label="Son de la cuisine" onClick={toggleSound}>
          Son
        </button>
        <LightPanel />

        <div className="till">
          <p className="hint" role="status">{hint}</p>
          {offering && !hasDrink && (
            <div className="offer" role="group" aria-label="Avec ça ?">
              <b>Avec ça ?</b>
              <button type="button" data-no="" onClick={() => setOffering(false)}>Non merci</button>
              {offers.slice(0, 2).map((o) => (
                <button
                  key={o.label}
                  type="button"
                  onClick={() => {
                    setOffering(false)
                    onOffer(o)
                  }}
                >
                  <span>
                    {o.label}
                    <br />
                    {formatDT(o.price)}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="starts">{quick}</div>
          <div className="pay">
            <p>
              <span>{name}</span>
              <strong>{formatDT(price)}</strong>
              <small>{formatDT(applyWebPromo(price).total)} en ligne</small>
            </p>
            <button className="go hot" type="button" disabled={missing > 0} onClick={add}>
              {missing > 0 ? `Encore ${plural(missing, 'viande')}` : editing ? 'Mettre à jour' : 'Emballez, c’est prêt'}
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
