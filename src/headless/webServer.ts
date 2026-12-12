// The 24/7 web panel: serves the same UI as the desktop app and the same API over HTTP.
//   POST /api/call      {ns, method, args}  → {result} | {error}
//   GET  /api/events    server-sent events (server state, logs, progress, prompts, downloads)
//   POST /api/upload    raw body + x-file-name → {path}   (mods, modpacks, worlds from this browser)
//   GET  /api/download/<token>/<name>         files the panel offers (world .zip, backups, client pack)
//   POST /api/prompt    {id, value}          answer to a "choose a file / folder" question
//   POST /auth/login    {username?, password}  /auth/register {code, username, displayName, password}
// Everything except the login page needs a session cookie; state-changing requests also need the
// x-blockpilot header and a same-origin Origin (CSRF), on top of SameSite=Strict cookies.
// Several users: every call, upload, download, prompt answer and event is checked on this side against
// the user's role and servers (policy.ts), with the user read from the account store, not the request.
import { createServer as createHttp, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createServer as createHttps } from 'node:https'
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { X509Certificate, createPrivateKey, randomBytes, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { API_METHODS, type ApiImpl, type Namespace } from '@shared/api'
import type { Host, FileFilter } from '../main/host'
import { AuthError, type Auth } from './auth'
import { AuditLog } from './audit'
import { callContext } from './accessApi'
import { Forbidden, authorize, filterEvent, filterResult, type PolicyCtx, type PolicyUser } from './policy'
import { can, type Permission } from '@shared/access'
import type { ServerConfig, ServerSummary } from '@shared/types'
import { t } from '@shared/i18n'
import { LOGIN_CSS, LOGIN_HTML, LOGIN_JS } from './loginPage'

const MAX_JSON = 10 * 1024 * 1024
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024
const COOKIE = 'bp_session'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json'
}

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://mc-heads.net https://cdn.modrinth.com https://hangarcdn.papermc.io https://media.forgecdn.net https://minotar.net https://crafatar.com; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

/** Folders the browser may download from (besides files the panel created for download). */
export type DownloadRoots = () => string[]

export class WebHost implements Host {
  readonly kind = 'web' as const
  private clients = new Map<ServerResponse, { userId?: string; sessionId?: string }>()
  private prompts = new Map<string, { resolve: (v: string | null) => void; userId?: string }>()
  private downloads = new Map<string, { path: string; until: number; userId?: string }>()
  /** Who started a task (taskId → user): its progress goes to them. */
  readonly taskOwners = new Map<string, string>()
  /**
   * Set by the web server when users exist: what an event stream of this user may see (null = nothing),
   * and whether the user is an owner (machine-level events and prompts without a caller go to owners).
   */
  access?: { filter(userId: string, event: string, payload: unknown): unknown | null; isOwner(userId: string): boolean }

  constructor(
    readonly version: string,
    readonly userDataDir: string,
    private readonly roots: DownloadRoots
  ) {}

  get desktopDir(): string {
    return join(this.userDataDir, 'web-downloads')
  }
  readonly runtime = `Node ${process.versions.node} (web)`

  addClient(res: ServerResponse, who: { userId?: string; sessionId?: string } = {}): void {
    this.clients.set(res, who)
    res.on('close', () => this.clients.delete(res))
  }

  /** Revoked sessions lose their open event streams at once. */
  dropSessions(sessionIds: string[]): void {
    for (const [res, who] of this.clients)
      if (who.sessionId && sessionIds.includes(who.sessionId)) {
        this.clients.delete(res)
        res.end()
      }
  }

  private caller(): string | undefined {
    return callContext.getStore()?.userId
  }
  get clientCount(): number {
    return this.clients.size
  }

  send(event: string, payload: unknown): void {
    const caller = this.caller()
    const plain = `event: ${event}\ndata: ${JSON.stringify(payload ?? null)}\n\n`
    for (const [c, who] of this.clients) {
      if (c.destroyed || c.writableEnded) {
        this.clients.delete(c)
        continue
      }
      if (!this.access || !who.userId) {
        c.write(plain)
        continue
      }
      let out: unknown | null
      // answers to one user's call (downloads, prompts, links) go to that user only; without a caller, to owners
      if (event.startsWith('web:')) out = (caller ? who.userId === caller : this.access.isOwner(who.userId)) ? payload : null
      else out = this.access.filter(who.userId, event, payload)
      if (out === null || out === undefined) continue
      c.write(out === payload ? plain : `event: ${event}\ndata: ${JSON.stringify(out)}\n\n`)
    }
  }

