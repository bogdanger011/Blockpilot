import { afterAll, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { agentAsset, parseAgentLine, TunnelService, tunnelAddress } from '../src/main/core/TunnelService'
import { configureEnv, env } from '../src/main/core/env'

describe('playit tunnel helpers', () => {
  it('picks the right agent build', () => {
    expect(agentAsset('win32', 'x64')).toBe('playit-windows-x86_64-signed.exe')
    expect(agentAsset('linux', 'arm64')).toBe('playit-linux-aarch64')
    expect(agentAsset('darwin', 'arm64')).toBeNull()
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

function fakeAgent(): ChildProcess {
  const p = new EventEmitter() as ChildProcess
  Object.assign(p, { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true })
  return p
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
    expect(spawned[0]).toContain('--secret-path')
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
