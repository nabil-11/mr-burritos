'use client'

import Image, { type StaticImageData } from 'next/image'
import { formatDT } from '@/lib/format'
import type { BuilderCategory, BuilderProduct } from './ProductBuilder'
import { dishName } from './DishSheet'
import Photo from './Photo'
import burger from './kitchen/img/burger.webp'
import nachos from './kitchen/img/nachos.webp'
import bowl from './kitchen/img/bowl.webp'
import chicken from './kitchen/img/chicken.webp'
import fries from './kitchen/img/fries.webp'
import sauce from './kitchen/img/sauce.webp'
import tacos from './kitchen/img/tacos.webp'

/** L'affiche de chaque famille. Une catégorie créée au back-office prend sa propre photo et la couleur suivante. */
const LOOKS: Record<string, { tone: string; image: StaticImageData }> = {
  burgers: { tone: 'b1', image: burger },
  bowls: { tone: 'b2', image: nachos },
  healthy: { tone: 'b3', image: bowl },
  snacks: { tone: 'b4', image: chicken },
}
const TONES = ['b1', 'b2', 'b3', 'b4']
/** Ces deux-là prennent toute la largeur. */
const WIDE = new Set(['boxes', 'boissons'])

export interface DishControls {
  count: number
  onAdd: () => void
  onRemove: () => void
}

type RowProps = {
  category: BuilderCategory
  topSet: Set<string>
  controls: (category: BuilderCategory, product: BuilderProduct) => DishControls
  onOpen: (category: BuilderCategory, product: BuilderProduct) => void
}

function Rows({ category, topSet, controls, onOpen }: RowProps) {
  return (
    <ul>
      {category.products.map((p) => {
        const name = dishName(p)
        const { count, onAdd, onRemove } = controls(category, p)
        const before = p.compareAtPrice && p.compareAtPrice > p.price ? p.compareAtPrice : null
        return (
          <li key={p._id} className="dish">
            <button type="button" className={`open ${p.image ? '' : 'nopic'}`} onClick={() => onOpen(category, p)}>
              {p.image && (
                <span className="shot">
                  <Photo src={p.image} alt="" fill sizes="72px" />
                </span>
              )}
              <span>
                <strong>
                  {name}
                  {topSet.has(p._id) && <span className="hot-tag">Top vente</span>}
                </strong>
                {p.description.fr && <span className="what">{p.description.fr}</span>}
              </span>
            </button>
            <span className="cost">
              {before && <s>{formatDT(before)}</s>}
              {formatDT(p.price)}
            </span>
            {count > 0 ? (
              <span className="step">
                <button type="button" onClick={onRemove} aria-label={`Retirer un ${name}`}>−</button>
                <b aria-live="polite" aria-label={`${count} dans le panier`}>{count}</b>
                <button type="button" onClick={onAdd} aria-label={`Ajouter un ${name}`}>+</button>
              </span>
            ) : (
              <button type="button" className="plus" onClick={onAdd} aria-label={`Ajouter ${name}`}>+</button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Le reste de la carte, une affiche par famille. */
export default function MenuBoards({ categories, ...rest }: { categories: BuilderCategory[] } & Omit<RowProps, 'category'>) {
  const halves = categories.filter((c) => !WIDE.has(c.slug))
  return (
    <div className="boards">
      {categories.map((c) => {
        const section = { id: `menu-${c.slug}`, 'data-menu-section': c.slug, 'aria-labelledby': `menu-title-${c.slug}` }
        const title = (text: string) => <h3 id={`menu-title-${c.slug}`}>{text}</h3>
        const rows = <Rows category={c} {...rest} />

        if (c.slug === 'boxes') {
          return (
            <section key={c._id} {...section} className="board boxes night full">
              <div className="wrap in2">
                <div className="pile">
                  <Image src={fries} alt="" sizes="340px" style={{ width: '62%', left: '30%', top: 0, maskImage: 'linear-gradient(transparent, #000 26%)' }} />
                  <Image src={chicken} alt="" sizes="240px" style={{ width: '43%', left: 0, top: '19%' }} />
                  <Image src={sauce} alt="" sizes="110px" style={{ width: '19%', right: '1%', top: '49%' }} />
                  <Image src={tacos} alt="Tacos, frites et poulet croustillant à partager" sizes="470px" style={{ width: '84%', left: '10%', bottom: 0 }} />
                </div>
                <div>
                  {title('Boxes à partager')}
                  <p className="lead">À deux, entre amis ou en famille.</p>
                  {rows}
                </div>
              </div>
            </section>
          )
        }
        if (c.slug === 'boissons') {
          return (
            <section key={c._id} {...section} className="board drinks full">
              <div className="wrap">
                {title(c.name.fr)}
                {rows}
              </div>
            </section>
          )
        }

        const i = halves.indexOf(c)
        // Une affiche seule sur sa rangée la prend tout entière.
        const alone = i === halves.length - 1 && i % 2 === 0
        const look = LOOKS[c.slug]
        return (
          <section key={c._id} {...section} className={`board ${look?.tone ?? TONES[i % 4]} ${alone ? 'full' : i % 2 ? 'r' : 'l'}`}>
            <div className={alone ? 'wrap' : undefined}>
              {(look || c.gallery[0]) && (
                <div className="pic">
                  {look ? (
                    <Image src={look.image} alt="" sizes="(max-width: 800px) 80vw, 420px" />
                  ) : (
                    <Photo src={c.gallery[0]} alt="" width={420} height={280} style={{ borderRadius: 24 }} />
                  )}
                </div>
              )}
              {title(c.name.fr)}
              {rows}
            </div>
          </section>
        )
      })}
    </div>
  )
}