  private ask(kind: 'file' | 'directory', title: string, defaultPath?: string, filters?: FileFilter[]): Promise<string | null> {
    for (const [c] of this.clients) if (c.destroyed || c.writableEnded) this.clients.delete(c)
    if (!this.clients.size) return Promise.resolve(null)
    const id = randomUUID()
    const userId = this.caller()
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(id, null, userId), 10 * 60_000)
      this.prompts.set(id, {
        userId,
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        }
      })
      this.send('web:prompt', { id, kind, title, defaultPath, extensions: filters?.flatMap((f) => f.extensions) ?? [] })
    })
  }

  /** Only the user who was asked may answer (when the question came from a user's call). */
  answer(id: string, value: string | null, userId?: string): boolean {
    const r = this.prompts.get(id)
    if (!r || (r.userId && r.userId !== userId)) return false
    this.prompts.delete(id)
    r.resolve(typeof value === 'string' && value.trim() ? value.trim() : null)
    return true
  }

  selectDirectory(title: string, defaultPath?: string) {
    return this.ask('directory', title, defaultPath)
  }
  selectFile(title: string, defaultPath?: string, filters?: FileFilter[]) {
    return this.ask('file', title, defaultPath, filters)
  }

  /** "Save as" in the browser: the file is written to a private temp folder and then downloaded. */
  async saveFile(_title: string, defaultName: string): Promise<string | null> {
    const dir = join(this.desktopDir, randomBytes(8).toString('hex'))
    await mkdir(dir, { recursive: true })
    return join(dir, basename(defaultName).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_') || 'file')
  }

  async openPath(): Promise<void> {
    throw new Error(t("В веб-режиме папки на сервере не открываются — используйте вкладку «Файлы»"))
  }

  /** Offers a file for download in the browser (only from allowed folders). */
  async showItemInFolder(path: string): Promise<void> {
    const full = resolve(path)
    const allowed = [this.desktopDir, ...this.roots()].map((r) => resolve(r))
    if (!allowed.some((r) => full === r || full.startsWith(r + sep))) throw new Error(t("Этот файл нельзя скачать через браузер"))
    const st = await stat(full).catch(() => null)
    if (!st?.isFile()) throw new Error(t("В веб-режиме папки на сервере не открываются — используйте вкладку «Файлы»"))
    const token = randomBytes(18).toString('base64url')
    this.downloads.set(token, { path: full, until: Date.now() + 3600_000, userId: this.caller() })
    this.send('web:download', { url: `/api/download/${token}/${encodeURIComponent(basename(full))}`, name: basename(full), size: st.size })
  }

  /** A download link works only for the user it was made for. */
  download(token: string, userId?: string): string | null {
    const d = this.downloads.get(token)
    if (!d || d.until < Date.now()) return null
    if (d.userId && d.userId !== userId) return null
    return d.path
  }

  uploadsDir(userId = 'shared'): string {
    return join(this.userDataDir, 'web-uploads', userId)
  }

  async openExternal(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) throw new Error(t("Разрешены только http(s) ссылки"))
    this.send('web:open', { url })
  }

  minimize(): void {}
  toggleMaximize(): void {}
  close(): void {}
  quit(): void {}

  /** Removes temp uploads / downloads older than a day. */
  async cleanup(): Promise<void> {
    const uploads = join(this.userDataDir, 'web-uploads')
    const perUser = (await readdir(uploads, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => join(uploads, e.name))
    for (const base of [this.desktopDir, ...perUser]) {
      for (const e of await readdir(base, { withFileTypes: true }).catch(() => [])) {
        const p = join(base, e.name)
        const st = await stat(p).catch(() => null)
        if (st && Date.now() - st.mtimeMs > 86400_000) await rm(p, { recursive: true, force: true })
      }
    }
    for (const [k, d] of this.downloads) if (d.until < Date.now()) this.downloads.delete(k)
    if (this.taskOwners.size > 500) this.taskOwners.clear()
  }
}

