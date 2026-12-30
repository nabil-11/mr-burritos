import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { Star } from 'lucide-react'
import HeroCta from '@/components/website/HeroCta'
import HeroParallax from '@/components/website/HeroParallax'
import OpenStatus from '@/components/website/OpenStatus'
import TornEdge from '@/components/website/TornEdge'
import TrackOrderLink from '@/components/website/TrackOrderLink'
import WebsiteMenu from '@/components/website/WebsiteMenu'
import ZonePicker from '@/components/website/ZonePicker'
import room from '@/components/website/kitchen/img/salle.webp'
import plank from '@/components/website/kitchen/img/table.webp'
import tacosCut from '@/components/website/kitchen/img/tacos.webp'
import burritoRight from '@/components/website/kitchen/img/burritoR.webp'
import burritoLeft from '@/components/website/kitchen/img/burritoL.webp'
import appScreen from '@/components/website/kitchen/img/application.webp'
import clientApp from '@/lib/client-app.json'
import { getBuilderCategories } from '@/lib/builder'
import { getHomeStats, getReviewSummary, getTopSellers } from '@/lib/stats'
import { OPENING_HOURS, PREP_MINUTES, hourGroups } from '@/lib/hours'
import { WEB_PROMO } from '@/lib/promo'
import { SITE, SITE_ADDRESS_LINE, SITE_URL, WHATSAPP_NUMBER } from '@/lib/site'
import {
  REVIEWS_BLOCK_MIN,
  REVIEWS_MIN_DISPLAY,
  TOP_SELLERS,
  roundedOrders,
} from '@/lib/commerce'
import { formatDT } from '@/lib/format'
import { groupSupplements } from '@/lib/supplements'

/**
 * Regenerate every 5 minutes. Prerendered once, this page would serve the order
 * count and the menu as they were at build time — the live numbers below would
 * be frozen and a price change in backoffice would never surface.
 */
export const revalidate = 300

/** L'adresse canonique de l'accueil : un seul exemplaire pour Google, quelle que soit l'URL d'arrivée. */
export const metadata: Metadata = {
  alternates: { canonical: '/' },
}

const SCHEMA_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** « −15 % », espace insécable comprise — la typographie française du site. */
const PROMO = `−${Math.round(WEB_PROMO.rate * 100)} %`

/** « 1 000 » avec une espace insécable ordinaire : l'espace fine de fr-FR disparaît dans certaines polices. */
const fmtCount = (n: number) => n.toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0')
const fmtRating = (n: number) => n.toFixed(1).replace('.', ',')

/**
 * What Google shows beside the name in a local search: hours, phone, address,
 * the kind of food. Built from the same constants the page displays, so the
 * search card cannot drift from the site. La note n'y figure qu'à partir de
 * REVIEWS_MIN_DISPLAY avis.
 */
function restaurantJsonLd(rating: { average: number; count: number }) {
  const hhmm = (h: number) => (h >= 24 ? '23:59' : `${String(h).padStart(2, '0')}:00`)
  const sameAs = Object.values(SITE.social).filter(Boolean)
  return {
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    name: SITE.name,
    url: SITE_URL,
    image: [`${SITE_URL}/hero-banner.jpg`],
    logo: `${SITE_URL}/logo.jpg`,
    telephone: SITE.phone.replace(/\s/g, ''),
    email: SITE.email,
    servesCuisine: ['Tacos', 'Burritos', 'Burgers', 'Fast-food'],
    priceRange: '$',
    currenciesAccepted: 'TND',
    hasMenu: `${SITE_URL}/#menu`,
    address: {
      '@type': 'PostalAddress',
      streetAddress: SITE.address || SITE.location,
      addressLocality: `${SITE.neighbourhood}, ${SITE.city}`,
      addressRegion: SITE.region,
      ...(SITE.postalCode ? { postalCode: SITE.postalCode } : {}),
      addressCountry: SITE.country,
    },
    geo: { '@type': 'GeoCoordinates', latitude: SITE.lat, longitude: SITE.lng },
    openingHoursSpecification: OPENING_HOURS.flatMap((h, i) =>
      h ? [{ '@type': 'OpeningHoursSpecification', dayOfWeek: SCHEMA_DAYS[i], opens: hhmm(h.open), closes: hhmm(h.close) }] : []
    ),
    ...(sameAs.length ? { sameAs } : {}),
    ...(rating.count >= REVIEWS_MIN_DISPLAY
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: rating.average, reviewCount: rating.count, bestRating: 5 } }
      : {}),
  }
}

function Stars({ value, size = 14 }: { value: number; size?: number }) {
  return (
    <span className="inline-flex gap-0.5" role="img" aria-label={`${fmtRating(value)} sur 5`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          size={size}
          aria-hidden
          className={s <= Math.round(value) ? 'fill-[#F5A800] text-[#F5A800]' : 'text-muted-foreground/30'}
        />
      ))}
    </span>
  )
}

/** Le parcours d'une commande, tel que le suivi le montre. */
const STEPS = ['Envoyée', 'Confirmée', 'En cuisine', 'Prête', 'Livrée']

