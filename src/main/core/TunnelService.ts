// One-click tunnel for players behind CGNAT, via playit.gg (free):
//  1. claim: a random code → the user approves it on playit.gg in the browser → we receive the agent secret;
//  2. the official playit agent (playitd, a pinned release checked by SHA-256) runs with that secret;
//  3. a "minecraft-java" tunnel to the server port is created through the playit API (and "minecraft-bedrock"
//     for Geyser), and its public address is shown to friends while the agent is connected.
// Protocol taken from the open-source agent (github.com/playit-cloud/playit-agent, api_client + playitd).
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import type { TunnelStatus } from '@shared/types'
import { downloadFile } from './http'
import { env } from './env'
import { t } from '@shared/i18n'

/**
 * The agent release this code was written against. Never "latest": playit 1.0 renamed its files and options, and
 * the app kept downloading a program that refused to start. Raise it together with the checksums below.
 */
const AGENT_VERSION = '2.1.1'
const RELEASE = `https://github.com/playit-cloud/playit-agent/releases/download/v${AGENT_VERSION}/`

/** The background agent (playitd): on Windows "playit-…" is the console client, on Linux it is playitd itself. */
export function agentAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): { file: string; sha256: string } | null {
  if (platform === 'win32' && arch === 'x64') return { file: 'playitd-windows-x86_64-signed.exe', sha256: '7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636' }
  if (platform === 'linux' && arch === 'x64') return { file: 'playit-linux-amd64', sha256: 'b7ec3d5894257881b47b0955f67c5e23961338c934e5fdbbabfe44ad9330eb09' }
  if (platform === 'linux' && arch === 'arm64') return { file: 'playit-linux-aarch64', sha256: '99e3ad83e8c84976be530cd16f08edf952319cb4f3a3e84d2a2117e689c6373f' }
  return null // macOS: no single-file agent — use the playit.gg app
}

/** What a log line of the agent says about its connection to playit.gg (undefined = nothing). */
export function agentLink(line: string): 'connected' | 'limit' | 'network' | undefined {
  if (/playit connected; tunnels loaded/i.test(line)) return 'connected'
  if (/over the agent limit|AgentDisabledOverLimit/i.test(line)) return 'limit'
  if (/failed to start playit agent|playit agent stopped unexpectedly/i.test(line)) return 'network'
  return undefined
}

const RE_CLAIM = /https:\/\/playit\.gg\/claim\/[A-Za-z0-9_-]+/
const RE_ADDR = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:joinmc\.link|ply\.gg|playit\.gg|at\.ply\.gg))(?::(\d{2,5}))?\b/i

/** Pulls the claim link and public addresses out of agent output lines (shown in "Agent output"). */
export function parseAgentLine(line: string): { claimUrl?: string; address?: string } {
  const out: { claimUrl?: string; address?: string } = {}
  const claim = RE_CLAIM.exec(line)
  if (claim) out.claimUrl = claim[0]
  const addr = RE_ADDR.exec(line.replace(RE_CLAIM, ''))
  if (addr && !/^(www|api|docs)\./i.test(addr[1]) && addr[1].toLowerCase() !== 'playit.gg') out.address = addr[2] ? `${addr[1]}:${addr[2]}` : addr[1]
  return out
}

export interface TunnelSecrets {
  get(name: string): string | undefined
  set(name: string, value: string | undefined): Promise<void>
}

interface PlayitTunnel {
  id: string
  name?: string | null
  proto: 'tcp' | 'udp'
  local_port: number
  tunnel_type?: string | null
  assigned_domain: string
  custom_domain?: string | null
  port: { from: number; to: number }
  disabled?: unknown
}
interface RunData {
  agent_id: string
  account_status: string
  tunnels: PlayitTunnel[]
  pending: { id: string; tunnel_type?: string | null }[]
}

