// Player rollback: takes one player's file (world/playerdata/<uuid>.dat, 26.x: world/players/data/) from a backup and returns the
// chosen parts (inventory, ender chest, XP, position) to that player only — the world stays as it is.
// Before writing, the current file is kept as an undo copy. An online player is kicked first, because
// the server writes the player file when they leave and would overwrite the rollback.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { BackupInfo, ItemTimeline, ItemTimelinePoint, PlayerInventory, RollbackPart, RollbackPreview, RollbackResult, RollbackState, RollbackUndo } from '@shared/types'
import { parseNbt, type NbtCompound } from './NbtReader'
import { readNbtTree, writeNbtTree, type CompoundTag } from './NbtTree'
import { inventoryFromNbt } from './PlayerTracker'
import { openZip } from './zip'
import { findPlayerFile, newPlayerFile, playerFileRels } from './worldLayout'
import { t } from '@shared/i18n'

export const ROLLBACK_PARTS: RollbackPart[] = ['inventory', 'ender', 'xp', 'position']

/** Top-level player-file fields each part owns (old and new names: armor moved to `equipment` in 1.21.5). */
export const PART_KEYS: Record<RollbackPart, string[]> = {
  inventory: ['Inventory', 'equipment', 'SelectedItemSlot'],
  ender: ['EnderItems'],
  xp: ['XpLevel', 'XpP', 'XpTotal', 'XpSeed', 'Score'],
  position: ['Pos', 'Rotation', 'Dimension', 'Motion', 'FallDistance', 'fall_distance', 'OnGround', 'RootVehicle']
}

/** Undo copies kept per server; older ones are deleted. */
const MAX_UNDO = 20
const MAX_PLAYER_FILE = 16 * 1024 * 1024

/** The current file with the chosen parts taken from the old one (a part missing in the old file is removed). */
export function spliceParts(current: CompoundTag, old: CompoundTag, parts: RollbackPart[]): CompoundTag {
  const out = new Map(current.value)
  for (const part of parts) {
    for (const key of PART_KEYS[part]) {
      const v = old.value.get(key)
      if (v) out.set(key, v)
      else out.delete(key)
    }
  }
  return { type: 10, value: out }
}

const DIMENSIONS: Record<number, string> = { 0: 'minecraft:overworld', [-1]: 'minecraft:the_nether', 1: 'minecraft:the_end' }

export function stateFromNbt(root: NbtCompound, player: string): RollbackState {
  const items = inventoryFromNbt(root, player)
  delete items.nbt
  const state: RollbackState = { found: true, items }
  if (typeof root.XpLevel === 'number') state.xpLevel = root.XpLevel
  if (typeof root.DataVersion === 'number') state.dataVersion = root.DataVersion
  const pos = root.Pos
  if (Array.isArray(pos) && pos.length === 3 && pos.every((n) => typeof n === 'number')) {
    const dim = root.Dimension
    const [x, y, z] = pos as number[]
    state.pos = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dimension: typeof dim === 'string' ? dim : typeof dim === 'number' ? (DIMENSIONS[dim] ?? String(dim)) : 'minecraft:overworld' }
  }
  return state
}

function counts(inv: PlayerInventory): Map<string, number> {
  const m = new Map<string, number>()
  const all = [...inv.inventory, ...Object.values(inv.armor), ...(inv.offhand ? [inv.offhand] : []), ...inv.enderChest]
  for (const it of all) if (it) m.set(it.id, (m.get(it.id) ?? 0) + it.count)
  return m
}

/** What the player had in the backup and has less of now, biggest loss first. */
export function missingItems(then: PlayerInventory, now: PlayerInventory): { id: string; count: number }[] {
  const a = counts(then)
  const b = counts(now)
  const out: { id: string; count: number }[] = []
  for (const [id, n] of a) {
    const lost = n - (b.get(id) ?? 0)
    if (lost > 0) out.push({ id, count: lost })
  }
  return out.sort((x, y) => y.count - x.count || x.id.localeCompare(y.id))
}

/** How much a lost item hurts: netherite and diamonds first, dirt last. */
export function itemWeight(id: string): number {
  if (/netherite|elytra|totem_of_undying|enchanted_golden_apple|beacon|nether_star|dragon_egg|shulker_box|trident|heavy_core|mace/.test(id)) return 64
  if (/diamond|emerald|ancient_debris|enchanted_book|golden_apple|ender_chest|spawner/.test(id)) return 16
  if (/gold|iron|lapis|redstone_block|ender_pearl|blaze_rod|experience_bottle|_horse_armor|saddle/.test(id)) return 4
  return 1
}

export function lossScore(lost: { id: string; count: number }[]): number {
  return lost.reduce((a, l) => a + itemWeight(l.id) * l.count, 0)
}

const emptyState = (player: string): RollbackState => ({ found: false, items: { player, found: false, inventory: [], armor: {}, enderChest: [] } })

