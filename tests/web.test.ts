import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { Auth, generatePassword, hashPassword, verifyPassword } from '../src/headless/auth'
import { WebHost, startWebServer } from '../src/headless/webServer'
import { parseArgs } from '../src/headless/main'
import type { ApiImpl } from '../src/shared/api'

describe('auth', () => {
  it('hashes and verifies passwords', () => {
    const h = hashPassword('correct horse battery')
    expect(h).toMatch(/^scrypt\$/)
    expect(verifyPassword('correct horse battery', h)).toBe(true)
    expect(verifyPassword('wrong', h)).toBe(false)
    expect(generatePassword()).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/)
  })

  it('sessions, logout, password change and rate limiting', () => {
    let now = 1_000_000
    const file = join(mkdtempSync(join(tmpdir(), 'bp-auth-')), 'auth.json')
    const a = new Auth(file, () => now)
    expect(a.hasPassword).toBe(false)
    expect(() => a.setPassword('short')).toThrow()
    a.setPassword('long enough password')
    const ok = a.login('long enough password', '1.1.1.1', 'ua')
    expect(ok.token).toBeTruthy()
    expect(a.check(ok.token)).toBe(true)
    expect(new Auth(file, () => now).check(ok.token)).toBe(true) // survives a restart
    a.logout(ok.token)
    expect(a.check(ok.token)).toBe(false)

    for (let i = 0; i < 5; i++) expect(a.login('nope', '2.2.2.2', 'ua').token).toBeUndefined()
    const blocked = a.login('long enough password', '2.2.2.2', 'ua')
    expect(blocked.token).toBeUndefined()
    expect(blocked.retryAfter).toBeGreaterThan(0)
    expect(a.login('long enough password', '3.3.3.3', 'ua').token).toBeTruthy() // other IPs still work
    now += 5 * 60_000 + 1
    expect(a.login('long enough password', '2.2.2.2', 'ua').token).toBeTruthy()

    const t2 = a.login('long enough password', '4.4.4.4', 'ua').token
    a.setPassword('another long password')
    expect(a.check(t2)).toBe(false) // a new password signs everyone out
    // another process (--reset-password) changes the file while this one runs
    const t3 = a.login('another long password', '5.5.5.5', 'ua').token
    expect(a.check(t3)).toBe(true)
    const later = Date.now() + 20
    while (Date.now() < later) {
      /* let the file's mtime move on */
    }
    const other = new Auth(file, () => now)
    other.setPassword('reset from the console')
    expect(a.check(t3)).toBe(false)
    expect(a.login('reset from the console', '5.5.5.5', 'ua').token).toBeTruthy()
    now += 31 * 86400_000
  })

  it('parses CLI options', () => {
    expect(parseArgs([], {})).toMatchObject({ port: 8080, host: '127.0.0.1', allowHttp: false })
    expect(parseArgs(['--port', '9000', '--host', '127.0.0.1', '--trust-proxy'], {})).toMatchObject({ port: 9000, host: '127.0.0.1', trustProxy: true })
    expect(() => parseArgs(['--port', 'x'], {})).toThrow()
    expect(() => parseArgs(['--tls-cert', 'a'], {})).toThrow()
    expect(() => parseArgs(['--what'], {})).toThrow()
  })
})

