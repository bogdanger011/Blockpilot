// Resource protection: watches the computer's memory and the disks that hold servers and backups, plus
// each server's Java process against its own limit, and raises warnings with levels and a cooldown.
// It only ever warns: a server is never stopped because the machine is busy. The disk checks that block
// risky operations live where those operations are (backups, restores, downloads — see diskSpace.ts).
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { cpus, freemem, totalmem } from 'node:os'
import type { HostStats, ProtectionAlert, ProtectionLevel, ProtectionSettings, ProtectionStatus } from '@shared/types'
import { DEFAULT_PROTECTION } from '@shared/types'
import { freeBytes } from './diskSpace'
import { t } from '@shared/i18n'

const GB = 1024 ** 3
/** A warning that stays is repeated at most this often; a worse level is announced at once. */
export const REPEAT_MS = 30 * 60_000

export interface GuardServer {
  id: string
  name: string
  running: boolean
  memMB: number | null
  memMaxMB: number
  /** -Xms equals -Xmx: the JVM takes its whole limit at start, so "close to the limit" means nothing. */
  fixedHeap: boolean
  /** An OutOfMemoryError was seen in this run's log. */
  oom: boolean
}

export interface GuardDeps {
  settings(): ProtectionSettings | undefined
  /** Folders whose disks are watched (servers, backups), with a label. */
  paths(): { path: string; label: string }[]
  servers(): GuardServer[]
  /** Test hooks. */
  memory?: () => Promise<{ totalMB: number; availableMB: number }>
  disk?: (path: string) => Promise<{ free: number; total: number } | null>
  now?: () => number
}

/** What programs can still get: Linux MemAvailable, macOS free + inactive + speculative pages, else os.freemem. */
export async function readMemory(): Promise<{ totalMB: number; availableMB: number }> {
  const totalMB = totalmem() / 1048576
  if (process.platform === 'linux') {
    try {
      const m = /MemAvailable:\s+(\d+) kB/.exec(await readFile('/proc/meminfo', 'utf8'))
      if (m) return { totalMB, availableMB: Number(m[1]) / 1024 }
    } catch {
      /* fall through */
    }
  }
  if (process.platform === 'darwin') {
    const out = await new Promise<string>((resolve) => execFile('vm_stat', { timeout: 3000 }, (err, stdout) => resolve(err ? '' : stdout)))
    const page = Number(/page size of (\d+)/.exec(out)?.[1] ?? 0)
    const pages = (name: string) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1] ?? 0)
    if (page) return { totalMB, availableMB: ((pages('free') + pages('inactive') + pages('speculative')) * page) / 1048576 }
  }
  return { totalMB, availableMB: freemem() / 1048576 }
}

async function readDisk(path: string): Promise<{ free: number; total: number } | null> {
  const { statfs } = await import('node:fs/promises')
  try {
    const s = await statfs(path)
    return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) }
  } catch {
    const free = await freeBytes(path)
    return free === null ? null : { free, total: 0 }
  }
}

export function settingsOrDefault(s: ProtectionSettings | undefined): ProtectionSettings {
  return { ...DEFAULT_PROTECTION, ...(s ?? {}) }
}

const rank: Record<ProtectionLevel, number> = { normal: 0, warning: 1, critical: 2 }

/** Pure: thresholds → alerts. Exported for tests. */
export function evaluate(host: HostStats, servers: GuardServer[], s: ProtectionSettings, now: number): Omit<ProtectionAlert, 'since'>[] {
  const out: Omit<ProtectionAlert, 'since'>[] = []
  const usedPct = host.memTotalMB > 0 ? 100 * (1 - host.memAvailableMB / host.memTotalMB) : 0
  const ramCrit = Math.max(95, s.ramWarnPercent + 10)
  if (usedPct >= s.ramWarnPercent) {
    out.push({
      key: 'ram',
      level: usedPct >= ramCrit ? 'critical' : 'warning',
      title: t("Мало оперативной памяти"),
      detail: t("Занято {0}% ({1} из {2} ГБ). Серверы и игра начнут тормозить или упадут. Закройте лишние программы или уменьшите память серверам.", Math.round(usedPct), ((host.memTotalMB - host.memAvailableMB) / 1024).toFixed(1), (host.memTotalMB / 1024).toFixed(1))
    })
  }
  const diskCrit = Math.min(2, s.diskWarnGB / 5)
  for (const d of host.disks) {
    if (d.freeGB >= s.diskWarnGB) continue
    out.push({
      key: `disk:${d.path}`,
      level: d.freeGB < diskCrit ? 'critical' : 'warning',
      title: t("Мало места на диске ({0})", d.label),
      detail: t("Свободно {0} ГБ. Бэкапы и сохранения мира могут не записаться — BlockPilot не начнёт бэкап, если места явно не хватит.", d.freeGB.toFixed(1))
    })
  }
  for (const sv of servers) {
    if (!sv.running) continue
    if (sv.oom)
      out.push({ key: `oom:${sv.id}`, serverId: sv.id, level: 'critical', title: t("{0}: Java не хватило памяти", sv.name), detail: t("В логе OutOfMemoryError. Увеличьте память серверу в настройках запуска или уберите тяжёлые моды.") })
    else if (!sv.fixedHeap && sv.memMB !== null && sv.memMaxMB > 0 && (100 * sv.memMB) / sv.memMaxMB >= s.javaWarnPercent)
      out.push({
        key: `java:${sv.id}`,
        serverId: sv.id,
        level: 'warning',
        title: t("{0}: память сервера почти кончилась", sv.name),
        detail: t("Java занимает {0} из {1} ГБ лимита. Если сервер начнёт лагать или падать — увеличьте лимит памяти.", (sv.memMB / 1024).toFixed(1), (sv.memMaxMB / 1024).toFixed(1))
      })
  }
  void now
  return out
}

