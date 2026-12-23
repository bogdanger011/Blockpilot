// Owns the Java child processes: start / stop / force stop, console streaming, RCON, state.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { isAbsolute, join, resolve } from 'node:path'
import type { CommandResult, LogLevel, LogLine, ServerConfig, ServerRuntimeState } from '@shared/types'
import { compareMcVersions, isModdedServer } from '@shared/minecraft'
import { realJava } from './JavaDetector'
import { classifyLine, isFatalLine, isStopCommand, parseEvent, stripFormatting, type LogEvent } from './LogParser'
import { RconClient } from './RconClient'
import { readPropertiesFile, writePropertiesFile } from './ConfigParser'
import { isEulaAccepted, writeEula } from './ServerCatalog'
import { javaEnv } from './javaEnv'
import { t } from '@shared/i18n'
import { lanIpFor } from './NetworkHelper'

const isWin = process.platform === 'win32'
const MAX_LOG_LINES = 5000

export class CraftError extends Error {
  constructor(
    public code: 'EULA_REQUIRED' | 'NOT_FOUND' | 'RUNNING' | 'INVALID' | 'CLOSING' | 'PORT_BUSY',
    message: string
  ) {
    super(`[${code}] ${message}`)
  }
}

export function splitArgs(s: string): string[] {
  return (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'))
}

/**
 * The command that writes the world to disk. `flush` waits for every chunk, but on Paper/Spigot 1.8 and 1.9 it never
 * ends: the server hangs and fills the disk with "All chunks are saved" (700 MB of log in half a minute).
 */
export function saveAllCommand(type: ServerConfig['type'], version: string): string {
  const known = /^\d+\.\d+/.test(version)
  return type !== 'vanilla' && !isModdedServer(type) && known && compareMcVersions(version, '1.10') < 0 ? 'save-all' : 'save-all flush'
}

export function buildLaunchArgs(cfg: ServerConfig, hasUserJvmArgs = false): string[] {
  const args: string[] = []
  const isArgsFile = cfg.jarFile.toLowerCase().endsWith('.txt')
  if (isArgsFile && hasUserJvmArgs) args.push('@user_jvm_args.txt')
  if (cfg.memoryMinGB > 0) args.push(`-Xms${cfg.memoryMinGB}G`)
  args.push(`-Xmx${cfg.memoryMaxGB}G`)
  // Make console output UTF-8 on every OS (Windows consoles default to cp866/cp1251).
  args.push('-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8')
  const own = splitArgs(cfg.jvmArgs)
  // Java 8–17 reads the console and writes logs in the Windows code page: "say Привет" reached players as garbage
  if (!own.some((a) => a.startsWith('-Dfile.encoding='))) args.push('-Dfile.encoding=UTF-8')
  args.push(...own)
  if (isArgsFile) args.push(`@${cfg.jarFile}`)
  else args.push('-jar', cfg.jarFile)
  args.push(...splitArgs(cfg.serverArgs))
  return args
}

export function lanAddress(): string {
  return lanIpFor()
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const srv = createServer()
    srv.once('error', () => res(false))
    srv.listen(port, '127.0.0.1', () => srv.close(() => res(true)))
  })
}

/** Is the game port free on every interface (how Minecraft binds it)? */
export function isGamePortFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const srv = createServer()
    srv.once('error', () => res(false))
    srv.listen({ port, host: '0.0.0.0', exclusive: true }, () => srv.close(() => res(true)))
  })
}

/** Which program listens on a TCP port (Windows: netstat + tasklist), e.g. "java.exe (PID 1234)". */
export function portHolder(port: number): Promise<string | undefined> {
  if (!isWin) return Promise.resolve(undefined)
  const run = (cmd: string, args: string[]) =>
    new Promise<string>((res) => {
      let out = ''
      const p = spawn(cmd, args, { windowsHide: true })
      p.stdout.on('data', (d) => (out += d))
      p.on('error', () => res(''))
      p.on('exit', () => res(out))
    })
  return (async () => {
    const net = await run('netstat', ['-ano', '-p', 'TCP'])
    const line = net.split(/\r?\n/).find((l) => new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'i').test(l))
    const pid = line?.trim().split(/\s+/).pop()
    if (!pid || !/^\d+$/.test(pid)) return undefined
    const task = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])
    const name = /^"([^"]+)"/.exec(task.trim())?.[1]
    return name ? `${name} (PID ${pid})` : `PID ${pid}`
  })().catch(() => undefined)
}

