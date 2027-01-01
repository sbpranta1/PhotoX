// End-to-end smoke test against a running server. Usage: BASE=http://127.0.0.1:8787 bun scripts/smoke.ts
// Start that server with PHOTOX_FACE_ENGINE=fake, PHOTOX_SMART_ENGINE=fake and PHOTOX_CREATE_ENGINE=fake, or the
// People (face grouping), Smart search and AI creation checks are skipped
// (they would otherwise need a 39 MB model download).
// Uses a fresh (empty) database: it performs first-run setup.
import sharp from 'sharp'
import * as OTPAuth from 'otpauth'
import yazl from 'yazl'

const BASE = (process.env.BASE ?? 'http://127.0.0.1:8787') + '/api'
let pass = 0, failed = 0
function check(name: string, ok: unknown, extra?: unknown) {
  if (ok) { pass++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}`, extra ?? '') }
}
async function call(method: string, path: string, opts: { token?: string; json?: unknown; body?: RequestInit['body']; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  let body = opts.body
  if (opts.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.json) }
  const res = await fetch(BASE + path, { method, headers, body })
  const ct = res.headers.get('content-type') ?? ''
  const data = ct.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer())
  return { status: res.status, data: data as any, headers: res.headers }
}

console.log('Server')
const info = await call('GET', '/server/info')
check('server info, setup required', info.status === 200 && info.data.setupRequired === true, info.data)

console.log('Auth')
const setup = await call('POST', '/auth/setup', { json: { name: 'Owner', email: 'owner@family.test', password: 'correct horse battery 1' } })
check('owner setup -> 201 admin', setup.status === 201 && setup.data.user.role === 'admin', setup.data)
const again = await call('POST', '/auth/setup', { json: { name: 'X', email: 'x@family.test', password: 'correct horse battery 1' } })
check('second setup rejected', again.status === 409, again.status)
const open = await call('POST', '/auth/register', { json: { name: 'Stranger', email: 's@x.test', password: 'correct horse battery 1' } })
check('open sign-up blocked (invite only)', open.status === 403 || open.status === 400, open)
const bad = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'wrong password here' } })
check('wrong password rejected', bad.status === 401, bad.status)
const login = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1', deviceName: 'smoke' } })
check('login', login.status === 200 && login.data.token, login.data)
const T = login.data.token as string
const me = await call('GET', '/users/me', { token: T })
check('GET /users/me', me.status === 200 && me.data.email === 'owner@family.test', me.data)
const anon = await call('GET', '/users/me')
check('anonymous rejected', anon.status === 401, anon.status)

console.log('Upload')
const jpeg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: { r: 30, g: 120, b: 200 } } })
  .composite([{ input: Buffer.from('<svg width="1600" height="1200"><circle cx="800" cy="600" r="400" fill="orange"/></svg>') }])
  .jpeg({ quality: 85 }).withExif({ IFD0: { Make: 'PhotoX', Model: 'SmokeCam' }, IFD2: { DateTimeOriginal: '2024:07:04 18:30:00' } }).toBuffer()
const up = await call('POST', '/assets', { token: T, body: jpeg, headers: { 'content-type': 'image/jpeg', 'x-filename': 'beach.jpg', 'x-file-modified': String(Date.parse('2024-07-04T18:30:00Z')) } })
check('upload jpeg', (up.status === 201 || up.status === 200) && up.data.id, up.data)
const id = up.data.id ?? up.data.asset?.id
const dup = await call('POST', '/assets', { token: T, body: jpeg, headers: { 'content-type': 'image/jpeg', 'x-filename': 'beach-copy.jpg' } })
check('duplicate detected', dup.data.duplicate === true || dup.data.id === id, dup.data)

// wait for background processing
let asset: any
for (let i = 0; i < 40; i++) {
  asset = (await call('GET', `/assets/${id}`, { token: T })).data
  if (asset.status === 'ready' || asset.status === 'failed' || asset.thumbhash) break
  await Bun.sleep(250)
}
check('processed (thumbhash + dimensions)', asset.thumbhash && asset.width === 1600 && asset.height === 1200, asset)
check('EXIF camera read', JSON.stringify(asset).includes('SmokeCam'), asset.exif ?? asset)
const thumb = await call('GET', `/assets/${id}/thumbnail?size=thumb`, { token: T })
check('thumbnail webp', thumb.status === 200 && (thumb.headers.get('content-type') ?? '').includes('webp'), thumb.status)
const prev = await call('GET', `/assets/${id}/thumbnail?size=preview`, { token: T })
check('preview webp', prev.status === 200, prev.status)
const orig = await call('GET', `/assets/${id}/original`, { token: T, headers: { range: 'bytes=0-99' } })
check('original with Range -> 206', orig.status === 206 && orig.data.length === 100, orig.status)

console.log('Timeline / library')
const buckets = await call('GET', '/timeline/buckets', { token: T })
check('timeline buckets', buckets.status === 200 && JSON.stringify(buckets.data).includes('2024-07'), buckets.data)
const bucket = await call('GET', '/timeline/bucket?month=2024-07', { token: T })
check('timeline bucket has asset', bucket.status === 200 && JSON.stringify(bucket.data).includes(id), bucket.data)
const fav = await call('PATCH', `/assets/${id}`, { token: T, json: { isFavorite: true } })
check('favorite', fav.status === 200 && fav.data.isFavorite === true, fav.data)
const alb = await call('POST', '/albums', { token: T, json: { title: 'Summer 2024' } })
check('create album', alb.status === 201 || alb.status === 200, alb.data)
const addA = await call('POST', `/albums/${alb.data.id}/assets`, { token: T, json: { ids: [id] } })
check('add to album', addA.status === 200, addA)
const zip = await call('POST', '/assets/download', { token: T, json: { ids: [id] } })
check('zip download', zip.status === 200 && zip.data[0] === 0x50 && zip.data[1] === 0x4b, zip.status)

console.log('Admin')
const stats = await call('GET', '/admin/stats', { token: T })
check('admin stats', stats.status === 200, stats.data)
const storage = await call('GET', '/admin/storage', { token: T })
check('admin storage overview', storage.status === 200 && Array.isArray(storage.data.locations), storage.data)
const settings = await call('GET', '/admin/settings', { token: T })
check('admin settings', settings.status === 200 && settings.data.registration?.enabled === false, settings.data)
const patch = await call('PATCH', '/admin/settings', { token: T, json: { auth: { google: { clientSecret: 'shh-very-secret' } } } })
check('secret saved and masked', patch.status === 200 && patch.data.auth.google.clientSecret === '********', patch.data?.auth)
const jobs = await call('GET', '/admin/jobs', { token: T })
check('admin jobs', jobs.status === 200, jobs.data)
const backup = await call('GET', '/admin/backup', { token: T })
check('admin backup status', backup.status === 200, backup.data)
const auditLog = await call('GET', '/admin/audit', { token: T })
check('audit log has entries', auditLog.status === 200 && JSON.stringify(auditLog.data).includes('login'), auditLog.data)

console.log('Invite flow')
const inv = await call('POST', '/admin/invites', { token: T, json: { email: 'mom@family.test' } })
check('create invite', inv.status === 201 && inv.data.token, inv.data)
const invInfo = await call('GET', `/auth/invites/${inv.data.token}`)
check('invite lookup', invInfo.status === 200, invInfo.data)
const wrongEmail = await call('POST', '/auth/register', { json: { name: 'Mom', email: 'other@family.test', password: 'correct horse battery 2', inviteToken: inv.data.token } })
check('invite locked to email', wrongEmail.status >= 400, wrongEmail.status)
const reg = await call('POST', '/auth/register', { json: { name: 'Mom', email: 'mom@family.test', password: 'correct horse battery 2', inviteToken: inv.data.token } })
check('register via invite', reg.status === 201 && reg.data.user.role === 'user', reg.data)
const reuse = await call('POST', '/auth/register', { json: { name: 'Mom2', email: 'mom@family.test', password: 'correct horse battery 2', inviteToken: inv.data.token } })
check('invite single-use', reuse.status >= 400, reuse.status)
const U = reg.data.token as string
const forbidden = await call('GET', '/admin/stats', { token: U })
check('non-admin blocked from admin', forbidden.status === 403, forbidden.status)
const otherAsset = await call('GET', `/assets/${id}`, { token: U })
check("user can't see owner's photo", otherAsset.status === 404, otherAsset.status)

console.log('MFA')
const ms = await call('POST', '/users/me/mfa/setup', { token: T })
check('mfa setup returns QR', ms.status === 200 && ms.data.qrSvg?.includes('<svg'), ms.status)
const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(ms.data.secret), digits: 6, period: 30 })
const en = await call('POST', '/users/me/mfa/enable', { token: T, json: { code: totp.generate() } })
check('mfa enable -> recovery codes', en.status === 200 && en.data.recoveryCodes?.length >= 8, en.data)
const l2 = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1' } })
check('login now needs MFA', l2.status === 200 && l2.data.mfaRequired === true && !l2.data.token, l2.data)
const badMfa = await call('POST', '/auth/mfa', { json: { ticket: l2.data.mfaTicket, code: '000000' } })
check('wrong TOTP rejected', badMfa.status === 401 || badMfa.status === 400, badMfa.status)
const l3 = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1' } })
const okMfa = await call('POST', '/auth/mfa', { json: { ticket: l3.data.mfaTicket, code: totp.generate() } })
check('TOTP completes login', okMfa.status === 200 && okMfa.data.token, okMfa.data)
const l4 = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1' } })
const rec = await call('POST', '/auth/mfa', { json: { ticket: l4.data.mfaTicket, code: en.data.recoveryCodes[0] } })
check('recovery code works', rec.status === 200 && rec.data.token, rec.data)
const l5 = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1' } })
const rec2 = await call('POST', '/auth/mfa', { json: { ticket: l5.data.mfaTicket, code: en.data.recoveryCodes[0] } })
check('recovery code single-use', rec2.status >= 400, rec2.status)

console.log('Phase 2: places, search, map, memories, duplicates')
async function waitReady(assetId: string, token: string) {
  let a: any
  for (let i = 0; i < 80; i++) {
    a = (await call('GET', `/assets/${assetId}`, { token })).data
    if (a.status === 'ready' || a.status === 'failed') break
    await Bun.sleep(250)
  }
  return a
}
// A fresh data dir downloads the GeoNames file at start-up; wait for it so the place checks are deterministic.
for (let i = 0; i < 240; i++) {
  const g = await call('GET', '/admin/geocoding', { token: T })
  if (g.data?.downloaded) break
  await Bun.sleep(500)
}
const scene = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 240, g: 200, b: 120 } } })
  .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}" viewBox="0 0 1600 1200"><rect x="100" y="700" width="1400" height="400" fill="#2a6"/><circle cx="1200" cy="300" r="180" fill="#f40"/><path d="M0 700 L500 200 L900 700 Z" fill="#555"/></svg>`) }])
const gpsExif = { IFD0: { Make: 'Google', Model: 'Pixel 8' }, IFD2: { DateTimeOriginal: '2023:12:26 10:00:00' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '39/1 31/1 47/1', GPSLongitudeRef: 'W', GPSLongitude: '119/1 48/1 50/1' } }
const renoJpg = await scene(1600, 1200).jpeg({ quality: 90 }).withExif(gpsExif).toBuffer()
const renoSmall = await scene(800, 600).jpeg({ quality: 45 }).withExif(gpsExif).toBuffer()
const u1 = await call('POST', '/assets', { token: T, body: renoJpg, headers: { 'content-type': 'image/jpeg', 'x-filename': 'reno-trip.jpg' } })
const u2 = await call('POST', '/assets', { token: T, body: renoSmall, headers: { 'content-type': 'image/jpeg', 'x-filename': 'reno-trip-whatsapp.jpg' } })
check('upload GPS photo + resized copy (not exact dupes)', u1.status === 201 && u2.status === 201 && u1.data.id !== u2.data.id, [u1.data, u2.data])
const reno = await waitReady(u1.data.id, T)
await waitReady(u2.data.id, T)
check('reverse geocoded to Reno, Nevada', reno.city === 'Reno' && reno.state === 'Nevada' && reno.country === 'United States', [reno.city, reno.state, reno.country])
check('asset detail: owned, no rendition', reno.owned === true && reno.hasEncodedVideo === false && typeof reno.ownerName === 'string', reno)
const s1 = await call('GET', '/search?q=reno', { token: T })
check('search by place', s1.status === 200 && s1.data.items.length === 2 && s1.data.total === 2, s1.data)
const s2 = await call('GET', '/search?q=smokecam', { token: T })
check('search by camera word', s2.status === 200 && s2.data.items.length === 1 && s2.data.items[0].id === id, s2.data)
const s3 = await call('GET', '/search?q=2023', { token: T })
check('search by year', s3.data.items.length === 2, s3.data.total)
const s4 = await call('GET', '/search?dateFrom=2024-07-01&dateTo=2024-07-04', { token: T })
check('search by date range (inclusive end)', s4.data.items.length === 1 && s4.data.items[0].id === id, s4.data)
const s5 = await call('GET', '/search?camera=Pixel%208&hasLocation=true&limit=1', { token: T })
check('search filters + paging', s5.data.items.length === 1 && s5.data.total === 2 && s5.data.nextCursor === 1, s5.data)
const s6 = await call('GET', '/search?q=%25', { token: T })
check('search escapes LIKE wildcards', s6.status === 200 && s6.data.total === 0, s6.data.total)
const sug = await call('GET', '/search/suggestions', { token: T })
check('suggestions: cameras, cities, years', sug.status === 200 && sug.data.cameras.some((x: any) => x.value === 'Pixel 8') && sug.data.cities.some((x: any) => x.value === 'Reno') && sug.data.years.length === 2, sug.data)
const mk = await call('GET', '/map/markers', { token: T })
check('map markers only located photos', mk.status === 200 && mk.data.length === 2 && Math.abs(mk.data[0].lat - 39.53) < 0.01, mk.data)
const mem = await call('GET', '/memories?date=2026-12-26', { token: T })
check('memories: on this day 3 years ago', mem.status === 200 && mem.data.length === 1 && mem.data[0].yearsAgo === 3 && mem.data[0].items.length === 2, mem.data)
const mem2 = await call('GET', '/memories?date=2026-06-01', { token: T })
check('memories: nothing on other dates', mem2.status === 200 && mem2.data.length === 0, mem2.data)
const dups = await call('GET', '/duplicates', { token: T })
const g = dups.data.groups?.find((x: any) => x.assets.some((a: any) => a.id === u1.data.id))
check('duplicates: resized copy grouped, keep the bigger one', dups.status === 200 && g && g.assets.length === 2 && g.suggestedKeepId === u1.data.id, dups.data)
const dis = await call('POST', '/duplicates/dismiss', { token: T, json: { keys: [g?.key] } })
const dups2 = await call('GET', '/duplicates', { token: T })
check('duplicates: dismiss hides group', dis.status === 200 && !dups2.data.groups.some((x: any) => x.key === g?.key), dups2.data)
await call('POST', '/duplicates/reset', { token: T })
check('duplicates: reset shows it again', (await call('GET', '/duplicates', { token: T })).data.groups.length >= 1)

