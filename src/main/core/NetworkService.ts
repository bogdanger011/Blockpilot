// Applies NetworkHelper to a server: diagnosis, UPnP port mapping (also automatically while running).
import type { ExternalCheck, NetworkReport } from '@shared/types'
import type { ManagedServer } from './ServerProcessManager'
import {
  addFirewallRule,
  checkFromInternet,
  classifyNat,
  defaultGateway,
  discoverGateway,
  firewallRuleExists,
  geyserPort,
  javaBlockRules,
  probeRouter,
  unblockJava,
  upstreamDevice,
  lanIpFor,
  vpnAddresses,
  publicIp,
  upnpAddMapping,
  upnpDeleteMapping,
  upnpExternalIp,
  upnpGetMapping,
  UpnpError,
  type UpnpGateway
} from './NetworkHelper'
import { t } from '@shared/i18n'
import { detectRouterVendor } from '@shared/routers'

function upnpMessage(err: unknown): string {
  if (err instanceof UpnpError) {
    if (err.code === 606) return t("Роутер запретил изменения по UPnP (включён режим «только чтение»)")
    if (err.code === 718) return err.message
    return t("Роутер ответил ошибкой UPnP {0}: {1}", err.code, err.message)
  }
  return (err as Error).message
}

const sameSubnet24 = (a: string, b: string) => a.split('.').slice(0, 3).join('.') === b.split('.').slice(0, 3).join('.')

export interface NetworkDeps {
  route: typeof defaultGateway
  probe: typeof probeRouter
  upstream: typeof upstreamDevice
}

export class NetworkService {
  private gw: { at: number; value: UpnpGateway | null; ignored?: string } | null = null
  /** Mappings this app created: serverId → ports. */
  private mapped = new Map<string, { port: number; bedrock?: number }>()
  private upstreamCache = new Map<string, string | undefined>()
  private deps: NetworkDeps

  constructor(
    private discover: typeof discoverGateway = discoverGateway,
    deps: Partial<NetworkDeps> = {}
  ) {
    this.deps = { route: defaultGateway, probe: probeRouter, upstream: upstreamDevice, ...deps }
  }

  /**
   * The router's UPnP service. Prefers the default gateway; another UPnP device on the same LAN
   * (mesh node, TV box, second router) is ignored — a port opened there never reaches this computer.
   */
  async gateway(force = false, route?: string): Promise<UpnpGateway | null> {
    const ttl = this.gw?.value ? 5 * 60_000 : 60_000
    if (!force && this.gw && Date.now() - this.gw.at < ttl) return this.gw.value
    route ??= await this.deps.route()
    let value = await this.discover({ timeoutMs: 3500, prefer: route })
    let ignored: string | undefined
    if (value && route && value.host !== route && sameSubnet24(value.host, route)) {
      ignored = `${value.friendlyName ?? value.modelName ?? t("устройство")} (${value.host})`
      value = null
    }
    this.gw = { at: Date.now(), value, ignored }
    return value
  }

  private async port(s: ManagedServer): Promise<{ port: number; bindIp: string }> {
    const props = await s.properties()
    return { port: Number(props['server-port'] || 25565), bindIp: props['server-ip'] || '' }
  }

  async diagnose(s: ManagedServer, forceDiscover = false): Promise<NetworkReport> {
    const { port, bindIp } = await this.port(s)
    const routeGw = await this.deps.route()
    const [gw, pub, bedrockPort] = await Promise.all([this.gateway(forceDiscover, routeGw), publicIp(), geyserPort(s.dir)])
    // the default route is the router's address; the UPnP host is only a fallback (no default route found)
    const gatewayIp = routeGw ?? gw?.host
    const lanIp = lanIpFor(gatewayIp)
    const upnp: NetworkReport['upnp'] = { available: !!gw, routerName: gw?.friendlyName, mapped: false, ignored: this.gw?.ignored }
    let vendor = gw ? detectRouterVendor([gw.manufacturer, gw.modelName, gw.friendlyName].filter(Boolean).join(' '), gatewayIp) : undefined
    if (!vendor && gatewayIp) vendor = detectRouterVendor((await this.deps.probe(gatewayIp).catch(() => undefined)) ?? '', gatewayIp)
    const router: NetworkReport['router'] = { vendor, model: [gw?.manufacturer, gw?.modelName].filter(Boolean).join(' ') || gw?.friendlyName }
    if (gw) {
      try {
        upnp.wanIp = await upnpExternalIp(gw)
      } catch (err) {
        upnp.error = upnpMessage(err)
      }
      try {
        const m = await upnpGetMapping(gw, port, 'TCP')
        if (m) {
          if (m.client === lanIp) upnp.mapped = true
          else upnp.mappedElsewhere = m.client
        }
      } catch (err) {
        upnp.error ??= upnpMessage(err)
      }
    }
    const [fw, javaBlocked] = await Promise.all([firewallRuleExists(port), javaBlockRules()])
    const nat = classifyNat(upnp.wanIp, pub)
    let upstreamIp: string | undefined
    if (nat === 'double-nat' && gatewayIp) {
      if (!this.upstreamCache.has(gatewayIp)) this.upstreamCache.set(gatewayIp, await this.deps.upstream(gatewayIp).catch(() => undefined))
      upstreamIp = this.upstreamCache.get(gatewayIp)
    }
    return {
      serverId: s.id,
      running: s.isRunning(),
      port,
      bindIp,
      lanIp,
      vpnAddresses: vpnAddresses(),
      gatewayIp,
      publicIp: pub,
      upnp,
      nat,
      router,
      upstreamIp,
      firewall: fw === null ? 'not-windows' : fw ? 'ok' : 'missing',
      javaBlocked: javaBlocked ?? undefined,
      bedrockPort,
      autoOpen: !!s.config.openPortOnStart
    }
  }

