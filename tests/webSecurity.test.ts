// 24/7 panel transport security: where it listens, HTTPS certificates, Secure cookies, reverse-proxy headers.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { Auth } from '../src/headless/auth'
import { WebHost, isLoopback, loadTls, startWebServer } from '../src/headless/webServer'
import { listenProblem, parseArgs } from '../src/headless/main'
import type { ApiImpl } from '../src/shared/api'

const TLS = join(__dirname, 'fixtures', 'tls')
const cert = join(TLS, 'cert.pem')
const key = join(TLS, 'key.pem')

describe('where the panel listens', () => {
  it('binds to this machine only by default', () => {
    expect(parseArgs([], {}).host).toBe('127.0.0.1')
    expect(listenProblem(parseArgs([], {}))).toBeNull()
    expect(listenProblem(parseArgs(['--host', '::1'], {}))).toBeNull()
  })
  it('refuses plain HTTP on a network address', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.10', '203.0.113.5']) expect(listenProblem(parseArgs(['--host', host], {}))).toMatch(/plain HTTP/)
    // a proxy flag does not make a public plain-HTTP port safe: clients could still reach it directly
    expect(listenProblem(parseArgs(['--host', '0.0.0.0', '--trust-proxy'], {}))).toMatch(/plain HTTP/)
    expect(listenProblem({ host: '0.0.0.0', tlsCert: undefined, allowHttp: false })).toMatch(/ssh -L/)
  })
  it('allows a network address with HTTPS or an explicit --allow-http', () => {
    expect(listenProblem(parseArgs(['--host', '0.0.0.0', '--tls-cert', cert, '--tls-key', key], {}))).toBeNull()
    expect(listenProblem(parseArgs(['--host', '0.0.0.0', '--allow-http'], {}))).toBeNull()
    expect(listenProblem(parseArgs([], { BLOCKPILOT_HOST: '0.0.0.0', BLOCKPILOT_ALLOW_HTTP: '1' }))).toBeNull()
    expect(listenProblem(parseArgs([], { BLOCKPILOT_HOST: '0.0.0.0', BLOCKPILOT_ALLOW_HTTP: 'yes' }))).toMatch(/plain HTTP/)
  })
  it('recognises loopback peers', () => {
    for (const a of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', 'localhost']) expect(isLoopback(a)).toBe(true)
    for (const a of ['0.0.0.0', '10.0.0.1', '::ffff:192.168.1.2', '128.0.0.1', '', undefined]) expect(isLoopback(a)).toBe(false)
  })
})

describe('TLS certificate checks', () => {
  it('accepts a matching certificate and key', () => {
    expect(loadTls(cert, key).cert.length).toBeGreaterThan(100)
  })
  it('rejects a key from another certificate, missing files, junk and expired or future certificates', () => {
    expect(() => loadTls(cert, join(TLS, 'other-key.pem'))).toThrow(/does not belong/)
    expect(() => loadTls(join(TLS, 'missing.pem'), key)).toThrow(/Cannot read the TLS certificate/)
    expect(() => loadTls(cert, join(TLS, 'missing.pem'))).toThrow(/Cannot read the TLS key/)
    expect(() => loadTls(key, key)).toThrow(/not a PEM certificate/)
    expect(() => loadTls(cert, cert)).toThrow(/private key/)
    expect(() => loadTls(cert, key, new Date('2200-01-01'))).toThrow(/expired/)
    expect(() => loadTls(cert, key, new Date('2000-01-01'))).toThrow(/not valid before/)
  })
  it('does not start an HTTPS server with a wrong key', async () => {
    const o = fixture()
    await expect(startWebServer({ ...o, tls: { cert, key: join(TLS, 'other-key.pem') } })).rejects.toThrow(/does not belong/)
  })
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'bp-websec-'))
  const staticDir = join(dir, 'static')
  mkdirSync(staticDir)
  writeFileSync(join(staticDir, 'index.html'), '<html><head></head><body>app</body></html>')
  const auth = new Auth(join(dir, 'auth.json'))
  auth.setPassword('test password 123')
  return { port: 0, host: '127.0.0.1', staticDir, auth, api: {} as ApiImpl, host_: new WebHost('1', dir, () => []), lang: () => 'en' }
}

const login = (base: string, headers: Record<string, string> = {}) =>
  fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1', ...headers }, body: JSON.stringify({ password: 'test password 123' }) })

describe('session cookie', () => {
  const servers: Server[] = []
  afterAll(() => servers.forEach((s) => s.close()))
  const start = async (extra: object) => {
    const s = await startWebServer({ ...fixture(), ...extra })
    servers.push(s)
    return s
  }

  it('plain HTTP: no Secure flag, and a client cannot ask for one without a trusted proxy', async () => {
    const s = await start({})
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
    const r = await login(base, { 'x-forwarded-proto': 'https' })
    expect(r.status).toBe(200)
    expect(r.headers.get('set-cookie')).not.toMatch(/Secure/)
    expect(r.headers.get('strict-transport-security')).toBeNull()
  })

  it('HTTPS: Secure cookie and HSTS', async () => {
    const s = await start({ tls: { cert, key } })
    const port = (s.address() as AddressInfo).port
    const res = await new Promise<{ status: number; cookie: string; hsts?: string }>((resolve, reject) => {
      const req = httpsRequest(
        { host: '127.0.0.1', port, path: '/auth/login', method: 'POST', ca: readFileSync(cert), servername: 'localhost', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1' } },
        (r) => {
          r.resume()
          resolve({ status: r.statusCode!, cookie: String(r.headers['set-cookie'] ?? ''), hsts: r.headers['strict-transport-security'] as string | undefined })
        }
      )
      req.on('error', reject)
      req.end(JSON.stringify({ password: 'test password 123' }))
    })
    expect(res.status).toBe(200)
    expect(res.cookie).toMatch(/; Secure/)
    expect(res.cookie).toMatch(/HttpOnly/)
    expect(res.hsts).toMatch(/max-age=/)
  })

  it('behind a proxy on this machine: Secure when the proxy says HTTPS', async () => {
    const s = await start({ trustProxy: true })
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
    expect((await login(base, { 'x-forwarded-proto': 'https' })).headers.get('set-cookie')).toMatch(/; Secure/)
    expect((await login(base, { 'x-forwarded-proto': 'http' })).headers.get('set-cookie')).not.toMatch(/Secure/)
  })

  it('the login rate limit keys on the address the proxy saw, not on what the client wrote', async () => {
    const s = await start({ trustProxy: true })
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
    const bad = (xff: string) => fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1', 'x-forwarded-for': xff }, body: JSON.stringify({ password: 'wrong' }) })
    // the attacker changes the first entry every time; the proxy-appended last entry stays the same
    for (let i = 0; i < 5; i++) expect((await bad(`10.0.0.${i}, 198.51.100.7`)).status).toBe(401)
    expect((await bad('10.9.9.9, 198.51.100.7')).status).toBe(429)
  })

  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address
  it.skipIf(!lan)('ignores X-Forwarded-* from a client that is not on this machine', async () => {
    const s = await start({ host: '0.0.0.0', trustProxy: true })
    const base = `http://${lan}:${(s.address() as AddressInfo).port}`
    const r = await login(base, { 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' })
    expect(r.status).toBe(200)
    expect(r.headers.get('set-cookie')).not.toMatch(/Secure/)
  })
})
