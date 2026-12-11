// Sleep / wake: stops a server that has been empty for N minutes and keeps its port answered by the
// Gatekeeper ("💤 sleeping — join to wake"). The first join attempt (or /run in Telegram, or the Start
// button) starts it again. Free hosts do the same to save resources; here it saves the player's RAM/CPU.
import type { SleepSettings } from '@shared/types'
import { Gatekeeper } from './Gatekeeper'
import { t } from '@shared/i18n'

export const DEFAULT_SLEEP: SleepSettings = { enabled: false, emptyMinutes: 10, wakeOnJoin: true }

export function normalizeSleep(s: Partial<SleepSettings> | undefined): SleepSettings | undefined {
  if (!s) return undefined
  const min = Math.round(Number(s.emptyMinutes))
  return {
    enabled: !!s.enabled,
    emptyMinutes: Number.isFinite(min) ? Math.min(240, Math.max(1, min)) : DEFAULT_SLEEP.emptyMinutes,
    wakeOnJoin: s.wakeOnJoin !== false
  }
}

export interface SleepServerInfo {
  id: string
  name: string
  sleep?: SleepSettings
  status: string
  players: number
  maxPlayers: number
}

export interface SleepHost {
  servers(): SleepServerInfo[]
  /** Port/host the server listens on (from server.properties). */
  endpoint(id: string): Promise<{ port: number; host?: string }>
  /** Stop and wait until the process has exited. */
  stop(id: string): Promise<void>
  start(id: string): Promise<void>
  setSleeping(id: string, sleeping: boolean): void
  log(id: string, text: string): void
  notify(text: string): void
}

export class SleepService {
  private emptySince = new Map<string, number>()
  private gates = new Map<string, Gatekeeper>()
  private sleepStops = new Set<string>()
  private sleeping = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly host: SleepHost,
    private readonly opts: { tickMs?: number; now?: () => number } = {}
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.opts.tickMs ?? 30_000)
    this.timer.unref?.()
  }

  /** Checks every server once; exposed for tests. */
  async tick(): Promise<void> {
    const now = this.now()
    for (const s of this.host.servers()) {
      if (!s.sleep?.enabled || s.status !== 'online' || s.players > 0) {
        this.emptySince.delete(s.id)
        continue
      }
      const since = this.emptySince.get(s.id)
      if (since === undefined) this.emptySince.set(s.id, now)
      else if (now - since >= s.sleep.emptyMinutes * 60_000) await this.sleep(s.id).catch(() => undefined)
    }
  }

  isSleeping(id: string): boolean {
    return this.sleeping.has(id)
  }

  /** True while the stop was made by sleep (the UPnP mapping and tunnel stay for the wake). */
  isSleepStop(id: string): boolean {
    return this.sleepStops.has(id)
  }

  async sleep(id: string): Promise<void> {
    const s = this.host.servers().find((x) => x.id === id)
    if (!s || this.sleepStops.has(id)) return
    this.emptySince.delete(id)
    this.sleepStops.add(id)
    this.host.log(id, t("Сервер пуст {0} мин — засыпает, чтобы не тратить память. Зайдите на сервер, чтобы разбудить.", s.sleep?.emptyMinutes ?? DEFAULT_SLEEP.emptyMinutes))
    try {
      await this.host.stop(id)
    } finally {
      this.sleepStops.delete(id)
    }
    this.sleeping.add(id)
    this.host.setSleeping(id, true)
    if (s.sleep?.wakeOnJoin !== false) await this.openGate(id, s)
    this.host.notify(t("💤 <b>{0}</b> уснул — пустой. Разбудит первый вошедший или /run", escapeName(s.name)))
  }

  private async openGate(id: string, s: SleepServerInfo): Promise<void> {
    const { port, host } = await this.host.endpoint(id)
    const gate = new Gatekeeper({
      port,
      host,
      maxPlayers: s.maxPlayers,
      motd: t("💤 Сервер спит — зайдите, чтобы разбудить"),
      kickMessage: t("Сервер просыпается… Зайдите через минуту"),
      onWake: (player) => void this.wake(id, player).catch(() => undefined)
    })
    // the server's own socket may need a moment to be released
    for (let i = 0; i < 5; i++) {
      try {
        await gate.listen()
        this.gates.set(id, gate)
        return
      } catch (e) {
        if (i === 4) {
          this.host.log(id, t("Не удалось занять порт {0} для пробуждения: {1}", port, (e as Error).message))
          return
        }
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }

  /** Closes the gatekeeper so the real server can bind the port. Called before every start. */
  async beforeStart(id: string): Promise<void> {
    this.emptySince.delete(id)
    const gate = this.gates.get(id)
    this.gates.delete(id)
    if (gate) await gate.close()
    if (this.sleeping.delete(id)) this.host.setSleeping(id, false)
  }

  async wake(id: string, player?: string): Promise<void> {
    if (!this.sleeping.has(id)) return
    const s = this.host.servers().find((x) => x.id === id)
    this.host.log(id, player ? t("{0} хочет зайти — сервер просыпается", player) : t("Сервер просыпается"))
    if (s) this.host.notify(player ? t("⏰ <b>{0}</b> просыпается — зашёл {1}", escapeName(s.name), escapeName(player)) : t("⏰ <b>{0}</b> просыпается", escapeName(s.name)))
    try {
      await this.host.start(id) // startServer → beforeStart closes the gate
    } catch (e) {
      this.host.log(id, t("Не удалось разбудить сервер: {0}", (e as Error).message))
    }
  }

  /** The owner stopped a sleeping server: stop listening, it is simply offline now. */
  async cancel(id: string): Promise<boolean> {
    const was = this.sleeping.has(id)
    await this.beforeStart(id)
    return was
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await Promise.all([...this.gates.values()].map((g) => g.close()))
    this.gates.clear()
  }
}

function escapeName(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
