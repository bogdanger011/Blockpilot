// Server Watchdog: real state transitions and the order of operations, with the server process simulated at the
// ManagedServer boundary (start → "Done" → online, crash, hang on stop) and the Minecraft status ping tested
// against a real TCP server. Delays are scaled down (fractions of a second) — the logic is the same.
import { afterEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Watchdog, pingMinecraft, type WatchdogDeps } from '../src/main/core/Watchdog'
import type { WatchdogHealth, WatchdogSettings } from '../src/shared/types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (f: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!f() && Date.now() < end) await sleep(10)
  return f()
}

/** A server process as ManagedServer exposes it. */
class FakeServer extends EventEmitter {
  state: { status: string; sleeping?: boolean; startedAt?: number; port: number; rconConnected: boolean; health?: WatchdogHealth; lastError?: string } = { status: 'offline', port: 25565, rconConnected: false }
  running = false
  /** What the next starts do: come online, crash while starting, or hang in "starting". */
  onStart: 'ok' | 'crash' | 'hang' = 'ok'
  hangOnStop = false
  rconWorks = true
  stops = 0
  forces = 0
  healthLog: (WatchdogHealth | undefined)[] = []
  private waiters: (() => void)[] = []
  constructor(
    public id: string,
    public config: { name: string; watchdog?: WatchdogSettings }
  ) {
    super()
  }
  isRunning() {
    return this.running
  }
  setState(p: Partial<FakeServer['state']>) {
    Object.assign(this.state, p)
    if ('health' in p) this.healthLog.push(p.health)
    this.emit('state', this.state)
  }
  launch() {
    if (this.running) throw new Error('already running')
    this.running = true
    this.setState({ status: 'starting', startedAt: Date.now() })
    setTimeout(() => {
      if (this.onStart === 'ok') this.setState({ status: 'online' })
      if (this.onStart === 'crash') this.exit(true, 'Exception in server tick loop')
    }, 15)
  }
  exit(crashed: boolean, error?: string) {
    this.running = false
    this.setState({ status: crashed ? 'crashed' : 'offline', lastError: error })
    this.emit('exited', { crashed })
    const w = this.waiters
    this.waiters = []
    w.forEach((f) => f())
  }
  async stop() {
    this.stops++
    if (!this.running || this.hangOnStop) return
    this.setState({ status: 'stopping' })
    setTimeout(() => this.exit(false), 10)
  }
  forceStop() {
    this.forces++
    if (this.running) this.exit(false)
  }
  waitForExit() {
    return this.running ? new Promise<void>((r) => this.waiters.push(r)) : Promise.resolve()
  }
  async query() {
    return this.rconWorks ? 'There are 0 of a max of 20 players online' : null
  }
}

const FAST: WatchdogSettings = { enabled: true, mode: 'multi', maxAttempts: 3, baseDelaySec: 0.03, maxDelaySec: 0.2, resetAfterMin: 30, checkIntervalSec: 3600, confirmChecks: 3, startTimeoutMin: 0.01, telegram: true }

interface Rig {
  wd: Watchdog
  s: FakeServer
  sent: { text: string; kind: string }[]
  starts: number[]
  port: { ok: boolean }
  maintenance: { reason?: string }
  sleeping: { on: boolean }
  dir: string
  concurrentStarts: number
}

const watchdogs: Watchdog[] = []
afterEach(() => watchdogs.splice(0).forEach((w) => w.dispose()))

async function rig(o: Partial<WatchdogSettings> = {}, extra: Partial<WatchdogDeps> = {}, dir = mkdtempSync(join(tmpdir(), 'bp-wd-'))): Promise<Rig> {
  const s = new FakeServer('s1', { name: 'Survival', watchdog: { ...FAST, ...o } })
  const r: Rig = { wd: undefined as never, s, sent: [], starts: [], port: { ok: true }, maintenance: {}, sleeping: { on: false }, dir, concurrentStarts: 0 }
  let inStart = 0
  r.wd = new Watchdog({
    dataDir: dir,
    start: async () => {
      inStart++
      r.concurrentStarts = Math.max(r.concurrentStarts, inStart)
      r.starts.push(Date.now())
      try {
        s.launch()
      } finally {
        inStart--
      }
    },
    maintenance: () => r.maintenance.reason,
    isSleeping: () => r.sleeping.on,
    probe: async () => (r.port.ok ? { ok: true, ms: 5 } : { ok: false, error: 'ECONNREFUSED' }),
    notify: (text, kind) => void r.sent.push({ text, kind }),
    stopGraceMs: 60,
    settleMs: 5,
    ...extra
  })
  watchdogs.push(r.wd)
  await r.wd.watch(s as never)
  return r
}
const online = async (r: Rig) => {
  r.s.launch()
  expect(await until(() => r.s.state.status === 'online')).toBe(true)
}
const kinds = async (r: Rig) => (await r.wd.history('s1')).map((e) => e.kind).reverse()

