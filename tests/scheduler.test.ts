import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, Scheduler, dueActions, isValidTime } from '../src/main/core/Scheduler'

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 10, h, m, s)

describe('scheduler', () => {
  const sched = { ...DEFAULT_SCHEDULE, restartEnabled: true, restartTime: '05:00', commands: [{ time: '12:30', command: '/say hello' }] }
  it('validates times', () => {
    expect(isValidTime('05:00')).toBe(true)
    expect(isValidTime('24:00')).toBe(false)
    expect(isValidTime('5:7')).toBe(false)
  })
  it('warns 10/5/1 min and 10 s before the restart, then restarts', () => {
    expect(dueActions(sched, at(4, 50, 3), 15).map((a) => a.kind)).toEqual(['warn'])
    expect(dueActions(sched, at(4, 59, 51), 15)).toMatchObject([{ kind: 'warn', secondsLeft: 10 }])
    expect(dueActions(sched, at(5, 0, 5), 15)).toMatchObject([{ kind: 'restart' }])
    expect(dueActions(sched, at(5, 1, 0), 15)).toEqual([])
    expect(dueActions({ ...sched, warnPlayers: false }, at(4, 50, 3), 15)).toEqual([])
  })
  it('handles midnight and daily commands', () => {
    const night = { ...sched, restartTime: '00:00' }
    expect(dueActions(night, at(23, 59, 52), 15)).toMatchObject([{ kind: 'warn', secondsLeft: 10 }])
    expect(dueActions(night, at(0, 0, 4), 15)).toMatchObject([{ kind: 'restart' }])
    expect(dueActions(sched, at(12, 30, 1), 15)).toMatchObject([{ kind: 'command', command: 'say hello' }])
  })
  it('fires each action once per day and only for running servers', async () => {
    const calls: string[] = []
    let running = true
    const s = new Scheduler({
      servers: () => [{ id: 'a', schedule: sched, running }],
      say: async (_id, t) => void calls.push(`say:${t.slice(0, 20)}`),
      command: async (_id, c) => void calls.push(`cmd:${c}`),
      backup: async () => void calls.push('backup'),
      restart: async () => void calls.push('restart'),
      log: () => {}
    })
    await s.tick(at(5, 0, 1))
    await s.tick(at(5, 0, 6))
    expect(calls).toEqual(['backup', 'restart'])
    running = false
    await s.tick(at(12, 30, 1))
    expect(calls).toHaveLength(2)
  })
})
