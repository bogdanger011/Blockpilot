// Server Watchdog: watches running servers (process, start time, the game port answering a Minecraft status
// ping, RCON when it is connected) and, when a problem is confirmed by several checks, recovers the server the
// way the owner chose: only tell them, one restart, or several with exponential backoff — never in a loop.
// It drives the existing ManagedServer (stop / forceStop / waitForExit) and CraftCore's start; it stands aside
// for a manual stop, sleep, scheduled restarts and maintenance (copying, updating, backups).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import type { WatchdogEvent, WatchdogHealth, WatchdogSettings, WatchdogStatus } from '@shared/types'
import { t } from '@shared/i18n'

export const DEFAULT_WATCHDOG: WatchdogSettings = {
  enabled: false,
  mode: 'multi',
  maxAttempts: 3,
  baseDelaySec: 10,
  maxDelaySec: 300,
  resetAfterMin: 30,
  checkIntervalSec: 30,
  confirmChecks: 3,
  startTimeoutMin: 10,
  telegram: true
}

/** The part of a ManagedServer the Watchdog uses. */
export interface WatchedServer {
  id: string
  config: { name: string; watchdog?: WatchdogSettings }
  state: { status: string; sleeping?: boolean; startedAt?: number; port: number; rconConnected: boolean; health?: WatchdogHealth; lastError?: string; diagnosis?: { title: string; issues: { message: string }[]; crashReport?: string } }
  isRunning(): boolean
  stop(): Promise<void>
  forceStop(): void
  waitForExit(): Promise<void>
  setState(patch: { health?: WatchdogHealth }): void
  query(command: string, timeoutMs?: number): Promise<string | null>
  on(event: 'state' | 'exited', fn: (arg: unknown) => void): unknown
  off(event: 'state' | 'exited', fn: (arg: unknown) => void): unknown
}

export interface WatchdogDeps {
  /** CraftCore's start (licence, mods, start blocks); marked as started by the Watchdog. */
  start(id: string): Promise<void>
  /** A maintenance operation that owns the server right now (copy, update, backup, scheduled restart). */
  maintenance(id: string): string | undefined
  isSleeping(id: string): boolean
  /** Is the game port answering? Default: a Minecraft status ping on 127.0.0.1. */
  probe?(s: WatchedServer): Promise<{ ok: boolean; ms?: number; error?: string }>
  notify(text: string, kind: 'crash' | 'startStop'): Promise<void> | void
  log?(id: string, line: string): void
  /** Where attempt counters (survive a restart of BlockPilot) and the history are kept. */
  dataDir: string
  now?(): number
  /** Grace for a graceful stop of a hung server before the existing force stop. */
  stopGraceMs?: number
  /** Pause between the pings of a server that has just started. */
  settleMs?: number
}

interface Rec {
  s: WatchedServer
  health: WatchdogHealth
  reason?: string
  failures: number
  attempts: number
  exhausted: boolean
  recovering: boolean
  /** The owner stopped it: nothing automatic until they start it again. */
  manualStop: boolean
  nextAttemptAt?: number
  lastCheckAt?: number
  lastProblemAt?: number
  healthySince?: number
  timer?: NodeJS.Timeout
  retryTimer?: NodeJS.Timeout
  checking: boolean
  /** Set while the Watchdog writes its own health mark (that state event is not news). */
  writing: boolean
  listeners: { state: (st: unknown) => void; exited: (e: unknown) => void }
}

const NOTIFY_COOLDOWN = 30 * 60_000

