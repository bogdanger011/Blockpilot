// Player rollback: lossless NBT round trip, splicing parts, preview/apply/undo against a real backup zip.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readNbtTree, writeNbtTree, type CompoundTag, type Tag } from '../src/main/core/NbtTree'
import { parseNbt } from '../src/main/core/NbtReader'
import { missingItems, PlayerRollback, spliceParts, stateFromNbt, type RollbackDeps } from '../src/main/core/PlayerRollback'
import { createZip } from '../src/main/core/safeZip'
import { CloudClient } from '../src/main/core/CloudClient'
import type { BackupInfo } from '../src/shared/types'

const tmp = mkdtempSync(join(tmpdir(), 'bp-rollback-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const S = (value: string): Tag => ({ type: 8, value })
const I = (value: number): Tag => ({ type: 3, value })
const B = (value: number): Tag => ({ type: 1, value })
const F = (value: number): Tag => ({ type: 5, value })
const D = (value: number): Tag => ({ type: 6, value })
const L = (itemType: number, value: Tag[]): Tag => ({ type: 9, itemType, value })
const C = (o: Record<string, Tag>): CompoundTag => ({ type: 10, value: new Map(Object.entries(o)) })
const item = (slot: number, id: string, count: number) => C({ Slot: B(slot), id: S(id), count: I(count) })

const UUID = '069a79f4-44e9-4726-a5be-fca90e38aaf5'

function player(o: { items: CompoundTag[]; ender?: CompoundTag[]; xp: number; pos: [number, number, number]; dim?: string; dv?: number; health?: number }): Buffer {
  return writeNbtTree(
    C({
      DataVersion: I(o.dv ?? 3955),
      Health: F(o.health ?? 20),
      Inventory: L(10, o.items),
      EnderItems: L(10, o.ender ?? []),
      XpLevel: I(o.xp),
      XpP: F(0.25),
      XpTotal: I(o.xp * 10),
      Pos: L(6, o.pos.map(D)),
      Rotation: L(5, [F(90), F(0)]),
      Dimension: S(o.dim ?? 'minecraft:overworld'),
      UUID: { type: 11, value: Int32Array.from([1, 2, 3, 4]) },
      Seed: { type: 4, value: -42n },
      Blob: { type: 7, value: Int8Array.from([-1, 0, 127]) },
      Longs: { type: 12, value: BigInt64Array.from([1n, -2n]) },
      Empty: L(0, [])
    })
  )
}

const THEN = () =>
  player({
    items: [item(0, 'minecraft:netherite_sword', 1), item(1, 'minecraft:diamond', 64), item(102, 'minecraft:netherite_chestplate', 1)],
    ender: [item(0, 'minecraft:shulker_box', 1)],
    xp: 30,
    pos: [100.5, 64, -20.5]
  })
const NOW = (dv?: number) => player({ items: [item(0, 'minecraft:dirt', 3)], xp: 0, pos: [0.5, 70, 0.5], dim: 'minecraft:the_nether', health: 7, dv })

describe('NbtTree', () => {
  it('reads and writes back every tag type without changing a byte of the payload', () => {
    const a = THEN()
    const tree = readNbtTree(a)
    const b = writeNbtTree(tree.root, tree.name)
    expect(readNbtTree(b)).toEqual(tree)
    expect(writeNbtTree(readNbtTree(b).root)).toEqual(b)
    // the regular reader understands what we write
    const root = parseNbt(b)
    expect(root.Seed).toBe(-42n)
    expect(Array.from(root.Blob as Int8Array)).toEqual([-1, 0, 127])
    expect(root.Empty).toEqual([])
  })

  it('rejects broken files instead of writing garbage', () => {
    expect(() => readNbtTree(Buffer.from([10, 0, 0, 9, 0, 1, 'x'.charCodeAt(0), 3, 0x7f, 0xff, 0xff, 0xff]))).toThrow()
  })
})

describe('splice and diff', () => {
  it('takes only the chosen parts, keeps everything else, drops parts the backup did not have', () => {
    const cur = readNbtTree(NOW()).root
    const old = readNbtTree(THEN()).root
    old.value.delete('EnderItems')
    const out = spliceParts(cur, old, ['inventory', 'ender'])
    expect(out.value.get('Inventory')).toEqual(old.value.get('Inventory'))
    expect(out.value.has('EnderItems')).toBe(false)
    expect(out.value.get('XpLevel')).toEqual(cur.value.get('XpLevel'))
    expect(out.value.get('Health')).toEqual(cur.value.get('Health'))
    expect(out.value.get('Pos')).toEqual(cur.value.get('Pos'))
    expect(cur.value.has('EnderItems')).toBe(true) // the input tree is not modified
  })

  it('lists what was lost, biggest loss first', () => {
    const then = stateFromNbt(parseNbt(THEN()), 'Steve')
    const now = stateFromNbt(parseNbt(NOW()), 'Steve')
    expect(then).toMatchObject({ xpLevel: 30, pos: { x: 100, y: 64, z: -21, dimension: 'minecraft:overworld' } })
    expect(missingItems(then.items, now.items)).toEqual([
      { id: 'minecraft:diamond', count: 64 },
      { id: 'minecraft:netherite_chestplate', count: 1 },
      { id: 'minecraft:netherite_sword', count: 1 },
      { id: 'minecraft:shulker_box', count: 1 }
    ])
  })
})

describe('PlayerRollback', () => {
  const serverDir = join(tmp, 'server')
  const file = join(serverDir, 'world', 'playerdata', `${UUID}.dat`)
  const zipPath = join(tmp, 'auto-2026.zip')
  const backup: BackupInfo = { id: 'auto/auto-2026.zip', type: 'auto', fileName: 'auto-2026.zip', filePath: zipPath, createdAt: 1_700_000_000_000, size: 1, scope: 'worlds', worlds: ['world'] }
  let online = false
  let kicks: string[] = []
  let kickOk = true
  let logs: string[] = []

  const deps = (over: Partial<RollbackDeps> = {}): RollbackDeps => ({
    serverDir,
    levelDir: async () => join(serverDir, 'world'),
    backups: async () => [backup],
    undoDir: join(tmp, 'undo'),
    uuidCandidates: async () => ['00000000-0000-0000-0000-000000000000', UUID],
    isRunning: () => true,
    isOnline: () => online,
    saveAll: async () => undefined,
    kick: async (name) => {
      kicks.push(name)
      if (kickOk) setTimeout(() => (online = false), 30)
      return kickOk
    },
    log: (t) => logs.push(t),
    kickWaitMs: 2000,
    ...over
  })

  beforeEach(async () => {
    rmSync(serverDir, { recursive: true, force: true })
    rmSync(join(tmp, 'undo'), { recursive: true, force: true })
    mkdirSync(join(serverDir, 'world', 'playerdata'), { recursive: true })
    writeFileSync(file, NOW())
    const staged = join(tmp, 'staged.dat')
    writeFileSync(staged, THEN())
    await createZip(zipPath, [{ abs: staged, name: `world/playerdata/${UUID}.dat`, size: statSync(staged).size, mtime: new Date() }])
    online = false
    kicks = []
    kickOk = true
    logs = []
  })

  it('preview shows the backup next to now, for free', async () => {
    const p = await new PlayerRollback(deps()).preview('Steve', backup.id)
    expect(p).toMatchObject({ uuid: UUID, compatible: true, online: false, backupAt: backup.createdAt })
    expect(p.then.xpLevel).toBe(30)
    expect(p.now.xpLevel).toBe(0)
    expect(p.missing[0]).toEqual({ id: 'minecraft:diamond', count: 64 })
  })

  it('returns only the inventory, keeps an undo copy, and undo puts the file back exactly', async () => {
    const before = readFileSync(file)
    const r = new PlayerRollback(deps())
    const res = await r.apply('Steve', backup.id, ['inventory'])
    expect(res.kicked).toBe(false)
    const after = parseNbt(readFileSync(file))
    expect((after.Inventory as unknown[]).length).toBe(3)
    expect(after.XpLevel).toBe(0) // not chosen
    expect(after.Dimension).toBe('minecraft:the_nether')
    expect(after.Health).toBe(7)
    expect(logs.join('\n')).toMatch(/Steve/)

    const list = await r.undoList()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ player: 'Steve', parts: ['inventory'], backupId: backup.id })
    await r.undo(list[0].id)
    expect(readFileSync(file)).toEqual(before)
    expect(await r.undoList()).toHaveLength(0)
  })

  it('kicks an online player first and waits until they left', async () => {
    online = true
    const res = await new PlayerRollback(deps()).apply('Steve', backup.id, ['inventory', 'ender', 'xp', 'position'])
    expect(kicks).toEqual(['Steve'])
    expect(res.kicked).toBe(true)
    const after = parseNbt(readFileSync(file))
    expect(after.XpLevel).toBe(30)
    expect(after.Dimension).toBe('minecraft:overworld')
  })

  it('changes nothing when the kick fails or the player stays online', async () => {
    const before = readFileSync(file)
    online = true
    kickOk = false
    await expect(new PlayerRollback(deps()).apply('Steve', backup.id, ['inventory'])).rejects.toThrow(/кикнуть/)
    kickOk = true
    await expect(new PlayerRollback(deps({ kick: async () => true, kickWaitMs: 300 })).apply('Steve', backup.id, ['inventory'])).rejects.toThrow(/в сети/)
    expect(readFileSync(file)).toEqual(before)
    expect(existsSync(join(tmp, 'undo'))).toBe(false)
  })

  it('refuses a backup from another Minecraft version', async () => {
    writeFileSync(file, NOW(4189))
    const before = readFileSync(file)
    const r = new PlayerRollback(deps())
    expect((await r.preview('Steve', backup.id)).compatible).toBe(false)
    await expect(r.apply('Steve', backup.id, ['inventory'])).rejects.toThrow(/другой версии/)
    expect(readFileSync(file)).toEqual(before)
  })

  it('says so when the player is not in the backup, and needs at least one part', async () => {
    const r = new PlayerRollback(deps({ uuidCandidates: async () => ['11111111-1111-1111-1111-111111111111'] }))
    await expect(r.preview('Alex', backup.id)).rejects.toThrow(/нет файла игрока/)
    await expect(new PlayerRollback(deps()).apply('Steve', backup.id, [])).rejects.toThrow(/Выберите/)
    await expect(new PlayerRollback(deps()).preview('Steve', 'auto/nope.zip')).rejects.toThrow(/не найден/)
    await expect(new PlayerRollback(deps()).undo('../../etc')).rejects.toThrow()
  })

  it('a player with no file yet gets the whole file from the backup; undo removes it again', async () => {
    rmSync(file)
    const r = new PlayerRollback(deps())
    const res = await r.apply('Steve', backup.id, ['xp'])
    expect(parseNbt(readFileSync(file)).XpLevel).toBe(30)
    await r.undo(res.undo.id)
    expect(existsSync(file)).toBe(false)
  })
})

describe('rollback entitlement', () => {
  it('a build without the cloud has it unlocked; a cloud build without a subscription does not', () => {
    const off = new CloudClient({ url: '', serverPublicKey: '', file: join(tmp, 'off.json'), appVersion: '1', os: 'x', arch: 'x', locale: 'en' })
    expect(off.rollbackAllowed()).toBe(true)
    const on = new CloudClient({ url: 'https://cloud.invalid', serverPublicKey: 'x', file: join(tmp, 'on.json'), appVersion: '1', os: 'x', arch: 'x', locale: 'en' })
    expect(on.rollbackAllowed()).toBe(false)
  })
})
