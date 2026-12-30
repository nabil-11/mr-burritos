'use client'

import Link from 'next/link'
import Image from 'next/image'
import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { PackageSearch } from 'lucide-react'
import { useCart } from '@/contexts/CartContext'
import CartDrawer from './CartDrawer'
import TrackOrderDrawer from './TrackOrderDrawer'
import OpenStatus from './OpenStatus'
import { isFinal, type TrackedOrder } from '@/lib/orderProgress'
import { loadOrders } from '@/lib/webMemory'
import logo from './kitchen/img/logo.webp'

/** Ouvre le tiroir « Suivre ma commande » depuis n'importe où (le pied de page, par exemple). */
export const TRACK_EVENT = 'mb:track-order'

/**
 * Une commande de cet appareil est-elle encore en route ? Le bouton « Suivre »
 * n'a de sens que dans ce cas ; sinon il prend une place précieuse sur un
 * téléphone. Relu à chaque page et au retour sur l'onglet.
 */
function useOrderInProgress(): boolean {
  const pathname = usePathname()
  const [moving, setMoving] = useState(false)

  useEffect(() => {
    let alive = true
    const check = async () => {
      const ids = loadOrders().map((o) => o.id)
      if (!ids.length) return alive && setMoving(false)
      try {
        const res = await fetch(`/api/orders/track?ids=${ids.join(',')}`, { cache: 'no-store' })
        const list = res.ok ? ((await res.json()) as TrackedOrder[]) : []
        if (alive) setMoving(list.some((o) => !isFinal(o.status)))
      } catch {
        // hors ligne : on garde ce qu'on savait
      }
    }
    const first = setTimeout(check, 0)
    const onVisible = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      clearTimeout(first)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [pathname])

  return moving
}

/**
 * L'en-tête : le logo, l'état du restaurant (ouvert jusqu'à… / fermé, ouvre
 * à…), le panier — et « Suivre ma commande » seulement quand une commande est
 * en cours. Le thème se change dans le pied de page.
 */
export default function WebNavbar() {
  // `hydrated` is the cart's own flag for "localStorage has been read", which
  // is exactly the guard the badge needs — no second mounted state required.
  const { itemCount, hydrated, setDrawerOpen } = useCart()
  const [trackOpen, setTrackOpen] = useState(false)
  const inProgress = useOrderInProgress()
  const count = hydrated ? itemCount : 0

  useEffect(() => {
    const open = () => setTrackOpen(true)
    window.addEventListener(TRACK_EVENT, open)
    return () => window.removeEventListener(TRACK_EVENT, open)
  }, [])

  return (
    <>
      <div className="mb fixed top-0 inset-x-0 z-50">
        <header className={`bar flex items-center gap-3 sm:gap-5 ${inProgress ? 'busy' : ''}`}>
          <Link href="/" className="brand" aria-label="Mr. Burritos, accueil">
            <Image src={logo} alt="" sizes="50px" preload />
            <span>Mr. Burritos</span>
          </Link>
          <OpenStatus compact onBrand />

          <nav className="links ml-auto" aria-label="Le site">
            <Link href="/#composer">Composer</Link>
            <Link href="/#menu">Le menu</Link>
            <Link href="/#livraison">Livraison</Link>
            <Link href="/#infos">Nous trouver</Link>
            <Link href="/avis">Avis</Link>
          </nav>

          <div className="ml-auto min-[941px]:ml-0 flex items-center gap-2">
            {inProgress && (
              <button
                type="button"
                onClick={() => setTrackOpen(true)}
                aria-label="Suivre ma commande"
                className="min-w-11 min-h-11 flex items-center justify-center gap-2 border-2 border-[#15110e] font-bold px-3 rounded-[14px] text-sm"
              >
                <PackageSearch size={18} />
                <span className="hidden sm:inline">Suivre</span>
              </button>
            )}
            <button
              type="button"
              className="bag"
              onClick={() => setDrawerOpen(true)}
              aria-label={count > 0 ? `Panier, ${count} article${count > 1 ? 's' : ''}` : 'Panier'}
            >
              Panier <b>{count}</b>
            </button>
          </div>
        </header>
      </div>

      <CartDrawer />
      <TrackOrderDrawer open={trackOpen} onClose={() => setTrackOpen(false)} />
    </>
  )
}