export interface RollbackDeps {
  serverDir: string
  /** Absolute world folder (level-name). */
  levelDir(): Promise<string>
  backups(): Promise<BackupInfo[]>
  /** Where undo copies are kept (outside the server folder). */
  undoDir: string
  /** Known UUIDs for a name: from usercache first, then the offline-mode UUID. */
  uuidCandidates(name: string): Promise<string[]>
  isRunning(): boolean
  isOnline(name: string): boolean
  /** Makes the server write online players' files. */
  saveAll(): Promise<void>
  kick(name: string, reason: string): Promise<boolean>
  log(text: string): void
  /** Test hook: how long to wait for a kicked player to leave. */
  kickWaitMs?: number
}

interface UndoMeta extends RollbackUndo {
  uuid: string
  /** The player had no file before the rollback: undo deletes it. */
  absent?: boolean
}

export class PlayerRollback {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private d: RollbackDeps) {}

  /** One rollback at a time per server. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  private async backup(backupId: string): Promise<BackupInfo> {
    const b = (await this.d.backups()).find((x) => x.id === backupId)
    if (!b) throw new Error(t("Бэкап не найден"))
    return b
  }

  private async worldRel(): Promise<string> {
    return relative(this.d.serverDir, await this.d.levelDir()).split(sep).join('/')
  }

  /** The player's file inside a backup archive, trying each known UUID. */
  private async fromBackup(b: BackupInfo, player: string): Promise<{ uuid: string; data: Buffer }> {
    const rel = await this.worldRel()
    const uuids = await this.d.uuidCandidates(player)
    const zip = await openZip(b.filePath)
    try {
      for (const uuid of uuids)
        for (const fileRel of playerFileRels(uuid)) {
          const data = await zip.read(`${rel}/${fileRel}`, MAX_PLAYER_FILE)
          if (data) return { uuid, data }
        }
    } finally {
      zip.close()
    }
    throw new Error(t("В этом бэкапе нет файла игрока {0}: он ещё не заходил на сервер к тому моменту", player))
  }

  private async playerFile(uuid: string): Promise<string> {
    const world = await this.d.levelDir()
    return findPlayerFile(world, uuid) ?? newPlayerFile(world, uuid)
  }

  async preview(player: string, backupId: string): Promise<RollbackPreview> {
    const b = await this.backup(backupId)
    const { uuid, data } = await this.fromBackup(b, player)
    const then = stateFromNbt(parseNbt(data), player)
    const online = this.d.isRunning() && this.d.isOnline(player)
    if (online) await this.d.saveAll()
    const file = await this.playerFile(uuid)
    const now = existsSync(file) ? stateFromNbt(parseNbt(await readFile(file)), player) : emptyState(player)
    const compatible = !now.found || then.dataVersion === now.dataVersion
    return {
      player,
      uuid,
      backupId,
      backupAt: b.createdAt,
      then,
      now,
      missing: missingItems(then.items, now.items),
      online,
      compatible,
      message: compatible ? undefined : t("Бэкап сделан на другой версии Minecraft: предметы из него нельзя вернуть в текущий мир. Выберите бэкап, сделанный после обновления сервера.")
    }
  }

  /**
   * The player's items over time: now, then every backup (newest first, at most `limit`), each with what
   * it lost and gained since the previous (older) moment. Points at the backup right before the worst loss.
   */
  async timeline(player: string, limit = 30): Promise<ItemTimeline> {
    const backups = (await this.d.backups()).slice(0, limit)
    const online = this.d.isRunning() && this.d.isOnline(player)
    if (online) await this.d.saveAll()
    const uuids = await this.d.uuidCandidates(player)
    let nowState: RollbackState = emptyState(player)
    for (const uuid of uuids) {
      const file = await this.playerFile(uuid)
      if (existsSync(file)) {
        nowState = stateFromNbt(parseNbt(await readFile(file)), player)
        break
      }
    }
    const states: { backupId?: string; at: number; s: RollbackState }[] = [{ at: Date.now(), s: nowState }]
    for (const b of backups) {
      let s = emptyState(player)
      try {
        s = stateFromNbt(parseNbt((await this.fromBackup(b, player)).data), player)
      } catch {
        /* the player is not in this backup (or the archive is damaged): an empty moment */
      }
      states.push({ backupId: b.id, at: b.createdAt, s })
    }
    const points: ItemTimelinePoint[] = states.map((cur, i) => {
      const older = states[i + 1]
      const lost = older?.s.found && cur.s.found ? missingItems(older.s.items, cur.s.items) : []
      const gained = older?.s.found && cur.s.found ? missingItems(cur.s.items, older.s.items) : []
      return { backupId: cur.backupId, at: cur.at, found: cur.s.found, xpLevel: cur.s.xpLevel, pos: cur.s.pos, lost, gained, lossScore: lossScore(lost) }
    })
    let worst = -1
    for (let i = 0; i < points.length - 1; i++) if (points[i].lossScore > 0 && (worst < 0 || points[i].lossScore > points[worst].lossScore)) worst = i
    return { player, points, suggestedBackupId: worst >= 0 ? points[worst + 1].backupId : undefined }
  }

  /** Kicks an online player and waits until they have left (the server saves their file then). */
  private async kickAndWait(player: string): Promise<boolean> {
    if (!this.d.isRunning() || !this.d.isOnline(player)) return false
    const ok = await this.d.kick(player, t("Откат вещей из бэкапа. Зайдите снова через пару секунд."))
    if (!ok) throw new Error(t("Не удалось кикнуть {0}: игрок в сети, и сервер перезаписал бы откат при выходе", player))
    const until = Date.now() + (this.d.kickWaitMs ?? 10_000)
    while (this.d.isOnline(player) && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
    if (this.d.isOnline(player)) throw new Error(t("{0} всё ещё в сети после кика — откат отменён", player))
    await new Promise((r) => setTimeout(r, this.d.kickWaitMs === undefined ? 1000 : 0)) // the file is written right after the leave
    return true
  }

  private async writeAtomic(file: string, data: Buffer): Promise<void> {
    await mkdir(join(file, '..'), { recursive: true })
    const tmp = `${file}.bp-${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, data)
    await rename(tmp, file)
  }

  private async saveUndo(meta: UndoMeta, current: Buffer | null): Promise<void> {
    await mkdir(this.d.undoDir, { recursive: true })
    if (current) await writeFile(join(this.d.undoDir, `${meta.id}.dat`), current)
    await writeFile(join(this.d.undoDir, `${meta.id}.json`), JSON.stringify(meta, null, 2), 'utf8')
    const all = await this.undoMetas()
    for (const old of all.slice(MAX_UNDO)) {
      await rm(join(this.d.undoDir, `${old.id}.dat`), { force: true })
      await rm(join(this.d.undoDir, `${old.id}.json`), { force: true })
    }
  }

  private async undoMetas(): Promise<UndoMeta[]> {
    if (!existsSync(this.d.undoDir)) return []
    const out: UndoMeta[] = []
    for (const f of await readdir(this.d.undoDir)) {
      if (!/^[\w-]+\.json$/.test(f)) continue
      try {
        out.push(JSON.parse(await readFile(join(this.d.undoDir, f), 'utf8')) as UndoMeta)
      } catch {
        /* a damaged entry is skipped */
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  async undoList(): Promise<RollbackUndo[]> {
    return (await this.undoMetas()).map(({ id, player, createdAt, backupId, parts }) => ({ id, player, createdAt, backupId, parts }))
  }

  apply(player: string, backupId: string, parts: RollbackPart[]): Promise<RollbackResult> {
    return this.serial(async () => {
      const chosen = ROLLBACK_PARTS.filter((p) => parts.includes(p))
      if (!chosen.length) throw new Error(t("Выберите, что вернуть"))
      const b = await this.backup(backupId)
      const { uuid, data } = await this.fromBackup(b, player)
      const old = readNbtTree(data)
      const kicked = await this.kickAndWait(player)
      const file = await this.playerFile(uuid)
      const current = existsSync(file) ? await readFile(file) : null
      let next: Buffer
      if (current) {
        const cur = readNbtTree(current)
        const dv = (c: CompoundTag) => c.value.get('DataVersion')?.value
        if (dv(cur.root) !== dv(old.root)) throw new Error(t("Бэкап сделан на другой версии Minecraft: предметы из него нельзя вернуть в текущий мир. Выберите бэкап, сделанный после обновления сервера."))
        next = writeNbtTree(spliceParts(cur.root, old.root, chosen), cur.name)
      } else {
        next = writeNbtTree(old.root, old.name) // no current file: the backup's file as a whole
      }
      const undo: UndoMeta = { id: `${Date.now()}-${randomBytes(4).toString('hex')}`, player, uuid, createdAt: Date.now(), backupId, parts: chosen, absent: !current }
      await this.saveUndo(undo, current)
      await this.writeAtomic(file, next)
      this.d.log(t("Откат игрока {0} из бэкапа {1}: {2}", player, b.fileName, chosen.join(', ')))
      return { undo: { id: undo.id, player, createdAt: undo.createdAt, backupId, parts: chosen }, kicked }
    })
  }

  /** Puts back the file as it was right before a rollback. */
  undo(undoId: string): Promise<RollbackResult> {
    return this.serial(async () => {
      if (!/^[\w-]{1,64}$/.test(undoId)) throw new Error(t("Копия для отмены не найдена"))
      const meta = (await this.undoMetas()).find((m) => m.id === undoId)
      if (!meta) throw new Error(t("Копия для отмены не найдена"))
      const kicked = await this.kickAndWait(meta.player)
      const file = await this.playerFile(meta.uuid)
      if (meta.absent) await rm(file, { force: true })
      else await this.writeAtomic(file, await readFile(join(this.d.undoDir, `${meta.id}.dat`)))
      await rm(join(this.d.undoDir, `${meta.id}.dat`), { force: true })
      await rm(join(this.d.undoDir, `${meta.id}.json`), { force: true })
      this.d.log(t("Откат игрока {0} отменён", meta.player))
      return { undo: { id: meta.id, player: meta.player, createdAt: meta.createdAt, backupId: meta.backupId, parts: meta.parts }, kicked }
    })
  }
}
