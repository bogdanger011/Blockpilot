// The journal of what BlockPilot did and who asked: the app itself, the 24/7 web panel, Telegram commands
// and system events (auto backups, crashes, recoveries, resource warnings). One JSON line per event.
// Arguments are never written as they are (they can hold passwords, tokens, file contents): only the
// operation, the server and a short detail, and every text passes through redactSecrets() first.
// Rotation: three files of at most 5 MB each, so the journal never grows past ~15 MB.
// A failure to write the journal is swallowed: it must never break the action itself.
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { AuditCategory, AuditEntry, AuditFilter, AuditResult } from '@shared/access'

export const AUDIT_MAX_BYTES = 5 * 1024 * 1024
export const AUDIT_FILES = 3

/** Hides what looks like a secret: bot tokens, key=value passwords, private keys, auth headers, long opaque strings. */
export function redactSecrets(s: string): string {
  return s
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(-----END [^-]+-----|$)/g, '[private key]')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[token]')
    .replace(/\b(authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\s,;]+(\s+[^\s,;]+)?/gi, '$1: [hidden]')
    .replace(/\bbearer\s+[^\s,;]+/gi, 'Bearer [hidden]')
    .replace(/\b([\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|passphrase)[\w.-]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1=[hidden]')
    .replace(/\b[A-Za-z0-9+/_=-]{40,}\b/g, '[hidden]')
}

const clip = (s: string | undefined, n: number) => (s === undefined ? undefined : redactSecrets(String(s)).slice(0, n))

/** Category of an action from its namespace. */
export function categoryOf(action: string): AuditCategory {
  const ns = action.split('.')[0]
  switch (ns) {
    case 'servers':
    case 'tools':
    case 'watchdog':
    case 'server':
      return 'server'
    case 'files':
      return 'files'
    case 'mods':
    case 'updates':
      return 'mods'
    case 'backups':
    case 'backup':
      return 'backups'
    case 'players':
    case 'admin':
      return 'players'
    case 'access':
    case 'auth':
    case 'security':
      return 'security'
    case 'telegram':
    case 'cloud':
    case 'network':
    case 'vps':
      return 'integrations'
    case 'app':
    case 'properties':
      return 'settings'
    case 'world':
      return 'world'
    default:
      return 'system'
  }
}

/** A short, safe detail for API calls that are worth more than their name (never raw arguments). */
export function auditDetail(ns: string, method: string, args: unknown[]): string | undefined {
  if (ns === 'access' && method === 'invite') return `role=${(args[0] as { role?: string } | undefined)?.role}`
  if (ns === 'access' && method === 'updateUser') {
    const p = (args[1] ?? {}) as Record<string, unknown>
    return `user=${String(args[0])} ${Object.keys(p).filter((k) => k !== 'displayName').map((k) => `${k}=${JSON.stringify(p[k])}`).join(' ')}`.slice(0, 200)
  }
  if (ns === 'access' && (method === 'removeUser' || method === 'endUserSessions' || method === 'revokeInvite' || method === 'endSession')) return `target=${String(args[0])}`
  if (ns === 'backups' && (method === 'restore' || method === 'remove' || method === 'areaRollback')) return `backup=${String(args[1])}`
  // only the command word: the rest can be a password (e.g. /login, /rcon)
  if (ns === 'servers' && method === 'sendCommand') return `command=${String(args[1] ?? '').replace(/^\//, '').split(/\s+/)[0].slice(0, 30)}`
  if (ns === 'servers' && method === 'update') return `fields=${Object.keys((args[1] ?? {}) as object).join(',')}`.slice(0, 200)
  if (ns === 'files' && ['write', 'mkdir', 'createFile', 'remove', 'rename'].includes(method)) return `path=${String(args[1] ?? '')}${method === 'rename' ? ` → ${String(args[2] ?? '')}` : ''}`.slice(0, 200)
  if (ns === 'mods' && typeof args[1] === 'string') return `mod=${args[1]}`.slice(0, 120)
  if (ns === 'players' && method === 'action') return `action=${(args[1] as { type?: string } | undefined)?.type} player=${(args[1] as { player?: string } | undefined)?.player ?? ''}`
  if (ns === 'players' && (method === 'rollback' || method === 'rollbackUndo')) return `player=${String(args[1])}`
  if (ns === 'app' && method === 'updateSettings') return `fields=${Object.keys((args[0] ?? {}) as object).join(',')}`.slice(0, 200)
  if (ns === 'properties' && method === 'save') return `fields=${Object.keys((args[1] ?? {}) as object).join(',')}`.slice(0, 200)
  return undefined
}

const resultOf = (e: AuditEntry): AuditResult => e.result ?? (e.ok ? 'ok' : 'failed')

export type AuditInput = Omit<AuditEntry, 'at' | 'id'> & { at?: number }

export class AuditLog {
  /** Resolves a server id to its current name (so the journal keeps names even after a rename). */
  nameOf: (id: string) => string | undefined = () => undefined

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly maxBytes = AUDIT_MAX_BYTES
  ) {}

  private files(): string[] {
    return [this.file, ...Array.from({ length: AUDIT_FILES - 1 }, (_, i) => `${this.file}.${i + 1}`)]
  }

  private rotate(): void {
    let size = 0
    try {
      size = statSync(this.file).size
    } catch {
      return
    }
    if (size < this.maxBytes) return
    const f = this.files()
    rmSync(f[f.length - 1], { force: true })
    for (let i = f.length - 2; i >= 0; i--) if (existsSync(f[i])) renameSync(f[i], f[i + 1])
  }

  add(e: AuditInput): void {
    try {
      const result: AuditResult = e.result ?? (e.ok ? 'ok' : 'failed')
      const entry: AuditEntry = {
        id: randomBytes(6).toString('hex'),
        at: e.at ?? this.now(),
        action: e.action.slice(0, 80),
        category: e.category ?? categoryOf(e.action),
        source: e.source ?? (e.ip ? 'web' : 'local'),
        ok: result !== 'failed',
        result,
        userId: e.userId,
        username: clip(e.username, 60),
        ip: e.ip,
        serverId: e.serverId,
        serverName: clip(e.serverName ?? (e.serverId ? this.nameOf(e.serverId) : undefined), 80),
        error: clip(e.error, 300),
        detail: clip(e.detail, 200)
      }
      for (const k of Object.keys(entry) as (keyof AuditEntry)[]) if (entry[k] === undefined) delete entry[k]
      this.rotate()
      appendFileSync(this.file, JSON.stringify(entry) + '\n', { mode: 0o600 })
    } catch {
      /* the journal must never break the action itself */
    }
  }

  private readAll(): AuditEntry[] {
    const out: AuditEntry[] = []
    for (const f of this.files()) {
      let text = ''
      try {
        text = readFileSync(f, 'utf8')
      } catch {
        continue
      }
      for (const l of text.split('\n').reverse()) {
        if (!l) continue
        try {
          out.push(JSON.parse(l) as AuditEntry)
        } catch {
          /* a torn line */
        }
      }
    }
    return out
  }

  private match(e: AuditEntry, f: AuditFilter): boolean {
    if (f.userId && e.userId !== f.userId) return false
    if (f.serverId && e.serverId !== f.serverId) return false
    if (f.category && (e.category ?? categoryOf(e.action)) !== f.category) return false
    if (f.result && resultOf(e) !== f.result) return false
    if (f.source && (e.source ?? (e.ip ? 'web' : 'local')) !== f.source) return false
    if (f.from && e.at < f.from) return false
    if (f.to && e.at > f.to) return false
    if (f.q) {
      const q = f.q.toLowerCase()
      if (![e.action, e.detail, e.error, e.serverName, e.username].some((x) => x && x.toLowerCase().includes(q))) return false
    }
    return true
  }

  /** Newest first. */
  list(limit = 200, filter: AuditFilter = {}): AuditEntry[] {
    const n = Math.min(5000, Math.max(1, limit))
    const out: AuditEntry[] = []
    for (const e of this.readAll()) {
      if (!this.match(e, filter)) continue
      out.push({ ...e, category: e.category ?? categoryOf(e.action), result: resultOf(e) })
      if (out.length >= n) break
    }
    return out
  }

  /** Removes entries older than `before`; returns how many were removed. */
  clear(before: number): number {
    const all = this.readAll()
    const keep = all.filter((e) => e.at >= before).reverse()
    try {
      for (const f of this.files()) rmSync(f, { force: true })
      if (keep.length) writeFileSync(this.file, keep.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 })
    } catch {
      return 0
    }
    return all.length - keep.length
  }

  /** The filtered journal as JSON or CSV text (oldest first, as people read a history). */
  export(format: 'json' | 'csv', filter: AuditFilter = {}): string {
    const rows = this.list(5000, filter).reverse()
    if (format === 'json') return JSON.stringify(rows, null, 2)
    const cols: (keyof AuditEntry)[] = ['at', 'id', 'source', 'category', 'result', 'action', 'serverName', 'serverId', 'username', 'ip', 'detail', 'error']
    const cell = (v: unknown) => {
      const s = v === undefined ? '' : String(v)
      // a leading = + - @ would make spreadsheet programs run it as a formula
      const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
      return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
    }
    return [cols.join(','), ...rows.map((r) => cols.map((c) => (c === 'at' ? cell(new Date(r.at).toISOString()) : cell(r[c]))).join(','))].join('\n')
  }
}
