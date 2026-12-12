// BlockPilot 24/7: the same core without a window, controlled from a browser.
// For a VPS or an old laptop without a screen: `node blockpilot-server.cjs` (Node 20+; Java is installed by BlockPilot).
//   --port 8080            web panel port
//   --host 127.0.0.1       listen address (default: this machine only — open it through an SSH tunnel or a proxy)
//   --data <dir>           settings, backups, logs (default ~/.blockpilot or $BLOCKPILOT_DATA)
//   --servers <dir>        where new servers are created (default ~/BlockPilot Servers)
//   --tls-cert/--tls-key   HTTPS with your certificate
//   --trust-proxy          behind Caddy/nginx on this machine (uses X-Forwarded-For/Proto from 127.0.0.1 only)
//   --allow-http           listen on a network address without HTTPS (a home LAN; never the open internet)
//   --reset-password       prints a new random password and exits
//   --set-password         asks for a new password and exits
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { CraftCore } from '../main/CraftCore'
import { buildApi } from '../main/ipc'
import { applyLanguage } from '../main/lang'
import { configureEnv } from '../main/core/env'
import { Logger } from '../main/core/Logger'
import { CloudClient } from '../main/core/CloudClient'
import type { CraftEvents, ServerRuntimeState, UpdateStatus } from '@shared/types'
import { getLanguage } from '@shared/i18n'
import { installFatalHandlers } from '../main/fatal'
import { Auth, generatePassword } from './auth'
import { WebHost, isLoopback, startWebServer } from './webServer'
import { AuditLog } from './audit'
import { accessApi } from './accessApi'
import { withValidation } from '../main/validate'

declare const __BP_VERSION__: string
const VERSION = typeof __BP_VERSION__ === 'string' ? __BP_VERSION__ : '0.0.0-dev'

export interface Args {
  port: number
  host: string
  data: string
  servers?: string
  tlsCert?: string
  tlsKey?: string
  trustProxy: boolean
  allowHttp: boolean
  resetPassword: boolean
  setPassword: boolean
  help: boolean
}

export function parseArgs(argv: string[], envVars: NodeJS.ProcessEnv = process.env): Args {
  const a: Args = {
    port: Number(envVars.BLOCKPILOT_PORT) || 8080,
    host: envVars.BLOCKPILOT_HOST || '127.0.0.1',
    data: envVars.BLOCKPILOT_DATA || join(homedir(), '.blockpilot'),
    servers: envVars.BLOCKPILOT_SERVERS,
    trustProxy: false,
    allowHttp: envVars.BLOCKPILOT_ALLOW_HTTP === '1',
    resetPassword: false,
    setPassword: false,
    help: false
  }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => {
      const x = argv[++i]
      if (x === undefined) throw new Error(`${k} needs a value`)
      return x
    }
    if (k === '--port') a.port = Number(v())
    else if (k === '--host') a.host = v()
    else if (k === '--data') a.data = resolve(v())
    else if (k === '--servers') a.servers = resolve(v())
    else if (k === '--tls-cert') a.tlsCert = resolve(v())
    else if (k === '--tls-key') a.tlsKey = resolve(v())
    else if (k === '--trust-proxy') a.trustProxy = true
    else if (k === '--allow-http') a.allowHttp = true
    else if (k === '--reset-password') a.resetPassword = true
    else if (k === '--set-password') a.setPassword = true
    else if (k === '--help' || k === '-h') a.help = true
    else throw new Error(`Unknown option ${k}`)
  }
  if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65535) throw new Error('Bad --port')
  if (!!a.tlsCert !== !!a.tlsKey) throw new Error('--tls-cert and --tls-key go together')
  return a
}

/**
 * The admin panel controls servers and files: on a network address it needs HTTPS. Plain HTTP is only for
 * this machine (SSH tunnel, a reverse proxy here) — or a home LAN when the owner says so with --allow-http.
 */
