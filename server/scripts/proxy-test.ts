// Who may set the visitor IP (CF-Connecting-IP). Run: bun scripts/proxy-test.ts
process.env.TRUST_CLOUDFLARE = 'true'
process.env.TRUSTED_PROXIES = 'localhost'
process.env.PHOTOX_DATA_DIR ??= `${process.env.TEMP ?? '/tmp'}/photox-proxy-test`
const { Hono } = await import('hono')
const { config } = await import('../src/config')
const { clientIp, refreshTrustedProxies } = await import('../src/lib/context')

let pass = 0, failN = 0
const t = (name: string, ok: boolean, info?: unknown) => {
  if (ok) pass++; else failN++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && info !== undefined ? `  -> ${JSON.stringify(info)}` : ''}`)
}

const app = new Hono<any>()
app.get('/ip', (c) => c.text(clientIp(c as any) ?? 'none'))
const server = Bun.serve({ port: 8792, hostname: '127.0.0.1', fetch: (req, srv) => app.fetch(req, { server: srv }) })
const ask = async (headers: Record<string, string> = {}) => (await fetch('http://127.0.0.1:8792/ip', { headers })).text()

await refreshTrustedProxies()
t('trusted proxy: Cloudflare visitor IP is used', (await ask({ 'cf-connecting-ip': '203.0.113.7' })) === '203.0.113.7')
const cfg = config as any
cfg.trustedProxies = ['10.9.9.9']
await refreshTrustedProxies()
const spoof = await ask({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })
t('other private peer: header ignored', spoof !== '203.0.113.7' && spoof !== '198.51.100.1', spoof)
cfg.trustedProxies = []
t('no list: any private peer is trusted (development)', (await ask({ 'cf-connecting-ip': '203.0.113.8' })) === '203.0.113.8')
cfg.trustCloudflare = false
t('TRUST_CLOUDFLARE off: header ignored', (await ask({ 'cf-connecting-ip': '203.0.113.9' })) !== '203.0.113.9')

server.stop(true)
console.log(`\n${pass} passed, ${failN} failed`)
process.exit(failN ? 1 : 0)

export {}
