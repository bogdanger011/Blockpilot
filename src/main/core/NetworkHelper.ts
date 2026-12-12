// "Let friends join": LAN/public addresses, router port mapping via UPnP-IGD, NAT type (white IP / CGNAT /
// double NAT / VPN), Windows firewall rule and an external reachability check (mcstatus.io pings from the internet).
import { execFile } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { ExternalCheck, LocalAddress, NatType } from '@shared/types'
import { env } from './env'
import { t } from '@shared/i18n'

// ------------------------------------------------------------------ IP helpers

export type IpClass = 'public' | 'cgnat' | 'private' | 'invalid'

export function classifyIp(ip?: string): IpClass {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip ?? '')
  if (!m) return 'invalid'
  const [a, b] = [Number(m[1]), Number(m[2])]
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat' // RFC 6598 shared address space
  if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'private'
  return 'public'
}

/**
 * NAT verdict from the router's WAN address and the address the internet sees.
 *  - router WAN in 100.64/10 → CGNAT (ISP shares one IP between customers, forwarding impossible)
 *  - router WAN private → double NAT (another router/modem or ISP NAT upstream)
 *  - WAN public but differs from what the internet sees → VPN/proxy on this PC (or ISP NAT)
 */
export function classifyNat(wanIp: string | undefined, publicIp: string | undefined): NatType {
  if (!wanIp) return 'unknown'
  const c = classifyIp(wanIp)
  if (c === 'cgnat') return 'cgnat'
  if (c === 'private') return 'double-nat'
  if (c === 'public') return publicIp && publicIp !== wanIp ? 'vpn' : 'public'
  return 'unknown'
}

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, p) => ((acc << 8) | Number(p)) >>> 0, 0)
}

/** Local IPv4 that is in the same subnet as `gateway` (falls back to the first LAN address). */
export function lanIpFor(gateway?: string): string {
  const all: { name: string; address: string; netmask: string }[] = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const ni of list ?? []) if (ni.family === 'IPv4' && !ni.internal) all.push({ name, address: ni.address, netmask: ni.netmask })
  }
  if (gateway && classifyIp(gateway) !== 'invalid') {
    const g = ipToInt(gateway)
    const hit = all.find((ni) => (ipToInt(ni.address) & ipToInt(ni.netmask)) === (g & ipToInt(ni.netmask)))
    if (hit) return hit.address
  }
  // real Wi-Fi/Ethernet first: VPN and virtual adapters (Radmin, Hamachi, VirtualBox, WSL…) only as a last resort
  const real = all.filter((ni) => !isVirtualAdapter(ni.name, ni.address))
  const pick = (list: typeof all) => list.find((ni) => /^192\.168\./.test(ni.address)) ?? list.find((ni) => classifyIp(ni.address) === 'private')
  return (pick(real) ?? real[0] ?? pick(all) ?? all[0])?.address ?? '127.0.0.1'
}

/** Virtual LANs for playing with friends that this computer has joined (Radmin VPN, Hamachi, ZeroTier, Tailscale). */
export function vpnAddresses(): LocalAddress[] {
  const out: LocalAddress[] = []
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== 'IPv4' || ni.internal) continue
      const label =
        virtualLanName(ni.address) ??
        (/radmin/i.test(name) ? 'Radmin VPN' : /hamachi/i.test(name) ? 'Hamachi' : /zerotier/i.test(name) ? 'ZeroTier' : /tailscale/i.test(name) ? 'Tailscale' : undefined)
      if (label && !out.some((a) => a.address === ni.address)) out.push({ kind: 'vpn', name: label, address: ni.address })
    }
  }
  return out
}

/** Adapters of VPNs and virtual machines: their addresses are not the computer's home-network address. */
export function isVirtualAdapter(name: string, address = ''): boolean {
  return (
    /virtualbox|vmware|vethernet|hyper-v|radmin|hamachi|zerotier|tailscale|wireguard|openvpn|tap-|tun|wsl|docker|vpn/i.test(name) ||
    virtualLanName(address) !== undefined
  )
}

/** Virtual-LAN apps that use public-looking ranges: Radmin VPN 26.0.0.0/8, LogMeIn Hamachi 25.0.0.0/8. */
export function virtualLanName(ip: string): string | undefined {
  const a = Number(/^(?:::ffff:)?(\d+)\.\d+\.\d+\.\d+$/.exec(ip)?.[1])
  return a === 26 ? 'Radmin VPN' : a === 25 ? 'Hamachi' : undefined
}

function run(cmd: string, args: string[], timeout = 8000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : 1) : 0
      resolve({ code, out: `${stdout}\n${stderr}` })
    })
  })
}

