// Minimal HTTP toolkit: router, JSON bodies with a size cap, per-IP rate limiting, security headers.
import type { IncomingMessage, ServerResponse } from 'node:http'

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

export interface Ctx {
  req: IncomingMessage
  res: ServerResponse
  url: URL
  params: Record<string, string>
  ip: string
  body: string
}

type Handler = (ctx: Ctx) => Promise<void> | void

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store'
}

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return
  const isText = typeof body === 'string'
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', ...headers })
  res.end(isText ? body : JSON.stringify(body))
}

export function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    let tooLarge = false
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      if (tooLarge) return
      size += c.length
      if (size > limit) {
        tooLarge = true
        chunks.length = 0
        reject(new HttpError(413, 'request too large'))
        return // keep draining so the client receives the 413 instead of a reset
      }
      chunks.push(c)
    })
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', reject)
  })
}

export function parseJson<T = Record<string, unknown>>(body: string): T {
  try {
    const v = JSON.parse(body || '{}')
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error()
    return v as T
  } catch {
    throw new HttpError(400, 'invalid JSON')
  }
}

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()
    if (fwd) return fwd
  }
  return req.socket.remoteAddress ?? 'unknown'
}

/** Token bucket per key. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>()
  constructor(
    private capacity: number,
    private refillPerMinute: number
  ) {}

  take(key: string, cost = 1): boolean {
    const now = Date.now()
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: now }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.at) / 60_000) * this.refillPerMinute)
    b.at = now
    if (this.buckets.size > 50_000) this.buckets.clear() // memory guard
    if (b.tokens < cost) {
      this.buckets.set(key, b)
      return false
    }
    b.tokens -= cost
    this.buckets.set(key, b)
    return true
  }
}

export class Router {
  private routes: { method: string; parts: string[]; handler: Handler }[] = []

  add(method: string, path: string, handler: Handler): this {
    this.routes.push({ method, parts: path.split('/').filter(Boolean), handler })
    return this
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    const segs = pathname.split('/').filter(Boolean)
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== segs.length) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < segs.length; i++) {
        if (r.parts[i].startsWith(':')) params[r.parts[i].slice(1)] = decodeURIComponent(segs[i])
        else if (r.parts[i] !== segs[i]) {
          ok = false
          break
        }
      }
      if (ok) return { handler: r.handler, params }
    }
    return null
  }
}
