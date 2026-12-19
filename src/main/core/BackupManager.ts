// Hybrid backups.
//   <root>/<serverId>/auto/auto-YYYY-MM-DD_HH-mm-ss.zip     (+ .json sidecar)
//   <root>/<serverId>/manual/manual-YYYY-MM-DD_HH-mm-ss.zip (+ .json sidecar)
// Auto backups: every N minutes (default 15), FIFO rotation keeps at most M (default 5).
// Rotation ONLY ever looks at the `auto` folder, so manual backups are never deleted or counted.
// Hot backups of a running server use save-off → save-all flush → (archive) → save-on.
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BackupInfo, BackupScope, BackupSettings, BackupStatus, BackupType } from '@shared/types'
import { listTopLevel, openZip } from './zip'
import { ensureSpace, freeBytes } from './diskSpace'
import { createZip, extractZipSafe, isSafeEntryName, walkFiles, type ZipSource } from './safeZip'
import { t as tr } from '@shared/i18n'

/** What BackupManager needs to know about a server (implemented by ManagedServer + config). */
export interface BackupTarget {
  id: string
  dir: string
  name: string
  version: string
  settings: BackupSettings
  isRunning(): boolean
  isOnline(): boolean
  /** Runs a console command silently (RCON or stdin). */
  command(cmd: string): Promise<boolean>
  /** `save-all flush`; resolves true when the save has finished. */
  saveAll(timeoutMs: number): Promise<boolean>
  log(text: string): void
}

const FULL_EXCLUDES = new Set(['logs', 'cache', 'crash-reports', 'libraries', 'versions', 'debug', '.blockpilot-restore', '.blockpilot-restore-old'])

/** File operations the restore uses; tests swap them to simulate a failing disk. */
export interface BackupIo {
  rename(from: string, to: string): Promise<void>
  freeBytes(path: string): Promise<number | null>
}
const realIo: BackupIo = { rename: (a, b) => rename(a, b), freeBytes }

/** Thrown when a restore failed and the previous files could not all be put back: the user must look. */
export class RestoreRollbackError extends Error {}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

/** World folders = top-level folders that contain level.dat (covers Bukkit's world_nether/world_the_end and Multiverse). */
export async function findWorlds(serverDir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(serverDir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && existsSync(join(serverDir, e.name, 'level.dat'))) out.push(e.name)
  }
  return out.sort()
}

interface Sidecar {
  type: BackupType
  createdAt: number
  comment?: string
  scope: BackupScope
  worlds: string[]
  serverName?: string
  serverVersion?: string
  /** Set when the archive was made but something about it is not certain (e.g. save-all was not confirmed). */
  warning?: string
}

export class BackupManager extends EventEmitter {
  private targets = new Map<string, BackupTarget>()
  private running = new Map<string, { type: BackupType; phase: string; progress: number }>()

  /** Servers whose files are being replaced by a restore right now: they must not start. */
  private restoring = new Set<string>()

  /** A backup or a restore of this server is in progress. */
  isBusy(id: string): boolean {
    return this.running.has(id) || this.restoring.has(id)
  }

  isRestoring(id: string): boolean {
    return this.restoring.has(id)
  }
  private nextAutoAt = new Map<string, number>()
  private lastAutoAt = new Map<string, number>()
  private lastError = new Map<string, string>()
  private ticker: NodeJS.Timeout

  constructor(
    private rootDir: () => string,
    private io: BackupIo = realIo
  ) {
    super()
    this.ticker = setInterval(() => void this.tick(), 15_000)
  }

  dispose(): void {
    clearInterval(this.ticker)
  }

  register(target: BackupTarget): void {
    this.targets.set(target.id, target)
    if (!this.nextAutoAt.has(target.id)) this.scheduleNext(target.id)
  }

  unregister(id: string): void {
    this.targets.delete(id)
    this.nextAutoAt.delete(id)
  }

