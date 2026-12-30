'use client'

import { useEffect, useRef } from 'react'

/** L'affiche suit doucement la souris : la salle, les tacos et le burrito à des vitesses différentes. */
export default function HeroParallax() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const hero = ref.current?.parentElement
    if (!hero || !matchMedia('(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)').matches) return
    const [room, tacos, burrito] = ['.salle', '.h-tac', '.h-bur'].map((s) => hero.querySelector<HTMLElement>(s))
    for (const el of [room, tacos, burrito]) if (el) el.style.transition = 'transform .5s cubic-bezier(.2,.8,.3,1)'
    const move = (e: PointerEvent) => {
      const x = e.clientX / innerWidth - 0.5
      const y = e.clientY / innerHeight - 0.5
      if (burrito) burrito.style.transform = `translate(${10 - x * 20}px,${y * -14}px) rotate(${x * 1.6}deg)`
      if (tacos) tacos.style.transform = `translate(${x * 14}px)`
      if (room) room.style.transform = `translate(${x * 16}px)`
    }
    hero.addEventListener('pointermove', move)
    return () => hero.removeEventListener('pointermove', move)
  }, [])
  return <span ref={ref} hidden />
}
