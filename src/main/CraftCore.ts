// Wires all core modules together. Has no Electron dependency — Electron specifics
// (dialogs, shell, window) live in ipc.ts / index.ts, which lets tests drive the core directly.
import { analyze, readSessions, sessionsFile } from './core/PlayerAnalytics'
import { plainNetworkError, downloadFile } from './core/http'
import { planMigration, restoreProgram, snapshotProgram } from './core/VersionMigration'
import { serverTemplate } from '@shared/templates'
import { installFromCatalog } from './core/Catalog'
import { DriveBackups, DRIVE_DEFAULTS, googleApp } from './core/DriveBackups'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, totalmem } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { installPackToMinecraft, minecraftDir, type PlayerInstallResult } from './core/PlayerPack'
import { buildClientPack, detectLoaderVersion } from './core/ClientPack'
import type {
  PlayerAnalytics as PlayerAnalyticsData,
  MigrationPlan,
  MigrationResult,
  PlayerPackInfo,
  ServerPack,
  AdminLists,
  AppSettings,
  BackupSettings,
  BackupInfo,
  BackupStatus,
  ServerRuntimeState,
  ToolId,
  CloudStatus,
  CatalogType,
  JavaInstall,
  CommandResult,
  CloneInput,
  ClonePlan,
  CraftEvents,
  CreateServerInput,
  GameruleValue,
  NewServerInput,
  PlayerAction,
  ServerConfig,
  ServerSummary,
  ServerType,
  WatchdogStatus,
  UpdateCenterStatus,
  UpdateHistoryEntry
} from '@shared/types'
import { plusActive, type ProtectionAlert } from '@shared/types'
import type { LogEvent } from './core/LogParser'
import { DEFAULT_BACKUP_SETTINGS, isModdedServer, isPluginServer, recommendedJavaFor } from '@shared/minecraft'
import { JsonStore } from './core/Store'
import { saveAllCommand, ManagedServer, ServerProcessManager } from './core/ServerProcessManager'
import { offlineUuid, PlayerTracker } from './core/PlayerTracker'
import { PlayerRollback } from './core/PlayerRollback'
import { AreaRollback } from './core/AreaRollback'
import { ResourceGuard } from './core/ResourceGuard'
import { AuditLog } from './core/AuditLog'
import { renameSync, existsSync as existsSyncAudit } from 'node:fs'
import { parse as parsePath } from 'node:path'
import { ResourceMonitor } from './core/ResourceMonitor'
import { ModManager, type ModServerRef } from './core/ModManager'
import { ModFixer } from './core/ModFixer'
import { TunnelService } from './core/TunnelService'
import { ItemIcons } from './core/ItemIcons'
import { Secrets } from './core/Secrets'
import { geyserPort } from './core/NetworkHelper'
import { UpdateCenter, type UpdateHost, type UpdateServer } from './core/UpdateCenter'
import { pingMinecraft, Watchdog } from './core/Watchdog'
import { pingPublic } from './core/publicPing'
import { ModScanner } from './core/ModScanner'
import {
  abortError,
  assertWritable,
  copyTree,
  destinationProblem,
  freeBytes,
  freePort,
  freeUdpPort,
  newRconPassword,
  placeCopy,
  retargetJar,
  rewriteSourcePaths,
  scanSource,
  setGeyserPort,
  spaceNeeded,
  uniqueFolder,
  writeIdentity
} from './core/ServerClone'
import { SleepService, normalizeSleep } from './core/SleepService'
import { ensureFloodgateAuth } from './core/Bedrock'
import { exportWorldToSaves, exportWorldZip, importWorld, readLevel, savesRoots } from './core/WorldTransfer'
import { findWorlds } from './core/BackupManager'
import { TelegramService, escapeHtml, type TelegramProtect } from './core/TelegramService'
import { EventEmitter } from 'node:events'
import { Scheduler, isValidTime } from './core/Scheduler'
import { TOOL_PROJECTS, acceptBluemapDownload, chunkyCommands, dimensionDirs, mirrorBackups, sparkUrl, toolsStatus } from './core/ServerTools'
import { diagnoseLog, latestCrashReport, loaderOf, summarize } from './core/ModDoctor'
import { findBrokenConfigs, setAsideConfigs } from './core/ConfigCheck'
import { BackupManager, type BackupTarget } from './core/BackupManager'
import { FileManager } from './core/FileManager'
import { GeoIpService } from './core/GeoIp'
import { readPropertiesFile, writePropertiesFile } from './core/ConfigParser'
import { readNbtTree, writeNbtTree } from './core/NbtTree'
import { downloadCurseForgeModpack, inspectCfPack, installCurseForgePack, type CfPackDownload, type ManualMod } from './core/CurseForgeModpack'
import { WIPE_COUNTDOWN_MS, everyoneDead, isDead, moveToGraveyard, newRun, offlineDead, participants, pruneGraveyard, runSummary } from './core/HardcoreRun'
import { installServerSoftware, writeEula } from './core/ServerCatalog'
import { downloadModpack, inspectMrpack, installMrpack } from './core/Modpack'
import { env } from './core/env'
import { NetworkService } from './core/NetworkService'
import { ensureJava, javaRequirement } from './core/JavaInstaller'
import { t as tr } from '@shared/i18n'

export const DEFAULT_SETTINGS: AppSettings = {
  geoIpEnabled: true,
  backupRoot: '',
  stopTimeoutSec: 90,
  confirmOnQuit: true,
  afkMinutes: 5,
  language: 'auto'
}

export type Emit = <E extends keyof CraftEvents>(event: E, payload: CraftEvents[E]) => void

const NAME_RE = /^[A-Za-z0-9_.*-]{1,40}$/
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/

function checkName(name: string): string {
  if (!NAME_RE.test(name)) throw new Error(tr(tr("Недопустимый ник: {0}"), name))
  return name
}

function oneLine(text: string | undefined): string {
  return (text ?? '').replace(/[\r\n]+/g, ' ').trim()
}

function withReason(base: string, reason?: string): string {
  const r = oneLine(reason)
  return r ? `${base} ${r}` : base
}

export function actionToCommands(a: PlayerAction, type: ServerType): string[] {
  switch (a.type) {
    case 'kick':
      return [withReason(`kick ${checkName(a.player)}`, a.reason)]
    case 'ban':
      return [withReason(`ban ${checkName(a.player)}`, a.reason)]
    case 'ban-ip': {
      const target = a.target.trim()
      if (!NAME_RE.test(target) && !IP_RE.test(target)) throw new Error(tr(tr("Укажите ник или IP")))
      return [withReason(`ban-ip ${target}`, a.reason)]
    }
    case 'pardon':
      return [`pardon ${checkName(a.player)}`]
    case 'pardon-ip':
      if (!IP_RE.test(a.ip)) throw new Error(tr(tr("Неверный IP")))
      return [`pardon-ip ${a.ip}`]
    case 'op':
      return [`op ${checkName(a.player)}`]
    case 'deop':
      return [`deop ${checkName(a.player)}`]
    case 'whitelist-add':
      return [`whitelist add ${checkName(a.player)}`]
    case 'whitelist-remove':
      return [`whitelist remove ${checkName(a.player)}`]
    case 'mute':
      if (!isPluginServer(type))
        throw new Error(tr(tr("В ванильном Minecraft нет мута. Нужен плагин (EssentialsX, LiteBans) на Paper/Spigot/Purpur.")))
      return [withReason(`mute ${checkName(a.player)}`, a.reason)]
    case 'unmute':
      if (!isPluginServer(type)) throw new Error(tr(tr("Нужен плагин мута (EssentialsX, LiteBans).")))
      return [`unmute ${checkName(a.player)}`]
    case 'kill':
      return [`kill ${checkName(a.player)}`]
    case 'clear': {
      const item = a.item?.trim()
      if (item && !/^[a-z0-9_:.-]+$/i.test(item)) throw new Error(tr(tr("Неверный ID предмета")))
      return [`clear ${checkName(a.player)}${item ? ` ${item}` : ''}`]
    }
    case 'gamemode':
      return [`gamemode ${a.mode} ${checkName(a.player)}`]
    case 'tp-to-player':
      return [`tp ${checkName(a.player)} ${checkName(a.target)}`]
    case 'tp-player-here':
      return [`tp ${checkName(a.target)} ${checkName(a.player)}`]
    case 'tp-coords': {
      const nums = [a.x, a.y, a.z]
      if (nums.some((n) => !Number.isFinite(n))) throw new Error(tr(tr("Неверные координаты")))
      const tp = `tp ${checkName(a.player)} ${a.x} ${a.y} ${a.z}`
      if (a.dimension && !/^[a-z0-9_:]+$/.test(a.dimension)) throw new Error(tr(tr("Неверное измерение")))
      return [a.dimension ? `execute in ${a.dimension} run ${tp}` : tp]
    }
    case 'give': {
      const item = a.item.trim().toLowerCase()
      if (!/^[a-z0-9_:.-]+$/.test(item)) throw new Error(tr(tr("Неверный ID предмета")))
      const count = Math.max(1, Math.min(6400, Math.floor(a.count || 1)))
      return [`give ${checkName(a.player)} ${item.includes(':') ? item : `minecraft:${item}`} ${count}`]
    }
    case 'message':
      return [`tell ${checkName(a.player)} ${oneLine(a.text)}`]
    case 'heal':
      return [
        `effect give ${checkName(a.player)} minecraft:instant_health 1 4 true`,
        `effect give ${a.player} minecraft:saturation 1 20 true`
      ]
  }
}

interface ServersFile {
  servers: ServerConfig[]
}

export interface CoreOptions {
  dataDir: string
  emit: Emit
  /** Default parent folder for servers created by the wizard (e.g. Documents/BlockPilot Servers). */
  serversDir?: string
  logger?: { info(m: string): void; warn(m: string): void; error(m: string, e?: unknown): void }
  /** Licence state (BlockPilot Cloud). Absent = unlimited. */
  license?: () => CloudStatus
  /** Opens a link in the default browser (playit.gg claim page). */
  openUrl?: (url: string) => void
  /** Encrypts secrets at rest (Telegram bot token) with the OS keychain. */
  protect?: TelegramProtect
}

const CATALOG_LABELS: Record<CatalogType, string> = {
  vanilla: 'Vanilla',
  paper: 'Paper',
  purpur: 'Purpur',
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge'
}

/**
 * The value from a `gamerule <name>` reply. Up to 1.21.10: "Gamerule keepInventory is currently set to: false";
 * 26.x: "Game rule keep_inventory is currently set to false". An unknown rule gets an error text: null.
 */
export function parseGameruleValue(reply: string): string | null {
  const m = /is (?:currently|now|already) set to:?\s*([^\s.]+)/i.exec(reply)
  return m ? m[1] : null
}

/** Width and height from a PNG header, or null when it is not a PNG. */
export function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || png.toString('latin1', 1, 4) !== 'PNG' || png.toString('latin1', 12, 16) !== 'IHDR') return null
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/**
 * Every file that says whether a world is hardcore: level.dat of the world (and of Bukkit's _nether/_the_end
 * folders), and on Paper/Purpur 26.x each dimension's data/paper/level_overrides.dat, which wins over level.dat.
 */
export async function worldHardcoreFiles(serverDir: string, levelName: string): Promise<string[]> {
  const out: string[] = []
  for (const w of [levelName, `${levelName}_nether`, `${levelName}_the_end`]) {
    const f = join(serverDir, w, 'level.dat')
    if (existsSync(f)) out.push(f)
  }
  const dims = join(serverDir, levelName, 'dimensions')
  for (const ns of await readdir(dims).catch(() => [] as string[]))
    for (const dim of await readdir(join(dims, ns)).catch(() => [] as string[])) {
      const f = join(dims, ns, dim, 'data', 'paper', 'level_overrides.dat')
      if (existsSync(f)) out.push(f)
    }
  return out
}

/**
 * Sets hardcore in level.dat (and hard difficulty when on), written next to it and swapped in.
 * 26.x keeps both in Data.difficulty_settings (difficulty as a word); older versions in Data.hardcore
 * and Data.Difficulty (a number). A field in the wrong place is dropped by the server on its next save.
 */
export async function setLevelHardcore(levelDat: string, on: boolean): Promise<void> {
  const { name, root } = readNbtTree(await readFile(levelDat))
  // level.dat has "Data"; Paper's per-dimension level_overrides.dat has "data"
  const data = root.value.get('Data') ?? root.value.get('data')
  if (!data || data.type !== 10) throw new Error(tr(tr("Не удалось прочитать level.dat мира")))
  const settings = data.value.get('difficulty_settings')
  if (settings?.type === 10) {
    settings.value.set('hardcore', { type: 1, value: on ? 1 : 0 })
    if (on) settings.value.set('difficulty', { type: 8, value: 'hard' })
  } else {
    data.value.set('hardcore', { type: 1, value: on ? 1 : 0 })
    if (on) data.value.set('Difficulty', { type: 1, value: 3 })
  }
  await writeFile(`${levelDat}.tmp`, writeNbtTree(root, name))
  await rename(`${levelDat}.tmp`, levelDat)
}

/** Runs `fn` up to `tries` times with a growing pause (file locks that Windows lets go of a moment later). */
async function retry(fn: () => Promise<void>, tries: number): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (i >= tries) throw e
      await new Promise((r) => setTimeout(r, 700 * i))
    }
  }
}

export class CraftCore {
  readonly settings: JsonStore<AppSettings>
  readonly serversStore: JsonStore<ServersFile>
  readonly processes: ServerProcessManager
  readonly monitor = new ResourceMonitor()
  readonly guard: ResourceGuard
  /** One journal for the app, the 24/7 panel, Telegram and system events (audit.jsonl in the data folder). */
  readonly audit: AuditLog
  /** Latest Java process memory per server (MB) and whether this run hit OutOfMemoryError. */
  private javaMem = new Map<string, number>()
  private oom = new Set<string>()
  readonly mods = new ModManager()
  readonly modScanner: ModScanner
  /** Machine-level malware traces are reported once per run. */
  private hostWarned = false
  readonly doctor = new ModFixer(this.mods)
  readonly updates: UpdateCenter
  readonly watchdog: Watchdog
  /** Scheduled / Telegram restarts in progress: the Watchdog leaves those servers alone. */
  private plannedRestart = new Set<string>()
  /** Servers whose program files are being replaced right now: they must not start. */
  private updateLocked = new Set<string>()
  /** Persisted fail-closed state: a server with an uncertain update recovery must never auto-start. */
  private updateRecoveryRequired = new Map<string, string>()
  /** Interrupted updates are undone before any server starts. */
  private recovered: Promise<void> = Promise.resolve()
  readonly tunnel: TunnelService
  readonly itemIcons: ItemIcons
  readonly secrets: Secrets
  /** Copies of backups in the user's Google Drive. */
  readonly drive: DriveBackups
  readonly telegram: TelegramService
  /** Every event the core emits, for in-process listeners (Telegram notifications). */
  readonly bus = new EventEmitter()
  readonly scheduler: Scheduler
  readonly files = new FileManager()
  readonly geo = new GeoIpService()
  readonly backups: BackupManager
  readonly network = new NetworkService()
  readonly sleep: SleepService
  private trackers = new Map<string, PlayerTracker>()
  private rollbacks = new Map<string, PlayerRollback>()
  private areaRollbacks = new Map<string, AreaRollback>()

