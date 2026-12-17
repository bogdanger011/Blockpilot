// Minecraft 26.x moved player files and dimensions inside the world folder; old worlds keep the old layout.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dimensionDir, dimensionResetDir, findPlayerFile, newPlayerFile, statsDir } from '../src/main/core/worldLayout'
import { PlayerRollback } from '../src/main/core/PlayerRollback'
import { writeNbtTree, type CompoundTag, type Tag } from '../src/main/core/NbtTree'
import { parseNbt } from '../src/main/core/NbtReader'
import { createZip } from '../src/main/core/safeZip'
import { emptyRegion, writeRegion } from '../src/main/core/RegionFile'
import { AreaRollback } from '../src/main/core/AreaRollback'
import type { BackupInfo } from '../src/shared/types'

const tmp = mkdtempSync(join(tmpdir(), 'bp-layout-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
const UUID = 'd300ce72-b366-405d-9ba3-ffb7040c1357'

const mk = (...p: string[]) => mkdirSync(join(...p), { recursive: true })

describe('world layout', () => {
  it('26.x: players/data, players/stats, dimensions/minecraft/*', () => {
    const w = join(tmp, 'new', 'world')
    mk(w, 'players', 'data')
    mk(w, 'players', 'stats')
    mk(w, 'dimensions', 'minecraft', 'overworld', 'region')
    mk(w, 'dimensions', 'minecraft', 'the_nether', 'data')
    writeFileSync(join(w, 'players', 'data', `${UUID}.dat`), 'x')
    expect(findPlayerFile(w, UUID)).toBe(join(w, 'players', 'data', `${UUID}.dat`))
    expect(newPlayerFile(w, 'other')).toBe(join(w, 'players', 'data', 'other.dat'))
    expect(statsDir(w)).toBe(join(w, 'players', 'stats'))
    expect(dimensionDir(w, 'overworld')).toBe(join(w, 'dimensions', 'minecraft', 'overworld'))
    expect(dimensionDir(w, 'nether')).toBe(join(w, 'dimensions', 'minecraft', 'the_nether'))
    expect(dimensionDir(w, 'end')).toBeNull()
    expect(dimensionResetDir(w, 'end')).toBe(join(w, 'dimensions', 'minecraft', 'the_end'))
  })

  it('old vanilla and Bukkit worlds keep working', () => {
    const w = join(tmp, 'old', 'world')
    mk(w, 'playerdata')
    mk(w, 'region')
    mk(w, 'DIM1', 'region')
    mk(`${w}_nether`, 'DIM-1', 'region')
    writeFileSync(join(w, 'playerdata', `${UUID}.dat`), 'x')
    expect(findPlayerFile(w, UUID)).toBe(join(w, 'playerdata', `${UUID}.dat`))
    expect(newPlayerFile(w, 'other')).toBe(join(w, 'playerdata', 'other.dat'))
    expect(statsDir(w)).toBe(join(w, 'stats'))
    expect(dimensionDir(w, 'overworld')).toBe(w)
    expect(dimensionDir(w, 'nether')).toBe(join(`${w}_nether`, 'DIM-1'))
    expect(dimensionDir(w, 'end')).toBe(join(w, 'DIM1'))
    expect(dimensionResetDir(w, 'nether')).toBe(`${w}_nether`)
    expect(dimensionResetDir(w, 'end')).toBe(join(w, 'DIM1'))
  })
})

describe('rollbacks on a 26.x world', () => {
  const S = (value: string): Tag => ({ type: 8, value })
  const I = (value: number): Tag => ({ type: 3, value })
  const C = (o: Record<string, Tag>): CompoundTag => ({ type: 10, value: new Map(Object.entries(o)) })
  const player = (item: string, n: number) => writeNbtTree(C({ DataVersion: I(5136), Inventory: { type: 9, itemType: 10, value: [C({ Slot: { type: 1, value: 0 }, id: S(item), count: I(n) })] } }))
  const serverDir = join(tmp, 'srv26')
  const world = join(serverDir, 'world')

  it('player rollback reads the backup and writes the file in players/data', async () => {
    mk(world, 'players', 'data')
    const file = join(world, 'players', 'data', `${UUID}.dat`)
    writeFileSync(file, player('minecraft:dirt', 1))
    const staged = join(tmp, 'p26.dat')
    writeFileSync(staged, player('minecraft:mace', 1))
    const zipPath = join(tmp, 'p26.zip')
    await createZip(zipPath, [{ abs: staged, name: `world/players/data/${UUID}.dat`, size: statSync(staged).size, mtime: new Date() }])
    const backup: BackupInfo = { id: 'auto/p26.zip', type: 'auto', fileName: 'p26.zip', filePath: zipPath, createdAt: 1, size: 1, scope: 'worlds', worlds: ['world'] }
    const r = new PlayerRollback({
      serverDir,
      levelDir: async () => world,
      backups: async () => [backup],
      undoDir: join(tmp, 'undo26'),
      uuidCandidates: async () => [UUID],
      isRunning: () => false,
      isOnline: () => false,
      saveAll: async () => undefined,
      kick: async () => true,
      log: () => undefined
    })
    const p = await r.preview('Steve', backup.id)
    expect(p.missing).toEqual([{ id: 'minecraft:mace', count: 1 }])
    await r.apply('Steve', backup.id, ['inventory'])
    expect(((parseNbt(readFileSync(file)).Inventory as { id: string }[])[0]).id).toBe('minecraft:mace')
  })

  it('area rollback finds region files under dimensions/minecraft/overworld', async () => {
    const regionDir = join(world, 'dimensions', 'minecraft', 'overworld', 'region')
    mk(regionDir)
    const now = emptyRegion()
    now.chunks[0] = Buffer.from([0, 0, 0, 2, 2, 7])
    writeFileSync(join(regionDir, 'r.0.0.mca'), writeRegion(now))
    const old = emptyRegion()
    old.chunks[0] = Buffer.from([0, 0, 0, 2, 2, 9])
    const staged = join(tmp, 'r26.mca')
    writeFileSync(staged, writeRegion(old))
    const zipPath = join(tmp, 'a26.zip')
    await createZip(zipPath, [{ abs: staged, name: 'world/dimensions/minecraft/overworld/region/r.0.0.mca', size: statSync(staged).size, mtime: new Date() }])
    const backup: BackupInfo = { id: 'auto/a26.zip', type: 'auto', fileName: 'a26.zip', filePath: zipPath, createdAt: 1, size: 1, scope: 'worlds', worlds: ['world'] }
    const a = new AreaRollback({ serverDir, levelDir: async () => world, backups: async () => [backup], undoDir: join(tmp, 'aundo26'), isRunning: () => false, log: () => undefined })
    const area = { dimension: 'overworld' as const, x1: 0, z1: 0, x2: 15, z2: 15 }
    expect(await a.preview(backup.id, area)).toMatchObject({ chunks: 1, changed: 1 })
    await a.apply(backup.id, area)
    expect(readFileSync(join(regionDir, 'r.0.0.mca'))[8192 + 5]).toBe(9)
  })
})
