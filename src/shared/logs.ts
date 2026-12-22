import type { LogLine } from './types'

/**
 * Adds a batch of console lines. Lines wait a moment before they are sent, so the history that was loaded in between
 * already has them: those are skipped. The time is compared too, because ids start again after a program restart.
 */
export function appendLogs(prev: LogLine[], lines: LogLine[]): LogLine[] {
  const known = new Set(prev.slice(-1000).map((l) => `${l.id}:${l.time}`))
  return prev.concat(lines.filter((l) => !known.has(`${l.id}:${l.time}`)))
}
