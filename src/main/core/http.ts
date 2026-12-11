import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { env } from './env'
import { t } from '@shared/i18n'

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
}

/** Streams a URL into `dest` (via a `.partial` file), verifying the checksum when given. */
export async function downloadFile(url: string, dest: string, opts: DownloadOptions = {}): Promise<void> {
  // executables, jars and archives are only ever fetched over TLS
  if (!/^https:\/\//i.test(url)) throw new Error(t("Загрузка разрешена только по HTTPS: {0}", url))
  const res = await env.fetch(url, { headers: { 'User-Agent': env.userAgent } })
  if (!res.ok || !res.body) throw new Error(t("Не удалось скачать {0}: HTTP {1}", url, res.status))
  const total = Number(res.headers.get('content-length') ?? 0)
  const partial = `${dest}.partial`
  const hasher = opts.hash ? createHash(opts.hash.algorithm) : null
  const out = createWriteStream(partial)
  let received = 0
  try {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      hasher?.update(value)
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      opts.onProgress?.(received, total)
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
    if (hasher && opts.hash) {
      const actual = hasher.digest('hex')
      if (actual.toLowerCase() !== opts.hash.expected.toLowerCase()) {
        throw new Error(t("Контрольная сумма не совпала для {0}", url))
      }
    }
    await rename(partial, dest)
  } catch (err) {
    out.destroy()
    await rm(partial, { force: true })
    throw err
  }
}