/** Events: `status` (ProtectionStatus), `alert` (ProtectionAlert) — only when a warning is new, got worse or is due again. */
export class ResourceGuard extends EventEmitter {
  private status: ProtectionStatus = { enabled: true, level: 'normal', host: null, alerts: [] }
  private lastCpu: { idle: number; total: number } | null = null
  private announced = new Map<string, { level: ProtectionLevel; at: number }>()
  private timer: NodeJS.Timeout | null = null
  private busy = false

  constructor(private d: GuardDeps) {
    super()
  }

  start(intervalMs = 10_000): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => void this.tick(), intervalMs)
    this.timer.unref?.()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  get(): ProtectionStatus {
    return this.status
  }

  private cpu(): number | null {
    let idle = 0
    let total = 0
    for (const c of cpus()) {
      idle += c.times.idle
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
    }
    const prev = this.lastCpu
    this.lastCpu = { idle, total }
    if (!prev || total <= prev.total) return null
    return Math.max(0, Math.min(100, 100 * (1 - (idle - prev.idle) / (total - prev.total))))
  }

  async sampleHost(): Promise<HostStats> {
    const now = (this.d.now ?? Date.now)()
    const mem = await (this.d.memory ?? readMemory)()
    const disks: HostStats['disks'] = []
    const seen = new Set<string>()
    for (const p of this.d.paths()) {
      const r = await (this.d.disk ?? readDisk)(p.path)
      if (!r) continue
      // two folders on one disk are shown once
      const key = `${r.total}:${Math.round(r.free / 1048576)}`
      if (seen.has(key)) continue
      seen.add(key)
      disks.push({ path: p.path, label: p.label, freeGB: r.free / GB, totalGB: r.total / GB })
    }
    return { t: now, cpu: this.cpu(), memTotalMB: mem.totalMB, memAvailableMB: mem.availableMB, disks }
  }

  /** One round: sample, evaluate, announce what is new or worse. */
  async tick(): Promise<ProtectionStatus> {
    if (this.busy) return this.status
    this.busy = true
    try {
      const s = settingsOrDefault(this.d.settings())
      const now = (this.d.now ?? Date.now)()
      const host = await this.sampleHost()
      if (!s.enabled) {
        this.announced.clear()
        this.status = { enabled: false, level: 'normal', host, alerts: [] }
        this.emit('status', this.status)
        return this.status
      }
      const prev = new Map(this.status.alerts.map((a) => [a.key, a]))
      const alerts: ProtectionAlert[] = evaluate(host, this.d.servers(), s, now).map((a) => ({ ...a, since: prev.get(a.key)?.since ?? now }))
      for (const a of alerts) {
        const was = this.announced.get(a.key)
        if (!was || rank[a.level] > rank[was.level] || now - was.at >= REPEAT_MS) {
          this.announced.set(a.key, { level: a.level, at: now })
          this.emit('alert', a)
        }
      }
      // a problem that went away may be announced again if it comes back
      for (const k of [...this.announced.keys()]) if (!alerts.some((a) => a.key === k)) this.announced.delete(k)
      const level: ProtectionLevel = alerts.reduce<ProtectionLevel>((l, a) => (rank[a.level] > rank[l] ? a.level : l), 'normal')
      this.status = { enabled: true, level, host, alerts }
      this.emit('status', this.status)
      return this.status
    } finally {
      this.busy = false
    }
  }
}