function killTree(pid: number): void {
  if (isWin) {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL') // whole process group (we spawn detached)
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
}

export interface ManagedServerDeps {
  stopTimeoutSec: () => number
  /** The app is shutting down: no new server processes. */
  closing?: () => boolean
  /** A reason this server must not start right now (it is being copied). */
  startBlocked?: () => string | undefined
  /** The Watchdog restarts crashed servers itself: the classic autoRestart then does nothing. */
  crashHandled?: () => boolean
  /** Name of another running server of BlockPilot on this game port. */
  portOwner?: (port: number) => string | undefined
  /** How autoRestart starts the server again: through the app's full start (its checks), not around it. */
  autoStart?: () => Promise<void>
  allocRconPort: (self: ManagedServer) => Promise<number>
  onConfigChange: (cfg: ServerConfig) => void
}

/**
 * A single server: process, console buffer, RCON connection and runtime state.
 * Events: `state` (ServerRuntimeState), `log` (LogLine[]), `log-event` (LogEvent), `exited` ({crashed}).
 */
export class ManagedServer extends EventEmitter {
  state: ServerRuntimeState
  readonly rcon = new RconClient()
  private proc: ChildProcessWithoutNullStreams | null = null
  private logs: LogLine[] = []
  private pending: LogLine[] = []
  private flushTimer: NodeJS.Timeout | null = null
  private lineId = 0
  private lastLevel: LogLevel = 'info'
  private remainder = { stdout: '', stderr: '' }
  private stopRequested = false
  /** Somebody typed /stop in the game or the console: the server going away is not a crash. */
  private stopCommandSeen = false
  /** The server itself reported a fatal error. Minecraft then often still exits with code 0. */
  private fatalSeen = false
  private stopTimer: NodeJS.Timeout | null = null
  /** Runs after a fatal error: mods' threads often keep Java alive although the server inside is gone. */
  private lingerTimer: NodeJS.Timeout | null = null
  /** How long a failed start may take to exit by itself. */
  lingerMs = 15_000
  private rconTimer: NodeJS.Timeout | null = null
  private crashTimes: number[] = []
  private exitWaiters: (() => void)[] = []

  constructor(
    public config: ServerConfig,
    private deps: ManagedServerDeps
  ) {
    super()
    this.setMaxListeners(50)
    this.state = {
      id: config.id,
      status: 'offline',
      playersOnline: 0,
      maxPlayers: 20,
      port: 25565,
      address: `${lanAddress()}:25565`,
      rconConnected: false
    }
    this.rcon.on('disconnected', () => {
      this.setState({ rconConnected: false })
      if (this.state.status === 'online') this.scheduleRconConnect(3000)
    })
    this.rcon.on('error', () => undefined)
    void this.refreshStaticInfo()
  }

  get id(): string {
    return this.config.id
  }

  get dir(): string {
    return this.config.directory
  }

  isRunning(): boolean {
    return this.state.status === 'starting' || this.state.status === 'online' || this.state.status === 'stopping'
  }

  get pid(): number | undefined {
    return this.proc?.pid
  }

  setState(patch: Partial<ServerRuntimeState>): void {
    this.state = { ...this.state, ...patch }
    this.emit('state', this.state)
  }

  getLogs(): LogLine[] {
    return this.logs
  }

  clearLogs(): void {
    this.logs = []
  }

  async properties(): Promise<Record<string, string>> {
    return readPropertiesFile(join(this.dir, 'server.properties'))
  }

  /** Where this computer reaches the server: with server-ip set it listens on that address only, not on localhost. */
  async localHost(): Promise<string> {
    const ip = (await this.properties())['server-ip']?.trim()
    return ip && ip !== '0.0.0.0' && ip !== '::' ? ip : '127.0.0.1'
  }

  /** Reads port / max players from server.properties so the UI shows them while offline. */
  async refreshStaticInfo(): Promise<void> {
    try {
      const props = await this.properties()
      const port = Number(props['server-port'] || 25565)
      this.setState({
        port,
        maxPlayers: Number(props['max-players'] || 20),
        address: `${props['server-ip'] || lanAddress()}:${port}`
      })
    } catch {
      /* folder may be missing */
    }
  }

  private pushLine(text: string, level: LogLevel): void {
    const line: LogLine = { id: ++this.lineId, time: Date.now(), text, level }
    this.logs.push(line)
    // trimmed in steps: moving 5000 lines for every new one froze the program when a server flooded its console
    if (this.logs.length > MAX_LOG_LINES * 1.2) this.logs.splice(0, this.logs.length - MAX_LOG_LINES)
    this.pending.push(line)
    if (this.pending.length > MAX_LOG_LINES * 1.2) this.pending.splice(0, this.pending.length - MAX_LOG_LINES)
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        const batch = this.pending
        this.pending = []
        if (batch.length) this.emit('log', batch)
      }, 60)
    }
  }

  systemLine(text: string): void {
    this.pushLine(`[BlockPilot] ${text}`, 'system')
  }

  private onChunk(src: 'stdout' | 'stderr', chunk: string): void {
    const data = this.remainder[src] + chunk
    const lines = data.split(/\r?\n/)
    this.remainder[src] = lines.pop() ?? ''
    for (const l of lines) this.onLine(l, src)
  }

  private repeat = { key: '', count: 0 }

  /** A server stuck in a loop prints one line thousands of times a second: after 100 in a row they are only counted. */
  private repeated(raw: string): boolean {
    // without the time at the start: "[12:00:01] [Server thread/INFO]: …"
    const key = raw.replace(/^\[[\d:. ]{5,}/, '')
    if (key === this.repeat.key) {
      if (++this.repeat.count === 100) this.systemLine(t("Сервер без остановки повторяет одну и ту же строку. Повторы скрыты."))
      return this.repeat.count >= 100
    }
    if (this.repeat.count >= 100) this.systemLine(t("Скрыто повторов: {0}", this.repeat.count - 99))
    this.repeat = { key, count: 0 }
    return false
  }

  private onLine(raw: string, src: 'stdout' | 'stderr'): void {
    if (this.repeated(raw)) return
    const text = stripFormatting(raw).replace(/^>\s*/, '')
    if (!text.trim()) return
    let level = classifyLine(text, this.lastLevel)
    if (src === 'stderr' && level === 'info' && !text.startsWith('[')) level = 'warn'
    this.lastLevel = level
    this.pushLine(text, level)
    // the last line of a stop: the whole world is on disk, a healthy server exits within a second or two
    if (this.state.status === 'stopping' && /ThreadedAnvilChunkStorage: All dimensions are saved/.test(text)) this.endLingering(this.lingerMs)
    if (isStopCommand(text)) this.stopCommandSeen = true
    else if (isFatalLine(text)) {
      this.fatalSeen = true
      if (this.state.status === 'starting' && /Failed to load datapacks|Failed to start the minecraft server/i.test(text)) this.endLingering(this.lingerMs)
    }
    const ev = parseEvent(text)
    if (ev) this.handleEvent(ev)
  }

  /** Without this a failed start stayed "starting…" forever, with no reason shown. */
  private endLingering(ms: number): void {
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = setTimeout(() => {
      this.lingerTimer = null
      const pid = this.proc?.pid
      if (!pid || this.state.status === 'online') return
      this.systemLine(this.fatalSeen ? t("Сервер остановился из-за ошибки, но процесс Java остался. Закрываю его.") : t("Сервер остановлен и мир сохранён, но какой-то мод держит процесс Java. Закрываю его."))
      killTree(pid)
    }, ms)
  }

  private handleEvent(ev: LogEvent): void {
    switch (ev.kind) {
      case 'done':
        this.setState({ status: 'online', onlineAt: Date.now(), lastError: undefined })
        this.systemLine(t("Сервер запущен за {0} с", ev.seconds.toFixed(1)))
        if (this.config.autoRcon) this.scheduleRconConnect(500)
        break
      case 'version':
        this.setState({ detectedVersion: ev.version })
        if (this.config.version !== ev.version) {
          this.config = { ...this.config, version: ev.version }
          this.deps.onConfigChange(this.config)
        }
        break
      case 'listening':
        this.setState({ port: ev.port, address: `${ev.host || lanAddress()}:${ev.port}` })
        break
      case 'stopping':
        if (this.state.status !== 'stopping') this.setState({ status: 'stopping' })
        // the STOP button has its own timer; /stop in the console or the game had none
        if (!this.stopRequested) this.endLingering(this.deps.stopTimeoutSec() * 1000)
        break
      case 'eula':
        this.setState({ eulaRequired: true, lastError: t("Необходимо принять EULA") })
        break
      case 'java-mismatch':
        // only trust it while starting — plugins may mention Java versions later on
        if (this.state.status === 'starting' && !this.state.javaRequired)
          this.setState({ javaRequired: ev.required, lastError: t("Этому серверу нужна Java {0}", ev.required) })
        break
      case 'bind-failed':
        this.setState({ lastError: ev.noAddress ? t("Адреса из server-ip нет на этом компьютере") : t("Порт {0} уже занят другим процессом", this.state.port) })
        break
      case 'login-failed':
      {
        // the same refusal is often logged twice ("Disconnecting …" and "… lost connection"): one notice, keeping the nick
        const prev = this.state.failedLogin
        const sameMoment = prev && prev.reason === ev.reason && Date.now() - prev.at < 5000
        this.setState({ failedLogin: { name: ev.name ?? (sameMoment ? prev.name : undefined), reason: ev.reason, need: ev.need ?? (sameMoment ? prev.need : undefined), at: Date.now() } })
      }
        break
      case 'plugin-failed':
        if (/^geyser/i.test(ev.name))
          this.systemLine(t("Geyser не запустился — игроки с Bedrock (телефон, Windows 10/11) не смогут зайти. Причина: «Друзьям» → «Подробно» → «Друзья с телефона и Bedrock»."))
        break
      case 'join':
        if (this.state.failedLogin?.name?.toLowerCase() === ev.name.toLowerCase()) this.setState({ failedLogin: undefined })
        break
      default:
        break
    }
    this.emit('log-event', ev)
  }

  /** Waits for a console event (e.g. `saved` after save-all). */
  waitForEvent(match: (ev: LogEvent) => boolean, timeoutMs: number): Promise<boolean> {
    return new Promise((res) => {
      const onEv = (ev: LogEvent) => {
        if (match(ev)) {
          cleanup()
          res(true)
        }
      }
      const t = setTimeout(() => {
        cleanup()
        res(false)
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(t)
        this.off('log-event', onEv)
      }
      this.on('log-event', onEv)
    })
  }

  private async ensureRcon(): Promise<void> {
    const file = join(this.dir, 'server.properties')
    const props = await readPropertiesFile(file)
    let port = this.config.rconPort
    let password = this.config.rconPassword
    // Adopt an RCON setup the user already has.
    if (!port && props['enable-rcon'] === 'true' && props['rcon.port']) port = Number(props['rcon.port'])
    if (!password && props['enable-rcon'] === 'true' && props['rcon.password']) password = props['rcon.password']
    if (!port) port = await this.deps.allocRconPort(this)
    if (!password) password = randomBytes(18).toString('base64url')
    const updates: Record<string, string> = {}
    if (props['enable-rcon'] !== 'true') updates['enable-rcon'] = 'true'
    if (props['rcon.port'] !== String(port)) updates['rcon.port'] = String(port)
    if (props['rcon.password'] !== password) updates['rcon.password'] = password
    // Otherwise every RCON poll (TPS, player data) would be echoed into ops' chat.
    if (props['broadcast-rcon-to-ops'] !== 'false') updates['broadcast-rcon-to-ops'] = 'false'
    if (Object.keys(updates).length) await writePropertiesFile(file, updates)
    if (port !== this.config.rconPort || password !== this.config.rconPassword) {
      this.config = { ...this.config, rconPort: port, rconPassword: password }
      this.deps.onConfigChange(this.config)
    }
  }

  private scheduleRconConnect(delay: number, attempt = 0): void {
    if (this.rconTimer) clearTimeout(this.rconTimer)
    this.rconTimer = setTimeout(async () => {
      this.rconTimer = null
      if (this.state.status !== 'online' || this.rcon.connected) return
      const props = await this.properties()
      if (props['enable-rcon'] !== 'true') return
      const port = Number(props['rcon.port'] || this.config.rconPort || 25575)
      const host = await this.localHost()
      try {
        await this.rcon.connect(host, port, props['rcon.password'] ?? '')
        this.setState({ rconConnected: true })
        this.systemLine(t("RCON подключён ({0}:{1})", host, port))
        this.emit('rcon-ready')
      } catch (err) {
        if (attempt < 6) this.scheduleRconConnect(2000 + attempt * 1500, attempt + 1)
        else this.systemLine(t("Не удалось подключиться к RCON: {0}", (err as Error).message))
      }
    }, delay)
  }

  async acceptEula(): Promise<void> {
    await writeEula(this.dir)
    this.setState({ eulaRequired: false, lastError: undefined })
  }

  /** A start is between its checks and the spawn: a second one must not launch another process. */
  private launching = false

  async start(): Promise<void> {
    if (this.deps.closing?.()) throw new CraftError('CLOSING', t("BlockPilot закрывается — серверы сейчас не запускаются"))
    if (this.isRunning() || this.launching) throw new CraftError('RUNNING', t("Сервер уже запущен"))
    this.launching = true
    this.launchCancelled = false
    try {
      await this.launch()
    } finally {
      this.launching = false
    }
  }

  /** STOP while a start is still before its spawn: the start gives up instead of launching anyway. */
  private launchCancelled = false

  private async launch(): Promise<void> {
    const blocked = this.deps.startBlocked?.()
    if (blocked) throw new CraftError('INVALID', blocked)
    const cfg = this.config
    if (!existsSync(cfg.directory)) throw new CraftError('NOT_FOUND', t("Папка сервера не найдена: {0}", cfg.directory))
    const launchFile = isAbsolute(cfg.jarFile) ? cfg.jarFile : resolve(cfg.directory, cfg.jarFile)
    if (!existsSync(launchFile)) throw new CraftError('NOT_FOUND', t("Файл запуска не найден: {0}", cfg.jarFile))
    if (!(await isEulaAccepted(cfg.directory))) {
      this.setState({ eulaRequired: true })
      throw new CraftError('EULA_REQUIRED', t("Нужно принять Minecraft EULA перед первым запуском"))
    }
    if (cfg.autoRcon) await this.ensureRcon()
    await this.refreshStaticInfo()
    // a busy port would only show after the whole (sometimes minute-long) modded start: check it first
    const port = this.state.port
    if (port && !(await isGamePortFree(port))) {
      const other = this.deps.portOwner?.(port)
      if (other) throw new CraftError('PORT_BUSY', t("Порт {0} занят сервером «{1}». Остановите его или смените server-port в «Свойствах».", port, other))
      const holder = await portHolder(port)
      throw new CraftError(
        'PORT_BUSY',
        holder
          ? t("Порт {0} занят программой {1}. Если это java.exe — скорее всего, это сервер, оставшийся от прошлого запуска: закройте его в Диспетчере задач. Или смените server-port в «Свойствах».", port, holder)
          : t("Порт {0} уже занят другой программой. Закройте её или смените server-port в «Свойствах».", port)
      )
    }

    const hasUserJvmArgs = existsSync(join(cfg.directory, 'user_jvm_args.txt'))
    const java = await realJava(this.config.javaPath || 'java')
    // the app may have started shutting down while the checks above awaited
    if (this.deps.closing?.()) throw new CraftError('CLOSING', t("BlockPilot закрывается — серверы сейчас не запускаются"))
    if (this.launchCancelled) {
      this.systemLine(t("Запуск отменён"))
      return
    }
    const args = buildLaunchArgs(this.config, hasUserJvmArgs)
    this.stopRequested = false
    this.stopCommandSeen = false
    this.fatalSeen = false
    this.lastLevel = 'info'
    this.remainder = { stdout: '', stderr: '' }
    this.systemLine(t("Запуск: {0} {1}", java, args.join(' ')))
    this.setState({
      status: 'starting',
      startedAt: Date.now(),
      onlineAt: undefined,
      playersOnline: 0,
      failedLogin: undefined,
      lastError: undefined,
      lastExitCode: undefined,
      eulaRequired: false,
      javaRequired: undefined
    })

    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn(java, args, {
        cwd: cfg.directory,
        env: javaEnv(),
        windowsHide: true,
        detached: !isWin,
        stdio: 'pipe'
      })
    } catch (err) {
      this.onProcessGone(null, (err as Error).message)
      throw err
    }
    this.proc = proc
    this.setState({ pid: proc.pid })
    proc.stdout.setEncoding('utf8')
    proc.stderr.setEncoding('utf8')
    proc.stdout.on('data', (c: string) => this.onChunk('stdout', c))
    proc.stderr.on('data', (c: string) => this.onChunk('stderr', c))
    proc.stdin.on('error', () => undefined)
    proc.on('error', (err: NodeJS.ErrnoException) => {
      const msg = err.code === 'ENOENT' ? t("Java не найдена: \"{0}\". Укажите путь к java в настройках сервера.", java) : err.message
      this.onProcessGone(null, msg)
    })
    proc.on('exit', (code, signal) => this.onProcessGone(code, undefined, signal))
  }

  private onProcessGone(code: number | null, error?: string, signal?: NodeJS.Signals | null): void {
    // 'error' and 'exit' can both fire for one process — handle only the first.
    if (!this.proc && this.state.status !== 'starting') return
    for (const src of ['stdout', 'stderr'] as const) {
      if (this.remainder[src]) this.onLine(this.remainder[src], src)
      this.remainder[src] = ''
    }
    const wasStopping = this.state.status === 'stopping'
    // a failed start (broken datapack, busy port) and a crash in the middle of the game end in the usual
    // "Stopping server" and exit code 0: without this they looked like a normal stop
    const neverOnline = this.state.onlineAt === undefined && !this.state.eulaRequired
    const silentCrash = !this.stopCommandSeen && (this.fatalSeen || neverOnline)
    const crashed = !this.stopRequested && (error !== undefined || (code !== 0 && !wasStopping) || silentCrash)
    this.proc = null
    if (this.stopTimer) clearTimeout(this.stopTimer)
    this.stopTimer = null
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    if (this.rconTimer) clearTimeout(this.rconTimer)
    this.rconTimer = null
    this.rcon.close()
    if (error) this.systemLine(t("Ошибка: {0}", error))
    this.systemLine(t("Процесс завершён ({0})", signal ? t("сигнал {0}", signal) : t("код {0}", code)))
    this.setState({
      status: crashed ? 'crashed' : 'offline',
      pid: undefined,
      startedAt: undefined,
      onlineAt: undefined,
      playersOnline: 0,
      rconConnected: false,
      lastExitCode: code,
      lastError: error ?? (crashed ? (this.state.lastError ?? (code === 0 || this.fatalSeen ? (neverOnline ? t("Сервер закрылся, не успев запуститься") : t("Сервер упал из-за ошибки")) : t("Сервер аварийно завершился (код {0})", code))) : this.state.lastError)
    })
    this.emit('exited', { crashed })
    const waiters = this.exitWaiters
    this.exitWaiters = []
    waiters.forEach((w) => w())

    if (crashed && this.config.autoRestart && !this.deps.crashHandled?.() && !this.state.eulaRequired && !this.state.javaRequired) {
      const now = Date.now()
      this.crashTimes = this.crashTimes.filter((t) => now - t < 10 * 60_000)
      this.crashTimes.push(now)
      if (this.crashTimes.length <= 3) {
        this.systemLine(t("Автоперезапуск через 5 секунд…"))
        setTimeout(() => {
          if (!this.isRunning()) (this.deps.autoStart ? this.deps.autoStart() : this.start()).catch((e: Error) => this.systemLine(t("Автоперезапуск не удался: {0}", e.message)))
        }, 5000)
      } else {
        this.systemLine(t("Слишком много падений за 10 минут — автоперезапуск отключён до ручного запуска."))
      }
    }
  }

  waitForExit(): Promise<void> {
    if (!this.proc) return Promise.resolve()
    return new Promise((res) => this.exitWaiters.push(res))
  }

  private writeStdin(command: string): boolean {
    const stdin = this.proc?.stdin
    if (!stdin || !stdin.writable) return false
    stdin.write(command + '\n', 'utf8')
    return true
  }

  async stop(): Promise<void> {
    if (this.launching) this.launchCancelled = true
    if (!this.proc) {
      if (this.state.status !== 'offline' && this.state.status !== 'crashed') this.setState({ status: 'offline' })
      return
    }
    if (this.stopRequested) return
    this.stopRequested = true
    this.setState({ status: 'stopping' })
    this.systemLine(t("Отправка команды stop…"))
    if (!this.writeStdin('stop')) {
      this.forceStop()
      return
    }
    const timeout = this.deps.stopTimeoutSec()
    this.stopTimer = setTimeout(() => {
      this.systemLine(t("Сервер не остановился за {0} с — принудительное завершение.", timeout))
      this.forceStop()
    }, timeout * 1000)
  }

  forceStop(): void {
    const pid = this.proc?.pid
    this.stopRequested = true
    if (!pid) return
    this.systemLine(t("FORCE STOP: завершение процесса…"))
    killTree(pid)
  }

  async restart(): Promise<void> {
    if (this.isRunning()) {
      await this.stop()
      await this.waitForExit()
    }
    await this.start()
  }

  /**
   * Sends a command. `prefer: 'stdin'` (console) lets the server print feedback in its own log;
   * `prefer: 'rcon'` captures the output (used for actions that show a toast).
   */
  async exec(command: string, prefer: 'stdin' | 'rcon' = 'rcon'): Promise<CommandResult> {
    const cmd = command.trim().replace(/^\//, '')
    if (!cmd) return { ok: false, via: 'none', error: t("Пустая команда") }
    if (!this.isRunning() || !this.proc) return { ok: false, via: 'none', command: cmd, error: t("Сервер не запущен") }
    if (prefer === 'rcon' && this.rcon.connected) {
      try {
        const output = await this.rcon.exec(cmd)
        this.pushLine(`> ${cmd}`, 'command')
        for (const l of output.split('\n').filter((x) => x.trim())) this.pushLine(l, 'system')
        return { ok: !/^Unknown or incomplete command|^Unknown command|<--\[HERE\]/m.test(output), via: 'rcon', command: cmd, output }
      } catch {
        /* fall back to stdin */
      }
    }
    if (this.writeStdin(cmd)) {
      this.pushLine(`> ${cmd}`, 'command')
      return { ok: true, via: 'stdin', command: cmd }
    }
    return { ok: false, via: 'none', command: cmd, error: t("Консоль процесса недоступна") }
  }

  /**
   * Forces a world save and resolves when it is finished. Over RCON the command is synchronous
   * (the reply arrives after saving); over stdin we wait for the "Saved the game" log line.
   */
  async saveAll(flush = true, timeoutMs = 120_000): Promise<boolean> {
    const cmd = flush ? saveAllCommand(this.config.type, this.config.version) : 'save-all'
    if (this.rcon.connected) {
      const out = await this.query(cmd, timeoutMs)
      if (out !== null) return true
    }
    const waiter = this.waitForEvent((e) => e.kind === 'saved', timeoutMs)
    if (!this.writeStdin(cmd)) return false
    return waiter
  }

  /** Silent RCON query for pollers; null when RCON is not available. */
  async query(command: string, timeoutMs = 8000): Promise<string | null> {
    if (!this.rcon.connected) return null
    try {
      return await this.rcon.exec(command, timeoutMs)
    } catch {
      return null
    }
  }

  /** Silent command: RCON if available, otherwise stdin (no output). */
  async silent(command: string): Promise<boolean> {
    if (this.rcon.connected) {
      try {
        await this.rcon.exec(command)
        return true
      } catch {
        /* fall through */
      }
    }
    return this.writeStdin(command)
  }

  async iconDataUrl(): Promise<string | undefined> {
    const f = join(this.dir, 'server-icon.png')
    try {
      const st = await stat(f)
      if (st.size > 512 * 1024) return undefined
      if (this.iconCache && this.iconCache.mtime === st.mtimeMs) return this.iconCache.url
      const url = `data:image/png;base64,${(await readFile(f)).toString('base64')}`
      this.iconCache = { mtime: st.mtimeMs, url }
      return url
    } catch {
      return undefined
    }
  }
  private iconCache: { mtime: number; url: string } | null = null

  dispose(): void {
    this.rcon.close()
    if (this.rconTimer) clearTimeout(this.rconTimer)
    if (this.stopTimer) clearTimeout(this.stopTimer)
    this.removeAllListeners()
  }
}

export interface ProcessManagerOptions {
  stopTimeoutSec: () => number
  startBlocked?: (id: string) => string | undefined
  crashHandled?: (id: string) => boolean
  autoStart?: (id: string) => Promise<void>
  onConfigChange: (cfg: ServerConfig) => void
}

/** Registry of ManagedServer instances. Re-emits their events with the server id. */
export class ServerProcessManager extends EventEmitter {
  private servers = new Map<string, ManagedServer>()
  /** Set when the app starts shutting down; servers refuse to start from then on. */
  closing = false

  constructor(private opts: ProcessManagerOptions) {
    super()
    this.setMaxListeners(50)
  }

  add(config: ServerConfig): ManagedServer {
    const s = new ManagedServer(config, {
      stopTimeoutSec: this.opts.stopTimeoutSec,
      closing: () => this.closing,
      startBlocked: () => this.opts.startBlocked?.(config.id),
      crashHandled: () => !!this.opts.crashHandled?.(config.id),
      autoStart: this.opts.autoStart ? () => this.opts.autoStart!(config.id) : undefined,
      portOwner: (port) => this.all().find((o) => o.id !== config.id && o.isRunning() && o.state.port === port)?.config.name,
      onConfigChange: this.opts.onConfigChange,
      allocRconPort: (self) => this.allocRconPort(self)
    })
    s.on('state', (st) => this.emit('state', st))
    s.on('log', (lines) => this.emit('log', s.id, lines))
    this.servers.set(config.id, s)
    this.emit('added', s)
    return s
  }

  get(id: string): ManagedServer {
    const s = this.servers.get(id)
    if (!s) throw new CraftError('NOT_FOUND', t("Сервер не найден"))
    return s
  }

  find(id: string): ManagedServer | undefined {
    return this.servers.get(id)
  }

  all(): ManagedServer[] {
    return [...this.servers.values()]
  }

  remove(id: string): void {
    const s = this.servers.get(id)
    if (!s) return
    if (s.isRunning()) throw new CraftError('RUNNING', t("Сначала остановите сервер"))
    this.emit('removed', s)
    s.dispose()
    this.servers.delete(id)
  }

  running(): ManagedServer[] {
    return this.all().filter((s) => s.isRunning())
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      this.running().map(async (s) => {
        await s.stop()
        await s.waitForExit()
      })
    )
  }

  private async allocRconPort(self: ManagedServer): Promise<number> {
    const used = new Set(
      this.all()
        .filter((s) => s !== self)
        .flatMap((s) => [s.config.rconPort, s.state.port])
        .filter((p): p is number => typeof p === 'number')
    )
    for (let port = 25575; port < 25575 + 200; port++) {
      if (used.has(port)) continue
      if (await isPortFree(port)) return port
    }
    throw new Error(t("Не найден свободный порт для RCON"))
  }
}