/**
 * Default gateway from `route print -4 0.0.0.0` (Windows). There can be several default routes (Radmin VPN,
 * Hamachi, VPN clients, Hyper-V): take the one with the lowest metric on a real Wi‑Fi/Ethernet adapter.
 * `adapters` maps an interface address to the adapter name (from os.networkInterfaces()).
 */
export function parseRoutePrint(out: string, adapters: Map<string, string>): string | undefined {
  const routes: { gw: string; iface: string; metric: number }[] = []
  for (const m of out.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+)/gm))
    routes.push({ gw: m[1], iface: m[2], metric: Number(m[3]) })
  const real = routes.filter((r) => !isVirtualAdapter(adapters.get(r.iface) ?? '', r.iface) && !isVirtualAdapter('', r.gw))
  const best = (list: typeof routes) => [...list].sort((a, b) => a.metric - b.metric)[0]?.gw
  return best(real) ?? best(routes)
}

export async function defaultGateway(): Promise<string | undefined> {
  try {
    if (process.platform === 'win32') {
      const { out } = await run('route', ['print', '-4', '0.0.0.0'])
      const adapters = new Map<string, string>()
      for (const [name, list] of Object.entries(networkInterfaces())) for (const ni of list ?? []) if (ni.family === 'IPv4') adapters.set(ni.address, name)
      return parseRoutePrint(out, adapters)
    }
    if (process.platform === 'darwin') {
      const { out } = await run('route', ['-n', 'get', 'default'])
      return /gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(out)?.[1]
    }
    const { out } = await run('ip', ['-4', 'route', 'show', 'default'])
    return /default via (\d+\.\d+\.\d+\.\d+)/.exec(out)?.[1]
  } catch {
    return undefined
  }
}

export async function publicIp(): Promise<string | undefined> {
  try {
    const res = await env.fetch('https://api.ipify.org?format=json', { headers: { 'User-Agent': env.userAgent } })
    if (!res.ok) return undefined
    const ip = ((await res.json()) as { ip?: string }).ip
    return classifyIp(ip) === 'public' ? ip : undefined
  } catch {
    return undefined
  }
}

// ------------------------------------------------------------------ UPnP IGD

export interface UpnpGateway {
  location: string
  controlUrl: string
  serviceType: string
  host: string
  friendlyName?: string
  manufacturer?: string
  modelName?: string
}

export class UpnpError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message)
  }
}

/** Plain node:http for LAN requests (never through a proxy). */
function lanHttp(url: string, opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: opts.method ?? 'GET', headers: opts.headers, timeout: opts.timeoutMs ?? 5000 }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1'
]

const tag = (xml: string, name: string) => new RegExp(`<(?:\\w+:)?${name}>\\s*([^<]*?)\\s*</(?:\\w+:)?${name}>`, 'i').exec(xml)?.[1]

/** Finds the WAN*Connection service + control URL in a device description. */
export function parseDeviceDescription(xml: string, location: string): Omit<UpnpGateway, 'host'> | null {
  const services = xml.split(/<service>/i).slice(1)
  for (const s of services) {
    const type = tag(s, 'serviceType')
    const control = tag(s, 'controlURL')
    if (!type || !control || !/WAN(IP|PPP)Connection/i.test(type)) continue
    const base = tag(xml, 'URLBase') || location
    return {
      location,
      serviceType: type,
      controlUrl: new URL(control, base).toString(),
      friendlyName: tag(xml, 'friendlyName'),
      manufacturer: tag(xml, 'manufacturer'),
      modelName: tag(xml, 'modelName')
    }
  }
  return null
}

/**
 * SSDP discovery of the router. `target` overrides the multicast address (tests).
 * `prefer` = the default gateway: other devices on the LAN also answer (mesh nodes, TV boxes, a second
 * router), and a port opened on them is useless, so the gateway wins whenever it answers in time.
 */