const ICON = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

export default async function HomePage() {
  const [categories, stats, reviews, topIds] = await Promise.all([
    getBuilderCategories(),
    // La preuve sociale est un bonus : la page s'affiche sans elle.
    getHomeStats().catch(() => ({ prepared: 0, clients: 0, since: null })),
    getReviewSummary().catch(() => ({ average: 0, count: 0, latest: [] })),
    getTopSellers().catch(() => [] as string[]),
  ])

  const tacos = categories.find((c) => c.slug === 'tacos')
  // « Tacos dès 9,35 DT en ligne » : la plus petite taille, remise en ligne déduite.
  const tacosFrom = tacos?.base
    ? Math.round(
        (tacos.base.price + (groupSupplements(tacos.base.supplements).sizes[0]?.price ?? 0)) * (1 - WEB_PROMO.rate) * 100
      ) / 100
    : null

  // Les plus vendus qui sont encore à la carte, dans l'ordre des ventes.
  const onMenu = new Set(categories.flatMap((c) => [...(c.base ? [c.base._id] : []), ...c.products.map((p) => p._id)]))
  const topSellers = topIds.filter((id) => onMenu.has(id)).slice(0, TOP_SELLERS.count)

  const showRating = reviews.count >= REVIEWS_MIN_DISPLAY
  const commented = reviews.latest.filter((r) => r.comment.trim())
  const showReviews = commented.length >= REVIEWS_BLOCK_MIN
  const orders = roundedOrders(stats.prepared)

  const tel = `tel:${SITE.phone.replace(/\s/g, '')}`

  return (
    <div className="mb overflow-x-clip pt-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(restaurantJsonLd(reviews)).replace(/</g, '\\u003c') }}
      />

      {/* ── L'AFFICHE ────────────────────────────────────────────────────
          La salle floue, une table en bois devant, les tacos posés dessus.
          Photo de la salle et bois : polyhaven.com, CC0. */}
      <section className="hero">
        <Image className="salle" src={room} alt="" preload sizes="103vw" />
        <Image className="plank" src={plank} alt="" sizes="100vw" loading="eager" />
        <TornEdge color="#fa7d05" seed={54} />
        <i className="ombre" />
        <div className="wrap">
          <div className="say">
            <p className="brush">
              Tacos, burritos et burgers à {SITE.neighbourhood}
            </p>
            <h1>
              <span>Composez-le.</span>
              <span>On le charge.</span>
            </h1>
            <p className="sub">
              Choisissez la taille, les viandes et les sauces. On s’occupe des frites et de la sauce fromagère maison.
            </p>
            <div className="acts">
              <HeroCta
                href={tacos ? '#composer' : '#menu'}
                openLabel={tacosFrom !== null ? `Composer mon tacos, dès ${formatDT(tacosFrom)}` : 'Composer mon tacos'}
              />
              <a href="#menu">Voir tout le menu</a>
            </div>
            <ul className="facts">
              <li>
                <svg {...ICON}><path d="M5 19 19 5" /><circle cx="7.5" cy="7.5" r="2.6" /><circle cx="16.5" cy="16.5" r="2.6" /></svg>
                {PROMO} en ligne
              </li>
              <li>
                <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></svg>
                Prêt en {PREP_MINUTES}&nbsp;min environ
              </li>
              <li>
                <svg {...ICON}><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /></svg>
                Payez à la réception
              </li>
              {orders && (
                <li>
                  <svg {...ICON}><path d="m4 12.500 5 5L20 6.500" /></svg>
                  +{fmtCount(orders)} commandes servies
                </li>
              )}
              {showRating && (
                <li>
                  <Star aria-hidden /> {fmtRating(reviews.average)} sur {reviews.count} avis
                </li>
              )}
            </ul>
          </div>
        </div>
        <Image className="h-tac" src={tacosCut} alt="Trois tacos garnis de viande et de sauce" sizes="(max-width: 900px) 300px, 450px" loading="eager" />
        <Image className="h-bur" src={burritoRight} alt="Un burrito grillé tenu en main, garni de riz, haricots, viande et fromage" sizes="(max-width: 900px) 240px, 510px" loading="eager" />
        <svg className="doo" viewBox="0 0 32 32" stroke="#fff" style={{ right: '3%', top: '7%', width: 48 }} aria-hidden="true">
          <path d="M16 27S5.500 20.800 4.200 13.900C3.300 9.300 6.200 5.600 10 5.800c2.800.1 4.800 2.200 6 4.600 1.200-2.400 3.400-4.600 6.200-4.600 3.800 0 6.400 3.800 5.400 8.200C26 20.900 16 27 16 27z" />
        </svg>
        <HeroParallax />
      </section>

      {/* ── LE COMPOSEUR, PUIS LA CARTE ──────────────────────────────── */}
      {categories.length > 0 ? (
        <WebsiteMenu categories={categories} topSellers={topSellers} />
      ) : (
        <section className="band menu" id="menu">
          <TornEdge color="var(--paper)" seed={128} />
          <div className="wrap" style={{ paddingBottom: 80 }}>
            <h2>Le menu revient vite</h2>
            <p style={{ margin: '14px 0 22px' }}>Il est momentanément indisponible. Appelez-nous pour commander.</p>
            <a className="go hot" href={tel}>{SITE.phone}</a>
          </div>
        </section>
      )}

      {/* ── LIVRAISON ─────────────────────────────────────────────────── */}
      <section className="band ship scroll-mt-16" id="livraison">
        <TornEdge color="#f5a800" seed={165} />
        <ZonePicker />
      </section>

      {/* ── SUIVI ─────────────────────────────────────────────────────── */}
      <section className="band night" id="suivi">
        <TornEdge color="#15110e" seed={202} />
        <div className="wrap">
          <h2>Suivez-la jusqu’à la porte</h2>
          <ol className="steps">
            {STEPS.map((s) => (
              <li key={s} className="ok">{s}</li>
            ))}
          </ol>
          <div className="live">
            <p>Dès que vous commandez, chaque étape s’affiche en direct sur votre téléphone.</p>
            <TrackOrderLink className="ghost" label="Suivre ma commande" />
          </div>
        </div>
      </section>

      {/* ── L'APPLICATION ─────────────────────────────────────────────────
          Version et taille viennent de lib/client-app.json, écrit avec l'APK
          par `npm run release` dans mr-burritos-app. */}
      <section className="band app scroll-mt-16" id="application">
        <TornEdge color="var(--paper)" seed={311} />
        <div className="wrap">
          <div>
            <h2>Gardez-nous dans la poche</h2>
            <p className="big">Vos recettes sont gardées, votre adresse est déjà remplie, et la même commande repart en deux gestes. Toujours à {PROMO}.</p>
            <a className="go hot" href={clientApp.href} download>Télécharger pour Android</a>
            <p className="small">Version {clientApp.version}, {clientApp.size}. Android demandera d’autoriser l’installation depuis votre navigateur, car l’application vient de notre site et non du Play Store.</p>
            <p className="small">Sur iPhone, commandez ici&nbsp;: même carte, mêmes prix.</p>
          </div>
          <Image src={appScreen} alt="L’application Mr. Burritos ouverte sur le composeur de tacos" sizes="(max-width: 800px) 250px, 300px" />
        </div>
      </section>

      {/* ── ILS EN PARLENT ────────────────────────────────────────────────
          Seulement avec assez d'avis commentés pour que ce soit parlant ;
          sinon une ligne, plus bas, invite le premier client à écrire. */}
      {showReviews && (
        <section className="band said" id="avis">
          <TornEdge color="var(--paper)" seed={276} />
          <div className="wrap">
            <h2>Ils en parlent</h2>
            {showRating && (
              <p className="note">
                <b>{fmtRating(reviews.average)}</b>
                <span>
                  <Stars value={reviews.average} size={20} />
                  <br />
                  {reviews.count} avis
                </span>
              </p>
            )}
            <ul>
              {commented.slice(0, 3).map((r, i) => (
                <li key={i}>
                  {`«\u00a0${r.comment}\u00a0»`}
                  <span>
                    {r.name}, {r.rating} sur 5
                  </span>
                </li>
              ))}
            </ul>
            <Link href="/avis" className="ghost">Lire les avis et laisser le vôtre</Link>
          </div>
        </section>
      )}

      {/* ── NOUS TROUVER ──────────────────────────────────────────────── */}
      <section className="band find scroll-mt-16" id="infos">
        <TornEdge color="#ee6500" seed={239} />
        <Image src={burritoLeft} alt="Un burrito ouvert tenu en main" sizes="(max-width: 800px) 84vw, 640px" />
        <div className="wrap">
          <div className="col">
            <h2 className="sr-only">Nous trouver</h2>
            <OpenStatus compact onBrand />
            <address>
              {SITE.address || SITE.neighbourhood},<br />
              {SITE.city}
            </address>
            {SITE.landmark && SITE.landmark !== SITE_ADDRESS_LINE && <p style={{ fontWeight: 700 }}>{SITE.landmark}</p>}
            <p style={{ fontWeight: 700 }}>Code Google Maps&nbsp;: {SITE.location}</p>
            <ul className="hours">
              {hourGroups().map((g) => (
                <li key={g.days}>
                  <span>{g.days}</span>
                  <span>{g.label}</span>
                </li>
              ))}
            </ul>
            <div className="acts">
              <a className="go" href={`https://www.google.com/maps/dir/?api=1&destination=${SITE.lat},${SITE.lng}`} target="_blank" rel="noopener noreferrer">
                Itinéraire
              </a>
              <a className="tel" href={tel}>{SITE.phone}</a>
              {WHATSAPP_NUMBER && (
                <a href={`https://wa.me/${WHATSAPP_NUMBER}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
              )}
              {!showReviews && <Link href="/avis">Déjà goûté&nbsp;? Laissez un avis</Link>}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
