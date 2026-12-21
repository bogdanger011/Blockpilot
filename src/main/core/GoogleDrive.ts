// Backups to the user's own Google Drive. Sign-in is Google's "installed app" flow: the browser opens
// Google's page, Google sends the answer to a one-off server on 127.0.0.1, and PKCE ties that answer to this
// run. The scope is drive.file: BlockPilot sees only the files it created itself, never the rest of the Drive.
// Only the refresh token is kept (in Secrets, encrypted with the OS keychain).
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { open, rename, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { env } from './env'
import { t } from '@shared/i18n'

export interface DriveApp {
  clientId: string
  clientSecret: string
}

export interface DriveFile {
  id: string
  name: string
  size: number
  createdAt: number
  /** What BlockPilot wrote next to the file: server id, backup type, scope, worlds… */
  props: Record<string, string>
}

const FOLDER_MIME = 'application/vnd.google-apps.folder'
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
/** Chunks of a resumable upload must be multiples of 256 KiB. */
const CHUNK = 32 * 256 * 1024

let URLS = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3'
}
/** Tests point these at a fake server. */
export function setGoogleUrls(patch: Partial<typeof URLS>): void {
  URLS = { ...URLS, ...patch }
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The Google page that asks the user to allow access; exported for tests. */
export function authUrl(app: DriveApp, redirect: string, challenge: string, state: string): string {
  const q = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    // always ask, so Google always returns a refresh token (it returns one only on consent)
    prompt: 'consent'
  })
  return `${URLS.auth}?${q}`
}

