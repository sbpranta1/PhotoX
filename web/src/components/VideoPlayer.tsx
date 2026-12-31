import { useEffect, useRef, useState } from 'react'
import { Download, Settings2 } from 'lucide-react'
import type HlsType from 'hls.js'
import type { S } from '../api/client'
import { cx } from './ui'

type Playback = S['Playback']
/** 'auto' picks for you, 'original' always plays the file as stored, '720' etc. fixes a converted quality. */
type Pref = 'auto' | 'original' | string
type Mode = { kind: 'original' } | { kind: 'hls'; level: string }

const PREF_KEY = 'photox-video-quality'
/** Original playback that keeps stalling this long switches to the converted stream (Auto only). */
const STALL_MS = 7000

type Props = {
  /** Asset URL without trailing slash: "/api/assets/{id}" or "/api/shared/{token}/assets/{id}". */
  base: string
  poster?: string
  downloadUrl?: string
  autoPlay?: boolean
  muted?: boolean
  controls?: boolean
  /** Controlled pause (Memories). Leave undefined for a normal player. */
  paused?: boolean
  onEnded?: () => void
  /** Called once when the video cannot play at all (an error message is shown otherwise). */
  onFail?: () => void
  /** Stretch the picture to the box (object-contain) instead of showing it at most at its own size. */
  fill?: boolean
  className?: string
  /** Where the quality pill sits, when something else (a toolbar) occupies the usual top-right corner. */
  menuPos?: string
}

/**
 * Plays a video the cheapest way that works: the original file when this browser can play it and the
 * connection keeps up, otherwise an HLS stream the server converts while you watch. Viewers can pick a
 * quality themselves; the choice is remembered on this device.
 */
export function VideoPlayer(props: Props) {
  // A new video gets a fresh player (no state from the previous one).
  return <Player key={props.base} {...props} />
}

const connection = () => (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string; downlink?: number } }).connection

/** Mbps the browser thinks it has, when it knows. Chrome caps the value at 10, so 10 means "at least 10". */
function slowLink(bitrate: number): boolean {
  const c = connection()
  if (!c) return false
  if (c.saveData) return true
  if (c.effectiveType && /(^|-)2g$|^3g$/.test(c.effectiveType)) return true
  return !!c.downlink && c.downlink < 10 && c.downlink * 1e6 < bitrate * 1.3
}

function canPlayOriginal(o: Playback['original']): boolean {
  // Without a codec string the container alone says too little: trust the server's check instead.
  if (!o.codecs) return o.compatible
  const type = `${o.mime}; codecs="${o.codecs}"`
  const probe = document.createElement('video')
  if (probe.canPlayType(type) !== '') return true
  if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type)) return true
  // canPlayType/MediaSource are known to answer "no" for HEVC even where the OS or GPU plays it fine (an
  // installed codec pack, Safari, most phones): a false negative here would force every iPhone video onto
  // the slower converted stream. Try the original anyway; a real failure still falls back (onVideoError) or
  // a stall still switches over (autoSwitch) within a few seconds.
  if (/^(hvc1|hev1)/.test(o.codecs)) return true
  return false
}

function choose(info: Playback, pref: Pref): Mode {
  const hls = info.stream.available && !!info.urls.hls
  if (!hls || pref === 'original') return { kind: 'original' }
  if (pref !== 'auto' && info.stream.qualities.some((q) => q.id === pref)) return { kind: 'hls', level: pref }
  // The device decides whether it can play the original (a failed attempt still falls back to the stream).
  if (info.preferStream || !canPlayOriginal(info.original) || slowLink(info.original.bitrate)) return { kind: 'hls', level: 'auto' }
  return { kind: 'original' }
}

const nativeHls = () => document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''