export function discoverGateway(opts: { timeoutMs?: number; target?: { host: string; port: number }; prefer?: string } = {}): Promise<UpnpGateway | null> {
  const timeoutMs = opts.timeoutMs ?? 3000
  const target = opts.target ?? { host: '239.255.255.250', port: 1900 }
  return new Promise((resolve) => {
    const sock = createSocket({ type: 'udp4', reuseAddr: true })
    const seen = new Set<string>()
    const others: UpnpGateway[] = []
    let done = false
    const finish = (gw: UpnpGateway | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        sock.close()
      } catch {
        /* already closed */
      }
      resolve(gw)
    }
    const timer = setTimeout(() => finish(others[0] ?? null), timeoutMs)
    sock.on('error', () => finish(null))
    sock.on('message', async (msg) => {
      const location = /^location:\s*(\S+)/im.exec(msg.toString())?.[1]
      if (!location || seen.has(location)) return
      seen.add(location)
      try {
        const { status, body } = await lanHttp(location, { timeoutMs: 3000 })
        if (status !== 200) return
        const parsed = parseDeviceDescription(body, location)
        if (!parsed) return
        const gw = { ...parsed, host: new URL(location).hostname }
        if (!opts.prefer || gw.host === opts.prefer) finish(gw)
        else others.push(gw)
      } catch {
        /* try the next answer */
      }
    })
    sock.bind(0, () => {
      for (const st of SEARCH_TARGETS) {
        const m = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`
        sock.send(m, target.port, target.host)
      }
    })
  })
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export async function soap(gw: UpnpGateway, action: string, args: Record<string, string | number>): Promise<string> {
  const params = Object.entries(args)
    .map(([k, v]) => `<${k}>${esc(String(v))}</${k}>`)
    .join('')
  const body =
    `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
    `<s:Body><u:${action} xmlns:u="${gw.serviceType}">${params}</u:${action}></s:Body></s:Envelope>`
  const res = await lanHttp(gw.controlUrl, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${gw.serviceType}#${action}"`, 'Content-Length': String(Buffer.byteLength(body)) }
  })
  if (res.status !== 200) {
    const code = Number(tag(res.body, 'errorCode') ?? 0)
    throw new UpnpError(code, tag(res.body, 'errorDescription') ?? `HTTP ${res.status}`)
  }
  return res.body
}

export async function upnpExternalIp(gw: UpnpGateway): Promise<string | undefined> {
  return tag(await soap(gw, 'GetExternalIPAddress', {}), 'NewExternalIPAddress') || undefined
}

export async function upnpGetMapping(gw: UpnpGateway, port: number, protocol: 'TCP' | 'UDP'): Promise<{ client: string; internalPort: number } | null> {
  try {
    const xml = await soap(gw, 'GetSpecificPortMappingEntry', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: protocol })
    return { client: tag(xml, 'NewInternalClient') ?? '', internalPort: Number(tag(xml, 'NewInternalPort') ?? port) }
  } catch (err) {
    if (err instanceof UpnpError && (err.code === 714 || err.code === 402 || err.code === 0)) return null
    throw err
  }
}

export async function upnpAddMapping(gw: UpnpGateway, port: number, protocol: 'TCP' | 'UDP', client: string, description: string): Promise<void> {
  const args = (lease: number) => ({
    NewRemoteHost: '',
    NewExternalPort: port,
    NewProtocol: protocol,
    NewInternalPort: port,
    NewInternalClient: client,
    NewEnabled: 1,
    NewPortMappingDescription: description,
    NewLeaseDuration: lease
  })
  try {
    await soap(gw, 'AddPortMapping', args(0))
  } catch (err) {
    if (err instanceof UpnpError && err.code === 718) {
      throw new UpnpError(718, t("Порт {0} на роутере уже занят другим устройством", port))
    }
    // some routers refuse permanent (0) leases — retry with a week
    await soap(gw, 'AddPortMapping', args(7 * 24 * 3600))
  }
}

export async function upnpDeleteMapping(gw: UpnpGateway, port: number, protocol: 'TCP' | 'UDP'): Promise<void> {
  await soap(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: protocol })
}

// ------------------------------------------------------------------ router identity, upstream modem

/**
 * Title / server header / brand words from the router's login page (no login is attempted).
 * Bounded by `deadlineMs` overall: a router that drips its page byte by byte must not stall the diagnosis.
 */
export async function probeRouter(ip: string, deadlineMs = 5000): Promise<string | undefined> {
  const get = async (url: string, hops: number): Promise<string | undefined> => {
    return new Promise((resolve) => {
      const req = request(url, { timeout: 2500, headers: { 'User-Agent': 'Mozilla/5.0 BlockPilot' } }, (res) => {
        const loc = res.headers.location
        if (loc && res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && hops > 0) {
          res.resume()
          let next: URL
          try {
            next = new URL(loc, url)
          } catch {
            return resolve(undefined)
          }
          // stay on the router itself (plain http on the LAN)
          if (next.protocol !== 'http:' || next.hostname !== ip) return resolve(`${res.headers.server ?? ''} ${loc}`)
          return void get(next.toString(), hops - 1).then((r) => resolve(`${loc} ${r ?? ''}`))
        }
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => {
          if (body.length < 64_000) body += c
        })
        res.on('end', () => {
          const title = /<title[^>]*>([^<]{0,200})<\/title>/i.exec(body)?.[1] ?? ''
          const brands = body.match(/keenetic|zyxel|tp-?link|mercusys|asus|xiaomi|miwifi|huawei|echolife|zxhn|\bzte\b|d-?link|tenda|netis|mikrotik|routeros|sagemcom|netgear|fritz|linksys/gi) ?? []
          resolve(`${res.headers.server ?? ''} ${res.headers['www-authenticate'] ?? ''} ${title} ${[...new Set(brands)].join(' ')}`.trim())
        })
        res.on('error', () => resolve(undefined))
        res.on('close', () => resolve(undefined))
      })
      req.on('timeout', () => req.destroy())
      req.on('error', () => resolve(undefined))
      req.end()
    })
  }
  return Promise.race([get(`http://${ip}/`, 2), new Promise<undefined>((resolve) => setTimeout(resolve, deadlineMs))])
}