export interface TunnelOptions {
  api?: string
  /** Tests replace the agent process. */
  spawnAgent?: (bin: string, args: string[]) => ChildProcess
  /** Tests skip the agent download. */
  agentBinary?: () => Promise<string>
  pollMs?: number
  openUrl?: (url: string) => void
  /** Does a Minecraft server answer at this public address? (the last check before "it works") */
  probe?: (address: string) => Promise<boolean>
}

/** Thrown inside a start that was stopped or replaced: nothing to report. */
class Cancelled extends Error {}

/** How long the agent may take to reach playit.gg, and how long a full account waits for a free place. */
const CONNECT_MS = 90_000
const LIMIT_MS = 30 * 60_000

/** Public address of a tunnel: custom domain, else the playit domain (Java tunnels use SRV, so no port is needed). */
export function tunnelAddress(tn: PlayitTunnel): string {
  const host = tn.custom_domain || tn.assigned_domain
  if (tn.tunnel_type === 'minecraft-java') return host
  return `${host}:${tn.port.from}`
}

export class TunnelService extends EventEmitter {
  private proc: ChildProcess | null = null
  private status: TunnelStatus = { state: 'off', addresses: [], lines: [] }
  /** Raised by every start and stop: work started under an older number is dropped. */
  private run = 0
  /** Raised by every check of the public address: an older one stops. */
  private checking = 0
  /** The agent's connection to playit.gg, as its log tells it. */
  private link: 'none' | 'connected' | 'limit' | 'network' = 'none'
  /** The tunnel is set up: its addresses are shown whenever the agent is connected. */
  private ready: Pick<TunnelStatus, 'addresses' | 'bedrockAddress' | 'accountStatus'> | null = null
  private readonly api: string
  private readonly pollMs: number

  constructor(
    private readonly toolsDir: string,
    private readonly secrets: TunnelSecrets,
    private readonly opts: TunnelOptions = {}
  ) {
    super()
    this.api = opts.api ?? 'https://api.playit.gg'
    this.pollMs = opts.pollMs ?? 1500
  }

  get(): TunnelStatus {
    return { ...this.status, linked: !!this.secrets.get('playit') }
  }

  private set(patch: Partial<TunnelStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit('status', this.get())
  }

  private line(text: string): void {
    const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim()
    if (clean) this.set({ lines: [...this.status.lines, clean].slice(-60) })
  }