console.log('Phase 2: family album sharing')
const dir = await call('GET', '/users/directory', { token: T })
const momId = dir.data.find((x: any) => x.email === 'mom@family.test')?.id
check('user directory lists mom (not me)', dir.status === 200 && momId && !dir.data.some((x: any) => x.email === 'owner@family.test'), dir.data)
const share = await call('POST', `/albums/${alb.data.id}/members`, { token: T, json: { userIds: [momId], role: 'viewer' } })
check('share album with mom', share.status === 200 && share.data.length === 1 && share.data[0].role === 'viewer', share.data)
const momAlbums = await call('GET', '/albums?filter=shared', { token: U })
check("album shows in mom's 'shared with me'", momAlbums.data.length === 1 && momAlbums.data[0].role === 'viewer' && momAlbums.data[0].ownerName === 'Owner', momAlbums.data)
const momView = await call('GET', `/assets/${id}`, { token: U })
check('mom can open a photo in the shared album', momView.status === 200 && momView.data.owned === false, momView.status)
check('mom can load its thumbnail', (await call('GET', `/assets/${id}/thumbnail`, { token: U })).status === 200)
check('mom still cannot open unshared photos', (await call('GET', `/assets/${u1.data.id}`, { token: U })).status === 404)
check('mom cannot edit the photo', (await call('PATCH', `/assets/${id}`, { token: U, json: { isFavorite: false } })).status === 404)
const momTl = await call('GET', `/timeline/buckets?view=album&albumId=${alb.data.id}`, { token: U })
check('mom can browse the album timeline', momTl.status === 200 && momTl.data.length === 1, momTl.data)
check("mom's own timeline stays hers", JSON.stringify((await call('GET', '/timeline/buckets', { token: U })).data) === '[]')
const momJpg = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 10, g: 200, b: 90 } } }).jpeg().toBuffer()
const mu = await call('POST', '/assets', { token: U, body: momJpg, headers: { 'content-type': 'image/jpeg', 'x-filename': 'mom.jpg' } })
await waitReady(mu.data.id, U)
check('viewer cannot add photos', (await call('POST', `/albums/${alb.data.id}/assets`, { token: U, json: { ids: [mu.data.id] } })).status === 403)
check('viewer cannot rename album', (await call('PATCH', `/albums/${alb.data.id}`, { token: U, json: { title: 'x' } })).status === 403)
await call('PATCH', `/albums/${alb.data.id}/members/${momId}`, { token: T, json: { role: 'contributor' } })
const madd = await call('POST', `/albums/${alb.data.id}/assets`, { token: U, json: { ids: [mu.data.id, u1.data.id] } })
check('contributor adds own photo (not others)', madd.status === 200 && madd.data.affected === 1, madd.data)
check("owner sees mom's contributed photo", (await call('GET', `/assets/${mu.data.id}`, { token: T })).status === 200)
const leave = await call('POST', `/albums/${alb.data.id}/leave`, { token: U })
check('mom leaves the album', leave.status === 200 && (await call('GET', `/assets/${id}`, { token: U })).status === 404, leave.status)
check("her photos leave with her", (await call('GET', `/assets/${mu.data.id}`, { token: T })).status === 404)

console.log('Phase 2: public links')
const link = await call('POST', '/shared-links', { token: T, json: { albumId: alb.data.id, password: 'grandma', expiresInDays: 7, allowDownload: true } })
check('create password link for album', link.status === 201 && link.data.token && link.data.hasPassword && link.data.expiresAt, link.data)
const tok = link.data.token
const locked = await call('GET', `/shared/${tok}`)
check('locked link -> 401 PASSWORD_REQUIRED with title', locked.status === 401 && locked.data.error.code === 'PASSWORD_REQUIRED' && locked.data.error.details?.title === 'Summer 2024', locked.data)
check('locked link hides photos', (await call('GET', `/shared/${tok}/assets`)).status === 401)
check('wrong password rejected', (await call('POST', `/shared/${tok}/unlock`, { json: { password: 'nope' } })).status === 401)
const unl = await call('POST', `/shared/${tok}/unlock`, { json: { password: 'grandma' } })
check('right password -> ticket + cookie', unl.status === 200 && unl.data.ticket && (unl.headers.get('set-cookie') ?? '').includes('px_share_'), unl.data)
const H = { 'x-share-ticket': unl.data.ticket }
const meta = await call('GET', `/shared/${tok}`, { headers: H })
check('unlocked meta', meta.status === 200 && meta.data.assetCount === 1 && meta.data.ownerName === 'Owner', meta.data)
const pa = await call('GET', `/shared/${tok}/assets`, { headers: H })
check('public asset list hides metadata by default', pa.status === 200 && pa.data.length === 1 && pa.data[0].originalFilename === null, pa.data)
check('public thumbnail', (await call('GET', `/shared/${tok}/assets/${id}/thumbnail?size=preview`, { headers: H })).status === 200)
check('public original download', (await call('GET', `/shared/${tok}/assets/${id}/original`, { headers: H })).status === 200)
check('photo outside the link -> 404', (await call('GET', `/shared/${tok}/assets/${u1.data.id}/thumbnail`, { headers: H })).status === 404)
await call('PATCH', `/shared-links/${link.data.id}`, { token: T, json: { allowDownload: false } })
check('downloads can be turned off', (await call('GET', `/shared/${tok}/assets/${id}/original`, { headers: H })).status === 403)
await call('PATCH', `/shared-links/${link.data.id}`, { token: T, json: { password: 'new-secret' } })
check('changing the password invalidates old tickets', (await call('GET', `/shared/${tok}`, { headers: H })).status === 401)
const l2nk = await call('POST', '/shared-links', { token: T, json: { assetIds: [u1.data.id, id] } })
const open2 = await call('GET', `/shared/${l2nk.data.token}/assets`)
check('link to selected photos (no password)', l2nk.status === 201 && open2.status === 200 && open2.data.length === 2, open2.data)
check("can't link someone else's photos", (await call('POST', '/shared-links', { token: U, json: { assetIds: [id] } })).status === 400)
const mine = await call('GET', '/shared-links', { token: T })
check('list my links', mine.status === 200 && mine.data.length === 2 && mine.data.some((x: any) => x.viewCount >= 1), mine.data)
await call('DELETE', `/shared-links/${l2nk.data.id}`, { token: T })
check('revoked link stops working', (await call('GET', `/shared/${l2nk.data.token}`)).status === 404)
check('garbage token -> 404', (await call('GET', '/shared/aaaaaaaaaaaaaaaaaaaaaaaa')).status === 404)
await call('PATCH', '/admin/settings', { token: T, json: { sharing: { publicLinksEnabled: false } } })
check('admin switch disables links', (await call('GET', `/shared/${tok}`)).status === 404 && (await call('POST', '/shared-links', { token: T, json: { assetIds: [id] } })).status === 403)
await call('PATCH', '/admin/settings', { token: T, json: { sharing: { publicLinksEnabled: true } } })

console.log('Phase 2: video transcoding admin')
const tp = await call('PATCH', '/admin/settings', { token: T, json: { transcode: { accel: 'vaapi', device: '/dev/dri/renderD128', videoCodec: 'h264', concurrency: 2 } } })
check('save VAAPI settings', tp.status === 200 && tp.data.transcode.accel === 'vaapi' && tp.data.transcode.preset === 'medium', tp.data?.transcode)
check('invalid transcode settings rejected', (await call('PATCH', '/admin/settings', { token: T, json: { transcode: { concurrency: 9 } } })).status === 400)
check('invalid bitrate rejected', (await call('PATCH', '/admin/settings', { token: T, json: { transcode: { maxBitrate: 'fast' } } })).status === 400)
const hw = await call('GET', '/admin/transcode/hardware', { token: T })
check('hardware detection responds', hw.status === 200 && typeof hw.data.ffmpeg.found === 'boolean' && Array.isArray(hw.data.devices), hw.data)
const tt = await call('POST', '/admin/transcode/test', { token: T, json: { accel: 'vaapi' } })
check('GPU test returns a result', tt.status === 200 && typeof tt.data.ok === 'boolean' && (hw.data.ffmpeg.found || /not installed/.test(tt.data.log)), tt.data)
check('non-admin blocked from transcode admin', (await call('GET', '/admin/transcode/hardware', { token: U })).status === 403)
check('video endpoint rejects photos', (await call('GET', `/assets/${id}/video`, { token: T })).status === 400)
check('clip endpoint rejects photos', (await call('GET', `/assets/${id}/clip`, { token: T })).status === 400)
const tlClip = await call('GET', `/assets/${id}`, { token: T })
check('asset says whether it has a preview clip', tlClip.data.hasClip === false, tlClip.data)
const geo = await call('GET', '/admin/geocoding', { token: T })
check('geocoding status', geo.status === 200 && geo.data.downloaded === true && geo.data.places > 100000, geo.data)
const rp = await call('POST', '/admin/jobs/reprocess', { token: T, json: { scope: 'hashes' } })
check('reprocess scopes', rp.status === 200 && (await call('POST', '/admin/jobs/reprocess', { token: T, json: { scope: 'transcode' } })).status === 200, rp.data)
const si = await call('GET', '/server/info', { token: T })
check('signed-in server info exposes map + sharing flags', si.data.mapEnabled === true && si.data.mapProvider === 'osm' && si.data.mapTileUrl.includes('{z}') && si.data.publicLinksEnabled === true, si.data)

console.log('Map providers')
const mc0 = await call('GET', '/map/config', { token: T })
check('map config defaults to OpenStreetMap', mc0.status === 200 && mc0.data.provider === 'osm' && mc0.data.google === null && mc0.data.tileUrl.includes('{z}'), mc0.data)
check('map config needs sign-in', (await call('GET', '/map/config')).status === 401)
check('google provider without a key rejected', (await call('PATCH', '/admin/settings', { token: T, json: { map: { provider: 'google' } } })).status === 400)
check('malformed google key rejected', (await call('PATCH', '/admin/settings', { token: T, json: { map: { provider: 'google', google: { apiKey: 'bad key<script>' } } } })).status === 400)
const gk = 'AIzaSyTestKey_0123456789-abcdefghijkl'
const gp = await call('PATCH', '/admin/settings', { token: T, json: { map: { provider: 'google', google: { apiKey: gk, mapType: 'hybrid' } } } })
check('switch to google maps', gp.status === 200 && gp.data.map.provider === 'google' && gp.data.map.google.apiKey === gk && gp.data.map.google.mapType === 'hybrid' && gp.data.map.google.mapId === '' && gp.data.map.tileUrl.includes('{z}'), gp.data.map)
const mc1 = await call('GET', '/map/config', { token: U })
check('family member gets the google config', mc1.status === 200 && mc1.data.provider === 'google' && mc1.data.google?.apiKey === gk && mc1.data.google?.mapType === 'hybrid', mc1.data)
const si2 = await call('GET', '/server/info', { token: T })
check('server info never carries the google key', si2.data.mapProvider === 'google' && !JSON.stringify(si2.data).includes(gk), si2.data)
check('and says nothing at all to a visitor', !JSON.stringify((await call('GET', '/server/info')).data).includes(gk))
const keep = await call('PATCH', '/admin/settings', { token: T, json: { map: { google: { mapId: 'abc123def456' } } } })
check('partial google patch keeps the key', keep.status === 200 && keep.data.map.google.apiKey === gk && keep.data.map.google.mapId === 'abc123def456', keep.data.map)
const off = await call('PATCH', '/admin/settings', { token: T, json: { map: { enabled: false } } })
const mcOff = await call('GET', '/map/config', { token: U })
check('disabled map hides the google key', off.status === 200 && mcOff.status === 200 && mcOff.data.enabled === false && mcOff.data.google === null, { off: off.status, offBody: off.data?.map ?? off.data, cfg: mcOff.data })
const aud = await call('GET', '/admin/audit', { token: T })
check('audit log never stores the google key', aud.status === 200 && JSON.stringify(aud.data).includes('admin.settings.updated') && !JSON.stringify(aud.data).includes(gk), aud.status)
const back = await call('PATCH', '/admin/settings', { token: T, json: { map: { enabled: true, provider: 'osm' } } })
const mc2 = await call('GET', '/map/config', { token: U })
check('switch back to OpenStreetMap', back.status === 200 && mc2.data.provider === 'osm' && mc2.data.google === null && back.data.map.google.apiKey === gk, mc2.data)

console.log('Phase 4: Duo (partner sharing)')
const sha1 = (b: Uint8Array) => new Bun.CryptoHasher('sha1').update(b).digest('hex')
const solid = (r: number, g: number, b: number, date: string) => sharp({ create: { width: 480, height: 360, channels: 3, background: { r, g, b } } })
  .jpeg().withExif({ IFD0: { Make: 'Apple', Model: 'iPhone 15' }, IFD2: { DateTimeOriginal: date } }).toBuffer()