/** Minecraft server list ping (handshake + status request): resolves when the server answers with its status JSON. */
export function pingMinecraft(host: string, port: number, timeoutMs = 5000): Promise<{ ok: boolean; ms?: number; error?: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const varint = (n: number) => {
      const b: number[] = []
      do {
        let x = n & 0x7f
        n >>>= 7
        if (n) x |= 0x80
        b.push(x)
      } while (n)
      return Buffer.from(b)
    }
    const pkt = (id: number, data: Buffer) => {
      const body = Buffer.concat([varint(id), data])
      return Buffer.concat([varint(body.length), body])
    }
    const hs = Buffer.concat([varint(767), varint(host.length), Buffer.from(host), Buffer.from([port >> 8, port & 255]), varint(1)])
    let done = false
    const finish = (r: { ok: boolean; ms?: number; error?: string }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      sock.destroy()
      resolve(r)
    }
    const sock = createConnection({ host, port })
    const timer = setTimeout(() => finish({ ok: false, error: t("нет ответа за {0} с", Math.round(timeoutMs / 1000)) }), timeoutMs)
    let buf = Buffer.alloc(0)
    sock.on('connect', () => {
      sock.write(pkt(0, hs))
      sock.write(pkt(0, Buffer.alloc(0)))
    })
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      if (buf.includes('{') && buf.subarray(buf.lastIndexOf('}')).length) {
        const i = buf.indexOf('{')
        try {
          JSON.parse(buf.subarray(i).toString('utf8'))
          finish({ ok: true, ms: Date.now() - t0 })
        } catch {
          /* more data coming */
        }
      }
    })
    sock.on('error', (e) => finish({ ok: false, error: (e as NodeJS.ErrnoException).code ?? e.message }))
    sock.on('close', () => finish({ ok: false, error: t("соединение закрыто") }))
  })
}

export class Watchdog {
  private recs = new Map<string, Rec>()
  private persisted: Record<string, { attempts: number; exhausted: boolean; at: number }> = {}
  private loaded: Promise<void>
  private lastSent = new Map<string, number>()

