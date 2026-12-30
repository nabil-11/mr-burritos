/** Le bord déchiré entre deux sections, dessiné à partir d'une graine : le même au serveur et au navigateur. */
export default function TornEdge({ color, seed }: { color: string; seed: number }) {
  let s = seed
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647
  let d = 'M0 40'
  let y = 20
  for (let x = 0; x <= 1200; x += 6 + r() * 26) {
    y = Math.max(4, Math.min(32, y + (r() - 0.5) * 15))
    d += `L${x.toFixed(0)} ${y.toFixed(1)}`
  }
  return (
    <svg className="edge" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
      <path d={`${d}L1200 ${y.toFixed(1)}V41H0z`} fill={color} />
    </svg>
  )
}
