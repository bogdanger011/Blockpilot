import { afterEach, describe, expect, it } from 'vitest'
import { createWriteStream, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yazl from 'yazl'
import { downloadModpack, inspectMrpack, installMrpack, modpackVersions, packTarget, type MrpackIndex } from '../src/main/core/Modpack'
import { env } from '../src/main/core/env'

function makePack(index: Partial<MrpackIndex>, extra: Record<string, string> = {}): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'mrpack-'))
  const out = join(dir, 'test.mrpack')
  const z = new yazl.ZipFile()
  z.addBuffer(Buffer.from(JSON.stringify({ formatVersion: 1, game: 'minecraft', versionId: '1.0', name: 'Test', files: [], dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.14' }, ...index })), 'modrinth.index.json')
  for (const [n, c] of Object.entries(extra)) z.addBuffer(Buffer.from(c), n)
  z.end()
  return new Promise((res) => z.outputStream.pipe(createWriteStream(out)).on('close', () => res(out)))
}
const file = (path: string, url = 'https://cdn.modrinth.com/data/x/y.jar', server = 'required') => ({ path, hashes: { sha1: 'a'.repeat(40) }, env: { client: 'required', server }, downloads: [url], fileSize: 10 })

describe('mrpack', () => {
  it('detects core and loader versions', () => {
    expect(packTarget({ dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.14' } } as unknown as MrpackIndex)).toEqual({ type: 'fabric', mcVersion: '1.21.1', loaderVersion: '0.16.14' })
    expect(packTarget({ dependencies: { minecraft: '1.21.1', neoforge: '21.1.77' } } as unknown as MrpackIndex).type).toBe('neoforge')
    expect(packTarget({ dependencies: { minecraft: '1.20.1', forge: '47.2.0' } } as unknown as MrpackIndex)).toMatchObject({ type: 'forge', loaderVersion: '47.2.0' })
    expect(() => packTarget({ dependencies: { minecraft: '1.21.1', 'quilt-loader': '0.26' } } as unknown as MrpackIndex)).toThrow(/Quilt/)
  })
  it('counts server and client-only files', async () => {
    const p = await makePack({ files: [file('mods/a.jar'), file('mods/sodium.jar', undefined, 'unsupported')] })
    expect(await inspectMrpack(p)).toMatchObject({ name: 'Test', type: 'fabric', serverFiles: 1, clientOnly: 1 })
  })
  it('refuses path traversal, foreign hosts and missing hashes before downloading anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'srv-'))
    await expect(installMrpack(await makePack({ files: [file('../../evil.jar')] }), dir, () => {})).rejects.toThrow(/Небезопасный путь/)
    await expect(installMrpack(await makePack({ files: [file('mods/a.jar', 'https://evil.example.com/a.jar')] }), dir, () => {})).rejects.toThrow(/неразрешённого адреса/)
    await expect(installMrpack(await makePack({ files: [{ ...file('mods/a.jar'), hashes: {} }] }), dir, () => {})).rejects.toThrow(/контрольной суммы/)
    expect(readdirSync(dir)).toEqual([])
  })
  it('server-overrides override overrides', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'srv-'))
    await installMrpack(await makePack({}, { 'overrides/config/a.toml': 'from-overrides', 'server-overrides/config/a.toml': 'from-server', 'client-overrides/options.txt': 'client' }), dir, () => {})
    expect(readFileSync(join(dir, 'config/a.toml'), 'utf8')).toBe('from-server')
    expect(existsSync(join(dir, 'options.txt'))).toBe(false)
  })
})

// CC_REAL_MRPACK=<path to a .mrpack> — full import through CraftCore + first start (network, Java 21)
const REAL = process.env.CC_REAL_MRPACK
describe.runIf(!!REAL && existsSync(REAL ?? ''))('real modpack import', () => {
  it('creates and starts a server from the pack', async () => {
    const { CraftCore } = await import('../src/main/CraftCore')
    const { configureEnv } = await import('../src/main/core/env')
    const { rm } = await import('node:fs/promises')
    configureEnv({ trash: (p) => rm(p, { recursive: true, force: true }) })
    const base = process.env.CC_TEST_DIR ?? mkdtempSync(join(tmpdir(), 'packcore-'))
    const phases: string[] = []
    const core = new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: (e, p: any) => { if (e === 'progress' && p.phase) phases.push(p.phase) } })
    const s = await core.createServer({ type: 'fabric', version: '', javaPath: process.env.CC_JAVA21 ?? 'java', acceptEula: true, autoRcon: true, startAfter: true, modpack: { path: REAL } }, 't1')
    expect(s.config.type).toBe('fabric')
    expect(s.config.version).toBe('1.21.1')
    const srv = core.server(s.config.id)
    const deadline = Date.now() + 240_000
    while (srv.state.status !== 'online' && srv.state.status !== 'crashed' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000))
    console.log('phases:', [...new Set(phases)].slice(-6).join(' | '), '| status', srv.state.status, '| mods', readdirSync(join(srv.dir, 'mods')).length)
    if (srv.state.status !== 'online') console.log('LOG:\n' + srv.getLogs().slice(-25).map((l) => l.text).join('\n'), '\nDIAG:', JSON.stringify(srv.state.diagnosis))
    expect(srv.state.status).toBe('online')
    await core.shutdown()
  }, 600_000)
})