  constructor(private opts: CoreOptions) {
    const outer = opts.emit
    this.opts = opts = {
      ...opts,
      emit: ((e, p) => {
        outer(e, p)
        this.bus.emit(e, p)
      }) as Emit
    }
    const settingsExisted = existsSync(join(opts.dataDir, 'settings.json'))
    this.settings = new JsonStore<AppSettings>(join(opts.dataDir, 'settings.json'), DEFAULT_SETTINGS)
    this.serversStore = new JsonStore<ServersFile>(join(opts.dataDir, 'servers.json'), { servers: [] })
    this.markOnboarding(settingsExisted)
    this.geo.enabled = this.settings.get().geoIpEnabled
    this.updates = new UpdateCenter(this.mods, join(opts.dataDir, 'updates'))
    this.modScanner = new ModScanner(join(opts.dataDir, 'mod-scan-cache.json'))
    this.watchdog = new Watchdog({
      dataDir: opts.dataDir,
      start: (id) => this.startServer(id, { skipModCheck: true, by: 'watchdog' }),
      maintenance: (id) => this.maintenanceOf(id),
      isSleeping: (id) => this.sleep?.isSleeping(id) ?? false,
      probe: async (w) => pingMinecraft(await this.server(w.id).localHost().catch(() => '127.0.0.1'), w.state.port),
      notify: (text, kind) => this.telegram.notify(escapeHtml(text), kind),
      log: (id, line) => this.processes.all().find((s) => s.id === id)?.systemLine(line)
    })
    this.itemIcons = new ItemIcons(join(opts.dataDir, 'item-icons'))
    this.secrets = new Secrets(join(opts.dataDir, 'secrets.json'), opts.protect)
    this.tunnel = new TunnelService(join(opts.dataDir, 'tools'), this.secrets, { openUrl: opts.openUrl, probe: async (address) => (await pingPublic(address)).ok })
    this.tunnel.on('status', (st) => opts.emit('tunnel', st))
    this.tunnel.on('running', () => this.verifyTunnel())
    this.telegram = new TelegramService(
      join(opts.dataDir, 'telegram.json'),
      {
        servers: () => this.processes.all().map((s) => ({ id: s.id, name: s.config.name, status: s.state.status, players: s.state.playersOnline, maxPlayers: s.state.maxPlayers })),
        start: (id) => this.startServer(id),
        stop: (id) => this.stopServer(id),
        restart: (id) =>
          this.planned(id, async () => {
            const s = this.server(id)
            if (s.isRunning()) await s.stop()
            await this.startServer(id, { skipModCheck: true })
          }),
        bridgeAllowed: () => plusActive(this.opts.license?.()),
        cancelWipe: async (id) => this.cancelHardcoreWipe(id),
        audit: (e) => this.audit?.add({ ...e, source: 'telegram', category: e.category ?? 'server' }),
        chatToGame: async (from, text) => {
          const clean = text.replace(/[\u0000-\u001f\u007f\u00a7]/g, ' ').trim().slice(0, 256)
          if (!clean) return 0
          const json = JSON.stringify(['', { text: '[TG] ', color: 'aqua' }, { text: `${from}: `, color: 'gray' }, { text: clean }])
          let n = 0
          for (const s of this.processes.all()) {
            if (s.state.status !== 'online') continue
            if ((await s.exec(`tellraw @a ${json}`, 'rcon').catch(() => ({ ok: false }))).ok) n++
          }
          return n
        }
      },
      opts.protect
    )
    void this.telegram.load()
    this.wireTelegram()
    this.scheduler = new Scheduler({
      servers: () => this.processes.all().map((s) => ({ id: s.id, schedule: s.config.schedule, running: s.state.status === 'online' })),
      say: async (id, text) => void (await this.server(id).silent(`say ${text}`)),
      command: async (id, command) => void (await this.server(id).silent(command)),
      backup: async (id) => void (await this.backups.createBackup(id, 'auto', 'before scheduled restart')),
      restart: (id) =>
        this.planned(id, async () => {
          const s = this.server(id)
          await s.stop()
          await this.startServer(id, { skipModCheck: true })
        }),
      log: (id, text) => this.processes.all().find((s) => s.id === id)?.systemLine(text)
    })
    this.scheduler.start()
    // mirror finished backups into a synced folder
    this.bus.on('backups:changed', ({ serverId }: { serverId: string }) => {
      const mirror = this.settings.get().backupMirror
      const s = this.processes.all().find((x) => x.id === serverId)
      if (!mirror || !s) return
      mirrorBackups(this.backupRoot(), serverId, s.config.name, mirror).catch((e) => this.opts.logger?.error('Backup mirror failed', e))
    })
    this.processes = new ServerProcessManager({
      stopTimeoutSec: () => this.settings.get().stopTimeoutSec,
      crashHandled: (id) => this.watchdog.handlesCrashes(this.server(id)),
      // the classic autoRestart after a crash goes through the full start (not a manual start: counters stay)
      autoStart: (id) => {
        this.audit.add({ action: 'server.autorestart', source: 'system', serverId: id, ok: true, detail: 'after a crash' })
        return this.startServer(id, { skipModCheck: true, by: 'watchdog' })
      },
      startBlocked: (id) =>
        this.cloneLocked.has(id)
          ? tr(tr("Сервер сейчас копируется — запустите его, когда копирование закончится"))
          : this.backups.isRestoring(id)
            ? tr(tr("Идёт восстановление из бэкапа — сервер можно будет запустить, когда оно закончится"))
            : this.updateRecoveryRequired.has(id)
            ? tr(tr("Запуск заблокирован: прерванное обновление не удалось откатить ({0}). Проверьте файлы и разрешите запуск во вкладке «Обновления».", this.updateRecoveryRequired.get(id)!))
            : this.updateLocked.has(id)
              ? tr(tr("Идёт обновление сервера — он запустится сам, когда файлы будут заменены"))
              : undefined,
      onConfigChange: (cfg) => {
        void this.persistConfig(cfg)
        this.emitServers()
      }
    })
    this.backups = new BackupManager(() => this.backupRoot())
    this.processes.on('state', (st) => opts.emit('server:state', st))
    this.processes.on('log', (id: string, lines) => opts.emit('server:log', { serverId: id, lines }))
    this.monitor.on('sample', (id: string, sample, memMaxMB: number) => {
      this.javaMem.set(id, sample.memMB)
      opts.emit('server:stats', { serverId: id, sample, memMaxMB })
    })
    // the 24/7 panel kept its journal in web-audit.jsonl: it becomes the shared one
    const auditFile = join(opts.dataDir, 'audit.jsonl')
    for (const [a, b] of [['web-audit.jsonl', 'audit.jsonl'], ['web-audit.jsonl.1', 'audit.jsonl.1']])
      try {
        if (existsSyncAudit(join(opts.dataDir, a)) && !existsSyncAudit(join(opts.dataDir, b))) renameSync(join(opts.dataDir, a), join(opts.dataDir, b))
      } catch {
        /* keep the old file, start a new journal */
      }
    this.audit = new AuditLog(auditFile)
    this.audit.nameOf = (id) => this.processes.all().find((s) => s.id === id)?.config.name
    this.guard = new ResourceGuard({
      settings: () => this.settings.get().protection,
      paths: () => {
        const disk = (p: string, fallback: string) => (process.platform === 'win32' ? tr("диск {0}", parsePath(p).root.replace(/\\$/, '')) : fallback)
        return [{ path: this.backupRoot(), label: disk(this.backupRoot(), tr("бэкапы")) }, ...this.processes.all().map((s) => ({ path: s.dir, label: disk(s.dir, s.config.name) }))]
      },
      servers: () =>
        this.processes.all().map((s) => ({
          id: s.id,
          name: s.config.name,
          running: s.isRunning(),
          memMB: s.isRunning() ? (this.javaMem.get(s.id) ?? null) : null,
          memMaxMB: s.config.memoryMaxGB * 1024,
          fixedHeap: s.config.memoryMinGB >= s.config.memoryMaxGB,
          oom: this.oom.has(s.id)
        }))
    })
    this.guard.on('status', (st) => opts.emit('protection', st))
    this.guard.on('alert', (a: ProtectionAlert) => {
      opts.emit('toast', { kind: a.level === 'critical' ? 'error' : 'warning', title: a.title, message: a.detail })
      if (a.level === 'critical') void this.telegram.notify(`🚨 <b>${escapeHtml(a.title)}</b>\n${escapeHtml(a.detail)}`, 'crash')
      this.audit.add({ action: 'system.resources', source: 'system', category: 'system', serverId: a.serverId, ok: true, result: a.level === 'critical' ? 'failed' : 'warning', detail: a.title })
    })
    this.guard.start()
    this.backups.on('status', (st) => opts.emit('backup:status', st))
    this.backups.on('changed', (id: string) => opts.emit('backups:changed', { serverId: id }))
    this.drive = new DriveBackups({
      app: googleApp(),
      refreshToken: () => this.secrets.get('gdrive'),
      server: (id) => {
        const s = this.processes.all().find((x) => x.id === id)
        return s ? { name: s.config.name } : undefined
      },
      settings: () => ({ ...DRIVE_DEFAULTS, ...this.settings.get().drive }),
      manualDir: (id) => this.backups.manualDir(id),
      log: (id, text) => this.processes.all().find((s) => s.id === id)?.systemLine(text),
      onAuthLost: () => void this.secrets.set('gdrive', undefined)
    })
    this.drive.on('status', (st) => opts.emit('drive:status', st))
    this.backups.on('created', (id: string, b: BackupInfo) => this.drive.onBackupCreated(id, b))
    // world saving could not be turned back on after a hot backup: the owner must know right away
    this.backups.on('critical', ({ serverId, message }: { serverId: string; message: string }) => this.audit.add({ action: 'backup.save-on', source: 'system', serverId, ok: false, error: message }))
    this.backups.on('critical', ({ serverId, message }: { serverId: string; message: string }) => void this.telegram.notify(`🚨 <b>${escapeHtml(this.processes.all().find((s) => s.id === serverId)?.config.name ?? serverId)}</b>: ${escapeHtml(message)}`, 'crash'))
    for (const cfg of this.serversStore.get().servers) this.attach(this.normalize(cfg))
    this.recovered = this.recoverUpdates()
    this.sleep = new SleepService({
      servers: () =>
        this.processes.all().map((s) => ({ id: s.id, name: s.config.name, sleep: s.config.sleep, status: s.state.status, players: s.state.playersOnline, maxPlayers: s.state.maxPlayers })),
      endpoint: async (id) => {
        const s = this.server(id)
        const props = await s.properties().catch(() => ({}) as Record<string, string>)
        return { port: Number(props['server-port']) || s.state.port || 25565, host: props['server-ip']?.trim() || undefined }
      },
      stop: async (id) => {
        const s = this.server(id)
        await s.stop()
        await s.waitForExit()
      },
      start: (id) => this.startServer(id, { skipModCheck: true }),
      setSleeping: (id, sleeping) => {
        this.server(id).setState({ sleeping })
        this.emitServers()
      },
      log: (id, text) => this.processes.all().find((s) => s.id === id)?.systemLine(text),
      notify: (text) => void this.telegram.notify(text, 'startStop')
    })
    this.sleep.start()
  }

  backupRoot(): string {
    return this.settings.get().backupRoot || join(this.opts.dataDir, 'backups')
  }

  private normalize(cfg: ServerConfig): ServerConfig {
    return {
      ...cfg,
      memoryMinGB: cfg.memoryMinGB ?? 0,
      jvmArgs: cfg.jvmArgs ?? '',
      serverArgs: cfg.serverArgs ?? 'nogui',
      autoRcon: cfg.autoRcon ?? true,
      autoRestart: cfg.autoRestart ?? false,
      icon: cfg.icon ?? 'grass',
      backup: { ...DEFAULT_BACKUP_SETTINGS, ...(cfg.backup ?? {}) },
      sleep: normalizeSleep(cfg.sleep),
      schedule: cfg.schedule
        ? {
            restartEnabled: !!cfg.schedule.restartEnabled && isValidTime(cfg.schedule.restartTime),
            restartTime: isValidTime(cfg.schedule.restartTime ?? '') ? cfg.schedule.restartTime : '05:00',
            warnPlayers: cfg.schedule.warnPlayers !== false,
            backupBeforeRestart: cfg.schedule.backupBeforeRestart !== false,
            commands: (cfg.schedule.commands ?? []).filter((c) => isValidTime(c.time) && c.command?.trim()).slice(0, 20).map((c) => ({ time: c.time, command: c.command.trim().slice(0, 300) }))
          }
        : undefined
    }
  }