describe('Watchdog: watching', () => {
  it('a normal server is healthy: no recovery, no messages', async () => {
    const r = await rig()
    await online(r)
    expect((await r.wd.check('s1')).health).toBe('healthy')
    expect(r.s.state.health).toBe('healthy')
    expect(r.starts).toEqual([])
    expect(r.sent).toEqual([])
  })

  it('RCON switched off proves nothing; RCON connected but silent is only «degraded»', async () => {
    const r = await rig()
    await online(r)
    r.s.state.rconConnected = false
    expect((await r.wd.check('s1')).health).toBe('healthy')
    r.s.state.rconConnected = true
    r.s.rconWorks = false
    const st = await r.wd.check('s1')
    expect(st.health).toBe('degraded')
    expect(st.reason).toMatch(/RCON/)
    expect(r.starts).toEqual([])
  })

  it('one failed check is not a problem: the next good one clears it (false alarm)', async () => {
    const r = await rig()
    await online(r)
    r.port.ok = false
    expect((await r.wd.check('s1')).health).toBe('degraded')
    r.port.ok = true
    expect((await r.wd.check('s1')).health).toBe('healthy')
    await sleep(100)
    expect(r.starts).toEqual([])
    expect(r.sent).toEqual([])
  })

  it('the classic autoRestart stays in charge unless the Watchdog recovers crashes itself', async () => {
    const r = await rig({ mode: 'notify' })
    expect(r.wd.handlesCrashes(r.s as never)).toBe(false)
    r.s.config.watchdog = { ...FAST, enabled: false }
    expect(r.wd.handlesCrashes(r.s as never)).toBe(false)
    r.s.config.watchdog = { ...FAST }
    expect(r.wd.handlesCrashes(r.s as never)).toBe(true)
  })
})

