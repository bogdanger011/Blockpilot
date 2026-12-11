// Plain-text log file in <userData>/logs/blockpilot.log (rotated at 5 MB) — attached to bug reports.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

export class Logger {
  readonly file: string
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'blockpilot.log')
  }

  write(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    try {
      if (existsSync(this.file) && statSync(this.file).size > 5 * 1024 * 1024) renameSync(this.file, `${this.file}.1`)
      appendFileSync(this.file, `${new Date().toISOString()} [${level}] ${message}\n`, 'utf8')
    } catch {
      /* logging must never crash the app */
    }
  }

  info(m: string): void {
    this.write('INFO', m)
  }
  warn(m: string): void {
    this.write('WARN', m)
  }
  error(m: string, err?: unknown): void {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : err !== undefined ? String(err) : ''
    this.write('ERROR', detail ? `${m}: ${detail}` : m)
  }

  tail(lines = 150): string {
    try {
      return readFileSync(this.file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n')
    } catch {
      return ''
    }
  }
}
