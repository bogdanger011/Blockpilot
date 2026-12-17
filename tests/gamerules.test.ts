// Game rule replies from old and 26.x servers, and the auto backup schedule after an interval change.
import { describe, expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseGameruleValue } from '../src/main/CraftCore'
import { BackupManager } from '../src/main/core/BackupManager'

describe('game rule replies', () => {
  it('reads 1.21.10 and 26.x formats, numbers included', () => {
    expect(parseGameruleValue('Gamerule keepInventory is currently set to: false')).toBe('false')
    expect(parseGameruleValue('Game rule keep_inventory is currently set to true')).toBe('true')
    expect(parseGameruleValue('Game rule fire_spread_radius_around_player is currently set to 128')).toBe('128')
    expect(parseGameruleValue('Game rule spawn_phantoms is now set to false')).toBe('false')
    expect(parseGameruleValue('Incorrect argument for command\ngamerule keepInventory<--[HERE]')).toBeNull()
  })
})

describe('auto backup schedule', () => {
  afterEach(() => vi.useRealTimers())
  it('changing the interval keeps the time already waited', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000_000)
    const bm = new BackupManager(() => join(mkdtempSync(join(tmpdir(), 'bp-sched-')), 'b'))
    const settings = { autoEnabled: true, intervalMinutes: 15, maxAutoBackups: 5, onlyWhenRunning: false, scope: 'worlds' as const }
    bm.register({ id: 's', dir: '.', name: 'S', version: '1', settings, isRunning: () => false, isOnline: () => false, command: async () => true, saveAll: async () => true, log: () => undefined })
    vi.setSystemTime(1_000_000_000 + 5 * 60_000) // 5 minutes waited
    settings.intervalMinutes = 10
    bm.reschedule('s')
    const next = (bm as unknown as { nextAutoAt: Map<string, number> }).nextAutoAt.get('s')!
    expect(next - Date.now()).toBe(5 * 60_000) // 10 - 5, not a fresh 10
    settings.intervalMinutes = 3 // already overdue: soon, not in the past
    bm.reschedule('s')
    expect((bm as unknown as { nextAutoAt: Map<string, number> }).nextAutoAt.get('s')! - Date.now()).toBe(30_000)
    bm.dispose()
  })
})