describe('Watchdog: recovering', () => {
  it('a Java crash: problem → recovering → recovered, one start, owner told', async () => {
    const r = await rig()
    await online(r)
    r.s.exit(true, 'java.lang.OutOfMemoryError')
    expect(await until(() => r.s.state.health === 'healthy' && r.starts.length === 1)).toBe(true)
    expect(await until(() => r.sent.length === 3)).toBe(true)
    expect(await kinds(r)).toEqual(['problem', 'recovering', 'recovered'])
    expect(r.s.healthLog).toEqual(expect.arrayContaining(['crashed', 'recovering', 'healthy']))
    expect(r.sent.map((x) => x.kind)).toEqual(['crash', 'startStop', 'startStop'])
    expect(r.sent[0].text).toMatch(/OutOfMemoryError/)
  })

  it('a hung server: confirmed by several failed pings, stopped gracefully, then forced, then started', async () => {
    const r = await rig()
    await online(r)
    r.port.ok = false
    r.s.hangOnStop = true
    expect((await r.wd.check('s1')).health).toBe('degraded')
    expect((await r.wd.check('s1')).health).toBe('degraded')
    expect(r.starts).toEqual([])
    const st = await r.wd.check('s1')
    expect(st.health).toBe('unresponsive')
    r.port.ok = true // it answers again after the restart
    expect(await until(() => r.starts.length === 1 && r.s.state.health === 'healthy')).toBe(true)
    expect(r.s.stops).toBe(1)
    expect(r.s.forces).toBe(1) // graceful stop hung → the existing force stop
    expect(await until(() => r.sent.length === 3)).toBe(true)
    expect(await kinds(r)).toEqual(['problem', 'recovering', 'recovered'])
  })

  it('a start that hangs in «starting» longer than the timeout is a problem', async () => {
    const r = await rig({ mode: 'notify' })
    r.s.onStart = 'hang'
    r.s.launch()
    await sleep(700) // startTimeoutMin 0.01 = 600 ms
    const st = await r.wd.check('s1')
    expect(st.health).toBe('unresponsive')
    expect(st.reason).toMatch(/запускается дольше/)
    expect(await kinds(r)).toEqual(['problem'])
  })

  it('failed starts back off exponentially, then stop: attempts exhausted, owner told once', async () => {
    const r = await rig({ maxAttempts: 3, baseDelaySec: 0.05, maxDelaySec: 1 })
    await online(r)
    r.s.onStart = 'crash'
    r.s.exit(true, 'crash')
    expect(await until(() => r.starts.length === 3, 5000)).toBe(true)
    expect(await until(() => r.sent.some((x) => /исчерпаны/.test(x.text)), 3000)).toBe(true)
    await sleep(400)
    expect(r.starts.length).toBe(3) // no fourth attempt, no loop
    const gaps = [r.starts[1] - r.starts[0], r.starts[2] - r.starts[1]]
    // each wait is at least its backoff delay (100 ms, then 200 ms); the start in between only adds to it
    expect(gaps[0]).toBeGreaterThanOrEqual(95)
    expect(gaps[1]).toBeGreaterThanOrEqual(195)
    const st = await r.wd.status('s1')
    expect(st).toMatchObject({ exhausted: true, attempts: 3 })
    expect((await kinds(r)).filter((k) => k === 'exhausted').length).toBe(1)
    // the owner starts it: a fresh start for the counters
    r.wd.onManualStart('s1')
    expect((await r.wd.status('s1')).exhausted).toBe(false)
  })

  it('exponential backoff: base, 2×, 4× … capped', () => {
    const w = { baseDelaySec: 10, maxDelaySec: 60 }
    expect([1, 2, 3, 4, 5].map((a) => Watchdog.delay(w, a) / 1000)).toEqual([10, 20, 40, 60, 60])
  })

  it('mode «once»: a single restart, then it gives up', async () => {
    const r = await rig({ mode: 'once' })
    await online(r)
    r.s.onStart = 'crash'
    r.s.exit(true, 'boom')
    expect(await until(() => r.sent.some((x) => /исчерпаны/.test(x.text)), 3000)).toBe(true)
    expect(r.starts.length).toBe(1)
  })

  it('a server that starts but does not answer on its port is a failed recovery', async () => {
    const r = await rig({ maxAttempts: 1 })
    await online(r)
    r.port.ok = false
    r.s.exit(true, 'crash')
    expect(await until(() => r.sent.some((x) => /исчерпаны/.test(x.text)), 3000)).toBe(true)
    expect((await kinds(r)).slice(0, 3)).toEqual(['problem', 'recovering', 'failed'])
    expect((await r.wd.history('s1')).find((e) => e.kind === 'failed')?.reason).toMatch(/порт не отвечает/)
  })
})

