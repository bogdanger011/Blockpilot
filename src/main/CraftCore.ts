// Wires all core modules together. Has no Electron dependency — Electron specifics
// (dialogs, shell, window) live in ipc.ts / index.ts, which lets tests drive the core directly.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import type {
  AdminLists,
  AppSettings,
  BackupSettings,
  BackupStatus,
  ServerRuntimeState,
  ToolId,
  CloudStatus,
  CatalogType,
  JavaInstall,
  CommandResult,
  CraftEvents,
  CreateServerInput,
  GameruleValue,
  NewServerInput,
  PlayerAction,
  ServerConfig,
  ServerSummary,
  ServerType
} from '@shared/types'
import { DEFAULT_BACKUP_SETTINGS, isPluginServer } from '@shared/minecraft'
import { JsonStore } from './core/Store'
import { ManagedServer, ServerProcessManager } from './core/ServerProcessManager'
import { PlayerTracker } from './core/PlayerTracker'
import { ResourceMonitor } from './core/ResourceMonitor'
import { ModManager, type ModServerRef } from './core/ModManager'
import { ModFixer } from './core/ModFixer'
import { TunnelService } from './core/TunnelService'
import { ItemIcons } from './core/ItemIcons'
import { Secrets } from './core/Secrets'
import { geyserPort } from './core/NetworkHelper'
import { SleepService, normalizeSleep } from './core/SleepService'
import { ensureFloodgateAuth } from './core/Bedrock'
import { exportWorldToSaves, exportWorldZip, importWorld, readLevel, savesRoots } from './core/WorldTransfer'
import { findWorlds } from './core/BackupManager'
import { TelegramService, escapeHtml, type TelegramProtect } from './core/TelegramService'
import { EventEmitter } from 'node:events'
import { Scheduler, isValidTime } from './core/Scheduler'
import { TOOL_PROJECTS, acceptBluemapDownload, chunkyCommands, dimensionDirs, mirrorBackups, sparkUrl, toolsStatus } from './core/ServerTools'
import { diagnoseLog, latestCrashReport, loaderOf, summarize } from './core/ModDoctor'
import { BackupManager, type BackupTarget } from './core/BackupManager'
import { FileManager } from './core/FileManager'
import { GeoIpService } from './core/GeoIp'
import { readPropertiesFile, writePropertiesFile } from './core/ConfigParser'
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

export class CraftCore {
  readonly settings: JsonStore<AppSettings>
  readonly serversStore: JsonStore<ServersFile>
  readonly processes: ServerProcessManager
  readonly monitor = new ResourceMonitor()
  readonly mods = new ModManager()
  readonly doctor = new ModFixer(this.mods)
  readonly tunnel: TunnelService
  readonly itemIcons: ItemIcons
  readonly secrets: Secrets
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

