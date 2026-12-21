// Network helper tests against a fake UPnP Internet Gateway Device (SSDP + HTTP/SOAP on localhost).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSocket, type Socket as UdpSocket } from 'node:dgram'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { greyIp, planOrder } from '../src/shared/connectPlan'
import { classifyIp, classifyNat, defaultGateway, discoverGateway, geyserPort, javaBlockRules, parseDeviceDescription, parseJavaBlockRules, parseRoutePrint, parseTraceHops, probeRouter, upnpAddMapping, upnpExternalIp, upnpGetMapping } from '../src/main/core/NetworkHelper'
import { NetworkService } from '../src/main/core/NetworkService'
import type { ManagedServer } from '../src/main/core/ServerProcessManager'

const WAN = { ip: '95.24.10.7' }
const mappings = new Map<string, { client: string; port: number }>()
let http: Server
let ssdp: UdpSocket
let httpPort = 0
let ssdpPort = 0

const DESC = (port: number) => `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType><friendlyName>Keenetic Test</friendlyName>
<deviceList><device><deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType><deviceList><device>
<deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><serviceId>urn:upnp-org:serviceId:WANIPConn1</serviceId>
<controlURL>/ctl/IPConn</controlURL><eventSubURL>/evt/IPConn</eventSubURL><SCPDURL>/WANIPCn.xml</SCPDURL></service>
</serviceList></device></deviceList></device></deviceList></device><URLBase>http://127.0.0.1:${port}/</URLBase></root>`

const soapOk = (action: string, inner = '') =>
  `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">${inner}</u:${action}Response></s:Body></s:Envelope>`
const soapErr = (code: number, desc: string) =>
  `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>${code}</errorCode><errorDescription>${desc}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`

beforeAll(async () => {
  http = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (req.url === '/desc.xml') return res.end(DESC(httpPort))
      const action = /#(\w+)"/.exec(String(req.headers.soapaction))?.[1]
      const val = (k: string) => new RegExp(`<${k}>([^<]*)</${k}>`).exec(body)?.[1] ?? ''
      const key = `${val('NewProtocol')}:${val('NewExternalPort')}`
      if (action === 'GetExternalIPAddress') return res.end(soapOk(action, `<NewExternalIPAddress>${WAN.ip}</NewExternalIPAddress>`))
      if (action === 'AddPortMapping') {
        const existing = mappings.get(key)
        if (existing && existing.client !== val('NewInternalClient')) {
          res.statusCode = 500
          return res.end(soapErr(718, 'ConflictInMappingEntry'))
        }
        mappings.set(key, { client: val('NewInternalClient'), port: Number(val('NewInternalPort')) })
        return res.end(soapOk(action))
      }
      if (action === 'GetSpecificPortMappingEntry') {
        const m = mappings.get(key)
        if (!m) {
          res.statusCode = 500
          return res.end(soapErr(714, 'NoSuchEntryInArray'))
        }
        return res.end(soapOk(action, `<NewInternalPort>${m.port}</NewInternalPort><NewInternalClient>${m.client}</NewInternalClient><NewEnabled>1</NewEnabled>`))
      }
      if (action === 'DeletePortMapping') {
        mappings.delete(key)
        return res.end(soapOk(action))
      }
      res.statusCode = 500
      res.end(soapErr(401, 'Invalid Action'))
    })
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()))
  httpPort = (http.address() as { port: number }).port
  ssdp = createSocket('udp4')
  ssdp.on('message', (msg, rinfo) => {
    if (!/M-SEARCH/.test(msg.toString())) return
    const reply = `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=120\r\nST: upnp:rootdevice\r\nLOCATION: http://127.0.0.1:${httpPort}/desc.xml\r\nSERVER: Test/1.0 UPnP/1.0\r\n\r\n`
    ssdp.send(reply, rinfo.port, rinfo.address)
  })
  await new Promise<void>((r) => ssdp.bind(0, '127.0.0.1', () => r()))
  ssdpPort = ssdp.address().port
})
afterAll(() => {
  http.close()
  ssdp.close()
})

