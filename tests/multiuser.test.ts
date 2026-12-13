// Multi-user access of the 24/7 panel, checked over real HTTP against the real web server, accounts store
// and permission policy: every request below is what a browser (or someone editing requests by hand) sends.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { Auth, hashPassword } from '../src/headless/auth'
import { AuditLog } from '../src/headless/audit'
import { accessApi } from '../src/headless/accessApi'
import { WebHost, startWebServer } from '../src/headless/webServer'
import type { ApiImpl } from '../src/shared/api'
import type { InviteCreated } from '../src/shared/access'

const OWNER_PW = 'owner password 123'
const H = { 'Content-Type': 'application/json', 'x-blockpilot': '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const summary = (id: string, name: string) => ({ config: { id, name, directory: `/srv/${id}`, jarFile: 'server.jar', javaPath: '/usr/bin/java', jvmArgs: '', serverArgs: 'nogui' }, state: { id, status: 'online' } })

describe('multi-user access over the web API', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bp-mu-'))
  const stat = join(dir, 'static')
  mkdirSync(stat)
  writeFileSync(join(stat, 'index.html'), '<html><head></head><body>app</body></html>')
  const backups = join(dir, 'backups')
  mkdirSync(backups)
  writeFileSync(join(backups, 's1.zip'), 'world-s1')
  let clock = Date.now()
  const auth = new Auth(join(dir, 'web-auth.json'), () => clock)
  auth.setPassword(OWNER_PW)
  const audit = new AuditLog(join(dir, 'web-audit.jsonl'))
  const host = new WebHost('1', dir, () => [backups])
  const calls: string[] = []
  const pending: (() => void)[] = []
  const releaseUpdate = () => pending.splice(0).forEach((r) => r())
  const rec = (name: string, ret: unknown = null) => (...a: unknown[]) => {
    calls.push(`${name}(${a.map((x) => JSON.stringify(x)).join(',')})`)
    return ret
  }
  const api = {
    app: { getInfo: rec('app.getInfo', { version: '1', userDataDir: '/secret/data', defaultServersDir: '/srv/mc', defaultBackupRoot: '/srv/backups' }), getSettings: rec('app.getSettings', { language: 'ru', backupRoot: '/srv/backups', backupMirror: '/mnt/mirror' }), updateSettings: rec('app.updateSettings', {}), selectFile: rec('app.selectFile') },
    java: { detect: () => [{ path: '/usr/bin/java' }, { path: '/opt/java21/bin/java' }] },
    servers: {
      list: () => [summary('s1', 'Survival'), summary('s2', 'Creative')],
      start: rec('servers.start'),
      stop: rec('servers.stop'),
      sendCommand: rec('servers.sendCommand', { ok: true }),
      getLogs: rec('servers.getLogs', []),
      update: rec('servers.update', summary('s1', 'Survival')),
      remove: rec('servers.remove'),
      create: (input: unknown) => (calls.push('servers.create'), summary('s3', 'New'))
    },
    backups: {
      list: rec('backups.list', []),
      restore: rec('backups.restore'),
      reveal: async () => host.showItemInFolder(join(backups, 's1.zip'))
    },
    mods: { install: rec('mods.install', []) },
    network: { diagnose: rec('network.diagnose', {}) },
    updates: {
      clearRecovery: rec('updates.clearRecovery'),
      apply: async (id: string) => {
        calls.push(`updates.apply(${id})`)
        await new Promise<void>((r) => pending.push(r))
        return { id: 'tx' }
      }
    },
    access: accessApi(auth, audit)
  } as unknown as ApiImpl

  let server: Server
  let base = ''
  beforeAll(async () => {
    server = await startWebServer({ port: 0, host: '127.0.0.1', staticDir: stat, auth, api, host_: host, lang: () => 'ru', audit })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => server?.close())

  class Client {
    cookie = ''
    constructor(readonly ip = '') {}
    private headers(extra: Record<string, string> = {}) {
      return { ...H, cookie: this.cookie, ...extra }
    }
    private take(r: Response) {
      const c = r.headers.get('set-cookie')
      if (c) this.cookie = c.split(';')[0]
      return r
    }
    async login(password: string, username?: string) {
      return this.take(await fetch(base + '/auth/login', { method: 'POST', headers: this.headers(), body: JSON.stringify({ username, password }) }))
    }
    async register(code: string, username: string, password = 'friend password 1') {
      return this.take(await fetch(base + '/auth/register', { method: 'POST', headers: this.headers(), body: JSON.stringify({ code, username, displayName: username, password }) }))
    }
    async raw(ns: string, method: string, args: unknown[] = []) {
      return fetch(base + '/api/call', { method: 'POST', headers: this.headers(), body: JSON.stringify({ ns, method, args }) })
    }
    /** {status, result, error} */
    async call(ns: string, method: string, ...args: unknown[]) {
      const r = await this.raw(ns, method, args)
      const j = (await r.json().catch(() => ({}))) as { result?: unknown; error?: string }
      return { status: r.status, ...j }
    }
    events(): { text: () => string; stop: () => void; closed: Promise<void> } {
      const chunks: string[] = []
      const ctrl = new AbortController()
      const closed = fetch(base + '/api/events', { headers: { cookie: this.cookie }, signal: ctrl.signal })
        .then(async (r) => {
          const reader = r.body!.getReader()
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            chunks.push(new TextDecoder().decode(value))
          }
        })
        .catch(() => undefined)
      return { text: () => chunks.join(''), stop: () => ctrl.abort(), closed }
    }
  }

  const owner = new Client()
  const invite = async (role: 'admin' | 'operator' | 'viewer', servers: '*' | string[], extra: object = {}) => {
    const r = await owner.call('access', 'invite', { role, servers, expiresHours: 24, ...extra })
    expect(r.status).toBe(200)
    return (r.result as InviteCreated).code
  }
  const friend = async (role: 'admin' | 'operator' | 'viewer', servers: '*' | string[], name: string) => {
    const c = new Client()
    expect((await c.register(await invite(role, servers), name)).status).toBe(200)
    return c
  }

  let admin: Client, admin2: Client, operator: Client, viewer: Client

  it('signs in all four roles; wrong passwords and names are refused', async () => {
    expect((await owner.login(OWNER_PW)).status).toBe(200) // the old way: password only
    expect((await new Client().login(OWNER_PW, 'owner')).status).toBe(200)
    expect((await new Client().login('wrong password!!', 'owner')).status).toBe(401)
    admin = await friend('admin', ['s1'], 'alice')
    admin2 = await friend('admin', ['s1', 's2'], 'bob')
    operator = await friend('operator', ['s1'], 'carol')
    viewer = await friend('viewer', '*', 'dave')
    for (const [c, role] of [[owner, 'owner'], [admin, 'admin'], [operator, 'operator'], [viewer, 'viewer']] as const) {
      const me = await c.call('access', 'me')
      expect((me.result as { role: string }).role).toBe(role)
    }
    // signing in again with a username works too, and names are not case sensitive
    expect((await new Client().login('friend password 1', 'CAROL')).status).toBe(200)
    expect((await new Client().login('friend password 1', 'nobody')).status).toBe(401)
    // nobody can call the API without a session
    expect((await new Client().call('servers', 'list')).status).toBe(401)
  })

  it('invitation codes are single use, expire, can be revoked; there is no open registration', async () => {
    const code = await invite('viewer', ['s1'])
    expect((await new Client().register(code, 'erin')).status).toBe(200)
    const again = await new Client().register(code, 'erin2')
    expect(again.status).toBe(400)
    expect(((await again.json()) as { error: string }).error).toBe('invite')

    const late = await invite('viewer', ['s1'])
    clock += 25 * 3600_000
    expect((await new Client().register(late, 'frank')).status).toBe(400)
    clock -= 25 * 3600_000

    const revoked = await owner.call('access', 'invite', { role: 'operator', servers: ['s1'], expiresHours: 1 })
    const { invite: inv, code: rcode } = revoked.result as InviteCreated
    expect((await owner.call('access', 'revokeInvite', inv.id)).status).toBe(200)
    expect((await new Client().register(rcode, 'grace')).status).toBe(400)

    // a made-up code or no code at all
    expect((await new Client().register('BP-AAAAA-BBBBB-CCCCC-DDDDD', 'heidi')).status).toBe(400)
    expect((await new Client().register('', 'heidi')).status).toBe(400)
    // invitations list shows states, never codes
    const list = (await owner.call('access', 'invites')).result as Record<string, unknown>[]
    expect(list.some((i) => i.state === 'used') && list.some((i) => i.state === 'revoked')).toBe(true)
    expect(JSON.stringify(list)).not.toContain(rcode)
    expect(readFileSync(join(dir, 'web-auth.json'), 'utf8')).not.toContain(rcode.slice(3))
  })

  it('guessing invitation codes is rate limited', async () => {
    const guesser = new Client()
    const results: number[] = []
    for (let i = 0; i < 7; i++) results.push((await guesser.register(`BP-ZZZZZ-ZZZZZ-ZZZZZ-ZZZ${i}Z`, `guess${i}`)).status)
    expect(results).toContain(429)
    // all the test clients share 127.0.0.1: let the block run out
    clock += 6 * 60_000
  })

  it('no privilege escalation: only owners manage users, owner-only rights cannot be granted', async () => {
    const meId = ((await admin.call('access', 'me')).result as { id: string }).id
    expect((await admin.call('access', 'updateUser', meId, { role: 'owner' })).status).toBe(403)
    expect((await admin.call('access', 'invite', { role: 'admin', servers: '*', expiresHours: 1 })).status).toBe(403)
    expect((await operator.call('access', 'users')).status).toBe(403)
    expect((await operator.call('app', 'updateSettings', { language: 'en' })).status).toBe(403)
    // owners may not hand out machine-level rights either: the grant is dropped
    const r = await owner.call('access', 'updateUser', meId, { extra: ['host.files', 'users.manage', 'console.command'] })
    expect((r.result as { extra: string[] }).extra).toEqual(['console.command'])
    expect((await admin.call('app', 'selectFile', 'x')).status).toBe(403)
    // and the client cannot claim a role: what it sends besides the call is ignored
    const forged = await fetch(base + '/api/call', { method: 'POST', headers: { ...H, cookie: operator.cookie }, body: JSON.stringify({ ns: 'access', method: 'users', args: [], role: 'owner', user: { role: 'owner' } }) })
    expect(forged.status).toBe(403)
  })

  it('servers outside the user’s list are invisible and untouchable', async () => {
    const list = (await operator.call('servers', 'list')).result as { config: { id: string } }[]
    expect(list.map((s) => s.config.id)).toEqual(['s1'])
    calls.length = 0
    expect((await operator.call('servers', 'start', 's2')).status).toBe(403)
    expect((await operator.call('servers', 'getLogs', 's2')).status).toBe(403)
    expect((await operator.call('servers', 'start', 's1')).status).toBe(200)
    expect((await viewer.call('servers', 'start', 's1')).status).toBe(403)
    expect(calls).toEqual(['servers.start("s1")'])
  })

  it('console: operators only harmless commands, administrators any', async () => {
    calls.length = 0
    expect((await operator.call('servers', 'sendCommand', 's1', 'op carol')).status).toBe(403)
    expect((await operator.call('servers', 'sendCommand', 's1', 'stop')).status).toBe(403)
    expect((await operator.call('servers', 'sendCommand', 's1', '/list')).status).toBe(200)
    expect((await operator.call('servers', 'sendCommand', 's1', 'say hello')).status).toBe(200)
    expect((await viewer.call('servers', 'sendCommand', 's1', 'list')).status).toBe(403)
    expect((await admin.call('servers', 'sendCommand', 's1', 'op alice')).status).toBe(200)
    expect(calls).toEqual(['servers.sendCommand("s1","/list")', 'servers.sendCommand("s1","say hello")', 'servers.sendCommand("s1","op alice")'])
  })

  it('backups of other servers cannot be listed, restored or downloaded', async () => {
    calls.length = 0
    expect((await admin.call('backups', 'restore', 's2', 'b1', true)).status).toBe(403)
    expect((await admin.call('backups', 'list', 's2')).status).toBe(403)
    expect((await operator.call('backups', 'restore', 's1', 'b1', true)).status).toBe(403)
    expect((await admin.call('backups', 'restore', 's1', 'b1', true)).status).toBe(200)
    expect(calls).toEqual(['backups.restore("s1","b1",true)'])
  })

  it('server patches that reach the machine stay with the owner', async () => {
    expect((await admin.call('servers', 'update', 's1', { javaPath: '/tmp/evil' })).status).toBe(403)
    expect((await admin.call('servers', 'update', 's1', { jvmArgs: '-javaagent:/tmp/x.jar' })).status).toBe(403)
    expect((await admin.call('servers', 'update', 's1', { directory: '/etc' })).status).toBe(403)
    // the settings dialog sends the whole config back: unchanged fields are fine, and a Java BlockPilot found
    expect((await admin.call('servers', 'update', 's1', { ...summary('s1', 'Survival').config, name: 'Survival 2', javaPath: '/opt/java21/bin/java' })).status).toBe(200)
    expect((await owner.call('servers', 'update', 's1', { javaPath: '/tmp/evil' })).status).toBe(200)
  })

  it('uploads and downloads belong to the user who made them', async () => {
    expect((await fetch(base + '/api/upload', { method: 'POST', headers: { 'x-blockpilot': '1', 'x-file-name': 'a.jar', cookie: viewer.cookie }, body: 'x' })).status).toBe(403)
    const up = await fetch(base + '/api/upload', { method: 'POST', headers: { 'x-blockpilot': '1', 'x-file-name': 'mod.jar', cookie: admin.cookie }, body: 'JAR' })
    const { path } = (await up.json()) as { path: string }
    const up2 = await fetch(base + '/api/upload', { method: 'POST', headers: { 'x-blockpilot': '1', 'x-file-name': 'other.jar', cookie: admin2.cookie }, body: 'JAR2' })
    const other = ((await up2.json()) as { path: string }).path
    calls.length = 0
    expect((await admin.call('mods', 'install', 's1', [path])).status).toBe(200)
    expect((await admin.call('mods', 'install', 's1', [other])).status).toBe(403) // someone else's upload
    expect((await admin.call('mods', 'install', 's1', [join(dir, 'web-auth.json')])).status).toBe(403)
    expect((await admin.call('mods', 'install', 's1', [path + '/../../../web-auth.json'])).status).toBe(403)
    expect(calls).toEqual([`mods.install("s1",${JSON.stringify([path])})`])

    // a backup download link goes to the requesting user's browser only and works only for them
    const mine = admin.events()
    const theirs = admin2.events()
    await sleep(100)
    expect((await admin.call('backups', 'reveal', 's1', 'b1')).status).toBe(200)
    await sleep(100)
    const url = /"url":"([^"]+)"/.exec(mine.text())?.[1]
    expect(url).toMatch(/^\/api\/download\//)
    expect(theirs.text()).not.toContain('web:download')
    expect((await fetch(base + url!, { headers: { cookie: admin2.cookie } })).status).toBe(404)
    expect(await (await fetch(base + url!, { headers: { cookie: admin.cookie } })).text()).toBe('world-s1')
    mine.stop()
    theirs.stop()
  })

  it('event streams carry only the servers (and parts) each user may see', async () => {
    const op = operator.events()
    const vw = viewer.events()
    const ow = owner.events()
    await sleep(100)
    host.send('server:state', { id: 's1', status: 'online' })
    host.send('server:state', { id: 's2', status: 'online' })
    host.send('server:log', { serverId: 's1', lines: [{ text: 'secret-log-s1' }] })
    host.send('servers:changed', [summary('s1', 'Survival'), summary('s2', 'Creative')])
    host.send('vps:log', { line: 'vps-secret' })
    await sleep(100)
    expect(op.text()).toContain('"id":"s1"')
    expect(op.text()).not.toContain('"id":"s2"')
    expect(op.text()).toContain('secret-log-s1') // operators read the console
    expect(op.text()).not.toContain('Creative')
    expect(op.text()).not.toContain('vps-secret')
    expect(vw.text()).toContain('"id":"s2"') // viewer of every server
    expect(vw.text()).not.toContain('secret-log-s1') // but not the console
    expect(ow.text()).toContain('vps-secret')
    for (const e of [op, vw, ow]) e.stop()
  })

  it('two users cannot run competing critical operations on one server; other servers are independent', async () => {
    const first = admin.call('updates', 'apply', 's1', ['core'], 't1')
    await sleep(50)
    const second = await admin2.call('updates', 'apply', 's1', ['core'], 't2')
    expect(second.error).toMatch(/занят|busy/i)
    const restore = await admin2.call('backups', 'restore', 's1', 'b1', true)
    expect(restore.error).toMatch(/занят|busy/i)
    // a different server is not blocked
    const other = admin2.call('updates', 'apply', 's2', ['core'], 't3')
    await sleep(50)
    expect(calls.filter((c) => c.startsWith('updates.apply'))).toEqual(['updates.apply(s1)', 'updates.apply(s2)'])
    releaseUpdate()
    expect((await first).status).toBe(200)
    await other
    // released: the next one may go
    const third = admin2.call('updates', 'apply', 's1', ['core'], 't4')
    await sleep(50)
    releaseUpdate()
    expect((await third).error).toBeUndefined()
  })

  it('switching a user off ends their access at once, including open event streams', async () => {
    const victim = await friend('operator', ['s1'], 'ivan')
    const stream = victim.events()
    await sleep(100)
    const id = ((await victim.call('access', 'me')).result as { id: string }).id
    expect((await owner.call('access', 'updateUser', id, { status: 'disabled' })).status).toBe(200)
    await Promise.race([stream.closed, sleep(2000)])
    host.send('server:state', { id: 's1', status: 'after-revoke' })
    await sleep(50)
    expect(stream.text()).not.toContain('after-revoke')
    expect((await victim.call('servers', 'list')).status).toBe(401)
    expect((await victim.login('friend password 1', 'ivan')).status).toBe(403)
    // re-enabled: they sign in again
    await owner.call('access', 'updateUser', id, { status: 'active' })
    expect((await victim.login('friend password 1', 'ivan')).status).toBe(200)
    // removed: gone for good
    expect((await owner.call('access', 'removeUser', id)).status).toBe(200)
    expect((await victim.call('servers', 'list')).status).toBe(401)
  })

  it('sessions: an owner ends anyone’s, others only their own', async () => {
    const all = (await owner.call('access', 'sessions')).result as { id: string; username: string; current: boolean }[]
    const ownerSession = all.find((s) => s.username === 'owner' && s.current)!
    const carolSession = all.find((s) => s.username === 'carol')!
    expect((await admin.call('access', 'endSession', ownerSession.id)).error).toMatch(/не ваша/)
    const mine = (await operator.call('access', 'sessions')).result as { username: string }[]
    expect(mine.every((s) => s.username === 'carol')).toBe(true)
    // the owner ends every session of carol
    const carolId = ((await operator.call('access', 'me')).result as { id: string }).id
    expect(carolSession).toBeDefined()
    expect((await owner.call('access', 'endUserSessions', carolId)).status).toBe(200)
    expect((await operator.call('servers', 'list')).status).toBe(401)
    expect((await operator.login('friend password 1', 'carol')).status).toBe(200)
  })

  it('the last owner can be neither demoted, disabled nor removed', async () => {
    const ownerId = ((await owner.call('access', 'me')).result as { id: string }).id
    expect((await owner.call('access', 'updateUser', ownerId, { role: 'admin' })).error).toMatch(/последн/i)
    expect((await owner.call('access', 'updateUser', ownerId, { status: 'disabled' })).error).toMatch(/последн/i)
    expect((await owner.call('access', 'removeUser', ownerId)).error).toMatch(/последн/i)
    // with a second owner it is possible
    const bobId = ((await admin2.call('access', 'me')).result as { id: string }).id
    expect((await owner.call('access', 'updateUser', bobId, { role: 'owner' })).status).toBe(200)
    expect((await admin2.call('access', 'users')).status).toBe(200)
    expect((await owner.call('access', 'updateUser', bobId, { role: 'admin' })).status).toBe(200)
    expect((await admin2.call('access', 'users')).status).toBe(403) // demotion applies at once
  })

  it('a new server created by an administrator with a server list becomes theirs', async () => {
    expect((await admin.call('servers', 'create', { type: 'paper', version: '1.21.4', javaPath: '/usr/bin/java', acceptEula: true, autoRcon: true }, 'task1')).status).toBe(200)
    const me = (await admin.call('access', 'me')).result as { servers: string[] }
    expect(me.servers).toContain('s3')
    expect((await admin.call('servers', 'create', { type: 'paper', version: '1.21.4', javaPath: '/tmp/evil', acceptEula: true, autoRcon: true }, 'task2')).status).toBe(403)
    expect((await admin.call('servers', 'create', { type: 'paper', version: '1.21.4', javaPath: '/usr/bin/java', parentDirectory: '/etc', acceptEula: true, autoRcon: true }, 'task3')).status).toBe(403)
    expect((await operator.call('servers', 'create', { type: 'paper', version: '1.21.4', javaPath: '/usr/bin/java', acceptEula: true, autoRcon: true }, 'task4')).status).toBe(403)
  })

  it('machine paths stay with the owner; lifting an update block is owner-only', async () => {
    const info = (await operator.call('app', 'getInfo')).result as Record<string, unknown>
    expect(info.version).toBe('1')
    expect(JSON.stringify(info)).not.toMatch(/secret|srv/)
    const settings = (await operator.call('app', 'getSettings')).result as Record<string, unknown>
    expect(settings.language).toBe('ru')
    expect(JSON.stringify(settings)).not.toMatch(/srv|mnt/)
    expect(JSON.stringify((await owner.call('app', 'getInfo')).result)).toContain('/secret/data')
    expect((await admin.call('updates', 'clearRecovery', 's1')).status).toBe(403)
    expect((await owner.call('updates', 'clearRecovery', 's1')).status).toBe(200)
    expect((await operator.call('network', 'diagnose', 's1')).status).toBe(403)
  })

  it('the journal records who did what, never passwords or codes', async () => {
    const entries = (await owner.call('access', 'audit', 1000)).result as { action: string; username?: string; ok: boolean; error?: string }[]
    expect(entries.some((e) => e.action === 'servers.start' && e.username === 'carol' && e.ok)).toBe(true)
    expect(entries.some((e) => e.action === 'servers.start' && e.username === 'carol' && !e.ok && /denied/.test(e.error ?? ''))).toBe(true)
    expect(entries.some((e) => e.action === 'auth.register' && e.ok)).toBe(true)
    expect(entries.some((e) => e.action === 'auth.login' && !e.ok)).toBe(true)
    expect((await admin.call('access', 'audit')).status).toBe(403)
    const raw = readFileSync(join(dir, 'web-audit.jsonl'), 'utf8')
    expect(raw).not.toContain(OWNER_PW)
    expect(raw).not.toContain('friend password 1')
    expect(raw).not.toMatch(/BP-[A-Z0-9]{5}-/)
  })
})

