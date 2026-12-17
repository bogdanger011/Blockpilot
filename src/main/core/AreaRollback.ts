// Area rollback: takes a rectangle of the world back from a backup — blocks (region/), mobs and item
// frames (entities/) and points of interest (poi/) — chunk by chunk, leaving the rest of the world as it
// is. Works only on a stopped server: a running one keeps loaded chunks in memory and would save them
// over the rollback. Every touched file is kept as an undo copy first.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { AreaPreview, AreaSpec, AreaUndo, BackupInfo } from '@shared/types'
import { MAX_AREA_CHUNKS } from '@shared/types'
import { chunkIndex, emptyRegion, isExternal, readRegion, regionCount, writeRegion, type Region } from './RegionFile'
import { openZip, type ZipReader } from './zip'
import { t } from '@shared/i18n'

const LAYERS = ['region', 'entities', 'poi'] as const
const MAX_REGION_FILE = 256 * 1024 * 1024
const MAX_UNDO = 5

export interface AreaDeps {
  serverDir: string
  levelDir(): Promise<string>
  backups(): Promise<BackupInfo[]>
  undoDir: string
  isRunning(): boolean
  log(text: string): void
}

interface UndoMeta extends AreaUndo {
  /** Files (relative to the server folder, forward slashes) and whether each was absent before. */
  files: { rel: string; absent: boolean }[]
}

/** Chunk range of a rectangle, validated. */
export function chunkRange(a: AreaSpec): { cx1: number; cz1: number; cx2: number; cz2: number; count: number } {
  for (const v of [a.x1, a.z1, a.x2, a.z2]) if (!Number.isFinite(v) || Math.abs(v) > 30_000_000) throw new Error(t("Неверные координаты"))
  const cx1 = Math.floor(Math.min(a.x1, a.x2) / 16)
  const cx2 = Math.floor(Math.max(a.x1, a.x2) / 16)
  const cz1 = Math.floor(Math.min(a.z1, a.z2) / 16)
  const cz2 = Math.floor(Math.max(a.z1, a.z2) / 16)
  const count = (cx2 - cx1 + 1) * (cz2 - cz1 + 1)
  if (count > MAX_AREA_CHUNKS) throw new Error(t("Участок слишком большой: {0} чанков, можно до {1} (1024×1024 блоков)", count, MAX_AREA_CHUNKS))
  return { cx1, cz1, cx2, cz2, count }
}

/** Region files touched by the range, with the chunk indexes inside each. */
function regionsOf(r: ReturnType<typeof chunkRange>): Map<string, { rx: number; rz: number; idx: number[] }> {
  const out = new Map<string, { rx: number; rz: number; idx: number[] }>()
  for (let cx = r.cx1; cx <= r.cx2; cx++)
    for (let cz = r.cz1; cz <= r.cz2; cz++) {
      const rx = cx >> 5
      const rz = cz >> 5
      const key = `${rx}.${rz}`
      let e = out.get(key)
      if (!e) out.set(key, (e = { rx, rz, idx: [] }))
      e.idx.push(chunkIndex(cx, cz))
    }
  return out
}

const toRel = (from: string, to: string) => relative(from, to).split(sep).join('/')

