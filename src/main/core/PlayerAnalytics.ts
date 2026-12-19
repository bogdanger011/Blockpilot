// Player analytics from the session log (<players>/<server>.sessions.jsonl, one line per finished visit):
// online by hour of day and by day, the peak, who came back on another day, the top by play time.
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PlayerAnalytics } from '@shared/types'

export interface SessionLine {
  /** player name */
  n: string
  /** login, ms */
  a: number
  /** leave, ms */
  b: number
}

const KEEP_DAYS = 180
const MAX_BYTES = 8 * 1024 * 1024
const DAY = 86_400_000
const HOUR = 3_600_000

export const sessionsFile = (historyFile: string) => historyFile.replace(/\.json$/i, '') + '.sessions.jsonl'

export async function appendSession(file: string, line: string): Promise<void> {
  try {
    await mkdir(dirname(file), { recursive: true })
    // the size of the file we appended to, from the same open handle
    const fh = await open(file, 'a')
    let size = 0
    try {
      await fh.appendFile(line, 'utf8')
      size = (await fh.stat()).size
    } finally {
      await fh.close()
    }
    // a long-lived server: drop what is older than half a year once the file grows
    if (size > MAX_BYTES) {
      const keep = (await readSessions(file)).filter((s) => s.b > Date.now() - KEEP_DAYS * DAY)
      await writeFile(file, keep.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8')
    }
  } catch {
    /* analytics must never break the server */
  }
}

export async function readSessions(file: string): Promise<SessionLine[]> {
  const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
  const out: SessionLine[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    try {
      const s = JSON.parse(raw) as SessionLine
      if (typeof s.n === 'string' && Number.isFinite(s.a) && Number.isFinite(s.b) && s.b >= s.a) out.push(s)
    } catch {
      /* a half-written line */
    }
  }
  return out
}

/** Local calendar day key of a time (the user's clock decides what "a day" is). */
const dayKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Stats over the last `days` days. `current` are visits still going on (login time per player), so a player
 * online right now counts.
 */
export function analyze(all: SessionLine[], days: number, now = Date.now(), current: { n: string; a: number }[] = []): PlayerAnalytics {
  const from = now - days * DAY
  const sessions = [...all, ...current.map((c) => ({ n: c.n, a: c.a, b: now }))].filter((s) => s.b > from).map((s) => ({ ...s, a: Math.max(s.a, from) }))

  // online by hour of the day: average players in that hour across the days
  const hourMs = new Array<number>(24).fill(0)
  // by day: unique players and hours played
  const dayList: string[] = []
  for (let i = days - 1; i >= 0; i--) dayList.push(dayKey(now - i * DAY))
  const perDay = new Map(dayList.map((d) => [d, { players: new Set<string>(), ms: 0 }]))
  for (const s of sessions) {
    for (let t = s.a; t < s.b; ) {
      const d = new Date(t)
      const hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime()
      const end = Math.min(hourEnd, s.b)
      hourMs[d.getHours()] += end - t
      const day = perDay.get(dayKey(t))
      if (day) {
        day.players.add(s.n.toLowerCase())
        day.ms += end - t
      }
      t = end
    }
  }
  const byHour = hourMs.map((ms, hour) => ({ hour, avg: Math.round((ms / HOUR / days) * 100) / 100 }))
  const byDay = dayList.map((d) => ({ day: d, players: perDay.get(d)!.players.size, hours: Math.round((perDay.get(d)!.ms / HOUR) * 10) / 10 }))

  // the peak: most players at once (sweep over logins and leaves)
  const edges = sessions.flatMap((s) => [
    { t: s.a, d: 1 },
    { t: s.b, d: -1 }
  ])
  edges.sort((x, y) => x.t - y.t || x.d - y.d)
  let cur = 0
  let peak = { players: 0, at: 0 }
  for (const e of edges) {
    cur += e.d
    if (cur > peak.players) peak = { players: cur, at: e.t }
  }

  // came back: of the players whose first visit (ever) is in the window, how many played on a later day
  const firstEver = new Map<string, number>()
  for (const s of [...all, ...current.map((c) => ({ n: c.n, a: c.a, b: now }))]) {
    const k = s.n.toLowerCase()
    firstEver.set(k, Math.min(firstEver.get(k) ?? Infinity, s.a))
  }
  const daysOf = new Map<string, Set<string>>()
  for (const s of sessions) {
    const k = s.n.toLowerCase()
    if (!daysOf.has(k)) daysOf.set(k, new Set())
    daysOf.get(k)!.add(dayKey(s.a))
  }
  let newPlayers = 0
  let returned = 0
  for (const [k, first] of firstEver) {
    if (first < from) continue
    newPlayers++
    if ([...(daysOf.get(k) ?? [])].some((d) => d > dayKey(first))) returned++
  }

  // top by time played in the window
  const total = new Map<string, { name: string; ms: number; visits: number }>()
  for (const s of sessions) {
    const k = s.n.toLowerCase()
    const e = total.get(k) ?? { name: s.n, ms: 0, visits: 0 }
    e.ms += s.b - s.a
    e.visits++
    e.name = s.n
    total.set(k, e)
  }
  const top = [...total.values()]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 10)
    .map((e) => ({ name: e.name, hours: Math.round((e.ms / HOUR) * 10) / 10, visits: e.visits }))

  return {
    days,
    byHour,
    byDay,
    peak: peak.players ? peak : undefined,
    uniquePlayers: total.size,
    newPlayers,
    returned,
    top,
    since: all.length ? Math.min(...all.map((s) => s.a)) : undefined
  }
}
