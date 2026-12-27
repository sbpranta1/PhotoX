export function bytes(n: number | null | undefined, digits = 1) {
  if (n == null || !Number.isFinite(n)) return '–'
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${i === 0 ? n : n.toFixed(digits)} ${u[i]}`
}
export const num = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString())
export const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.max(0, (a / b) * 100)) : 0)

/** takenAt is local wall-clock time without zone; parse it as local so it displays exactly as shot. */
export const parseLocal = (s: string) => new Date(s.length <= 19 ? s : s.slice(0, 19))

export function monthLabel(month: string) {
  const [y, m] = month.split('-').map(Number)
  return new Date(y!, m! - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
}
export function dayLabel(day: string) {
  const d = parseLocal(day + 'T00:00:00')
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - d.getTime()) / 86400000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  const sameYear = d.getFullYear() === today.getFullYear()
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}
export const dateTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '–')
// Note: dateStyle/timeStyle can't be combined with weekday etc. (toLocaleString throws), so spell the parts out.
export const localDateTime = (s: string) => parseLocal(s).toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function ago(s: string | null | undefined) {
  if (!s) return 'never'
  const sec = Math.round((Date.now() - new Date(s).getTime()) / 1000)
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  const abs = Math.abs(sec)
  if (abs < 60) return rtf.format(-sec, 'second')
  if (abs < 3600) return rtf.format(-Math.round(sec / 60), 'minute')
  if (abs < 86400) return rtf.format(-Math.round(sec / 3600), 'hour')
  if (abs < 86400 * 30) return rtf.format(-Math.round(sec / 86400), 'day')
  return new Date(s).toLocaleDateString()
}
export function duration(ms: number | null | undefined) {
  if (!ms) return ''
  const s = Math.round(ms / 1000)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(r).padStart(2, '0')}`
}
export function uptime(sec: number) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}