export interface WebServerOptions {
  port: number
  host: string
  tls?: { cert: string; key: string }
  /** Trust X-Forwarded-For / X-Forwarded-Proto (behind Caddy/nginx on the same machine). */
  trustProxy?: boolean
  staticDir: string
  auth: Auth
  api: ApiImpl
  host_: WebHost
  lang: () => string
  /** The process is shutting down: API calls get 503 instead of starting work that would be cut off. */
  closing?: () => boolean
  /** Journal of user actions (default: web-audit.jsonl in the data folder). */
  audit?: AuditLog
}

/** Uploading needs one of these (mods, files, worlds, modpacks for new servers). */
const UPLOAD_PERMS: Permission[] = ['mods.manage', 'files.manage', 'world.manage', 'server.create']

/**
 * One critical operation per server at a time (update, restore, copy, world import, removal): two users
 * cannot run competing ones on the same server; different servers are independent.
 */
export class ServerLocks {
  private held = new Map<string, { op: string; by: string }>()
  acquire(serverId: string, op: string, by: string): () => void {
    const cur = this.held.get(serverId)
    if (cur) throw new Error(t("Сервер занят: {0} выполняет «{1}». Дождитесь окончания.", cur.by, cur.op))
    this.held.set(serverId, { op, by })
    return () => this.held.delete(serverId)
  }
  holder(serverId: string): { op: string; by: string } | undefined {
    return this.held.get(serverId)
  }
}

/** 127.0.0.0/8, ::1 and their IPv4-mapped forms: the only peers whose X-Forwarded-* headers are believed. */
export function isLoopback(address: string | undefined): boolean {
  const a = (address ?? '').replace(/^::ffff:/i, '')
  return a === '::1' || a === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)
}

/**
 * Reads and checks the HTTPS certificate and key before the server starts, so a typo, an expired
 * certificate or a key from another certificate fails with a clear message instead of a TLS stack trace.
 */
export function loadTls(certFile: string, keyFile: string, now = new Date()): { cert: Buffer; key: Buffer } {
  const read = (file: string, what: string) => {
    try {
      return readFileSync(file)
    } catch (e) {
      throw new Error(`Cannot read the TLS ${what} ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`)
    }
  }
  const cert = read(certFile, 'certificate')
  const key = read(keyFile, 'key')
  let x509: X509Certificate
  try {
    x509 = new X509Certificate(cert)
  } catch {
    throw new Error(`${certFile} is not a PEM certificate`)
  }
  let privateKey
  try {
    privateKey = createPrivateKey(key)
  } catch {
    throw new Error(`${keyFile} is not an unencrypted PEM private key`)
  }
  if (!x509.checkPrivateKey(privateKey)) throw new Error(`${keyFile} does not belong to the certificate ${certFile}`)
  if (new Date(x509.validTo) < now) throw new Error(`The TLS certificate expired on ${x509.validTo}`)
  if (new Date(x509.validFrom) > now) throw new Error(`The TLS certificate is not valid before ${x509.validFrom}`)
  return { cert, key }
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return undefined
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_JSON) throw new Error('Request too large')
    chunks.push(c as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
}

function headers(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', CSP)
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cache-Control', 'no-store')
}

