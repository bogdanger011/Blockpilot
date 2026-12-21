// Player analytics from the session log: hours of the day, days, peak, who came back, top, the log file itself.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyze, appendSession, readSessions, sessionsFile, setSessionLogLimit } from '../src/main/core/PlayerAnalytics'

const H = 3_600_000
// local times, so "hour of the day" and "a day" are what the user sees
const at = (day: number, hour: number, min = 0) => new Date(2026, 11, day, hour, min).getTime()
const now = at(18, 23, 59)

describe('player analytics', () => {
  const log = [
    // Steve: three evenings, the first one 2 h
    { n: 'Steve', a: at(16, 19), b: at(16, 21) },
    { n: 'Steve', a: at(17, 20), b: at(17, 21) },
    { n: 'Steve', a: at(18, 20), b: at(18, 20, 30) },
    // Alex: once, overlapping Steve at 20:00 on the 16th
    { n: 'Alex', a: at(16, 20), b: at(16, 22) },
    // Old: only long before the window
    { n: 'Old', a: at(1, 12), b: at(1, 13) }
  ]

  it('counts players, the peak and play time in the window', () => {
    const r = analyze(log, 7, now)
    expect(r.uniquePlayers).toBe(2)
    expect(r.peak).toEqual({ players: 2, at: at(16, 20) })
    expect(r.top).toEqual([
      { name: 'Steve', hours: 3.5, visits: 3 },
      { name: 'Alex', hours: 2, visits: 1 }
    ])
    expect(r.since).toBe(at(1, 12))
  })

  it('spreads time over the hours of the day', () => {
    const r = analyze(log, 7, now)
    // 20:00–21:00: Steve on the 16th and 17th, Steve 30 min on the 18th, Alex on the 16th = 3.5 h over 7 days
    expect(r.byHour[20].avg).toBeCloseTo(3.5 / 7, 2)
    expect(r.byHour[19].avg).toBeCloseTo(1 / 7, 2)
    expect(r.byHour[3].avg).toBe(0)
  })

  it('splits by calendar day', () => {
    const r = analyze(log, 7, now)
    expect(r.byDay).toHaveLength(7)
    expect(r.byDay.at(-1)).toEqual({ day: '2026-12-18', players: 1, hours: 0.5 })
    expect(r.byDay.find((d) => d.day === '2026-12-16')).toEqual({ day: '2026-12-16', players: 2, hours: 4 })
  })

  it('counts who came back on another day among the new players', () => {
    const r = analyze(log, 7, now)
    expect(r.newPlayers).toBe(2)
    expect(r.returned).toBe(1) // Steve yes, Alex no; Old is not new
  })

  it('counts a visit going on right now', () => {
    const r = analyze(log, 7, now, [{ n: 'Alex', a: now - H }])
    expect(r.returned).toBe(2)
    expect(r.top.find((p) => p.name === 'Alex')?.visits).toBe(2)
  })

  it('keeps a log file and skips broken lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sess-'))
    const file = sessionsFile(join(dir, 'srv.json'))
    expect(file.endsWith('srv.sessions.jsonl')).toBe(true)
    await appendSession(file, JSON.stringify({ n: 'A', a: 1, b: 2 }) + '\n')
    writeFileSync(file, `${JSON.stringify({ n: 'A', a: 1, b: 2 })}\n{"n":"B","a":5\nnot json\n${JSON.stringify({ n: 'C', a: 9, b: 3 })}\n`)
    expect(await readSessions(file)).toEqual([{ n: 'A', a: 1, b: 2 }])
  })

  it('keeps every visit when the server stops and everyone leaves at once', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sess-')), 'x.sessions.jsonl')
    await Promise.all(Array.from({ length: 20 }, (_, i) => appendSession(file, JSON.stringify({ n: `p${i}`, a: 1, b: 2 }) + '\n')))
    expect((await readSessions(file)).map((s) => s.n)).toEqual(Array.from({ length: 20 }, (_, i) => `p${i}`))
  })

  it('trims visits older than half a year once the log grows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sess-'))
    const file = join(dir, 'x.sessions.jsonl')
    const old = { n: 'Old', a: Date.now() - 400 * 86_400_000, b: Date.now() - 399 * 86_400_000 }
    writeFileSync(file, `${JSON.stringify(old)}\n`.repeat(50))
    setSessionLogLimit(1000)
    try {
      await appendSession(file, JSON.stringify({ n: 'New', a: Date.now() - 1000, b: Date.now() }) + '\n')
    } finally {
      setSessionLogLimit(8 * 1024 * 1024)
    }
    expect((await readSessions(file)).map((s) => s.n)).toEqual(['New'])
  })
})
