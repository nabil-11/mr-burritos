import type { StationSound } from './station'

/** Petits bruits de cuisine fabriqués par le navigateur : aucun fichier. Coupés tant qu'on ne les demande pas. */
export function createSounds() {
  let ac: AudioContext | null = null
  let on = false
  let last = 0

  const play = (kind: StationSound) => {
    if (!on || !ac) return
    const ctx = ac
    const t = ctx.currentTime
    if (kind === 'drop' && t - last < 0.07) return
    last = t
    const out = ctx.createGain()
    out.connect(ctx.destination)
    const env = (attack: number, decay: number, volume: number) => {
      out.gain.setValueAtTime(0, t)
      out.gain.linearRampToValueAtTime(volume, t + attack)
      out.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay)
    }
    const tone = (from: number, to: number, d: number, v: number) => {
      const o = ctx.createOscillator()
      o.frequency.setValueAtTime(from, t)
      o.frequency.exponentialRampToValueAtTime(to, t + d)
      o.connect(out)
      env(0.005, d, v)
      o.start(t)
      o.stop(t + d + 0.05)
    }
    const noise = (freq: number, q: number, d: number, v: number, a = 0.02) => {
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * (d + a + 0.1)), ctx.sampleRate)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
      const source = ctx.createBufferSource()
      const filter = ctx.createBiquadFilter()
      source.buffer = buffer
      filter.type = 'bandpass'
      filter.frequency.value = freq
      filter.Q.value = q
      source.connect(filter).connect(out)
      env(a, d, v)
      source.start(t)
    }
    if (kind === 'drop') tone(190, 80, 0.12, 0.35)
    else if (kind === 'squirt') noise(900, 3, 0.8, 0.22, 0.08)
    else if (kind === 'roll') noise(1500, 0.8, 0.4, 0.12, 0.1)
    else if (kind === 'sizzle') noise(5200, 0.7, 1.1, 0.2, 0.05)
    else if (kind === 'paper') noise(2800, 0.6, 0.32, 0.22)
    else tone(660, 990, 0.28, 0.16)
  }

  return {
    play,
    /** À appeler depuis un clic : le navigateur refuse le son sinon. Rend l'état obtenu. */
    toggle(): boolean {
      on = !on
      try {
        ac ??= new AudioContext()
        void ac.resume()
      } catch {
        on = false
      }
      play('done')
      return on
    },
    close() {
      on = false
      void ac?.close().catch(() => {})
      ac = null
    },
  }
}