/** A short, secret-free note for the journal (never the arguments themselves: they can hold passwords or tokens). */
function auditDetail(ns: string, method: string, args: unknown[]): string | undefined {
  if (ns === 'access' && method === 'invite') return `role=${(args[0] as { role?: string } | undefined)?.role}`
  if (ns === 'access' && method === 'updateUser') {
    const p = (args[1] ?? {}) as Record<string, unknown>
    return `user=${String(args[0])} ${Object.keys(p).filter((k) => k !== 'displayName').map((k) => `${k}=${JSON.stringify(p[k])}`).join(' ')}`.slice(0, 200)
  }
  if (ns === 'access' && (method === 'removeUser' || method === 'endUserSessions' || method === 'revokeInvite' || method === 'endSession')) return `target=${String(args[0])}`
  if (ns === 'backups' && method === 'restore') return `backup=${String(args[1])}`
  if (ns === 'servers' && method === 'sendCommand') return `command=${String(args[1] ?? '').split(/\s+/)[0].slice(0, 30)}`
  return undefined
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export function startWebServer(o: WebServerOptions): Promise<Server> {
  const indexHtml = () => {
    const raw = readFileSync(join(o.staticDir, 'index.html'), 'utf8')
    const lang = o.lang() === 'en' ? 'en' : 'ru'
    return raw.replace('<head>', `<head>\n    <meta name="blockpilot-web" content="1" />\n    <meta name="blockpilot-lang" content="${lang}" />`)
  }
  // a reverse proxy is believed only when the request really comes from this machine: anyone who reaches
  // the port directly could otherwise fake their IP (dodging the login rate limit) or claim HTTPS
  const viaProxy = (req: IncomingMessage) => !!o.trustProxy && isLoopback(req.socket.remoteAddress)
  // the proxy appends the address it saw: the last entry, earlier ones are whatever the client sent
  const ipOf = (req: IncomingMessage) => (viaProxy(req) ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() : '') || req.socket.remoteAddress || '?'
  const secure = (req: IncomingMessage) => !!o.tls || (viaProxy(req) && String(req.headers['x-forwarded-proto'] ?? '').split(',').pop()!.trim() === 'https')
  const cookie = (req: IncomingMessage, value: string, maxAge: number) =>
    `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`
  const audit = o.audit ?? new AuditLog(join(o.host_.userDataDir, 'web-audit.jsonl'))
  const locks = new ServerLocks()
  const policyUser = (id: string): PolicyUser | undefined => {
    const u = o.auth.user(id)
    return u && u.status === 'active' ? u : undefined
  }
  // event streams: every event is filtered for each user, with their current role (changes apply at once)
  o.host_.access = {
    filter: (userId, event, payload) => {
      const u = policyUser(userId)
      if (!u) return null
      const taskId = event === 'progress' ? (payload as { taskId?: string } | null)?.taskId : undefined
      return filterEvent(u, event, payload, taskId ? o.host_.taskOwners.get(taskId) : undefined)
    },
    isOwner: (userId) => policyUser(userId)?.role === 'owner'
  }
  o.auth.onRevoke((ids) => o.host_.dropSessions(ids))
  let javaCache: { at: number; paths: string[] } | null = null
  const ctx: PolicyCtx = {
    javaPaths: async () => {
      if (!javaCache || Date.now() - javaCache.at > 60_000) {
        const list = ((await o.api.java?.detect?.()) ?? []) as { path: string }[]
        javaCache = { at: Date.now(), paths: list.map((j) => j.path) }
      }
      return javaCache.paths
    },
    config: async (id) => ((await o.api.servers.list()) as ServerSummary[]).find((s) => s.config.id === id)?.config as ServerConfig | undefined,
    uploadsDir: (userId) => o.host_.uploadsDir(userId)
  }
  const who = (req: IncomingMessage) => o.auth.session(cookieOf(req, COOKIE))
  /** Blocks cross-site requests: custom header (forces a CORS preflight we never allow) + Origin = Host. */
  const sameOrigin = (req: IncomingMessage) => {
    if (req.headers['x-blockpilot'] !== '1') return false
    const origin = req.headers.origin
    if (!origin) return true
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    headers(res)
    if (secure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname
    try {
      // ---------- login (no session needed)
      if (path === '/login' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': TYPES['.html'] })
        return res.end(LOGIN_HTML(o.lang() === 'en' ? 'en' : 'ru'))
      }
      if (path === '/login.js') {
        res.writeHead(200, { 'Content-Type': TYPES['.js'] })
        return res.end(LOGIN_JS)
      }
      if (path === '/login.css') {
        res.writeHead(200, { 'Content-Type': TYPES['.css'] })
        return res.end(LOGIN_CSS)
      }
      if (path === '/auth/login' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const body = (await readJson(req)) as { password?: string; username?: string } | null
        const username = typeof body?.username === 'string' ? body.username.slice(0, 64) : ''
        const r = o.auth.login(String(body?.password ?? ''), ipOf(req), String(req.headers['user-agent'] ?? ''), username)
        if (r.retryAfter) {
          res.setHeader('Retry-After', String(r.retryAfter))
          return json(res, 429, { error: 'rate', retryAfter: r.retryAfter })
        }
        if (r.disabled) {
          audit.add({ action: 'auth.login', username: username || 'owner', ip: ipOf(req), ok: false, error: 'disabled' })
          return json(res, 403, { error: 'disabled' })
        }
        if (!r.token) {
          audit.add({ action: 'auth.login', username: username || 'owner', ip: ipOf(req), ok: false, error: 'wrong password' })
          return json(res, 401, { error: 'wrong' })
        }
        const s = o.auth.session(r.token)
        audit.add({ action: 'auth.login', userId: s?.user.id, username: s?.user.username, ip: ipOf(req), ok: true })
        res.setHeader('Set-Cookie', cookie(req, r.token, 30 * 86400))
        return json(res, 200, { ok: true })
      }
      if (path === '/auth/register' && req.method === 'POST') {
        // open registration does not exist: only with a valid one-time invitation code
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const body = (await readJson(req)) as { code?: string; username?: string; displayName?: string; password?: string } | null
        try {
          const r = o.auth.register(
            { code: String(body?.code ?? ''), username: String(body?.username ?? ''), displayName: String(body?.displayName ?? ''), password: String(body?.password ?? '') },
            ipOf(req),
            String(req.headers['user-agent'] ?? '')
          )
          audit.add({ action: 'auth.register', userId: r.user.id, username: r.user.username, ip: ipOf(req), ok: true, detail: `role=${r.user.role}` })
          res.setHeader('Set-Cookie', cookie(req, r.token, 30 * 86400))
          return json(res, 200, { ok: true })
        } catch (e) {
          const err = e as AuthError
          audit.add({ action: 'auth.register', ip: ipOf(req), ok: false, error: err.code ?? err.message })
          if (err.code === 'rate') {
            res.setHeader('Retry-After', String(err.retryAfter ?? 60))
            return json(res, 429, { error: 'rate', retryAfter: err.retryAfter })
          }
          if (err instanceof AuthError) return json(res, 400, { error: err.code, message: err.message })
          throw e
        }
      }
      if (path === '/auth/logout' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const s = who(req)
        if (s) audit.add({ action: 'auth.logout', userId: s.user.id, username: s.user.username, ip: ipOf(req), ok: true })
        o.auth.logout(cookieOf(req, COOKIE))
        res.setHeader('Set-Cookie', cookie(req, '', 0))
        return json(res, 200, { ok: true })
      }

      // ---------- everything else needs a session
      const session = who(req)
      if (!session) {
        if (path.startsWith('/api/')) return json(res, 401, { error: 'login' })
        res.writeHead(302, { Location: '/login' })
        return res.end()
      }
      const user = session.user

      if (path === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        res.write(': hello\n\n')
        o.host_.addClient(res, { userId: user.id, sessionId: session.sessionId })
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
        res.on('close', () => clearInterval(ping))
        return
      }
      if (path === '/api/call' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        if (o.closing?.()) return json(res, 503, { error: t("BlockPilot закрывается") })
        const body = (await readJson(req)) as { ns?: string; method?: string; args?: unknown[] } | null
        const ns = String(body?.ns ?? '') as Namespace
        const method = String(body?.method ?? '')
        if (!Object.hasOwn(API_METHODS, ns) || !(API_METHODS[ns] as string[]).includes(method)) return json(res, 404, { error: `Unknown method ${ns}.${method}` })
        const fn = (o.api[ns] as unknown as Record<string, (...a: unknown[]) => unknown>)[method]
        const args = Array.isArray(body?.args) ? body!.args : []
        const action = `${ns}.${method}`
        // the permission check: role and servers from the account store, on this side
        let allowed: Awaited<ReturnType<typeof authorize>>
        try {
          allowed = await authorize(user, ns, method, args, ctx)
        } catch (err) {
          if (!(err instanceof Forbidden)) throw err
          const sid = typeof args[0] === 'string' && args[0].length <= 64 ? args[0] : undefined
          audit.add({ action, userId: user.id, username: user.username, ip: ipOf(req), serverId: sid, ok: false, error: `denied: ${err.message}` })
          return json(res, 403, { error: t("Нет доступа: {0}", err.message) })
        }
        const { rule, serverId } = allowed
        let release: (() => void) | undefined
        try {
          if (rule.lock && serverId) release = locks.acquire(serverId, action, user.displayName || user.username)
          if (rule.task !== undefined && typeof args[rule.task] === 'string') o.host_.taskOwners.set(args[rule.task] as string, user.id)
          const result = await callContext.run({ userId: user.id, sessionId: session.sessionId, ip: ipOf(req) }, () => fn(...args))
          // a server this user created or copied becomes theirs
          if ((action === 'servers.create' || action === 'servers.clone') && result && typeof result === 'object')
            o.auth.addServer(user.id, (result as ServerSummary).config.id)
          if (rule.audit) audit.add({ action, userId: user.id, username: user.username, ip: ipOf(req), serverId, ok: true, detail: auditDetail(ns, method, args) })
          return json(res, 200, { result: filterResult(user, ns, method, result) ?? null })
        } catch (err) {
          if (rule.audit) audit.add({ action, userId: user.id, username: user.username, ip: ipOf(req), serverId, ok: false, error: (err as Error).message })
          return json(res, 200, { error: (err as Error).message ?? String(err) })
        } finally {
          release?.()
        }
      }
      if (path === '/api/prompt' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const body = (await readJson(req)) as { id?: string; value?: string | null } | null
        return json(res, 200, { ok: o.host_.answer(String(body?.id ?? ''), typeof body?.value === 'string' ? body.value : null, user.id) })
      }
      if (path === '/api/upload' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        if (!UPLOAD_PERMS.some((p) => can(user, p))) {
          audit.add({ action: 'upload', userId: user.id, username: user.username, ip: ipOf(req), ok: false, error: 'denied' })
          return json(res, 403, { error: t("Нет доступа: загрузка файлов") })
        }
        const name = basename(decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'))).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').slice(0, 120) || 'file'
        if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return json(res, 413, { error: 'too large' })
        // each user's files in their own folder: other calls accept only paths from there
        const dir = join(o.host_.uploadsDir(user.id), randomBytes(8).toString('hex'))
        await mkdir(dir, { recursive: true })
        const dest = join(dir, name)
        let size = 0
        req.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_UPLOAD) req.destroy(new Error('too large'))
        })
        await pipeline(req, createWriteStream(dest))
        return json(res, 200, { path: dest })
      }
      const dl = /^\/api\/download\/([A-Za-z0-9_-]{10,64})\/[^/]+$/.exec(path)
      if (dl && req.method === 'GET') {
        const file = o.host_.download(dl[1], user.id)
        if (!file || !existsSync(file)) return json(res, 404, { error: 'expired' })
        const st = await stat(file)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': st.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`
        })
        return void createReadStream(file).pipe(res)
      }

      // ---------- the UI (static files of the renderer build)
      if (req.method !== 'GET') return json(res, 405, { error: 'method' })
      if (path === '/' || path === '/index.html') {
        res.writeHead(200, { 'Content-Type': TYPES['.html'] })
        return res.end(indexHtml())
      }
      const file = resolve(o.staticDir, '.' + decodeURIComponent(path))
      if (!file.startsWith(resolve(o.staticDir) + sep) || !existsSync(file) || !(await stat(file)).isFile()) {
        res.writeHead(404)
        return res.end()
      }
      res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store')
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
      createReadStream(file).pipe(res)
    } catch (err) {
      if (!res.headersSent) json(res, 400, { error: (err as Error).message })
      else res.destroy()
    }
  }

  let server: Server
  try {
    server = o.tls ? createHttps(loadTls(o.tls.cert, o.tls.key), handler) : createHttp(handler)
  } catch (e) {
    return Promise.reject(e)
  }
  server.requestTimeout = 0 // uploads of big worlds
  server.headersTimeout = 30_000
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(o.port, o.host, () => resolve(server))
  })
}