export class AreaRollback {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private d: AreaDeps) {}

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

  /** Dimension folder relative to the server folder: vanilla keeps the Nether in world/DIM-1, Paper in world_nether/DIM-1. */
  private async dimRel(dim: AreaSpec['dimension']): Promise<string> {
    const level = await this.d.levelDir()
    if (dim === 'overworld') return toRel(this.d.serverDir, level)
    const sub = dim === 'nether' ? 'DIM-1' : 'DIM1'
    const vanilla = join(level, sub)
    const paper = join(`${level}${dim === 'nether' ? '_nether' : '_the_end'}`, sub)
    if (existsSync(join(vanilla, 'region'))) return toRel(this.d.serverDir, vanilla)
    if (existsSync(join(paper, 'region'))) return toRel(this.d.serverDir, paper)
    throw new Error(dim === 'nether' ? t("Незер в этом мире ещё не создан") : t("Энд в этом мире ещё не создан"))
  }

  private async readZipRegion(zip: ZipReader, rel: string): Promise<Region | null> {
    if (!zip.entries.has(rel)) return null
    const buf = await zip.read(rel, MAX_REGION_FILE)
    return buf ? readRegion(buf) : null
  }

  private async readDiskRegion(rel: string): Promise<{ region: Region; raw: Buffer | null }> {
    const abs = join(this.d.serverDir, rel)
    if (!existsSync(abs)) return { region: emptyRegion(), raw: null }
    const raw = await readFile(abs)
    return { region: readRegion(raw), raw }
  }

  async preview(backupId: string, area: AreaSpec): Promise<AreaPreview> {
    const range = chunkRange(area)
    const b = await this.backup(backupId)
    const dim = await this.dimRel(area.dimension)
    const regions = regionsOf(range)
    const zip = await openZip(b.filePath)
    let changed = 0
    let missing = 0
    try {
      for (const { rx, rz, idx } of regions.values()) {
        const rel = `${dim}/region/r.${rx}.${rz}.mca`
        const old = (await this.readZipRegion(zip, rel)) ?? emptyRegion()
        const now = (await this.readDiskRegion(rel)).region
        for (const i of idx) {
          const a = old.chunks[i]
          const c = now.chunks[i]
          if (!a) missing++
          if ((a === null) !== (c === null) || (a && c && !a.equals(c))) changed++
        }
      }
    } finally {
      zip.close()
    }
    return { chunks: range.count, changed, missingInBackup: missing, regionFiles: regions.size, running: this.d.isRunning() }
  }

  apply(backupId: string, area: AreaSpec): Promise<AreaUndo> {
    return this.serial(async () => {
      if (this.d.isRunning()) throw new Error(t("Остановите сервер: запущенный сервер держит чанки в памяти и сохранит их поверх отката"))
      const range = chunkRange(area)
      const b = await this.backup(backupId)
      const dim = await this.dimRel(area.dimension)
      const regions = regionsOf(range)
      const id = `${Date.now()}-${randomBytes(4).toString('hex')}`
      const undoFiles = join(this.d.undoDir, id)
      const meta: UndoMeta = { id, createdAt: Date.now(), backupId, area, chunks: range.count, files: [] }
      const writes: { rel: string; data: Buffer | null }[] = []
      const zip = await openZip(b.filePath)
      try {
        for (const layer of LAYERS) {
          for (const { rx, rz, idx } of regions.values()) {
            const rel = `${dim}/${layer}/r.${rx}.${rz}.mca`
            const old = await this.readZipRegion(zip, rel)
            const cur = await this.readDiskRegion(rel)
            if (!old && !cur.raw) continue
            const next: Region = { chunks: [...cur.region.chunks], timestamps: Uint32Array.from(cur.region.timestamps) }
            for (const i of idx) {
              next.chunks[i] = old?.chunks[i] ?? null
              next.timestamps[i] = old?.timestamps[i] ?? 0
              if (isExternal(next.chunks[i])) {
                // the chunk's data is in c.<x>.<z>.mcc: bring that file back too
                const cx = rx * 32 + (i & 31)
                const cz = rz * 32 + (i >> 5)
                const mcc = `${dim}/${layer}/c.${cx}.${cz}.mcc`
                const data = await zip.read(mcc, MAX_REGION_FILE)
                if (data) writes.push({ rel: mcc, data })
              }
            }
            writes.push({ rel, data: regionCount(next) || cur.raw ? writeRegion(next) : null })
          }
        }
      } finally {
        zip.close()
      }
      // undo copies of every file we are about to replace, before touching anything
      await mkdir(undoFiles, { recursive: true })
      for (const [n, w] of writes.entries()) {
        const abs = join(this.d.serverDir, w.rel)
        const absent = !existsSync(abs)
        if (!absent) await cp(abs, join(undoFiles, `${n}.bin`))
        meta.files.push({ rel: w.rel, absent })
      }
      await writeFile(join(this.d.undoDir, `${id}.json`), JSON.stringify(meta, null, 2), 'utf8')
      for (const w of writes) {
        if (!w.data) continue
        const abs = join(this.d.serverDir, w.rel)
        await mkdir(dirname(abs), { recursive: true })
        const tmp = `${abs}.bp-${randomBytes(4).toString('hex')}.tmp`
        await writeFile(tmp, w.data)
        await rename(tmp, abs)
      }
      await this.prune()
      this.d.log(t("Откат участка {0}: X {1}…{2}, Z {3}…{4} из бэкапа {5} ({6} чанков)", area.dimension, Math.min(area.x1, area.x2), Math.max(area.x1, area.x2), Math.min(area.z1, area.z2), Math.max(area.z1, area.z2), b.fileName, range.count))
      return { id, createdAt: meta.createdAt, backupId, area, chunks: range.count }
    })
  }

  private async metas(): Promise<UndoMeta[]> {
    if (!existsSync(this.d.undoDir)) return []
    const out: UndoMeta[] = []
    for (const f of await readdir(this.d.undoDir)) {
      if (!/^[\w-]+\.json$/.test(f)) continue
      try {
        out.push(JSON.parse(await readFile(join(this.d.undoDir, f), 'utf8')) as UndoMeta)
      } catch {
        /* damaged entry: skipped */
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  private async prune(): Promise<void> {
    for (const m of (await this.metas()).slice(MAX_UNDO)) {
      await rm(join(this.d.undoDir, m.id), { recursive: true, force: true })
      await rm(join(this.d.undoDir, `${m.id}.json`), { force: true })
    }
  }

  async undoList(): Promise<AreaUndo[]> {
    return (await this.metas()).map(({ id, createdAt, backupId, area, chunks }) => ({ id, createdAt, backupId, area, chunks }))
  }

  undo(undoId: string): Promise<AreaUndo> {
    return this.serial(async () => {
      if (!/^[\w-]{1,64}$/.test(undoId)) throw new Error(t("Копия для отмены не найдена"))
      if (this.d.isRunning()) throw new Error(t("Остановите сервер: запущенный сервер держит чанки в памяти и сохранит их поверх отката"))
      const m = (await this.metas()).find((x) => x.id === undoId)
      if (!m) throw new Error(t("Копия для отмены не найдена"))
      for (const [n, f] of m.files.entries()) {
        if (f.rel.includes('..')) continue
        const abs = join(this.d.serverDir, f.rel)
        if (f.absent) await rm(abs, { force: true })
        else await cp(join(this.d.undoDir, m.id, `${n}.bin`), abs)
      }
      await rm(join(this.d.undoDir, m.id), { recursive: true, force: true })
      await rm(join(this.d.undoDir, `${m.id}.json`), { force: true })
      this.d.log(t("Откат участка отменён"))
      return { id: m.id, createdAt: m.createdAt, backupId: m.backupId, area: m.area, chunks: m.chunks }
    })
  }
}