  async openPort(s: ManagedServer): Promise<void> {
    const gw = await this.gateway(true)
    if (!gw) throw new Error(t("Роутер не ответил по UPnP. Включите UPnP в настройках роутера или откройте порт вручную (инструкция ниже)."))
    const { port } = await this.port(s)
    const lanIp = lanIpFor(gw.host)
    const label = `BlockPilot ${s.config.name}`.slice(0, 60)
    try {
      await upnpAddMapping(gw, port, 'TCP', lanIp, label)
      const bedrock = await geyserPort(s.dir)
      if (bedrock) {
        // Geyser: RakNet / NetherNet over UDP, NetherNet "built-in signaling" over TCP on the same port
        await upnpAddMapping(gw, bedrock, 'UDP', lanIp, `${label} Bedrock`.slice(0, 60))
        if (bedrock !== port) await upnpAddMapping(gw, bedrock, 'TCP', lanIp, `${label} Bedrock`.slice(0, 60)).catch(() => undefined)
      }
      const check = await upnpGetMapping(gw, port, 'TCP')
      if (check && check.client !== lanIp) throw new Error(t("Роутер направил порт на другой компьютер ({0})", check.client))
      this.mapped.set(s.id, { port, bedrock })
    } catch (err) {
      throw new Error(upnpMessage(err))
    }
  }

  async closePort(s: ManagedServer): Promise<void> {
    const gw = await this.gateway()
    if (!gw) return
    const known = this.mapped.get(s.id)
    const { port } = await this.port(s)
    const bedrock = known?.bedrock ?? (await geyserPort(s.dir))
    await upnpDeleteMapping(gw, known?.port ?? port, 'TCP').catch(() => undefined)
    if (bedrock) await upnpDeleteMapping(gw, bedrock, 'UDP').catch(() => undefined)
    if (bedrock && bedrock !== (known?.port ?? port)) await upnpDeleteMapping(gw, bedrock, 'TCP').catch(() => undefined)
    this.mapped.delete(s.id)
  }

  /** Hooks for "open the port automatically while the server runs". */
  async onServerStarting(s: ManagedServer): Promise<void> {
    if (!s.config.openPortOnStart) return
    try {
      await this.openPort(s)
      s.systemLine(t("Порт открыт на роутере (UPnP)"))
    } catch (err) {
      s.systemLine(t("Не удалось открыть порт на роутере: {0}", (err as Error).message))
    }
  }

  async onServerStopped(s: ManagedServer): Promise<void> {
    if (!this.mapped.has(s.id)) return
    await this.closePort(s).catch(() => undefined)
  }

  async allowFirewall(s: ManagedServer): Promise<void> {
    const { port } = await this.port(s)
    const bedrock = await geyserPort(s.dir)
    await addFirewallRule(port, ['TCP'])
    if (bedrock) await addFirewallRule(bedrock, bedrock === port ? ['UDP'] : ['UDP', 'TCP'])
  }

  async unblockJava(): Promise<void> {
    if (!(await unblockJava())) throw new Error(t("Запрет для Java остался: снимите его вручную в «Брандмауэр Защитника Windows → Разрешение взаимодействия с приложением»"))
  }

  async checkExternal(s: ManagedServer): Promise<ExternalCheck> {
    const { port } = await this.port(s)
    const ip = await publicIp()
    if (!ip) return { reachable: false, address: `?:${port}`, checkedAt: Date.now(), error: t("Не удалось узнать внешний IP (нет интернета?)") }
    if (s.state.status !== 'online') return { reachable: false, address: `${ip}:${port}`, checkedAt: Date.now(), error: t("Сервер не запущен — проверять нечего") }
    return checkFromInternet(ip, port)
  }

  /** Cleans up our mappings on app exit. */
  async closeAll(servers: ManagedServer[]): Promise<void> {
    await Promise.all(servers.filter((s) => this.mapped.has(s.id)).map((s) => this.closePort(s).catch(() => undefined)))
  }
}