  constructor(private opts: CoreOptions) {
    const outer = opts.emit
    this.opts = opts = {
      ...opts,
      emit: ((e, p) => {
        outer(e, p)
        this.bus.emit(e, p)
      }) as Emit
    }
    this.settings = new JsonStore<AppSettings>(join(opts.dataDir, 'settings.json'), DEFAULT_SETTINGS)
    this.serversStore = new JsonStore<ServersFile>(join(opts.dataDir, 'servers.json'), { servers: [] })
    this.geo.enabled = this.settings.get().geoIpEnabled
    this.itemIcons = new ItemIcons(join(opts.dataDir, 'item-icons'))
    this.secrets = new Secrets(join(opts.dataDir, 'secrets.json'), opts.protect)
    this.tunnel = new TunnelService(join(opts.dataDir, 'tools'), this.secrets, { openUrl: opts.openUrl })
    this.tunnel.on('status', (st) => opts.emit('tunnel', st))
    this.telegram = new TelegramService(
      join(opts.dataDir, 'telegram.json'),
      {
        servers: () => this.processes.all().map((s) => ({ id: s.id, name: s.config.name, status: s.state.status, players: s.state.playersOnline, maxPlayers: s.state.maxPlayers })),
        start: (id) => this.startServer(id),
        stop: (id) => this.stopServer(id),
        restart: async (id) => {
          const s = this.server(id)
          if (s.isRunning()) await s.stop()
          await this.startServer(id, { skipModCheck: true })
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
      restart: async (id) => {
        const s = this.server(id)
        await s.stop()
        await this.startServer(id, { skipModCheck: true })
      },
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
      onConfigChange: (cfg) => {
        void this.persistConfig(cfg)
        this.emitServers()
      }
    })
    this.backups = new BackupManager(() => this.backupRoot())
    this.processes.on('state', (st) => opts.emit('server:state', st))
    this.processes.on('log', (id: string, lines) => opts.emit('server:log', { serverId: id, lines }))
    this.monitor.on('sample', (id: string, sample, memMaxMB: number) => opts.emit('server:stats', { serverId: id, sample, memMaxMB }))
    this.backups.on('status', (st) => opts.emit('backup:status', st))
    this.backups.on('changed', (id: string) => opts.emit('backups:changed', { serverId: id }))
    for (const cfg of this.serversStore.get().servers) this.attach(this.normalize(cfg))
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
  async startServer(id: string, opts: { skipModCheck?: boolean } = {}): Promise<void> {
    this.checkLicense(false)
    const s = this.server(id)
    if (!opts.skipModCheck && !s.isRunning() && loaderOf(s.config.type) !== 'none') {
      const report = await this.doctor.report(this.modRef(id)).catch(() => null)
      // the renderer opens the mod doctor on the [MODS] prefix
      if (report && report.issues.some((i) => i.severity === 'error')) throw new Error(`[MODS] ${summarize(report)}`)
    }
    await this.sleep.beforeStart(id)
    await ensureFloodgateAuth(s.dir).catch(() => false)
    await s.start()
  }

  /** Stop; for a sleeping server this means "stop waiting for players" (closes the port too). */
  async stopServer(id: string): Promise<void> {
    const s = this.server(id)
    if (await this.sleep.cancel(id)) {
      await this.network.onServerStopped(s)
      return
    }
    await s.stop()
  }

  // ------------------------------------------------------------ world transfer

  /** Replaces the server world with a singleplayer world; the old world goes to a backup first. */
  async importWorld(id: string, source: string, force = false) {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr("Остановите сервер, чтобы заменить мир"))
    await this.sleep.cancel(id)
    let backupId: string | undefined
    if ((await findWorlds(s.dir)).length) backupId = (await this.backups.createBackup(id, 'manual', tr("Перед загрузкой другого мира"))).id
    const r = await importWorld({ serverDir: s.dir, serverVersion: s.config.version, bukkit: isPluginServer(s.config.type), source, force })
    s.systemLine(tr("Загружен мир «{0}»{1}", r.name, r.version ? ` (Minecraft ${r.version})` : ''))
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
    this.bus.on('server:diagnosed', ({ id, text }: { id: string; text: string }) => void this.telegram.notify(tr("🔴 <b>{0}</b> упал: {1}", name(id), escapeHtml(text)), 'crash'))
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
      if (was && !b.running) void this.telegram.notify(b.lastError ? tr("⚠️ Бэкап <b>{0}</b> не удался: {1}", name(b.serverId), escapeHtml(b.lastError)) : tr("💾 Бэкап <b>{0}</b> готов", name(b.serverId)), b.lastError ? 'crash' : 'backups')
    })
  }

  /** Explains a crash in plain words (mods, memory, port, EULA, Java, world) and stores it in the server state. */
  private async diagnose(s: ManagedServer, since: number): Promise<void> {
    try {
      const log = s
        .getLogs()
        .slice(-800)
        .map((l) => l.text)
        .join('\n')
      const report = await latestCrashReport(s.dir, since)
      const diagnosis = diagnoseLog(log, report)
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
      icon: input.icon ?? 'grass'
    })
    if (input.acceptEula) await writeEula(cfg.directory)
    await this.persistConfig(cfg)
    const s = this.attach(cfg)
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

  /**
   * One-click server creation: Java → server software → settings → (first start).
   * Everything not given is chosen automatically.
   */
  async createServer(input: CreateServerInput, taskId: string): Promise<ServerSummary> {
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
      if (pack) {
        packPath = pack.path || (await downloadModpack(pack.projectId!, progress, pack.versionId))
        const info = await inspectMrpack(packPath)
        input = { ...input, type: info.type, version: info.mcVersion, name: input.name?.trim() || `${info.name} ${info.version}`.trim() }
        loaderVersion = info.loaderVersion
        packFiles = info.serverFiles
      }
      if (!input.acceptEula && input.startAfter) throw new Error(tr(tr("Чтобы запустить сервер, нужно принять Minecraft EULA")))
      const label = CATALOG_LABELS[input.type]
      const name = input.name?.trim() || `${label} ${input.version}`
      const parent = input.parentDirectory || this.defaultServersDir()
      await mkdir(parent, { recursive: true })
      const base = (input.folderName?.trim() || name).replace(/[<>:"/\\|?*]+/g, '').replace(/\s+/g, '-').replace(/^\.+/, '') || 'minecraft-server'
      let dir = join(parent, base)
      if (input.folderName?.trim()) {
        if (existsSync(dir) && (await readdir(dir)).length > 0) throw new Error(tr(tr("Папка {0} уже существует и не пуста"), dir))
      } else {
        for (let i = 2; existsSync(dir) && (await readdir(dir)).length > 0; i++) dir = join(parent, `${base}-${i}`)
      }

      // 1. Java
      progress(tr(tr("Определение нужной версии Java…")))
      const required = await javaRequirement(input.version)
      const java = !input.javaPath || input.javaPath === 'auto' ? (await ensureJava(required, this.runtimesDir(), progress)).path : input.javaPath

      // 2. Server software
      step = 1
      const res = await installServerSoftware(input.type, input.version, dir, java, progress, { loaderVersion })
      if (packPath) {
        step++
        await installMrpack(packPath, dir, progress)
      }

      // 3. Settings
      step++
      progress(tr(tr("Настройка server.properties…")))
      const port = await this.freeGamePort()
      await writePropertiesFile(join(dir, 'server.properties'), { motd: name, 'server-port': String(port), 'query.port': String(port), 'white-list': 'false', 'enforce-whitelist': 'false' })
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

      // 4. First start (world generation happens in the console)
      step++
      if (input.startAfter) {
        progress(tr(tr("Запуск сервера…")))
        await this.server(summary.config.id).start()
      }
      this.opts.emit('progress', { taskId, phase: tr(tr("Готово")), progress: 1, done: true, step: steps.length, steps })
      return summary
    } catch (err) {
      this.opts.logger?.error(`Create server failed (${input.type} ${input.version})`, err)
      this.opts.emit('progress', { taskId, phase: tr(tr("Ошибка")), done: true, error: (err as Error).message.replace(/^\[[A-Z_]+\]\s*/, ''), step, steps })
      throw err
    }
  }

  async updateServer(id: string, patch: Partial<Omit<ServerConfig, 'id' | 'createdAt'>>): Promise<ServerSummary> {
    const s = this.server(id)
    const next = this.normalize({ ...s.config, ...patch, backup: { ...s.config.backup, ...(patch.backup ?? {}) } })
    if (next.directory !== s.config.directory && s.isRunning()) throw new Error(tr(tr("Остановите сервер, чтобы сменить папку")))
    s.config = next
    await this.persistConfig(next)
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

  async removeServer(id: string, deleteFiles: boolean): Promise<void> {
    const s = this.server(id)
    if (s.isRunning()) throw new Error(tr(tr("Сначала остановите сервер")))
    await this.sleep.cancel(id)
    const dir = s.dir
    this.trackers.get(id)?.dispose()
    this.trackers.delete(id)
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
      const m = res ? /set to:\s*(\S+)/i.exec(res) : null
      out.push({ name, value: m ? m[1] : null })
    }
    return out
  }

  async setGamerule(id: string, name: string, value: string): Promise<CommandResult> {
    if (!/^[a-zA-Z0-9_:]+$/.test(name) || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error(tr(tr("Неверное правило")))
    return this.server(id).exec(`gamerule ${name} ${value}`, 'rcon')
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
    await this.sleep.dispose()
    this.tunnel.stop()
    this.telegram.stopPolling()
    this.scheduler.dispose()
    await this.processes.stopAll()
    await this.network.closeAll(this.processes.all())
    this.monitor.dispose()
    this.backups.dispose()
    for (const t of this.trackers.values()) t.dispose()
  }
}
