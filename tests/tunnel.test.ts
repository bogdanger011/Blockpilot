import { afterAll, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { agentAsset, agentLink, parseAgentLine, TunnelService, tunnelAddress } from '../src/main/core/TunnelService'
import { configureEnv, env } from '../src/main/core/env'

describe('playit tunnel helpers', () => {
  it('picks the right agent build', () => {
    // on Windows "playit-…exe" is the console client, which does not take our options
    expect(agentAsset('win32', 'x64')?.file).toBe('playitd-windows-x86_64-signed.exe')
    expect(agentAsset('linux', 'arm64')?.file).toBe('playit-linux-aarch64')
    expect(agentAsset('win32', 'x64')?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(agentAsset('darwin', 'arm64')).toBeNull()
  })
  it('reads the connection state from the agent log', () => {
    // real lines of playitd 2.1.1
    expect(agentLink('2026-12-21T19:00:00.1Z  INFO playitd::daemon: playit connected; tunnels loaded agent_id=x tunnel_count=1 account_status="guest"')).toBe('connected')
    expect(agentLink('2026-12-21T19:00:00.1Z  WARN playitd::daemon: agent disabled because the account is over the agent limit error=ApiFail("\\"AgentDisabledOverLimit\\"")')).toBe('limit')
    expect(agentLink('2026-12-21T19:00:00.1Z ERROR playitd::daemon: failed to start playit agent error=FailedToConnect message=Could not connect retry_in_secs=5')).toBe('network')
    expect(agentLink('2026-12-21T19:00:00.1Z  INFO playitd::daemon: Starting playitd')).toBeUndefined()
  })
  it('parses agent output and formats addresses', () => {
    expect(parseAgentLine('Visit https://playit.gg/claim/abc123 to setup').claimUrl).toBe('https://playit.gg/claim/abc123')
    expect(tunnelAddress({ id: '1', proto: 'tcp', local_port: 25565, tunnel_type: 'minecraft-java', assigned_domain: 'fox.gl.joinmc.link', port: { from: 41234, to: 41235 } })).toBe('fox.gl.joinmc.link')
    expect(tunnelAddress({ id: '2', proto: 'udp', local_port: 19132, tunnel_type: 'minecraft-bedrock', assigned_domain: 'fox.gl.at.ply.gg', port: { from: 5000, to: 5001 } })).toBe('fox.gl.at.ply.gg:5000')
  })
})

// fake api.playit.gg — responses shaped like playit's api_client: {"status":"success"|"fail","data":…}
type Mode = { reject?: boolean; verify?: boolean; deleted?: boolean }
let mode: Mode = {}
let state = { visits: 0, tunnels: [] as object[], pending: [] as object[], creates: [] as Record<string, unknown>[], auth: [] as string[] }
const SECRET = 'ab'.repeat(32)
const realFetch = env.fetch
const ok = (data: unknown) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 })
const fail = (data: unknown) => new Response(JSON.stringify({ status: 'fail', data }), { status: 400 })
configureEnv({
  fetch: async (input, init) => {
    const url = new URL(String(input))
    const body = JSON.parse(String(init?.body ?? '{}'))
    const auth = (init?.headers as Record<string, string>)?.Authorization
    if (auth) state.auth.push(auth)
    switch (url.pathname) {
      case '/claim/setup':
        state.visits++
        if (mode.reject && state.visits > 1) return ok('UserRejected')
        return ok(state.visits < 3 ? 'WaitingForUserVisit' : 'UserAccepted')
      case '/claim/exchange':
        return ok({ secret_key: SECRET })
      case '/agents/rundata':
        if (mode.deleted) return new Response(JSON.stringify({ status: 'error', data: { type: 'auth', message: 'InvalidAgentKey' } }), { status: 401 })
        return ok({ agent_id: 'agent-1', account_status: 'guest', tunnels: state.tunnels, pending: state.pending })
      case '/tunnels/create': {
        if (mode.verify) return fail('RequiresVerifiedAccount')
        state.creates.push(body)
        const java = body.tunnel_type === 'minecraft-java'
        // appears after one more rundata poll, like a real pending tunnel
        state.pending.push({ id: `p${state.creates.length}`, tunnel_type: body.tunnel_type })
        setTimeout(() => {
          state.pending = []
          state.tunnels.push({ id: `t${state.creates.length}`, proto: java ? 'tcp' : 'udp', local_port: body.origin.data.local_port, tunnel_type: body.tunnel_type, assigned_domain: java ? 'brave-fox.gl.joinmc.link' : 'brave-fox.gl.at.ply.gg', port: { from: java ? 25565 : 31000, to: 0 } })
        }, 30)
        return ok('tunnel-id')
      }
    }
    return fail('NotFound')
  }
})
afterAll(() => configureEnv({ fetch: realFetch }))