// CC_REAL_PACK=<server dir with mods> — export a client pack and install it back
const SRV = process.env.CC_REAL_PACK
describe.runIf(!!SRV && existsSync(SRV ?? ''))('client pack export (network)', () => {
  it('references Modrinth mods by hash, bundles the rest, and installs back', async () => {
    const { buildClientPack } = await import('../src/main/core/ClientPack')
    const { ModScanner } = await import('../src/main/core/ModDoctor')
    const out = join(mkdtempSync(join(tmpdir(), 'cp-')), 'friend.mrpack')
    const res = await buildClientPack({ dir: SRV!, type: 'fabric', version: '1.21.1', jarFile: 'fabric-server-launch.jar', name: 'DuoSoul', address: '1.2.3.4:25565' }, out, new ModScanner())
    console.log(JSON.stringify({ ...res, path: undefined }))
    expect(res.loader).toBe('fabric 0.20.1')
    expect(res.fromModrinth).toBeGreaterThan(40)
    expect(res.bundled).toContain('duosoul-1.0.0.jar')
    const info = await inspectMrpack(out)
    expect(info).toMatchObject({ mcVersion: '1.21.1', loaderVersion: '0.20.1', type: 'fabric' })
    const dest = mkdtempSync(join(tmpdir(), 'friend-'))
    await installMrpack(out, dest, () => {})
    expect(readdirSync(join(dest, 'mods')).length).toBe(res.fromModrinth + res.bundled.length)
  }, 300_000)
})

describe('modpack versions', () => {
  const realFetch = env.fetch
  afterEach(() => (env.fetch = realFetch))
  const ver = (id: string, loaders: string[], type = 'release', file = `${id}.mrpack`) => ({
    id,
    name: id,
    version_number: id,
    version_type: type,
    game_versions: ['1.21.1'],
    loaders,
    date_published: '2026-01-01T00:00:00Z',
    files: [{ url: `https://cdn.modrinth.com/${file}`, filename: file, primary: true, hashes: { sha512: 'x' } }]
  })
  const serve = (list: unknown[]) => (env.fetch = (async () => new Response(JSON.stringify(list))) as typeof fetch)

  it('lists only versions that can run as a server', async () => {
    serve([ver('b', ['fabric'], 'beta'), ver('q', ['quilt']), ver('zip', ['forge'], 'release', 'pack.zip'), ver('a', ['fabric', 'quilt'])])
    expect(await modpackVersions('p')).toMatchObject([{ id: 'b', type: 'beta' }, { id: 'a', loaders: ['fabric'] }])
  })
  it('refuses a version that is not offered instead of installing another one', async () => {
    serve([ver('a', ['fabric'])])
    await expect(downloadModpack('p', () => {}, 'gone')).rejects.toThrow(/удалена/)
  })
})