/** Hop addresses from tracert / traceroute output, in order. */
export function parseTraceHops(out: string): string[] {
  const hops: string[] = []
  for (const line of out.split(/\r?\n/)) {
    // Windows: "  1    <1 ms  <1 ms  <1 ms  192.168.1.1"; macOS/Linux -n: " 1  192.168.1.1  0.4 ms" — one address per line
    const m = /^\s*(\d{1,2})\s+.*?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(line)
    if (m && Number(m[1]) > 0 && Number(m[1]) <= 30) hops.push(m[2]) // hops that timed out ("* * *") have no address
  }
  return hops
}

/**
 * Double NAT: the device in front of the router (the ISP's modem/terminal or a second router) is the first
 * private hop after the router. Takes a few seconds, so it only runs when the router's WAN address is private.
 */
export async function upstreamDevice(routerIp: string): Promise<string | undefined> {
  const { out } =
    process.platform === 'win32'
      ? await run('tracert', ['-d', '-h', '3', '-w', '800', '1.1.1.1'], 15_000)
      : await run('traceroute', ['-n', '-m', '3', '-w', '1', '-q', '1', '1.1.1.1'], 15_000)
  const hops = parseTraceHops(out)
  return hops.slice(hops.indexOf(routerIp) + 1).find((h) => h !== routerIp && classifyIp(h) === 'private')
}

// ------------------------------------------------------------------ Windows firewall

export const firewallRuleName = (port: number, protocol: 'TCP' | 'UDP') => `BlockPilot Minecraft ${protocol} ${port}`

