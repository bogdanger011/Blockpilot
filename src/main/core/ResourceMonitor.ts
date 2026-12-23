// CPU / RAM of the java process (pidusage) + TPS / MSPT / entity / chunk counts via RCON.
import pidusage from 'pidusage'
import { cpus } from 'node:os'
import { EventEmitter } from 'node:events'
import type { ServerType, StatsSample } from '@shared/types'
import type { ManagedServer } from './ServerProcessManager'

const HISTORY = 150 // 5 minutes at 2s

// Java formats numbers with the system locale: on Russian, German, French… Windows the server answers "20,0" and "1,3ms".
// The lists put a space after their commas ("20,0, 19,9"), so a comma between two digits is always a decimal one.
const decimalPoints = (text: string): string => text.replace(/(\d),(?=\d)/g, '$1.')

export function parseTpsOutput(out: string): { tps: number | null; mspt: number | null } | null {
  const text = decimalPoints(out.replace(/\*/g, ''))
  // Paper / Spigot / Purpur: "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"
  let m = /TPS from last[^:]*:\s*([\d.]+)/i.exec(text)
  if (m) return { tps: Math.min(20, Number(m[1])), mspt: null }
  // Forge: "Overall: Mean tick time: 1.234 ms. Mean TPS: 20.000"
  m = /Overall\s*:.*?Mean tick time:\s*([\d.]+)\s*ms.*?Mean TPS:\s*([\d.]+)/is.exec(text)
  if (m) return { tps: Number(m[2]), mspt: Number(m[1]) }
  // NeoForge (newer): "Overall: 20.000 TPS (1.234 ms/tick)"
  m = /Overall\s*:\s*([\d.]+)\s*TPS\s*\(([\d.]+)\s*ms\/tick\)/i.exec(text)
  if (m) return { tps: Number(m[1]), mspt: Number(m[2]) }
  // Vanilla / Fabric 1.20.3+ `tick query`
  const avg = /Average time per tick:\s*([\d.]+)\s*ms/i.exec(text)
  if (avg) {
    const target = Number(/Target tick rate:\s*([\d.]+)/i.exec(text)?.[1] ?? 20)
    const mspt = Number(avg[1])
    return { tps: Math.min(target, mspt > 0 ? 1000 / mspt : target), mspt }
  }
  return null
}

export function parseMsptOutput(out: string): number | null {
  // Paper `mspt`: "Server tick times (avg/min/max) from last 5s, 10s, 1m:\n◴ 1.2/0.8/3.1, …"
  const m = /([\d.]+)\/[\d.]+\/[\d.]+/.exec(decimalPoints(out))
  return m ? Number(m[1]) : null
}

function tpsCommands(type: ServerType): string[] {
  switch (type) {
    case 'paper':
    case 'purpur':
    case 'spigot':
      return ['tps', 'tick query']
    case 'forge':
      return ['forge tps', 'tick query']
    case 'neoforge':
      return ['neoforge tps', 'tick query']
    default:
      return ['tick query']
  }
}

interface Tracked {
  server: ManagedServer
  history: StatsSample[]
  tps: number | null
  mspt: number | null
  entities: number | null
  chunks: number | null
  tpsCommand?: string | null
  tick: number
}

/** Events: `sample` (serverId, StatsSample, memMaxMB). */
export class ResourceMonitor extends EventEmitter {
  private tracked = new Map<string, Tracked>()
  private timer: NodeJS.Timeout
  private cpuCount = Math.max(1, cpus().length)
  private busy = false

  constructor() {
    super()
    this.timer = setInterval(() => void this.sampleAll(), 2000)
  }

  dispose(): void {
    clearInterval(this.timer)
  }

  track(server: ManagedServer): void {
    const t: Tracked = { server, history: [], tps: null, mspt: null, entities: null, chunks: null, tick: 0 }
    this.tracked.set(server.id, t)
    server.on('state', () => {
      if (!server.isRunning()) {
        t.tps = t.mspt = t.entities = t.chunks = null
        t.tpsCommand = undefined
      }
    })
  }

  untrack(id: string): void {
    this.tracked.delete(id)
  }

  history(id: string): StatsSample[] {
    return this.tracked.get(id)?.history ?? []
  }

  private async sampleAll(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await Promise.all([...this.tracked.values()].map((t) => this.sample(t)))
    } finally {
      this.busy = false
    }
  }

  private async sample(t: Tracked): Promise<void> {
    const pid = t.server.pid
    if (!pid || !t.server.isRunning()) return
    let cpu = 0
    let memMB = 0
    try {
      const u = await pidusage(pid)
      cpu = Math.min(100, u.cpu / this.cpuCount)
      memMB = u.memory / 1024 / 1024
    } catch {
      return
    }
    t.tick++
    if (t.server.state.status === 'online' && t.server.rcon.connected && t.tick % 5 === 1) await this.pollGame(t)
    const sample: StatsSample = { t: Date.now(), cpu, memMB, tps: t.tps, mspt: t.mspt, entities: t.entities, chunks: t.chunks }
    t.history.push(sample)
    if (t.history.length > HISTORY) t.history.shift()
    this.emit('sample', t.server.id, sample, t.server.config.memoryMaxGB * 1024)
  }

  private async pollGame(t: Tracked): Promise<void> {
    const s = t.server
    // Find a TPS command that works on this server software once, then reuse it.
    if (t.tpsCommand === undefined) {
      t.tpsCommand = null
      for (const cmd of tpsCommands(s.config.type)) {
        const out = await s.query(cmd)
        if (out && parseTpsOutput(out)) {
          t.tpsCommand = cmd
          break
        }
      }
    }
    if (t.tpsCommand) {
      const out = await s.query(t.tpsCommand)
      const parsed = out ? parseTpsOutput(out) : null
      if (parsed) {
        t.tps = parsed.tps
        t.mspt = parsed.mspt
        if (t.mspt === null && t.tpsCommand === 'tps') {
          const ms = await s.query('mspt')
          t.mspt = ms ? parseMsptOutput(ms) : null
        }
      }
    }
    const ent = await s.query('execute if entity @e')
    if (ent) {
      // "Test passed, count: 57" — or "Test failed" when there are no entities at all
      const em = /count:\s*(\d+)/i.exec(ent)
      if (em) t.entities = Number(em[1])
      else if (/Test failed/i.test(ent)) t.entities = 0
    }
    if (s.config.type === 'paper' || s.config.type === 'purpur') {
      const ci = await s.query('paper chunkinfo')
      if (ci) {
        const totals = [...ci.matchAll(/Total(?: Chunks)?:\s*(\d+)/gi)].map((m) => Number(m[1]))
        if (totals.length) t.chunks = totals.reduce((a, b) => a + b, 0)
      }
    }
  }
}