const CONNECTED = 'INFO playitd::daemon: playit connected; tunnels loaded agent_id=x\n'
/** An agent process; it says `first` right after the start (undefined = stays silent). */
function fakeAgent(first: string | undefined = CONNECTED): ChildProcess {
  const p = new EventEmitter() as ChildProcess
  Object.assign(p, { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true })
  if (first) setTimeout(() => p.stderr!.emit('data', Buffer.from(first)), 2)
  return p
}
const say = (p: ChildProcess, line: string) => p.stderr!.emit('data', Buffer.from(line + '\n'))
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
/** Waits for a state instead of guessing how long it takes on a busy machine. */
const until = async (f: () => boolean) => {
  for (let i = 0; i < 400 && !f(); i++) await tick(5)
  expect(f()).toBe(true)
}
const memSecrets = () => {
  const m = new Map<string, string>()
  return { get: (k: string) => m.get(k), set: async (k: string, v?: string) => void (v ? m.set(k, v) : m.delete(k)) }
}
const make = (secrets = memSecrets(), opened: string[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), 'playit-'))
  const spawned: string[][] = []
  const svc = new TunnelService(dir, secrets, { pollMs: 5, agentBinary: async () => '/bin/playit', spawnAgent: (_b, a) => (spawned.push(a), fakeAgent()), openUrl: (u) => opened.push(u) })
  return { svc, dir, spawned, secrets }
}

describe('playit tunnel flow', () => {
  it('links once in the browser, runs the agent and creates Java + Bedrock tunnels', async () => {
    state = { visits: 0, tunnels: [], pending: [], creates: [], auth: [] }
    mode = {}
    const opened: string[] = []
    const { svc, dir, spawned, secrets } = make(memSecrets(), opened)
    const st = await svc.start(25565, 19132)
    expect(opened[0]).toMatch(/^https:\/\/playit\.gg\/claim\/[0-9a-f]{10}$/)
    expect(secrets.get('playit')).toBe(SECRET)
    expect(readFileSync(join(dir, 'playit-secret.toml'), 'utf8')).toBe(`secret_key = "${SECRET}"\n`)
    expect(spawned[0].slice(0, 3)).toEqual(['--ipc', 'stdio', '--secret-path'])
    expect(state.creates.map((c) => c.tunnel_type)).toEqual(['minecraft-java', 'minecraft-bedrock'])
    expect(state.creates[0]).toMatchObject({ port_type: 'tcp', origin: { type: 'agent', data: { agent_id: 'agent-1', local_ip: '127.0.0.1', local_port: 25565 } } })
    expect(state.auth.every((a) => a === `Agent-Key ${SECRET}`)).toBe(true)
    expect(st).toMatchObject({ state: 'running', linked: true, addresses: ['brave-fox.gl.joinmc.link', 'brave-fox.gl.at.ply.gg:31000'], bedrockAddress: 'brave-fox.gl.at.ply.gg:31000', accountStatus: 'guest' })
    // second start: no new claim, no duplicate tunnels
    svc.stop()
    const again = await svc.start(25565, 19132)
    expect(opened).toHaveLength(1)
    expect(state.creates).toHaveLength(2)
    expect(again.state).toBe('running')
  })
  it('reports a rejected link and an unverified account', async () => {
    state = { visits: 0, tunnels: [], pending: [], creates: [], auth: [] }
    mode = { reject: true }
    expect((await make().svc.start(25565)).error).toMatch(/отклонили/)
    state = { visits: 0, tunnels: [], pending: [], creates: [], auth: [] }
    mode = { verify: true }
    expect((await make().svc.start(25565)).error).toMatch(/подтвердить почту/)
  })
  it('forgets a deleted agent so the next start links again', async () => {
    state = { visits: 0, tunnels: [], pending: [], creates: [], auth: [] }
    mode = { deleted: true }
    const secrets = memSecrets()
    await secrets.set('playit', SECRET)
    const st = await make(secrets).svc.start(25565)
    expect(st.error).toMatch(/удалён/)
    expect(secrets.get('playit')).toBeUndefined()
  })
})

