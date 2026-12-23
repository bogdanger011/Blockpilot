import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ensureSpace } from './diskSpace'
import { env } from './env'
import { t } from '@shared/i18n'

/** "net::ERR_ABORTED" and "fetch failed" mean nothing to a person; the code stays at the end for support. */
export function plainNetworkError(message: string): string {
  const say = (code: string) => t("Нет связи с интернетом или сайт не отвечает. Проверьте подключение и попробуйте снова. ({0})", code)
  return message === 'fetch failed' ? say(message) : message.replace(/net::(ERR_[A-Z_]+)/g, (_, code: string) => say(code))
}

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await env.fetch(url, {
    ...init,
    headers: { 'User-Agent': env.userAgent, Accept: 'application/json', ...(init?.headers ?? {}) }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} — ${url}`)
  return (await res.json()) as T
}

export async function getText(url: string): Promise<string> {
  const res = await env.fetch(url, { headers: { 'User-Agent': env.userAgent } })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} — ${url}`)
  return res.text()
}

export interface DownloadOptions {
  onProgress?: (received: number, total: number) => void
  hash?: { algorithm: 'md5' | 'sha1' | 'sha256' | 'sha512'; expected: string }
  /** Refuse files bigger than this (default 4 GiB — the biggest thing BlockPilot fetches is a modpack). */
  maxBytes?: number
  /** Give up when no data arrives for this long (default 60 s). */
  idleTimeoutMs?: number
  /** Cancels the download; the partial file is removed. */
  signal?: AbortSignal
}

export const DEFAULT_MAX_DOWNLOAD = 4 * 1024 ** 3
const MAX_REDIRECTS = 8

const httpsOnly = (u: string) => {
  // executables, jars and archives are only ever fetched over TLS — on every hop, not just the first
  if (!/^https:\/\//i.test(u)) throw new Error(t("Загрузка разрешена только по HTTPS: {0}", u))
}

/**
 * Follows redirects by hand so each hop is checked for HTTPS. Where the fetch implementation cannot hand
 * out redirects (Electron's net.fetch may return an opaque one), it lets fetch follow and checks where it landed.
 */
async function fetchHttps(url: string, signal: AbortSignal): Promise<Response> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    httpsOnly(current)
    const res = await env.fetch(current, { headers: { 'User-Agent': env.userAgent }, redirect: 'manual', signal })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString()
      continue
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      const followed = await env.fetch(current, { headers: { 'User-Agent': env.userAgent }, redirect: 'follow', signal })
      if (followed.url) httpsOnly(followed.url)
      return followed
    }
    if (res.url) httpsOnly(res.url)
    return res
  }
  throw new Error(t("Слишком много перенаправлений: {0}", url))
}

/**
 * Streams a URL into `dest` (via a `.partial` file): HTTPS on every redirect, a size limit, an idle
 * timeout, cancellation, the received size checked against Content-Length and the checksum when given.
 * Whatever goes wrong, the partial file is removed and `dest` is left untouched.
 */
export async function downloadFile(url: string, dest: string, opts: DownloadOptions = {}): Promise<void> {
  httpsOnly(url)
  const max = opts.maxBytes ?? DEFAULT_MAX_DOWNLOAD
  const idleMs = opts.idleTimeoutMs ?? 60_000
  const ctrl = new AbortController()
  let reason: Error | null = null
  const abort = (e: Error) => {
    if (!reason) reason = e
    ctrl.abort()
  }
  const onCancel = () => abort(new Error(t("Загрузка отменена")))
  if (opts.signal?.aborted) throw new Error(t("Загрузка отменена"))
  opts.signal?.addEventListener('abort', onCancel)
  let idle: NodeJS.Timeout | null = null
  const kick = () => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => abort(new Error(t("Сервер перестал отвечать при загрузке {0}", url))), idleMs)
  }
  const partial = `${dest}.partial`
  let out: ReturnType<typeof createWriteStream> | null = null
  try {
    kick()
    const res = await fetchHttps(url, ctrl.signal)
    if (!res.ok || !res.body) throw new Error(t("Не удалось скачать {0}: HTTP {1}", url, res.status))
    const declared = res.headers.get('content-length')
    const total = declared !== null && /^\d+$/.test(declared) ? Number(declared) : 0
    if (total > max) throw new Error(t("Файл слишком большой: {0} МБ (можно до {1} МБ) — {2}", Math.round(total / 1048576), Math.round(max / 1048576), url))
    if (total) await ensureSpace(dirname(dest), total, t("загрузка файла"))
    const hasher = opts.hash ? createHash(opts.hash.algorithm) : null
    out = createWriteStream(partial)
    const stream = out
    const writeFailed = new Promise<never>((_, reject) => stream.once('error', reject))
    writeFailed.catch(() => undefined)
    // some fetch implementations ignore the signal once the body is streaming: the loop stops on its own
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => reject(reason ?? new Error(t("Загрузка отменена")))
      if (ctrl.signal.aborted) stop()
      else ctrl.signal.addEventListener('abort', stop, { once: true })
    })
    aborted.catch(() => undefined)
    let received = 0
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), writeFailed, aborted]).catch(async (e) => {
        await reader.cancel().catch(() => undefined)
        throw e
      })
      if (done) break
      kick()
      received += value.byteLength
      if (received > max) throw new Error(t("Файл слишком большой: больше {0} МБ — {1}", Math.round(max / 1048576), url))
      hasher?.update(value)
      if (!stream.write(value)) await Promise.race([new Promise<void>((r) => stream.once('drain', () => r())), writeFailed, aborted])
      opts.onProgress?.(received, total)
    }
    await new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())))
    if (total && received !== total) throw new Error(t("Файл скачан не полностью: {0} из {1} байт — {2}", received, total, url))
    if (hasher && opts.hash) {
      const actual = hasher.digest('hex')
      if (actual.toLowerCase() !== opts.hash.expected.toLowerCase()) {
        throw new Error(t("Контрольная сумма не совпала для {0}", url))
      }
    }
    await rename(partial, dest)
  } catch (err) {
    // the stream must be fully closed before the file is removed: otherwise its pending open/close can
    // recreate or hold the .partial file after rm (seen on macOS)
    if (out && !out.closed) {
      const s = out
      await new Promise<void>((resolve) => {
        const done = setTimeout(resolve, 5000)
        s.once('close', () => {
          clearTimeout(done)
          resolve()
        })
        s.destroy()
      })
    }
    await rm(partial, { force: true }).catch(() => undefined)
    throw reason ?? err
  } finally {
    if (idle) clearTimeout(idle)
    opts.signal?.removeEventListener('abort', onCancel)
  }
}
