// Update Center: what can be updated on a server (core build, mods, plugins, tools, Geyser/Floodgate), from the
// official sources only, and a transaction that applies the chosen updates safely:
//   check → compatibility → free space → world backup (BackupManager) → download into a staging folder (with the
//   checksum the source publishes) → verify the files → stop the server → journal → swap files (old ones kept) →
//   start and wait for "Done" → keep, or put the old files back and start the old version.
// A crash in the middle is undone on the next start of the app from the journal. A world is never rolled back
// here: that is a backup restore, a separate step with its own warning.
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, posix, resolve, sep } from 'node:path'
import type { ServerType, UpdateCategory, UpdateCheck, UpdateHistoryEntry, UpdateItem } from '@shared/types'
import { downloadFile, getJson } from './http'
import { openZip } from './zip'
import type { ModManager, ModServerRef } from './ModManager'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'
const GEYSER_API = 'https://download.geysermc.org/v2/projects'
const TOOL_PROJECTS = new Set(['spark', 'chunky', 'bluemap', 'l6YH9Als', 'ohNO6lps', 'swbUV1cr'])
const BEDROCK_PROJECTS = new Set(['geyser', 'floodgate', 'wKkoqHrH', 'bWrNNfkb'])
const STAGE = '.blockpilot-update'
/** Old program files of this many transactions are kept for a manual rollback. */
const KEEP_SNAPSHOTS = 3

type Hash = { algorithm: 'sha512' | 'sha256' | 'sha1' | 'md5'; expected: string }

/** How to fetch the new version of an item (kept in the main process, never sent to the UI). */
interface Plan {
  key: string
  url: string
  fileName: string
  hash?: Hash
  /** The file it replaces (relative to the server folder). */
  replaces?: string
  /** The new file's folder (relative). */
  folder: string
  /** The core jar: the server config's jarFile changes with it. */
  core?: boolean
}

export interface UpdateServer extends ModServerRef {
  id: string
  name: string
  jarFile: string
  pins: string[]
}

/** What the transaction needs from the app; tests give it fakes at this boundary only. */
export interface UpdateHost {
  stop(): Promise<void>
  start(): Promise<void>
  /** Resolves true when the server printed "Done", false when it crashed or took too long. */
  waitOnline(timeoutMs: number): Promise<boolean>
  /** World backup through BackupManager; returns its id. */
  backup(comment: string): Promise<string>
  /** Mod Doctor before the start: an error here means the new set cannot load. */
  doctor(): Promise<string | null>
  setJarFile(jarFile: string): Promise<void>
  freeBytes(dir: string): Promise<number | undefined>
  notify(text: string, ok: boolean): void
  log(line: string): void
  progress(phase: string, step: number, p?: number): void
}

interface Journal {
  tx: string
  state: 'applying' | 'verifying' | 'done'
  /** Applied in order; undone in reverse. Paths relative to the server folder. */
  ops: { from?: string; to: string; kept?: string }[]
  jarFile: { before: string; after: string }
}

const sha = async (file: string, algorithm: string) =>
  new Promise<string>((res, rej) => {
    const h = createHash(algorithm)
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej)
  })

const jarsIn = async (dir: string) => (existsSync(dir) ? (await readdir(dir)).filter((f) => /\.jar$/i.test(f)) : [])

function inside(root: string, rel: string): string {
  const full = resolve(root, rel)
  if (!full.startsWith(resolve(root) + sep)) throw new Error(t("Путь вне папки сервера: {0}", rel))
  return full
}

export class UpdateCenter {
  private plans = new Map<string, Map<string, Plan>>()
  private checks = new Map<string, UpdateCheck>()
  private busy = new Set<string>()

  constructor(
    private readonly mods: ModManager,
    private readonly historyDir: string
  ) {}

  isBusy(serverId: string): boolean {
    return this.busy.has(serverId)
  }

  lastCheck(serverId: string): UpdateCheck | undefined {
    return this.checks.get(serverId)
  }