  constructor(private readonly deps: WatchdogDeps) {
    this.loaded = readFile(this.stateFile(), 'utf8')
      .then((s) => void (this.persisted = JSON.parse(s)))
      .catch(() => undefined)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private stateFile(): string {
    return join(this.deps.dataDir, 'watchdog.json')
  }

  private historyFile(id: string): string {
    return join(this.deps.dataDir, 'watchdog', `${id.replace(/[^\w-]/g, '')}.json`)
  }

  settings(s: WatchedServer): WatchdogSettings {
    return { ...DEFAULT_WATCHDOG, ...(s.config.watchdog ?? {}) }
  }

  /** True when the Watchdog restarts crashed servers itself (the classic autoRestart then stands aside). */
  handlesCrashes(s: WatchedServer): boolean {
    const w = this.settings(s)
    return w.enabled && w.mode !== 'notify'
  }

  // ------------------------------------------------------------------ registration

  async watch(s: WatchedServer): Promise<void> {
    if (this.recs.has(s.id)) return
    await this.loaded
    const saved = this.persisted[s.id]
    const fresh = saved && this.now() - saved.at < this.settings(s).resetAfterMin * 60_000
    const rec: Rec = {
      s,
      health: 'offline',
      failures: 0,
      attempts: fresh ? saved.attempts : 0,
      exhausted: fresh ? saved.exhausted : false,
      recovering: false,
      manualStop: false,
      checking: false,
      writing: false,
      listeners: {
        state: () => this.onState(rec),
        exited: (e: unknown) => void this.onExited(rec, (e as { crashed: boolean }).crashed)
      }
    }
    this.recs.set(s.id, rec)
    s.on('state', rec.listeners.state)
    s.on('exited', rec.listeners.exited)
    this.reschedule(rec)
    this.onState(rec)
  }

  unwatch(id: string): void {
    const rec = this.recs.get(id)
    if (!rec) return
    rec.s.off('state', rec.listeners.state)
    rec.s.off('exited', rec.listeners.exited)
    clearInterval(rec.timer)
    clearTimeout(rec.retryTimer)
    this.recs.delete(id)
  }

  dispose(): void {
    for (const id of [...this.recs.keys()]) this.unwatch(id)
  }

  /** Settings changed: restart the check timer, clear the health mark when turned off. */
  reconfigure(id: string): void {
    const rec = this.recs.get(id)
    if (!rec) return
    this.reschedule(rec)
    if (!this.settings(rec.s).enabled) {
      clearTimeout(rec.retryTimer)
      rec.nextAttemptAt = undefined
      if (rec.s.state.health !== undefined) rec.s.setState({ health: undefined })
    } else this.onState(rec)
  }

  private reschedule(rec: Rec): void {
    clearInterval(rec.timer)
    const w = this.settings(rec.s)
    if (!w.enabled) return
    rec.timer = setInterval(() => void this.check(rec.s.id), Math.max(5, w.checkIntervalSec) * 1000)
    rec.timer.unref?.()
  }

  // ------------------------------------------------------------------ owner actions (they always win)

  /** The owner pressed STOP / FORCE STOP: cancel anything pending or running, no recovery until a start. */
  onManualStop(id: string): void {
    const rec = this.recs.get(id)
    if (!rec) return
    rec.manualStop = true
    clearTimeout(rec.retryTimer)
    rec.nextAttemptAt = undefined
    rec.failures = 0
  }

  /** The owner (or schedule, wake on join) started it: a fresh start for the counters. */
  onManualStart(id: string): void {
    const rec = this.recs.get(id)
    if (!rec) return
    rec.manualStop = false
    rec.exhausted = false
    rec.attempts = 0
    rec.failures = 0
    clearTimeout(rec.retryTimer)
    rec.nextAttemptAt = undefined
    void this.persist(rec)
  }

  /** Clears «attempts exhausted» without starting the server. */
  reset(id: string): void {
    this.onManualStart(id)
    const rec = this.recs.get(id)
    if (rec) this.onState(rec)
  }

  // ------------------------------------------------------------------ passive state

  private setHealth(rec: Rec, health: WatchdogHealth, reason?: string): void {
    rec.health = health
    rec.reason = reason
    if (!this.settings(rec.s).enabled) return
    if (rec.s.state.health === health) return
    rec.writing = true
    try {
      rec.s.setState({ health })
    } finally {
      rec.writing = false
    }
  }

  private onState(rec: Rec): void {
    if (!this.settings(rec.s).enabled || rec.recovering || rec.writing) return
    const st = rec.s.state
    const busy = this.deps.maintenance(rec.s.id)
    if (busy) return this.setHealth(rec, 'maintenance', busy)
    if (this.deps.isSleeping(rec.s.id) || st.sleeping) return this.setHealth(rec, 'sleeping')
    // a start already found hung stays flagged until it gets somewhere
    if (st.status === 'starting') return rec.health === 'unresponsive' ? undefined : this.setHealth(rec, 'starting')
    if (st.status === 'stopping') return this.setHealth(rec, 'stopping')
    if (st.status === 'crashed') return this.setHealth(rec, 'crashed', st.lastError)
    if (st.status === 'offline') return this.setHealth(rec, rec.exhausted ? 'crashed' : 'offline', rec.exhausted ? rec.reason : undefined)
    if (st.status === 'online' && rec.health !== 'unresponsive' && rec.health !== 'degraded') {
      rec.healthySince ??= this.now()
      this.setHealth(rec, 'healthy')
    }
  }

  private async onExited(rec: Rec, crashed: boolean): Promise<void> {
    if (!this.settings(rec.s).enabled || rec.recovering) return
    rec.failures = 0
    rec.healthySince = undefined
    if (!crashed) return this.onState(rec)
    const reason = rec.s.state.lastError ?? t("процесс Java завершился с ошибкой")
    this.setHealth(rec, 'crashed', reason)
    await this.problem(rec, reason)
  }

  // ------------------------------------------------------------------ checks

  /** One health check now (also the «Проверить сейчас» button). Returns the resulting status. */
  async check(id: string): Promise<WatchdogStatus> {
    const rec = this.recs.get(id)
    if (!rec) throw new Error(t("Сервер не найден"))
    const w = this.settings(rec.s)
    if (rec.checking || rec.recovering) return this.status(id)
    rec.checking = true
    try {
      rec.lastCheckAt = this.now()
      const st = rec.s.state
      const busy = this.deps.maintenance(id)
      if (busy) return (this.setHealth(rec, 'maintenance', busy), this.status(id))
      if (!rec.s.isRunning() || st.sleeping) return (this.onState(rec), this.status(id))
      if (st.status === 'starting') {
        const age = this.now() - (st.startedAt ?? this.now())
        if (age > w.startTimeoutMin * 60_000) {
          this.setHealth(rec, 'unresponsive', t("сервер запускается дольше {0} мин", w.startTimeoutMin))
          await this.problem(rec, rec.reason!)
        } else this.setHealth(rec, 'starting')
        return this.status(id)
      }
      if (st.status !== 'online') return (this.onState(rec), this.status(id))

      const ping = await (this.deps.probe ?? ((s: WatchedServer) => pingMinecraft('127.0.0.1', s.state.port)))(rec.s)
      if (rec.manualStop || !rec.s.isRunning()) return this.status(id)
      if (ping.ok) {
        // RCON is an extra signal only when it is connected; its absence proves nothing
        let rconOk = true
        if (rec.s.state.rconConnected) rconOk = (await rec.s.query('list', 5000)) !== null
        rec.failures = 0
        if (!rconOk) this.setHealth(rec, 'degraded', t("сервер отвечает, но RCON не отвечает"))
        else if ((ping.ms ?? 0) > 3000) this.setHealth(rec, 'degraded', t("сервер отвечает медленно ({0} мс)", ping.ms))
        else {
          rec.healthySince ??= this.now()
          this.setHealth(rec, 'healthy')
          if (rec.attempts && this.now() - rec.healthySince >= w.resetAfterMin * 60_000) {
            rec.attempts = 0
            rec.exhausted = false
            void this.persist(rec)
          }
        }
        return this.status(id)
      }
      // one failed check proves nothing: confirm with a few more, sooner than the usual interval
      rec.failures++
      rec.healthySince = undefined
      if (rec.failures < w.confirmChecks) {
        this.setHealth(rec, 'degraded', t("порт {0} не ответил ({1}), проверяю ещё раз", rec.s.state.port, ping.error ?? '?'))
        clearTimeout(rec.retryTimer)
        rec.retryTimer = setTimeout(() => void this.check(id), Math.min(10, w.checkIntervalSec) * 1000)
        rec.retryTimer.unref?.()
        return this.status(id)
      }
      this.setHealth(rec, 'unresponsive', t("сервер не отвечает на порту {0} ({1}) — {2} проверок подряд", rec.s.state.port, ping.error ?? '?', rec.failures))
      await this.problem(rec, rec.reason!)
      return this.status(id)
    } finally {
      rec.checking = false
    }
  }

  // ------------------------------------------------------------------ recovery

  /** A confirmed problem: tell the owner, then recover as the settings say. */
  private async problem(rec: Rec, reason: string): Promise<void> {
    const w = this.settings(rec.s)
    rec.lastProblemAt = this.now()
    await this.event(rec, 'problem', reason)
    if (w.mode === 'notify' || rec.manualStop) return
    this.schedule(rec, reason)
  }

  private maxAttempts(w: WatchdogSettings): number {
    return w.mode === 'once' ? 1 : Math.max(1, Math.min(10, w.maxAttempts))
  }

  /** Exponential backoff: base, 2×base, 4×base… capped at maxDelay. */
  static delay(w: Pick<WatchdogSettings, 'baseDelaySec' | 'maxDelaySec'>, attempt: number): number {
    return Math.min(w.baseDelaySec * 2 ** Math.max(0, attempt - 1), w.maxDelaySec) * 1000
  }

  private schedule(rec: Rec, reason: string): void {
    const w = this.settings(rec.s)
    if (rec.retryTimer && rec.nextAttemptAt) return // already planned
    if (rec.attempts >= this.maxAttempts(w)) {
      if (!rec.exhausted) {
        rec.exhausted = true
        void this.persist(rec)
        void this.event(rec, 'exhausted', reason, rec.attempts)
      }
      return
    }
    const wait = Watchdog.delay(w, rec.attempts + 1)
    rec.nextAttemptAt = this.now() + wait
    rec.retryTimer = setTimeout(() => {
      rec.retryTimer = undefined
      rec.nextAttemptAt = undefined
      void this.recover(rec, reason)
    }, wait)
    rec.retryTimer.unref?.()
  }

  /** The recovery procedure. Each await re-checks that the owner or a maintenance job has not taken over. */
  private async recover(rec: Rec, reason: string): Promise<void> {
    const s = rec.s
    const w = this.settings(s)
    const abort = () => rec.manualStop || !!this.deps.maintenance(s.id) || !this.settings(s).enabled
    if (rec.recovering || abort()) return
    rec.recovering = true
    rec.attempts++
    void this.persist(rec)
    this.setHealth(rec, 'recovering', reason)
    await this.event(rec, 'recovering', reason, rec.attempts)
    let ok = false
    let why = ''
    try {
      // stop what is left: graceful first, the existing force stop if it hangs
      if (s.isRunning()) {
        const grace = this.deps.stopGraceMs ?? 60_000
        const stopped = s.stop().then(() => s.waitForExit())
        const done = await Promise.race([stopped.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), grace).unref?.())])
        if (!done && s.isRunning()) {
          this.deps.log?.(s.id, t("Watchdog: сервер не остановился за {0} с — принудительная остановка", Math.round(grace / 1000)))
          s.forceStop()
          await Promise.race([s.waitForExit(), new Promise((r) => setTimeout(r, 30_000).unref?.())])
        }
        if (s.isRunning()) throw new Error(t("старый процесс не завершился"))
      }
      if (abort()) return
      await this.deps.start(s.id)
      // wait for "Done" (or a crash)
      const until = this.now() + w.startTimeoutMin * 60_000
      while (s.state.status === 'starting' && this.now() < until && !abort()) await new Promise((r) => setTimeout(r, 500))
      if (abort()) return
      if (s.state.status !== 'online') throw new Error(s.state.status === 'starting' ? t("сервер не запустился за {0} мин", w.startTimeoutMin) : (s.state.lastError ?? t("сервер упал при запуске")))
      // a server may drop the very first ping right after "Done": one refusal is not a failed start
      const probe = this.deps.probe ?? ((x: WatchedServer) => pingMinecraft('127.0.0.1', x.state.port))
      let ping = await probe(s)
      for (let i = 0; i < 4 && !ping.ok && s.isRunning() && !abort(); i++) {
        await new Promise((r) => setTimeout(r, this.deps.settleMs ?? 1500))
        ping = await probe(s)
      }
      if (abort()) return
      if (!ping.ok) throw new Error(t("сервер запустился, но порт не отвечает ({0})", ping.error ?? '?'))
      ok = true
    } catch (e) {
      why = (e as Error).message
    } finally {
      rec.recovering = false
    }
    if (abort() && !ok) return this.onState(rec)
    if (ok) {
      rec.failures = 0
      rec.healthySince = this.now()
      this.setHealth(rec, 'healthy')
      await this.event(rec, 'recovered', reason, rec.attempts)
      return
    }
    // a failed start ends in 'exited' (crashed) too; recovering was set, so that event was ignored: handle here
    if (s.isRunning() && s.state.status === 'starting') {
      s.forceStop()
      await Promise.race([s.waitForExit(), new Promise((r) => setTimeout(r, 30_000).unref?.())])
    }
    this.setHealth(rec, 'crashed', why)
    await this.event(rec, 'failed', why, rec.attempts)
    this.schedule(rec, why)
  }

  // ------------------------------------------------------------------ notifications and history

  private async event(rec: Rec, kind: WatchdogEvent['kind'], reason: string, attempt?: number): Promise<void> {
    const s = rec.s
    const ev: WatchdogEvent = { at: this.now(), serverId: s.id, serverName: s.config.name, kind, reason, attempt }
    await this.addHistory(ev).catch(() => undefined)
    this.deps.log?.(s.id, `Watchdog: ${this.text(ev)}`)
    if (!this.settings(s).telegram) return
    // the same news about the same server is sent once per half hour; a recovery always gets through
    const key = `${s.id}:${kind}:${kind === 'problem' || kind === 'exhausted' ? reason : ''}`
    const last = this.lastSent.get(key)
    if (kind !== 'recovered' && last && this.now() - last < NOTIFY_COOLDOWN) return
    this.lastSent.set(key, this.now())
    if (kind === 'recovered') for (const k of [...this.lastSent.keys()]) if (k.startsWith(`${s.id}:problem:`)) this.lastSent.delete(k)
    // a crash: what the Mod Doctor read in the log and crash-report, in plain words
    const d = kind === 'failed' || kind === 'exhausted' || kind === 'problem' ? s.state.diagnosis : undefined
    const cause = d ? [d.issues[0]?.message ?? d.title, d.crashReport ? t("crash-report: {0}", d.crashReport) : ''].filter(Boolean).join('\n') : ''
    try {
      await this.deps.notify(this.text(ev) + (cause ? `\n${t("Причина: {0}", cause)}` : ''), kind === 'recovered' || kind === 'recovering' ? 'startStop' : 'crash')
    } catch (e) {
      this.deps.log?.(s.id, t("Watchdog: не удалось отправить уведомление в Telegram: {0}", (e as Error).message))
    }
  }

  private text(ev: WatchdogEvent): string {
    const n = ev.serverName
    switch (ev.kind) {
      case 'problem':
        return t("⚠️ {0}: проблема — {1}", n, ev.reason)
      case 'recovering':
        return t("🔄 {0}: восстановление, попытка {1}", n, ev.attempt ?? 1)
      case 'recovered':
        return t("✅ {0}: сервер восстановлен (попытка {1})", n, ev.attempt ?? 1)
      case 'failed':
        return t("❌ {0}: восстановление не удалось (попытка {1}): {2}", n, ev.attempt ?? 1, ev.reason)
      case 'exhausted':
        return t("⛔ {0}: попытки восстановления исчерпаны ({1}). Нужен ручной запуск.", n, ev.attempt ?? 0)
      default:
        return `${n}: ${ev.reason}`
    }
  }

  async history(id: string): Promise<WatchdogEvent[]> {
    return JSON.parse(await readFile(this.historyFile(id), 'utf8').catch(() => '[]')) as WatchdogEvent[]
  }

  private async addHistory(ev: WatchdogEvent): Promise<void> {
    const file = this.historyFile(ev.serverId)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify([ev, ...(await this.history(ev.serverId))].slice(0, 200), null, 1))
  }

  private async persist(rec: Rec): Promise<void> {
    this.persisted[rec.s.id] = { attempts: rec.attempts, exhausted: rec.exhausted, at: this.now() }
    await mkdir(this.deps.dataDir, { recursive: true })
    await writeFile(this.stateFile(), JSON.stringify(this.persisted))
  }

  async status(id: string): Promise<WatchdogStatus> {
    const rec = this.recs.get(id)
    if (!rec) throw new Error(t("Сервер не найден"))
    return {
      health: rec.health,
      reason: rec.reason,
      attempts: rec.attempts,
      exhausted: rec.exhausted,
      nextAttemptAt: rec.nextAttemptAt,
      lastCheckAt: rec.lastCheckAt,
      history: (await this.history(id)).slice(0, 50)
    }
  }
}