const jpgH = (name: string) => ({ 'content-type': 'image/jpeg', 'x-filename': name })
const d0 = await call('GET', '/duo', { token: T })
check('no Duo yet', d0.status === 200 && d0.data.enabled === true && d0.data.duo === null, d0.data)
check("can't pair with yourself", (await call('POST', '/duo/invite', { token: T, json: { userId: me.data.id } })).status === 400)
const tCopy = await call('POST', '/assets', { token: T, body: momJpg, headers: jpgH('from-mom.jpg') })
check('same file from a second person: new item, no new file', tCopy.status === 201 && tCopy.data.id !== mu.data.id && tCopy.data.duplicate === false, tCopy.data)
const tCopyA = await waitReady(tCopy.data.id, T)
check('the copy is ready at once, with its own name', tCopyA.status === 'ready' && tCopyA.originalFilename === 'from-mom.jpg' && tCopyA.owned === true, tCopyA)
const st0 = await call('GET', '/admin/storage', { token: T })
check('admin storage reports dedup savings', st0.status === 200 && st0.data.dedup.savedBytes >= momJpg.length && st0.data.dedup.sharedFiles >= 1 && st0.data.dedup.pendingGroups === 0, st0.data.dedup)
const inv1 = await call('POST', '/duo/invite', { token: T, json: { userId: momId } })
check('invite mom to a Duo', inv1.status === 200 && inv1.data.duo?.status === 'pending' && inv1.data.duo.invitedByMe === true && inv1.data.duo.partner.id === momId, inv1.data)
check('one Duo per person', (await call('POST', '/duo/invite', { token: U, json: { userId: me.data.id } })).status === 409)
const pend = await call('GET', '/duo', { token: U })
check('mom sees the invite', pend.data.duo?.status === 'pending' && pend.data.duo.invitedByMe === false && pend.data.duo.partner.name === 'Owner', pend.data)
check('a pending Duo shares nothing', (await call('GET', `/assets/${mu.data.id}`, { token: T })).status === 404)
check("the inviter can't accept", (await call('POST', '/duo/accept', { token: T, json: {} })).status === 404)
const momOnly = await solid(200, 40, 160, '2022:05:01 12:00:00')
const momTwo = await solid(40, 40, 220, '2022:05:02 12:00:00')
const mo = await call('POST', '/assets', { token: U, body: momOnly, headers: jpgH('kids.jpg') })
const m2 = await call('POST', '/assets', { token: U, body: momTwo, headers: jpgH('park.jpg') })
await waitReady(mo.data.id, U); await waitReady(m2.data.id, U)
const acc = await call('POST', '/duo/accept', { token: U, json: { autoSave: false } })
check('mom accepts', acc.status === 200 && acc.data.duo?.status === 'active' && !!acc.data.duo.acceptedAt, acc.data)
const dT = await call('GET', '/duo', { token: T })
check('owner sees the Duo, shared count, saved space', dT.data.duo?.status === 'active' && dT.data.duo.sharedWithMe === 3 && dT.data.duo.savedBytes === momJpg.length, dT.data)
const tb = async (q: string) => JSON.stringify((await call('GET', `/timeline/buckets${q}`, { token: T })).data)
check('timeline Both shows partner months', (await tb('')).includes('2022-05'))
check('timeline Mine hides them', !(await tb('?who=mine')).includes('2022-05'))
const pb = await call('GET', '/timeline/bucket?month=2022-05&who=partner', { token: T })
check('partner items carry ownerId, no favorite leak', pb.status === 200 && pb.data.length === 2 && pb.data.every((x: any) => x.ownerId === momId && x.isFavorite === false), pb.data)
const nowMonth = String(tCopyA.takenAt).slice(0, 7)
const nb = JSON.stringify((await call('GET', `/timeline/bucket?month=${nowMonth}`, { token: T })).data)
check('a photo we both have shows once', nb.includes(tCopy.data.id) && !nb.includes(mu.data.id), nowMonth)
const nbMe = JSON.stringify((await call('GET', `/timeline/bucket?month=${nowMonth}&who=mine`, { token: T })).data)
const nbMom = JSON.stringify((await call('GET', `/timeline/bucket?month=${nowMonth}&who=partner`, { token: T })).data)
check("the Me tab has my copy, mom's tab has hers: one file, in both libraries", nbMe.includes(tCopy.data.id) && !nbMe.includes(mu.data.id) && nbMom.includes(mu.data.id) && !nbMom.includes(tCopy.data.id), nowMonth)
const pd = await call('GET', `/assets/${mo.data.id}`, { token: T })
check('open a partner photo (read-only)', pd.status === 200 && pd.data.owned === false && pd.data.fromPartner === true && pd.data.ownerName === 'Mom', pd.data)
check("can't change partner photos", (await call('PATCH', `/assets/${mo.data.id}`, { token: T, json: { isFavorite: true } })).status === 404)
check("can't trash partner photos", (await call('POST', '/assets/bulk', { token: T, json: { ids: [mo.data.id], action: 'trash' } })).data.affected === 0)
check('partner thumbnail loads', (await call('GET', `/assets/${mo.data.id}/thumbnail`, { token: T })).status === 200)
const sp = await call('GET', '/search?who=partner&q=iphone', { token: T })
check("search Partner's", sp.status === 200 && sp.data.total === 2, sp.data)
const ex = await call('POST', '/assets/exists', { token: T, json: { checksums: [sha1(momOnly), sha1(momJpg), 'f'.repeat(40)] } })
check('exists: mine vs partner', ex.status === 200 && ex.data.existing.length === 1 && ex.data.existing[0].id === tCopy.data.id && ex.data.partner.length === 1 && ex.data.partner[0].id === mo.data.id, ex.data)
const cl = await call('POST', '/assets/claim', { token: T, json: { checksums: [sha1(momTwo), 'e'.repeat(40)] } })
const claimedId = cl.data.claimed?.[0]?.id
check('claim a partner file instead of uploading', cl.status === 200 && cl.data.claimed.length === 1 && cl.data.claimed[0].alreadyHad === false && claimedId !== m2.data.id && cl.data.missing[0] === 'e'.repeat(40), cl.data)
const cl2 = await call('POST', '/assets/claim', { token: T, json: { checksums: [sha1(momTwo)] } })
check('claim again: already had it', cl2.data.claimed?.[0]?.alreadyHad === true && cl2.data.claimed[0].id === claimedId, cl2.data)
const sv = await call('POST', '/duo/save', { token: T, json: { ids: [mo.data.id] } })
const savedId = sv.data.saved?.[0]?.newId
check('save a partner photo to my library', sv.status === 200 && savedId && savedId !== mo.data.id, sv.data)
const mine2 = await call('GET', '/timeline/bucket?month=2022-05&who=mine', { token: T })
check('saved copies are mine', mine2.data.length === 2 && mine2.data.every((x: any) => x.ownerId === me.data.id), mine2.data)
check('no doubles for me', (await call('GET', '/timeline/bucket?month=2022-05', { token: T })).data.length === 2)
check('no doubles for mom', (await call('GET', '/timeline/bucket?month=2022-05', { token: U })).data.length === 2)
check('nothing new stored for saved copies', (await call('GET', '/duo', { token: T })).data.duo?.savedBytes === momJpg.length + momOnly.length + momTwo.length)
await call('POST', '/assets/bulk', { token: T, json: { ids: [savedId], action: 'trash' } })
const pdel = await call('POST', '/assets/bulk', { token: T, json: { ids: [savedId], action: 'delete' } })
const still = await call('GET', `/assets/${mo.data.id}/original`, { token: U })
check("deleting my copy keeps mom's file", pdel.data.affected === 1 && still.status === 200 && still.data.length === momOnly.length, [pdel.data, still.status])
await call('PATCH', '/duo', { token: U, json: { shareSince: '2023-01-01' } })
check('share-since date hides older photos', (await call('GET', `/assets/${mo.data.id}`, { token: T })).status === 404)
const back2 = await call('PATCH', '/duo', { token: U, json: { shareSince: null } })
check('share everything again', back2.data.duo?.myShareSince === null && (await call('GET', `/assets/${mo.data.id}`, { token: T })).status === 200, back2.data)
await call('PATCH', '/admin/settings', { token: T, json: { sharing: { duoEnabled: false } } })
const dOff = await call('GET', '/duo', { token: T })
check('admin can turn Duo off', dOff.data.enabled === false && (await call('GET', `/assets/${mo.data.id}`, { token: T })).status === 404 && (await call('GET', '/server/info', { token: T })).data.duoEnabled === false, dOff.data)
await call('PATCH', '/admin/settings', { token: T, json: { sharing: { duoEnabled: true } } })
const as1 = await call('PATCH', '/duo', { token: T, json: { autoSave: true } })
check('turn on auto-save', as1.status === 200 && as1.data.duo?.myAutoSave === true, as1.data)
const momNew = await solid(90, 160, 30, '2022:05:03 12:00:00')
const mn = await call('POST', '/assets', { token: U, body: momNew, headers: jpgH('new.jpg') })
await waitReady(mn.data.id, U)
let got: any
for (let i = 0; i < 40; i++) {
  got = (await call('POST', '/assets/exists', { token: T, json: { checksums: [sha1(momNew), sha1(momOnly)] } })).data
  if (got.existing.length === 2) break
  await Bun.sleep(250)
}
check('auto-save copies old and new partner photos', got.existing.length === 2, got)
const end = await call('DELETE', '/duo', { token: U })
check('end the Duo', end.status === 200 && (await call('GET', '/duo', { token: T })).data.duo === null)
check('partner photos go, saved ones stay', (await call('GET', `/assets/${m2.data.id}`, { token: T })).status === 404 && (await call('GET', `/assets/${claimedId}`, { token: T })).status === 200)
const keptFile = await call('GET', `/assets/${claimedId}/original`, { token: T })
check('a saved copy still opens its file', keptFile.status === 200 && keptFile.data.length === momTwo.length, keptFile.status)
await call('POST', '/duo/invite', { token: T, json: { userId: momId } })
const dec = await call('POST', '/duo/decline', { token: U })
check('decline an invite', dec.status === 200 && (await call('GET', '/duo', { token: T })).data.duo === null)
const dj = await call('POST', '/admin/storage/dedupe', { token: T })
check('merge identical files job starts', dj.status === 200 && typeof dj.data.jobId === 'number', dj.data)
check('non-admin cannot merge files', (await call('POST', '/admin/storage/dedupe', { token: U })).status === 403)
let djs: any
for (let i = 0; i < 60; i++) {
  djs = (await call('GET', '/admin/storage', { token: T })).data.dedup
  if (djs.job?.jobId === dj.data.jobId && (djs.job.status === 'done' || djs.job.status === 'failed')) break
  await Bun.sleep(250)
}
check('merge job finishes', djs.job?.status === 'done' && djs.pendingGroups === 0, djs)

console.log('Phase 4: Locked folder')
const ls0 = await call('GET', '/locked/status', { token: T })
check('no PIN yet', ls0.status === 200 && ls0.data.hasPin === false && ls0.data.unlocked === false && ls0.data.canUnlock === true, ls0.data)
check('lock needs a PIN first', (await call('POST', '/assets/bulk', { token: T, json: { ids: [u2.data.id], action: 'lock' } })).status === 400)
check('setting a PIN needs the password', (await call('POST', '/locked/pin', { token: T, json: { pin: '2468' } })).status === 403)
check('PIN must be digits', (await call('POST', '/locked/pin', { token: T, json: { pin: 'abcd', password: 'correct horse battery 1' } })).status === 400)
const pin = await call('POST', '/locked/pin', { token: T, json: { pin: '2468', password: 'correct horse battery 1' } })
check('set PIN', pin.status === 200, pin.data)
const lk = await call('POST', '/assets/bulk', { token: T, json: { ids: [u2.data.id], action: 'lock' } })
check('move a photo to the Locked folder', lk.data.affected === 1, lk.data)
check('locked photo hidden from detail, timeline, search', (await call('GET', `/assets/${u2.data.id}`, { token: T })).status === 404
  && !JSON.stringify((await call('GET', '/timeline/bucket?month=2023-12', { token: T })).data).includes(u2.data.id)
  && (await call('GET', '/search?q=reno', { token: T })).data.total === 1)
const lv = await call('GET', '/timeline/buckets?view=locked', { token: T })
check('Locked view needs the PIN', lv.status === 403 && lv.data.error?.code === 'LOCKED', lv.data)
check('locked photo skips the trash', (await call('POST', '/assets/bulk', { token: T, json: { ids: [u2.data.id], action: 'trash' } })).data.affected === 0)
check('wrong PIN rejected', (await call('POST', '/locked/unlock', { token: T, json: { pin: '0000' } })).status === 403)
const apiKey = await call('POST', '/users/me/api-keys', { token: T, json: { name: 'smoke-locked' } })
check('API keys cannot unlock', apiKey.status === 201 && (await call('POST', '/locked/unlock', { token: apiKey.data.key, json: { pin: '2468' } })).status === 403)
const ul = await call('POST', '/locked/unlock', { token: T, json: { pin: '2468' } })
check('right PIN opens it', ul.status === 200 && ul.data.unlocked === true && ul.data.count === 1 && !!ul.data.unlockedUntil, ul.data)
const lv2 = await call('GET', '/timeline/bucket?view=locked&month=2023-12', { token: T })
check('Locked view lists it', lv2.status === 200 && lv2.data.length === 1 && lv2.data[0].id === u2.data.id, lv2.data)
check('opens while unlocked', (await call('GET', `/assets/${u2.data.id}/thumbnail`, { token: T })).status === 200)
check('main timeline still hides it', !JSON.stringify((await call('GET', '/timeline/bucket?month=2023-12', { token: T })).data).includes(u2.data.id))
check('other devices stay locked', (await call('GET', `/assets/${u2.data.id}`, { token: okMfa.data.token })).status === 404)
await call('POST', '/locked/lock', { token: T })
check('lock now closes it', (await call('GET', `/assets/${u2.data.id}`, { token: T })).status === 404)
await call('POST', '/locked/unlock', { token: T, json: { pin: '2468' } })
const unl2 = await call('POST', '/assets/bulk', { token: T, json: { ids: [u2.data.id], action: 'unlock' } })
check('move it back out', unl2.data.affected === 1 && JSON.stringify((await call('GET', '/timeline/bucket?month=2023-12', { token: T })).data).includes(u2.data.id), unl2.data)
await call('POST', '/locked/lock', { token: T })

console.log('Phase 4: edits (original kept)')
const ed = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { rotate: 90 } })
check('rotate 90: size swaps, original size kept', ed.status === 200 && ed.data.width === 1200 && ed.data.height === 1600 && ed.data.originalWidth === 1600 && !!ed.data.editedAt && ed.data.edits?.rotate === 90, ed.data)
const dims = async (p: string) => { const r = await call('GET', p, { token: T }); return r.status === 200 ? await sharp(r.data).metadata() : null }
const pv = await dims(`/assets/${u1.data.id}/thumbnail?size=preview`)
check('preview shows the edit', pv && pv.height! > pv.width!, pv && [pv.width, pv.height])
const po = await dims(`/assets/${u1.data.id}/thumbnail?size=preview&original=1`)
check('original preview for the editor', po && po.width! > po.height!, po && [po.width, po.height])
const em = await dims(`/assets/${u1.data.id}/edited`)
check('download the edited JPEG at full size', em?.format === 'jpeg' && em.width === 1200 && em.height === 1600, em && [em.format, em.width, em.height])
const ed2 = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, filter: 'mono', brightness: 10 } })
check('crop + filter', ed2.status === 200 && ed2.data.width === 800 && ed2.data.height === 600, ed2.data)
const tlU1 = (await call('GET', '/timeline/bucket?month=2023-12', { token: T })).data.find((x: any) => x.id === u1.data.id)
check('timeline uses the edited size and a cache key', tlU1?.width === 800 && !!tlU1.editedAt, tlU1)
check('bad edit rejected', (await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { rotate: 45 } })).status === 400)
check("can't edit someone else's photo", (await call('PUT', `/assets/${mu.data.id}/edits`, { token: T, json: { rotate: 90 } })).status === 404)
const rv = await call('DELETE', `/assets/${u1.data.id}/edits`, { token: T })
check('revert to the original', rv.status === 200 && rv.data.edits === null && rv.data.width === 1600 && rv.data.editedAt === null, rv.data)
const og = await call('GET', `/assets/${u1.data.id}/original`, { token: T })
check('original file never changed', og.status === 200 && sha1(og.data) === sha1(renoJpg), og.data.length)
check('no edited download after revert', (await call('GET', `/assets/${u1.data.id}/edited`, { token: T })).status === 404)

