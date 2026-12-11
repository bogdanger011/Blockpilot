// Per-server schedule: daily restart (with in-game warnings and an auto backup before it) and daily commands.
// Times are the computer's local time, "HH:MM".
import type { ServerSchedule } from '@shared/types'

export const DEFAULT_SCHEDULE: ServerSchedule = { restartEnabled: false, restartTime: '05:00', warnPlayers: true, backupBeforeRestart: true, commands: [] }

export type ScheduledAction =
  | { kind: 'warn'; key: string; secondsLeft: number }
  | { kind: 'restart'; key: string }
  | { kind: 'command'; key: string; command: string }

/** Warnings before a restart, in seconds. */
export const WARN_AT = [600, 300, 60, 10]

const parseTime = (s: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  return h < 24 && min < 60 ? h * 3600 + min * 60 : null
}

export function isValidTime(s: string): boolean {
  return parseTime(s) !== null
}

/**
 * Actions due at `now` (checked every few seconds). `window` is the check interval in seconds: an action is due
 * if its moment falls in (now - window, now]. Keys include the date so each action fires once a day.
 */
export function dueActions(s: ServerSchedule, now: Date, windowSec: number): ScheduledAction[] {
  const out: ScheduledAction[] = []
  const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
  const sec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()
  const inWindow = (target: number, win = windowSec) => {
    const d = (sec - target + 86400) % 86400 // seconds since the target (wraps over midnight)
    return d < win
  }
  const restart = parseTime(s.restartTime)
  if (s.restartEnabled && restart !== null) {
    if (s.warnPlayers) for (const w of WARN_AT) if (inWindow((restart - w + 86400) % 86400, Math.min(windowSec, w))) out.push({ kind: 'warn', key: `${day}:warn:${w}`, secondsLeft: w })
    if (inWindow(restart)) out.push({ kind: 'restart', key: `${day}:restart` })
  }
  s.commands.forEach((c, i) => {
    const at = parseTime(c.time)
    if (at !== null && c.command.trim() && inWindow(at)) out.push({ kind: 'command', key: `${day}:cmd:${i}:${c.time}`, command: c.command.trim().replace(/^\//, '') })
  })
  return out
}

export function warnText(secondsLeft: number): string {
  return secondsLeft >= 60 ? `Server restart in ${Math.round(secondsLeft / 60)} min / Перезапуск сервера через ${Math.round(secondsLeft / 60)} мин` : `Server restart in ${secondsLeft} s / Перезапуск через ${secondsLeft} с`
}

export interface SchedulerHost {
  servers(): { id: string; schedule?: ServerSchedule; running: boolean }[]
  say(id: string, text: string): Promise<void>
  command(id: string, command: string): Promise<void>
  backup(id: string): Promise<void>
  restart(id: string): Promise<void>
  log(id: string, text: string): void
}

export class Scheduler {
  private fired = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private readonly windowSec = 15

  constructor(private readonly host: SchedulerHost) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(new Date()), (this.windowSec * 1000) / 3)
    this.timer.unref?.()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(now: Date): Promise<void> {
    for (const s of this.host.servers()) {
      if (!s.schedule || !s.running) continue
      for (const a of dueActions(s.schedule, now, this.windowSec)) {
        const key = `${s.id}:${a.key}`
        if (this.fired.has(key)) continue
        this.fired.add(key)
        try {
          if (a.kind === 'warn') await this.host.say(s.id, warnText(a.secondsLeft))
          else if (a.kind === 'command') {
            this.host.log(s.id, `Schedule: /${a.command}`)
            await this.host.command(s.id, a.command)
          } else {
            this.host.log(s.id, 'Schedule: daily restart')
            if (s.schedule.backupBeforeRestart) await this.host.backup(s.id).catch((e) => this.host.log(s.id, `Backup before restart failed: ${(e as Error).message}`))
            await this.host.restart(s.id)
          }
        } catch (e) {
          this.host.log(s.id, `Schedule error: ${(e as Error).message}`)
        }
      }
    }
    if (this.fired.size > 5000) this.fired.clear()
  }
}
