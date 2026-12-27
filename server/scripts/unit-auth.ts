// Unit tests for the passkey helpers (no database, no network). Run: bun scripts/unit-auth.ts
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-unit-auth`
import { ChallengeStore, isLocalHost, passkeyDeviceName, rpConfig } from '../src/lib/webauthn'

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${typeof info === 'string' ? info : JSON.stringify(info)}` : ''}`)
}

// --- RP ID / origin derivation
const ext = rpConfig('https://photos.example.com', 'https://photos.example.com')
t('external URL gives the bare domain as RP ID', ext?.rpID === 'photos.example.com', ext)
t('external URL is the only accepted origin', JSON.stringify(ext?.origins) === '["https://photos.example.com"]', ext)

const withPort = rpConfig('https://photos.example.com:8443/', 'https://photos.example.com:8443')
t('a port is not part of the RP ID', withPort?.rpID === 'photos.example.com', withPort)
t('the origin keeps its port', withPort?.origins[0] === 'https://photos.example.com:8443', withPort)

const subpath = rpConfig('https://photos.example.com/photox/', 'https://photos.example.com')
t('a path in the external URL is ignored', subpath?.rpID === 'photos.example.com' && subpath?.origins[0] === 'https://photos.example.com', subpath)

const spoof = rpConfig('https://photos.example.com', 'https://evil.test')
t('a foreign Host header cannot add an origin', JSON.stringify(spoof?.origins) === '["https://photos.example.com"]', spoof)

const devToo = rpConfig('https://photos.example.com', 'http://localhost:5173')
t('localhost is also accepted next to the external URL (dev)', JSON.stringify(devToo?.origins) === '["https://photos.example.com","http://localhost:5173"]', devToo)

const localOnly = rpConfig('', 'http://127.0.0.1:3000')
t('no external URL: a loopback request origin is used', localOnly?.rpID === '127.0.0.1' && localOnly?.origins[0] === 'http://127.0.0.1:3000', localOnly)
t('no external URL and a public Host header is refused', rpConfig('', 'https://photos.example.com') === null, rpConfig('', 'https://photos.example.com'))
t('no usable origin at all', rpConfig('', '') === null)
t('a non-http scheme is not an origin', rpConfig('ftp://photos.example.com', '') === null)
t('garbage external URL falls back to the request origin', rpConfig('not a url', 'http://localhost:3000')?.rpID === 'localhost')
t('isLocalHost', isLocalHost('LOCALHOST') && isLocalHost('127.0.0.1') && !isLocalHost('photos.example.com'))

// --- Challenge store
const now = 1_000_000
const store = new ChallengeStore(120_000)
store.put('abc', 'login', 'cookie-1', null, now)
t('a challenge is accepted once', store.take('abc', 'login', 'cookie-1', now + 1)?.kind === 'login')
t('and never a second time', store.take('abc', 'login', 'cookie-1', now + 2) === null)

store.put('def', 'login', 'cookie-1', null, now)
t('another browser cannot use it', store.take('def', 'login', 'cookie-2', now + 1) === null)
t('and consuming it that way burns it', store.take('def', 'login', 'cookie-1', now + 2) === null)

store.put('ghi', 'register', 'session-1', 'user-1', now)
t('the kind must match', store.take('ghi', 'login', 'session-1', now + 1) === null)
store.put('jkl', 'register', 'session-1', 'user-1', now)
t('the user is carried through', store.take('jkl', 'register', 'session-1', now + 1)?.userId === 'user-1')

store.put('mno', 'login', 'cookie-1', null, now)
t('an expired challenge is refused', store.take('mno', 'login', 'cookie-1', now + 120_001) === null)
store.put('pqr', 'login', 'cookie-1', null, now)
t('just inside the window still works', store.take('pqr', 'login', 'cookie-1', now + 119_999) !== null)
t('an unknown challenge is refused', store.take('nope', 'login', 'cookie-1', now) === null)

const sweeper = new ChallengeStore(1000)
sweeper.put('a', 'login', 'b', null, now)
sweeper.put('b', 'login', 'b', null, now)
t('two challenges are held', sweeper.size === 2, sweeper.size)
sweeper.sweep(now + 2000)
t('expired challenges are swept', sweeper.size === 0, sweeper.size)

// --- Device names
t('platform passkey on Apple', passkeyDeviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', ['internal']) === 'iCloud Keychain')
t('platform passkey on Android', passkeyDeviceName('Mozilla/5.0 (Linux; Android 15)', ['internal']) === 'Android device')
t('platform passkey on Windows', passkeyDeviceName('Mozilla/5.0 (Windows NT 10.0)', ['internal']) === 'Windows Hello')
t('cross-device passkey', passkeyDeviceName('Mozilla/5.0 (Windows NT 10.0)', ['hybrid']) === 'Phone or tablet')
t('security key', passkeyDeviceName('Mozilla/5.0 (X11; Linux x86_64)', ['usb']) === 'Security key')
t('unknown transport', passkeyDeviceName(undefined, undefined) === 'Passkey')

console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)