console.log('Phase 4: rediscover + trips')
const parisExif = (d: string) => ({ IFD0: { Make: 'Google', Model: 'Pixel 8' }, IFD2: { DateTimeOriginal: d }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 51/1 24/1', GPSLongitudeRef: 'E', GPSLongitude: '2/1 21/1 8/1' } })
const tripBufs = await Promise.all([
  ...['2022:06:10 10:00:00', '2022:06:10 12:00:00', '2022:06:10 15:00:00', '2022:06:11 09:00:00', '2022:06:11 11:00:00', '2022:06:11 13:00:00']
    .map((d) => scene(480, 360).jpeg({ quality: 70 }).withExif(parisExif(d)).toBuffer()),
  ...['2021:03:01 09:00:00', '2021:03:01 10:00:00', '2021:03:01 11:00:00', '2021:04:01 10:00:00', '2021:05:01 10:00:00']
    .map((d) => scene(480, 360).jpeg({ quality: 70 }).withExif({ ...gpsExif, IFD2: { DateTimeOriginal: d } }).toBuffer()),
])
const tripIds: string[] = []
for (const [i, b] of tripBufs.entries()) tripIds.push((await call('POST', '/assets', { token: T, body: b, headers: jpgH(`trip-${i}.jpg`) })).data.id)
for (const x of tripIds) await waitReady(x, T)
const tr1 = await call('GET', '/memories/trips', { token: T })
const trip = tr1.data.trips?.[0]
check('trip found far from home', tr1.status === 200 && tr1.data.home && Math.abs(tr1.data.home.lat - 39.5) < 0.5 && tr1.data.trips.length === 1
  && trip.count === 6 && trip.days === 2 && trip.startDate === '2022-06-10' && trip.distanceKm > 8000, tr1.data)
check('trip named after the place', /Paris/.test(trip?.title ?? '') && trip.items.length === 6, trip?.title)
const rd = await call('GET', '/memories/rediscover?date=2026-12-26', { token: T })
check('rediscover: past days with 3+ photos', rd.status === 200 && rd.data.length === 3 && rd.data.every((d: any) => d.items.length >= 3 && d.title.length > 5), rd.data)
const rd2 = await call('GET', '/memories/rediscover?date=2026-12-26', { token: T })
check('the same picks all day', JSON.stringify(rd2.data.map((x: any) => x.date)) === JSON.stringify(rd.data.map((x: any) => x.date)))

// ---- Memories feed (carousel + stories) ----
console.log('Phase 5: memories feed')
const feedInv = await call('POST', '/admin/invites', { token: T, json: { email: 'kid@family.test' } })
const feedReg = await call('POST', '/auth/register', { json: { name: 'Kid', email: 'kid@family.test', password: 'correct horse battery 3', inviteToken: feedInv.data.token } })
const emptyFeed = await call('GET', '/memories/feed?date=2026-12-26', { token: feedReg.data.token })
check('memories feed: empty library -> []', emptyFeed.status === 200 && Array.isArray(emptyFeed.data) && emptyFeed.data.length === 0, emptyFeed.data)
check('memories feed needs a session', (await call('GET', '/memories/feed')).status === 401)
const feed = await call('GET', '/memories/feed?date=2026-12-26', { token: T })
const kinds = ['onthisday', 'trip', 'year', 'season', 'spotlight', 'place', 'videos', 'favorites']
const shapeOk = (c: any) => typeof c.id === 'string' && kinds.includes(c.kind) && typeof c.title === 'string' && typeof c.subtitle === 'string'
  && /^#[0-9a-f]{6}$/.test(c.accent) && Array.isArray(c.items) && c.items.length >= 4 && c.items.length <= 40
  && c.items.some((x: any) => x.id === c.coverId) && c.items.every((x: any) => typeof x.takenAt === 'string')
check('memories feed: cards with items, cover and accent', feed.status === 200 && feed.data.length > 0 && feed.data.every(shapeOk), feed.data)
check('memories feed: at most 10 cards, unique ids', feed.data.length <= 10 && new Set(feed.data.map((c: any) => c.id)).size === feed.data.length, feed.data.map((c: any) => c.id))
check('memories feed: the Paris trip is a card', feed.data.some((c: any) => c.kind === 'trip' && /^Trip to Paris/.test(c.title) && c.subtitle === 'Jun 2022'), feed.data.map((c: any) => [c.kind, c.title]))
const feed2 = await call('GET', '/memories/feed?date=2026-12-26', { token: T })
check('memories feed: the same cards all day', JSON.stringify(feed2.data) === JSON.stringify(feed.data))
const feed3 = await call('GET', '/memories/feed?date=2026-12-26&limit=1', { token: T })
check('memories feed: limit', feed3.data.length === 1, feed3.data.length)
check('memories feed: items are in time order', feed.data.every((c: any) => c.items.every((x: any, i: number) => i === 0 || x.takenAt >= c.items[i - 1].takenAt)))
// A date shaped right but off the calendar must be refused, not run into make_date() and 500.
for (const bad of ['2026-99-99', '2026-02-30']) {
  for (const path of ['/memories', '/memories/feed', '/memories/rediscover']) {
    const r = await call('GET', `${path}?date=${bad}`, { token: T })
    check(`${path}?date=${bad} -> 400`, r.status === 400, r.status)
  }
}

console.log('Phase 4: album comments and hearts')
await call('POST', `/albums/${alb.data.id}/members`, { token: T, json: { userIds: [momId], role: 'viewer' } })
const cm = await call('POST', `/albums/${alb.data.id}/activity`, { token: U, json: { body: 'Lovely beach!' } })
check('a viewer can comment', cm.status === 200 && cm.data.mine === true && cm.data.user.id === momId, cm.data)
const tc = await call('POST', `/albums/${alb.data.id}/activity`, { token: T, json: { body: 'Nice shot', assetId: id } })
check('comment on a photo in the album', tc.status === 200 && tc.data.assetId === id, tc.data)
check('the photo must be in the album', (await call('POST', `/albums/${alb.data.id}/activity`, { token: T, json: { body: 'x', assetId: u1.data.id } })).status === 404)
const lk1 = await call('PUT', `/albums/${alb.data.id}/like`, { token: U, json: { liked: true } })
const lk2 = await call('PUT', `/albums/${alb.data.id}/like`, { token: U, json: { liked: true } })
check('a heart is a toggle, not a counter', lk1.data.likes === 1 && lk2.data.likes === 1 && lk2.data.likedByMe === true, [lk1.data, lk2.data])
const al = await call('GET', `/albums/${alb.data.id}/activity`, { token: T })
check('owner sees the whole thread', al.status === 200 && al.data.comments === 2 && al.data.likes === 1 && al.data.likedByMe === false && al.data.items.length === 3, al.data)
const ph = await call('GET', `/albums/${alb.data.id}/activity?assetId=${id}`, { token: U })
check('per-photo thread', ph.data.items?.length === 1 && ph.data.items[0].body === 'Nice shot' && ph.data.items[0].mine === false, ph.data)
check("can't delete someone else's comment", (await call('DELETE', `/albums/${alb.data.id}/activity/${tc.data.id}`, { token: U })).status === 404)
check('album owner can delete any comment', (await call('DELETE', `/albums/${alb.data.id}/activity/${cm.data.id}`, { token: T })).status === 200)
const unh = await call('PUT', `/albums/${alb.data.id}/like`, { token: U, json: { liked: false } })
check('un-heart', unh.data.likes === 0 && unh.data.likedByMe === false, unh.data)
await call('DELETE', `/albums/${alb.data.id}/members/${momId}`, { token: T })
const gone = (await call('GET', `/albums/${alb.data.id}/activity`, { token: U })).status
check('a removed member loses the thread', gone === 404 || gone === 403, gone)

console.log('Trash')
const del = await call('POST', '/assets/bulk', { token: T, json: { ids: [id], action: 'trash' } })
check('move to trash', del.status === 200, del.data)
const tr = await call('GET', '/timeline/buckets?view=trash', { token: T })
check('trash view lists it', JSON.stringify(tr.data).includes('2024-07'), tr.data)
const res = await call('POST', '/trash/restore-all', { token: T })
check('restore all', res.status === 200, res.data)

console.log('Google sign-in for apps')
const gOn = await call('PATCH', '/admin/settings', { token: T, json: { auth: { google: { enabled: true, clientId: 'smoke.apps.googleusercontent.com' } } } })
check('google enabled', gOn.status === 200, gOn.data)
const ch = 'ALK123LPhk8uyZTV8nfu9HAdAUJ8Qm2a6hct_dLKRcw'
const noPkce = await fetch(`${BASE}/auth/google/start?app=photox`, { redirect: 'manual' })
check('app start without PKCE refused', noPkce.status === 400, noPkce.status)
const badApp = await fetch(`${BASE}/auth/google/start?app=evil&challenge=${ch}`, { redirect: 'manual' })
check('unknown app scheme refused', badApp.status === 400, badApp.status)
const gStart = await fetch(`${BASE}/auth/google/start?app=photox&challenge=${ch}`, { redirect: 'manual' })
const gLoc = new URL(gStart.headers.get('location') ?? 'http://x')
const gState = JSON.parse(Buffer.from((gLoc.searchParams.get('state') ?? '.').split('.')[0], 'base64url').toString() || '{}')
check('app start redirects to Google with the web client', gStart.status === 302 && gLoc.host === 'accounts.google.com' && gLoc.searchParams.get('client_id') === 'smoke.apps.googleusercontent.com' && gLoc.searchParams.get('redirect_uri')?.endsWith('/api/auth/google/callback'), gLoc.toString())
check('state carries the app and challenge', gState.app === 'photox' && gState.challenge === ch, gState)
const cb = await fetch(`${BASE}/auth/google/callback?error=access_denied&state=${encodeURIComponent(gLoc.searchParams.get('state') ?? '')}`, { redirect: 'manual' })
check('app sign-in errors go back to the app', cb.status === 302 && (cb.headers.get('location') ?? '').startsWith('photox://auth?error='), cb.headers.get('location'))
const forged = gLoc.searchParams.get('state')!.replace(/^[^.]+/, Buffer.from(JSON.stringify({ ...gState, challenge: 'x'.repeat(43) })).toString('base64url'))
const cbForged = await fetch(`${BASE}/auth/google/callback?error=x&state=${encodeURIComponent(forged)}`, { redirect: 'manual' })
check('a tampered state is ignored (web login, not the app)', (cbForged.headers.get('location') ?? '').startsWith('/login?'), cbForged.headers.get('location'))
const gEx = await call('POST', '/auth/google/exchange', { json: { code: gLoc.searchParams.get('state'), verifier: 'dBjftJeZ4CVP-mJ92K9qpyBz2sT8nGlg9QyxmgnN6s8' } })
check('a state ticket is not an app code', gEx.status === 401, gEx)
const exJunk = await call('POST', '/auth/google/exchange', { json: { code: 'junk.junkjunk', verifier: 'x'.repeat(43) } })
check('junk app code refused', exJunk.status === 401, exJunk)
await call('PATCH', '/admin/settings', { token: T, json: { auth: { google: { enabled: false } } } })

// ---------- Passkeys (WebAuthn) ----------
// A real ceremony needs an authenticator, which a headless script has none of: these checks cover
// the options endpoints, the gates around them and that junk responses are refused.
console.log('Passkeys')
const pkAnon = await call('GET', '/passkeys')
check('passkey list needs a session', pkAnon.status === 401, pkAnon.status)
const pkList = await call('GET', '/passkeys', { token: T })
check('no passkeys yet', pkList.status === 200 && Array.isArray(pkList.data) && pkList.data.length === 0, pkList.data)
const pkNoReauth = await call('POST', '/passkeys/register/options', { token: T, json: {} })
check('adding a passkey needs re-authentication', pkNoReauth.status === 403 && pkNoReauth.data.error?.code === 'REAUTH_REQUIRED', pkNoReauth.data)
const pkWrongPw = await call('POST', '/passkeys/register/options', { token: T, json: { password: 'not my password' } })
check('a wrong password does not unlock it', pkWrongPw.status === 403, pkWrongPw.data)
const pkOpts = await call('POST', '/passkeys/register/options', { token: T, json: { password: 'correct horse battery 1' } })
check('registration options', pkOpts.status === 200 && typeof pkOpts.data.challenge === 'string' && pkOpts.data.rp?.id === '127.0.0.1', pkOpts.data)
check('registration asks for a discoverable, user-verified credential',
  pkOpts.data.authenticatorSelection?.residentKey === 'required' && pkOpts.data.authenticatorSelection?.userVerification === 'required', pkOpts.data.authenticatorSelection)
const pkJunkReg = await call('POST', '/passkeys/register/verify', { token: T, json: { response: { id: 'nope', response: { clientDataJSON: 'e30' } } } })
check('a junk registration response is refused', pkJunkReg.status === 400, pkJunkReg.data)
const pkReauth = await call('POST', '/passkeys/reauth/options', { token: T })
check('no passkey to re-authenticate with', pkReauth.status === 400 && pkReauth.data.error?.code === 'NO_PASSKEYS', pkReauth.data)
const pkLoginOpts = await call('POST', '/passkeys/login/options', { json: {} })
check('sign-in options need no session', pkLoginOpts.status === 200 && typeof pkLoginOpts.data.challenge === 'string' && pkLoginOpts.data.rpId === '127.0.0.1', pkLoginOpts.data)
check('sign-in requires user verification', pkLoginOpts.data.userVerification === 'required', pkLoginOpts.data)
check('sign-in is usernameless (no credential list leaked)', pkLoginOpts.data.allowCredentials === undefined || pkLoginOpts.data.allowCredentials.length === 0, pkLoginOpts.data.allowCredentials)
// The email hint is ignored on purpose: an answer that depended on it would say whether an account
// exists, and would hand out that account's credential IDs. Every caller gets the same reply, so
// known, unknown and absent emails differ only in the random challenge.
const pkShape = (d: any) => JSON.stringify({ ...d, challenge: '' })
const pkHintKnown = await call('POST', '/passkeys/login/options', { json: { email: 'owner@family.test' } })
const pkHintUnknown = await call('POST', '/passkeys/login/options', { json: { email: 'nobody@family.test' } })
check('an unknown email still gets options (no account enumeration)', pkHintUnknown.status === 200 && typeof pkHintUnknown.data.challenge === 'string', pkHintUnknown.data)
check('a known email gets options too', pkHintKnown.status === 200 && typeof pkHintKnown.data.challenge === 'string', pkHintKnown.data)
check('known, unknown and no email are answered identically', pkShape(pkHintKnown.data) === pkShape(pkHintUnknown.data) && pkShape(pkHintUnknown.data) === pkShape(pkLoginOpts.data),
  [pkShape(pkHintKnown.data), pkShape(pkHintUnknown.data), pkShape(pkLoginOpts.data)])
check('a known email leaks no credential IDs', !pkHintKnown.data.allowCredentials?.length, pkHintKnown.data.allowCredentials)
const pkJunkLogin = await call('POST', '/passkeys/login/verify', { json: { response: { id: 'nope', response: { clientDataJSON: 'e30' } } } })
check('a junk sign-in response is refused', pkJunkLogin.status === 401, pkJunkLogin.data)
// A well-formed v4 UUID that belongs to nobody (zod rejects the all-zero one as not a real UUID).
const pkGone = '11111111-1111-4111-8111-111111111111'
const pkDel = await call('DELETE', `/passkeys/${pkGone}`, { token: T })
check('deleting an unknown passkey -> 404', pkDel.status === 404, pkDel.status)
const pkRename = await call('PATCH', `/passkeys/${pkGone}`, { token: T, json: { deviceName: 'Phone' } })
check('renaming an unknown passkey -> 404', pkRename.status === 404, pkRename.status)

// ---------- Editor (full adjustment set, looks, straighten, Enhance) ----------
// Covers the extended EditsSchema: every slider round-trips, the geometry still reports the right
// rendered size, old payloads keep working, and Enhance is a plain histogram read.
console.log('Editor')
const edAll = {
  exposure: 12, brilliance: 10, highlights: -20, shadows: 25, contrast: 15, brightness: 8, blackPoint: 6,
  saturation: 18, vibrance: 22, warmth: -14, tint: 9,
  sharpness: 30, definition: 20, vignette: 25,
  filter: 'driftwood', filterStrength: 70,
}
const edS1 = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: edAll })
check('every new slider saves', edS1.status === 200 && Object.entries(edAll).every(([k, v]) => (edS1.data.edits as any)?.[k] === v), edS1.data.edits)
const edS1b = await call('GET', `/assets/${u1.data.id}`, { token: T })
check('and comes back on a re-read', Object.entries(edAll).every(([k, v]) => (edS1b.data.edits as any)?.[k] === v), edS1b.data.edits)
const edRender = await dims(`/assets/${u1.data.id}/edited`)
check('the edited render is still full size', edRender?.width === 1600 && edRender.height === 1200, edRender && [edRender.width, edRender.height])
const edStr = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { straighten: 10 } })
check('straighten auto-zooms, so the size shrinks but the aspect holds', edStr.status === 200 && edStr.data.width! < 1600 && Math.abs(edStr.data.width! / edStr.data.height! - 4 / 3) < 0.02, [edStr.data.width, edStr.data.height])
const edStrRender = await dims(`/assets/${u1.data.id}/edited`)
check('the straightened render matches the reported size', edStrRender?.width === edStr.data.width && edStrRender?.height === edStr.data.height, edStrRender && [edStrRender.width, edStrRender.height])
const edFlip = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { flipH: true, flipV: true, rotate: 270 } })
check('both mirrors plus a quarter turn', edFlip.status === 200 && edFlip.data.edits?.flipH === true && edFlip.data.edits?.flipV === true && edFlip.data.width === 1200, edFlip.data.edits)
check('an unknown look is refused', (await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { filter: 'instamatic' } })).status === 400)
check('a strength above 100 is refused', (await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { filterStrength: 140 } })).status === 400)
check('a straighten past the limit is refused', (await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { straighten: 60 } })).status === 400)
check('an out-of-range slider is refused', (await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { vibrance: 500 } })).status === 400)
const edOld = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { brightness: 10, contrast: -5, filter: 'warm', rotate: 90 } })
check('a pre-upgrade payload still works and fills in neutrals', edOld.status === 200 && edOld.data.edits?.brightness === 10 && edOld.data.edits?.exposure === 0 && edOld.data.edits?.filterStrength === 100, edOld.data.edits)
const enh = await call('GET', `/assets/${u1.data.id}/enhance`, { token: T })
// Auto is deliberately timid, so which sliders it names depends on the photo: all that is
// promised is that every one it names is an in-range slider value.
const enhOk = enh.status === 200 && typeof enh.data === 'object' && Object.values(enh.data).every((v: any) => typeof v === 'number' && v >= -100 && v <= 100)
check('Enhance suggests in-range slider values', enhOk, enh.data)
check('Enhance needs a session', (await call('GET', `/assets/${u1.data.id}/enhance`)).status === 401)
check("Enhance refuses someone else's photo", (await call('GET', `/assets/${mu.data.id}/enhance`, { token: T })).status === 404)
const enhApplied = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: enh.data })
check('the suggestion is accepted as-is', enhApplied.status === 200, enhApplied.data)
// A crop that runs off the edge passes the schema; the render clamps it, and the size the
// grid is told has to be the size that comes out.
const edOff = await call('PUT', `/assets/${u1.data.id}/edits`, { token: T, json: { crop: { x: 0.9, y: 0, w: 1, h: 1 } } })
const edOffRender = await dims(`/assets/${u1.data.id}/edited`)
check('an off-edge crop is reported at the size it renders at',
  edOff.status === 200 && edOffRender?.width === edOff.data.width && edOffRender?.height === edOff.data.height && edOff.data.width! < 400,
  [edOff.data.width, edOff.data.height, edOffRender && [edOffRender.width, edOffRender.height]])
