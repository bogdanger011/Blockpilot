// BlockPilot Cloud: app API (/api/v1), admin panel (/admin) and the Telegram bot in one process.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { Bot } from './bot'
import { loadConfig, type Config } from './config'
import { Db, type InstallRow } from './db'
import { clientIp, HttpError, parseJson, RateLimiter, readBody, Router, send, type Ctx } from './http'
import { INSTALL_ID_RE, isValidPublicKey, MAX_CLOCK_SKEW_MS, publicKeyFrom, verifyRequest, type SignedHeaders } from './protocol'
import { loadServerKeys, Service } from './service'
import { TelegramApi } from './telegram'

export interface Cloud {
  server: Server
  svc: Service
  bot: Bot
  cfg: Config
  url: string
  close(): Promise<void>
}

const SESSION_COOKIE = 'bp_admin'
const SESSION_TTL_MS = 12 * 3600_000

export async function createCloud(env: NodeJS.ProcessEnv = process.env, opts: { publicDir?: string; startBot?: boolean } = {}): Promise<Cloud> {
  const cfg = loadConfig(env)
  const db = new Db(join(cfg.dataDir, 'blockpilot.db'))
  const keys = loadServerKeys(cfg.dataDir)
  const svc = new Service(db, cfg, keys)
  const tg = new TelegramApi(cfg.telegramApi, cfg.botToken)
  const bot = new Bot(svc, tg)
  const publicDir = opts.publicDir ?? join(__dirname, '..', 'public')
  const statics: Record<string, { type: string; body: Buffer }> = {}
  for (const [file, type] of [
    ['admin.html', 'text/html; charset=utf-8'],
    ['admin.js', 'text/javascript; charset=utf-8'],
    ['admin.css', 'text/css; charset=utf-8']
  ]) {
    try {
      statics[file] = { type, body: readFileSync(join(publicDir, file)) }
    } catch {
      /* admin UI missing — API still works */
    }
  }

  const apiLimiter = new RateLimiter(60, 60)
  const loginLimiter = new RateLimiter(5, 1)
  const seenNonces = new Map<string, number>()
  const pruneNonces = setInterval(() => {
    const now = Date.now()
    for (const [k, exp] of seenNonces) if (exp < now) seenNonces.delete(k)
  }, 60_000)
  pruneNonces.unref()

  // ---------------- request signature (app API)

  function verifySigned(ctx: Ctx, publicKey: string): void {
    const h = ctx.req.headers as unknown as Partial<SignedHeaders>
    const ts = Number(h['x-bp-timestamp'])
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_CLOCK_SKEW_MS) throw new HttpError(401, 'clock skew or missing timestamp')
    const nonceKey = `${h['x-bp-install']}:${h['x-bp-nonce']}`
    if (!h['x-bp-nonce'] || !/^[0-9a-f]{32}$/.test(h['x-bp-nonce']) || seenNonces.has(nonceKey)) throw new HttpError(401, 'replayed request')
    if (!verifyRequest(ctx.req.method ?? 'POST', ctx.url.pathname, ctx.body, h, publicKeyFrom(publicKey))) throw new HttpError(401, 'bad signature')
    seenNonces.set(nonceKey, Date.now() + 2 * MAX_CLOCK_SKEW_MS)
  }

  function signedInstall(ctx: Ctx): InstallRow {
    const id = String(ctx.req.headers['x-bp-install'] ?? '')
    if (!INSTALL_ID_RE.test(id)) throw new HttpError(400, 'bad install id')
    const install = db.install(id)
    if (!install) throw new HttpError(404, 'unknown install')
    verifySigned(ctx, install.public_key)
    return install
  }

  // ---------------- admin session

  const sign = (v: string) => createHmac('sha256', cfg.sessionSecret).update(v).digest('base64url')
  const sha = (v: string) => createHash('sha256').update(v).digest()

  function isAdmin(ctx: Ctx): boolean {
    const cookie = String(ctx.req.headers.cookie ?? '')
    const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(cookie)
    if (!m) return false
    const [exp, mac] = m[1].split('.')
    if (!exp || !mac || Number(exp) < Date.now()) return false
    const expected = Buffer.from(sign(exp))
    const got = Buffer.from(mac)
    return expected.length === got.length && timingSafeEqual(expected, got)
  }

  function requireAdmin(ctx: Ctx, mutating: boolean): void {
    if (!isAdmin(ctx)) throw new HttpError(401, 'login required')
    if (mutating) {
      // CSRF: custom header (not settable cross-site without CORS) + same-origin check when Origin is sent
      if (ctx.req.headers['x-bp-admin'] !== '1') throw new HttpError(403, 'missing CSRF header')
      const origin = ctx.req.headers.origin
      if (origin && origin !== new URL(cfg.publicUrl).origin && origin !== `http://${ctx.req.headers.host}` && origin !== `https://${ctx.req.headers.host}`)
        throw new HttpError(403, 'cross-origin request')
    }
  }

  const cookieFlags = () => `Path=/admin; HttpOnly; SameSite=Strict${cfg.publicUrl.startsWith('https://') ? '; Secure' : ''}`

  // ---------------- routes

  const r = new Router()
  r.add('GET', '/health', ({ res }) => send(res, 200, { ok: true }))
  r.add('GET', '/api/v1/public-key', ({ res }) => send(res, 200, { publicKey: keys.publicKey }))

  r.add('POST', '/api/v1/register', (ctx) => {
    const body = parseJson(ctx.body)
    const id = String(body.installId ?? '')
    const pk = String(body.publicKey ?? '')
    if (!INSTALL_ID_RE.test(id) || ctx.req.headers['x-bp-install'] !== id) throw new HttpError(400, 'bad install id')
    if (!isValidPublicKey(pk)) throw new HttpError(400, 'bad public key')
    verifySigned(ctx, pk) // proof of possession of the private key
    const out = svc.register(id, pk, body)
    if (!out.ok) throw new HttpError(out.status, out.error)
    send(ctx.res, 200, { token: out.token })
  })
  r.add('POST', '/api/v1/checkin', (ctx) => {
    const install = signedInstall(ctx)
    send(ctx.res, 200, { token: svc.checkin(install, parseJson(ctx.body)) })
  })
  r.add('POST', '/api/v1/link-code', (ctx) => {
    const install = signedInstall(ctx)
    if (!cfg.botUsername) throw new HttpError(503, 'telegram bot is not configured')
    send(ctx.res, 200, { ...svc.createLinkCode(install), bot: cfg.botUsername })
  })

  // admin static
  const adminCsp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  const serveStatic = (file: string) => (ctx: Ctx) => {
    const f = statics[file]
    if (!f) throw new HttpError(404, 'admin UI not found')
    ctx.res.writeHead(200, { 'Content-Type': f.type, 'Content-Security-Policy': adminCsp, 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' })
    ctx.res.end(f.body)
  }
  r.add('GET', '/admin', serveStatic('admin.html'))
  r.add('GET', '/admin/app.js', serveStatic('admin.js'))
  r.add('GET', '/admin/app.css', serveStatic('admin.css'))

  r.add('POST', '/admin/api/login', (ctx) => {
    if (!loginLimiter.take(ctx.ip)) throw new HttpError(429, 'too many attempts, try again later')
    const { password } = parseJson<{ password?: string }>(ctx.body)
    const ok = typeof password === 'string' && timingSafeEqual(sha(password), sha(cfg.adminPassword))
    db.audit(`ip:${ctx.ip}`, ok ? 'admin-login' : 'admin-login-failed')
    if (!ok) throw new HttpError(401, 'wrong password')
    const exp = String(Date.now() + SESSION_TTL_MS)
    send(ctx.res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=${exp}.${sign(exp)}; Max-Age=${SESSION_TTL_MS / 1000}; ${cookieFlags()}` })
  })
  r.add('POST', '/admin/api/logout', (ctx) => send(ctx.res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; Max-Age=0; ${cookieFlags()}` }))
  r.add('GET', '/admin/api/me', (ctx) => send(ctx.res, 200, { admin: isAdmin(ctx) }))
  r.add('GET', '/admin/api/overview', (ctx) => {
    requireAdmin(ctx, false)
    send(ctx.res, 200, { stats: svc.stats(), config: { freeServers: cfg.freeServers, packs: cfg.packs, botUsername: cfg.botUsername, publicKey: keys.publicKey, botEnabled: tg.enabled } })
  })
  r.add('GET', '/admin/api/installs', (ctx) => {
    requireAdmin(ctx, false)
    const q = ctx.url.searchParams
    send(ctx.res, 200, svc.listInstalls({ q: q.get('q') ?? undefined, filter: q.get('filter') ?? undefined, limit: Number(q.get('limit') ?? 50), offset: Number(q.get('offset') ?? 0) }))
  })
  const actor = (ctx: Ctx) => `admin@${ctx.ip}`
  r.add('POST', '/admin/api/installs/:id/ban', (ctx) => {
    requireAdmin(ctx, true)
    svc.setInstallBan(ctx.params.id, true, String(parseJson(ctx.body).reason ?? ''), actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/installs/:id/unban', (ctx) => {
    requireAdmin(ctx, true)
    svc.setInstallBan(ctx.params.id, false, null, actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/installs/:id/bonus', (ctx) => {
    requireAdmin(ctx, true)
    svc.setInstallBonus(ctx.params.id, Number(parseJson(ctx.body).value), actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/tg/:id/ban', (ctx) => {
    requireAdmin(ctx, true)
    svc.setTgBan(Number(ctx.params.id), true, String(parseJson(ctx.body).reason ?? ''), actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/tg/:id/unban', (ctx) => {
    requireAdmin(ctx, true)
    svc.setTgBan(Number(ctx.params.id), false, null, actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/tg/:id/slots', (ctx) => {
    requireAdmin(ctx, true)
    svc.setTgSlots(Number(ctx.params.id), Number(parseJson(ctx.body).value), actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('POST', '/admin/api/tg/:id/plus', async (ctx) => {
    requireAdmin(ctx, true)
    const id = Number(ctx.params.id)
    const days = Number(parseJson(ctx.body).days)
    if (days > 0) {
      const until = svc.grantPlus(id, days, actor(ctx))
      await bot.notifyGrant(id, until)
      send(ctx.res, 200, { ok: true, until })
    } else send(ctx.res, 200, { ok: true, until: svc.revokePlus(id, actor(ctx)) })
  })
  r.add('GET', '/admin/api/payments', (ctx) => {
    requireAdmin(ctx, false)
    send(ctx.res, 200, { rows: svc.listPayments(200) })
  })
  r.add('POST', '/admin/api/payments/:charge/refund', async (ctx) => {
    requireAdmin(ctx, true)
    await bot.refund(ctx.params.charge, actor(ctx))
    send(ctx.res, 200, { ok: true })
  })
  r.add('GET', '/admin/api/audit', (ctx) => {
    requireAdmin(ctx, false)
    send(ctx.res, 200, { rows: svc.listAudit(200) })
  })

  const server = createServer(async (req, res) => {
    const ip = clientIp(req, cfg.trustProxy)
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname
      const route = r.match(req.method ?? 'GET', pathname)
      if (!route) throw new HttpError(404, 'not found')
      if (pathname.startsWith('/api/') && !apiLimiter.take(ip)) throw new HttpError(429, 'rate limited')
      const body = req.method === 'POST' ? await readBody(req) : ''
      await route.handler({ req, res, url, params: route.params, ip, body })
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500
      if (status === 500) console.error('[http]', err)
      send(res, status, { error: status === 500 ? 'internal error' : (err as Error).message }, status === 413 ? { Connection: 'close' } : {})
    }
  })
  server.headersTimeout = 15_000
  server.requestTimeout = 30_000

  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host, () => resolve()))
  const addr = server.address()
  const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : cfg.port}`
  if (opts.startBot !== false) bot.start()

  return {
    server,
    svc,
    bot,
    cfg,
    url,
    async close() {
      clearInterval(pruneNonces)
      await bot.stop()
      await new Promise<void>((r2) => server.close(() => r2()))
      db.close()
    }
  }
}