  private attach(cfg: ServerConfig): ManagedServer {
    const s = this.processes.add(cfg)
    void this.watchdog.watch(s)
    // resource protection: a Java OutOfMemoryError in this run's log is a critical warning until the next start
    s.on('log', (lines: { text: string }[]) => {
      if (lines.some((l) => /java\.lang\.OutOfMemoryError/.test(l.text))) this.oom.add(s.id)
    })
    s.on('state', () => {
      if (s.state.status === 'starting') this.oom.delete(s.id)
      if (!s.isRunning()) this.javaMem.delete(s.id)
    })
    // the tunnel leads to this server: its public address is checked again when the server comes up or goes away
    let wasOnline = false
    s.on('state', () => {
      const online = s.state.status === 'online'
      if (online === wasOnline) return
      wasOnline = online
      const st = this.tunnel.get()
      if (st.state === 'running' && st.port === s.state.port) this.verifyTunnel()
    })
    // hardcore runs: a death is a hint to check whether everyone is dead; a leave can complete it too
    s.on('log-event', (ev: LogEvent) => {
      if (ev.kind === 'death') void this.onHardcoreDeath(s.id, ev.name, ev.message)
      else if (ev.kind === 'leave') this.scheduleHardcoreCheck(s.id)
    })
    // the server stopped or crashed during the countdown: nothing is wiped (fail safe)
    s.on('state', () => {
      if (s.state.status !== 'online' && this.wipeTimers.has(s.id)) this.cancelHardcoreWipe(s.id)
    })
    // chat bridge: game chat to the linked Telegram chat (the service checks the subscription and the switch)
    s.on('log-event', (ev: LogEvent) => {
      if (ev.kind !== 'chat') return
      const several = this.processes.all().filter((x) => x.state.status === 'online').length > 1
      this.telegram.bridgeOut(several ? s.config.name : undefined, ev.name, ev.message)
    })
    const tracker = new PlayerTracker(s, {
      geo: this.geo,
      historyFile: join(this.opts.dataDir, 'players', `${cfg.id}.json`),
      afkMinutes: () => this.settings.get().afkMinutes
    })
    tracker.on('changed', async () => {
      try {
        this.opts.emit('players:changed', { serverId: s.id, players: await tracker.list() })
      } catch {
        /* folder unavailable */
      }
    })
    this.trackers.set(cfg.id, tracker)
    this.monitor.track(s)
    const target: BackupTarget = {
      id: cfg.id,
      get dir() {
        return s.config.directory
      },
      get name() {
        return s.config.name
      },
      get version() {
        return s.config.version
      },
      get settings() {
        return s.config.backup
      },
      isRunning: () => s.isRunning(),
      isOnline: () => s.state.status === 'online',
      command: (c) => s.silent(c),
      saveAll: (ms) => s.saveAll(true, ms),
      log: (t) => s.systemLine(t)
    }
    this.backups.register(target)
    let wasRunning = false
    let startedAt = Date.now()
    s.on('state', (st: { status: string }) => {
      if (st.status === 'starting' && !wasRunning) {
        startedAt = Date.now()
        if (s.state.diagnosis) s.setState({ diagnosis: undefined })
        void this.network.onServerStarting(s)
        this.opts.logger?.info(`Server starting (${s.config.type} ${s.config.version}, java ${s.config.javaPath})`)
      }
      wasRunning = st.status === 'starting' || st.status === 'online' || st.status === 'stopping'
    })
    s.on('exited', ({ crashed }: { crashed: boolean }) => {
      // a sleeping server keeps its router mapping: friends wake it through the same address
      if (crashed || !this.sleep?.isSleepStop(s.id)) void this.network.onServerStopped(s)
      const tag = `${s.config.type} ${s.config.version}`
      if (crashed) this.opts.logger?.error(`Server crashed (${tag}): ${s.state.lastError ?? `exit ${s.state.lastExitCode}`}`)
      else this.opts.logger?.info(`Server stopped (${tag})`)
      if (crashed) void this.diagnose(s, startedAt)
      if (crashed)
        this.opts.emit('toast', {
          kind: 'error',
          title: tr(tr("{0}: сервер упал"), s.config.name),
          message: s.state.lastError ?? tr(tr("Проверьте консоль"))
        })
    })
    return s
  }

  private async persistConfig(cfg: ServerConfig): Promise<void> {
    await this.serversStore.update((d) => ({
      servers: d.servers.some((x) => x.id === cfg.id) ? d.servers.map((x) => (x.id === cfg.id ? cfg : x)) : [...d.servers, cfg]
    }))
  }

  server(id: string): ManagedServer {
    return this.processes.get(id)
  }

  tracker(id: string): PlayerTracker {
    const t = this.trackers.get(id)
    if (!t) throw new Error(tr(tr("Сервер не найден")))
    return t
  }

  modRef(id: string): ModServerRef {
    const s = this.server(id)
    return { dir: s.dir, type: s.config.type, version: s.config.version, isRunning: () => s.isRunning() }
  }

  async summary(s: ManagedServer): Promise<ServerSummary> {
    return { config: s.config, state: s.state, iconDataUrl: await s.iconDataUrl() }
  }

  async summaries(): Promise<ServerSummary[]> {
    const order = this.serversStore.get().servers.map((c) => c.id)
    const list = this.processes.all().sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    return Promise.all(list.map((s) => this.summary(s)))
  }

  emitServers(): void {
    void this.summaries().then((l) => this.opts.emit('servers:changed', l))
  }

  /** CurseForge API key: the user's own, else the one the official build carries. */
  curseforgeKey(): string | undefined {
    return this.secrets.get('curseforge') || import.meta.env.MAIN_VITE_CURSEFORGE_KEY || undefined
  }

  /** Throws when the licence does not allow adding one more server (limit) or using the app (ban). */
  checkLicense(adding: boolean): void {
    const lic = this.opts.license?.()
    if (!lic) return
    if (lic.mode === 'needs-consent') throw new Error(tr(tr("[CONSENT] Сначала примите условия использования BlockPilot")))
    if (lic.banned) throw new Error(tr(tr("[BANNED] Доступ заблокирован администратором{0}"), lic.banReason ? `: ${lic.banReason}` : ''))
    const count = this.processes.all().length
    if (adding && lic.maxServers !== null && count >= lic.maxServers)
      throw new Error(tr(tr("[LIMIT] Достигнут лимит серверов: {0} из {1}. Увеличьте лимит в Telegram-боте (Настройки → Аккаунт)."), count, lic.maxServers))
  }

  /** Start with a licence check (bans block starting servers) and a mod check for modded servers. */
  /** Servers in the middle of startServer (its checks can take a while): a second start is refused. */
  private startingNow = new Set<string>()

  async startServer(id: string, opts: { skipModCheck?: boolean; by?: 'user' | 'watchdog' } = {}): Promise<void> {
    if (this.startingNow.has(id)) throw new Error(`[RUNNING] ${tr(tr("Сервер уже запускается"))}`)
    this.startingNow.add(id)
    this.startCancelled.delete(id)
    try {
      await this.startServerOnce(id, opts)
    } finally {
      this.startingNow.delete(id)
      this.startCancelled.delete(id)
    }
  }

  /** STOP pressed while startServer is still in its checks (mod scan, Java, …): the start is called off. */
  private startCancelled = new Set<string>()

  private async startServerOnce(id: string, opts: { skipModCheck?: boolean; by?: 'user' | 'watchdog' }): Promise<void> {
    await this.recovered
    const recoveryReason = this.updateRecoveryRequired.get(id)
    if (recoveryReason) throw new Error(tr(tr("Запуск заблокирован: прерванное обновление не удалось откатить ({0}). Проверьте файлы и разрешите запуск во вкладке «Обновления».", recoveryReason)))
    if (opts.by !== 'watchdog') this.watchdog.onManualStart(id)
    this.checkLicense(false)
    const s = this.server(id)
    // every start (also by the watchdog, the schedule or Telegram): no file with a malware finding runs
    if (!s.isRunning()) await this.modSecurityGate(s)
    if (!opts.skipModCheck && !s.isRunning() && loaderOf(s.config.type) !== 'none') {
      const report = await this.doctor.report(this.modRef(id)).catch(() => null)
      // the renderer opens the mod doctor on the [MODS] prefix
      if (report && report.issues.some((i) => i.severity === 'error')) throw new Error(`[MODS] ${summarize(report)}`)
    }
    await this.sleep.beforeStart(id)
    await ensureFloodgateAuth(s.dir).catch(() => false)
    await this.ensureServerJava(s)
    this.warnMemory(s)
    if (this.startCancelled.has(id)) {
      s.systemLine(tr(tr("Запуск отменён")))
      return
    }
    await s.start()
  }

  /**
   * The Java a server was set up with can vanish — most often the Minecraft launcher's own runtime, which the
   * launcher replaces on its updates. Instead of failing with "Java not found", pick (or download) a matching
   * one and remember it.
   */
  private async ensureServerJava(s: ManagedServer): Promise<void> {
    const java = s.config.javaPath
    if (!java || !isAbsolute(java) || existsSync(java)) return
    const required = await javaRequirement(s.config.version).catch(() => recommendedJavaFor(s.config.version))
    s.systemLine(tr(tr("Java по пути «{0}» больше нет (лаунчер Minecraft мог обновить или удалить её). Подбираю Java {1}…", java, required)))
    const found = await ensureJava(required, this.runtimesDir(), (phase) => s.systemLine(phase))
    await this.updateServer(s.id, { javaPath: found.path })
    s.systemLine(tr(tr("Для сервера выбрана Java {0}: {1}", found.version, found.path)))
  }

  /** Servers asking for more memory together than the computer has end in slowdowns or "could not reserve" crashes. */
  private warnMemory(s: ManagedServer): void {
    const total = totalmem() / 1024 ** 3
    const others = this.processes.all().filter((o) => o.id !== s.id && o.isRunning())
    const asked = s.config.memoryMaxGB + others.reduce((n, o) => n + o.config.memoryMaxGB, 0)
    if (asked > total - 2)
      s.systemLine(
        tr(
          tr("Внимание: серверам выделено {0} ГБ ОЗУ{1}, а в компьютере {2} ГБ. Windows и игре тоже нужна память — уменьшите ОЗУ в «Настройках запуска», иначе возможны лаги и падения."),
          asked,
          others.length ? tr(tr(" (вместе с запущенными: {0})", others.map((o) => o.config.name).join(', '))) : '',
          Math.round(total)
        )
      )
  }