describe('NAT classification', () => {
  it('classifies addresses and NAT types', () => {
    expect(classifyIp('100.72.1.5')).toBe('cgnat')
    expect(classifyIp('10.0.0.5')).toBe('private')
    expect(classifyIp('95.24.10.7')).toBe('public')
    expect(classifyNat('100.64.0.1', '31.1.2.3')).toBe('cgnat')
    expect(classifyNat('192.168.0.2', '31.1.2.3')).toBe('double-nat')
    expect(classifyNat('95.24.10.7', '95.24.10.7')).toBe('public')
    expect(classifyNat('95.24.10.7', '185.1.1.1')).toBe('vpn')
    expect(classifyNat(undefined, '1.1.1.1')).toBe('unknown')
  })
})

describe('UPnP against a fake router', () => {
  const find = () => discoverGateway({ timeoutMs: 2000, target: { host: '127.0.0.1', port: ssdpPort } })

  it('discovers the gateway and parses the WANIPConnection control URL', async () => {
    const gw = await find()
    expect(gw).not.toBeNull()
    expect(gw!.friendlyName).toBe('Keenetic Test')
    expect(gw!.controlUrl).toBe(`http://127.0.0.1:${httpPort}/ctl/IPConn`)
    expect(parseDeviceDescription('<root></root>', 'http://x/')).toBeNull()
  })

  it('reads WAN IP, maps, verifies and reports conflicts', async () => {
    const gw = (await find())!
    expect(await upnpExternalIp(gw)).toBe(WAN.ip)
    expect(await upnpGetMapping(gw, 25565, 'TCP')).toBeNull()
    await upnpAddMapping(gw, 25565, 'TCP', '192.168.1.42', 'BlockPilot test')
    expect(await upnpGetMapping(gw, 25565, 'TCP')).toEqual({ client: '192.168.1.42', internalPort: 25565 })
    await expect(upnpAddMapping(gw, 25565, 'TCP', '192.168.1.99', 'other')).rejects.toThrow(/уже занят/)
    mappings.clear()
  })

  it('NetworkService: diagnose → open (TCP + Geyser TCP/UDP) → close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-net-'))
    writeFileSync(join(dir, 'server.properties'), 'server-port=25570\nserver-ip=\n')
    mkdirSync(join(dir, 'plugins'), { recursive: true })
    writeFileSync(join(dir, 'plugins', 'Geyser-Spigot.jar'), 'x')
    mkdirSync(join(dir, 'plugins', 'Geyser-Spigot'), { recursive: true })
    writeFileSync(join(dir, 'plugins', 'Geyser-Spigot', 'config.yml'), 'bedrock:\n  address: 0.0.0.0\n  port: 19133\nremote:\n  port: 25565\n')
    expect(await geyserPort(dir)).toBe(19133)
    const lines: string[] = []
    const server = {
      id: 's1',
      dir,
      config: { name: 'Test', openPortOnStart: true },
      state: { status: 'online' },
      isRunning: () => true,
      properties: async () => ({ 'server-port': '25570', 'server-ip': '' }),
      systemLine: (t: string) => lines.push(t)
    } as unknown as ManagedServer
    const net = new NetworkService((o) => discoverGateway({ ...o, target: { host: '127.0.0.1', port: ssdpPort } }))
    const before = await net.diagnose(server)
    expect(before.upnp.available).toBe(true)
    expect(before.upnp.wanIp).toBe(WAN.ip)
    expect(before.upnp.mapped).toBe(false)
    expect(before.bedrockPort).toBe(19133)
    await net.onServerStarting(server)
    expect(lines.at(-1)).toMatch(/Порт открыт/)
    expect([...mappings.keys()].sort()).toEqual(['TCP:19133', 'TCP:25570', 'UDP:19133']) // Geyser: NetherNet signaling over TCP + UDP
    const after = await net.diagnose(server)
    expect(after.upnp.mapped).toBe(true)
    await net.onServerStopped(server)
    expect(mappings.size).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe.skipIf(process.env.CC_NET_LIVE !== '1')('external check (live, mcstatus.io)', () => {
  it('reports reachable and unreachable servers', async () => {
    const { checkFromInternet } = await import('../src/main/core/NetworkHelper')
    const ok = await checkFromInternet('demo.mcstatus.io', 25565)
    expect(ok.reachable).toBe(true)
    const no = await checkFromInternet('example.com', 25565)
    expect(no.reachable).toBe(false)
    expect(no.error).toBeUndefined()
  }, 60_000)
})

describe('virtual LAN adapters', () => {
  it('recognises Radmin VPN / Hamachi and VM adapters', async () => {
    const { isVirtualAdapter, virtualLanName } = await import('../src/main/core/NetworkHelper')
    expect(virtualLanName('26.173.96.87')).toBe('Radmin VPN')
    expect(virtualLanName('25.1.2.3')).toBe('Hamachi')
    expect(virtualLanName('192.168.1.5')).toBeUndefined()
    expect(isVirtualAdapter('Radmin VPN', '26.1.1.1')).toBe(true)
    expect(isVirtualAdapter('VirtualBox Host-Only Network', '192.168.56.1')).toBe(true)
    expect(isVirtualAdapter('vEthernet (WSL)', '172.20.0.1')).toBe(true)
    expect(isVirtualAdapter('Ethernet', '192.168.1.5')).toBe(false)
    expect(isVirtualAdapter('Беспроводная сеть', '192.168.0.12')).toBe(false)
  })
  it('does not geolocate Radmin addresses', async () => {
    const { GeoIpService } = await import('../src/main/core/GeoIp')
    const geo = new GeoIpService()
    expect(await geo.lookup('26.173.96.87')).toMatchObject({ local: true, country: 'Radmin VPN' })
  })
})

describe('Windows firewall: Java block rules', () => {
  const reg = [
    '',
    'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy\\FirewallRules',
    '    TCP Query User{E7FC9FD9}C:\\program files\\java\\jdk-21\\bin\\java.exe    REG_SZ    v2.10|Action=Block|Active=TRUE|Dir=In|Protocol=6|Profile=Public|App=C:\\program files\\java\\jdk-21\\bin\\java.exe|Name=Java(TM) Platform SE binary|Defer=User|',
    '    UDP Query User{46E53B9A}C:\\users\\игрок\\.tlauncher\\bin\\javaw.exe    REG_SZ    v2.10|Action=Block|Active=TRUE|Dir=In|Protocol=17|App=C:\\users\\игрок\\.tlauncher\\bin\\javaw.exe|Name=javaw|',
    '    {OLD}    REG_SZ    v2.10|Action=Block|Active=FALSE|Dir=In|App=C:\\java\\bin\\java.exe|Name=Disabled java|',
    '    {ALLOW}    REG_SZ    v2.10|Action=Allow|Active=TRUE|Dir=In|App=C:\\java\\bin\\java.exe|Name=Allowed java|',
    '    {OUT}    REG_SZ    v2.10|Action=Block|Active=TRUE|Dir=Out|App=C:\\java\\bin\\java.exe|Name=Outbound java|',
    '    {OTHER}    REG_SZ    v2.10|Action=Block|Active=TRUE|Dir=In|App=C:\\games\\javascript-runner.exe|Name=Not java|',
    ''
  ].join('\r\n')

  it('finds only enabled inbound block rules for java.exe / javaw.exe', () => {
    expect(parseJavaBlockRules(reg)).toEqual([
      { id: 'TCP Query User{E7FC9FD9}C:\\program files\\java\\jdk-21\\bin\\java.exe', name: 'Java(TM) Platform SE binary' },
      { id: 'UDP Query User{46E53B9A}C:\\users\\игрок\\.tlauncher\\bin\\javaw.exe', name: 'javaw' }
    ])
    expect(parseJavaBlockRules('')).toEqual([])
  })

  it.runIf(process.platform === 'win32')('reads the real rule list quickly', async () => {
    const t0 = Date.now()
    expect(Array.isArray(await javaBlockRules())).toBe(true)
    expect(Date.now() - t0).toBeLessThan(5000)
  })
})

describe('finding the real router', () => {
  it('default route: lowest metric on a real adapter, not Radmin / VPN', () => {
    const out = [
      'IPv4 Route Table',
      'Active Routes:',
      'Network Destination        Netmask          Gateway       Interface  Metric',
      '          0.0.0.0          0.0.0.0         26.0.0.1    26.173.96.87      5',
      '          0.0.0.0          0.0.0.0      172.29.0.1     172.29.5.10     15',
      '          0.0.0.0          0.0.0.0      192.168.1.1    192.168.1.42     35',
      '          0.0.0.0          0.0.0.0      192.168.0.1    192.168.0.77     55',
      ''
    ].join('\r\n')
    const adapters = new Map([
      ['26.173.96.87', 'Radmin VPN'],
      ['172.29.5.10', 'vEthernet (WSL)'],
      ['192.168.1.42', 'Беспроводная сеть'],
      ['192.168.0.77', 'Ethernet']
    ])
    expect(parseRoutePrint(out, adapters)).toBe('192.168.1.1')
    expect(parseRoutePrint('', adapters)).toBeUndefined()
  })

  it('trace hops: skips timed-out hops, finds the modem in front of the router', () => {
    const out = [
      'Трассировка маршрута к 1.1.1.1 с максимальным числом прыжков 3',
      '',
      '  1    <1 мс    <1 мс    <1 мс  192.168.1.1',
      '  2     *        *        *     Превышен интервал ожидания для запроса.',
      '  3     2 ms     1 ms     2 ms  192.168.100.1',
      '',
      'Трассировка завершена.'
    ].join('\r\n')
    expect(parseTraceHops(out)).toEqual(['192.168.1.1', '192.168.100.1'])
    // macOS / Linux traceroute -n: the address comes first
    expect(parseTraceHops('traceroute to 1.1.1.1 (1.1.1.1), 3 hops max\n 1  192.168.0.1  0.412 ms\n 2  *\n 3  10.12.0.1  3.1 ms')).toEqual(['192.168.0.1', '10.12.0.1'])
  })

  it('recognises router vendors from UPnP names and login pages', async () => {
    const { detectRouterVendor, routerGuide } = await import('../src/shared/routers')
    expect(detectRouterVendor('Keenetic Viva KN-1912')).toBe('keenetic')
    expect(detectRouterVendor('TP-Link Archer C6')).toBe('tplink')
    expect(detectRouterVendor('MERCUSYS MR70X')).toBe('mercusys')
    expect(detectRouterVendor('Huawei Technologies EchoLife HG8245H')).toBe('huawei-ont')
    expect(detectRouterVendor('ZXHN F670L')).toBe('zte')
    expect(detectRouterVendor('nothing useful', '192.168.31.1')).toBe('xiaomi')
    expect(detectRouterVendor('nothing useful', '192.168.1.1')).toBeUndefined()
    expect(routerGuide('keenetic').host).toBe('my.keenetic.net')
    expect(routerGuide(undefined).upnp).toMatch(/UPnP/)
  })

  it('ignores a UPnP device on the LAN that is not the gateway (mesh node, TV box)', async () => {
    const fake = { location: 'http://192.168.1.50:5000/desc.xml', controlUrl: 'http://192.168.1.50:5000/ctl', serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1', host: '192.168.1.50', friendlyName: 'Mesh node' }
    let prefer: string | undefined
    const net = new NetworkService(
      async (o) => {
        prefer = o?.prefer
        return fake
      },
      { route: async () => '192.168.1.1', probe: async () => undefined, upstream: async () => undefined }
    )
    expect(await net.gateway(true)).toBeNull()
    expect(prefer).toBe('192.168.1.1')
  })

  it.runIf(process.platform === 'win32')('this computer: default gateway and its login page answer quickly', async () => {
    const t0 = Date.now()
    const gw = await defaultGateway()
    expect(gw === undefined || classifyIp(gw) !== 'invalid').toBe(true)
    if (gw) await probeRouter(gw)
    expect(Date.now() - t0).toBeLessThan(8000)
  })
})

describe('grey IP and the order of ways', () => {
  const net = (wanIp?: string) => ({ nat: classifyNat(wanIp, '31.1.2.3'), upnp: { wanIp } })
  it('tells a provider address from a modem at home', () => {
    expect(greyIp(net('100.72.14.3'))).toBe('sure')
    expect(greyIp(net('10.118.4.20'))).toBe('maybe')
    expect(greyIp(net('172.20.1.5'))).toBe('maybe')
    expect(greyIp(net('192.168.100.5'))).toBeNull()
    expect(greyIp(net('31.1.2.3'))).toBeNull()
    expect(greyIp(net(undefined))).toBeNull()
  })
  it('starts with the tunnel when an open port cannot (or hardly can) work', () => {
    expect(planOrder(net('100.72.14.3'))).toEqual(['tunnel', 'radmin', 'cloud'])
    expect(planOrder(net('10.118.4.20'))).toEqual(['tunnel', 'radmin', 'port', 'cloud'])
    expect(planOrder(net('192.168.100.5'))[0]).toBe('port')
    expect(planOrder(net('31.1.2.3'))[0]).toBe('port')
  })
})