  /** playit API: POST JSON, answers {"status":"success"|"fail"|"error","data":…}. */
  private async call<T>(path: string, body: object, secret?: string): Promise<{ ok: true; data: T } | { ok: false; fail: string }> {
    const res = await env.fetch(`${this.api}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Agent-Key ${secret}` } : {}) },
      body: JSON.stringify(body)
    })
    if (res.status === 429) return { ok: false, fail: 'TooManyRequests' }
    const json = (await res.json().catch(() => ({}))) as { status?: string; data?: unknown }
    if (json.status === 'success') return { ok: true, data: json.data as T }
    const fail = typeof json.data === 'string' ? json.data : JSON.stringify(json.data ?? `HTTP ${res.status}`)
    return { ok: false, fail }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms))
  }

  private alive(run: number): void {
    if (run !== this.run) throw new Cancelled()
  }

  /** Step 1: link this computer to a playit.gg account (the user approves in the browser). */
  private async claim(run: number): Promise<string> {
    const code = randomBytes(5).toString('hex')
    const claimUrl = `https://playit.gg/claim/${code}`
    this.set({ state: 'claiming', claimUrl, error: undefined })
    this.opts.openUrl?.(claimUrl)
    const deadline = Date.now() + 15 * 60_000
    for (;;) {
      this.alive(run)
      if (Date.now() > deadline) throw new Error(t("Ссылка привязки устарела — запустите туннель ещё раз"))
      const r = await this.call<string>('/claim/setup', { code, agent_type: 'self-managed', version: 'BlockPilot' }).catch(() => null)
      if (r?.ok && r.data === 'UserAccepted') break
      if (r?.ok && r.data === 'UserRejected') throw new Error(t("Привязку отклонили на сайте playit.gg"))
      if (r && !r.ok && /InvalidCode|CodeExpired/.test(r.fail)) throw new Error(t("Ссылка привязки устарела — запустите туннель ещё раз"))
      await this.sleep(this.pollMs)
    }
    for (let i = 0; i < 30; i++) {
      const r = await this.call<{ secret_key: string }>('/claim/exchange', { code })
      if (r.ok && /^[0-9a-f]{32,128}$/i.test(r.data.secret_key)) return r.data.secret_key
      if (!r.ok && /UserRejected|CodeExpired|CodeNotFound/.test(r.fail)) throw new Error(t("Привязку отклонили на сайте playit.gg"))
      await this.sleep(this.pollMs)
    }
    throw new Error(t("playit.gg не выдал ключ агента — попробуйте ещё раз"))
  }

  private async binary(): Promise<string> {
    if (this.opts.agentBinary) return this.opts.agentBinary()
    const asset = agentAsset()
    if (!asset) throw new Error(t("Для этой системы нет готового агента playit — установите приложение с playit.gg"))
    await mkdir(this.toolsDir, { recursive: true })
    // the version is in the name: an update of BlockPilot brings its own agent instead of running the old one
    const name = `playitd-${AGENT_VERSION}${process.platform === 'win32' ? '.exe' : ''}`
    const bin = join(this.toolsDir, name)
    if (!existsSync(bin) || (await stat(bin)).size < 1_000_000) {
      this.set({ state: 'downloading' })
      await downloadFile(RELEASE + asset.file, bin, { hash: { algorithm: 'sha256', expected: asset.sha256 } })
      if (process.platform !== 'win32') await chmod(bin, 0o755)
      // agents of older BlockPilot versions
      for (const f of await readdir(this.toolsDir)) if (f !== name && /^(playit(\.exe)?|playitd-[\d.]+(\.exe)?)$/.test(f)) await rm(join(this.toolsDir, f), { force: true }).catch(() => undefined)
    }
    return bin
  }

  private async runAgent(secret: string, run: number): Promise<void> {
    if (this.proc) return
    const bin = await this.binary()
    this.alive(run)
    this.set({ state: 'starting' })
    await mkdir(this.toolsDir, { recursive: true })
    const secretFile = join(this.toolsDir, 'playit-secret.toml')
    await writeFile(secretFile, `secret_key = "${secret}"\n`, { encoding: 'utf8', mode: 0o600 })
    this.alive(run)
    // --ipc stdio: the agent ends when our end of the pipe closes, so it never outlives BlockPilot (even after a crash)
    const args = ['--ipc', 'stdio', '--secret-path', secretFile]
    const proc = this.opts.spawnAgent ? this.opts.spawnAgent(bin, args) : spawn(bin, args, { cwd: this.toolsDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.link = 'none'
    // stdout carries the agent's own protocol: read and dropped, or the pipe would fill up
    proc.stdout?.on('data', () => undefined)
    proc.stdin?.on('error', () => undefined)
    let rest = ''
    proc.stderr?.on('data', (d: Buffer) => {
      if (this.proc !== proc) return
      const parts = (rest + d.toString('utf8')).split(/\r?\n|\r/)
      rest = parts.pop() ?? ''
      for (const p of parts) {
        this.line(p)
        const link = agentLink(p)
        if (link) this.setLink(link)
      }
    })
    // an agent that was already replaced or stopped has nothing to say about the current one
    const gone = (error: string) => {
      if (this.proc !== proc) return
      this.proc = null
      this.link = 'none'
      this.ready = null
      this.run++
      this.set({ state: 'error', error, problem: undefined, check: undefined, addresses: [], bedrockAddress: undefined })
    }
    proc.on('error', (e) => gone(t("Агент playit не запустился: {0}. Если стоит антивирус, проверьте, не удалил ли он файл playitd.", e.message)))
    proc.on('exit', (code) => gone(t("Агент playit завершился (код {0})", code ?? '?')))
  }

  private setLink(link: 'connected' | 'limit' | 'network'): void {
    if (this.link === link) return
    this.link = link
    if (!this.ready) this.set({ problem: link === 'connected' ? undefined : link })
    else if (link === 'connected') this.set({ state: 'running', problem: undefined, ...this.ready })
    // the connection dropped: the agent comes back by itself, but until then the address leads nowhere
    else this.set({ state: 'starting', problem: link, check: undefined, addresses: [], bedrockAddress: undefined })
    if (link === 'connected' && this.ready) this.emit('running')
  }

  /** The tunnel only works while the agent is connected to playit.gg: wait for that, not just for the process. */
  private async connected(run: number): Promise<void> {
    let t0 = Date.now()
    let last = this.link
    while (this.link !== 'connected') {
      this.alive(run)
      if (this.link !== last) {
        last = this.link
        t0 = Date.now()
      }
      const waited = Date.now() - t0
      if (this.link === 'limit' ? waited > LIMIT_MS : waited > CONNECT_MS) {
        this.kill()
        throw new Error(this.link === 'limit' ? t("В аккаунте playit.gg нет места для этого компьютера") : t("Не удалось соединиться с playit.gg. Проверьте интернет, VPN и антивирус и включите туннель ещё раз."))
      }
      await this.sleep(Math.min(this.pollMs, 300))
    }
  }

  /** Makes sure a tunnel of `type` to `localPort` exists; returns the run data with it. */
  private async ensureTunnel(secret: string, type: 'minecraft-java' | 'minecraft-bedrock', localPort: number, run: number): Promise<RunData> {
    const find = (rd: RunData) => rd.tunnels.find((x) => x.tunnel_type === type && x.local_port === localPort && !x.disabled)
    let rd = await this.rundata(secret)
    this.alive(run)
    if (find(rd)) return rd
    if (!rd.pending.some((p) => p.tunnel_type === type)) {
      const created = await this.call<string>(
        '/tunnels/create',
        {
          name: type === 'minecraft-java' ? 'BlockPilot Java' : 'BlockPilot Bedrock',
          tunnel_type: type,
          port_type: type === 'minecraft-java' ? 'tcp' : 'udp',
          port_count: 1,
          origin: { type: 'agent', data: { agent_id: rd.agent_id, local_ip: '127.0.0.1', local_port: localPort } },
          enabled: true,
          alloc: null,
          firewall_id: null,
          proxy_protocol: null
        },
        secret
      )
      if (!created.ok) {
        if (/RequiresVerifiedAccount/.test(created.fail)) throw new Error(t("playit.gg просит подтвердить почту аккаунта — подтвердите и запустите туннель снова"))
        throw new Error(t("playit.gg не создал туннель: {0}", created.fail))
      }
    }
    for (let i = 0; i < 40; i++) {
      await this.sleep(this.pollMs)
      this.alive(run)
      rd = await this.rundata(secret)
      if (find(rd)) return rd
    }
    throw new Error(t("Туннель создаётся дольше обычного — проверьте его на playit.gg"))
  }

  private async rundata(secret: string): Promise<RunData> {
    const r = await this.call<RunData>('/agents/rundata', {}, secret)
    if (!r.ok) {
      // real answer: {"status":"error","data":{"type":"auth","message":"InvalidAgentKey"}}
      if (/InvalidAgentKey|"type":"auth"|Unauthorized|AgentNotFound/i.test(r.fail)) {
        await this.secrets.set('playit', undefined) // the agent was deleted on the website: link again next time
        throw new Error(t("Агент удалён на playit.gg — нажмите «Запустить туннель», чтобы привязать заново"))
      }
      throw new Error(t("playit.gg ответил ошибкой: {0}", r.fail))
    }
    return r.data
  }

  /** Full flow: link (first time) → agent → tunnels for the Java port (and the Bedrock port if Geyser is installed). */
  async start(javaPort: number, bedrockPort?: number): Promise<TunnelStatus> {
    if (this.status.state === 'claiming' || this.status.state === 'downloading' || this.status.state === 'starting') return this.get()
    const run = ++this.run
    this.ready = null
    this.set({ state: 'starting', port: javaPort, error: undefined, problem: undefined, check: undefined, addresses: [], bedrockAddress: undefined })
    try {
      let secret = this.secrets.get('playit')
      if (!secret) {
        secret = await this.claim(run)
        // kept even if the user pressed "cancel" meanwhile: the account already counts this computer
        await this.secrets.set('playit', secret)
        this.alive(run)
      }
      this.set({ state: 'starting', claimUrl: undefined })
      // a link deleted on the website is found out before anything is downloaded or started
      await this.rundata(secret)
      this.alive(run)
      await this.runAgent(secret, run)
      await this.connected(run)
      let rd = await this.ensureTunnel(secret, 'minecraft-java', javaPort, run)
      if (bedrockPort)
        rd = await this.ensureTunnel(secret, 'minecraft-bedrock', bedrockPort, run).catch((e) => {
          if (e instanceof Cancelled) throw e
          return rd
        })
      this.alive(run)
      const mine = rd.tunnels.filter((x) => (x.tunnel_type === 'minecraft-java' && x.local_port === javaPort) || (bedrockPort && x.tunnel_type === 'minecraft-bedrock' && x.local_port === bedrockPort))
      const bedrock = mine.find((x) => x.tunnel_type === 'minecraft-bedrock')
      this.ready = { addresses: mine.map(tunnelAddress), bedrockAddress: bedrock && tunnelAddress(bedrock), accountStatus: rd.account_status }
      // the connection may have dropped while the tunnel was being made: the address waits for it to come back
      if (this.link === 'connected') {
        this.set({ state: 'running', problem: undefined, ...this.ready })
        this.emit('running')
      }
    } catch (e) {
      if (run === this.run && !(e instanceof Cancelled)) {
        this.kill()
        this.set({ state: 'error', error: (e as Error).message, claimUrl: undefined, problem: undefined })
      }
    }
    return this.get()
  }

  /**
   * The last check: does the server answer at its public address? A new address needs a little while to spread
   * through DNS, so several tries, and after "no answer" a try a minute (`later`) in the background.
   * `online` tells whether the server runs at all.
   */
  async verify(online: () => boolean, tries = 8, later = 20): Promise<void> {
    const probe = this.opts.probe
    const run = this.run
    const mine = ++this.checking
    const address = this.status.addresses.find((a) => a !== this.status.bedrockAddress)
    if (!probe || !address || this.status.state !== 'running') return
    const current = () => run === this.run && mine === this.checking && this.status.state === 'running'
    if (!online()) return this.set({ check: 'server-off' })
    this.set({ check: 'checking' })
    for (let i = 0; i < tries + later; i++) {
      if (i === tries) this.set({ check: 'no-answer' })
      if (i) await this.sleep(this.pollMs * (i < tries ? 3 : 40))
      if (!current()) return
      if (!online()) return this.set({ check: 'server-off' })
      const ok = await probe(address).catch(() => false)
      if (!current()) return
      if (ok) return this.set({ check: 'ok' })
    }
    if (!later) this.set({ check: 'no-answer' })
  }

  private kill(): void {
    const p = this.proc
    this.proc = null
    this.link = 'none'
    this.ready = null
    if (!p) return
    p.stdin?.end()
    p.kill()
  }

  stop(): TunnelStatus {
    this.run++
    this.kill()
    this.set({ state: 'off', claimUrl: undefined, error: undefined, problem: undefined, check: undefined, addresses: [], bedrockAddress: undefined })
    return this.get()
  }

  /** Forget the link (the agent stays in the playit.gg account until deleted there). */
  async unlink(): Promise<TunnelStatus> {
    this.stop()
    await this.secrets.set('playit', undefined)
    this.set({ accountStatus: undefined })
    return this.get()
  }
}