describe('migration of the old single-password store', () => {
  it('turns the password into the owner account, keeps sessions and a backup, and verifies the result', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-mu-mig-'))
    const file = join(dir, 'web-auth.json')
    const token = 'old-browser-session-token'
    const old = { password: hashPassword('the old password'), sessions: [{ hash: createHash('sha256').update(token).digest('hex'), created: Date.now(), lastSeen: Date.now(), ip: '1.2.3.4', agent: 'ua' }] }
    const original = JSON.stringify(old, null, 2)
    writeFileSync(file, original)
    const a = new Auth(file)
    expect(a.migrated).toMatchObject({ owner: 'owner', sessions: 1 })
    // the backup is the untouched original
    const backup = readdirSync(dir).find((f) => f.includes('v1-backup'))!
    expect(readFileSync(join(dir, backup), 'utf8')).toBe(original)
    // the stored file is the new format with the same password hash
    const now = JSON.parse(readFileSync(file, 'utf8'))
    expect(now.version).toBe(2)
    expect(now.users[0]).toMatchObject({ username: 'owner', role: 'owner', password: old.password })
    // the browser signed in before the update stays signed in, as the owner
    expect(a.session(token)?.user.role).toBe('owner')
    // and the owner signs in exactly as before (password only) or by name
    expect(a.login('the old password', '9.9.9.9', 'ua').token).toBeTruthy()
    expect(a.login('the old password', '9.9.9.9', 'ua', 'owner').token).toBeTruthy()
    // a second start does not migrate again
    expect(new Auth(file).migrated).toBeNull()
    expect(readdirSync(dir).filter((f) => f.includes('v1-backup'))).toHaveLength(1)
  })

  it('--reset-password from the console still works for the owner and keeps the other users', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-mu-reset-'))
    const file = join(dir, 'web-auth.json')
    const a = new Auth(file)
    a.setPassword('first owner password')
    const owner = a.session(a.login('first owner password', '1.1.1.1', 'ua').token)!.user
    const { code } = a.createInvite(owner, { role: 'viewer', servers: '*', expiresHours: 1 })
    const friendToken = a.register({ code, username: 'friend', password: 'friend password!' }, '2.2.2.2', 'ua').token
    new Auth(file).setPassword('reset from console') // another process
    expect(a.login('first owner password', '3.3.3.3', 'ua').token).toBeUndefined()
    expect(a.login('reset from console', '3.3.3.3', 'ua').token).toBeTruthy()
    expect(a.session(friendToken)?.user.username).toBe('friend') // friends stay signed in
    expect(existsSync(file)).toBe(true)
  })
})