const edRv = await call('DELETE', `/assets/${u1.data.id}/edits`, { token: T })
check('reset clears the lot', edRv.status === 200 && edRv.data.edits === null && edRv.data.width === 1600 && edRv.data.editedAt === null, edRv.data)
const ogAfter = await call('GET', `/assets/${u1.data.id}/original`, { token: T })
check('the original is still byte-identical', ogAfter.status === 200 && sha1(ogAfter.data) === sha1(renoJpg), ogAfter.data.length)

// ---------- Import from Google Photos / iCloud ----------
// Fake Takeout and Apple exports built here: two parts, a sidecar that lands in a different part than its
// photo, a truncated supplemental name, an album folder, a year folder, a trash folder, a "(1)" duplicate
// and an "-edited" copy. No real export is shipped with the repo, so this is the closest stand-in.
console.log('Import')
const impJpg = async (r: number, g: number, b: number, w = 640) => sharp({ create: { width: w, height: 480, channels: 3, background: { r, g, b } } }).jpeg({ quality: 80 }).toBuffer()
const impA = await impJpg(200, 40, 40)
const impB = await impJpg(40, 200, 40, 600)
const impC = await impJpg(40, 40, 200, 560)
const impD = await impJpg(220, 200, 20, 520)

const zipBytes = async (entries: [string, Buffer | string][]) => {
  const z = new yazl.ZipFile()
  for (const [p, d] of entries) z.addBuffer(Buffer.isBuffer(d) ? d : Buffer.from(d), p, { compress: false })
  z.end()
  const parts: Buffer[] = []
  for await (const c of z.outputStream as AsyncIterable<Uint8Array>) parts.push(Buffer.from(c))
  return Buffer.concat(parts)
}
const G = 'Takeout/Google Photos'
const part1 = await zipBytes([
  ['Takeout/archive_browser.html', '<html>junk</html>'],
  [`${G}/Photos from 2019/IMG_A.jpg`, impA],
  [`${G}/Photos from 2019/IMG_A.jpg.supplemental-metadata.json`, JSON.stringify({
    title: 'IMG_A.jpg', description: 'Golden Gate at dusk', favorited: true,
    photoTakenTime: { timestamp: '1561939200' }, geoData: { latitude: 37.8199, longitude: -122.4783, altitude: 7 },
  })],
  [`${G}/Photos from 2019/IMG_A(1).jpg`, impA],
  [`${G}/Beach Trip/IMG_B.jpg`, impB],
  [`${G}/Beach Trip/metadata.json`, JSON.stringify({ title: 'Beach Trip', description: 'Summer 2019' })],
  [`${G}/Trash/IMG_T.jpg`, impC],
])
const part2 = await zipBytes([
  // The photo is in part 1 and its sidecar here, with the name Takeout cut short.
  [`${G}/Beach Trip/IMG_B.jpg.supplemental-metad.json`, JSON.stringify({ photoTakenTime: { timestamp: '1567312200' }, description: 'The beach' })],
  [`${G}/Photos from 2019/IMG_A-edited.jpg`, impD],
])

/** Declare a part, send its bytes through the resumable upload protocol, then hand it to the import. */
async function sendPart(importId: string, name: string, bytes: Buffer, token = T) {
  const dec = await call('POST', `/imports/${importId}/archives`, { token, json: { filename: name, size: bytes.length } })
  if (dec.status !== 201) return dec
  const piece = dec.data.pieceBytes as number
  for (let off = 0; off < bytes.length; off += piece) {
    const put = await call('PUT', `/uploads/${dec.data.uploadId}?offset=${off}`, {
      token, body: bytes.subarray(off, off + piece), headers: { 'content-type': 'application/octet-stream' },
    })
    if (put.status !== 200) return put
  }
  return call('POST', `/imports/${importId}/archives/${dec.data.uploadId}/finish`, { token })
}

/** Read the SSE stream to the end, returning every ImportStatus it sent. */
async function importEvents(importId: string, token = T) {
  const res = await fetch(`${BASE}/imports/${importId}/events`, { headers: { authorization: `Bearer ${token}` } })
  const seen: any[] = []
  if (!res.ok || !res.body) return { contentType: res.headers.get('content-type') ?? '', seen }
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const blocks = buf.split('\n\n')
    buf = blocks.pop() ?? ''
    for (const b of blocks) {
      const data = b.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')
      if (data) seen.push(JSON.parse(data))
    }
    if (seen.at(-1)?.finished) break
  }
  await reader.cancel().catch(() => {})
  return { contentType: res.headers.get('content-type') ?? '', seen }
}

check('import needs a session', (await call('POST', '/imports', { json: { source: 'google' } })).status === 401)
check('an unknown source is refused', (await call('POST', '/imports', { token: T, json: { source: 'dropbox' } })).status === 400)
const impNew = await call('POST', '/imports', { token: T, json: { source: 'google' } })
check('start a Google Photos import', impNew.status === 201 && impNew.data.status === 'uploading' && impNew.data.bytesTotal === 0, impNew.data)
const impId = impNew.data.id as string
check('nothing to import yet', (await call('POST', `/imports/${impId}/start`, { token: T })).status === 409)
const impP1 = await sendPart(impId, 'takeout-20240101-001.zip', part1)
check('part 1 uploads and is accepted', impP1.status === 200 && impP1.data.status === 'ready' && impP1.data.archives.length === 1, impP1.data)
const impP2 = await sendPart(impId, 'takeout-20240101-002.zip', part2)
check('part 2 joins the same import', impP2.status === 200 && impP2.data.archives.length === 2 && impP2.data.bytesTotal === part1.length + part2.length, impP2.data)
check("another user cannot see someone else's import", (await call('GET', `/imports/${impId}`, { token: U })).status === 404)
check('another user cannot add parts to it', (await call('POST', `/imports/${impId}/archives`, { token: U, json: { filename: 'x.zip', size: 10 } })).status === 404)

const impStart = await call('POST', `/imports/${impId}/start`, { token: T })
check('the import starts', impStart.status === 200 && (impStart.data.status === 'indexing' || impStart.data.status === 'importing'), impStart.data)
const impStream = await importEvents(impId)
check('progress arrives as Server-Sent Events', impStream.contentType.includes('text/event-stream'), impStream.contentType)
check('more than one progress snapshot is sent', impStream.seen.length > 1, impStream.seen.length)
// Snapshots are sampled, not queued: a library this small finishes inside one sampling window, so the
// per-file snapshots in between are legitimately coalesced away. Only the phase is promised on each one.
check('every snapshot says what the import is doing', impStream.seen.every((s) => !!s.phase), impStream.seen.map((s) => [s.phase, s.currentFile]))
check('counters only ever grow', impStream.seen.every((s, i) => i === 0 || s.total >= impStream.seen[i - 1].total), impStream.seen.map((s) => s.total))
check('the stream ends when the import does', impStream.seen.at(-1)?.finished === true, impStream.seen.at(-1))

let impDone: any
for (let i = 0; i < 120; i++) {
  impDone = (await call('GET', `/imports/${impId}`, { token: T })).data
  if (impDone.finished) break
  await Bun.sleep(250)
}
check('the import finishes', impDone.status === 'done' && impDone.phase === 'Finished' && impDone.error === null, impDone)
check('every media file was counted', impDone.total === 5, impDone)
check('two photos imported, one duplicate, two skipped', impDone.imported === 2 && impDone.duplicates === 1 && impDone.skipped === 2, impDone)
check('nothing failed', impDone.failed === 0, impDone)
check('the parts are all marked read', impDone.archives.every((a: any) => a.done), impDone.archives)
check('bytes are accounted for', impDone.bytesDone > 0 && impDone.bytesTotal > 0, [impDone.bytesDone, impDone.bytesTotal])

// The timeline shape has no file name, so names are checked on the asset itself.
const impDetail = async (q: string) => {
  const found = await call('GET', `/search?q=${encodeURIComponent(q)}`, { token: T })
  const full = await Promise.all((found.data.items ?? []).map((x: any) => call('GET', `/assets/${x.id}`, { token: T }).then((r) => r.data)))
  return { total: found.data.total as number, full }
}
const impA_ = await impDetail('IMG_A')
const impFullA = impA_.full.find((x: any) => x.originalFilename === 'IMG_A.jpg')
check('the photo is in the library once', impA_.full.filter((x: any) => x.originalFilename === 'IMG_A.jpg').length === 1, impA_.full.map((x: any) => x.originalFilename))
check('the sidecar date was used', impFullA?.takenAt?.startsWith('2019-07-01'), impFullA?.takenAt)
check('the sidecar place was used', Math.abs(impFullA?.latitude - 37.8199) < 0.001 && Math.abs(impFullA?.longitude + 122.4783) < 0.001, [impFullA?.latitude, impFullA?.longitude])
check('the caption came across', impFullA?.description === 'Golden Gate at dusk', impFullA?.description)
check('the favourite came across', impFullA?.isFavorite === true, impFullA?.isFavorite)
check('an "-edited" copy is not imported on top of its original', !impA_.full.some((x: any) => x.originalFilename?.includes('-edited')), impA_.full.map((x: any) => x.originalFilename))

const impFullB = (await impDetail('IMG_B')).full.find((x: any) => x.originalFilename === 'IMG_B.jpg')
check('a sidecar from another part still finds its photo', impFullB?.takenAt?.startsWith('2019-09-01') && impFullB?.description === 'The beach', [impFullB?.takenAt, impFullB?.description])
const impAlbums = await call('GET', '/albums', { token: T })
const impAlbum = (impAlbums.data as any[]).find((a) => a.title === 'Beach Trip')
check('the album folder became an album, with the photo in it', impAlbum?.assetCount === 1, impAlbums.data)
check("and the folder's own description came with it", impAlbum?.description === 'Summer 2019', impAlbum?.description)
check('nothing from the trash folder arrived', !(await call('GET', '/search?q=IMG_T', { token: T })).data.items?.length)

const impIssues = await call('GET', `/imports/${impId}/issues`, { token: T })
check('the skipped "-edited" copy is reported', impIssues.status === 200 && impIssues.data.issues.some((i: any) => /edited copy/.test(i.reason)), impIssues.data)
const impCsv = await call('GET', `/imports/${impId}/report.csv`, { token: T })
check('the report downloads as CSV', impCsv.status === 200 && (impCsv.headers.get('content-type') ?? '').includes('text/csv') && new TextDecoder().decode(impCsv.data).startsWith('file,reason'), impCsv.headers.get('content-type'))
check('the import shows in the list', (await call('GET', '/imports', { token: T })).data.some((x: any) => x.id === impId))
check("another user's list does not", !(await call('GET', '/imports', { token: U })).data.some((x: any) => x.id === impId))
check('a finished import cannot be restarted', (await call('POST', `/imports/${impId}/start`, { token: T })).status === 409)

// Apple's export: a Photo Details.csv for dates and favourites, and one CSV per album.
const impApple = await call('POST', '/imports', { token: T, json: { source: 'apple' } })
const appleZip = await zipBytes([
  ['Photos/IMG_C.jpg', impC],
  ['Photos/Photo Details.csv', 'imgName,originalCreationDate,favorite,hidden,deleted\r\nIMG_C.jpg,"December 26, 2021 10:33:21 PM UTC",yes,no,no\r\n'],
  ['Albums/Favourites.csv', 'imgName\r\nIMG_C.jpg\r\n'],
  ['Albums/Recently Deleted.csv', 'imgName\r\nIMG_GONE.jpg\r\n'],
])
check('an Apple import takes its export', (await sendPart(impApple.data.id, 'iCloud Photos Part 1 of 1.zip', appleZip)).status === 200)
await call('POST', `/imports/${impApple.data.id}/start`, { token: T })
let impAppleDone: any
for (let i = 0; i < 120; i++) {
  impAppleDone = (await call('GET', `/imports/${impApple.data.id}`, { token: T })).data
  if (impAppleDone.finished) break
  await Bun.sleep(250)
}
check('the Apple import finishes', impAppleDone.status === 'done' && impAppleDone.imported === 1, impAppleDone)
const impFullC = (await impDetail('IMG_C')).full.find((x: any) => x.originalFilename === 'IMG_C.jpg')
check('the CSV date and favourite were used', impFullC?.takenAt?.startsWith('2021-12-26') && impFullC?.isFavorite === true, [impFullC?.takenAt, impFullC?.isFavorite])
const impAppleAlbums = await call('GET', '/albums', { token: T })
check('an album CSV became an album', (impAppleAlbums.data as any[]).find((a) => a.title === 'Favourites')?.assetCount === 1, impAppleAlbums.data)
check('a "Recently Deleted" CSV does not', !(impAppleAlbums.data as any[]).some((a) => a.title === 'Recently Deleted'), impAppleAlbums.data)

// Cancelling, and tidying up.
const impCancel = await call('POST', '/imports', { token: T, json: { source: 'generic' } })
await sendPart(impCancel.data.id, 'loose-photos.zip', await zipBytes([['holiday/IMG_X.jpg', impD]]))
await call('POST', `/imports/${impCancel.data.id}/start`, { token: T })
const impCancelled = await call('POST', `/imports/${impCancel.data.id}/cancel`, { token: T })
check('an import can be cancelled', impCancelled.status === 200 && impCancelled.data.status === 'cancelled' && impCancelled.data.finished === true, impCancelled.data)
check("another user cannot cancel it", (await call('POST', `/imports/${impId}/cancel`, { token: U })).status === 404)
const impLate = await call('POST', `/imports/${impId}/cancel`, { token: T })
check('cancelling an import that already finished keeps its real outcome', impLate.status === 200 && impLate.data.status === 'done', impLate.data)
check('a cancelled import can be deleted', (await call('DELETE', `/imports/${impCancel.data.id}`, { token: T })).status === 200)
check('and is gone', (await call('GET', `/imports/${impCancel.data.id}`, { token: T })).status === 404)
check('importing from a folder on the server is off until an admin turns it on', (await call('GET', '/imports/folder', { token: T })).status === 403)