  /**
   * Called when backup settings change (interval, pause…). The time already waited counts: the next
   * backup is the new interval after the last one (at least half a minute from now), not a fresh full interval.
   */
  reschedule(id: string): void {
    const t = this.targets.get(id)
    const last = this.lastAutoAt.get(id) ?? this.cycleStart.get(id)
    const now = Date.now()
    if (t && last && last <= now) {
      const next = last + Math.max(1, t.settings.intervalMinutes) * 60_000
      this.nextAutoAt.set(id, Math.max(next, now + 30_000))
    } else this.scheduleNext(id)
    void this.emitStatus(id)
  }

  private scheduleNext(id: string, from = Date.now()): void {
    const t = this.targets.get(id)
    if (!t) return
    this.cycleStart.set(id, from)
    this.nextAutoAt.set(id, from + Math.max(1, t.settings.intervalMinutes) * 60_000)
  }

  /** When the current wait for the next auto backup began. */
  private cycleStart = new Map<string, number>()

  serverDir(id: string): string {
    return join(this.rootDir(), id)
  }

  private typeDir(id: string, type: BackupType): string {
    return join(this.serverDir(id), type)
  }

  private async tick(): Promise<void> {
    const now = Date.now()
    for (const t of this.targets.values()) {
      const due = this.nextAutoAt.get(t.id) ?? 0
      if (!t.settings.autoEnabled || now < due || this.running.has(t.id)) continue
      if (t.settings.onlyWhenRunning && !t.isOnline()) {
        // Nothing changes while the server is stopped — just move the schedule forward.
        this.scheduleNext(t.id, now)
        void this.emitStatus(t.id)
        continue
      }
      await this.createBackup(t.id, 'auto').catch(() => undefined)
    }
  }