describe('Watchdog: staying out of the way', () => {
  it('a manual stop wins: a planned retry is cancelled, a running recovery is abandoned', async () => {
    const r = await rig({ baseDelaySec: 0.2 })
    await online(r)
    r.s.exit(true, 'crash')
    await sleep(30)
    expect((await r.wd.status('s1')).nextAttemptAt).toBeDefined()
    r.wd.onManualStop('s1')
    await sleep(400)
    expect(r.starts).toEqual([])
    // a clean stop by the owner is never treated as a crash
    r.wd.onManualStart('s1')
    await online(r)
    r.wd.onManualStop('s1')
    await r.s.stop()
    await sleep(100)
    expect(r.starts).toEqual([])
    expect(r.s.state.health).toBe('offline')
  })

  it('maintenance (copy, update, backup, scheduled restart): no recovery, state «maintenance»', async () => {
    const r = await rig()
    await online(r)
    r.maintenance.reason = 'плановый перезапуск'
    await r.s.stop()
    await r.s.waitForExit()
    r.s.launch()
    expect(await until(() => r.s.state.status === 'online')).toBe(true)
    expect((await r.wd.check('s1')).health).toBe('maintenance')
    r.s.exit(true, 'crash during update')
    await sleep(150)
    expect(r.starts).toEqual([])
    r.maintenance.reason = undefined
  })

  it('sleep mode: a sleeping server is «sleeping», its stop is not a crash', async () => {
    const r = await rig()
    await online(r)
    r.sleeping.on = true
    r.s.state.sleeping = true
    await r.s.stop()
    await sleep(60)
    expect(r.s.state.health).toBe('sleeping')
    expect(r.starts).toEqual([])
    // wake on join: a normal start, back to healthy
    r.sleeping.on = false
    r.s.state.sleeping = false
    await online(r)
    expect((await r.wd.check('s1')).health).toBe('healthy')
  })

  it('never two starts at once: a crash during a recovery does not start a second one', async () => {
    const r = await rig({ baseDelaySec: 0.02 })
    await online(r)
    r.s.exit(true, 'crash 1')
    r.s.emit('exited', { crashed: true }) // a duplicate event
    expect(await until(() => r.s.state.health === 'healthy')).toBe(true)
    await sleep(100)
    expect(r.concurrentStarts).toBe(1)
    expect(r.starts.length).toBe(1)
  })

  it('the same problem is not sent twice within the cooldown', async () => {
    const r = await rig({ mode: 'notify' })
    await online(r)
    r.s.exit(true, 'same reason')
    r.s.launch()
    expect(await until(() => r.s.state.status === 'online')).toBe(true)
    r.s.exit(true, 'same reason')
    await sleep(50)
    expect(r.sent.filter((x) => /same reason/.test(x.text)).length).toBe(1)
    expect((await kinds(r)).filter((k) => k === 'problem').length).toBe(2) // history keeps both
  })

  it('Telegram failing does not stop the recovery', async () => {
    const r = await rig({}, {
      notify: async () => {
        throw new Error('Telegram HTTP 502')
      }
    })
    await online(r)
    r.s.exit(true, 'crash')
    expect(await until(() => r.s.state.health === 'healthy' && r.starts.length === 1)).toBe(true)
    // the history is written after the failed notification: wait for it instead of a fixed pause
    let got: string[] = []
    for (let i = 0; i < 80 && got.length < 3; i++) {
      got = await kinds(r)
      if (got.length < 3) await sleep(50)
    }
    expect(got).toEqual(['problem', 'recovering', 'recovered'])
  })
})

describe('Watchdog: a restart of BlockPilot', () => {
  it('keeps «attempts exhausted» across a restart and does not start anything by itself', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-wd-restart-'))
    const r = await rig({ mode: 'once' }, {}, dir)
    await online(r)
    r.s.onStart = 'crash'
    r.s.exit(true, 'crash')
    expect(await until(() => r.sent.some((x) => /исчерпаны/.test(x.text)), 3000)).toBe(true)
    r.wd.dispose()
    await sleep(50)
    // a new app instance, the server offline after the restart
    const again = await rig({ mode: 'once' }, {}, dir)
    expect(await again.wd.status('s1')).toMatchObject({ exhausted: true, attempts: 1 })
    await sleep(100)
    expect(again.starts).toEqual([])
    expect((await again.wd.history('s1')).length).toBeGreaterThan(0)
  })
})

describe('Minecraft status ping', () => {
  const servers: Server[] = []
  afterEach(() => servers.splice(0).forEach((s) => s.close()))
  const listen = (handler: (sock: import('node:net').Socket) => void) =>
    new Promise<number>((res) => {
      const srv = createServer(handler)
      servers.push(srv)
      srv.listen(0, '127.0.0.1', () => res((srv.address() as { port: number }).port))
    })

  it('answers when a server replies with its status JSON', async () => {
    const port = await listen((sock) =>
      sock.once('data', () => {
        const json = Buffer.from(JSON.stringify({ version: { name: '1.21.4', protocol: 769 }, players: { max: 20, online: 0 } }))
        const body = Buffer.concat([Buffer.from([0x00, json.length & 0x7f | 0x80, json.length >> 7]), json])
        sock.write(Buffer.concat([Buffer.from([body.length & 0x7f | 0x80, body.length >> 7]), body]))
      })
    )
    expect(await pingMinecraft('127.0.0.1', port, 2000)).toMatchObject({ ok: true })
  })

  it('a closed port and a silent one are failures (with a timeout)', async () => {
    const closedPort = await listen(() => undefined).then((p) => (servers.pop()!.close(), p))
    expect((await pingMinecraft('127.0.0.1', closedPort, 1000)).ok).toBe(false)
    const silent = await listen(() => undefined)
    const t0 = Date.now()
    const r = await pingMinecraft('127.0.0.1', silent, 400)
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1500)
  })
})
