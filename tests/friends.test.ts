// «Друзьям» on the main-process side: NetworkService.diagnose / openPort / closePort / checkExternal against a
// fake UPnP router (SSDP + SOAP on localhost) and a fake internet (env.fetch), plus the Windows firewall parser.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createSocket, type Socket as UdpSocket } from 'node:dgram'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverGateway, firewallRuleExists, parseFirewallRule, UPNP_LEASE_SEC } from '../src/main/core/NetworkHelper'
import { NetworkService } from '../src/main/core/NetworkService'
import { configureEnv, env } from '../src/main/core/env'
import type { ManagedServer } from '../src/main/core/ServerProcessManager'

// ------------------------------------------------------------------ fake router

const router = { wan: '95.24.10.7', rejectUdp: false, delayMs: 0, leases: [] as number[] }
const mappings = new Map<string, { client: string; port: number }>()
let http: Server
let ssdp: UdpSocket
let httpPort = 0
let ssdpPort = 0

const DESC = (port: number) => `<?xml version="1.0"?><root><device><friendlyName>Fake Router</friendlyName><manufacturer>Keenetic</manufacturer>
<deviceList><device><deviceList><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
<controlURL>/ctl</controlURL></service></serviceList></device></deviceList></device></deviceList></device><URLBase>http://127.0.0.1:${port}/</URLBase></root>`
const ok = (a: string, inner = '') => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${a}Response>${inner}</u:${a}Response></s:Body></s:Envelope>`
const err = (code: number) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError><errorCode>${code}</errorCode><errorDescription>e${code}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`

beforeAll(async () => {
  http = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', async () => {
      if (req.url === '/desc.xml') return res.end(DESC(httpPort))
      if (router.delayMs) await new Promise((r) => setTimeout(r, router.delayMs))
      const action = /#(\w+)"/.exec(String(req.headers.soapaction))?.[1]
      const val = (k: string) => new RegExp(`<${k}>([^<]*)</${k}>`).exec(body)?.[1] ?? ''
      const key = `${val('NewProtocol')}:${val('NewExternalPort')}`
      const fail = (code: number) => {
        res.statusCode = 500
        res.end(err(code))
      }
      if (action === 'GetExternalIPAddress') return res.end(ok(action, `<NewExternalIPAddress>${router.wan}</NewExternalIPAddress>`))
      if (action === 'AddPortMapping') {
        if (router.rejectUdp && val('NewProtocol') === 'UDP') return fail(501)
        const ex = mappings.get(key)
        if (ex && ex.client !== val('NewInternalClient')) return fail(718)
        router.leases.push(Number(val('NewLeaseDuration')))
        mappings.set(key, { client: val('NewInternalClient'), port: Number(val('NewInternalPort')) })
        return res.end(ok(action))
      }
      if (action === 'GetSpecificPortMappingEntry') {
        const m = mappings.get(key)
        if (!m) return fail(714)
        return res.end(ok(action, `<NewInternalPort>${m.port}</NewInternalPort><NewInternalClient>${m.client}</NewInternalClient>`))
      }
      if (action === 'DeletePortMapping') {
        mappings.delete(key)
        return res.end(ok(action))
      }
      fail(401)
    })
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  httpPort = (http.address() as { port: number }).port
  ssdp = createSocket('udp4')
  ssdp.on('message', (msg, rinfo) => {
    if (/M-SEARCH/.test(msg.toString())) ssdp.send(`HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\nLOCATION: http://127.0.0.1:${httpPort}/desc.xml\r\n\r\n`, rinfo.port, rinfo.address)
  })
  await new Promise<void>((r) => ssdp.bind(0, '127.0.0.1', () => r()))
  ssdpPort = ssdp.address().port
})
afterAll(() => {
  http.close()
  ssdp.close()
})

// ------------------------------------------------------------------ fake internet and servers

