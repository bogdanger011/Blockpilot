// "Server 24/7" wizard core. Unit checks always; the real install over SSH runs with
// CC_SSH=1 CC_SSH_KEY=<private key> [CC_SSH_HOST=127.0.0.1 CC_SSH_PORT=2222 CC_SSH_USER=ubuntu] (needs `npm run server:build`).
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { explainSshError, installOnVps, normalizeKey, openPanelTunnel, packageFiles, panelPort, readPrivateKey, resetPanelPassword, validateTarget } from '../src/main/core/VpsInstaller'

describe('VPS installer: input checks', () => {
  it('validates host, user, port and credentials', () => {
    expect(() => validateTarget({ host: '140.238.1.2', port: 22, user: 'ubuntu', keyPath: '/k' })).not.toThrow()
    expect(() => validateTarget({ host: 'my-vps.example.com', port: 22, user: 'root', password: 'x' })).not.toThrow()
    expect(() => validateTarget({ host: '1.2.3.4; rm -rf /', port: 22, user: 'ubuntu', keyPath: '/k' })).toThrow()
    expect(() => validateTarget({ host: '1.2.3.4', port: 22, user: 'ubuntu$(id)', keyPath: '/k' })).toThrow()
    expect(() => validateTarget({ host: '1.2.3.4', port: 0, user: 'ubuntu', keyPath: '/k' })).toThrow()
    expect(() => validateTarget({ host: '1.2.3.4', port: 22, user: 'ubuntu' })).toThrow()
  })

  it('accepts only private key files', async () => {
    const d = mkdtempSync(join(tmpdir(), 'bp-key-'))
    writeFileSync(join(d, 'ok.key'), '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n')
    writeFileSync(join(d, 'pub.pub'), 'ssh-rsa AAAAB3Nza user@host\n')
    writeFileSync(join(d, 'notes.txt'), 'hello')
    writeFileSync(join(d, 'big.key'), 'x'.repeat(40_000))
    await expect(readPrivateKey(join(d, 'ok.key'))).resolves.toBeInstanceOf(Buffer)
    await expect(readPrivateKey(join(d, 'pub.pub'))).rejects.toThrow(/публичный|public/i)
    await expect(readPrivateKey(join(d, 'notes.txt'))).rejects.toThrow()
    await expect(readPrivateKey(join(d, 'big.key'))).rejects.toThrow()
    await expect(readPrivateKey(join(d, 'missing.key'))).rejects.toThrow()
  })

  it('converts PKCS#8 keys (what Oracle saves) to PKCS#1 / SEC1', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    expect(normalizeKey(Buffer.from(rsa)).key.toString()).toMatch(/BEGIN RSA PRIVATE KEY/)
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    expect(normalizeKey(Buffer.from(ec)).key.toString()).toMatch(/BEGIN EC PRIVATE KEY/)
    const enc = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'pw' }) as string
    expect(() => normalizeKey(Buffer.from(enc))).toThrow(/passphrase/)
    expect(normalizeKey(Buffer.from(enc), 'pw').key.toString()).toMatch(/BEGIN RSA PRIVATE KEY/)
    const openssh = Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n')
    expect(normalizeKey(openssh).key).toBe(openssh)
  })

  it('explains common SSH errors in plain words', () => {
    expect(explainSshError(Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' }))).toMatch(/ubuntu/)
    expect(explainSshError(Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout' }))).toMatch(/Running/)
    expect(explainSshError(new Error('connect ECONNREFUSED 1.2.3.4:22'))).toMatch(/SSH/)
  })

  it('reads the panel port from new and old saved addresses', () => {
    expect(panelPort('http://127.0.0.1:8080')).toBe(8080)
    expect(panelPort('http://140.238.1.2:9000/')).toBe(9000)
    expect(panelPort(undefined)).toBe(8080)
  })

  it('refuses a package without the install files', async () => {
    await expect(packageFiles(mkdtempSync(join(tmpdir(), 'bp-pkg-')))).rejects.toThrow()
  })
})

const RUN = process.env.CC_SSH === '1' && !!process.env.CC_SSH_KEY
describe.skipIf(!RUN)('VPS installer over real SSH', () => {
  const target = {
    host: process.env.CC_SSH_HOST ?? '127.0.0.1',
    port: Number(process.env.CC_SSH_PORT ?? 2222),
    user: process.env.CC_SSH_USER ?? 'ubuntu',
    keyPath: process.env.CC_SSH_KEY
  }
  let pinned = ''
  it('installs BlockPilot 24/7, returns the panel password, panel answers', async () => {
    const lines: string[] = []
    const r = await installOnVps(target, { packageDir: join(__dirname, '..', 'out', 'server'), onFingerprint: (f) => (pinned = f), log: (l, s) => lines.push(`${s ?? ''} ${l}`) })
    console.log(lines.join('\n'))
    console.log(r)
    expect(pinned).toMatch(/^SHA256:/)
    expect(r.password).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/)
    expect(r.reachable).toBe(true)
    expect(r.panelUrl).toBe('http://127.0.0.1:8080')
    // not reachable from outside any more: only through SSH
    await expect(fetch(`http://${target.host}:8080/login`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow()
    const tun = await openPanelTunnel(target, pinned, panelPort(r.panelUrl))
    const login = await fetch(tun.url + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1' }, body: JSON.stringify({ password: r.password }) })
    expect(login.status).toBe(200)
    tun.close()
  }, 600_000)

  it('updates in place (no new password), resets the password, pins the host key', async () => {
    const r = await installOnVps(target, { packageDir: join(__dirname, '..', 'out', 'server'), pinned, onFingerprint: () => undefined, log: () => undefined })
    expect(r.password).toBeUndefined()
    const pw = await resetPanelPassword(target, pinned)
    expect(pw).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/)
    await new Promise((res) => setTimeout(res, 300))
    const tun = await openPanelTunnel(target, pinned, panelPort(r.panelUrl))
    const login = await fetch(tun.url + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-blockpilot': '1' }, body: JSON.stringify({ password: pw }) })
    expect(login.status).toBe(200)
    tun.close()
    await expect(resetPanelPassword(target, 'SHA256:somethingelse')).rejects.toThrow(/HOSTKEY/)
  }, 600_000)

  it('explains a wrong key in plain words', async () => {
    const d = mkdtempSync(join(tmpdir(), 'bp-wrongkey-'))
    const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    writeFileSync(join(d, 'wrong.key'), wrong)
    await expect(resetPanelPassword({ ...target, keyPath: join(d, 'wrong.key') }, undefined)).rejects.toThrow(/не принял ключ/)
  }, 60_000)
})

describe('install failures in plain words', () => {
  it('explains the package lock, no internet, no disk and a dropped connection', async () => {
    const { explainInstallFailure, readPrivateKey } = await import('../src/main/core/VpsInstaller')
    expect(explainInstallFailure(100, 'E: Could not get lock /var/lib/dpkg/lock-frontend')).toMatch(/обновления/)
    expect(explainInstallFailure(6, 'curl: (6) Could not resolve host: nodejs.org')).toMatch(/Node\.js/)
    expect(explainInstallFailure(1, 'tar: No space left on device')).toMatch(/место/)
    expect(explainInstallFailure(-1, 'BP_STEP files')).toMatch(/оборвалась/)
    expect(explainInstallFailure(2, 'a\nb\nc\nboom')).toMatch(/код 2.*boom/)
    await expect(readPrivateKey('C:/definitely/not/here/key.key')).rejects.toThrow(/не найден/)
  })
})

describe('game port check after the install', () => {
  it('says open when the listener on the server answers, closed when nothing does', async () => {
    const { checkGamePort } = await import('../src/main/core/VpsInstaller')
    const { createServer } = await import('node:net')
    // "the server": a local listener that answers BP, started by the fake exec like the Python one
    let port = 0
    const fakeOpen = {
      exec: async () => {
        const srv = createServer((c) => c.end('BP'))
        await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()))
        await new Promise((r) => setTimeout(r, 4000))
        srv.close()
        return { code: 0, out: 'BP_PORT_LISTEN\nBP_PORT_HIT\n' }
      }
    }
    port = 40000 + Math.floor(Math.random() * 20000)
    expect(await checkGamePort(fakeOpen, '127.0.0.1', '', port)).toBe(true)
    const fakeClosed = { exec: async () => ({ code: 0, out: 'BP_PORT_LISTEN\nBP_PORT_NOHIT\n' }) }
    expect(await checkGamePort(fakeClosed, '127.0.0.1', '', 40000 + Math.floor(Math.random() * 20000))).toBe(false)
    const noPython = { exec: async () => ({ code: 0, out: 'BP_NO_PYTHON\n' }) }
    expect(await checkGamePort(noPython, '127.0.0.1', '', 40000 + Math.floor(Math.random() * 20000))).toBeUndefined()
  }, 30_000)
})