  // ------------------------------------------------------------------ checking

  /** Asks the official sources what is newer. A source that cannot be reached is reported, never guessed. */
  async check(s: UpdateServer): Promise<UpdateCheck> {
    const items: UpdateItem[] = []
    const plans = new Map<string, Plan>()
    const errors: UpdateCheck['errors'] = []
    const pinned = (key: string) => s.pins.includes(key)

    await this.checkCore(s, items, plans, errors).catch((e) => errors.push({ source: t("Ядро"), message: (e as Error).message }))
    await this.checkMods(s, items, plans, errors).catch((e) => errors.push({ source: 'Modrinth', message: (e as Error).message }))
    await this.checkGeyser(s, items, plans, errors).catch((e) => errors.push({ source: 'GeyserMC', message: (e as Error).message }))

    for (const i of items) {
      i.pinned = pinned(i.key)
      i.auto = i.status === 'update' && !i.pinned && i.missingDependencies.length === 0
    }
    const check: UpdateCheck = { serverId: s.id, checkedAt: Date.now(), items, errors }
    this.plans.set(s.id, plans)
    this.checks.set(s.id, check)
    return check
  }

  private async checkCore(s: UpdateServer, items: UpdateItem[], plans: Map<string, Plan>, errors: UpdateCheck['errors']): Promise<void> {
    const jar = join(s.dir, s.jarFile)
    const base = { key: 'core', category: 'core' as const, file: s.jarFile, currentVersion: s.version, compatibility: `Minecraft ${s.version}`, missingDependencies: [], warnings: [] as string[], pinned: false, auto: false }
    if (s.type === 'paper') {
      const b = await getJson<{ id: number; downloads: Record<string, { name: string; url: string; checksums: { sha256: string } }> }>(
        `https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(s.version)}/builds/latest`
      )
      const dl = b.downloads['server:default']
      if (!dl) throw new Error(t("Нет файла server:default в сборке Paper"))
      const same = existsSync(jar) && (await sha(jar, 'sha256')) === dl.checksums.sha256.toLowerCase()
      items.push({ ...base, name: 'Paper', availableVersion: `${s.version} #${b.id}`, source: 'PaperMC', status: same ? 'latest' : 'update', checksum: 'sha256' })
      if (!same) plans.set('core', { key: 'core', url: dl.url, fileName: dl.name, hash: { algorithm: 'sha256', expected: dl.checksums.sha256 }, replaces: s.jarFile, folder: '', core: true })
      return
    }
    if (s.type === 'purpur') {
      const b = await getJson<{ build: string; md5?: string }>(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(s.version)}/latest`)
      const same = !!b.md5 && existsSync(jar) && (await sha(jar, 'md5')) === b.md5.toLowerCase()
      const warnings = b.md5 ? [] : [t("PurpurMC не дал контрольную сумму этой сборки")]
      items.push({ ...base, name: 'Purpur', availableVersion: `${s.version} #${b.build}`, source: 'PurpurMC', status: same ? 'latest' : b.md5 ? 'update' : 'unknown', checksum: b.md5 ? 'md5' : undefined, warnings })
      if (!same && b.md5)
        plans.set('core', {
          key: 'core',
          url: `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(s.version)}/${encodeURIComponent(b.build)}/download`,
          fileName: s.jarFile,
          hash: { algorithm: 'md5', expected: b.md5 },
          replaces: s.jarFile,
          folder: '',
          core: true
        })
      return
    }
    // vanilla / Fabric / Forge / NeoForge: a newer Minecraft changes the world format, and the loaders are
    // installed by their installers — shown, but tried on a copy first, never swapped in place
    const latest = await this.latestRelease().catch((e) => {
      errors.push({ source: 'Mojang', message: (e as Error).message })
      return undefined
    })
    const newer = latest && latest !== s.version && /^\d/.test(s.version) && compareMc(latest, s.version) > 0
    items.push({
      ...base,
      name: coreName(s.type),
      availableVersion: newer ? latest : undefined,
      source: 'Mojang',
      status: newer ? 'manual' : latest ? 'latest' : 'unknown',
      warnings: newer ? [t("Новая версия Minecraft меняет формат мира и требует совместимых модов. Сначала проверьте её на копии сервера.")] : []
    })
  }