// ---------- What a stranger and a browser can see ----------
// Signed out, /server/info may not describe this server, and an /api URL typed into the address bar
// must come back as a 404 page that returns to the app instead of raw JSON in a readable window.
console.log('Exposure')
const CONFIG_FIELDS = ['name', 'version', 'mapEnabled', 'mapProvider', 'mapTileUrl', 'mapAttribution', 'publicLinksEnabled', 'duoEnabled', 'mfaRequired', 'trashRetentionDays']
const anonInfo = await call('GET', '/server/info')
check('anonymous server info keeps the configuration to itself', anonInfo.status === 200 && CONFIG_FIELDS.every((k) => !(k in anonInfo.data)), Object.keys(anonInfo.data))
check('anonymous server info still says what the sign-in screen needs',
  anonInfo.data.product === 'photox' && typeof anonInfo.data.setupRequired === 'boolean'
  && typeof anonInfo.data.vaultState === 'string' && typeof anonInfo.data.passwordLoginEnabled === 'boolean'
  && typeof anonInfo.data.googleEnabled === 'boolean' && typeof anonInfo.data.registrationEnabled === 'boolean', anonInfo.data)
const authedInfo = await call('GET', '/server/info', { token: T })
check('a signed-in client gets the configuration', authedInfo.status === 200 && CONFIG_FIELDS.every((k) => k in authedInfo.data), Object.keys(authedInfo.data))