export function listenProblem(a: Pick<Args, 'host' | 'tlsCert' | 'allowHttp'>): string | null {
  if (a.tlsCert || a.allowHttp || isLoopback(a.host)) return null
  return (
    `Refusing to serve the admin panel over plain HTTP on ${a.host}: passwords and sessions would travel unencrypted.\n` +
    `  • SSH tunnel (no domain needed): keep the default --host 127.0.0.1, then on your computer run\n` +
    `      ssh -L 8080:127.0.0.1:8080 user@this-server   and open http://localhost:8080\n` +
    `  • HTTPS: --tls-cert cert.pem --tls-key key.pem, or Caddy/nginx on this machine with --trust-proxy\n` +
    `  • Home network only: add --allow-http (or BLOCKPILOT_ALLOW_HTTP=1)`
  )
}

/** Secrets at rest without an OS keychain: AES-256-GCM with a key file readable only by this user. */
function fileProtect(dataDir: string) {
  const keyFile = join(dataDir, '.secret-key')
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('base64'), { mode: 0o600 })
  const key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'base64')
  return {
    available: () => key.length === 32,
    encrypt: (s: string) => {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const enc = Buffer.concat([c.update(s, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')
    },
    decrypt: (s: string) => {
      const b = Buffer.from(s, 'base64')
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
      d.setAuthTag(b.subarray(12, 28))
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
    }
  }
}

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (hidden) (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => process.stdout.write(s.includes(question) ? s : '')
    rl.question(question, (a) => {
      rl.close()
      if (hidden) process.stdout.write('\n')
      res(a)
    })
  })
}

function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i!.address)
}