  /** Sets damaged mod configs aside (renamed, not deleted) so the mods write their defaults again. */
  async resetBrokenConfigs(id: string): Promise<string[]> {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr("Остановите сервер, чтобы сбросить настройки модов"))
    const broken = await findBrokenConfigs(s.dir)
    const renamed = await setAsideConfigs(s.dir, broken.map((b) => b.file))
    if (renamed.length) s.systemLine(tr(tr("Повреждённые настройки отложены (моды создадут новые): {0}", renamed.join(', '))))
    s.setState({ diagnosis: undefined })
    return renamed
  }

  // ------------------------------------------------------------ mod and plugin security (ModScanner.ts)

  private scanTarget(s: ManagedServer) {
    return { dir: s.dir, folders: ['mods', 'plugins'], trusted: s.config.trustedJars ?? [] }
  }

  /** Offline check before a start (cached per file): dangerous untrusted files stop it. */
  private async modSecurityGate(s: ManagedServer): Promise<void> {
    // hundreds of new mods take half a minute: without a word START looked broken
    const slow = setTimeout(() => s.systemLine(tr(tr("Проверяю моды и плагины на вирусы перед запуском. После добавления новых файлов это может занять до минуты…"))), 1500)
    const report = await this.modScanner
      .scan(s.id, this.scanTarget(s), { online: false })
      .catch(() => null)
      .finally(() => clearTimeout(slow))
    if (!report) return
    if (report.host.length && !this.hostWarned) {
      this.hostWarned = true
      const text = report.host.map((h) => h.detail).join('; ')
      s.systemLine(tr(tr("ВНИМАНИЕ: {0}. Проверьте компьютер антивирусом и смените пароли.", text)))
      this.opts.emit('toast', { kind: 'error', title: tr(tr("Найдены следы вредоноса")), message: text })
      void this.telegram.notify(tr("🚨 {0}", escapeHtml(text)), 'crash')
    }
    const bad = ModScanner.blocking(report)
    if (!bad.length) return
    const list = bad.map((b) => `${b.folder}/${b.fileName}`).join(', ')
    s.systemLine(tr(tr("ЗАПУСК ЗАБЛОКИРОВАН: в файлах найдены признаки вредоносного кода: {0}", list)))
    // the renderer opens the security check on the [MODSEC] prefix
    throw new Error(`[MODSEC] ${tr(tr("Запуск заблокирован: в модах или плагинах найдены признаки вредоносного кода ({0}). Удалите эти файлы или откройте проверку безопасности.", list))}`)
  }

  async modSecurityScan(id: string) {
    const s = this.server(id)
    return this.modScanner.scan(id, this.scanTarget(s), { online: true })
  }

  async trustJar(id: string, sha1: string, trusted: boolean): Promise<void> {
    const s = this.server(id)
    const list = new Set(s.config.trustedJars ?? [])
    if (trusted) list.add(sha1)
    else list.delete(sha1)
    await this.updateServer(id, { trustedJars: [...list] })
    s.systemLine(trusted ? tr(tr("Файл с SHA-1 {0} помечен как доверенный владельцем", sha1)) : tr(tr("Доверие к файлу с SHA-1 {0} снято", sha1)))
  }

  /**
   * RELOAD: a graceful stop, then the same start as the START button — with every check it makes (update
   * recovery block, mod security, a vanished Java, licence, sleep, watchdog counters, the port).
   */
  async restartServer(id: string): Promise<void> {
    const s = this.server(id)
    if (s.isRunning()) {
      await s.stop()
      await s.waitForExit()
    }
    await this.startServer(id, { skipModCheck: true })
  }

  /** Stop; for a sleeping server this means "stop waiting for players" (closes the port too). */
  async stopServer(id: string): Promise<void> {
    const s = this.server(id)
    // a manual stop always wins over automatic recovery, and over a start that is still in its checks
    this.watchdog.onManualStop(id)
    if (this.startingNow.has(id)) this.startCancelled.add(id)
    if (await this.sleep.cancel(id)) {
      await this.network.onServerStopped(s)
      return
    }
    await s.stop()
  }

  // ------------------------------------------------------------ world transfer

  /** Replaces the server world with a singleplayer world; the old world goes to a backup first. */
  async importWorld(id: string, source: string, force = false, announce = true) {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr("Остановите сервер, чтобы заменить мир"))
    await this.sleep.cancel(id)
    let backupId: string | undefined
    if ((await findWorlds(s.dir)).length) backupId = (await this.backups.createBackup(id, 'manual', tr("Перед загрузкой другого мира"))).id
    const r = await importWorld({ serverDir: s.dir, serverVersion: s.config.version, bukkit: isPluginServer(s.config.type), source, force })
    if (announce) s.systemLine(tr("Загружен мир «{0}»{1}", r.name, r.version ? ` (Minecraft ${r.version})` : ''))
    this.opts.emit('backups:changed', { serverId: id })
    return { ...r, backupId }
  }

  /** Runs `fn` on a consistent world: on a running server saving is paused around it. */
  private async withSavedWorld<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const s = this.server(id)
    if (s.state.status !== 'online') return fn()
    const off = await s.silent('save-off').catch(() => false)
    try {
      await s.saveAll(true, 120_000)
      return await fn()
    } finally {
      if (off) await s.silent('save-on').catch(() => undefined)
    }
  }

  private async worldTitle(id: string): Promise<string> {
    const s = this.server(id)
    const props = await s.properties().catch(() => ({}) as Record<string, string>)
    const info = await readLevel(join(s.dir, props['level-name'] || 'world'))
    return info.name && info.name !== 'world' ? info.name : s.config.name
  }

  async exportWorldZip(id: string, outZip: string): Promise<number> {
    const name = await this.worldTitle(id)
    return this.withSavedWorld(id, () => exportWorldZip(this.server(id).dir, name, outZip))
  }

  async exportWorldToGame(id: string): Promise<string> {
    const saves = savesRoots()[0].dir
    if (!existsSync(saves)) throw new Error(tr("Не найдена папка сохранений Minecraft ({0}). Запустите игру хотя бы раз или используйте «Скачать .zip».", saves))
    const name = await this.worldTitle(id)
    return this.withSavedWorld(id, () => exportWorldToSaves(this.server(id).dir, name, saves))
  }

  // ------------------------------------------------------------ tunnel

  /** playit.gg tunnel for this server's Java port (+ Geyser's Bedrock port); saves the address for friends. */
  async startTunnel(id: string) {
    const s = this.server(id)
    const props = await readPropertiesFile(join(s.dir, 'server.properties')).catch(() => ({}) as Record<string, string>)
    const port = Number((props as Record<string, string>)['server-port']) || s.state.port || 25565
    const st = await this.tunnel.start(port, await geyserPort(s.dir))
    const java = st.addresses.find((a) => a !== st.bedrockAddress)
    if (st.state === 'running' && java && java !== s.config.tunnelAddress) await this.updateServer(id, { tunnelAddress: java })
    return st
  }

  /** Opens the server's public address the way a friend would (as soon as the server on that port is online). */
  private verifyTunnel(): void {
    const port = this.tunnel.get().port
    void this.tunnel.verify(() => this.processes.all().some((s) => s.state.status === 'online' && s.state.port === port))
  }

  // ------------------------------------------------------------ tools

  toolsStatus(id: string) {
    return toolsStatus(this.server(id).dir)
  }

  async installTool(id: string, tool: ToolId): Promise<string[]> {
    if (!(tool in TOOL_PROJECTS)) throw new Error(tr("Неизвестный инструмент"))
    return this.mods.installModrinth(this.modRef(id), TOOL_PROJECTS[tool])
  }

  /** Runs a 30 s spark profile and returns the report link spark prints. */
  async sparkProfile(id: string): Promise<string> {
    const s = this.server(id)
    if (s.state.status !== 'online') throw new Error(tr("Сначала запустите сервер"))
    const url = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        s.off('log', onLog)
        reject(new Error(tr("spark не прислал ссылку на отчёт — посмотрите консоль")))
      }, 90_000)
      const onLog = (lines: { text: string }[]) => {
        for (const l of lines) {
          const u = sparkUrl(l.text)
          if (u) {
            clearTimeout(timer)
            s.off('log', onLog)
            resolve(u)
          }
        }
      }
      s.on('log', onLog)
    })
    if (!(await s.silent('spark profiler start --timeout 30'))) throw new Error(tr("Не удалось отправить команду серверу"))
    return url
  }

  async chunky(id: string, action: 'start' | 'pause' | 'continue' | 'cancel', radius?: number): Promise<void> {
    const s = this.server(id)
    if (s.state.status !== 'online') throw new Error(tr("Сначала запустите сервер"))
    for (const c of chunkyCommands(action, radius)) await s.exec(c, 'stdin')
  }

  async acceptBluemap(id: string): Promise<void> {
    const s = this.server(id)
    await acceptBluemapDownload(s.dir)
    if (s.state.status === 'online') await s.silent('bluemap reload')
  }

  /** Deletes the Nether or the End (they regenerate), after a manual backup. */
  async resetDimension(id: string, dim: 'nether' | 'end'): Promise<void> {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr("Сначала остановите сервер"))
    const dirs = await dimensionDirs(s.dir)
    const target = dim === 'nether' ? dirs.nether : dirs.end
    if (!existsSync(target)) throw new Error(tr("Этого измерения ещё нет — сбрасывать нечего"))
    await this.backups.createBackup(id, 'manual', dim === 'nether' ? tr("Перед сбросом Незера") : tr("Перед сбросом Энда"))
    await env.trash(target)
    s.systemLine(dim === 'nether' ? tr("Незер сброшен — создастся заново при входе") : tr("Энд сброшен — создастся заново при входе"))
  }

  /** Telegram notifications from core events: start/stop/crash, players joining and leaving, backups. */
  private wireTelegram(): void {
    const name = (id: string) => escapeHtml(this.processes.all().find((s) => s.id === id)?.config.name ?? '?')
    const lastStatus = new Map<string, string>()
    const online = new Map<string, Set<string>>()
    const backupRunning = new Map<string, boolean>()
    this.bus.on('server:state', (st: ServerRuntimeState) => {
      const prev = lastStatus.get(st.id)
      lastStatus.set(st.id, st.status)
      if (prev === st.status) return
      if (st.status === 'online') void this.telegram.notify(tr("🟢 <b>{0}</b> запущен", name(st.id)), 'startStop')
      else if (st.status === 'offline' && (prev === 'stopping' || prev === 'online')) void this.telegram.notify(tr("⚪️ <b>{0}</b> остановлен", name(st.id)), 'startStop')
    })
    this.bus.on('server:diagnosed', ({ id, text }: { id: string; text: string }) => {
      this.audit.add({ action: 'server.crash', source: 'system', serverId: id, ok: false, error: text })
      void this.telegram.notify(tr("🔴 <b>{0}</b> упал: {1}", name(id), escapeHtml(text)), 'crash')
    })
    this.bus.on('players:changed', ({ serverId, players }: { serverId: string; players: { name: string; online: boolean }[] }) => {
      const now = new Set(players.filter((p) => p.online).map((p) => p.name))
      const before = online.get(serverId)
      online.set(serverId, now)
      if (!before) return // first snapshot after start
      for (const p of now) if (!before.has(p)) void this.telegram.notify(tr("👋 {0} зашёл на <b>{1}</b> ({2} онлайн)", escapeHtml(p), name(serverId), now.size), 'players')
      for (const p of before) if (!now.has(p)) void this.telegram.notify(tr("🚪 {0} вышел с <b>{1}</b>", escapeHtml(p), name(serverId)), 'players')
    })
    this.bus.on('backup:status', (b: BackupStatus) => {
      const was = backupRunning.get(b.serverId)
      backupRunning.set(b.serverId, b.running)
      if (was && !b.running)
        this.audit.add({ action: 'backup.finished', source: 'system', serverId: b.serverId, ok: !b.lastError || /неполный|incomplete/i.test(b.lastError), result: !b.lastError ? 'ok' : /неполный|incomplete/i.test(b.lastError) ? 'warning' : 'failed', error: b.lastError })
      if (was && !b.running) void this.telegram.notify(b.lastError ? tr("⚠️ Бэкап <b>{0}</b>: {1}", name(b.serverId), escapeHtml(b.lastError)) : tr("💾 Бэкап <b>{0}</b> готов", name(b.serverId)), b.lastError ? 'crash' : 'backups')
    })
  }

  /** Explains a crash in plain words (mods, memory, port, EULA, Java, world) and stores it in the server state. */
  private async diagnose(s: ManagedServer, since: number): Promise<void> {
    try {
      const log = s
        .getLogs()
        // this run only: the log still holds the previous start, and its error was reported again
        .filter((l) => l.time >= since)
        .slice(-800)
        .map((l) => l.text)
        .join('\n')
      const report = await latestCrashReport(s.dir, since)
      const loader = loaderOf(s.config.type)
      const mods = loader === 'none' ? [] : await this.doctor.scanner.scan(s.dir, loader).catch(() => [])
      let diagnosis = diagnoseLog(log, report, mods.map((m) => m.id))
      // a damaged mod config explains many "it just crashes" cases the log does not name
      if (!diagnosis || diagnosis.hint === 'unknown') {
        const broken = await findBrokenConfigs(s.dir).catch(() => [])
        if (broken.length)
          diagnosis = {
            at: Date.now(),
            hint: 'config',
            title: tr(tr("Сервер не запустился: повреждены файлы настроек модов ({0})", broken.length)),
            explanation: tr(tr("Повреждены: {0}. Такое бывает после сбоя или выключения ПК во время записи. BlockPilot переименует эти файлы, и моды создадут настройки по умолчанию.", broken.map((b) => b.file).join(', '))),
            issues: [],
            suspects: diagnosis?.suspects ?? [],
            crashReport: diagnosis?.crashReport,
            files: broken.map((b) => b.file)
          }
      }
      if (!diagnosis) return
      if (diagnosis.hint === 'java' && s.state.javaRequired) return // the Java banner already offers the fix
      if (diagnosis.hint === 'mods' && !diagnosis.issues.length && loaderOf(s.config.type) !== 'none') {
        // the log did not list the problems — ask the doctor
        diagnosis.issues = (await this.doctor.report(this.modRef(s.id))).issues
      }
      s.setState({ diagnosis })
      this.opts.logger?.info(`Crash diagnosis: ${diagnosis.hint} — ${diagnosis.title}`)
      this.bus.emit('server:diagnosed', { id: s.id, text: diagnosis.issues[0]?.message ?? diagnosis.title })
    } catch (e) {
      this.opts.logger?.error('Crash diagnosis failed', e)
    }
  }

  async addServer(input: NewServerInput): Promise<ServerSummary> {
    this.checkLicense(true)
    if (!input.name.trim()) throw new Error(tr(tr("Укажите название сервера")))
    if (!existsSync(input.directory)) throw new Error(tr(tr("Папка сервера не существует")))
    if (!input.jarFile) throw new Error(tr(tr("Выберите jar-файл сервера")))
    if (this.processes.all().some((s) => s.dir === input.directory)) throw new Error(tr(tr("Этот сервер уже добавлен")))
    const cfg: ServerConfig = this.normalize({
      id: randomUUID(),
      name: input.name.trim(),
      directory: input.directory,
      jarFile: input.jarFile,
      javaPath: input.javaPath || 'java',
      memoryMinGB: input.memoryMinGB ?? 0,
      memoryMaxGB: Math.max(1, Math.round(input.memoryMaxGB)),
      jvmArgs: input.jvmArgs ?? '',
      serverArgs: 'nogui',
      type: input.type,
      version: input.version,
      autoRcon: input.autoRcon,
      autoRestart: false,
      backup: { ...DEFAULT_BACKUP_SETTINGS },
      createdAt: Date.now(),
      icon: input.icon ?? 'grass',
      // the router's UPnP already works for another server: a new one opens its port on start too
      openPortOnStart: this.processes.all().some((x) => x.config.openPortOnStart) || undefined
    })
    if (input.acceptEula) await writeEula(cfg.directory)
    await this.persistConfig(cfg)
    const s = this.attach(cfg)
    // the real port comes from server.properties: without waiting the summary would still say 25565
    await s.refreshStaticInfo()
    this.emitServers()
    return this.summary(s)
  }

  private async freeGamePort(): Promise<number> {
    const used = new Set<number>()
    for (const s of this.processes.all()) {
      const props = await readPropertiesFile(join(s.dir, 'server.properties')).catch(() => ({}) as Record<string, string>)
      used.add(Number(props['server-port'] || 25565))
    }
    let port = 25565
    while (used.has(port)) port++
    return port
  }

  /** Default RAM for new servers: modded cores get more. */
  autoMemoryGB(type: CatalogType, modCount = 0): number {
    const total = this.totalMemGB()
    const modded = type === 'forge' || type === 'neoforge' || type === 'fabric'
    const base = modded ? Math.min(8, Math.max(4, Math.floor(total / 3))) : Math.min(6, Math.max(2, Math.floor(total / 4)))
    // big modpacks need more, but never more than half of the computer's memory
    const wanted = modCount > 150 ? 8 : modCount > 60 ? 6 : base
    return Math.max(base, Math.min(wanted, Math.max(2, Math.floor(total / 2))))
  }

  /** Java for a Minecraft version: installed match or downloaded Temurin. */
  ensureJava(required: number, taskId: string): Promise<JavaInstall> {
    return ensureJava(required, this.runtimesDir(), (phase, p) => this.opts.emit('progress', { taskId, phase, progress: p }))
  }

  runtimesDir(): string {
    return join(this.opts.dataDir, 'runtimes')
  }

  defaultServersDir(): string {
    return this.opts.serversDir ?? join(this.opts.dataDir, 'servers')
  }

  /** Starts the servers marked «start with BlockPilot», one after another (big modpacks start slowly). */
  async autoStartServers(): Promise<number> {
    let n = 0
    for (const s of this.processes.all()) {
      if (!s.config.startOnLaunch || s.isRunning()) continue
      try {
        await this.startServer(s.config.id)
        n++
        await new Promise((r) => setTimeout(r, 3000))
      } catch (e) {
        this.opts.logger?.error(`Auto start of ${s.config.name} failed`, e)
        s.systemLine(tr("Не удалось запустить сервер вместе с BlockPilot: {0}", (e as Error).message))
      }
    }
    return n
  }

  // ------------------------------------------------------------ Pack for players (PlayerPack.ts)

  private async keepPack(id: string, from: string, pack: Omit<ServerPack, 'file'>): Promise<void> {
    const dir = join(this.server(id).dir, '.blockpilot', 'pack')
    await mkdir(dir, { recursive: true })
    const file = basename(from).replace(/[^\w.+-]/g, '_')
    await copyFile(from, join(dir, file))
    await this.updateServer(id, { pack: { ...pack, file } })
  }

  playerPackInfo(id: string): PlayerPackInfo {
    const s = this.server(id)
    const p = s.config.pack
    const url = !p ? undefined : p.source === 'modrinth' ? `https://modrinth.com/modpack/${p.slug || p.projectId}` : p.slug ? `https://www.curseforge.com/minecraft/modpacks/${p.slug}` : undefined
    return {
      available: isModdedServer(s.config.type),
      pack: p ? { source: p.source, projectId: p.projectId, slug: p.slug, name: p.name, version: p.version, loader: p.loader, mcVersion: p.mcVersion, loaderVersion: p.loaderVersion, url } : undefined,
      loader: s.config.type,
      mcVersion: s.config.version,
      minecraftFound: existsSync(minecraftDir()),
      installed: s.config.playerInstall
    }
  }

  /** The players' pack as a file: the kept original, or one made from the server's mods (temp file). */
  async playerPackFile(id: string): Promise<{ path: string; temp: boolean; loaderVersion?: string }> {
    const s = this.server(id)
    const p = s.config.pack
    if (p) {
      const kept = join(s.dir, '.blockpilot', 'pack', p.file)
      if (existsSync(kept)) return { path: kept, temp: false, loaderVersion: p.loaderVersion }
    }
    if (!isModdedServer(s.config.type)) throw new Error(tr("На этом сервере нет модов — игрокам ничего ставить не нужно"))
    const out = join(await mkdtemp(join(tmpdir(), 'blockpilot-players-')), `${s.config.name.replace(/[<>:"/\\|?*]+/g, '').trim() || 'server'}.mrpack`)
    await buildClientPack({ dir: s.dir, type: s.config.type, version: s.config.version, jarFile: s.config.jarFile, name: s.config.name }, out, this.doctor.scanner)
    return { path: out, temp: true, loaderVersion: await detectLoaderVersion(s.dir, s.config.type, s.config.jarFile) }
  }

  /** Puts the pack into this computer's Minecraft: own version + folder, launcher profile, server in the list. */
  async installPlayerPack(id: string, taskId: string): Promise<PlayerInstallResult> {
    const s = this.server(id)
    const progress = (phase: string, p?: number) => this.opts.emit('progress', { taskId, phase, progress: p })
    try {
      progress(tr("Подготовка сборки…"))
      const file = await this.playerPackFile(id)
      const p = s.config.pack
      const props = await readPropertiesFile(join(s.dir, 'server.properties')).catch(() => ({}) as Record<string, string>)
      const port = props['server-port'] || '25565'
      const key = this.curseforgeKey()
      const r = await installPackToMinecraft(
        {
          mcDir: minecraftDir(),
          packPath: file.path,
          name: p?.name ?? s.config.name,
          loader: (p?.loader ?? s.config.type) as CatalogType,
          mcVersion: p?.mcVersion ?? s.config.version,
          loaderVersion: file.loaderVersion,
          server: { name: s.config.name, address: port === '25565' ? 'localhost' : `localhost:${port}` },
          memoryGB: Math.max(4, Math.min(8, Math.floor(totalmem() / 1024 ** 3 / 3))),
          javaPath: s.config.javaPath,
          curseforge: p?.source === 'curseforge' && key && p.projectId ? { key, modId: p.projectId } : undefined
        },
        progress
      )
      if (file.temp) await rm(dirname(file.path), { recursive: true, force: true }).catch(() => undefined)
      await this.updateServer(id, { playerInstall: { profileName: r.profileName, at: Date.now() } })
      this.opts.emit('progress', { taskId, phase: tr("Готово"), progress: 1, done: true })
      return r
    } catch (err) {
      this.opts.emit('progress', { taskId, phase: tr("Ошибка"), done: true, error: (err as Error).message })
      throw err
    }
  }

  /**
   * One-click server creation: Java → server software → settings → (first start).
   * Everything not given is chosen automatically.
   */
  /** Folders of servers being created right now: another creation takes a different one. */
  private creatingDirs = new Set<string>()

  async createServer(input: CreateServerInput, taskId: string): Promise<ServerSummary> {
    let claimed: string | undefined
    // a folder made by this call: a failed creation takes it away again
    let ownDir: string | undefined
    const pack = input.modpack?.path || input.modpack?.projectId ? input.modpack : undefined
    const steps = pack ? ['Java', tr("Ядро сервера"), tr("Моды сборки"), tr("Настройка"), tr("Запуск")] : ['Java', tr(tr("Ядро сервера")), tr(tr("Настройка")), tr(tr("Запуск"))]
    let step = 0
    const progress = (phase: string, p?: number) => this.opts.emit('progress', { taskId, phase, progress: p, step, steps })
    try {
      this.checkLicense(true)
      // modpack: core, versions and name come from the pack
      let packPath: string | undefined
      let packFiles = 0
      let loaderVersion: string | undefined
      let packInfo: { name: string; version: string } | undefined
      // a CurseForge pack: picked in its catalog, or a .zip with manifest.json opened from disk
      const cfPack = pack && (pack.source === 'curseforge' || (!!pack.path && /\.zip$/i.test(pack.path))) ? pack : undefined
      let cfDownload: CfPackDownload | undefined
      if (cfPack) {
        const key = this.curseforgeKey()
        if (!key && !cfPack.path) throw new Error(tr("Сборки CurseForge недоступны: нет ключа CurseForge. Добавьте свой ключ в «Моды и плагины» → CurseForge"))
        cfDownload = cfPack.path ? { path: cfPack.path } : await downloadCurseForgeModpack(key!, cfPack.projectId!, progress, cfPack.versionId)
        const info = await inspectCfPack(cfDownload.path)
        input = { ...input, type: info.type, version: info.mcVersion, name: input.name?.trim() || `${info.name} ${info.version}`.trim() }
        loaderVersion = info.loaderVersion
        packFiles = info.serverFiles
        packInfo = info
      } else if (pack) {
        packPath = pack.path || (await downloadModpack(pack.projectId!, progress, pack.versionId))
        const info = await inspectMrpack(packPath)
        input = { ...input, type: info.type, version: info.mcVersion, name: input.name?.trim() || `${info.name} ${info.version}`.trim() }
        loaderVersion = info.loaderVersion
        packFiles = info.serverFiles
        packInfo = info
      }
      if (!input.acceptEula && input.startAfter) throw new Error(tr(tr("Чтобы запустить сервер, нужно принять Minecraft EULA")))
      const template = serverTemplate(input.template)
      if (template && !isPluginServer(input.type)) throw new Error(tr("Шаблоны с плагинами работают на Paper или Purpur"))
      const label = CATALOG_LABELS[input.type]
      const name = input.name?.trim() || `${label} ${input.version}`
      const parent = input.parentDirectory || this.defaultServersDir()
      await mkdir(parent, { recursive: true })
      if (input.folderName?.trim() === '.' || input.folderName?.trim() === '..') throw new Error(tr("Недопустимое имя папки"))
      const base = (input.folderName?.trim() || name).replace(/[<>:"/\\|?*]+/g, '').replace(/\s+/g, '-').replace(/^\.+/, '') || 'minecraft-server'
      let dir = join(parent, base)
      if (input.folderName?.trim()) {
        if (existsSync(dir) && (await readdir(dir)).length > 0) throw new Error(tr(tr("Папка {0} уже существует и не пуста"), dir))
      } else {
        for (let i = 2; this.creatingDirs.has(dir) || (existsSync(dir) && (await readdir(dir)).length > 0); i++) dir = join(parent, `${base}-${i}`)
      }
      if (this.creatingDirs.has(dir)) throw new Error(tr("Папка {0} уже существует и не пуста", dir))
      this.creatingDirs.add(dir)
      claimed = dir
      if (!existsSync(dir)) ownDir = dir

      // 1. Java
      progress(tr(tr("Определение нужной версии Java…")))
      const required = await javaRequirement(input.version)
      const java = !input.javaPath || input.javaPath === 'auto' ? (await ensureJava(required, this.runtimesDir(), progress)).path : input.javaPath

      // 2. Server software
      step = 1
      const res = await installServerSoftware(input.type, input.version, dir, java, progress, { loaderVersion })
      let manualMods: ManualMod[] = []
      if (packPath) {
        step++
        await installMrpack(packPath, dir, progress)
      } else if (cfDownload) {
        step++
        const key = this.curseforgeKey()
        if (!key) throw new Error(tr("Сборки CurseForge недоступны: нет ключа CurseForge. Добавьте свой ключ в «Моды и плагины» → CurseForge"))
        manualMods = (await installCurseForgePack(key, cfPack?.projectId ?? '', cfDownload, dir, progress)).manual
        if (manualMods.length)
          await writeFile(join(dir, 'mods-to-download.txt'), tr("Эти моды автор разрешил скачивать только с сайта CurseForge. Скачайте их и положите в папку mods:") + '\n\n' + manualMods.map((m) => `${m.name}\n  ${m.url}`).join('\n'), 'utf8')
      }

      // 3. Settings
      step++
      progress(tr(tr("Настройка server.properties…")))
      const port = await this.freeGamePort()
      await writePropertiesFile(join(dir, 'server.properties'), {
        motd: name,
        'server-port': String(port),
        'query.port': String(port),
        'white-list': 'false',
        'enforce-whitelist': 'false',
        // friends on TLauncher and other launchers without a licence
        ...(input.offlineMode ? { 'online-mode': 'false' } : {}),
        ...(template?.properties ?? {})
      })
      const summary = await this.addServer({
        name,
        directory: dir,
        jarFile: res.jarFile,
        javaPath: java,
        memoryMaxGB: input.memoryMaxGB && input.memoryMaxGB > 0 ? input.memoryMaxGB : this.autoMemoryGB(input.type, packFiles),
        jvmArgs: input.jvmArgs,
        type: res.type,
        version: res.version,
        autoRcon: input.autoRcon,
        icon: input.icon,
        acceptEula: input.acceptEula
      })
      ownDir = undefined

      // the pack file stays with the server: «Pack for players» gives it (client-only mods too) to the players
      const keptFrom = cfDownload?.path ?? packPath
      if (pack && packInfo && keptFrom)
        await this.keepPack(summary.config.id, keptFrom, {
          source: cfDownload ? 'curseforge' : 'modrinth',
          projectId: pack.projectId,
          slug: pack.slug,
          name: packInfo.name,
          version: packInfo.version,
          loader: input.type,
          mcVersion: input.version,
          loaderVersion
        }).catch((e) => this.opts.logger?.error('Keeping the modpack file failed', e))

      if (manualMods.length)
        this.server(summary.config.id).systemLine(
          tr("Сборка установлена, но {0} мод(ов) автор разрешил скачивать только с сайта CurseForge. Список со ссылками — в файле mods-to-download.txt в папке сервера. Положите их в mods и запустите сервер.", manualMods.length)
        )

      // a ready-made server: its plugins, each one for this Minecraft version
      if (template?.plugins.length) {
        const missing: string[] = []
        const ref = this.modRef(summary.config.id)
        for (const [i, p] of template.plugins.entries()) {
          progress(tr("Плагин {0} ({1} из {2})…", p.name, i + 1, template.plugins.length), i / template.plugins.length)
          try {
            const files = await installFromCatalog(this.mods, ref, 'modrinth', p.id, this.curseforgeKey())
            if (p.addonOf) {
              const addons = join(dir, 'plugins', p.addonOf, 'addons')
              await mkdir(addons, { recursive: true })
              for (const f of files) await rename(join(dir, 'plugins', f), join(addons, f)).catch(() => undefined)
            }
          } catch (e) {
            missing.push(`${p.name}: ${(e as Error).message}`)
          }
        }
        if (missing.length) this.server(summary.config.id).systemLine(tr("Не удалось поставить плагины шаблона — добавьте их во вкладке «Моды и плагины»: {0}", missing.join('; ')))
      }

      // moving in: the world from the zip goes in before the first start (nothing to back up yet)
      if (input.worldZip) {
        progress(tr("Перенос мира…"))
        const r = await this.importWorld(summary.config.id, input.worldZip, true, false)
        this.server(summary.config.id).systemLine(tr("Мир перенесён: «{0}»{1}. Сервер обновит его при первом запуске, если версия новее мира.", r.name, r.version ? ` (Minecraft ${r.version})` : ''))
      }

      // 4. First start (world generation happens in the console); not while mods are still missing
      step++
      if (input.startAfter && !manualMods.length) {
        progress(tr(tr("Запуск сервера…")))
        await this.startServer(summary.config.id, { skipModCheck: true })
      }
      this.opts.emit('progress', { taskId, phase: tr(tr("Готово")), progress: 1, done: true, step: steps.length, steps })
      return this.summary(this.server(summary.config.id))
    } catch (err) {
      this.opts.logger?.error(`Create server failed (${input.type} ${input.version})`, err)
      if (ownDir) await rm(ownDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined)
      this.opts.emit('progress', { taskId, phase: tr(tr("Ошибка")), done: true, error: plainNetworkError((err as Error).message).replace(/^\[[A-Z_]+\]\s*/, ''), step, steps })
      throw err
    } finally {
      if (claimed) this.creatingDirs.delete(claimed)
    }
  }

  async updateServer(id: string, patch: Partial<Omit<ServerConfig, 'id' | 'createdAt'>>): Promise<ServerSummary> {
    const s = this.server(id)
    const next = this.normalize({ ...s.config, ...patch, backup: { ...s.config.backup, ...(patch.backup ?? {}) } })
    if (next.directory !== s.config.directory && s.isRunning()) throw new Error(tr(tr("Остановите сервер, чтобы сменить папку")))
    s.config = next
    await this.persistConfig(next)
    this.watchdog.reconfigure(id)
    if (!next.sleep?.enabled && this.sleep.isSleeping(id) && (await this.sleep.cancel(id))) await this.network.onServerStopped(s)
    this.backups.reschedule(id)
    void s.refreshStaticInfo()
    this.emitServers()
    return this.summary(s)
  }

  async updateBackupSettings(id: string, patch: Partial<BackupSettings>): Promise<BackupSettings> {
    const cfg = this.server(id).config
    const backup: BackupSettings = { ...cfg.backup, ...patch }
    backup.intervalMinutes = Math.max(1, Math.min(24 * 60, Math.round(backup.intervalMinutes)))
    backup.maxAutoBackups = Math.max(1, Math.min(100, Math.round(backup.maxAutoBackups)))
    await this.updateServer(id, { backup })
    return backup
  }

  // ------------------------------------------------------------ Watchdog (Watchdog.ts)

  /** The operation that owns a server right now; the Watchdog stays out of its way (Maintenance). */
  maintenanceOf(id: string): string | undefined {
    if (this.cloneSources.has(id) || this.cloneLocked.has(id)) return tr(tr("копирование сервера"))
    if (this.updates.isBusy(id) || this.updateLocked.has(id)) return tr(tr("обновление"))
    if (this.backups.isBusy(id)) return tr(tr("бэкап"))
    if (this.plannedRestart.has(id)) return tr(tr("плановый перезапуск"))
    return undefined
  }

  private async planned(id: string, fn: () => Promise<void>): Promise<void> {
    this.plannedRestart.add(id)
    try {
      await fn()
    } finally {
      this.plannedRestart.delete(id)
    }
  }

  watchdogStatus(id: string): Promise<WatchdogStatus> {
    return this.watchdog.status(id)
  }

  watchdogCheck(id: string): Promise<WatchdogStatus> {
    return this.watchdog.check(id)
  }

  watchdogReset(id: string): Promise<WatchdogStatus> {
    this.watchdog.reset(id)
    return this.watchdog.status(id)
  }

  // ------------------------------------------------------------ Update Center (UpdateCenter.ts)

  private recoveryFile(): string {
    return join(this.opts.dataDir, 'update-recovery-required.json')
  }

  private async saveRecoveryState(): Promise<void> {
    await mkdir(this.opts.dataDir, { recursive: true })
    const file = this.recoveryFile()
    const temp = `${file}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(Object.fromEntries(this.updateRecoveryRequired)), { mode: 0o600 })
    await rename(temp, file)
  }

  private markRecoveryRequired(s: ManagedServer, reason: string): void {
    this.updateRecoveryRequired.set(s.id, reason)
    s.setState({ lastError: tr(tr("Требуется проверка после прерванного обновления: {0}", reason)) })
    s.systemLine(tr(tr("ЗАПУСК ЗАБЛОКИРОВАН: прерванное обновление не удалось откатить автоматически ({0}). Проверьте файлы сервера и разрешите запуск во вкладке «Обновления».", reason)))
  }

  /**
   * Undoes updates a crash cut short, before any server starts. When that fails (or a journal is damaged) the
   * server stays blocked — across restarts of BlockPilot — until the owner has looked at its files and allows
   * starting it again (clearUpdateRecovery). Other servers are not affected.
   */
  private async recoverUpdates(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.recoveryFile(), 'utf8')) as Record<string, unknown>
      for (const [id, reason] of Object.entries(saved)) if (typeof reason === 'string') this.updateRecoveryRequired.set(id, reason)
    } catch (e) {
      // a damaged state file: the journals on disk still decide (a failed recovery leaves its journal behind)
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.opts.logger?.warn(`Update recovery state unreadable: ${(e as Error).message}`)
    }
    for (const s of this.processes.all()) {
      try {
        const note = await this.updates.recover(s.dir, (jar) => this.updateServer(s.id, { jarFile: jar }).then(() => undefined))
        if (note) {
          this.opts.logger?.warn(`${s.config.name}: ${note}`)
          s.systemLine(note)
          // the interrupted update was undone: an earlier block is no longer needed
          this.updateRecoveryRequired.delete(s.id)
        }
      } catch (e) {
        const reason = (e as Error).message
        this.updateRecoveryRequired.set(s.id, reason)
        this.opts.logger?.error(`${s.config.name}: update recovery failed`, e)
        void this.telegram.notify(tr("⚠️ {0}: запуск заблокирован — прерванное обновление не удалось откатить: {1}", escapeHtml(s.config.name), escapeHtml(reason)), 'crash')
      }
    }
    for (const s of this.processes.all()) {
      const reason = this.updateRecoveryRequired.get(s.id)
      if (reason) this.markRecoveryRequired(s, reason)
    }
    for (const id of [...this.updateRecoveryRequired.keys()]) if (!this.processes.all().some((s) => s.id === id)) this.updateRecoveryRequired.delete(id)
    await this.saveRecoveryState().catch((e) => this.opts.logger?.error('Could not save the update recovery state', e))
  }

  /** The owner checked the server files: allow starting again. The damaged journal is kept aside for reference. */
  async clearUpdateRecovery(id: string): Promise<void> {
    const s = this.server(id)
    if (!this.updateRecoveryRequired.has(id)) return
    const kept = await this.updates.setAsideJournal(s.dir)
    this.updateRecoveryRequired.delete(id)
    await this.saveRecoveryState()
    s.setState({ lastError: undefined })
    s.systemLine(kept ? tr(tr("Запуск снова разрешён владельцем. Журнал прерванного обновления сохранён: {0}", kept)) : tr(tr("Запуск снова разрешён владельцем.")))
    this.opts.logger?.warn(`${s.config.name}: update recovery block cleared by the owner`)
  }

  private updateRef(id: string): UpdateServer {
    const s = this.server(id)
    return { ...this.modRef(id), id, name: s.config.name, jarFile: s.config.jarFile, pins: s.config.updatePins ?? [] }
  }

  /** Players tab → statistics over the last `days` days. */
  async playerAnalytics(id: string, days: number): Promise<PlayerAnalyticsData> {
    const file = sessionsFile(join(this.opts.dataDir, 'players', `${id}.json`))
    return analyze(await readSessions(file), days, Date.now(), this.trackers.get(id)?.currentSessions() ?? [])
  }

  // ------------------------------------------------------------ Version migration (VersionMigration.ts)

  /** What moving to `to` would do to every mod and plugin (nothing is changed). */
  migrationPlan(id: string, to: string): Promise<MigrationPlan> {
    const s = this.server(id)
    return planMigration(s.dir, s.config.type, s.config.version, to)
  }

  /**
   * One-click version change: world backup → program snapshot → new core (and Java, when the version needs a
   * newer one) → mods/plugins for the new version (the missing ones switched off when asked) → test start.
   * A failed start puts everything back: the program files, the mods, the config and the world from the backup.
   */
  async migrateVersion(id: string, to: string, disableMissing: boolean, taskId: string): Promise<MigrationResult> {
    const s = this.server(id)
    const steps = [tr("Бэкап"), tr("Новое ядро"), tr("Моды и плагины"), tr("Тестовый запуск")]
    const host = this.updateHost(id, taskId, steps)
    const before = { version: s.config.version, jarFile: s.config.jarFile, javaPath: s.config.javaPath }
    const wasRunning = s.isRunning()
    let snap: string | undefined
    let backupId: string | undefined
    let newJar: string | undefined
    let keepSnap = false
    try {
      host.progress(tr("Проверка модов и плагинов…"), 0)
      const plan = await planMigration(s.dir, s.config.type, before.version, to)
      if (plan.blockers.length) throw new Error(plan.blockers.join(' '))
      if (wasRunning) await host.stop()
      else this.updateLocked.add(id)

      // 1. world backup and a copy of the program files
      // a server that never ran has no world yet: nothing to back up (and nothing to put back)
      if ((await findWorlds(s.dir)).length) {
        host.progress(tr("Бэкап мира…"), 0)
        backupId = await host.backup(tr("Перед переходом на {0}", to))
      }
      snap = await snapshotProgram(s.dir, s.config.type, before.jarFile)

      // 2. the new core, and the Java the new version needs
      host.progress(tr("Ядро {0}…", to), 1)
      let java = before.javaPath
      const needOld = await javaRequirement(before.version).catch(() => 0)
      const needNew = await javaRequirement(to)
      if (needNew > needOld) java = (await ensureJava(needNew, this.runtimesDir(), (phase, p) => host.progress(phase, 1, p))).path
      const res = await installServerSoftware(s.config.type as CatalogType, to, s.dir, java, (phase, p) => host.progress(phase, 1, p))
      newJar = res.jarFile
      await this.updateServer(id, { version: res.version, jarFile: res.jarFile, javaPath: java })

      // 3. mods and plugins for the new version
      const root = join(s.dir, plan.folder)
      let updated = 0
      let disabled = 0
      const todo = plan.items.filter((i) => i.status === 'update')
      for (const [n, it] of todo.entries()) {
        host.progress(tr("{0} ({1} из {2})", it.name ?? it.file, n + 1, todo.length), 2, n / Math.max(1, todo.length))
        const name = it.newFile!.replace(/[^\w.+\-[\]() ]/g, '_')
        await downloadFile(it.url!, join(root, `${name}.part`), { hash: { algorithm: 'sha1', expected: it.sha1! } })
        await rm(join(root, it.file), { force: true })
        await rename(join(root, `${name}.part`), join(root, name))
        updated++
      }
      if (disableMissing)
        for (const it of plan.items.filter((i) => i.status === 'missing')) {
          await rename(join(root, it.file), join(root, `${it.file}.disabled`)).catch(() => undefined)
          disabled++
        }
      const problem = await host.doctor()
      if (problem) throw new Error(problem)

      // 4. the test start: "Done" or everything goes back
      host.progress(tr("Тестовый запуск {0}…", to), 3)
      await host.start()
      const ok = await host.waitOnline(10 * 60_000)
      if (!ok) throw new Error(s.state.diagnosis?.issues[0]?.message ?? s.state.diagnosis?.title ?? tr("Сервер не запустился на {0}", to))
      if (!wasRunning) {
        await this.stopServer(id)
        await s.waitForExit()
      }
      s.systemLine(tr("Сервер переведён на Minecraft {0}: обновлено {1}, выключено {2}", to, updated, disabled))
      host.notify(tr("{0}: переход на Minecraft {1} прошёл успешно", s.config.name, to), true)
      this.opts.emit('progress', { taskId, phase: tr("Готово"), progress: 1, done: true, step: steps.length, steps })
      this.opts.emit('mods:changed', { serverId: id })
      return { ok: true, to, updated, disabled }
    } catch (err) {
      const reason = (err as Error).message
      // put everything back: program files, mods, config, and the world (the new version may have touched it)
      if (snap) {
        host.progress(tr("Не взлетело — возвращаю как было…"), 3)
        if (s.isRunning()) {
          await this.stopServer(id).catch(() => undefined)
          await s.waitForExit()
        }
        const jars = [before.jarFile, ...(newJar && newJar !== before.jarFile ? [newJar] : [])]
        // Windows may hold the files of the server that has just stopped for a moment: a few tries before giving up
        const failed = await retry(() => restoreProgram(s.dir, snap!, s.config.type, jars), 4).then(
          () => undefined,
          (e: Error) => tr("Файлы сервера вернуть не удалось ({0}). Старые ядро и моды сохранены в папке {1}.", e.message, snap!)
        )
        await this.updateServer(id, before)
        const worldFailed = backupId
          ? await retry(() => this.backups.restore(id, backupId!, false), 4).then(
              () => undefined,
              (e: Error) => tr("Мир вернуть не удалось ({0}). Он цел в бэкапе «Перед переходом на {1}» — восстановите его во вкладке «Бэкапы».", e.message, to)
            )
          : undefined
        if (failed || worldFailed) {
          // never claim "everything is back" when it is not, and never delete the only copy of the old files
          keepSnap = !!failed
          const text = [reason, failed, worldFailed].filter(Boolean).join(' ')
          this.opts.logger?.error('Migration rollback failed', new Error(text))
          s.systemLine(tr("Переход на {0} не удался, и вернуть всё как было получилось не полностью. {1}", to, text))
          host.notify(tr("{0}: переход на Minecraft {1} не удался, откат выполнен не полностью. {2}", s.config.name, to, text), false)
          this.updateLocked.delete(id)
          this.opts.emit('progress', { taskId, phase: tr("Ошибка"), done: true, error: text, step: 3, steps })
          this.opts.emit('mods:changed', { serverId: id })
          throw new Error(text)
        }
        s.systemLine(tr("Переход на {0} не удался, всё возвращено как было. Причина: {1}", to, reason))
        host.notify(tr("{0}: переход на Minecraft {1} не удался, всё возвращено. {2}", s.config.name, to, reason), false)
        this.updateLocked.delete(id)
        if (wasRunning) await this.startServer(id, { skipModCheck: true }).catch(() => undefined)
        this.opts.emit('progress', { taskId, phase: tr("Возвращено как было"), done: true, error: reason, step: 3, steps })
        this.opts.emit('mods:changed', { serverId: id })
        return { ok: false, to, reason, updated: 0, disabled: 0 }
      }
      this.updateLocked.delete(id)
      this.opts.emit('progress', { taskId, phase: tr("Ошибка"), done: true, error: reason, step: 0, steps })
      throw err
    } finally {
      this.updateLocked.delete(id)
      if (snap && !keepSnap) await rm(snap, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private updateHost(id: string, taskId: string, steps: string[]): UpdateHost {
    const s = this.server(id)
    return {
      stop: async () => {
        await this.stopServer(id)
        await s.waitForExit()
        this.updateLocked.add(id)
      },
      start: async () => {
        this.updateLocked.delete(id)
        await this.startServer(id, { skipModCheck: true })
      },
      waitOnline: (ms) =>
        new Promise((resolve) => {
          const t0 = Date.now()
          const tick = () => {
            const st = s.state.status
            if (st === 'online') return resolve(true)
            if (st === 'crashed' || (st === 'offline' && Date.now() - t0 > 3000) || Date.now() - t0 > ms) return resolve(false)
            setTimeout(tick, 500)
          }
          tick()
        }),
      backup: async (comment) => (await this.backups.createBackup(id, 'manual', comment)).id,
      doctor: async () => {
        if (loaderOf(s.config.type) === 'none') return null
        const report = await this.doctor.report(this.modRef(id)).catch(() => null)
        return report && report.issues.some((i) => i.severity === 'error') ? summarize(report) : null
      },
      setJarFile: async (jarFile) => void (await this.updateServer(id, { jarFile })),
      freeBytes: (dir) => freeBytes(dir),
      notify: (text, ok) => void this.telegram.notify(escapeHtml(text), ok ? 'startStop' : 'crash'),
      log: (line) => s.systemLine(line),
      progress: (phase, step, p) => this.opts.emit('progress', { taskId, phase, progress: p, step, steps })
    }
  }

  async updateStatus(id: string): Promise<UpdateCenterStatus> {
    // the recovery at start decides whether this server is blocked
    await this.recovered
    const s = this.server(id)
    return { check: this.updates.lastCheck(id), history: await this.updates.historyFor(id, s.dir), busy: this.updates.isBusy(id), recoveryRequired: this.updateRecoveryRequired.get(id) }
  }

  checkUpdates(id: string) {
    return this.updates.check(this.updateRef(id))
  }

  /** Runs one update transaction; progress as `progress` events, the history entry as the result. */
  async applyUpdates(id: string, keys: string[], taskId: string): Promise<UpdateHistoryEntry> {
    this.checkLicense(false)
    const steps = [tr(tr("Проверка")), tr(tr("Резервная копия")), tr(tr("Загрузка")), tr(tr("Остановка")), tr(tr("Замена файлов")), tr(tr("Запуск и проверка"))]
    try {
      const entry = await this.updates.apply(this.updateRef(id), keys, this.updateHost(id, taskId, steps))
      this.opts.emit('progress', { taskId, phase: tr(tr("Готово")), progress: 1, done: true, step: steps.length, steps })
      this.emitServers()
      return entry
    } catch (err) {
      this.opts.emit('progress', { taskId, phase: tr(tr("Ошибка")), done: true, error: (err as Error).message, steps })
      this.emitServers()
      throw err
    } finally {
      this.updateLocked.delete(id)
    }
  }

  async rollbackUpdate(id: string, txId: string, taskId: string): Promise<UpdateHistoryEntry> {
    const steps = [tr(tr("Остановка")), tr(tr("Возврат файлов"))]
    try {
      const entry = await this.updates.rollback(this.updateRef(id), txId, this.updateHost(id, taskId, steps))
      this.opts.emit('progress', { taskId, phase: tr(tr("Готово")), progress: 1, done: true, step: steps.length, steps })
      this.emitServers()
      return entry
    } catch (err) {
      this.opts.emit('progress', { taskId, phase: tr(tr("Ошибка")), done: true, error: (err as Error).message, steps })
      throw err
    } finally {
      this.updateLocked.delete(id)
    }
  }

  async setUpdatePinned(id: string, key: string, pinned: boolean): Promise<string[]> {
    const pins = new Set(this.server(id).config.updatePins ?? [])
    if (pinned) pins.add(key)
    else pins.delete(key)
    await this.updateServer(id, { updatePins: [...pins].slice(0, 500) })
    return [...pins]
  }

  // ------------------------------------------------------------ cloning (the file work is in ServerClone.ts)

  private cloneJobs = new Map<string, AbortController>()
  /** Originals being copied: not removed meanwhile; in 'stop' mode not started either (cloneLocked). */
  private cloneSources = new Set<string>()
  private cloneLocked = new Set<string>()
  private cloneReservedPorts = new Set<number>()
  private clonePortQueue: Promise<void> = Promise.resolve()

  private async reserveClonePort(start: number, taken: Set<number>, udp = false): Promise<number> {
    let release!: () => void
    const previous = this.clonePortQueue
    this.clonePortQueue = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      // what registered servers use is read again here, inside the queue: a parallel clone may have
      // registered (and dropped its reservation) while this one was waiting with an older list
      const now = await this.takenPorts()
      const unavailable = new Set([...taken, ...now.game, ...now.rcon, ...now.bedrock, ...this.cloneReservedPorts])
      const port = udp ? await freeUdpPort(start, unavailable) : await freePort(start, unavailable)
      this.cloneReservedPorts.add(port)
      return port
    } finally { release() }
  }

  /** Folders a copy must never be written into or around: BlockPilot's own data (secrets, settings) and backups. */
  private protectedDirs(): string[] {
    return [this.opts.dataDir, this.backupRoot()]
  }

  /** Ports in use by registered servers (game, RCON, Bedrock), read from their files and runtime state. */
  private async takenPorts(): Promise<{ game: Set<number>; rcon: Set<number>; bedrock: Set<number> }> {
    const game = new Set<number>()
    const rcon = new Set<number>()
    const bedrock = new Set<number>()
    for (const s of this.processes.all()) {
      const props = await readPropertiesFile(join(s.dir, 'server.properties')).catch(() => ({}) as Record<string, string>)
      game.add(Number(props['server-port'] || 25565))
      if (props['rcon.port']) rcon.add(Number(props['rcon.port']))
      if (s.config.rconPort) rcon.add(s.config.rconPort)
      if (s.state.port) game.add(s.state.port)
      const b = await geyserPort(s.dir)
      if (b) bedrock.add(b)
    }
    return { game, rcon, bedrock }
  }

  /** What a copy would take and whether it can be made; nothing is written. */
  async clonePlan(id: string, input: CloneInput): Promise<ClonePlan> {
    const s = this.server(id)
    const parent = resolve(input.parentDirectory?.trim() || this.defaultServersDir())
    const name = input.name.trim() || tr(tr("{0} — копия"), s.config.name)
    if (input.folderName?.trim() === '.' || input.folderName?.trim() === '..') throw new Error(tr("Недопустимое имя папки"))
    const destination = resolve(parent, input.folderName?.trim() || uniqueFolder(parent, name))
    const warnings: string[] = []
    let problem: string | undefined
    try {
      this.checkLicense(true)
    } catch (e) {
      problem = (e as Error).message
    }
    if (!existsSync(s.dir)) problem ??= tr(tr("Папка оригинала не найдена: {0}"), s.dir)
    const launch = resolve(s.dir, s.config.jarFile)
    if (!problem && !existsSync(launch)) problem = tr(tr("Файл запуска оригинала не найден: {0}"), s.config.jarFile)
    problem ??=
      (await destinationProblem(
        s.dir,
        destination,
        this.processes.all().filter((x) => x !== s).map((x) => x.dir),
        this.protectedDirs()
      )) ?? undefined
    const scan = problem && !existsSync(s.dir) ? { files: [], dirs: [], bytes: 0, skipped: [], worlds: [] } : await scanSource(s.dir, input.mode)
    const free = await freeBytes(parent)
    const need = spaceNeeded(scan.bytes)
    const gb = (n: number) => (n / 1024 ** 3).toFixed(n < 10 * 1024 ** 3 ? 2 : 1)
    if (!problem && free !== undefined && free < need) problem = tr(tr("Не хватает места на диске: нужно {0} ГБ, свободно {1} ГБ"), gb(need), gb(free))
    const running = s.isRunning()
    const hotAvailable = running && s.state.status === 'online' && s.rcon.connected
    if (scan.skipped.some((x) => x.reason === 'symlink')) warnings.push(tr(tr("Символические ссылки не копируются: {0}"), scan.skipped.filter((x) => x.reason === 'symlink').map((x) => x.rel).slice(0, 5).join(', ')))
    if (scan.skipped.some((x) => x.reason !== 'symlink')) warnings.push(tr(tr("Пропущено файлов, которые нельзя прочитать или скопировать: {0}"), scan.skipped.filter((x) => x.reason !== 'symlink').length))
    if (running && input.mode === 'full' && !hotAvailable) warnings.push(tr(tr("Сервер запущен, а RCON не подключён: на время копирования его придётся остановить (с сохранением мира), потом он запустится снова.")))
    if (input.mode === 'fresh' && scan.worlds.length === 0) warnings.push(tr(tr("Мир у оригинала не найден — копия всё равно создаст новый при первом запуске.")))
    return {
      sourceId: id,
      sourceName: s.config.name,
      name,
      destination,
      mode: input.mode,
      bytes: scan.bytes,
      files: scan.files.length,
      freeBytes: free,
      needBytes: need,
      worlds: scan.worlds,
      skipped: scan.skipped,
      running,
      hotAvailable,
      problem,
      warnings
    }
  }

  cancelClone(taskId: string): void {
    this.cloneJobs.get(taskId)?.abort()
  }

  /**
   * Turns autosave back on after a hot copy. RCON must confirm `save-on`; it is retried, and if RCON stays
   * silent the command still goes to the console (stdin), the owner is warned (log, toast, Telegram) and told
   * how to check. The running server is never stopped for it: a stopped server loses its players, a server
   * with autosave possibly off only needs `save-on` typed once more. Returns whether RCON confirmed it.
   */
  private async restoreCloneAutosave(id: string): Promise<boolean> {
    const server = this.server(id)
    for (let attempt = 1; attempt <= 3; attempt++) {
      if ((await server.query('save-on', 15_000)) !== null) return true
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt))
    }
    const sent = await server.silent('save-on').catch(() => false)
    const message = sent
      ? tr(tr("Не удалось подтвердить, что автосохранение снова включено: команда save-on отправлена в консоль без ответа. Проверьте консоль сервера или введите save-on ещё раз."))
      : tr(tr("Автосохранение могло остаться выключенным: команда save-on не дошла до сервера. Введите save-on в консоли или перезапустите сервер."))
    server.systemLine(message)
    this.opts.logger?.error(`${server.config.name}: save-on not confirmed after a clone`)
    this.opts.emit('toast', { kind: 'warning', title: server.config.name, message })
    void this.telegram.notify(tr("⚠️ {0}: {1}", escapeHtml(server.config.name), escapeHtml(message)), 'crash')
    return false
  }

  /**
   * Makes an independent copy of a server: own folder, id, ports and RCON secret, no inherited external
   * integrations (tunnel address, UPnP, daily restart, sleep, auto backups). A running original is either
   * copied consistently over RCON (save-off → save-all flush → copy → save-on) or stopped gracefully, copied
   * and started again; without one of those the copy is refused rather than made from a world mid-write.
   */
  async cloneServer(id: string, input: CloneInput, taskId: string): Promise<ServerSummary> {
    const s = this.server(id)
    if (this.cloneJobs.has(taskId)) throw new Error(tr(tr("Это копирование уже идёт")))
    if (this.cloneSources.has(id)) throw new Error(tr(tr("Этот сервер уже копируется")))
    const steps = [tr(tr("Проверка")), tr(tr("Сохранение мира")), tr(tr("Копирование файлов")), tr(tr("Настройка копии"))]
    let step = 0
    const progress = (phase: string, p?: number) => this.opts.emit('progress', { taskId, phase, progress: p, step, steps })
    const ctrl = new AbortController()
    this.cloneJobs.set(taskId, ctrl)
    this.cloneSources.add(id)
    let tmp: string | undefined
    let placed: string | undefined
    let registered = false
    const reservedPorts: number[] = []
    let savingOff = false
    let restartAfter = false
    const checkAbort = () => {
      if (ctrl.signal.aborted) throw abortError()
    }
    try {
      progress(tr(tr("Проверка места и папок…")))
      const plan = await this.clonePlan(id, input)
      if (plan.problem) throw new Error(plan.problem)
      await assertWritable(dirname(plan.destination))
      checkAbort()

      step = 1
      if (s.isRunning() && input.mode === 'full') {
        const how = input.whileRunning ?? (plan.hotAvailable ? 'hot' : undefined)
        if (how === 'hot') {
          if (!s.rcon.connected) throw new Error(tr(tr("[CLONE_STOP] RCON не подключён — копировать работающий сервер на ходу нельзя. Выберите «Остановить на время копирования».")))
          progress(tr(tr("Сохранение мира (save-off, save-all flush)…")))
          if ((await s.query('save-off', 15_000)) === null) throw new Error(tr(tr("[CLONE_STOP] Сервер не ответил на save-off по RCON. Выберите «Остановить на время копирования».")))
          savingOff = true
          s.systemLine(tr(tr("Копия сервера: автосохранение выключено на время копирования")))
          if ((await s.query(saveAllCommand(s.config.type, s.config.version), 180_000)) === null) throw new Error(tr(tr("[CLONE_STOP] Сервер не подтвердил сохранение мира — копия могла бы получиться повреждённой. Выберите «Остановить на время копирования».")))
        } else if (how === 'stop') {
          progress(tr(tr("Остановка сервера (мир сохраняется)…")))
          this.cloneLocked.add(id)
          restartAfter = true
          await this.stopServer(id)
          await s.waitForExit()
          if (s.isRunning()) throw new Error(tr(tr("Сервер не остановился — копирование отменено")))
        } else {
          throw new Error(tr(tr("[CLONE_STOP] Сервер запущен: выберите, копировать его на ходу (нужен RCON) или остановить на время копирования.")))
        }
      }
      checkAbort()

      step = 2
      progress(tr(tr("Копирование файлов…")), 0)
      const scan = await scanSource(s.dir, input.mode, ctrl.signal)
      const copy = await copyTree(s.dir, plan.destination, scan, { signal: ctrl.signal, onProgress: (b, total) => progress(tr(tr("Копирование файлов…")), total ? b / total : 1) })
      tmp = copy.dir
      // the original goes back to normal as soon as its files are read
      if (savingOff) {
        await this.restoreCloneAutosave(id)
        savingOff = false
      }

      step = 3
      progress(tr(tr("Настройка копии: порты, RCON, пути…")))
      const taken = await this.takenPorts()
      const gamePort = await this.reserveClonePort(25565, new Set([...taken.game, ...taken.rcon, ...taken.bedrock]))
      reservedPorts.push(gamePort)
      const rconPort = await this.reserveClonePort(25575, new Set([...taken.game, ...taken.rcon, ...taken.bedrock, gamePort]))
      reservedPorts.push(rconPort)
      const rconPassword = newRconPassword()
      await writeIdentity(tmp, { gamePort, rconPort, rconPassword })
      if (await geyserPort(tmp)) {
        const bedrockPort = await this.reserveClonePort(19132, new Set([...taken.game, ...taken.rcon, ...taken.bedrock, gamePort, rconPort]), true)
        reservedPorts.push(bedrockPort)
        await setGeyserPort(tmp, bedrockPort)
      }
      await rewriteSourcePaths(tmp, s.dir, plan.destination, scan.files)
      checkAbort()
      await placeCopy(tmp, plan.destination)
      placed = plan.destination
      tmp = undefined

      this.checkLicense(true)
      const src = s.config
      const at = Date.now()
      const swapDir = (text: string) => text.split(resolve(s.dir)).join(resolve(plan.destination))
      const cfg: ServerConfig = this.normalize({
        ...src,
        id: randomUUID(),
        name: plan.name,
        directory: plan.destination,
        jarFile: retargetJar(src.jarFile, s.dir),
        jvmArgs: swapDir(src.jvmArgs ?? ''),
        serverArgs: swapDir(src.serverArgs ?? 'nogui'),
        rconPort,
        rconPassword,
        // a copy does not inherit the original's public identity or automation
        autoRestart: false,
        openPortOnStart: false,
        tunnelAddress: undefined,
        schedule: undefined,
        sleep: src.sleep ? { ...src.sleep, enabled: false } : undefined,
        backup: { ...src.backup, autoEnabled: false },
        createdAt: at,
        clonedFrom: { id: src.id, name: src.name, at, mode: input.mode }
      })
      await this.persistConfig(cfg)
      registered = true
      const copyServer = this.attach(cfg)
      this.emitServers()
      this.opts.emit('progress', { taskId, phase: tr(tr("Готово")), progress: 1, done: true, step: steps.length, steps })
      return this.summary(copyServer)
    } catch (err) {
      // only what this operation created: the temporary folder, or the finished copy if it never got registered
      if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
      if (placed && !registered) await rm(placed, { recursive: true, force: true }).catch(() => undefined)
      const message = (err as Error).message
      this.opts.emit('progress', { taskId, phase: tr(tr("Ошибка")), done: true, error: message.replace(/^\[[A-Z_]+\]\s*/, ''), step, steps })
      if ((err as Error).name !== 'AbortError') this.opts.logger?.error(`Clone of ${s.config.name} failed`, err)
      throw err
    } finally {
      // a stopped server starts with autosave on anyway; a running one is asked (and warned about) here
      if (savingOff && s.isRunning()) await this.restoreCloneAutosave(id).catch(() => false)
      // a registered copy keeps its ports reserved for this session: dropping them right after registration
      // left a window where a parallel clone could see neither the reservation nor the new server's files
      if (!registered) for (const port of reservedPorts) this.cloneReservedPorts.delete(port)
      this.cloneJobs.delete(taskId)
      this.cloneSources.delete(id)
      this.cloneLocked.delete(id)
      if (restartAfter) await this.startServer(id, { skipModCheck: true }).catch((e) => s.systemLine(tr(tr("Не удалось снова запустить сервер после копирования: {0}"), (e as Error).message)))
    }
  }

  /**
   * Why a server's folder must not be moved to the trash: not a plain folder, a disk root, the home or
   * BlockPilot's own folders, or shared with another registered server (a copy never deletes its original).
   */
  private async deletionProblem(s: ManagedServer): Promise<string | null> {
    const { lstat } = await import('node:fs/promises')
    const dir = resolve(s.dir)
    const n = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? resolve(p).toLowerCase() : resolve(p))
    const inside = (a: string, b: string) => n(a) === n(b) || n(a).startsWith(n(b).endsWith(sep) ? n(b) : n(b) + sep)
    const st = await lstat(dir).catch(() => null)
    if (!st) return null
    if (st.isSymbolicLink() || !st.isDirectory()) return tr(tr("Папка сервера — не обычная папка, удалять её файлы BlockPilot не будет"))
    if (n(dirname(dir)) === n(dir)) return tr(tr("Папка сервера — корень диска, удалять её нельзя"))
    for (const p of [homedir(), join(homedir(), 'Desktop'), join(homedir(), 'Documents')]) if (n(p) === n(dir)) return tr(tr("Это системная папка пользователя, удалять её нельзя"))
    for (const p of this.protectedDirs()) if (inside(dir, p) || inside(p, dir)) return tr(tr("В этой папке данные BlockPilot, удалять её нельзя"))
    for (const o of this.processes.all()) if (o !== s && (inside(dir, o.dir) || inside(o.dir, dir))) return tr(tr("Эту папку использует и сервер «{0}» — файлы не удалены, чтобы не повредить его"), o.config.name)
    return null
  }

  async removeServer(id: string, deleteFiles: boolean): Promise<void> {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr(tr("Сначала остановите сервер")))
    if (this.cloneSources.has(id)) throw new Error(tr(tr("С этого сервера сейчас делается копия — удалите его после окончания")))
    if (deleteFiles) {
      const problem = await this.deletionProblem(s)
      if (problem) throw new Error(problem)
    }
    await this.sleep.cancel(id)
    const dir = s.dir
    this.trackers.get(id)?.dispose()
    this.trackers.delete(id)
    this.rollbacks.delete(id)
    this.areaRollbacks.delete(id)
    this.watchdog.unwatch(id)
    this.monitor.untrack(id)
    this.backups.unregister(id)
    this.processes.remove(id)
    await this.serversStore.update((d) => ({ servers: d.servers.filter((x) => x.id !== id) }))
    if (deleteFiles && existsSync(dir)) await env.trash(dir)
    this.emitServers()
  }

  async playerAction(id: string, action: PlayerAction): Promise<CommandResult> {
    const s = this.server(id)
    const cmds = actionToCommands(action, s.config.type)
    let last: CommandResult = { ok: false, via: 'none' }
    for (const c of cmds) {
      last = await s.exec(c, 'rcon')
      if (!last.ok) break
    }
    // ops/whitelist/bans changed — refresh the player list soon
    setTimeout(() => this.tracker(id).emit('changed'), 800)
    return last
  }

  /** Player rollback from a backup (one PlayerRollback per server, it serializes its own work). */
  playerRollback(id: string): PlayerRollback {
    const s = this.server(id)
    const tracker = this.tracker(id)
    if (this.backups.isRestoring(id)) throw new Error(tr("Идёт восстановление из бэкапа — откат игрока можно будет сделать, когда оно закончится"))
    if (this.cloneLocked.has(id)) throw new Error(tr("Сервер сейчас копируется — откат игрока можно будет сделать, когда копирование закончится"))
    let r = this.rollbacks.get(id)
    if (!r) {
      r = new PlayerRollback({
        serverDir: s.dir,
        levelDir: () => tracker.levelDir(),
        backups: () => this.backups.list(id),
        undoDir: join(this.backups.serverDir(id), 'player-rollback'),
        uuidCandidates: async (name) => {
          const p = (await tracker.list()).find((x) => x.name.toLowerCase() === name.toLowerCase())
          return [...new Set([p?.uuid, offlineUuid(name)].filter(Boolean) as string[])]
        },
        isRunning: () => s.isRunning(),
        isOnline: (name) => tracker.isOnline(name),
        saveAll: async () => void (await s.saveAll(false, 15_000)),
        kick: async (name, reason) => (await s.exec(`kick ${name} ${reason}`, 'rcon')).ok,
        log: (text) => s.systemLine(text)
      })
      this.rollbacks.set(id, r)
    }
    return r
  }

  areaRollback(id: string): AreaRollback {
    const s = this.server(id)
    if (this.backups.isRestoring(id)) throw new Error(tr("Идёт восстановление из бэкапа — откат участка можно будет сделать, когда оно закончится"))
    if (this.cloneLocked.has(id)) throw new Error(tr("Сервер сейчас копируется — откат участка можно будет сделать, когда копирование закончится"))
    let r = this.areaRollbacks.get(id)
    if (!r) {
      r = new AreaRollback({
        serverDir: s.dir,
        levelDir: () => this.tracker(id).levelDir(),
        backups: () => this.backups.list(id),
        undoDir: join(this.backups.serverDir(id), 'area-rollback'),
        isRunning: () => s.isRunning(),
        log: (text) => s.systemLine(text)
      })
      this.areaRollbacks.set(id, r)
    }
    return r
  }

  /** Runs an area rollback or its undo on a stopped server; with `restart`, stops a running one and starts it again. */
  async withServerStopped<T>(id: string, restart: boolean, fn: () => Promise<T>): Promise<T> {
    const s = this.server(id)
    const was = s.isRunning()
    if (was && !restart) throw new Error(tr("Остановите сервер: запущенный сервер держит чанки в памяти и сохранит их поверх отката"))
    if (was) {
      s.systemLine(tr("Остановка для отката участка…"))
      await this.stopServer(id)
      await s.waitForExit()
    }
    try {
      return await fn()
    } finally {
      if (was) await this.startServer(id, { skipModCheck: true })
    }
  }

  async adminLists(id: string): Promise<AdminLists> {
    const s = this.server(id)
    const read = async <T>(f: string): Promise<T[]> => {
      try {
        return JSON.parse(await readFile(join(s.dir, f), 'utf8')) as T[]
      } catch {
        return []
      }
    }
    const props = await s.properties()
    return {
      whitelistEnabled: props['white-list'] === 'true',
      whitelist: await read<{ name: string; uuid?: string }>('whitelist.json'),
      ops: await read<{ name: string; uuid?: string; level: number }>('ops.json'),
      bannedPlayers: await read('banned-players.json'),
      bannedIps: await read('banned-ips.json')
    }
  }

  async gamerules(id: string, names: string[]): Promise<GameruleValue[]> {
    const s = this.server(id)
    const out: GameruleValue[] = []
    for (const name of names) {
      if (!/^[a-zA-Z0-9_:]+$/.test(name)) continue
      const res = await s.query(`gamerule ${name}`)
      out.push({ name, value: res ? parseGameruleValue(res) : null })
    }
    return out
  }

  async setGamerule(id: string, name: string, value: string): Promise<CommandResult> {
    if (!/^[a-zA-Z0-9_:]+$/.test(name) || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error(tr(tr("Неверное правило")))
    return this.server(id).exec(`gamerule ${name} ${value}`, 'rcon')
  }

  /** Writes server-icon.png (a 64×64 PNG; the game ignores any other size) or removes it. Read by the server on start. */
  async setServerIcon(id: string, pngBase64: string | null | undefined): Promise<void> {
    const s = this.server(id)
    const file = join(s.dir, 'server-icon.png')
    if (!pngBase64) {
      await rm(file, { force: true })
    } else {
      const png = Buffer.from(pngBase64, 'base64')
      const size = pngSize(png)
      if (!size || size.width !== 64 || size.height !== 64) throw new Error(tr(tr("Картинка сервера должна быть PNG 64×64")))
      await writeFile(`${file}.tmp`, png)
      await rename(`${file}.tmp`, file)
    }
    this.emitServers()
  }

  // ---- hardcore runs: everyone dead → 60 s to cancel → the world goes to the graveyard, a new one starts ----

  private wipeTimers = new Map<string, NodeJS.Timeout[]>()
  private checkTimers = new Map<string, NodeJS.Timeout>()

  /** Turns "wipe the world when everyone has died" on or off; a new run starts counting now. */
  async setHardcoreWipe(id: string, on: boolean): Promise<void> {
    const s = this.server(id)
    if (on && (await readPropertiesFile(join(s.dir, 'server.properties'))).hardcore !== 'true') throw new Error(tr(tr("Сначала включите хардкор")))
    const prev = s.config.hardcoreRun
    await this.updateServer(id, { hardcoreRun: on && !prev?.wipe ? { ...newRun(prev, true), startedAt: Date.now(), deaths: [] } : newRun(prev, on) })
    if (!on) this.cancelHardcoreWipe(id, true)
  }

  private async onHardcoreDeath(id: string, name: string, message: string): Promise<void> {
    const s = this.processes.all().find((x) => x.id === id)
    const run = s?.config.hardcoreRun
    if (!s || !run?.wipe || !this.tracker(id).isOnline(name)) return
    await this.updateServer(id, { hardcoreRun: { ...run, deaths: [...run.deaths, { name, at: Date.now(), message }].slice(-200) } }).catch(() => undefined)
    this.scheduleHardcoreCheck(id)
  }

  /** The player list polls every 5 s: check a little later, when the dead player's state has arrived. */
  private scheduleHardcoreCheck(id: string): void {
    if (!this.processes.all().find((x) => x.id === id)?.config.hardcoreRun?.wipe) return
    clearTimeout(this.checkTimers.get(id))
    this.checkTimers.set(id, setTimeout(() => void this.checkHardcoreRun(id).catch(() => undefined), 7000))
  }

  async checkHardcoreRun(id: string): Promise<boolean> {
    const s = this.server(id)
    const run = s.config.hardcoreRun
    if (!run?.wipe || s.state.status !== 'online' || this.wipeTimers.has(id)) return false
    const props = await readPropertiesFile(join(s.dir, 'server.properties'))
    if (props.hardcore !== 'true') return false
    const world = join(s.dir, props['level-name'] || 'world')
    const states: { name: string; dead: boolean }[] = []
    for (const p of participants(await this.tracker(id).list(), run)) {
      // offline and no file (never really played here): not a participant
      const dead = p.online ? isDead(p) : p.uuid ? await offlineDead(world, p.uuid).catch(() => null) : null
      if (dead !== null) states.push({ name: p.name, dead })
    }
    if (!everyoneDead(states, run)) return false
    this.startWipeCountdown(id)
    return true
  }

  private say(id: string, text: string, color = 'red'): void {
    void this.server(id).exec(`tellraw @a ${JSON.stringify({ text, color })}`, 'rcon').catch(() => undefined)
  }

  private startWipeCountdown(id: string): void {
    const s = this.server(id)
    const endsAt = Date.now() + WIPE_COUNTDOWN_MS
    s.setState({ hardcoreWipeAt: endsAt })
    s.systemLine(tr("Хардкор: все погибли. Мир будет удалён через 60 с — отменить можно в BlockPilot или в Telegram"))
    this.say(id, tr("☠ Все погибли. Мир будет удалён через 60 секунд."))
    void this.telegram.alert(tr("☠ <b>{0}</b>: все погибли. Через минуту мир уйдёт на кладбище и начнётся новый забег.", escapeHtml(s.config.name)), [[{ text: tr("✋ Отменить удаление"), callback_data: `hcwipe:${id}` }]])
    this.wipeTimers.set(id, [
      setTimeout(() => this.say(id, tr("☠ Мир будет удалён через 30 секунд.")), WIPE_COUNTDOWN_MS - 30_000),
      setTimeout(() => this.say(id, tr("☠ Мир будет удалён через 10 секунд.")), WIPE_COUNTDOWN_MS - 10_000),
      setTimeout(() => void this.wipeHardcoreWorld(id).catch((e) => s.systemLine(tr("Не удалось удалить мир: {0}", (e as Error).message))), WIPE_COUNTDOWN_MS)
    ])
  }

  /** Calls off the countdown; false when there was none. */
  cancelHardcoreWipe(id: string, silent = false): boolean {
    const timers = this.wipeTimers.get(id)
    if (!timers) return false
    for (const tm of timers) clearTimeout(tm)
    this.wipeTimers.delete(id)
    const s = this.server(id)
    s.setState({ hardcoreWipeAt: undefined })
    if (!silent) {
      s.systemLine(tr("Хардкор: удаление мира отменено"))
      this.say(id, tr("Удаление мира отменено."), 'green')
    }
    return true
  }

  /** The end of a run: summary, stop, world to the graveyard, backups deleted, a new seed, start. */
  private async wipeHardcoreWorld(id: string): Promise<void> {
    const s = this.server(id)
    this.wipeTimers.delete(id)
    const run = s.config.hardcoreRun
    if (!run) return
    const summary = runSummary(run)
    this.say(id, '☠ ' + summary, 'gold')
    await this.planned(id, async () => {
      if (s.isRunning()) {
        await this.stopServer(id)
        await s.waitForExit()
      }
      s.setState({ hardcoreWipeAt: undefined })
      const propsFile = join(s.dir, 'server.properties')
      const props = await readPropertiesFile(propsFile)
      const graveyard = join(this.opts.dataDir, 'hardcore-graveyard', id)
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
      await moveToGraveyard(s.dir, props['level-name'] || 'world', graveyard, `run-${run.run}-${stamp}`)
      await pruneGraveyard(graveyard)
      // a true run leaves nothing to restore
      for (const b of await this.backups.list(id).catch(() => [])) await this.backups.remove(id, b.id).catch(() => undefined)
      await writePropertiesFile(propsFile, { 'level-seed': '', hardcore: 'true', difficulty: 'hard' })
      await this.updateServer(id, { hardcoreRun: { wipe: true, run: run.run + 1, startedAt: Date.now(), deaths: [] } })
      s.systemLine(tr("Хардкор: {0} Мир перенесён на кладбище, начинается забег №{1}", summary, run.run + 1))
      await this.startServer(id, { skipModCheck: true })
    })
    void this.telegram.alert(tr("☠ <b>{0}</b>: {1}\n\n🌱 Новый мир создан, начался забег №{2}.", escapeHtml(s.config.name), escapeHtml(summary), run.run + 1))
  }

  /**
   * Hardcore: one life, then spectator. server.properties says it for a new world; an existing world keeps
   * the flag in level.dat, so both are set. A running server would save its own level.dat over the change,
   * so it is stopped first and started again.
   */
  async setHardcore(id: string, on: boolean): Promise<void> {
    const s = this.server(id)
    const was = s.isRunning()
    if (was) {
      s.systemLine(on ? tr(tr("Включение хардкора: перезапуск сервера…")) : tr(tr("Выключение хардкора: перезапуск сервера…")))
      await this.stopServer(id)
      await s.waitForExit()
    }
    try {
      const propsFile = join(s.dir, 'server.properties')
      const props = await readPropertiesFile(propsFile)
      await writePropertiesFile(propsFile, { hardcore: String(on), ...(on ? { difficulty: 'hard' } : {}) })
      for (const file of await worldHardcoreFiles(s.dir, props['level-name'] || 'world')) await setLevelHardcore(file, on)
      if (!on && s.config.hardcoreRun?.wipe) await this.updateServer(id, { hardcoreRun: { ...s.config.hardcoreRun, wipe: false } })
    } finally {
      if (was) await this.startServer(id, { skipModCheck: true })
    }
  }

  /**
   * The welcome and tour are for a real first start only: no settings file before this run and no
   * servers. An update (settings already there) or a damaged settings file with servers counts as done,
   * so the tour never comes back after an update. Decided once, then kept in settings.json.
   */
  private markOnboarding(settingsExisted: boolean): void {
    if (this.settings.get().onboardingDone !== undefined) return
    const firstRun = !settingsExisted && this.serversStore.get().servers.length === 0
    this.settings.set({ ...this.settings.get(), onboardingDone: !firstRun }).catch(() => undefined)
  }

  totalMemGB(): number {
    return Math.round(totalmem() / 1024 ** 3)
  }

  private shuttingDown: Promise<void> | null = null

  /** Stops everything once; later calls wait for the same shutdown. */
  shutdown(): Promise<void> {
    return (this.shuttingDown ??= this.doShutdown())
  }

  private async doShutdown(): Promise<void> {
    this.processes.closing = true
    this.watchdog.dispose()
    await this.sleep.dispose()
    this.tunnel.stop()
    this.telegram.stopPolling()
    this.scheduler.dispose()
    await this.processes.stopAll()
    await this.network.closeAll(this.processes.all())
    this.monitor.dispose()
    this.guard.dispose()
    this.backups.dispose()
    for (const t of this.trackers.values()) t.dispose()
  }
}