  private async latestRelease(): Promise<string> {
    const m = await getJson<{ latest: { release: string } }>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')
    return m.latest.release
  }

  private async checkMods(s: UpdateServer, items: UpdateItem[], plans: Map<string, Plan>, _errors: UpdateCheck['errors']): Promise<void> {
    const list = await this.mods.list(s.id, s)
    if (!list.length) return
    await this.mods.checkUpdates(s.id, s)
    const found = this.mods.pendingUpdates(s.id)
    const projects = await this.mods.projectsOf(s.id, s)
    const installed = new Set(projects.values())
    const missing = new Set<string>()
    for (const u of found.values()) for (const r of u.requires ?? []) if (!installed.has(r)) missing.add(r)
    const names = missing.size ? await this.projectNames([...missing]).catch(() => new Map<string, string>()) : new Map<string, string>()
    for (const m of list) {
      const key = `${m.folder}/${m.fileName}`
      const project = projects.get(key)
      const u = found.get(key)
      const category: UpdateCategory = project && BEDROCK_PROJECTS.has(project) ? 'bedrock' : project && TOOL_PROJECTS.has(project) ? 'tools' : m.folder === 'plugins' ? 'plugins' : 'mods'
      // plugin servers get Geyser/Floodgate from GeyserMC itself (checkGeyser)
      if (category === 'bedrock' && m.folder === 'plugins' && /geyser|floodgate/i.test(m.fileName)) continue
      const deps = (u?.requires ?? []).filter((r) => !installed.has(r)).map((r) => names.get(r) ?? r)
      items.push({
        key,
        category,
        name: m.name || m.fileName,
        file: key,
        currentVersion: m.version,
        availableVersion: u?.versionNumber,
        source: project ? 'Modrinth' : t("неизвестно"),
        compatibility: u ? `Minecraft ${(u.gameVersions ?? [s.version]).filter((g) => g === s.version).join(', ') || s.version} · ${(u.loaders ?? []).join(', ')}` : `Minecraft ${s.version}`,
        status: u ? 'update' : project ? 'latest' : 'unknown',
        missingDependencies: deps,
        warnings: [...(project ? [] : [t("Файл не найден на Modrinth — обновления не проверяются")]), ...(m.enabled ? [] : [t("Отключён")])],
        pinned: false,
        auto: false,
        checksum: u?.sha1 ? 'sha1' : undefined
      })
      if (u) plans.set(key, { key, url: u.url, fileName: m.enabled ? u.fileName : `${u.fileName}.disabled`, hash: u.sha1 ? { algorithm: 'sha1', expected: u.sha1 } : undefined, replaces: key, folder: m.folder })
    }
  }

  private async projectNames(ids: string[]): Promise<Map<string, string>> {
    const res = await getJson<{ id: string; slug: string; title: string }[]>(`${MODRINTH}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`)
    return new Map(res.flatMap((p) => [[p.id, p.title] as [string, string], [p.slug, p.title] as [string, string]]))
  }