describe('web server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bp-web-'))
  const stat = join(dir, 'static')
  mkdirSync(join(stat, 'assets'), { recursive: true })
  writeFileSync(join(stat, 'index.html'), '<html><head><title>x</title></head><body>app</body></html>')
  writeFileSync(join(stat, 'assets', 'a.js'), 'console.log(1)')
  writeFileSync(join(dir, 'secret.txt'), 'top secret')
  const allowed = join(dir, 'backups')
  mkdirSync(allowed)
  writeFileSync(join(allowed, 'b.zip'), 'zipdata')
  const auth = new Auth(join(dir, 'auth.json'))
  auth.setPassword('test password 123')
  const host = new WebHost('9.9.9', dir, () => [allowed])
  const calls: unknown[][] = []
  const api = {
    app: { getSettings: (...a: unknown[]) => (calls.push(a), { ok: 1 }) },
    servers: { list: () => { throw new Error('boom') } },
    world: { exportZip: async () => { await host.showItemInFolder(join(allowed, 'b.zip')); return null } }
  } as unknown as ApiImpl
  let server: Server
  let base = ''
  const ready = startWebServer({ port: 0, host: '127.0.0.1', staticDir: stat, auth, api, host_: host, lang: () => 'ru' }).then((s) => {
    server = s
    base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  })
  afterAll(() => server?.close())
  const H = { 'Content-Type': 'application/json', 'x-blockpilot': '1' }
  let cookie = ''
  const call = (ns: string, method: string, args: unknown[] = [], headers: Record<string, string> = { ...H, cookie }) =>
    fetch(`${base}/api/call`, { method: 'POST', headers, body: JSON.stringify({ ns, method, args }) })

  it('requires login for the app and the API', async () => {
    await ready
    const r = await fetch(base + '/', { redirect: 'manual' })
    expect(r.status).toBe(302)
    expect(r.headers.get('location')).toBe('/login')
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect((await call('app', 'getSettings', [], H)).status).toBe(401)
    expect((await fetch(base + '/login')).status).toBe(200)
  })

  it('logs in only with the right password and the CSRF header', async () => {
    const bad = await fetch(base + '/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ password: 'nope' }) })
    expect(bad.status).toBe(401)
    const noHeader = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test password 123' }) })
    expect(noHeader.status).toBe(403)
    const foreign = await fetch(base + '/auth/login', { method: 'POST', headers: { ...H, Origin: 'https://evil.example' }, body: JSON.stringify({ password: 'test password 123' }) })
    expect(foreign.status).toBe(403)
    const ok = await fetch(base + '/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ password: 'test password 123' }) })
    expect(ok.status).toBe(200)
    const set = ok.headers.get('set-cookie')!
    expect(set).toMatch(/HttpOnly/)
    expect(set).toMatch(/SameSite=Strict/)
    cookie = set.split(';')[0]
  })

  it('calls API methods, reports errors, rejects unknown methods and cross-site calls', async () => {
    const r = await call('app', 'getSettings', [1, 'x'])
    expect(await r.json()).toEqual({ result: { ok: 1 } })
    expect(calls.at(-1)).toEqual([1, 'x'])
    expect(await (await call('servers', 'list')).json()).toEqual({ error: 'boom' })
    expect((await call('app', 'constructor')).status).toBe(404)
    expect((await call('__proto__', 'x')).status).toBe(404)
    expect((await call('app', 'getSettings', [], { 'Content-Type': 'application/json', cookie })).status).toBe(403)
  })

  it('serves the UI with the web marker, blocks path traversal', async () => {
    const html = await (await fetch(base + '/', { headers: { cookie } })).text()
    expect(html).toContain('name="blockpilot-web"')
    expect(html).toContain('content="ru"')
    expect((await fetch(base + '/assets/a.js', { headers: { cookie } })).status).toBe(200)
    expect((await fetch(base + '/..%2fsecret.txt', { headers: { cookie } })).status).toBe(404)
    expect((await fetch(base + '/assets/..%2f..%2fsecret.txt', { headers: { cookie } })).status).toBe(404)
  })

  it('uploads files and offers downloads only from allowed folders', async () => {
    const up = await fetch(base + '/api/upload', { method: 'POST', headers: { 'x-blockpilot': '1', 'x-file-name': encodeURIComponent('../../evil mod.jar'), cookie }, body: 'JARBYTES' })
    const { path } = (await up.json()) as { path: string }
    expect(path.startsWith(join(dir, 'web-uploads', auth.users()[0].id))).toBe(true)
    expect(path.endsWith('evil mod.jar')).toBe(true)
    expect(existsSync(path)).toBe(true)

    const events: string[] = []
    const ctrl = new AbortController()
    const es = fetch(base + '/api/events', { headers: { cookie }, signal: ctrl.signal }).then(async (r) => {
      const reader = r.body!.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        events.push(new TextDecoder().decode(value))
      }
    }).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 100))
    await call('world', 'exportZip', ['s1'])
    await new Promise((r) => setTimeout(r, 100))
    const ev = events.join('')
    const url = /"url":"([^"]+)"/.exec(ev)?.[1]
    expect(url).toMatch(/^\/api\/download\//)
    const dl = await fetch(base + url!, { headers: { cookie } })
    expect(await dl.text()).toBe('zipdata')
    expect((await fetch(base + url!)).status).toBe(401)
    await expect(host.showItemInFolder(join(dir, 'secret.txt'))).rejects.toThrow()
    ctrl.abort()
    await es
  })

  it('answers server-side file questions through the browser', async () => {
    await new Promise((r) => setTimeout(r, 200))
    // no browser connected → null right away
    expect(await host.selectFile('Pick a jar', undefined, [{ name: 'jar', extensions: ['jar'] }])).toBeNull()
    // a connected browser gets the question and its answer comes back
    const events: string[] = []
    const ctrl = new AbortController()
    void fetch(base + '/api/events', { headers: { cookie }, signal: ctrl.signal }).then(async (r) => {
      const reader = r.body!.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        events.push(new TextDecoder().decode(value))
      }
    }).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 100))
    const pending = host.selectDirectory('Where?', '/srv')
    await new Promise((r) => setTimeout(r, 100))
    const id = /"id":"([^"]+)"/.exec(events.join(''))?.[1]
    expect(events.join('')).toContain('web:prompt')
    const ans = await fetch(base + '/api/prompt', { method: 'POST', headers: { ...H, cookie }, body: JSON.stringify({ id, value: '/srv/mc' }) })
    expect(await ans.json()).toEqual({ ok: true })
    expect(await pending).toBe('/srv/mc')
    ctrl.abort()
  })
})
