// The 24/7 web panel: serves the same UI as the desktop app and the same API over HTTP.
//   POST /api/call      {ns, method, args}  → {result} | {error}
//   GET  /api/events    server-sent events (server state, logs, progress, prompts, downloads)
//   POST /api/upload    raw body + x-file-name → {path}   (mods, modpacks, worlds from this browser)
//   GET  /api/download/<token>/<name>         files the panel offers (world .zip, backups, client pack)
//   POST /api/prompt    {id, value}          answer to a "choose a file / folder" question
// Everything except the login page needs a session cookie; state-changing requests also need the
// x-blockpilot header and a same-origin Origin (CSRF), on top of SameSite=Strict cookies.
import { createServer as createHttp, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createServer as createHttps } from 'node:https'
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { X509Certificate, createPrivateKey, randomBytes, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { API_METHODS, type ApiImpl, type Namespace } from '@shared/api'
import type { Host, FileFilter } from '../main/host'
import type { Auth } from './auth'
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
  private clients = new Set<ServerResponse>()
  private prompts = new Map<string, (v: string | null) => void>()
  private downloads = new Map<string, { path: string; until: number }>()

  constructor(
    readonly version: string,
    readonly userDataDir: string,
    private readonly roots: DownloadRoots
  ) {}

  get desktopDir(): string {
    return join(this.userDataDir, 'web-downloads')
  }
  readonly runtime = `Node ${process.versions.node} (web)`

  addClient(res: ServerResponse): void {
    this.clients.add(res)
    res.on('close', () => this.clients.delete(res))
  }
  get clientCount(): number {
    return this.clients.size
  }

  send(event: string, payload: unknown): void {
    const data = `event: ${event}\ndata: ${JSON.stringify(payload ?? null)}\n\n`
    for (const c of this.clients) {
      if (c.destroyed || c.writableEnded) this.clients.delete(c)
      else c.write(data)
    }
  }

  private ask(kind: 'file' | 'directory', title: string, defaultPath?: string, filters?: FileFilter[]): Promise<string | null> {
    for (const c of this.clients) if (c.destroyed || c.writableEnded) this.clients.delete(c)
    if (!this.clients.size) return Promise.resolve(null)
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.answer(id, null), 10 * 60_000)
      this.prompts.set(id, (v) => {
        clearTimeout(timer)
        resolve(v)
      })
      this.send('web:prompt', { id, kind, title, defaultPath, extensions: filters?.flatMap((f) => f.extensions) ?? [] })
    })
  }

  answer(id: string, value: string | null): boolean {
    const r = this.prompts.get(id)
    if (!r) return false
    this.prompts.delete(id)
    r(typeof value === 'string' && value.trim() ? value.trim() : null)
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
    this.downloads.set(token, { path: full, until: Date.now() + 3600_000 })
    this.send('web:download', { url: `/api/download/${token}/${encodeURIComponent(basename(full))}`, name: basename(full), size: st.size })
  }

  download(token: string): string | null {
    const d = this.downloads.get(token)
    if (!d || d.until < Date.now()) return null
    return d.path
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
    for (const base of [this.desktopDir, join(this.userDataDir, 'web-uploads')]) {
      for (const e of await readdir(base, { withFileTypes: true }).catch(() => [])) {
        const p = join(base, e.name)
        const st = await stat(p).catch(() => null)
        if (st && Date.now() - st.mtimeMs > 86400_000) await rm(p, { recursive: true, force: true })
      }
    }
    for (const [k, d] of this.downloads) if (d.until < Date.now()) this.downloads.delete(k)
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
  const authed = (req: IncomingMessage) => o.auth.check(cookieOf(req, COOKIE))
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
        const body = (await readJson(req)) as { password?: string } | null
        const r = o.auth.login(String(body?.password ?? ''), ipOf(req), String(req.headers['user-agent'] ?? ''))
        if (r.retryAfter) {
          res.setHeader('Retry-After', String(r.retryAfter))
          return json(res, 429, { error: 'rate', retryAfter: r.retryAfter })
        }
        if (!r.token) return json(res, 401, { error: 'wrong' })
        res.setHeader('Set-Cookie', cookie(req, r.token, 30 * 86400))
        return json(res, 200, { ok: true })
      }
      if (path === '/auth/logout' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        o.auth.logout(cookieOf(req, COOKIE))
        res.setHeader('Set-Cookie', cookie(req, '', 0))
        return json(res, 200, { ok: true })
      }

      // ---------- everything else needs a session
      if (!authed(req)) {
        if (path.startsWith('/api/')) return json(res, 401, { error: 'login' })
        res.writeHead(302, { Location: '/login' })
        return res.end()
      }

      if (path === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        res.write(': hello\n\n')
        o.host_.addClient(res)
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
        try {
          const result = await fn(...(Array.isArray(body?.args) ? body!.args : []))
          return json(res, 200, { result: result ?? null })
        } catch (err) {
          return json(res, 200, { error: (err as Error).message ?? String(err) })
        }
      }
      if (path === '/api/prompt' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const body = (await readJson(req)) as { id?: string; value?: string | null } | null
        return json(res, 200, { ok: o.host_.answer(String(body?.id ?? ''), typeof body?.value === 'string' ? body.value : null) })
      }
      if (path === '/api/upload' && req.method === 'POST') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' })
        const name = basename(decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'))).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').slice(0, 120) || 'file'
        if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return json(res, 413, { error: 'too large' })
        const dir = join(o.host_.userDataDir, 'web-uploads', randomBytes(8).toString('hex'))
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
        const file = o.host_.download(dl[1])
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