  /** Geyser/Floodgate on plugin servers come from GeyserMC's API: compared by sha256, so a renamed jar still counts. */
  private async checkGeyser(s: UpdateServer, items: UpdateItem[], plans: Map<string, Plan>, _errors: UpdateCheck['errors']): Promise<void> {
    if (!['paper', 'purpur', 'spigot'].includes(s.type)) return
    const files = await jarsIn(join(s.dir, 'plugins'))
    for (const [project, re, label] of [['geyser', /geyser/i, 'Geyser'], ['floodgate', /floodgate/i, 'Floodgate']] as const) {
      const file = files.find((f) => re.test(f))
      if (!file) continue
      const b = await getJson<{ version: string; build: number; downloads: Record<string, { name: string; sha256: string }> }>(`${GEYSER_API}/${project}/versions/latest/builds/latest`)
      const d = b.downloads.spigot
      if (!d || !/^[0-9a-f]{64}$/i.test(d.sha256)) throw new Error(t("GeyserMC не отдал файл для {0}", 'spigot'))
      const same = (await sha(join(s.dir, 'plugins', file), 'sha256')) === d.sha256.toLowerCase()
      const key = `bedrock:${project}`
      items.push({
        key,
        category: 'bedrock',
        name: label,
        file: `plugins/${file}`,
        currentVersion: /-b(\d+)\.jar$/i.exec(file)?.[1] ? `#${/-b(\d+)\.jar$/i.exec(file)![1]}` : undefined,
        availableVersion: `${b.version} #${b.build}`,
        source: 'GeyserMC',
        compatibility: t("Последняя версия Minecraft (старым серверам нужен ViaVersion)"),
        status: same ? 'latest' : 'update',
        missingDependencies: [],
        warnings: [],
        pinned: false,
        auto: false,
        checksum: 'sha256'
      })
      if (!same)
        plans.set(key, {
          key,
          url: `${GEYSER_API}/${project}/versions/${encodeURIComponent(b.version)}/builds/${b.build}/downloads/spigot`,
          fileName: `${project === 'geyser' ? 'Geyser-Spigot' : 'floodgate-spigot'}-${b.version}-b${b.build}.jar`,
          hash: { algorithm: 'sha256', expected: d.sha256 },
          replaces: `plugins/${file}`,
          folder: 'plugins'
        })
    }
  }

  // ------------------------------------------------------------------ applying