describe('playit tunnel states', () => {
  const linked = async () => {
    const secrets = memSecrets()
    await secrets.set('playit', SECRET)
    return secrets
  }
  const service = async (agents: () => ChildProcess, probe?: (a: string) => Promise<boolean>) => {
    mode = {}
    state = { visits: 0, tunnels: [{ id: 't', proto: 'tcp', local_port: 25565, tunnel_type: 'minecraft-java', assigned_domain: 'fox.gl.joinmc.link', port: { from: 1, to: 2 } }], pending: [], creates: [], auth: [] }
    return new TunnelService(mkdtempSync(join(tmpdir(), 'playit-')), await linked(), { pollMs: 5, agentBinary: async () => 'x', spawnAgent: agents, probe })
  }
  it('an agent that dies at once is an error, not a working tunnel', async () => {
    const st = await (await service(() => { const p = fakeAgent(''); setTimeout(() => p.emit('exit', 2), 5); return p })).start(25565)
    expect(st).toMatchObject({ state: 'error', addresses: [] })
    expect(st.error).toMatch(/код 2/)
  })
  it('gives no address until the agent is connected, and hides it while the connection is lost', async () => {
    let p!: ChildProcess
    const s = await service(() => (p = fakeAgent('')))
    const starting = s.start(25565)
    await until(() => !!p)
    expect(s.get()).toMatchObject({ state: 'starting', addresses: [] })
    say(p, CONNECTED)
    expect(await starting).toMatchObject({ state: 'running', addresses: ['fox.gl.joinmc.link'], port: 25565 })
    say(p, 'ERROR playitd::daemon: playit agent stopped unexpectedly reason=x')
    expect(s.get()).toMatchObject({ state: 'starting', problem: 'network', addresses: [] })
    say(p, CONNECTED)
    expect(s.get()).toMatchObject({ state: 'running', addresses: ['fox.gl.joinmc.link'] })
    expect(s.get().problem).toBeUndefined()
  })
  it('a full account: says so, and goes on by itself once a place is free', async () => {
    let p!: ChildProcess
    const s = await service(() => (p = fakeAgent('WARN agent disabled because the account is over the agent limit\n')))
    const starting = s.start(25565)
    await until(() => s.get().problem !== undefined)
    expect(s.get()).toMatchObject({ state: 'starting', problem: 'limit', addresses: [] })
    say(p, CONNECTED)
    expect((await starting).state).toBe('running')
  })
  it('stays off when stopped during the start', async () => {
    const s = await service(() => fakeAgent(''))
    const starting = s.start(25565)
    await tick(15)
    s.stop()
    await starting
    expect(s.get()).toMatchObject({ state: 'off', addresses: [] })
    expect(s.get().error).toBeUndefined()
  })
  it('starts a new agent after one that could not be started (antivirus)', async () => {
    let n = 0
    const s = await service(() => { const p = fakeAgent(++n === 1 ? '' : CONNECTED); if (n === 1) setTimeout(() => p.emit('error', new Error('ENOENT')), 2); return p })
    expect((await s.start(25565)).error).toMatch(/антивирус/)
    expect((await s.start(25565)).state).toBe('running')
    expect(n).toBe(2)
  })
  it('the late exit of a stopped agent does not break the new one', async () => {
    const made: ChildProcess[] = []
    const s = await service(() => { const p = fakeAgent(); made.push(p); return p })
    await s.start(25565)
    s.stop()
    await s.start(25565)
    made[0].emit('exit', 1)
    expect(s.get().state).toBe('running')
  })
  it('checks the public address: server off, no answer, works', async () => {
    let answers = false
    const s = await service(() => fakeAgent(), async (a) => a === 'fox.gl.joinmc.link' && answers)
    await s.start(25565)
    await s.verify(() => false)
    expect(s.get().check).toBe('server-off')
    await s.verify(() => true, 2, 0)
    expect(s.get().check).toBe('no-answer')
    // it keeps trying by itself: the address starts to work a little later
    const waiting = s.verify(() => true, 2, 20)
    expect(s.get().check).toBe('checking')
    await until(() => s.get().check === 'no-answer')
    answers = true
    await waiting
    expect(s.get().check).toBe('ok')
  })
})
