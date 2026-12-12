// Journal of user actions in the 24/7 panel: who, when, what, on which server, with what result.
// One JSON line per action in a local file, rotated at 5 MB. Arguments are never written (they can hold
// passwords, tokens, file contents): only the operation name, the server and a short safe detail.
import { appendFileSync, readFileSync, renameSync, statSync } from 'node:fs'
import type { AuditEntry } from '@shared/access'

const MAX_BYTES = 5 * 1024 * 1024

export class AuditLog {
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {}

  add(e: Omit<AuditEntry, 'at'>): void {
    const entry: AuditEntry = { at: this.now(), ...e, error: e.error?.slice(0, 300), detail: e.detail?.slice(0, 200) }
    try {
      const size = (() => {
        try {
          return statSync(this.file).size
        } catch {
          return 0
        }
      })()
      if (size > MAX_BYTES) renameSync(this.file, this.file + '.1')
      appendFileSync(this.file, JSON.stringify(entry) + '\n', { mode: 0o600 })
    } catch {
      /* the journal must never break the action itself */
    }
  }

  /** Newest first. */
  list(limit = 200, filter: { userId?: string; serverId?: string } = {}): AuditEntry[] {
    const lines: string[] = []
    for (const f of [this.file, this.file + '.1']) {
      let text = ''
      try {
        text = readFileSync(f, 'utf8')
      } catch {
        continue // no journal (yet)
      }
      lines.push(...text.split('\n').filter(Boolean).reverse())
      if (lines.length > 20_000) break
    }
    const out: AuditEntry[] = []
    for (const l of lines) {
      try {
        const e = JSON.parse(l) as AuditEntry
        if (filter.userId && e.userId !== filter.userId) continue
        if (filter.serverId && e.serverId !== filter.serverId) continue
        out.push(e)
        if (out.length >= Math.min(1000, Math.max(1, limit))) break
      } catch {
        /* a torn line */
      }
    }
    return out
  }
}