  async list(id: string): Promise<BackupInfo[]> {
    const out: BackupInfo[] = []
    for (const type of ['auto', 'manual'] as BackupType[]) {
      const dir = this.typeDir(id, type)
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        if (!f.endsWith('.zip')) continue
        const filePath = join(dir, f)
        const st = await stat(filePath).catch(() => null)
        if (!st) continue
        let side: Partial<Sidecar> = {}
        try {
          side = JSON.parse(await readFile(filePath.replace(/\.zip$/, '.json'), 'utf8'))
        } catch {
          /* sidecar missing — fall back to file info */
        }
        out.push({
          id: `${type}/${f}`,
          type,
          fileName: f,
          filePath,
          createdAt: side.createdAt ?? st.mtimeMs,
          size: st.size,
          comment: side.comment,
          scope: side.scope ?? 'worlds',
          worlds: side.worlds ?? [],
          serverVersion: side.serverVersion,
          warning: side.warning
        })
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  async status(id: string): Promise<BackupStatus> {
    const list = await this.list(id)
    const run = this.running.get(id)
    const t = this.targets.get(id)
    return {
      serverId: id,
      running: !!run,
      runningType: run?.type,
      phase: run?.phase,
      progress: run?.progress,
      nextAutoAt: t?.settings.autoEnabled ? (this.nextAutoAt.get(id) ?? null) : null,
      lastAutoAt: this.lastAutoAt.get(id) ?? list.find((b) => b.type === 'auto')?.createdAt,
      lastError: this.lastError.get(id),
      autoCount: list.filter((b) => b.type === 'auto').length,
      manualCount: list.filter((b) => b.type === 'manual').length,
      totalSize: list.reduce((a, b) => a + b.size, 0)
    }
  }

  private async emitStatus(id: string): Promise<void> {
    this.emit('status', await this.status(id))
  }

  private setPhase(id: string, type: BackupType, phase: string, progress: number): void {
    this.running.set(id, { type, phase, progress })
    void this.emitStatus(id)
  }

  /** Creates a backup. Auto backups trigger FIFO rotation of the auto folder only. */
  async createBackup(id: string, type: BackupType, comment?: string): Promise<BackupInfo> {
    const t = this.targets.get(id)
    if (!t) throw new Error(tr(tr("Сервер не найден")))
    if (this.running.has(id)) throw new Error(tr(tr("Бэкап этого сервера уже выполняется")))
    this.setPhase(id, type, tr(tr("Подготовка…")), 0)
    const hot = t.isRunning()
    let savingDisabled = false
    const warnings: string[] = []
    const progressTimer = setInterval(() => void this.emitStatus(id), 700)
    try {
      const scope = t.settings.scope
      const worlds = await findWorlds(t.dir)
      if (scope === 'worlds' && worlds.length === 0) throw new Error(tr(tr("В папке сервера не найдено ни одного мира (level.dat)")))

      if (hot) {
        this.setPhase(id, type, tr(tr("Сохранение мира (save-all)…")), 0)
        t.log(tr(tr("Бэкап ({0}): save-off / save-all flush"), type))
        // from here on save-on is always attempted, even if save-off itself failed half-way
        savingDisabled = true
        await t.command('save-off').catch(() => false)
        const saved = await t.saveAll(120_000).catch(() => false)
        if (!saved) {
          warnings.push(tr(tr("сервер не подтвердил сохранение мира (save-all) — в архиве могут не хватать последних минут игры")))
          t.log(tr(tr("Не дождались \"Saved the game\" — архивируем то, что уже на диске; бэкап будет помечен как неполный")))
        }
      }

      const dir = this.typeDir(id, type)
      await mkdir(dir, { recursive: true })
      const now = new Date()
      let fileName = `${type}-${stamp(now)}.zip`
      // same second (rare): add milliseconds, then a counter — never reuse a freed name out of order
      if (existsSync(join(dir, fileName))) fileName = `${type}-${stamp(now)}-${String(now.getMilliseconds()).padStart(3, '0')}.zip`
      for (let i = 2; existsSync(join(dir, fileName)); i++) fileName = `${type}-${stamp(now)}-${String(now.getMilliseconds()).padStart(3, '0')}-${i}.zip`
      const filePath = join(dir, fileName)
      const partial = `${filePath}.partial`

      const isLock = (rel: string) => /(^|\/)session\.lock$/.test(rel)
      let files: ZipSource[] = []
      if (scope === 'worlds') {
        for (const w of worlds) files.push(...(await walkFiles(join(t.dir, w), w, isLock)))
      } else {
        files = await walkFiles(t.dir, '', (rel) => FULL_EXCLUDES.has(rel.split('/')[0]) || isLock(rel))
      }
      const total = files.reduce((a, f) => a + f.size, 0)
      // worlds compress to roughly half; refuse to start an archive that would fill the disk half-way
      await ensureSpace(dir, Math.round(total * 0.7), tr(tr("бэкап")), await this.io.freeBytes(dir))

      this.setPhase(id, type, tr(tr("Архивация…")), 0)
      try {
        await createZip(partial, files, (bytes) => {
          const progress = total > 0 ? Math.min(0.99, bytes / total) : 0
          this.running.set(id, { type, phase: tr(tr("Архивация…")), progress })
        })
      } catch (err) {
        await rm(partial, { force: true })
        throw err
      }
      await rename(partial, filePath)
      const side: Sidecar = {
        type,
        createdAt: Date.now(),
        comment: comment?.trim() || undefined,
        scope,
        worlds: scope === 'worlds' ? worlds : [],
        serverName: t.name,
        serverVersion: t.version,
        warning: warnings.length ? warnings.join('; ') : undefined
      }
      await writeFile(filePath.replace(/\.zip$/, '.json'), JSON.stringify(side, null, 2), 'utf8')
      const size = (await stat(filePath)).size

      if (type === 'auto') {
        this.lastAutoAt.set(id, side.createdAt)
        this.scheduleNext(id)
        const removed = await this.rotateAuto(id, t.settings.maxAutoBackups)
        if (removed.length) t.log(tr(tr("Ротация автобэкапов: удалено {0} старых ({1})"), removed.length, removed.join(', ')))
      }
      this.lastError.delete(id)
      if (side.warning) {
        this.lastError.set(id, tr(tr("Бэкап {0} создан, но неполный: {1}"), fileName, side.warning))
        t.log(tr(tr("Бэкап ({0}) создан с предупреждением: {1}"), type === 'auto' ? tr("авто") : tr("ручной"), side.warning))
      } else t.log(tr(tr("Бэкап ({0}) создан: {1}"), type === 'auto' ? tr("авто") : tr("ручной"), fileName))
      this.emit('changed', id)
      const info: BackupInfo = {
        id: `${type}/${fileName}`,
        type,
        fileName,
        filePath,
        createdAt: side.createdAt,
        size,
        comment: side.comment,
        scope,
        worlds: side.worlds,
        serverVersion: side.serverVersion,
        warning: side.warning
      }
      this.emit('created', id, info)
      return info
    } catch (err) {
      this.lastError.set(id, (err as Error).message)
      if (type === 'auto') this.scheduleNext(id)
      t.log(tr(tr("Ошибка бэкапа: {0}"), (err as Error).message))
      throw err
    } finally {
      clearInterval(progressTimer)
      if (savingDisabled && t.isRunning()) await this.saveOn(t)
      this.running.delete(id)
      void this.emitStatus(id)
    }
  }

  /**
   * Turns world saving back on after a hot backup, with retries. If it still fails the world on a running
   * server stops being saved — that is reported loudly (log, status, 'critical' event), never swallowed.
   */
  private async saveOn(t: BackupTarget): Promise<void> {
    for (let i = 0; i < 3; i++) {
      if ((await t.command('save-on').catch(() => false)) === true) return
      await new Promise((r) => setTimeout(r, this.retryDelayMs))
    }
    const msg = tr(tr("КРИТИЧНО: не удалось снова включить сохранение мира после бэкапа (save-on). Пока это так, сервер не записывает мир на диск — выполните в консоли save-on или перезапустите сервер."))
    t.log(msg)
    this.lastError.set(t.id, msg)
    this.emit('critical', { serverId: t.id, message: msg })
  }

  /** Pause between save-on attempts (tests shorten it). */
  retryDelayMs = 1000

  /** Keeps the newest `max` auto backups. Never touches the manual folder. */
  async rotateAuto(id: string, max: number): Promise<string[]> {
    const autos = (await this.list(id)).filter((b) => b.type === 'auto').sort((a, b) => a.createdAt - b.createdAt)
    const removed: string[] = []
    while (autos.length > Math.max(1, max)) {
      const oldest = autos.shift()!
      await this.deleteFiles(oldest.filePath)
      removed.push(oldest.fileName)
    }
    return removed
  }

  private async deleteFiles(zipPath: string): Promise<void> {
    await rm(zipPath, { force: true })
    await rm(zipPath.replace(/\.zip$/, '.json'), { force: true })
  }

  /** Where a server's manual backups live. */
  manualDir(id: string): string {
    return this.typeDir(id, 'manual')
  }

  resolve(id: string, backupId: string): string {
    const m = /^(auto|manual)\/([^/\\]+\.zip)$/.exec(backupId)
    if (!m) throw new Error(tr(tr("Неверный идентификатор бэкапа")))
    const p = join(this.typeDir(id, m[1] as BackupType), m[2])
    if (!existsSync(p)) throw new Error(tr(tr("Файл бэкапа не найден")))
    return p
  }

  async remove(id: string, backupId: string): Promise<void> {
    await this.deleteFiles(this.resolve(id, backupId))
    this.emit('changed', id)
    void this.emitStatus(id)
  }

  /**
   * Restores a backup into the server folder. The server must be stopped.
   * The archive is extracted to a temp folder first, then each top-level entry replaces the current one,
   * so a corrupt archive never leaves a half-deleted world behind.
   */
  async restore(id: string, backupId: string, safetySnapshot: boolean): Promise<void> {
    const t = this.targets.get(id)
    if (!t) throw new Error(tr(tr("Сервер не найден")))
    if (t.isRunning()) throw new Error(tr(tr("Остановите сервер перед восстановлением")))
    if (this.running.has(id) || this.restoring.has(id)) throw new Error(tr(tr("Дождитесь окончания текущего бэкапа")))
    const zipPath = this.resolve(id, backupId)
    // from here until the files are in place nothing may start the server on a half-replaced world
    this.restoring.add(id)
    try {
      await this.restoreFiles(t, id, backupId, zipPath, safetySnapshot)
    } finally {
      this.restoring.delete(id)
    }
  }

  private async restoreFiles(t: NonNullable<ReturnType<typeof this.targets.get>>, id: string, backupId: string, zipPath: string, safetySnapshot: boolean): Promise<void> {
    const tmp = join(t.dir, '.blockpilot-restore')
    const old = join(t.dir, '.blockpilot-restore-old')
    const moved: { name: string; hadOld: boolean; placed: boolean }[] = []
    try {
      // 1. check the archive and the free space before touching anything
      const top = await listTopLevel(zipPath).catch((err: Error) => {
        throw new Error(tr(tr("Архив повреждён или небезопасен: {0}"), err.message))
      })
      // a crafted archive must not be able to point the replace step at the parent folder
      const bad = top.find((n) => !isSafeEntryName(n) || n === '.' || n === '.blockpilot-restore' || n === '.blockpilot-restore-old')
      if (bad !== undefined) throw new Error(tr(tr("Архив повреждён или небезопасен (запись «{0}»)"), bad))
      if (!top.length) throw new Error(tr(tr("Архив пустой")))
      const unpacked = await this.unpackedSize(zipPath)
      await ensureSpace(t.dir, unpacked, tr(tr("восстановление бэкапа")), await this.io.freeBytes(t.dir))
      if (safetySnapshot) await this.createBackup(id, 'manual', tr(tr("Снимок перед восстановлением {0}"), backupId.split('/')[1]))
      this.setPhase(id, 'manual', tr(tr("Восстановление…")), 0.1)
      // 2. unpack everything into a staging folder (every entry is read, so a damaged archive fails here)
      await rm(tmp, { recursive: true, force: true })
      await rm(old, { recursive: true, force: true })
      await mkdir(tmp, { recursive: true })
      await extractZipSafe(zipPath, tmp)
      // 3. swap: the current files move aside (same volume, no copy), the restored ones take their place
      this.setPhase(id, 'manual', tr(tr("Замена файлов…")), 0.8)
      await mkdir(old, { recursive: true })
      for (const name of top) {
        if (!existsSync(join(tmp, name))) continue
        const entry = { name, hadOld: existsSync(join(t.dir, name)), placed: false }
        moved.push(entry)
        if (entry.hadOld) await this.io.rename(join(t.dir, name), join(old, name))
        await this.io.rename(join(tmp, name), join(t.dir, name))
        entry.placed = true
      }
      moved.length = 0
      await rm(old, { recursive: true, force: true })
      t.log(tr(tr("Восстановлен бэкап {0}"), backupId))
    } catch (err) {
      if (moved.length) await this.rollbackSwap(t, old, moved, err as Error)
      throw err
    } finally {
      await rm(tmp, { recursive: true, force: true })
      this.running.delete(id)
      void this.emitStatus(id)
    }
  }

  /** Total unpacked size of an archive (from its directory, checked again while extracting). */
  private async unpackedSize(zipPath: string): Promise<number> {
    const z = await openZip(zipPath)
    try {
      let n = 0
      for (const e of z.entries.values()) n += e.uncompressedSize
      return n
    } finally {
      z.close()
    }
  }

  /** Puts the previous files back after a failed swap; if even that fails, the copies stay in .blockpilot-restore-old. */
  private async rollbackSwap(t: NonNullable<ReturnType<typeof this.targets.get>>, old: string, moved: { name: string; hadOld: boolean; placed: boolean }[], cause: Error): Promise<void> {
    const failed: string[] = []
    for (const m of [...moved].reverse()) {
      try {
        if (m.placed) await rm(join(t.dir, m.name), { recursive: true, force: true })
        if (m.hadOld && existsSync(join(old, m.name))) await this.io.rename(join(old, m.name), join(t.dir, m.name))
      } catch {
        failed.push(m.name)
      }
    }
    if (failed.length) {
      const msg = tr(tr("Восстановление прервалось ({0}), и вернуть прежние файлы не удалось: {1}. Их копии лежат в папке сервера в .blockpilot-restore-old — не запускайте сервер, перенесите их обратно вручную."), cause.message, failed.join(', '))
      t.log(msg)
      throw new RestoreRollbackError(msg)
    }
    await rm(old, { recursive: true, force: true }).catch(() => undefined)
    t.log(tr(tr("Восстановление прервалось ({0}). Прежние файлы возвращены, сервер в том же состоянии, что до восстановления."), cause.message))
  }
}
