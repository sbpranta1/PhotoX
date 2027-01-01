/**
 * Background music for movies, made on the spot: a slow chord progression with a soft pad, a bass note and
 * a bell-like arpeggio, through a small reverb. Nothing is bundled or downloaded, so there is no licence
 * to worry about, and every movie of the same length gets the same tune.
 */
export type Mood = 'calm' | 'bright' | 'none'
export const MOODS: readonly { key: Mood; label: string }[] = [
  { key: 'calm', label: 'Calm' },
  { key: 'bright', label: 'Upbeat' },
  { key: 'none', label: 'No music' },
]

export const SAMPLE_RATE = 44100

type MoodSpec = { bpm: number; root: number; beatsPerChord: number; arpEvery: number; arpDecay: number; chords: [number, boolean][] }
const SPECS: Record<Exclude<Mood, 'none'>, MoodSpec> = {
  // I - V - vi - IV in C, two bars each, one bell note per beat.
  calm: { bpm: 68, root: 60, beatsPerChord: 8, arpEvery: 1, arpDecay: 1.6, chords: [[0, false], [7, false], [9, true], [5, false]] },
  // I - vi - IV - V in G, one bar each, bells on every half beat.
  bright: { bpm: 104, root: 55, beatsPerChord: 4, arpEvery: 0.5, arpDecay: 0.55, chords: [[0, false], [9, true], [5, false], [7, false]] },
}

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12)
const triad = (root: number, minor: boolean) => [root, root + (minor ? 3 : 4), root + 7]

/** Left and right channels, -1..1, exactly `seconds` long, faded in and out. */
export function synthMusic(mood: Exclude<Mood, 'none'>, seconds: number): { left: Float32Array; right: Float32Array } {
  const sp = SPECS[mood]
  const sr = SAMPLE_RATE
  const n = Math.max(1, Math.round(seconds * sr))
  const L = new Float32Array(n), R = new Float32Array(n)
  const beat = 60 / sp.bpm
  const chordLen = beat * sp.beatsPerChord
  const chordAt = (t: number) => { const i = Math.floor(t / chordLen); const [off, minor] = sp.chords[i % sp.chords.length]!; return { i, notes: triad(sp.root + off, minor) } }

  // Pad: every chord's notes, slightly detuned pairs, slow swell, crossfading into the next chord.
  const chords = Math.ceil(seconds / chordLen) + 1
  for (let c = 0; c < chords; c++) {
    const start = c * chordLen, { notes } = chordAt(start + 1e-6)
    const voices = [notes[0]! - 12, ...notes]
    const s0 = Math.max(0, Math.floor((start - 0.6) * sr)), s1 = Math.min(n, Math.ceil((start + chordLen + 1.4) * sr))
    for (const m of voices) {
      const f = hz(m), amp = m < sp.root ? 0.05 : 0.035
      for (let s = s0; s < s1; s++) {
        const t = s / sr - (start - 0.6)
        const env = Math.min(1, t / 1.4) * Math.min(1, Math.max(0, (start + chordLen + 1.4 - s / sr) / 1.6))
        if (env <= 0) continue
        const ph = 2 * Math.PI * f * (s / sr)
        const v = (Math.sin(ph * 1.0015) + Math.sin(ph * 0.9985) + 0.3 * Math.sin(ph * 2)) * amp * env
        L[s] += v; R[s] += v
      }
    }
    // Bass on the first beat, a soft plucked sine.
    const fb = hz(notes[0]! - 24), b0 = Math.floor(start * sr), b1 = Math.min(n, b0 + Math.floor(chordLen * sr))
    for (let s = b0; s < b1; s++) {
      const t = (s - b0) / sr
      const v = (Math.sin(2 * Math.PI * fb * t) + 0.2 * Math.sin(6 * Math.PI * fb * t)) * 0.16 * Math.exp(-t / 2.2) * Math.min(1, t / 0.02)
      L[s] += v; R[s] += v
    }
  }

  // Bell arpeggio: up and down the chord an octave higher, alternating left and right.
  const step = beat * sp.arpEvery
  const pattern = [0, 1, 2, 1, 0, 2, 1, 2]
  for (let k = 0; k * step < seconds; k++) {
    const t0 = k * step, { notes } = chordAt(t0 + 1e-6)
    const f = hz(notes[pattern[k % pattern.length]!]! + 12)
    const pan = k % 2 ? 0.35 : -0.35
    const s0 = Math.floor(t0 * sr), s1 = Math.min(n, s0 + Math.floor(sp.arpDecay * 4 * sr))
    const amp = 0.07 * (k % 4 === 0 ? 1 : 0.75)
    for (let s = s0; s < s1; s++) {
      const t = (s - s0) / sr
      const v = (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t) * Math.exp(-t * 7)) * amp * Math.exp(-t / sp.arpDecay) * Math.min(1, t / 0.004)
      L[s] += v * (1 - pan); R[s] += v * (1 + pan)
    }
  }

  reverb(L, R)

  // Fades, then a soft limiter.
  const fadeIn = Math.min(1, seconds / 4) * sr, fadeOut = Math.min(2.5, seconds / 3) * sr
  for (let s = 0; s < n; s++) {
    const g = Math.min(1, s / fadeIn, (n - 1 - s) / fadeOut)
    L[s] = Math.tanh(L[s]! * 1.8) * g; R[s] = Math.tanh(R[s]! * 1.8) * g
  }
  return { left: L, right: R }
}

/** A small Freeverb-style room: four damped combs and two all-passes per channel, mixed in lightly. */
function reverb(L: Float32Array, R: Float32Array, wet = 0.28) {
  const run = (x: Float32Array, spread: number) => {
    const out = new Float32Array(x.length)
    for (const d0 of [1557, 1617, 1491, 1422]) {
      const d = d0 + spread, buf = new Float32Array(d)
      let idx = 0, low = 0
      for (let i = 0; i < x.length; i++) {
        const y = buf[idx]!
        low = y * 0.6 + low * 0.4
        buf[idx] = x[i]! + low * 0.8
        out[i] += y * 0.25
        idx = idx + 1 === d ? 0 : idx + 1
      }
    }
    for (const d0 of [556, 225]) {
      const d = d0 + spread, buf = new Float32Array(d)
      let idx = 0
      for (let i = 0; i < out.length; i++) {
        const b = buf[idx]!, v = out[i]!
        out[i] = -v + b
        buf[idx] = v + b * 0.5
        idx = idx + 1 === d ? 0 : idx + 1
      }
    }
    return out
  }
  const wl = run(L, 0), wr = run(R, 23)
  for (let i = 0; i < L.length; i++) { L[i] = L[i]! * (1 - wet) + wl[i]! * wet; R[i] = R[i]! * (1 - wet) + wr[i]! * wet }
}

/** 16-bit stereo PCM WAV. */
export function wavBytes(left: Float32Array, right: Float32Array, sr = SAMPLE_RATE): Uint8Array {
  const n = left.length, data = n * 4
  const buf = Buffer.alloc(44 + data)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + data, 4); buf.write('WAVE', 8)
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22)
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(data, 40)
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(left[i]! * 32767))), 44 + i * 4)
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(right[i]! * 32767))), 46 + i * 4)
  }
  return buf
}
