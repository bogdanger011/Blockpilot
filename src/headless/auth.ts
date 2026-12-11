// Login for the 24/7 web panel: one owner password (scrypt hash on disk), random session tokens
// (only their SHA-256 is stored), login rate limiting per IP and globally.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs'

interface AuthFile {
  /** scrypt$N$r$p$salt$hash (base64) */
  password: string
  sessions: { hash: string; created: number; lastSeen: number; ip: string; agent: string }[]
}

const SESSION_TTL = 30 * 86400_000
const N = 16384

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password.normalize('NFKC'), salt, 32, { N, r: 8, p: 1 })
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored)
  if (!m) return false
  const expected = Buffer.from(m[5], 'base64')
  const actual = scryptSync(password.normalize('NFKC'), Buffer.from(m[4], 'base64'), expected.length, { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Readable but strong: 4 groups of 5 letters/digits without look-alikes (~100 bits). */
export function generatePassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = randomBytes(20)
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length])
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-')
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export class Auth {
  private data: AuthFile
  private failures = new Map<string, number[]>()
  private globalFailures: number[] = []
  private mtime = 0

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.data = { password: '', sessions: [] }
    this.reload()
  }

  /** `--reset-password` in another process rewrites the file: pick it up (and drop its sessions). */
  private reload(): void {
    if (!existsSync(this.file)) return
    const m = statSync(this.file).mtimeMs
    if (m === this.mtime) return
    this.data = JSON.parse(readFileSync(this.file, 'utf8')) as AuthFile
    this.data.sessions ??= []
    this.mtime = m
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    this.mtime = statSync(this.file).mtimeMs
    try {
      chmodSync(this.file, 0o600)
    } catch {
      /* Windows */
    }
  }

  get hasPassword(): boolean {
    this.reload()
    return !!this.data.password
  }

  /** Sets a new password and logs every browser out. */
  setPassword(password: string): void {
    if (password.length < 10) throw new Error('Password must be at least 10 characters')
    this.data = { password: hashPassword(password), sessions: [] }
    this.save()
  }

  /** null = allowed; otherwise seconds to wait. 5 tries per IP per 5 minutes, 30 per minute for everyone. */
  retryAfter(ip: string): number | null {
    const t = this.now()
    const mine = (this.failures.get(ip) ?? []).filter((x) => t - x < 5 * 60_000)
    this.failures.set(ip, mine)
    this.globalFailures = this.globalFailures.filter((x) => t - x < 60_000)
    if (mine.length >= 5) return Math.ceil((mine[0] + 5 * 60_000 - t) / 1000)
    if (this.globalFailures.length >= 30) return Math.ceil((this.globalFailures[0] + 60_000 - t) / 1000)
    return null
  }

  /** Returns a session token on success. */
  login(password: string, ip: string, agent: string): { token?: string; retryAfter?: number } {
    this.reload()
    const wait = this.retryAfter(ip)
    if (wait !== null) return { retryAfter: wait }
    if (!this.data.password || typeof password !== 'string' || password.length > 200 || !verifyPassword(password, this.data.password)) {
      const t = this.now()
      this.failures.set(ip, [...(this.failures.get(ip) ?? []), t])
      this.globalFailures.push(t)
      return {}
    }
    this.failures.delete(ip)
    const token = randomBytes(32).toString('base64url')
    const t = this.now()
    this.data.sessions = [...this.data.sessions.filter((s) => t - s.lastSeen < SESSION_TTL), { hash: sha(token), created: t, lastSeen: t, ip, agent: agent.slice(0, 120) }].slice(-20)
    this.save()
    return { token }
  }

  check(token: string | undefined): boolean {
    if (!token || token.length > 100) return false
    this.reload()
    const h = sha(token)
    const s = this.data.sessions.find((x) => x.hash === h)
    if (!s) return false
    const t = this.now()
    if (t - s.lastSeen > SESSION_TTL) return false
    if (t - s.lastSeen > 3600_000) {
      s.lastSeen = t
      this.save()
    }
    return true
  }

  logout(token: string | undefined): void {
    if (!token) return
    const h = sha(token)
    this.data.sessions = this.data.sessions.filter((s) => s.hash !== h)
    this.save()
  }
}