const PAGE = (ok: boolean, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>BlockPilot</title><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><div style="font-size:42px">${ok ? '✓' : '✕'}</div><p>${text}</p></div>`

/**
 * Opens Google's sign-in in the browser and waits (up to 5 minutes) for the user to allow access.
 * Returns the refresh token and the account's email.
 */
export async function connectGoogleDrive(app: DriveApp, openBrowser: (url: string) => void | Promise<void>, timeoutMs = 5 * 60_000): Promise<{ refreshToken: string; email?: string }> {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))
  let server: Server | undefined
  try {
    const { code, redirect } = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
      let redirect = ''
      const timer = setTimeout(() => reject(new Error(t('Время вышло: вход в Google не завершён. Попробуйте ещё раз.'))), timeoutMs)
      server = createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (u.pathname !== '/') {
          res.writeHead(404).end()
          return
        }
        const err = u.searchParams.get('error')
        const got = u.searchParams.get('code')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        if (u.searchParams.get('state') !== state || (!got && !err)) {
          res.end(PAGE(false, t('Неверный ответ Google. Вернитесь в BlockPilot и попробуйте снова.')))
          return
        }
        clearTimeout(timer)
        if (err) {
          res.end(PAGE(false, t('Доступ не выдан. Можно закрыть эту вкладку.')))
          reject(new Error(err === 'access_denied' ? t('Вы не разрешили доступ к Google Drive') : t('Google ответил ошибкой: {0}', err)))
          return
        }
        res.end(PAGE(true, t('Google Drive подключён. Можно закрыть эту вкладку и вернуться в BlockPilot.')))
        resolve({ code: got!, redirect })
      })
      server.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      // 127.0.0.1 only: nothing on the network can answer in Google's place
      server.listen(0, '127.0.0.1', () => {
        const addr = server!.address()
        redirect = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
        Promise.resolve(openBrowser(authUrl(app, redirect, challenge, state))).catch((e) => {
          clearTimeout(timer)
          reject(e)
        })
      })
    })
    const tok = await tokenRequest(app, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect })
    if (!tok.refresh_token) throw new Error(t('Google не выдал постоянный доступ. Отключите BlockPilot в настройках аккаунта Google (Сторонние приложения) и подключите снова.'))
    const email = await fetchJson<{ user?: { emailAddress?: string } }>(`${URLS.api}/about?fields=user(emailAddress)`, tok.access_token).then(
      (r) => r.user?.emailAddress,
      () => undefined
    )
    return { refreshToken: tok.refresh_token, email }
  } finally {
    server?.close()
  }
}

interface TokenReply {
  access_token: string
  expires_in: number
  refresh_token?: string
}

async function tokenRequest(app: DriveApp, params: Record<string, string>): Promise<TokenReply> {
  const res = await env.fetch(URLS.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }).toString()
  })
  const body = (await res.json().catch(() => ({}))) as TokenReply & { error?: string }
  if (body.error === 'invalid_grant') throw new DriveAuthError(t('Доступ к Google Drive отозван или устарел — подключите Google Drive заново'))
  if (!res.ok || !body.access_token) throw new Error(t('Google не выдал доступ (HTTP {0}{1})', res.status, body.error ? `, ${body.error}` : ''))
  return body
}

/** The saved access no longer works: the user must connect again. */
export class DriveAuthError extends Error {}

/** An answer of Google Drive other than success. */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function fetchJson<T>(url: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await env.fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(init.headers ?? {}) } })
  if (!res.ok) throw await driveError(res)
  return (await res.json()) as T
}

async function driveError(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null
  const reason = body?.error?.errors?.[0]?.reason
  if (res.status === 401) return new DriveAuthError(t('Доступ к Google Drive отозван — подключите Google Drive заново'))
  if (reason === 'storageQuotaExceeded') return new Error(t('На Google Drive закончилось место'))
  if (res.status === 403 && /rate|limit/i.test(reason ?? '')) return new Error(t('Google Drive просит подождать (слишком много запросов). Попробуем позже.'))
  return new DriveError(t('Google Drive ответил HTTP {0}{1}', res.status, body?.error?.message ? `: ${body.error.message}` : ''), res.status)
}

/** Revokes the saved access at Google (best effort: disconnecting works offline too). */
export async function revokeGoogleDrive(refreshToken: string): Promise<void> {
  await env.fetch(`${URLS.revoke}?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' }).catch(() => undefined)
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

export class DriveClient {
  private access?: { token: string; until: number }
  private folders = new Map<string, string>()

  constructor(
    private readonly app: DriveApp,
    private readonly refreshToken: string
  ) {}

  private async token(): Promise<string> {
    if (this.access && this.access.until > Date.now() + 60_000) return this.access.token
    const r = await tokenRequest(this.app, { grant_type: 'refresh_token', refresh_token: this.refreshToken })
    this.access = { token: r.access_token, until: Date.now() + r.expires_in * 1000 }
    return r.access_token
  }

  private async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    return fetchJson<T>(`${URLS.api}${path}`, await this.token(), init)
  }

  /** How full the Drive is (bytes); limit is missing on unlimited plans. */
  async quota(): Promise<{ used: number; limit?: number }> {
    const r = await this.api<{ storageQuota?: { usage?: string; limit?: string } }>('/about?fields=storageQuota')
    return { used: Number(r.storageQuota?.usage ?? 0), limit: r.storageQuota?.limit ? Number(r.storageQuota.limit) : undefined }
  }

  private async findOrCreate(name: string, parent: string | undefined, props: Record<string, string>): Promise<string> {
    const [k, v] = Object.entries(props)[0]
    const cond = [`mimeType='${FOLDER_MIME}'`, 'trashed=false', `appProperties has { key='${q(k)}' and value='${q(v)}' }`]
    if (parent) cond.push(`'${q(parent)}' in parents`)
    const found = await this.api<{ files: { id: string }[] }>(`/files?q=${encodeURIComponent(cond.join(' and '))}&fields=files(id)&pageSize=1`)
    if (found.files[0]) return found.files[0].id
    const made = await this.api<{ id: string }>('/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: parent ? [parent] : undefined, appProperties: props })
    })
    return made.id
  }

  /** "BlockPilot backups/<server name>"; found again by id, so renaming the server or the folder is fine. */
  async serverFolder(serverId: string, serverName: string): Promise<string> {
    const cached = this.folders.get(serverId)
    // the folder may have been deleted on the Drive since: a copy put into the trash would be lost with it
    if (cached) {
      const there = await this.api<{ trashed?: boolean }>(`/files/${encodeURIComponent(cached)}?fields=trashed`).then(
        (r) => !r.trashed,
        (e) => {
          if (e instanceof DriveError && e.status === 404) return false
          throw e
        }
      )
      if (there) return cached
      this.folders.delete(serverId)
    }
    const root = await this.findOrCreate('BlockPilot backups', undefined, { bpRoot: '1' })
    const id = await this.findOrCreate(serverName.replace(/[\\/]/g, '_').slice(0, 100) || serverId, root, { bpServer: serverId })
    this.folders.set(serverId, id)
    return id
  }

  /** The server's backups on the Drive, newest first. */
  async list(serverId: string, serverName: string): Promise<DriveFile[]> {
    const folder = await this.serverFolder(serverId, serverName)
    const out: DriveFile[] = []
    let page: string | undefined
    do {
      const cond = `'${q(folder)}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`
      const r = await this.api<{ files: { id: string; name: string; size?: string; createdTime: string; appProperties?: Record<string, string> }[]; nextPageToken?: string }>(
        `/files?q=${encodeURIComponent(cond)}&fields=nextPageToken,files(id,name,size,createdTime,appProperties)&pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`
      )
      for (const f of r.files) {
        const props = f.appProperties ?? {}
        out.push({ id: f.id, name: f.name, size: Number(f.size ?? 0), createdAt: Number(props.createdAt) || Date.parse(f.createdTime), props })
      }
      page = r.nextPageToken
    } while (page)
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * Uploads a file in 8 MiB pieces (Google's resumable upload): a dropped piece is sent again from where
   * Google says it stopped, up to 5 times in a row.
   */
  async upload(path: string, name: string, folder: string, props: Record<string, string>, onProgress?: (sent: number, total: number) => void): Promise<string> {
    // size and data from one open handle: the file cannot change between the two
    const fh = await open(path, 'r')
    try {
      const total = (await fh.stat()).size
      const start = await env.fetch(`${URLS.upload}/files?uploadType=resumable&fields=id`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${await this.token()}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/zip',
          'X-Upload-Content-Length': String(total)
        },
        body: JSON.stringify({ name, parents: [folder], appProperties: props })
      })
      if (!start.ok) throw await driveError(start)
      const session = start.headers.get('location')
      if (!session) throw new Error(t('Google Drive не начал загрузку'))
      let sent = 0
      let failures = 0
      const buf = Buffer.alloc(CHUNK)
      for (;;) {
        const len = Math.min(CHUNK, total - sent)
        const { bytesRead } = await fh.read(buf, 0, len, sent)
        const end = sent + bytesRead
        let res: Response
        try {
          res = await env.fetch(session, {
            method: 'PUT',
            headers: { 'Content-Length': String(bytesRead), 'Content-Range': total === 0 ? 'bytes */0' : `bytes ${sent}-${end - 1}/${total}` },
            body: new Uint8Array(buf.subarray(0, bytesRead))
          })
        } catch (e) {
          if (++failures > 5) throw e
          sent = await this.resumeAt(session, total)
          continue
        }
        if (res.status === 200 || res.status === 201) {
          onProgress?.(total, total)
          return ((await res.json()) as { id: string }).id
        }
        if (res.status === 308) {
          failures = 0
          sent = rangeEnd(res.headers.get('range'))
          onProgress?.(sent, total)
          continue
        }
        if (res.status >= 500 && ++failures <= 5) {
          await new Promise((r) => setTimeout(r, 1000 * failures))
          sent = await this.resumeAt(session, total)
          continue
        }
        throw await driveError(res)
      }
    } finally {
      await fh.close()
    }
  }

  /** Asks Google how much of an interrupted upload it already has. */
  private async resumeAt(session: string, total: number): Promise<number> {
    const res = await env.fetch(session, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${total}` } })
    if (res.status === 308) return rangeEnd(res.headers.get('range'))
    throw await driveError(res)
  }

  async remove(fileId: string): Promise<void> {
    const res = await env.fetch(`${URLS.api}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${await this.token()}` } })
    if (!res.ok && res.status !== 404) throw await driveError(res)
  }

  /** Downloads a backup to `dest` (through dest.partial, so a broken download never looks like a backup). */
  async download(fileId: string, dest: string, size: number, onProgress?: (got: number, total: number) => void): Promise<void> {
    const res = await env.fetch(`${URLS.api}/files/${encodeURIComponent(fileId)}?alt=media`, { headers: { Authorization: `Bearer ${await this.token()}` } })
    if (!res.ok || !res.body) throw await driveError(res)
    const partial = `${dest}.partial`
    const out = createWriteStream(partial)
    // a full disk or a lost folder fails this download; without a listener it would take the whole app down
    const broken = new Promise<never>((_, reject) => out.once('error', reject))
    broken.catch(() => undefined)
    let got = 0
    try {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), broken])
        if (done) break
        got += value.byteLength
        if (!out.write(value)) await Promise.race([new Promise<void>((r) => out.once('drain', () => r())), broken])
        onProgress?.(got, size)
      }
      await Promise.race([new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve()))), broken])
      if (size && got !== size) throw new Error(t('Скачано {0} из {1} байт — попробуйте ещё раз', got, size))
      await rename(partial, dest)
    } catch (e) {
      void res.body.cancel().catch(() => undefined)
      out.destroy()
      await rm(partial, { force: true }).catch(() => undefined)
      throw e
    }
  }
}

/** Google keeps at most 124 bytes (name + value, UTF-8) per property: a longer text goes into name, name1, name2… */
const PROP_BYTES = 110
export function splitProp(name: string, value: string): Record<string, string> {
  const parts: string[] = ['']
  for (const ch of value) {
    if (Buffer.byteLength(parts[parts.length - 1] + ch) > PROP_BYTES) parts.push('')
    parts[parts.length - 1] += ch
  }
  return Object.fromEntries(parts.slice(0, 12).map((p, i) => [i ? `${name}${i}` : name, p]))
}
export function joinProp(name: string, props: Record<string, string>): string {
  let out = props[name] ?? ''
  for (let i = 1; props[`${name}${i}`] !== undefined; i++) out += props[`${name}${i}`]
  return out
}

/** "bytes=0-8388607" → 8388608; no header = nothing stored yet. */
function rangeEnd(h: string | null): number {
  const m = /bytes=\d+-(\d+)/.exec(h ?? '')
  return m ? Number(m[1]) + 1 : 0
}