function Player({ base, poster, downloadUrl, autoPlay = true, muted, controls = true, paused, onEnded, onFail, fill, className, menuPos }: Props) {
  const ref = useRef<HTMLVideoElement>(null)
  const [info, setInfo] = useState<Playback | null>(null)
  const [pref, setPref] = useState<Pref>(() => localStorage.getItem(PREF_KEY) ?? 'auto')
  const [mode, setMode] = useState<Mode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const resume = useRef({ at: 0, play: autoPlay })
  const stall = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    let off = false
    fetch(`${base}/playback`, { credentials: 'include' })
      .then((r) => (r.ok ? (r.json() as Promise<Playback>) : null))
      .catch(() => null)
      .then((j) => {
        if (off) return
        // Older server or an error: just play the file.
        const p: Playback = j ?? {
          policy: 'disabled', preferStream: false, stream: { available: false, qualities: [] }, urls: { original: `${base}/video`, hls: null },
          original: { mime: 'video/mp4', codecs: null, width: 0, height: 0, durationSec: 0, bitrate: 0, hdr: false, compatible: true, reason: null },
        }
        setInfo(p)
        setMode(choose(p, localStorage.getItem(PREF_KEY) ?? 'auto'))
      })
    return () => { off = true }
  }, [base])

  // Attach the source for the current mode. Switching modes keeps the position and play state.
  useEffect(() => {
    const v = ref.current
    if (!v || !info || !mode) return
    let hls: HlsType | null = null
    let gone = false
    const { at, play } = resume.current
    const seekAndPlay = () => {
      if (at > 0.5) v.currentTime = at
      if (play) v.play().catch(() => {})
    }
    setError(null)
    if (mode.kind === 'original') {
      setCurrent(null)
      v.src = info.urls.original
      v.addEventListener('loadedmetadata', seekAndPlay, { once: true })
    } else {
      const src = info.urls.hls!
      const native = () => {
        setCurrent(null)
        v.src = src
        v.addEventListener('loadedmetadata', seekAndPlay, { once: true })
      }
      if (typeof MediaSource === 'undefined' && nativeHls()) native()
      else {
        import('hls.js').then(({ default: Hls }) => {
          if (gone) return
          if (!Hls.isSupported()) { if (nativeHls()) native(); else setError('This browser cannot play the converted video.'); return }
          const down = connection()?.downlink
          const h = new Hls({
            startPosition: at > 0.5 ? at : -1,
            abrEwmaDefaultEstimate: down ? Math.min(down, 50) * 1e6 : 5e6,
            maxBufferLength: 30,
            backBufferLength: 30,
            xhrSetup: (x) => { x.withCredentials = true },
            // The first segment of a big video can take a while to convert (and the server answers 503 while busy).
            manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 30_000, maxLoadTimeMs: 60_000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } },
            playlistLoadPolicy: { default: { maxTimeToFirstByteMs: 30_000, maxLoadTimeMs: 60_000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } },
            fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60_000, maxLoadTimeMs: 120_000, timeoutRetry: { maxNumRetry: 3, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } },
          })
          hls = h
          const label = (i: number) => { const l = h.levels[i]; return l ? `${Math.min(l.width, l.height)}p` : null }
          h.on(Hls.Events.MANIFEST_PARSED, () => {
            if (mode.level !== 'auto') {
              const i = h.levels.findIndex((l) => String(Math.min(l.width, l.height)) === mode.level)
              if (i >= 0) h.currentLevel = i
            }
            if (play) v.play().catch(() => {})
          })
          h.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => setCurrent(label(d.level)))
          let recovered = 0
          h.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal) return
            if (d.type === Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 2) { h.recoverMediaError(); return }
            if (d.type === Hls.ErrorTypes.NETWORK_ERROR && recovered++ < 3) { setTimeout(() => h.startLoad(v.currentTime || at), 2000); return }
            const status = (d.response as { code?: number } | undefined)?.code
            setError(status === 503 ? 'The server is busy converting videos. Try again in a minute.' : 'This video could not be converted for playback.')
          })
          h.loadSource(src)
          h.attachMedia(v)
        }).catch(() => setError('The video player could not load.'))
      }
    }
    return () => {
      gone = true
      clearTimeout(stall.current)
      resume.current = { at: v.currentTime || at, play: !v.paused || (play && v.currentTime === 0) }
      hls?.destroy()
      v.removeAttribute('src')
      v.load()
    }
  }, [info, mode])

  useEffect(() => { if (error) onFail?.() }, [error]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = ref.current
    if (!v || paused === undefined) return
    if (paused) v.pause()
    else v.play().catch(() => {})
  }, [paused, mode])

  const autoSwitch = () => {
    if (pref === 'auto' && mode?.kind === 'original' && info?.stream.available) setMode({ kind: 'hls', level: 'auto' })
  }

  const onVideoError = () => {
    const v = ref.current
    if (!v?.getAttribute('src') || mode?.kind !== 'original') return
    // The browser could not play the original after all: try the converted stream once.
    if (info?.stream.available && pref !== 'original') { setMode({ kind: 'hls', level: 'auto' }); return }
    setError(info?.stream.available ? 'This browser cannot play the original file.' : "This video format can't play in the browser.")
  }

  const pick = (p: Pref) => {
    setMenu(false)
    setPref(p)
    if (p === 'auto') localStorage.removeItem(PREF_KEY)
    else localStorage.setItem(PREF_KEY, p)
    if (info) setMode(p === 'auto' ? choose(info, 'auto') : p === 'original' ? { kind: 'original' } : { kind: 'hls', level: p })
  }

  const qualities = info?.stream.available ? info.stream.qualities : []
  const shown = mode?.kind === 'original' ? 'Original' : mode?.level === 'auto' ? `Auto${current ? ` (${current})` : ''}` : `${mode?.level}p`

  // `absolute`/`fixed` from the caller (the Live Photo overlay) must win over our own `relative` default:
  // Tailwind emits `.relative` after `.absolute` in its stylesheet, so having both on one element is not a
  // tie broken by class order on the element, it is decided by that stylesheet order, and `.relative` always
  // wins. The video then never gets the full-size overlay it was positioned for (still loads, never shows).
  const positioned = /\b(?:absolute|fixed|sticky)\b/.test(className ?? '')
  return (
    <div className={cx(positioned ? '' : 'relative', 'flex items-center justify-center', className)}>
      {error ? (
        <div className="text-center text-sm text-zinc-300">
          <p>{error}</p>
          {downloadUrl && <a className="mt-3 inline-flex items-center gap-2 rounded-xl bg-white/10 px-4 py-2 hover:bg-white/20" href={downloadUrl}><Download className="size-4" /> Download original</a>}
        </div>
      ) : null}
      <video
        ref={ref} poster={poster} controls={controls} autoPlay={autoPlay} muted={muted} playsInline
        className={cx(fill ? 'size-full object-contain' : 'max-h-full max-w-full', error && 'hidden')}
        onEnded={onEnded} onError={onVideoError}
        onWaiting={() => { clearTimeout(stall.current); stall.current = setTimeout(autoSwitch, STALL_MS) }}
        onPlaying={() => clearTimeout(stall.current)} onSeeking={() => clearTimeout(stall.current)}
      />
      {controls && qualities.length > 0 && !error && (
        <div className={cx('absolute z-10', menuPos ?? 'right-3 top-3')}>
          <button
            onClick={() => setMenu((m) => !m)} aria-label="Video quality" title="Video quality"
            className="flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1.5 text-xs text-white hover:bg-black/70"
          >
            <Settings2 className="size-4" /> {shown}
          </button>
          {menu && (
            <div className="absolute right-0 mt-1 w-52 overflow-hidden rounded-xl bg-zinc-900/95 py-1 text-sm text-white shadow-xl ring-1 ring-white/10">
              {([['auto', 'Auto', 'Original when it plays here, else converted'], ['original', 'Original', 'The file as uploaded'], ...qualities.map((q) => [q.id, `${q.id}p`, `Converted, about ${(q.bitrate / 1e6).toFixed(1)} Mbps`])] as [string, string, string][]).map(([id, name, hint]) => (
                <button key={id} onClick={() => pick(id)} className={cx('block w-full px-3 py-1.5 text-left hover:bg-white/10', pref === id && 'text-sky-400')}>
                  <div>{name}</div>
                  <div className="text-xs text-zinc-400">{hint}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
