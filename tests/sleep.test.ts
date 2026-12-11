import { describe, expect, it } from 'vitest'
import { createConnection, createServer } from 'node:net'
import { Gatekeeper, packet, readVarInt, writeVarInt } from '../src/main/core/Gatekeeper'
import { SleepService, normalizeSleep, type SleepHost, type SleepServerInfo } from '../src/main/core/SleepService'

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port
      s.close(() => resolve(p))
    })
  })
}

const str = (s: string) => {
  const b = Buffer.from(s)
  return Buffer.concat([writeVarInt(b.length), b])
}
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff])

/** Sends packets and collects the decoded string field of the first reply packet. */
function talk(port: number, packets: Buffer[]): Promise<{ id: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(port, '127.0.0.1', () => sock.write(Buffer.concat(packets)))
    let buf = Buffer.alloc(0)
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      const len = readVarInt(buf, 0)
      if (!len || buf.length < len.size + len.value) return
      const id = readVarInt(buf, len.size)!
      const sl = readVarInt(buf, len.size + id.size)!
      const start = len.size + id.size + sl.size
      resolve({ id: id.value, text: buf.subarray(start, start + sl.value).toString('utf8') })
      sock.destroy()
    })
    sock.on('error', reject)
  })
}

describe('Gatekeeper', () => {
  it('answers the server list and wakes on a join attempt', async () => {
    const port = await freePort()
    const woke: (string | undefined)[] = []
    const gate = new Gatekeeper({ port, host: '127.0.0.1', motd: 'zzz', kickMessage: 'waking', onWake: (p) => woke.push(p) })
    await gate.listen()
    const hs = (next: number) => packet(0, writeVarInt(767), str('localhost'), u16(port), writeVarInt(next))
    const status = await talk(port, [hs(1), packet(0)])
    expect(status.id).toBe(0)
    const json = JSON.parse(status.text)
    expect(json.description.text).toBe('zzz')
    expect(json.version.protocol).toBe(767)
    expect(json.players.online).toBe(0)
    const login = await talk(port, [hs(2), packet(0, str('Alex'))])
    expect(JSON.parse(login.text).text).toBe('waking')
    await talk(port, [hs(2), packet(0, str('Steve'))])
    expect(woke).toEqual(['Alex']) // only once
    await gate.close()
    expect(gate.listening).toBe(false)
    await new Promise<void>((resolve, reject) => createServer().once('error', reject).listen(port, '127.0.0.1', function (this: ReturnType<typeof createServer>) { this.close(() => resolve()) }))
  })

  it('drops junk without crashing', async () => {
    const port = await freePort()
    const gate = new Gatekeeper({ port, host: '127.0.0.1', motd: 'm', kickMessage: 'k', onWake: () => undefined })
    await gate.listen()
    await new Promise<void>((resolve) => {
      const s = createConnection(port, '127.0.0.1', () => s.write(Buffer.alloc(8000, 0xff)))
      s.on('close', () => resolve())
      s.on('error', () => resolve())
    })
    const ok = await talk(port, [packet(0, writeVarInt(767), str('x'), u16(port), writeVarInt(1)), packet(0)])
    expect(JSON.parse(ok.text).description.text).toBe('m')
    await gate.close()
  })
})

describe('SleepService', () => {
  it('normalizes settings', () => {
    expect(normalizeSleep(undefined)).toBeUndefined()
    expect(normalizeSleep({ enabled: true, emptyMinutes: 0 })).toEqual({ enabled: true, emptyMinutes: 1, wakeOnJoin: true })
    expect(normalizeSleep({ enabled: true, emptyMinutes: 9999, wakeOnJoin: false })).toEqual({ enabled: true, emptyMinutes: 240, wakeOnJoin: false })
  })

  it('sleeps an empty server, answers on its port and wakes on join', async () => {
    const port = await freePort()
    let now = 0
    const srv: SleepServerInfo = { id: 'a', name: 'Мир', sleep: { enabled: true, emptyMinutes: 10, wakeOnJoin: true }, status: 'online', players: 1, maxPlayers: 20 }
    const events: string[] = []
    const host: SleepHost = {
      servers: () => [srv],
      endpoint: async () => ({ port, host: '127.0.0.1' }),
      stop: async () => {
        events.push('stop')
        srv.status = 'offline'
      },
      start: async (id) => {
        events.push('start')
        await svc.beforeStart(id)
        srv.status = 'online'
      },
      setSleeping: (_id, v) => events.push(v ? 'sleeping' : 'awake'),
      log: () => undefined,
      notify: (t) => events.push(`tg:${[...t][0]}`)
    }
    const svc = new SleepService(host, { now: () => now })
    await svc.tick() // players online
    now += 60 * 60_000
    await svc.tick()
    expect(events).toEqual([])
    srv.players = 0
    await svc.tick() // empty since now
    now += 9 * 60_000
    await svc.tick()
    expect(events).toEqual([])
    srv.players = 1 // someone came back: timer resets
    await svc.tick()
    srv.players = 0
    await svc.tick()
    now += 10 * 60_000
    await svc.tick()
    expect(events).toEqual(['stop', 'sleeping', 'tg:💤'])
    expect(svc.isSleeping('a')).toBe(true)

    const hs = packet(0, writeVarInt(767), str('localhost'), u16(port), writeVarInt(2))
    const kick = await talk(port, [hs, packet(0, str('Alex'))])
    expect(kick.text).toContain('просыпается')
    await new Promise((r) => setTimeout(r, 50))
    expect(events.slice(3)).toEqual(['tg:⏰', 'start', 'awake'])
    expect(svc.isSleeping('a')).toBe(false)
    await svc.dispose()
  })

  it('stop while asleep closes the port; disabled servers never sleep', async () => {
    const port = await freePort()
    let now = 0
    const srv: SleepServerInfo = { id: 'b', name: 'B', sleep: { enabled: true, emptyMinutes: 1, wakeOnJoin: true }, status: 'online', players: 0, maxPlayers: 5 }
    const other: SleepServerInfo = { id: 'c', name: 'C', status: 'online', players: 0, maxPlayers: 5 }
    const stopped: string[] = []
    const svc = new SleepService(
      {
        servers: () => [srv, other],
        endpoint: async () => ({ port, host: '127.0.0.1' }),
        stop: async (id) => void stopped.push(id),
        start: async () => undefined,
        setSleeping: () => undefined,
        log: () => undefined,
        notify: () => undefined
      },
      { now: () => now }
    )
    await svc.tick()
    now += 2 * 60_000
    await svc.tick()
    expect(stopped).toEqual(['b'])
    expect(await svc.cancel('b')).toBe(true)
    expect(svc.isSleeping('b')).toBe(false)
    await new Promise<void>((resolve, reject) => createServer().once('error', reject).listen(port, '127.0.0.1', function (this: ReturnType<typeof createServer>) { this.close(() => resolve()) }))
    expect(await svc.cancel('b')).toBe(false)
    await svc.dispose()
  })
})