const HELP = `BlockPilot ${VERSION} — 24/7 mode (web panel)

  node blockpilot-server.cjs [options]

  --port 8080          web panel port
  --host 127.0.0.1     listen address (default: this machine only; SSH tunnel or a proxy)
  --data <dir>         data folder (default ~/.blockpilot)
  --servers <dir>      folder for new servers (default ~/BlockPilot Servers)
  --tls-cert <file>    HTTPS certificate (with --tls-key)
  --tls-key <file>
  --trust-proxy        running behind Caddy/nginx on this machine
  --allow-http         plain HTTP on a network address (home LAN only)
  --reset-password     print a new random password and exit
  --set-password       type a new password and exit
`

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv)
  if (args.help) return void console.log(HELP)
  const problem = args.resetPassword || args.setPassword ? null : listenProblem(args)
  if (problem) throw new Error(problem)
  mkdirSync(args.data, { recursive: true, mode: 0o700 })
  const auth = new Auth(join(args.data, 'web-auth.json'))
  if (auth.migrated)
    console.log(`Accounts: the panel password became the owner account «${auth.migrated.owner}» (sign in with the same password; the name may be left empty). Backup of the old file: ${auth.migrated.backup}`)

  if (args.resetPassword || args.setPassword) {
    const pw = args.setPassword ? await ask('New password (10+ characters): ', true) : generatePassword()
    auth.setPassword(pw)
    console.log(args.setPassword ? 'Password changed. All browsers were signed out.' : `New password: ${pw}\nAll browsers were signed out.`)
    return
  }
  let firstPassword: string | null = null
  if (!auth.hasPassword) {
    firstPassword = generatePassword()
    auth.setPassword(firstPassword)
  }

  const logger = new Logger(join(args.data, 'logs'))
  let core: CraftCore | null = null
  let server: import('node:http').Server | null = null
  let shuttingDown = false
  // one shutdown for signals and fatal errors: servers stop (worlds saved), then the process exits;
  // an uncaught exception exits with code 1 so systemd restarts the service (Restart=on-failure)
  const guard = installFatalHandlers({
    log: {
      error: (m, e) => {
        logger.error(m, e)
        console.error(m, e instanceof Error ? e.message : (e ?? ''))
      }
    },
    shutdown: async () => {
      shuttingDown = true
      server?.close()
      await core?.shutdown()
    },
    timeoutMs: () => ((core?.settings.get().stopTimeoutSec ?? 90) + 30) * 1000,
    exit: (code) => process.exit(code)
  })
  configureEnv({ userAgent: `BlockPilot/${VERSION} (Minecraft server panel, 24/7 mode)` })

  const host = new WebHost(VERSION, args.data, () => (core ? [core.backupRoot(), ...core.processes.all().map((s) => s.dir)] : []))
  const send = <E extends keyof CraftEvents>(event: E, payload: CraftEvents[E]) => host.send(event, payload)
  const protect = fileProtect(args.data)
  const cloud = new CloudClient({
    url: import.meta.env.MAIN_VITE_CLOUD_URL ?? '',
    serverPublicKey: import.meta.env.MAIN_VITE_CLOUD_PUBLIC_KEY ?? '',
    file: join(args.data, 'identity.json'),
    appVersion: VERSION,
    os: process.platform,
    arch: process.arch,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    protect
  })
  cloud.on('status', (st) => send('cloud', st))
  core = new CraftCore({
    dataDir: args.data,
    emit: send,
    serversDir: args.servers ?? join(homedir(), 'BlockPilot Servers'),
    logger,
    license: () => cloud.status(),
    openUrl: (url) => void host.openExternal(url),
    protect
  })
  const c = core
  applyLanguage(c.settings.get().language)
  cloud.startAuto(() => c.processes.all().length)
  const updater = { status: { state: 'dev', currentVersion: VERSION } as UpdateStatus, check: async () => updater.status }
  const api = buildApi(c, host, { logger, updater, installUpdate: async () => undefined, cloud, botUsername: import.meta.env.MAIN_VITE_TELEGRAM_BOT ?? '' })
  // users, invitations, sessions and the journal of the web panel (one Headless, several people)
  const audit = new AuditLog(join(args.data, 'web-audit.jsonl'))
  api.access = withValidation({ access: accessApi(auth, audit) } as unknown as typeof api).access

  // ---- keep servers running across reboots: remember which ones the owner left running
  const runFile = join(args.data, 'web-running.json')
  const running = new Set<string>(existsSync(runFile) ? (JSON.parse(readFileSync(runFile, 'utf8')) as string[]) : [])
  const saveRunning = () => writeFileSync(runFile, JSON.stringify([...running]))
  c.bus.on('server:state', (st: ServerRuntimeState) => {
    if (shuttingDown) return
    const before = running.has(st.id)
    if (st.status === 'online' || st.sleeping) running.add(st.id)
    else if (st.status === 'offline' && !c.sleep.isSleepStop(st.id) && !st.sleeping) running.delete(st.id)
    if (before !== running.has(st.id)) saveRunning()
  })

  server = await startWebServer({
    port: args.port,
    host: args.host,
    tls: args.tlsCert && args.tlsKey ? { cert: args.tlsCert, key: args.tlsKey } : undefined,
    trustProxy: args.trustProxy,
    staticDir: resolve(dirname(process.argv[1] ?? '.'), 'renderer'),
    auth,
    api,
    host_: host,
    lang: getLanguage,
    closing: () => guard.stopping,
    audit
  })
  setInterval(() => void host.cleanup(), 3600_000).unref()
  void host.cleanup()

  const proto = args.tlsCert ? 'https' : 'http'
  const addrs = args.host === '0.0.0.0' ? ['localhost', ...lanAddresses()] : [args.host]
  console.log(`\nBlockPilot ${VERSION} — 24/7 mode`)
  console.log(`Data: ${args.data}`)
  console.log('Web panel:')
  for (const a of addrs) console.log(`  ${proto}://${a}:${args.port}`)
  if (firstPassword) {
    console.log(`\n  Password: ${firstPassword}`)
    console.log('  (shown once — change it with --set-password, a new one: --reset-password)\n')
  }
  if (!args.tlsCert && !isLoopback(args.host)) console.log('Warning: plain HTTP on a network address (--allow-http). Use it only at home or over a VPN.\n')
  else if (isLoopback(args.host)) console.log(`Only this machine can open the panel. From your computer: ssh -L ${args.port}:127.0.0.1:${args.port} user@this-server\n`)
  logger.info(`BlockPilot ${VERSION} 24/7 mode on ${proto}://${args.host}:${args.port}`)

  // start what was running before the restart
  for (const id of running) {
    if (!c.processes.all().some((s) => s.id === id)) continue
    c.startServer(id, { skipModCheck: true }).catch((e) => logger.warn(`Autostart ${id} failed: ${(e as Error).message}`))
  }

  const stop = (sig: string) => {
    if (guard.stopping) {
      // a second Ctrl+C: the owner does not want to wait
      console.log(`\n${sig} again: exiting without waiting for the servers`)
      process.exit(130)
    }
    console.log(`\n${sig}: stopping servers (worlds are saved)…`)
    void guard.stop(sig)
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))
}

if (!process.env.VITEST) main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