export async function firewallRuleExists(port: number, protocol: 'TCP' | 'UDP' = 'TCP'): Promise<boolean | null> {
  if (process.platform !== 'win32') return null
  const { code } = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${firewallRuleName(port, protocol)}`])
  return code === 0
}

/** Adds an inbound allow rule. Triggers the Windows UAC prompt (netsh needs admin rights). */
export async function addFirewallRule(port: number, protocols: ('TCP' | 'UDP')[]): Promise<boolean> {
  if (process.platform !== 'win32') return true
  const cmds = protocols
    .map((p) => `advfirewall firewall add rule name="${firewallRuleName(port, p)}" dir=in action=allow protocol=${p} localport=${port}`)
    .map((args) => `Start-Process -FilePath netsh -ArgumentList '${args}' -Verb RunAs -Wait -WindowStyle Hidden`)
    .join('; ')
  const { code } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmds], 120_000)
  if (code !== 0) throw new Error(t("Не удалось добавить правило брандмауэра (запрос прав администратора отклонён?)"))
  return (await firewallRuleExists(port, protocols[0])) ?? true
}

const FIREWALL_RULES_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy\\FirewallRules'

/**
 * Parses `reg query` output of the firewall rules key. Each value is one rule:
 * `<id>    REG_SZ    v2.10|Action=Block|Active=TRUE|Dir=In|...|App=C:\...\java.exe|Name=...|`.
 * Returns the enabled inbound block rules for java.exe / javaw.exe.
 */
export function parseJavaBlockRules(regOutput: string): { id: string; name: string }[] {
  const rules: { id: string; name: string }[] = []
  for (const line of regOutput.split(/\r?\n/)) {
    const m = /^\s{2,}(.+?)\s+REG_SZ\s+(v\d.*)$/.exec(line)
    if (!m) continue
    const fields = new Map<string, string>()
    for (const part of m[2].split('|')) {
      const eq = part.indexOf('=')
      if (eq > 0 && !fields.has(part.slice(0, eq))) fields.set(part.slice(0, eq), part.slice(eq + 1))
    }
    if (fields.get('Action') !== 'Block' || fields.get('Active')?.toUpperCase() !== 'TRUE' || fields.get('Dir') !== 'In') continue
    if (!/[\\/]javaw?\.exe$/i.test(fields.get('App') ?? '')) continue
    rules.push({ id: m[1].trim(), name: fields.get('Name') || 'java.exe' })
  }
  return rules
}

/**
 * Inbound "block" rules for Java. Windows creates them when someone pressed "Cancel" in the
 * "Allow Java to access networks?" prompt; a block rule beats any allow rule, so friends cannot join
 * even with our port rule in place. Read straight from the registry: instant, no admin rights, any
 * Windows language (Get-NetFirewallRule takes over a minute on a big rule list). null = not Windows / failed.
 */
export async function javaBlockRules(): Promise<string[] | null> {
  if (process.platform !== 'win32') return null
  const { code, out } = await run('reg', ['query', FIREWALL_RULES_KEY])
  if (code !== 0) return null
  return [...new Set(parseJavaBlockRules(out).map((r) => r.name))]
}

const encodePs = (script: string) => Buffer.from(script, 'utf16le').toString('base64')

/** Turns those block rules off (not deleted, so they can be switched back on). Triggers the UAC prompt. */
export async function unblockJava(): Promise<boolean> {
  if (process.platform !== 'win32') return true
  // The elevated script finds the rules itself: rule ids contain paths (often non-ASCII user folders),
  // so they are not passed on the command line. Disable-NetFirewallRule -Name is fast, unlike a full scan.
  const inner = encodePs(
    `$k = Get-Item 'Registry::${FIREWALL_RULES_KEY}'; foreach ($id in $k.GetValueNames()) { $v = [string]$k.GetValue($id); ` +
      `if ($v -match '\\|Action=Block\\|' -and $v -match '\\|Active=TRUE\\|' -and $v -match '\\|Dir=In\\|' -and $v -match '\\|App=[^|]*\\\\javaw?\\.exe\\|') ` +
      `{ Disable-NetFirewallRule -Name $id -ErrorAction SilentlyContinue } }`
  )
  const cmd = `Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${inner}' -Verb RunAs -Wait -WindowStyle Hidden`
  const { code } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], 120_000)
  if (code !== 0) throw new Error(t("Не удалось снять запрет для Java (запрос прав администратора отклонён?)"))
  return ((await javaBlockRules()) ?? []).length === 0
}

// ------------------------------------------------------------------ external check

/** Asks mcstatus.io to ping the server from the internet (results may be cached ~1 min on their side). */
export async function checkFromInternet(host: string, port: number): Promise<ExternalCheck> {
  const address = `${host}:${port}`
  try {
    const res = await env.fetch(`https://api.mcstatus.io/v2/status/java/${encodeURIComponent(address)}`, {
      headers: { 'User-Agent': env.userAgent }
    })
    if (!res.ok) return { reachable: false, address, checkedAt: Date.now(), error: t("Сервис проверки ответил HTTP {0}", res.status) }
    const d = (await res.json()) as { online: boolean; motd?: { clean?: string }; players?: { online: number; max: number } }
    return { reachable: !!d.online, address, checkedAt: Date.now(), motd: d.motd?.clean, cached: res.headers.get('x-cache-hit') === 'true' }
  } catch (err) {
    return { reachable: false, address, checkedAt: Date.now(), error: t("Сервис проверки недоступен: {0}", (err as Error).message) }
  }
}

// ------------------------------------------------------------------ Geyser (Bedrock players)

/** Bedrock port if Geyser is installed (UDP, default 19132). */
export async function geyserPort(serverDir: string): Promise<number | undefined> {
  for (const folder of ['plugins', 'mods']) {
    const files = await readdir(join(serverDir, folder)).catch(() => [] as string[])
    if (!files.some((f) => /geyser/i.test(f) && /\.jar$/i.test(f))) continue
    for (const cfg of [join(serverDir, 'plugins', 'Geyser-Spigot', 'config.yml'), join(serverDir, 'config', 'Geyser-Fabric', 'config.yml'), join(serverDir, 'config', 'Geyser-NeoForge', 'config.yml')]) {
      if (!existsSync(cfg)) continue
      const m = /^bedrock:\s*\n(?:[ \t]+.*\n)*?[ \t]+port:\s*(\d+)/m.exec(await readFile(cfg, 'utf8'))
      if (m) return Number(m[1])
    }
    return 19132
  }
  return undefined
}