/** A top-level browser visit: what Chrome, Safari and Firefox send for an address-bar URL. */
const navigate = (path: string, headers: Record<string, string> = {}) => fetch(BASE + path, {
  redirect: 'manual',
  headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', accept: 'text/html,application/xhtml+xml,*/*;q=0.8', ...headers },
})
const goesHome = (body: string) => body.includes('<meta http-equiv="refresh" content="0;url=/">')
const navAssets = await navigate('/assets')
const navAssetsBody = await navAssets.text()
check('typing /api/assets gives a 404 page back to the app',
  navAssets.status === 404 && (navAssets.headers.get('content-type') ?? '').includes('text/html') && goesHome(navAssetsBody), navAssets.status)
const navInfo = await navigate('/server/info')
const navInfoBody = await navInfo.text()
check('typing /api/server/info gives the same, with no JSON in it', navInfo.status === 404 && goesHome(navInfoBody) && !navInfoBody.includes('product'), navInfoBody.slice(0, 120))
const navRoot = await navigate('')
check('typing /api itself gives it too', navRoot.status === 404 && goesHome(await navRoot.text()), navRoot.status)
check('the same path by fetch still answers JSON', (await call('GET', '/assets')).status === 401)
const fetchStyle = await fetch(BASE + '/server/info', { headers: { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors', accept: 'application/json' } })
check("the web app's own request is untouched", fetchStyle.status === 200 && (fetchStyle.headers.get('content-type') ?? '').includes('json'), fetchStyle.status)

// A browser carries a session cookie, not a bearer token: media, downloads and OAuth redirects are
// navigations too, and none of them may be swallowed by the rule above.
const cookieLogin = await call('POST', '/auth/login', { json: { email: 'owner@family.test', password: 'correct horse battery 1' } })
const cookieMfa = await fetch(`${BASE}/auth/mfa`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ticket: cookieLogin.data.mfaTicket, code: totp.generate() }),
})
const cookie = (cookieMfa.headers.get('set-cookie') ?? '').split(';')[0]!
check('a browser sign-in gets a session cookie', cookieMfa.status === 200 && cookie.startsWith('photox_session='), cookie)
const navThumb = await navigate(`/assets/${id}/thumbnail?size=thumb`, { cookie })
check('a thumbnail opened in a browser still loads', navThumb.status === 200 && (navThumb.headers.get('content-type') ?? '').startsWith('image/'), [navThumb.status, navThumb.headers.get('content-type')])
const navCallback = await navigate('/auth/google/callback?error=access_denied')
check('the Google callback still redirects', navCallback.status === 302 && !!navCallback.headers.get('location'), [navCallback.status, navCallback.headers.get('location')])

// The API reference names every endpoint and the version of this build: admins only.
const docsAnon = await navigate('/docs')
check('the API reference is not for visitors', docsAnon.status === 404 && goesHome(await docsAnon.text()), docsAnon.status)
check('nor for an API client without a session', (await call('GET', '/docs')).status === 404)
const specAnon = await call('GET', '/openapi.json')
check('the spec is not public either', specAnon.status === 404, specAnon.status)
const specUser = await call('GET', '/openapi.json', { token: U })
check('a non-admin member cannot read it', specUser.status === 404, specUser.status)
const spec = await call('GET', '/openapi.json', { token: T })
check('an admin can', spec.status === 200 && Object.keys(spec.data.paths).length > 50, Object.keys(spec.data.paths ?? {}).length)
const docsAdmin = await navigate('/docs', { cookie })
check('and can open the reference in a browser', docsAdmin.status === 200 && (docsAdmin.headers.get('content-type') ?? '').includes('text/html'), docsAdmin.status)
check('no version in the anonymous response headers',
  !['server', 'x-powered-by'].some((h) => anonInfo.headers.has(h)), [anonInfo.headers.get('server'), anonInfo.headers.get('x-powered-by')])

console.log('Legal')
// Privacy Policy and Terms: public, script-free pages that app-store reviewers can open without an account.
const ORIGIN = BASE.replace(/\/api$/, '')
const privacyPage = await fetch(`${ORIGIN}/privacy`)
const privacyHtml = await privacyPage.text()
check('the Privacy Policy is public', privacyPage.status === 200 && (privacyPage.headers.get('content-type') ?? '').startsWith('text/html') && privacyHtml.includes('<h1>Privacy Policy</h1>'), privacyPage.status)
check('it runs no script', !/<script/i.test(privacyHtml) && (privacyPage.headers.get('content-security-policy') ?? '').includes("default-src 'none'"), privacyPage.headers.get('content-security-policy'))
const termsPage = await fetch(`${ORIGIN}/terms`)
check('the Terms of Service are public', termsPage.status === 200 && (await termsPage.text()).includes('<h1>Terms of Service</h1>'), termsPage.status)
const legal0 = await call('GET', '/legal')
check('who runs the server is public and unset by default', legal0.status === 200 && legal0.data.operator === null && legal0.data.contact === null && legal0.data.privacyUrl === '/privacy', legal0.data)
const badContact = await call('PATCH', '/admin/settings', { token: T, json: { legal: { contactEmail: 'not an email' } } })
check('a contact that is not an email is refused', badContact.status === 400, badContact.status)
const memberLegal = await call('PATCH', '/admin/settings', { token: U, json: { legal: { operatorName: 'Mallory' } } })
check('a member cannot change it', memberLegal.status === 403 || memberLegal.status === 404, memberLegal.status)
const setLegal = await call('PATCH', '/admin/settings', { token: T, json: { legal: { operatorName: 'The <b>Smith</b> family', contactEmail: 'Privacy@Smith.Example' } } })
check('the admin can set who runs the server', setLegal.status === 200 && setLegal.data.legal.contactEmail === 'privacy@smith.example', setLegal.data?.legal)
const legal1 = await call('GET', '/legal')
check('and it is shown to everyone', legal1.data.operator === 'The <b>Smith</b> family' && legal1.data.contact === 'privacy@smith.example', legal1.data)
const privacy1 = await (await fetch(`${ORIGIN}/privacy`)).text()
check('the page names them, escaped', privacy1.includes('The &lt;b&gt;Smith&lt;/b&gt; family') && !privacy1.includes('<b>Smith</b>') && privacy1.includes('href="mailto:privacy@smith.example"'))
await call('PATCH', '/admin/settings', { token: T, json: { legal: { operatorName: '', contactEmail: '' } } })
const legalNav = await navigate('/legal')
check('the JSON is not for browsing either', legalNav.status === 404 && goesHome(await legalNav.text()), legalNav.status)

console.log('Deleting my own account')
const leaverInvite = await call('POST', '/admin/invites', { token: T, json: { email: 'leaver@family.test' } })
const leaverReg = await call('POST', '/auth/register', { json: { name: 'Leaver', email: 'leaver@family.test', password: 'correct horse battery 3', inviteToken: leaverInvite.data.token } })
check('a member to delete', leaverReg.status === 201 && leaverReg.data.token, leaverReg.data)
const L = leaverReg.data.token as string
const leaverUp = await call('POST', '/assets', { token: L, body: jpeg, headers: { 'content-type': 'image/jpeg', 'x-filename': 'leaving.jpg' } })
check('with a photo of their own', leaverUp.status === 201 || leaverUp.status === 200, leaverUp.data)
const secondSession = await call('POST', '/auth/login', { json: { email: 'leaver@family.test', password: 'correct horse battery 3', deviceName: 'phone' } })
check('and a second signed-in device', secondSession.status === 200 && secondSession.data.token, secondSession.data)
const L2 = secondSession.data.token as string
const leaverKey = await call('POST', '/users/me/api-keys', { token: L, json: { name: 'leaving-cli' } })
check('and an API key', leaverKey.status === 201 && leaverKey.data.key, leaverKey.data)

const noConfirm = await call('POST', '/users/me/delete', { token: L, json: { password: 'correct horse battery 3' } })
check('deleting without typing DELETE is refused', noConfirm.status === 400, noConfirm.data)
const wrongConfirm = await call('POST', '/users/me/delete', { token: L, json: { confirm: 'delete', password: 'correct horse battery 3' } })
check('the confirmation is exact', wrongConfirm.status === 400, wrongConfirm.data)
const noProof = await call('POST', '/users/me/delete', { token: L, json: { confirm: 'DELETE' } })
check('deleting without proving it is you is refused', noProof.status === 403 && noProof.data.error?.code === 'REAUTH_REQUIRED', noProof.data)
const wrongProof = await call('POST', '/users/me/delete', { token: L, json: { confirm: 'DELETE', password: 'not my password at all' } })
check('a wrong password is no proof', wrongProof.status === 403, wrongProof.data)
check('and the account still works', (await call('GET', '/users/me', { token: L })).status === 200)

const ownerDelete = await call('POST', '/users/me/delete', { token: T, json: { confirm: 'DELETE', code: totp.generate() } })
check('the owner cannot delete themselves', ownerDelete.status === 400 && ownerDelete.data.error?.code === 'OWNER_PROTECTED', ownerDelete.data)
check('the owner is still signed in', (await call('GET', '/users/me', { token: T })).status === 200)

const deleted = await call('POST', '/users/me/delete', { token: L, json: { confirm: 'DELETE', password: 'correct horse battery 3' } })
check('deleting my account with my password works', deleted.status === 200, deleted.data)
check('my session is dead straight away', (await call('GET', '/users/me', { token: L })).status === 401)
check('so is the one on my other device', (await call('GET', '/users/me', { token: L2 })).status === 401)
check('so is my API key', (await call('GET', '/users/me', { token: leaverKey.data.key })).status === 401)
const signInAgain = await call('POST', '/auth/login', { json: { email: 'leaver@family.test', password: 'correct horse battery 3' } })
check('and I cannot sign back in', signInAgain.status >= 400, signInAgain.status)

let userList: any
for (let i = 0; i < 60; i++) {
  userList = (await call('GET', '/admin/users', { token: T })).data
  if (!JSON.stringify(userList).includes('leaver@family.test')) break
  await Bun.sleep(250)
}
check('the account is gone from the server once the job has run', !JSON.stringify(userList).includes('leaver@family.test'), userList)
check("everyone else's photos are untouched", (await call('GET', `/assets/${id}`, { token: T })).status === 200)
check('and everyone else stays signed in', (await call('GET', '/users/me', { token: U })).status === 200)

console.log('People (face grouping)')
// With PHOTOX_FACE_ENGINE=fake the server finds one face per photo and describes it by its colour, so
// these checks need no model download. Without it, everything past the off-state checks is skipped.
const peopleOff = await call('GET', '/people', { token: T })
check('while face grouping is off the list says so', peopleOff.status === 200 && peopleOff.data.enabled === false && peopleOff.data.people.length === 0, peopleOff.data)
const facesOffPhoto = await call('GET', `/assets/${id}/faces`, { token: T })
check('and a photo reports no faces', facesOffPhoto.status === 200 && Array.isArray(facesOffPhoto.data) && facesOffPhoto.data.length === 0, facesOffPhoto.data)
const faceStatusAsUser = await call('GET', '/admin/faces', { token: U })
check('only an admin can see the face status', faceStatusAsUser.status === 403, faceStatusAsUser.status)
const faceStatusOff = await call('GET', '/admin/faces', { token: T })
check('the admin status reports it off and not ready', faceStatusOff.status === 200 && faceStatusOff.data.enabled === false && faceStatusOff.data.ready === false, faceStatusOff.data)
check('with both models listed, licence and all', faceStatusOff.data.models?.length === 2 && faceStatusOff.data.models.every((m: any) => m.licence && m.source), faceStatusOff.data.models)

if (faceStatusOff.data.engine !== 'test') {
  console.log(`  SKIP People: the server is running the ${faceStatusOff.data.engine} engine. Start it with PHOTOX_FACE_ENGINE=fake to run these checks.`)
} else {
  const facesOn = await call('PATCH', '/admin/settings', { token: T, json: { faces: { enabled: true } } })
  check('an admin can switch face grouping on', facesOn.status === 200 && facesOn.data.faces?.enabled === true, facesOn.data)
  let faceStatus: any
  for (let i = 0; i < 160; i++) {
    faceStatus = (await call('GET', '/admin/faces', { token: T })).data
    if (faceStatus.ready && !faceStatus.downloading && faceStatus.scanned >= faceStatus.total) break
    await Bun.sleep(250)
  }
  check('the first sweep runs by itself and finishes', faceStatus.ready === true && faceStatus.scanned === faceStatus.total, faceStatus)

  // Same colour means the same person to the stand-in detector; different sizes keep the files distinct.
  const portrait = (w: number, h: number, rgb: { r: number; g: number; b: number }) =>
    sharp({ create: { width: w, height: h, channels: 3, background: rgb } }).jpeg({ quality: 92 }).toBuffer()
  const RED = { r: 200, g: 40, b: 40 }, GREEN = { r: 40, g: 200, b: 40 }
  async function upload(token: string, name: string, bytes: Buffer) {
    const r = await call('POST', '/assets', { token, body: bytes, headers: { 'content-type': 'image/jpeg', 'x-filename': name } })
    await waitReady(r.data.id, token)
    return r.data.id as string
  }
  const reds: string[] = []
  for (const [i, size] of [[820, 620], [840, 640], [860, 660]].entries()) reds.push(await upload(T, `red-${i}.jpg`, await portrait(size[0]!, size[1]!, RED)))
  const greens: string[] = []
  for (const [i, size] of [[880, 680], [900, 700]].entries()) greens.push(await upload(T, `green-${i}.jpg`, await portrait(size[0]!, size[1]!, GREEN)))

  const rescan = await call('POST', '/admin/faces/rescan', { token: T })
  check('an admin can ask for another sweep', rescan.status === 200, rescan.data)
  let redFaces: any[] = []
  for (let i = 0; i < 160; i++) {
    redFaces = (await call('GET', `/assets/${reds[0]}/faces`, { token: T })).data
    if (redFaces[0]?.personId) break
    await Bun.sleep(250)
  }
  check('a face is found in each photo', redFaces.length === 1 && redFaces[0].w > 0 && redFaces[0].w <= 1 && redFaces[0].score >= 0.9, redFaces)
  check('and three photos of the same person become a person', !!redFaces[0]?.personId, redFaces)
  const redPersonId = redFaces[0]?.personId as string

  const people = await call('GET', '/people', { token: T })
  const redPerson = people.data.people?.find((x: any) => x.id === redPersonId)
  check('they show up in the list, unnamed, with their photos counted', people.status === 200 && people.data.enabled === true && redPerson?.name === null && redPerson?.photoCount >= 3, redPerson)
  check('and the cover is one of their own faces', !!redPerson?.coverFaceId, redPerson)

  const coverId = redPerson?.coverFaceId ?? '00000000-0000-0000-0000-000000000000'
  const faceThumb = await call('GET', `/faces/${coverId}/thumbnail`, { token: T })
  check('the face crop is served as WebP', faceThumb.status === 200 && (faceThumb.headers.get('content-type') ?? '').includes('webp') && faceThumb.data.length > 100, faceThumb.status)
  check('and is not public', (await call('GET', `/faces/${coverId}/thumbnail`)).status === 401)

  const named = await call('PATCH', `/people/${redPersonId}`, { token: T, json: { name: '  Aunt Mabel  ' } })
  check('naming a person trims the name', named.status === 200 && named.data.name === 'Aunt Mabel', named.data)
  const greenFaces = (await call('GET', `/assets/${greens[0]}/faces`, { token: T })).data
  check('somebody who looks nothing like them is not grouped with them', greenFaces.length === 1 && greenFaces[0].personId !== redPersonId, greenFaces)
  const assigned = await call('PUT', `/faces/${greenFaces[0].id}/person`, { token: T, json: { name: 'Cousin Ada' } })
  check('saying who an unknown face is starts a new person', assigned.status === 200 && assigned.data.personName === 'Cousin Ada' && assigned.data.personId, assigned.data)
  const adaId = assigned.data.personId as string
  const noWho = await call('PUT', `/faces/${greenFaces[0].id}/person`, { token: T, json: {} })
  check('but it needs a person or a name', noWho.status === 400 && noWho.data.error?.code === 'NO_PERSON', noWho.data)
  const otherGreen = (await call('GET', `/assets/${greens[1]}/faces`, { token: T })).data[0]
  await call('DELETE', `/faces/${otherGreen.id}/person`, { token: T })
  await call('POST', '/admin/faces/rescan', { token: T })
  let joined: any
  for (let i = 0; i < 160; i++) {
    joined = (await call('GET', `/assets/${greens[1]}/faces`, { token: T })).data[0]
    if (joined?.personId === adaId) break
    await Bun.sleep(250)
  }
  check('naming somebody pulls in the photos of them already looked at', joined?.personId === adaId, joined)
  const assignedExisting = await call('PUT', `/faces/${otherGreen.id}/person`, { token: T, json: { personId: adaId } })
  check('and a photo can be added to them by hand too', assignedExisting.status === 200 && assignedExisting.data.personId === adaId, assignedExisting.data)
  const ada = await call('GET', `/people/${adaId}`, { token: T })
  check('who then has both photos', ada.status === 200 && ada.data.photoCount === 2, ada.data)

  const badCover = await call('PATCH', `/people/${redPersonId}`, { token: T, json: { coverFaceId: otherGreen?.id ?? '00000000-0000-0000-0000-000000000000' } })
  check('a cover has to be one of that person\'s own faces', badCover.status === 400 && badCover.data.error?.code === 'NOT_THEIR_FACE', badCover.data)
  const goodCover = await call('PATCH', `/people/${redPersonId}`, { token: T, json: { coverFaceId: redFaces[0]?.id } })
  check('their own face is fine as a cover', goodCover.status === 200 && goodCover.data.coverFaceId === redFaces[0].id, goodCover.data)

  const hidden = await call('PATCH', `/people/${adaId}`, { token: T, json: { isHidden: true } })
  check('a person can be hidden', hidden.status === 200 && hidden.data.isHidden === true, hidden.data)
  const visibleOnly = await call('GET', '/people', { token: T })
  check('and then stays out of the list', !visibleOnly.data.people.some((x: any) => x.id === adaId), visibleOnly.data.people?.length)
  const withHidden = await call('GET', '/people?includeHidden=true', { token: T })
  check('unless they are asked for', withHidden.data.people.some((x: any) => x.id === adaId), withHidden.data.people?.length)
  await call('PATCH', `/people/${adaId}`, { token: T, json: { isHidden: false } })

  const personAssets = await call('GET', `/people/${redPersonId}/assets?limit=2`, { token: T })
  check('their photos page in newest first', personAssets.status === 200 && personAssets.data.items.length === 2 && personAssets.data.total >= 3 && personAssets.data.nextCursor === 2, personAssets.data.total)
  const personPage2 = await call('GET', `/people/${redPersonId}/assets?limit=2&cursor=2`, { token: T })
  check('and the next page carries on', personPage2.status === 200 && personPage2.data.items.length >= 1 && !personPage2.data.items.some((x: any) => personAssets.data.items.some((y: any) => y.id === x.id)), personPage2.data.items?.length)
  const personFiltered = await call('GET', `/search?person=${redPersonId}`, { token: T })
  check('a person filter narrows search to their photos', personFiltered.status === 200 && personFiltered.data.total === personAssets.data.total, { filtered: personFiltered.data.total, person: personAssets.data.total })
  const personSearch = await call('GET', '/search?q=mabel', { token: T })
  check('and their name finds them in a plain search', personSearch.status === 200 && personSearch.data.items.length >= 3, personSearch.data.total)
  const sugPeople = await call('GET', '/search/suggestions', { token: T })
  check('named people turn up in the search suggestions', sugPeople.data.people?.some((x: any) => x.label === 'Aunt Mabel'), sugPeople.data.people)

  const notThem = await call('DELETE', `/faces/${redFaces[0].id}/person`, { token: T })
  check('a face can be taken out of a person', notThem.status === 200, notThem.data)
  const afterRemoval = (await call('GET', `/assets/${reds[0]}/faces`, { token: T })).data
  check('and it is unknown again straight away', afterRemoval[0]?.personId === null, afterRemoval)
  await call('POST', '/admin/faces/rescan', { token: T })
  let stuck: any
  for (let i = 0; i < 120; i++) {
    stuck = (await call('GET', '/admin/faces', { token: T })).data
    if (stuck.scanned === stuck.total && !stuck.downloading) break
    await Bun.sleep(250)
  }
  const stillOut = (await call('GET', `/assets/${reds[0]}/faces`, { token: T })).data
  check('a later sweep does not put it back', stillOut[0]?.personId === null || stillOut[0]?.personId !== redPersonId, stillOut)
  const putBack = await call('PUT', `/faces/${redFaces[0].id}/person`, { token: T, json: { personId: redPersonId } })
  check('though a person can be put back by hand', putBack.status === 200 && putBack.data.personId === redPersonId, putBack.data)

  const mergeSelf = await call('POST', `/people/${redPersonId}/merge`, { token: T, json: { intoId: redPersonId } })
  check('merging someone into themselves is refused', mergeSelf.status === 400 && mergeSelf.data.error?.code === 'SAME_PERSON', mergeSelf.data)
  const merged = await call('POST', `/people/${adaId}/merge`, { token: T, json: { intoId: redPersonId } })
  check('merging moves the faces across', merged.status === 200 && merged.data.id === redPersonId && merged.data.photoCount >= 5, merged.data)
  check('keeps the name of the person merged into', merged.data.name === 'Aunt Mabel', merged.data)
  check('and the other person is gone', (await call('GET', `/people/${adaId}`, { token: T })).status === 404)

  const trashed = await call('POST', '/assets/bulk', { token: T, json: { ids: [reds[1]], action: 'trash' } })
  check('trashing a photo works', trashed.status === 200, trashed.data)
  const afterTrash = await call('GET', `/people/${redPersonId}`, { token: T })
  check('and stops counting towards the person', afterTrash.data.photoCount === merged.data.photoCount - 1, { before: merged.data.photoCount, after: afterTrash.data.photoCount })
  await call('POST', '/assets/bulk', { token: T, json: { ids: [reds[1]], action: 'restore' } })
  check('restoring it brings them back', (await call('GET', `/people/${redPersonId}`, { token: T })).data.photoCount === merged.data.photoCount)

  const uRed = await upload(U, 'mom-red.jpg', await portrait(780, 580, RED))
  let uFaces: any[] = []
  for (let i = 0; i < 80; i++) {
    uFaces = (await call('GET', `/assets/${uRed}/faces`, { token: U })).data
    if (uFaces.length) break
    await Bun.sleep(250)
  }
  check('everyone gets their own faces found', uFaces.length === 1, uFaces)
  check('but never land in somebody else\'s person', uFaces[0]?.personId !== redPersonId, uFaces)
  check('one person cannot read another\'s person', (await call('GET', `/people/${redPersonId}`, { token: U })).status === 404)
  check('nor their photos', (await call('GET', `/people/${redPersonId}/assets`, { token: U })).status === 404)
  check('nor rename them', (await call('PATCH', `/people/${redPersonId}`, { token: U, json: { name: 'Mine now' } })).status === 404)
  check('nor merge them away', (await call('POST', `/people/${redPersonId}/merge`, { token: U, json: { intoId: redPersonId } })).status === 404)
  check('nor see their face crops', (await call('GET', `/faces/${redFaces[0].id}/thumbnail`, { token: U })).status === 404)
  check('nor move their faces about', (await call('PUT', `/faces/${redFaces[0].id}/person`, { token: U, json: { name: 'Mine' } })).status === 404)
  check('nor take a face out of them', (await call('DELETE', `/faces/${redFaces[0].id}/person`, { token: U })).status === 404)
  check('nor list the faces in their photo', (await call('GET', `/assets/${reds[0]}/faces`, { token: U })).status === 404)
  check('and the owner sees none of theirs either', (await call('GET', `/assets/${uRed}/faces`, { token: T })).status === 404)

  const wipe = await call('POST', '/admin/faces/delete-all', { token: T, json: { keepModels: true } })
  check('an admin can delete every face for everybody', wipe.status === 200, wipe.data)
  check('after which nobody has any people', (await call('GET', '/people?includeHidden=true', { token: T })).data.people.length === 0)
  check('for any account', (await call('GET', '/people', { token: U })).data.people.length === 0)
  const wiped = (await call('GET', '/admin/faces', { token: T })).data
  check('and the status agrees', wiped.faces === 0 && wiped.people === 0, wiped)

  const facesBackOff = await call('PATCH', '/admin/settings', { token: T, json: { faces: { enabled: false } } })
  check('face grouping can be switched off again', facesBackOff.status === 200 && facesBackOff.data.faces?.enabled === false, facesBackOff.data)
  check('and the list goes quiet', (await call('GET', '/people', { token: T })).data.enabled === false)
}


console.log('Smart search')
// With PHOTOX_SMART_ENGINE=fake a picture's vector is its colour, and "red", "green" and "blue" are
// searches for those colours, so no 420 MB model is needed here.
const smartAsUser = await call('GET', '/admin/smart', { token: U })
check('only an admin can see the Smart search status', smartAsUser.status === 403, smartAsUser.status)
const smartOff = (await call('GET', '/admin/smart', { token: T })).data
check('it starts off and not ready', smartOff.enabled === false && smartOff.ready === false && smartOff.gpu === false, smartOff)
check('with the four model files listed, licence and all', smartOff.models?.length === 4 && smartOff.models.every((m: any) => m.licence === 'MIT' && m.source), smartOff.models)
const searchOff = await call('GET', '/search?q=red', { token: T })
check('while it is off a search only matches words', searchOff.status === 200 && searchOff.data.smart === false, searchOff.data)

if (smartOff.engine !== 'test') {
  console.log(`  SKIP Smart search: the server is running the ${smartOff.engine} engine. Start it with PHOTOX_SMART_ENGINE=fake to run these checks.`)
} else {
  const smartOn = await call('PATCH', '/admin/settings', { token: T, json: { smart: { enabled: true } } })
  check('an admin can switch Smart search on', smartOn.status === 200 && smartOn.data.smart?.enabled === true && smartOn.data.smart?.gpu === false, smartOn.data)
  const waitIndexed = async () => {
    let st: any
    for (let i = 0; i < 200; i++) {
      st = (await call('GET', '/admin/smart', { token: T })).data
      if (st.ready && !st.downloading && !st.indexing && st.indexed >= st.total) break
      await Bun.sleep(250)
    }
    return st
  }
  const st = await waitIndexed()
  check('the library is indexed by itself', st.ready === true && st.indexed === st.total && st.vectors >= st.indexed, st)

  const solid = (w: number, h: number, rgb: { r: number; g: number; b: number }) =>
    sharp({ create: { width: w, height: h, channels: 3, background: rgb } }).jpeg({ quality: 90 }).toBuffer()
  async function put(token: string, name: string, bytes: Buffer) {
    const r = await call('POST', '/assets', { token, body: bytes, headers: { 'content-type': 'image/jpeg', 'x-filename': name } })
    await waitReady(r.data.id, token)
    return r.data.id as string
  }
  const scarlet: string[] = []
  for (const [i, size] of [[611, 411], [613, 413]].entries()) scarlet.push(await put(T, `smart-a${i}.jpg`, await solid(size[0]!, size[1]!, { r: 210, g: 25, b: 30 })))
  const navy = await put(T, 'smart-b.jpg', await solid(617, 417, { r: 20, g: 30, b: 210 }))
  const indexed = async (ids: string[], q: string, token = T) => {
    let r: any
    for (let i = 0; i < 120; i++) {
      r = (await call('GET', `/search?q=${encodeURIComponent(q)}&limit=1000`, { token })).data
      if (ids.every((id) => r.items.some((x: any) => x.id === id))) break
      await Bun.sleep(250)
    }
    return r
  }
  const reds = await indexed(scarlet, 'red')
  check('new photos are indexed as they arrive, and "red" finds them by what is in them', reds.smart === true && scarlet.every((id) => reds.items.some((x: any) => x.id === id)), reds)
  check('but not the blue one', !reds.items.some((x: any) => x.id === navy), reds.items.map((x: any) => x.id))
  const blues = await indexed([navy], 'blue')
  check('"blue" finds the blue one, and none of the red ones', blues.items.some((x: any) => x.id === navy) && !blues.items.some((x: any) => scarlet.includes(x.id)), blues.items.map((x: any) => x.id))
  const byName = (await call('GET', '/search?q=smart-b', { token: T })).data
  check('a file name is still found by its words', byName.items.length === 1 && byName.items[0].id === navy, byName)
  const filtered = (await call('GET', '/search?q=red&type=video', { token: T })).data
  check('and the other filters still apply', filtered.items.length === 0, filtered)
  const notMine = (await call('GET', '/search?q=red&limit=1000', { token: U })).data
  check("nobody finds another person's photos by their content", !notMine.items.some((x: any) => scarlet.includes(x.id)), notMine.items.length)

  const dups = (await call('GET', '/duplicates?threshold=5', { token: T })).data
  check('the Duplicates page uses the vectors too', dups.smart === true && dups.groups.some((g: any) => scarlet.every((id) => g.assets.some((a: any) => a.id === id))), dups)

  const lockPin = await call('POST', '/assets/bulk', { token: T, json: { ids: [scarlet[0]], action: 'lock' } })
  if (lockPin.status === 200) {
    const afterLock = (await call('GET', '/search?q=red&limit=1000', { token: T })).data
    check('a photo moved to the Locked folder is not found by its content', !afterLock.items.some((x: any) => x.id === scarlet[0]), afterLock.items.map((x: any) => x.id))
  } else console.log(`  SKIP Locked folder check (lock returned ${lockPin.status})`)

  const gpuOn = await call('PATCH', '/admin/settings', { token: T, json: { smart: { gpu: true } } })
  check('the GPU switch can be flipped', gpuOn.status === 200 && gpuOn.data.smart?.gpu === true, gpuOn.data)
  const stillFinds = (await call('GET', '/search?q=red&limit=1000', { token: T })).data
  check('and search keeps working after the model is reloaded', stillFinds.smart === true && stillFinds.items.some((x: any) => x.id === scarlet[1]), stillFinds.items.length)
  await call('PATCH', '/admin/settings', { token: T, json: { smart: { gpu: false } } })

  const wipeSmart = await call('POST', '/admin/smart/delete-all', { token: T, json: { keepModels: true } })
  check('an admin can delete every Smart search vector', wipeSmart.status === 200, wipeSmart.data)
  const wipedSmart = (await call('GET', '/admin/smart', { token: T })).data
  check('and the status agrees', wipedSmart.vectors === 0 && wipedSmart.indexed === 0, wipedSmart)
  check('after which content search finds nothing', (await call('GET', '/search?q=red', { token: T })).data.smart === false)
  const rescanSmart = await call('POST', '/admin/smart/rescan', { token: T })
  check('a rescan indexes the library again', rescanSmart.status === 200 && (await waitIndexed()).vectors > 0, rescanSmart.data)

  const smartBackOff = await call('PATCH', '/admin/settings', { token: T, json: { smart: { enabled: false } } })
  check('Smart search can be switched off again', smartBackOff.status === 200 && smartBackOff.data.smart?.enabled === false, smartBackOff.data)
  check('and search goes back to words only', (await call('GET', '/search?q=red', { token: T })).data.smart === false)
  check('as does the Duplicates page', (await call('GET', '/duplicates', { token: T })).data.smart === false)
}

console.log('Phase: Create (collages, movies, animations, cinematic photos, remixes)')
{
  // With PHOTOX_CREATE_ENGINE=fake the depth and style models are stand-ins, so AI creations run without a download.
  const shot = (i: number) => sharp({ create: { width: 800 + i * 4, height: 600, channels: 3, background: { r: 40 + i * 30, g: 200 - i * 20, b: 90 + i * 10 } } })
    .composite([{ input: Buffer.from(`<svg width="200" height="200"><circle cx="100" cy="100" r="${60 + i * 5}" fill="#fff"/></svg>`), left: 300, top: 200 }])
    .jpeg({ quality: 90 }).withExif({ IFD2: { DateTimeOriginal: `2026:06:0${1 + (i % 5)} 10:00:0${i}` } }).toBuffer()
  const ids: string[] = []
  for (let i = 0; i < 4; i++) {
    const r = await call('POST', '/assets', { token: T, body: await shot(i), headers: jpgH(`create-${i}.jpg`) })
    await waitReady(r.data.id, T)
    ids.push(r.data.id)
  }
  const opts = await call('GET', '/create/options', { token: T })
  check('Create options: layouts for 2 to 9 photos, five styles, moods', opts.status === 200 && opts.data.enabled === true
    && [2, 3, 4, 5, 6, 7, 8, 9].every((n) => opts.data.templates.some((t: any) => t.count === n)) && opts.data.styles.length === 5 && opts.data.moods.length === 3, opts.data)
  check('AI styles are unavailable until an admin switches AI creations on', opts.data.ai.enabled === false
    && opts.data.styles.filter((s: any) => s.ai).every((s: any) => !s.available) && opts.data.styles.filter((s: any) => !s.ai).every((s: any) => s.available), opts.data.styles)
  const sugg = await call('GET', '/create/suggestions', { token: T })
  check('suggestions respond', sugg.status === 200 && Array.isArray(sugg.data.topics) && Array.isArray(sugg.data.bursts), sugg.data)

  const waitJob = async (id: number, token = T) => {
    let j: any
    for (let i = 0; i < 480; i++) {
      j = (await call('GET', `/create/jobs/${id}`, { token })).data
      if (j?.status === 'done' || j?.status === 'failed') break
      await Bun.sleep(250)
    }
    return j
  }
  const made = async (name: string, job: { status: number; data: any }, type: 'image' | 'video', mime: RegExp) => {
    check(`${name} is queued`, job.status === 202 && typeof job.data.jobId === 'number', job.data)
    if (job.status !== 202) return null
    const j = await waitJob(job.data.jobId)
    check(`${name} is made`, j.status === 'done' && j.fraction === 1 && typeof j.resultAssetId === 'string', j)
    if (!j.resultAssetId) return null
    const a = await waitReady(j.resultAssetId, T)
    check(`${name} is a new ${type} in the library`, a.status === 'ready' && a.type === type && mime.test(a.mimeType) && a.owned === true, a)
    return a
  }

  const col = await made('a collage', await call('POST', '/create/collage', { token: T, json: { assetIds: ids.slice(0, 3), templateId: '3-2', tzOffsetMin: 60 } }), 'image', /jpeg/)
  check('the collage is square, named after when it was made', col && col.width === 2400 && col.height === 2400 && /^Collage_\d{8}_\d{6}\.jpg$/.test(col.originalFilename), col)
  const pencil = await made('a Pencil remix', await call('POST', '/create/remix', { token: T, json: { assetId: ids[0], style: 'pencil' } }), 'image', /jpeg/)
  check('the remix is a copy; the original is unchanged', pencil && pencil.id !== ids[0] && /^Remix_Pencilsketch_/.test(pencil.originalFilename)
    && (await call('GET', `/assets/${ids[0]}`, { token: T })).data.edits == null, pencil?.originalFilename)

  check('a collage needs at least 2 photos', (await call('POST', '/create/collage', { token: T, json: { assetIds: [ids[0]] } })).status === 400)
  check('an unknown style is refused', (await call('POST', '/create/remix', { token: T, json: { assetId: ids[0], style: 'oil' } })).status === 400)
  check("someone else's photos cannot go into your creation", (await call('POST', '/create/collage', { token: U, json: { assetIds: ids.slice(0, 2) } })).status === 404)
  check('AI styles are refused while AI creations are off', (await call('POST', '/create/remix', { token: T, json: { assetId: ids[0], style: 'anime' } })).status === 409)
  check('cinematic photos too', (await call('POST', '/create/cinematic', { token: T, json: { assetId: ids[0] } })).status === 409)
  const movieNone = await call('POST', '/create/movie', { token: T, json: {} })
  check('a movie needs photos or a topic', movieNone.status === 400, movieNone.data)

  const hasFfmpeg = (await call('GET', '/admin/transcode/hardware', { token: T })).data?.ffmpeg?.found === true
  if (!hasFfmpeg) console.log('  SKIP movies, animations and cinematic photos: the server has no ffmpeg')
  else {
    const mv = await made('a movie with music', await call('POST', '/create/movie', { token: T, json: { assetIds: ids, title: 'Smoke test', mood: 'calm' } }), 'video', /mp4/)
    check('the movie is as long as its slides', mv && mv.durationMs > 10_000 && mv.durationMs < 14_000 && mv.width === 1920, mv && { d: mv.durationMs, w: mv.width })
    await made('an animation', await call('POST', '/create/animation', { token: T, json: { assetIds: ids.slice(0, 3) } }), 'video', /mp4/)
    const st = (await call('GET', '/admin/create', { token: T })).data
    if (st.engine !== 'test') console.log(`  SKIP cinematic photos and AI styles: the server is running the ${st.engine} engine. Start it with PHOTOX_CREATE_ENGINE=fake.`)
    else {
      const on = await call('PATCH', '/admin/settings', { token: T, json: { create: { ai: true } } })
      check('an admin can switch AI creations on', on.status === 200 && on.data.create?.ai === true, on.data.create)
      const st2 = (await call('GET', '/admin/create', { token: T })).data
      check('the AI models are listed with their licences', st2.ready === true && st2.models.length === 4 && st2.models.every((m: any) => m.licence === 'Apache-2.0'), st2)
      await made('a cinematic photo', await call('POST', '/create/cinematic', { token: T, json: { assetId: ids[1] } }), 'video', /mp4/)
      await made('an Anime remix', await call('POST', '/create/remix', { token: T, json: { assetId: ids[2], style: 'anime' } }), 'image', /jpeg/)
      await call('PATCH', '/admin/settings', { token: T, json: { create: { ai: false } } })
    }
  }
  check('only an admin can see the creations status', (await call('GET', '/admin/create', { token: U })).status === 403)
  check("you cannot follow someone else's creation", (await call('GET', '/create/jobs/1', { token: U })).status === 404)
  const off = await call('PATCH', '/admin/settings', { token: T, json: { create: { enabled: false } } })
  check('an admin can switch the Create tab off', off.status === 200 && off.data.create?.enabled === false)
  check('after which nothing can be made', (await call('POST', '/create/collage', { token: T, json: { assetIds: ids.slice(0, 2) } })).status === 403)
  await call('PATCH', '/admin/settings', { token: T, json: { create: { enabled: true } } })
}

console.log('Admin: give photos to another person')
{
  const pic = (r: number, g: number, b: number) => sharp({ create: { width: 320, height: 240, channels: 3, background: { r, g, b } } }).jpeg().toBuffer()
  const jh = (name: string) => ({ 'content-type': 'image/jpeg', 'x-filename': name })
  const dadNew = await call('POST', '/admin/users', { token: T, json: { name: 'Dad', email: 'dad@family.test', password: 'correct horse battery 3', mustChangePassword: false, quotaBytes: null } })
  const tinyNew = await call('POST', '/admin/users', { token: T, json: { name: 'Tiny', email: 'tiny@family.test', password: 'correct horse battery 4', mustChangePassword: false, quotaBytes: 100 } })
  check('add two people to give photos to', dadNew.status === 201 && tinyNew.status === 201, [dadNew.data, tinyNew.data])
  const dadId = dadNew.data.user.id as string, tinyId = tinyNew.data.user.id as string
  const D = (await call('POST', '/auth/login', { json: { email: 'dad@family.test', password: 'correct horse battery 3', deviceName: 'smoke' } })).data.token as string
  const [bA, bB, bC, bD] = await Promise.all([pic(1, 2, 3), pic(4, 5, 6), pic(7, 8, 9), pic(10, 11, 12)])
  const gA = await call('POST', '/assets', { token: U, body: bA, headers: jh('wrong-account-video.jpg') })
  const gB = await call('POST', '/assets', { token: U, body: bB, headers: jh('both-have-it.jpg') })
  const gC = await call('POST', '/assets', { token: U, body: bC, headers: jh('in-the-trash.jpg') })
  const gD = await call('POST', '/assets', { token: T, body: bD, headers: jh('admin-upload.jpg') })
  const dB = await call('POST', '/assets', { token: D, body: bB, headers: jh('dads-copy.jpg') })
  for (const [r, t] of [[gA, U], [gB, U], [gC, U], [gD, T], [dB, D]] as const) await waitReady(r.data.id, t)
  await call('POST', '/assets/bulk', { token: U, json: { ids: [gC.data.id], action: 'trash' } })
  const momAlbum = await call('POST', '/albums', { token: U, json: { title: 'Mom only' } })
  await call('POST', `/albums/${momAlbum.data.id}/assets`, { token: U, json: { ids: [gA.data.id] } })

  const list = await call('GET', `/admin/users/${momId}/items?q=wrong-account`, { token: T })
  const item = list.data.items?.[0]
  check("an admin finds someone's item by name", list.status === 200 && list.data.total === 1 && item?.id === gA.data.id && item.filename === 'wrong-account-video.jpg', list.data)
  const allowed = ['id', 'filename', 'type', 'mimeType', 'sizeBytes', 'takenAt', 'uploadedAt', 'durationMs', 'isArchived', 'isLivePhoto']
  check('...by name, type, size and date only: no thumbnail, place or caption', item && Object.keys(item).every((k) => allowed.includes(k)), item && Object.keys(item))
  const full = await call('GET', `/admin/users/${momId}/items?limit=200`, { token: T })
  check('the list leaves out the Trash', full.status === 200 && !full.data.items.some((x: any) => x.id === gC.data.id), full.data.total)
  check("a non-admin can't list anyone's items", (await call('GET', `/admin/users/${momId}/items`, { token: U })).status === 403)
  check('opening the list is in the audit log', JSON.stringify((await call('GET', '/admin/audit?action=admin.user.items_listed', { token: T })).data).includes(momId))
  check("the admin still can't open the photo itself", (await call('GET', `/assets/${gA.data.id}/thumbnail`, { token: T })).status === 404)
  const toMe = await call('POST', '/admin/transfer', { token: T, json: { assetIds: [gA.data.id], toUserId: me.data.id } })
  check("...nor move it into their own account to see it", toMe.status === 403 && toMe.data.error?.code === 'NOT_TO_YOURSELF', toMe.data)

  const mv = await call('POST', '/admin/transfer', { token: T, json: { assetIds: [gA.data.id, gB.data.id, gC.data.id, gD.data.id], toUserId: dadId } })
  const why = (id: string) => mv.data.skipped?.find((s: any) => s.id === id)?.reason
  check("move mom's and the admin's photos to dad", mv.status === 200 && mv.data.moved === 2 && mv.data.movedIds.includes(gA.data.id) && mv.data.movedIds.includes(gD.data.id), mv.data)
  check('...a file dad already has stays with mom', why(gB.data.id) === 'They already have this file', mv.data.skipped)
  check('...an item in the Trash is not moved', why(gC.data.id) === 'In the Trash', mv.data.skipped)
  const dadSees = await call('GET', `/assets/${gA.data.id}`, { token: D })
  check('dad owns it now, with its name', dadSees.status === 200 && dadSees.data.owned === true && dadSees.data.originalFilename === 'wrong-account-video.jpg', dadSees.data)
  check('dad can open the original', (await call('GET', `/assets/${gA.data.id}/original`, { token: D })).data.length === bA.length)
  check('mom no longer has it', (await call('GET', `/assets/${gA.data.id}`, { token: U })).status === 404)
  check("...and it left mom's album", (await call('GET', `/albums/${momAlbum.data.id}`, { token: U })).data.assetCount === 0)
  check('the admin no longer has theirs either', (await call('GET', `/assets/${gD.data.id}`, { token: T })).status === 404)
  check('moving it again: already theirs', (await call('POST', '/admin/transfer', { token: T, json: { assetIds: [gA.data.id], toUserId: dadId } })).data.skipped?.[0]?.reason === 'Already theirs')
  const over = await call('POST', '/admin/transfer', { token: T, json: { assetIds: [gA.data.id], toUserId: tinyId } })
  check('a move that would go over their quota is refused', over.status === 413 && /quota/i.test(over.data?.error?.message ?? JSON.stringify(over.data)), over.data)
  check('...and nothing moved', (await call('GET', `/assets/${gA.data.id}`, { token: D })).status === 200)
  check('a non-admin cannot move anything', (await call('POST', '/admin/transfer', { token: U, json: { assetIds: [gB.data.id], toUserId: dadId } })).status === 403)
  check('an unknown person is a 404', (await call('POST', '/admin/transfer', { token: T, json: { assetIds: [gB.data.id], toUserId: crypto.randomUUID() } })).status === 404)
  check('the move is in the audit log', JSON.stringify((await call('GET', '/admin/audit?action=admin.assets.transferred', { token: T })).data).includes('dad@family.test'))
}

console.log(`\n${pass} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
