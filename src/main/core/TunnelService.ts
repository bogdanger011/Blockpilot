// One-click tunnel for players behind CGNAT, via playit.gg (free):
//  1. claim: a random code → the user approves it on playit.gg in the browser → we receive the agent secret;
//  2. the official playit agent (downloaded from its GitHub releases) runs with that secret;
//  3. a "minecraft-java" tunnel to the server port is created through the playit API (and "minecraft-bedrock"
//     for Geyser), and its public address is shown to friends.
// Protocol taken from the open-source agent (github.com/playit-cloud/playit-agent, api_client + playit-cli).
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import type { TunnelStatus } from '@shared/types'
import { downloadFile } from './http'
import { env } from './env'
import { t } from '@shared/i18n'

const RELEASE = 'https://github.com/playit-cloud/playit-agent/releases/latest/download/'

export function agentAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  if (platform === 'win32') return arch === 'x64' ? 'playit-windows-x86_64-signed.exe' : null
  if (platform === 'linux') return arch === 'x64' ? 'playit-linux-amd64' : arch === 'arm64' ? 'playit-linux-aarch64' : null
  return null // macOS: no prebuilt agent — use the playit.gg app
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
  spawnAgent?: (bin: string, args: string[]) => ChildProcess | null
  /** Tests skip the agent download. */
  agentBinary?: () => Promise<string>
  pollMs?: number
  openUrl?: (url: string) => void
}

/** Public address of a tunnel: custom domain, else the playit domain (Java tunnels use SRV, so no port is needed). */
export function tunnelAddress(tn: PlayitTunnel): string {
  const host = tn.custom_domain || tn.assigned_domain
  if (tn.tunnel_type === 'minecraft-java') return host
  return `${host}:${tn.port.from}`
}

export class TunnelService extends EventEmitter {
  private proc: ChildProcess | null = null
  private status: TunnelStatus = { state: 'off', addresses: [], lines: [] }
  private cancelClaim = false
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

  /** Step 1: link this computer to a playit.gg account (the user approves in the browser). */
  private async claim(): Promise<string> {
    const code = randomBytes(5).toString('hex')
    const claimUrl = `https://playit.gg/claim/${code}`
    this.set({ state: 'claiming', claimUrl, error: undefined })
    this.opts.openUrl?.(claimUrl)
    this.cancelClaim = false
    const deadline = Date.now() + 15 * 60_000
    for (;;) {
      if (this.cancelClaim) throw new Error(t("Привязка отменена"))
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
    const bin = join(this.toolsDir, process.platform === 'win32' ? 'playit.exe' : 'playit')
    if (!existsSync(bin) || (await stat(bin)).size < 1_000_000) {
      this.set({ state: 'downloading' })
      await downloadFile(RELEASE + asset, bin)
      if ((await stat(bin)).size < 1_000_000) throw new Error(t("Скачанный агент playit повреждён"))
      if (process.platform !== 'win32') await chmod(bin, 0o755)
    }
    return bin
  }

  private async runAgent(secret: string): Promise<void> {
    if (this.proc) return
    const bin = await this.binary()
    await mkdir(this.toolsDir, { recursive: true })
    const secretFile = join(this.toolsDir, 'playit-secret.toml')
    await writeFile(secretFile, `secret_key = "${secret}"\n`, { encoding: 'utf8', mode: 0o600 })
    const args = ['--secret-path', secretFile, '-l', join(this.toolsDir, 'playit.log')]
    const proc = this.opts.spawnAgent ? this.opts.spawnAgent(bin, args) : spawn(bin, args, { cwd: this.toolsDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    if (!proc) return
    this.proc = proc
    for (const s of [proc.stdout, proc.stderr]) {
      let rest = ''
      s?.on('data', (d: Buffer) => {
        const parts = (rest + d.toString('utf8')).split(/\r?\n|\r/)
        rest = parts.pop() ?? ''
        parts.forEach((p) => this.line(p))
      })
    }
    proc.on('error', (e) => this.set({ state: 'error', error: e.message }))
    proc.on('exit', (code) => {
      this.proc = null
      if (this.status.state !== 'off') this.set({ state: 'error', error: t("Агент playit завершился (код {0})", code ?? '?') })
    })
  }

  /** Makes sure a tunnel of `type` to `localPort` exists; returns the run data with it. */
  private async ensureTunnel(secret: string, type: 'minecraft-java' | 'minecraft-bedrock', localPort: number): Promise<RunData> {
    const find = (rd: RunData) => rd.tunnels.find((x) => x.tunnel_type === type && x.local_port === localPort && !x.disabled)
    let rd = await this.rundata(secret)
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
    if (this.status.state === 'claiming' || this.status.state === 'starting') return this.get()
    try {
      let secret = this.secrets.get('playit')
      if (!secret) {
        secret = await this.claim()
        await this.secrets.set('playit', secret)
      }
      this.set({ state: 'starting', claimUrl: undefined, error: undefined })
      await this.runAgent(secret)
      let rd = await this.ensureTunnel(secret, 'minecraft-java', javaPort)
      if (bedrockPort) rd = await this.ensureTunnel(secret, 'minecraft-bedrock', bedrockPort).catch(() => rd)
      const mine = rd.tunnels.filter((x) => (x.tunnel_type === 'minecraft-java' && x.local_port === javaPort) || (bedrockPort && x.tunnel_type === 'minecraft-bedrock' && x.local_port === bedrockPort))
      this.set({
        state: 'running',
        addresses: mine.map(tunnelAddress),
        bedrockAddress: mine.find((x) => x.tunnel_type === 'minecraft-bedrock') ? tunnelAddress(mine.find((x) => x.tunnel_type === 'minecraft-bedrock')!) : undefined,
        accountStatus: rd.account_status
      })
    } catch (e) {
      this.set({ state: 'error', error: (e as Error).message, claimUrl: undefined })
    }
    return this.get()
  }

  stop(): TunnelStatus {
    this.cancelClaim = true
    const p = this.proc
    this.set({ state: 'off', claimUrl: undefined })
    if (p) {
      this.proc = null
      p.kill()
    }
    return this.get()
  }

  /** Forget the link (the agent stays in the playit.gg account until deleted there). */
  async unlink(): Promise<TunnelStatus> {
    this.stop()
    await this.secrets.set('playit', undefined)
    this.set({ addresses: [], bedrockAddress: undefined, accountStatus: undefined })
    return this.get()
  }
}