const realFetch = env.fetch
let publicAnswer: 'ok' | 'offline' | 'hang' = 'ok'
let mcstatus: 'online' | 'offline' | 'down' = 'online'
const PUBLIC = '95.24.10.7'
afterEach(() => {
  configureEnv({ fetch: realFetch })
  publicAnswer = 'ok'
  mcstatus = 'online'
  router.wan = PUBLIC
  router.rejectUdp = false
  router.delayMs = 0
  mappings.clear()
})
const fakeInternet = () =>
  configureEnv({
    fetch: (async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('ipify')) {
        if (publicAnswer === 'offline') throw new TypeError('fetch failed')
        if (publicAnswer === 'hang')
          return new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))))
        return new Response(JSON.stringify({ ip: PUBLIC }))
      }
      if (url.includes('mcstatus')) {
        if (mcstatus === 'down') return new Response('bad gateway', { status: 502 })
        return new Response(JSON.stringify({ online: mcstatus === 'online' }))
      }
      throw new Error(`unexpected ${url}`)
    }) as typeof fetch
  })

function server(o: { port?: number; bindIp?: string; status?: string; geyser?: number; autoOpen?: boolean; id?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bp-friends-'))
  if (o.geyser) {
    mkdirSync(join(dir, 'plugins', 'Geyser-Spigot'), { recursive: true })
    writeFileSync(join(dir, 'plugins', 'Geyser-Spigot.jar'), 'x')
    writeFileSync(join(dir, 'plugins', 'Geyser-Spigot', 'config.yml'), `bedrock:\n  port: ${o.geyser}\n`)
  }
  const lines: string[] = []
  const s = {
    id: o.id ?? 's1',
    dir,
    config: { name: 'Test', openPortOnStart: !!o.autoOpen },
    state: { status: o.status ?? 'online' },
    isRunning: () => (o.status ?? 'online') !== 'offline',
    properties: async () => ({ 'server-port': String(o.port ?? 25565), 'server-ip': o.bindIp ?? '' }),
    systemLine: (t: string) => lines.push(t)
  } as unknown as ManagedServer
  return { s, lines }
}

const net = (withRouter = true) =>
  new NetworkService(withRouter ? (o) => discoverGateway({ ...o, timeoutMs: 1500, target: { host: '127.0.0.1', port: ssdpPort } }) : async () => null, {
    route: async () => '127.0.0.1',
    probe: async () => undefined,
    upstream: async () => '192.168.100.1'
  })

// ------------------------------------------------------------------ tests

describe('Friends: network report', () => {
  it('running server, white IP, UPnP router: everything is reported', async () => {
    fakeInternet()
    const r = await net().diagnose(server().s)
    expect(r).toMatchObject({ running: true, port: 25565, bindIp: '', publicIp: PUBLIC, nat: 'public', upnp: { available: true, wanIp: PUBLIC, mapped: false } })
    expect(r.router?.vendor).toBe('keenetic')
  })

  it('stopped server: the report says so and the external check refuses to claim anything', async () => {
    fakeInternet()
    const { s } = server({ status: 'offline' })
    expect((await net().diagnose(s)).running).toBe(false)
    const ext = await net().checkExternal(s)
    expect(ext.reachable).toBe(false)
    expect(ext.error).toMatch(/не запущен/)
  })

  it('reports server-ip so the dialog can clear a wrong one', async () => {
    fakeInternet()
    expect((await net().diagnose(server({ bindIp: '10.9.9.9' }).s)).bindIp).toBe('10.9.9.9')
    expect((await net().diagnose(server({ bindIp: '' }).s)).bindIp).toBe('')
  })

  it('CGNAT, double NAT (with the modem found) and VPN', async () => {
    fakeInternet()
    router.wan = '100.72.1.5'
    expect((await net().diagnose(server().s)).nat).toBe('cgnat')
    router.wan = '192.168.100.20'
    const dbl = await net().diagnose(server().s)
    expect(dbl.nat).toBe('double-nat')
    expect(dbl.upstreamIp).toBe('192.168.100.1')
    router.wan = '31.1.2.3' // the router is on another public address than the one the internet sees
    expect((await net().diagnose(server().s)).nat).toBe('vpn')
  })

  it('no internet: the report still comes back, without a public IP', async () => {
    fakeInternet()
    publicAnswer = 'offline'
    const r = await net().diagnose(server().s)
    expect(r.publicIp).toBeUndefined()
    const ext = await net().checkExternal(server().s)
    expect(ext.reachable).toBe(false)
    expect(ext.error).toMatch(/внешний IP/)
  })

  it('a public-IP service that never answers is cut off instead of hanging the dialog', async () => {
    fakeInternet()
    publicAnswer = 'hang'
    const t0 = Date.now()
    const r = await net().diagnose(server().s)
    expect(r.publicIp).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(12_000)
  }, 20_000)

  it('mcstatus.io failing is an error, not "unreachable"', async () => {
    fakeInternet()
    mcstatus = 'down'
    const ext = await net().checkExternal(server().s)
    expect(ext.reachable).toBe(false)
    expect(ext.error).toMatch(/HTTP 502/)
    mcstatus = 'offline'
    const no = await net().checkExternal(server().s)
    expect(no.reachable).toBe(false)
    expect(no.error).toBeUndefined()
    mcstatus = 'online'
    expect((await net().checkExternal(server().s)).reachable).toBe(true)
  })
})

describe('Friends: router port (UPnP)', () => {
  it('no UPnP router: a clear error, nothing pretends the port is open', async () => {
    fakeInternet()
    const n = net(false)
    expect((await n.diagnose(server().s)).upnp.available).toBe(false)
    await expect(n.openPort(server().s)).rejects.toThrow(/UPnP/)
  })

  it('opens with a lease, confirms it, opening again does not duplicate, stop closes it', async () => {
    fakeInternet()
    const n = net()
    const { s } = server()
    await n.openPort(s)
    await n.openPort(s)
    expect([...mappings.keys()]).toEqual(['TCP:25565'])
    expect(router.leases.every((l) => l === UPNP_LEASE_SEC)).toBe(true)
    expect((await n.diagnose(s)).upnp.mapped).toBe(true)
    await n.onServerStopped(s)
    expect(mappings.size).toBe(0)
  })

  it('a forward to another computer is neither taken over nor removed', async () => {
    fakeInternet()
    mappings.set('TCP:25565', { client: '192.168.1.99', port: 25565 })
    const n = net()
    const { s } = server()
    expect((await n.diagnose(s)).upnp.mappedElsewhere).toBe('192.168.1.99')
    await expect(n.openPort(s)).rejects.toThrow(/192\.168\.1\.99/)
    await n.closePort(s)
    expect(mappings.get('TCP:25565')?.client).toBe('192.168.1.99')
  })

  it('Bedrock (Geyser): UDP and TCP on its port; a router that refuses UDP is reported and Java stays tracked', async () => {
    fakeInternet()
    const n = net()
    const a = server({ port: 25570, geyser: 19133 })
    await n.openPort(a.s)
    expect([...mappings.keys()].sort()).toEqual(['TCP:19133', 'TCP:25570', 'UDP:19133'])
    await n.closePort(a.s)
    expect(mappings.size).toBe(0)

    router.rejectUdp = true
    const b = server({ port: 25571, geyser: 19134, id: 's2' })
    await expect(n.openPort(b.s)).rejects.toThrow(/Bedrock 19134 \(UDP\)/)
    expect([...mappings.keys()]).toEqual(['TCP:25571'])
    await n.onServerStopped(b.s) // the Java mapping that did open is closed with the server
    expect(mappings.size).toBe(0)
  })

  it('a quick start → stop does not leave the port open (close waits for the open in flight)', async () => {
    fakeInternet()
    router.delayMs = 80
    const n = net()
    const { s, lines } = server({ autoOpen: true })
    const opening = n.onServerStarting(s)
    const stopping = n.onServerStopped(s)
    await Promise.all([opening, stopping])
    expect(lines.at(-1)).toMatch(/Порт открыт/)
    expect(mappings.size).toBe(0)
  })

  it('a restart (RELOAD, settings change) keeps the port open: stopped → starting arrive back to back', async () => {
    fakeInternet()
    router.delayMs = 40
    const n = net()
    const { s, lines } = server({ autoOpen: true })
    await n.onServerStarting(s)
    expect([...mappings.keys()]).toEqual(['TCP:25565'])
    // what a restart does: the exit event, then the new start, with no await in between
    for (let i = 0; i < 3; i++) {
      const stopped = n.onServerStopped(s)
      const starting = n.onServerStarting(s)
      await Promise.all([stopped, starting])
      expect([...mappings.keys()]).toEqual(['TCP:25565'])
    }
    expect(lines.filter((l) => /Порт открыт/.test(l)).length).toBe(4)
    await n.onServerStopped(s)
    expect(mappings.size).toBe(0)
  })

  it('closing on app exit removes our mappings', async () => {
    fakeInternet()
    const n = net()
    const a = server({ port: 25580, id: 'a' })
    const b = server({ port: 25581, id: 'b' })
    await n.openPort(a.s)
    await n.openPort(b.s)
    await n.closeAll([a.s, b.s])
    expect(mappings.size).toBe(0)
  })
})

describe('Friends: Windows firewall rule', () => {
  const reg = (lines: string[]) => `\r\nHKEY_LOCAL_MACHINE\\...\\FirewallRules\r\n${lines.map((l, i) => `    {ID-${i}}    REG_SZ    ${l}`).join('\r\n')}\r\n`
  it('counts only an enabled inbound allow rule for the right protocol and port', () => {
    const good = 'v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=6|LPort=25565|Name=BlockPilot Minecraft TCP 25565|'
    expect(parseFirewallRule(reg([good]), 25565, 'TCP')).toBe('ok')
    expect(parseFirewallRule(reg([]), 25565, 'TCP')).toBe('missing')
    expect(parseFirewallRule(reg([good.replace('Active=TRUE', 'Active=FALSE')]), 25565, 'TCP')).toBe('broken')
    expect(parseFirewallRule(reg([good.replace('LPort=25565', 'LPort=25566')]), 25565, 'TCP')).toBe('broken')
    expect(parseFirewallRule(reg([good.replace('Action=Allow', 'Action=Block')]), 25565, 'TCP')).toBe('broken')
    expect(parseFirewallRule(reg([good.replace('Protocol=6', 'Protocol=17')]), 25565, 'TCP')).toBe('broken')
    expect(parseFirewallRule(reg([good.replace('LPort=25565', 'LPort=25500-25600')]), 25565, 'TCP')).toBe('ok')
    // a broken copy next to a good one (added again later) is fine
    expect(parseFirewallRule(reg([good.replace('Active=TRUE', 'Active=FALSE'), good]), 25565, 'TCP')).toBe('ok')
    expect(parseFirewallRule(reg(['v2.33|Action=Allow|Active=TRUE|Dir=In|Protocol=17|LPort=19132|Name=BlockPilot Minecraft UDP 19132|']), 19132, 'UDP')).toBe('ok')
  })
  it.runIf(process.platform === 'win32')('reads this computer\'s rules quickly (no admin rights needed)', async () => {
    const t0 = Date.now()
    expect(typeof (await firewallRuleExists(25565))).toBe('boolean')
    expect(Date.now() - t0).toBeLessThan(5000)
  })
  it.runIf(process.platform !== 'win32')('is not applicable outside Windows', async () => {
    expect(await firewallRuleExists(25565)).toBeNull()
  })
})