  /**
   * Applies the chosen updates as one transaction. Only items of the last check that are compatible updates
   * and not pinned are accepted. Throws with a plain-language reason; on failure the old files are back.
   */
  async apply(s: UpdateServer, keys: string[], host: UpdateHost): Promise<UpdateHistoryEntry> {
    if (this.busy.has(s.id)) throw new Error(t("Обновление этого сервера уже идёт"))
    const check = this.checks.get(s.id)
    const plans = this.plans.get(s.id)
    if (!check || !plans || Date.now() - check.checkedAt > 30 * 60_000) throw new Error(t("Сначала проверьте обновления"))
    const chosen = keys.map((k) => {
      const item = check.items.find((i) => i.key === k)
      const plan = plans.get(k)
      if (!item || !plan) throw new Error(t("Для «{0}» нет найденного обновления — проверьте ещё раз", k))
      if (item.pinned) throw new Error(t("«{0}» закреплён на текущей версии", item.name))
      if (item.status !== 'update') throw new Error(t("«{0}» нельзя обновить здесь", item.name))
      if (item.missingDependencies.length) throw new Error(t("Для «{0}» нужны: {1}", item.name, item.missingDependencies.join(', ')))
      // the file name comes from the source's answer: it must stay a plain name in the component's folder
      if (!/^[\w.+\-() \[\]]+$/.test(plan.fileName) || plan.fileName.startsWith('.') || !/^https:\/\//i.test(plan.url))
        throw new Error(t("Источник вернул недопустимое имя файла для «{0}»", item.name))
      return { item, plan }
    })
    if (!chosen.length) throw new Error(t("Ничего не выбрано"))

    this.busy.add(s.id)
    const tx = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
    const txDir = join(s.dir, STAGE, tx)
    const entry: UpdateHistoryEntry = {
      id: tx,
      at: Date.now(),
      kind: 'update',
      result: 'failed',
      items: chosen.map(({ item, plan }) => ({ key: item.key, name: item.name, from: item.currentVersion, to: item.availableVersion, verified: plan.hash?.algorithm ?? 'none' })),
      canRollback: false
    }
    const wasRunning = s.isRunning()
    let journal: Journal | null = null
    let started = false
    try {
      // 1–3: compatibility was checked above; space for the downloads and the old copies
      host.progress(t("Проверка места на диске…"), 0)
      const sizes = await Promise.all(chosen.map(({ plan }) => (plan.replaces ? stat(inside(s.dir, plan.replaces)).then((x) => x.size, () => 0) : 0)))
      const need = sizes.reduce((a, b) => a + b, 0) * 3 + 50 * 1024 * 1024
      const free = await host.freeBytes(s.dir)
      if (free !== undefined && free < need) throw new Error(t("Не хватает места на диске для обновления: нужно около {0} МБ", Math.ceil(need / 1024 / 1024)))

      // 4: world backup (the world itself is never touched by an update)
      host.progress(t("Резервная копия мира…"), 1)
      entry.backupId = await host.backup(t("Перед обновлением: {0}", chosen.map((c) => c.item.name).join(', ')))

      // 5–7: download into staging, checksum where the source gives one, then check the files
      const stage = join(txDir, 'new')
      for (const [i, { plan, item }] of chosen.entries()) {
        host.progress(t("Загрузка {0}…", item.name), 2, i / chosen.length)
        const dest = join(stage, plan.folder, plan.fileName)
        await mkdir(dirname(dest), { recursive: true })
        await downloadFile(plan.url, dest, plan.hash ? { hash: plan.hash } : {})
        await verifyJar(dest)
      }

      // 8: stop through the normal stop (the world is saved); files of a running server are never replaced
      if (s.isRunning()) {
        host.progress(t("Остановка сервера…"), 3)
        await host.stop()
        if (s.isRunning()) throw new Error(t("Сервер не остановился — обновление не применено"))
      }

      // 9: swap the files, journal first so a crash in between can be undone
      host.progress(t("Замена файлов…"), 4)
      journal = { tx, state: 'applying', ops: [], jarFile: { before: s.jarFile, after: s.jarFile } }
      await this.writeJournal(s.dir, journal)
      for (const { plan } of chosen) {
        const to = posix.join(plan.folder, plan.fileName)
        const op: Journal['ops'][number] = { to }
        if (plan.replaces && existsSync(inside(s.dir, plan.replaces))) {
          op.from = plan.replaces
          op.kept = posix.join(STAGE, tx, 'old', plan.replaces)
          await mkdir(dirname(join(s.dir, op.kept)), { recursive: true })
          journal.ops.push(op)
          await this.writeJournal(s.dir, journal)
          await rename(inside(s.dir, plan.replaces), join(s.dir, op.kept))
        } else {
          journal.ops.push(op)
          await this.writeJournal(s.dir, journal)
        }
        await rename(join(stage, plan.folder, plan.fileName), inside(s.dir, to))
        if (plan.core) journal.jarFile.after = to
      }
      if (journal.jarFile.after !== journal.jarFile.before) await host.setJarFile(journal.jarFile.after)
      journal.state = 'verifying'
      await this.writeJournal(s.dir, journal)

      // 10–11: the new set must load: Mod Doctor, then a real start until "Done"
      host.progress(t("Проверка модов…"), 5)
      const problem = await host.doctor()
      if (problem) throw new Error(t("Mod Doctor: {0}", problem))
      host.progress(t("Запуск сервера и проверка…"), 5)
      await host.start()
      started = true
      if (!(await host.waitOnline(5 * 60_000))) throw new Error(t("Сервер с обновлениями не запустился — возвращаю прежние версии"))
      if (!wasRunning) await host.stop()

      // 12: done — the old files stay for a manual rollback
      journal.state = 'done'
      await this.writeJournal(s.dir, journal)
      await rm(stage, { recursive: true, force: true })
      entry.result = 'ok'
      entry.canRollback = journal.ops.some((o) => o.kept) || journal.ops.length > 0
      host.log(t("Обновлено: {0}", entry.items.map((i) => `${i.name} ${i.to ?? ''}`.trim()).join(', ')))
      host.notify(t("✅ {0}: обновлено — {1}", s.name, entry.items.map((i) => i.name).join(', ')), true)
      await this.pruneSnapshots(s.dir, tx)
      return entry
    } catch (err) {
      entry.message = (err as Error).message
      if (journal) {
        host.progress(t("Возвращаю прежние версии…"), 5)
        try {
          if (started && s.isRunning()) await host.stop()
          await this.undo(s.dir, journal, host)
          entry.result = 'rolled-back'
          if (wasRunning) {
            await host.start()
            if (!(await host.waitOnline(5 * 60_000))) entry.message += ' ' + t("Прежняя версия тоже не запустилась — посмотрите консоль.")
          }
        } catch (undoErr) {
          entry.result = 'failed'
          entry.message += ' ' + t("Откат не удался: {0}. Файлы прежней версии лежат в {1}", (undoErr as Error).message, join(s.dir, STAGE, tx, 'old'))
        }
      } else if (wasRunning && !s.isRunning()) await host.start().catch(() => undefined)
      await rm(join(txDir, 'new'), { recursive: true, force: true }).catch(() => undefined)
      if (!journal) await rm(txDir, { recursive: true, force: true }).catch(() => undefined)
      host.log(t("Обновление не применено: {0}", entry.message))
      host.notify(t("⚠️ {0}: обновление не удалось — {1}", s.name, entry.message), false)
      throw Object.assign(new Error(entry.message), { entry })
    } finally {
      await this.addHistory(s.id, entry).catch(() => undefined)
      this.busy.delete(s.id)
      this.checks.delete(s.id)
      this.plans.delete(s.id)
    }
  }

  /** Puts the journalled files back in reverse order and the old jarFile. Idempotent. */
  private async undo(dir: string, journal: Journal, host: Pick<UpdateHost, 'setJarFile'>): Promise<void> {
    for (const op of [...journal.ops].reverse()) {
      const now = inside(dir, op.to)
      if (op.kept && existsSync(join(dir, op.kept))) {
        if (existsSync(now)) await rm(now, { force: true })
        await mkdir(dirname(inside(dir, op.from!)), { recursive: true })
        await rename(join(dir, op.kept), inside(dir, op.from!))
      } else if (!op.kept && existsSync(now)) await rm(now, { force: true })
    }
    if (journal.jarFile.after !== journal.jarFile.before) await host.setJarFile(journal.jarFile.before)
    await rm(join(dir, STAGE, 'journal.json'), { force: true })
  }

  /** Manual rollback of a finished update: the previous program files come back (the world stays as it is). */
  async rollback(s: UpdateServer, txId: string, host: UpdateHost): Promise<UpdateHistoryEntry> {
    if (this.busy.has(s.id)) throw new Error(t("Обновление этого сервера уже идёт"))
    if (!/^[\w-]+$/.test(txId)) throw new Error(t("Неверный идентификатор"))
    // Acquire synchronously, before the first await: concurrent rollback calls cannot pass this point together.
    this.busy.add(s.id)
    const snap = join(s.dir, STAGE, txId, 'journal.json')
    let journal: Journal | null = null
    try {
      journal = JSON.parse(await readFile(snap, 'utf8')) as Journal
      if (!journal || !Array.isArray(journal.ops) || !journal.jarFile || !['applying', 'verifying', 'done'].includes(journal.state)) throw new Error('Invalid update journal')
    } catch (e) {
      this.busy.delete(s.id)
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(t("Файлы прежней версии для этого обновления не сохранились"))
      throw new Error(t("Журнал обновления повреждён; запуск и откат требуют ручной проверки"))
    }
    const original = (await this.history(s.id).catch(() => [])).find((h) => h.id === txId)
    const entry: UpdateHistoryEntry = { id: `${txId}-rollback`, at: Date.now(), kind: 'rollback', result: 'failed', items: (original?.items ?? []).map((i) => ({ ...i, from: i.to, to: i.from })), canRollback: false }
    const wasRunning = s.isRunning()
    try {
      if (wasRunning) {
        host.progress(t("Остановка сервера…"), 0)
        await host.stop()
        if (s.isRunning()) throw new Error(t("Сервер не остановился — откат не выполнен"))
      }
      host.progress(t("Возвращаю прежние версии…"), 1)
      // the update's own files are kept aside too, so a failed rollback can put them back
      const undoJournal: Journal = { tx: `${txId}-rollback`, state: 'applying', ops: [], jarFile: { before: journal.jarFile.after, after: journal.jarFile.before } }
      await this.writeJournal(s.dir, undoJournal)
      for (const op of [...journal.ops].reverse()) {
        const now = inside(s.dir, op.to)
        if (existsSync(now)) {
          const kept = posix.join(STAGE, txId, 'rolled-back', op.to)
          await mkdir(dirname(join(s.dir, kept)), { recursive: true })
          undoJournal.ops.push({ from: op.to, to: op.from ?? op.to, kept })
          await this.writeJournal(s.dir, undoJournal)
          await rename(now, join(s.dir, kept))
        }
        if (op.kept && op.from) {
          if (!existsSync(join(s.dir, op.kept))) throw new Error(t("Нет сохранённого файла {0}", op.from))
          await rename(join(s.dir, op.kept), inside(s.dir, op.from))
        }
      }
      if (journal.jarFile.after !== journal.jarFile.before) await host.setJarFile(journal.jarFile.before)
      await rm(join(s.dir, STAGE, 'journal.json'), { force: true })
      await rm(snap, { force: true })
      entry.result = 'ok'
      if (wasRunning) {
        await host.start()
        if (!(await host.waitOnline(5 * 60_000))) entry.message = t("Прежняя версия не запустилась — посмотрите консоль.")
      }
      host.notify(t("↩️ {0}: обновление откачено", s.name), true)
      return entry
    } catch (err) {
      entry.message = t("Откат не удался: {0}", (err as Error).message)
      host.notify(t("⚠️ {0}: {1}", s.name, entry.message), false)
      throw Object.assign(new Error(entry.message), { entry })
    } finally {
      await this.addHistory(s.id, entry).catch(() => undefined)
      if (entry.result === 'ok') await this.markRolledBack(s.id, txId).catch(() => undefined)
      this.busy.delete(s.id)
    }
  }

  /**
   * A transaction cut short (crash, power loss) leaves journal.json: put the old files back before the server
   * is used again. Returns what was done, for the log.
   */
  async recover(dir: string, setJarFile: (jar: string) => Promise<void>): Promise<string | null> {
    const file = join(dir, STAGE, 'journal.json')
    let raw: string
    try { raw = await readFile(file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
    let journal: Journal
    try {
      journal = JSON.parse(raw) as Journal
      if (!journal || typeof journal.tx !== 'string' || !/^[\w-]+$/.test(journal.tx) || !Array.isArray(journal.ops) || !journal.jarFile || typeof journal.jarFile.before !== 'string' || typeof journal.jarFile.after !== 'string' || !['applying', 'verifying', 'done'].includes(journal.state)) throw new Error('invalid schema')
      for (const op of journal.ops) {
        if (!op || typeof op.to !== 'string' || (op.from !== undefined && typeof op.from !== 'string') || (op.kept !== undefined && typeof op.kept !== 'string')) throw new Error('invalid operation')
        inside(dir, op.to)
        if (op.from !== undefined) inside(dir, op.from)
        if (op.kept !== undefined) inside(dir, op.kept)
      }
    } catch { throw new Error(t("Журнал обновления повреждён; автоматический запуск запрещён")) }
    if (journal.state === 'done') return null
    await this.undo(dir, journal, { setJarFile })
    await rm(join(dir, STAGE, journal.tx, 'new'), { recursive: true, force: true })
    return t("Прерванное обновление {0} откачено при запуске", journal.tx)
  }

  /** Moves a live journal the recovery could not use aside (for a manual look); returns its new name. */
  async setAsideJournal(dir: string): Promise<string | null> {
    const live = join(dir, STAGE, 'journal.json')
    if (!existsSync(live)) return null
    const kept = join(dir, STAGE, `journal.manual-check-${Date.now()}.json`)
    await rename(live, kept)
    return kept
  }

  private async writeJournal(dir: string, journal: Journal): Promise<void> {
    await mkdir(join(dir, STAGE, journal.tx), { recursive: true })
    const data = JSON.stringify(journal, null, 1)
    const atomicWrite = async (target: string, contents: string) => {
      const temp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      try {
        const handle = await open(temp, 'wx', 0o600)
        try { await handle.writeFile(contents, 'utf8'); await handle.sync() } finally { await handle.close() }
        await rename(temp, target)
      } catch (e) { await rm(temp, { force: true }).catch(() => undefined); throw e }
    }
    // Keep both recovery journal and transaction snapshot durable before proceeding.
    if (journal.state !== 'done') await atomicWrite(join(dir, STAGE, 'journal.json'), data)
    else await rm(join(dir, STAGE, 'journal.json'), { force: true })
    await atomicWrite(join(dir, STAGE, journal.tx, 'journal.json'), data)
  }

  private async pruneSnapshots(dir: string, keep: string): Promise<void> {
    const all = (await readdir(join(dir, STAGE), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    for (const old of all.filter((n) => n !== keep).slice(0, Math.max(0, all.length - KEEP_SNAPSHOTS))) await rm(join(dir, STAGE, old), { recursive: true, force: true })
  }

  // ------------------------------------------------------------------ history

  private historyFile(serverId: string): string {
    return join(this.historyDir, `${serverId.replace(/[^\w-]/g, '')}.json`)
  }

  async history(serverId: string): Promise<UpdateHistoryEntry[]> {
    return JSON.parse(await readFile(this.historyFile(serverId), 'utf8').catch(() => '[]')) as UpdateHistoryEntry[]
  }

  private async addHistory(serverId: string, entry: UpdateHistoryEntry): Promise<void> {
    await mkdir(this.historyDir, { recursive: true })
    const list = [entry, ...(await this.history(serverId))].slice(0, 100)
    await writeFile(this.historyFile(serverId), JSON.stringify(list, null, 1))
  }

  private async markRolledBack(serverId: string, txId: string): Promise<void> {
    const list = (await this.history(serverId)).map((h) => (h.id === txId ? { ...h, canRollback: false } : h))
    await writeFile(this.historyFile(serverId), JSON.stringify(list, null, 1))
  }

  /** Snapshots that still exist on disk decide whether an entry can be rolled back. */
  async historyFor(serverId: string, dir: string): Promise<UpdateHistoryEntry[]> {
    return (await this.history(serverId)).map((h) => ({ ...h, canRollback: h.canRollback && existsSync(join(dir, STAGE, h.id, 'journal.json')) }))
  }
}

/** A downloaded jar must be a readable archive (a truncated or HTML error page is not). */
export async function verifyJar(file: string): Promise<void> {
  const st = await stat(file)
  if (!st.size) throw new Error(t("Загруженный файл пуст: {0}", file))
  try {
    const z = await openZip(file)
    const n = z.entries.size
    z.close()
    if (!n) throw new Error('empty')
  } catch {
    throw new Error(t("Загруженный файл повреждён (это не jar-архив): {0}", file.split(/[\\/]/).pop() ?? file))
  }
}

function coreName(type: ServerType): string {
  return { vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', spigot: 'Spigot', paper: 'Paper', purpur: 'Purpur', unknown: t("Ядро") }[type]
}

export function compareMc(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number(x) || 0)
  const pb = b.split(/[.-]/).map((x) => Number(x) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}
