// Mod and plugin security check: known malware indicators inside jars (also hidden in byte arrays and nested
// jars), executables, the remote-code heuristic, Modrinth verification, trust, and the start-time block.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import yazl from 'yazl'
import { ModScanner, byteArrayStrings, hostFindings, inspectJar } from '../src/main/core/ModScanner'
import { openZip } from '../src/main/core/zip'
import { configureEnv, env } from '../src/main/core/env'
import { CraftCore } from '../src/main/CraftCore'

const roots: string[] = []
const realFetch = env.fetch
afterAll(() => {
  configureEnv({ fetch: realFetch })
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }))
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'bp-modsec-'))
  roots.push(d)
  return d
}

/** Bytecode of `new byte[]{…}` for a string: dup, index, bipush value, bastore per byte. */
function byteArrayCode(s: string): Buffer {
  const out: number[] = [0xca, 0xfe, 0xba, 0xbe, 0x10, s.length, 0xbc, 0x08]
  ;[...s].forEach((c, i) => out.push(0x59, 0x10, i, 0x10, c.charCodeAt(0), 0x54))
  return Buffer.from(out)
}

function jarBuffer(files: Record<string, string | Buffer>): Promise<Buffer> {
  const z = new yazl.ZipFile()
  for (const [n, c] of Object.entries(files)) z.addBuffer(Buffer.isBuffer(c) ? c : Buffer.from(c), n)
  z.end()
  return new Promise((res) => {
    const chunks: Buffer[] = []
    z.outputStream.on('data', (c: Buffer) => chunks.push(c)).on('end', () => res(Buffer.concat(chunks)))
  })
}

async function jar(path: string, files: Record<string, string | Buffer>): Promise<string> {
  writeFileSync(path, await jarBuffer(files))
  return path
}

async function inspect(files: Record<string, string | Buffer>) {
  const z = await openZip(await jar(join(tmp(), 'x.jar'), files))
  try {
    return await inspectJar(z)
  } finally {
    z.close()
  }
}

const CLEAN = { 'fabric.mod.json': '{"id":"clean"}', 'com/example/Clean.class': 'CAFEBABE java/lang/Object hello world' }

describe('looking inside jars', () => {
  it('reads strings a class builds from byte arrays (how fractureiser hid its server)', () => {
    expect(byteArrayStrings(byteArrayCode('85.217.144.130'))).toContain('85.217.144.130')
    expect(byteArrayStrings(Buffer.from('plain text without bytecode'))).toEqual([])
  })

  it('a clean mod has no findings', async () => {
    expect(await inspect(CLEAN)).toEqual([])
  })

  it('finds known malware addresses as text and hidden in byte arrays', async () => {
    const plain = await inspect({ ...CLEAN, 'a/B.class': 'CAFEBABE connect files-8ie.pages.dev' })
    expect(plain).toEqual([expect.objectContaining({ kind: 'ioc', level: 'danger' })])
    const hidden = await inspect({ ...CLEAN, 'dev/neko/Utility.class': byteArrayCode('85.217.144.130') })
    expect(hidden[0]).toMatchObject({ kind: 'ioc', level: 'danger' })
    expect(hidden[0].detail).toMatch(/скрытый.*dev\/neko\/Utility\.class/)
  })

  it('looks into jars nested in jars', async () => {
    const inner = await jarBuffer({ 'evil/Stage0.class': byteArrayCode('107.189.3.101') })
    const f = await inspect({ ...CLEAN, 'META-INF/jars/lib.jar': inner })
    expect(f[0].detail).toMatch(/META-INF\/jars\/lib\.jar → evil\/Stage0\.class/)
  })

  it('a Windows executable or script inside a mod is dangerous; native libraries are not', async () => {
    expect((await inspect({ ...CLEAN, 'payload/update.exe': 'MZ' }))[0]).toMatchObject({ kind: 'executable', level: 'danger' })
    expect(await inspect({ ...CLEAN, 'natives/libasyncProfiler.so': 'ELF', 'natives/jinput.dll': 'MZ' })).toEqual([])
  })

  it('code that downloads and runs other code is suspicious (not dangerous)', async () => {
    const f = await inspect({ ...CLEAN, 'x/Loader.class': 'CAFEBABE java/net/URLClassLoader defineClass java/net/URL openConnection' })
    expect(f).toEqual([expect.objectContaining({ kind: 'remote-code', level: 'suspicious' })])
  })
})

describe('traces on this machine', () => {
  it('reports files known malware leaves behind', () => {
    const d = tmp()
    writeFileSync(join(d, 'libWebGL64.jar'), 'x')
    expect(hostFindings([join(d, 'libWebGL64.jar'), join(d, 'nothing.jar')])).toHaveLength(1)
  })
})

describe('checking a server', () => {
  let modrinth: Record<string, { project_id: string }> = {}
  let online = true
  beforeEach(() => {
    modrinth = {}
    online = true
    configureEnv({
      fetch: (async (input: string) => {
        if (!online) throw new Error('offline')
        if (String(input).endsWith('/version_files')) return new Response(JSON.stringify(modrinth), { headers: { 'Content-Type': 'application/json' } })
        return new Response('', { status: 404 })
      }) as typeof fetch
    })
  })

  async function serverDir() {
    const dir = tmp()
    mkdirSync(join(dir, 'mods'))
    mkdirSync(join(dir, 'plugins'))
    await jar(join(dir, 'mods', 'clean.jar'), CLEAN)
    await jar(join(dir, 'mods', 'loader.jar'), { 'x/L.class': 'java/net/URLClassLoader defineClass java/net/URL openConnection' })
    await jar(join(dir, 'plugins', 'evil.jar'), { 'plugin.yml': 'name: Evil', 'e/E.class': byteArrayCode('85.217.144.130') })
    writeFileSync(join(dir, 'mods', 'notes.txt'), 'not a jar')
    return dir
  }
  const sha = (b: Buffer) => createHash('sha1').update(b).digest('hex')

  it('marks Modrinth files verified, keeps unknown ones visible and finds the infected one', async () => {
    const dir = await serverDir()
    const { readFileSync } = await import('node:fs')
    modrinth[sha(readFileSync(join(dir, 'mods', 'clean.jar')))] = { project_id: 'P1' }
    modrinth[sha(readFileSync(join(dir, 'mods', 'loader.jar')))] = { project_id: 'P2' }
    const sc = new ModScanner(join(tmp(), 'cache.json'))
    const r = await sc.scan('s', { dir, folders: ['mods', 'plugins'], trusted: [] }, { online: true })
    const by = Object.fromEntries(r.items.map((i) => [i.fileName, i]))
    expect(r.items).toHaveLength(3)
    expect(by['clean.jar'].risk).toBe('verified')
    // a Modrinth file that loads libraries is fine (common for library loaders)
    expect(by['loader.jar'].risk).toBe('verified')
    expect(by['evil.jar'].risk).toBe('danger')
    expect(ModScanner.blocking(r).map((i) => i.fileName)).toEqual(['evil.jar'])
    expect(r.modrinth).toBe('ok')
  })

  it('without Modrinth only the local check runs; the loader stays suspicious', async () => {
    const dir = await serverDir()
    online = false
    const r = await new ModScanner(join(tmp(), 'cache.json')).scan('s', { dir, folders: ['mods', 'plugins'], trusted: [] }, { online: true })
    expect(r.modrinth).toBe('offline')
    expect(r.items.find((i) => i.fileName === 'loader.jar')?.risk).toBe('suspicious')
    expect(r.items.find((i) => i.fileName === 'clean.jar')?.risk).toBe('unknown')
  })

  it('a trusted or disabled file does not block', async () => {
    const dir = await serverDir()
    const sc = new ModScanner(join(tmp(), 'cache.json'))
    const r1 = await sc.scan('s', { dir, folders: ['mods', 'plugins'], trusted: [] }, { online: false })
    const evil = r1.items.find((i) => i.fileName === 'evil.jar')!
    const r2 = await sc.scan('s', { dir, folders: ['mods', 'plugins'], trusted: [evil.sha1] }, { online: false })
    expect(ModScanner.blocking(r2)).toEqual([])
    const { renameSync } = await import('node:fs')
    renameSync(join(dir, 'plugins', 'evil.jar'), join(dir, 'plugins', 'evil.jar.disabled'))
    expect(ModScanner.blocking(await sc.scan('s', { dir, folders: ['mods', 'plugins'], trusted: [] }, { online: false }))).toEqual([])
  })

  it('remembers results per file (a second scan does not re-read unchanged jars)', async () => {
    const dir = await serverDir()
    const cache = join(tmp(), 'cache.json')
    await new ModScanner(cache).scan('s', { dir, folders: ['mods'], trusted: [] }, { online: false })
    const { readFileSync } = await import('node:fs')
    expect(Object.keys(JSON.parse(readFileSync(cache, 'utf8')))).toHaveLength(2)
  })
})

describe('starting a server with an infected plugin', () => {
  it('is blocked — also for automatic starts — until the file is gone or trusted by the owner', async () => {
    configureEnv({ fetch: (async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })) as typeof fetch })
    const base = tmp()
    const dir = join(base, 'servers', 'Main')
    mkdirSync(join(dir, 'plugins'), { recursive: true })
    writeFileSync(join(dir, 'paper.jar'), 'JAR')
    writeFileSync(join(dir, 'eula.txt'), 'eula=true')
    await jar(join(dir, 'plugins', 'evil.jar'), { 'plugin.yml': 'name: Evil', 'e/E.class': byteArrayCode('85.217.144.130') })
    const core = new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: () => undefined })
    const s = await core.addServer({ name: 'Main', directory: dir, jarFile: 'paper.jar', javaPath: 'java', memoryMaxGB: 1, type: 'paper', version: '1.21.4', autoRcon: false })
    await expect(core.startServer(s.config.id)).rejects.toThrow(/\[MODSEC\].*evil\.jar/)
    await expect(core.startServer(s.config.id, { skipModCheck: true, by: 'watchdog' })).rejects.toThrow(/\[MODSEC\]/)
    // RELOAD goes through the same start, not around it
    await expect(core.restartServer(s.config.id)).rejects.toThrow(/\[MODSEC\]/)
    const report = await core.modSecurityScan(s.config.id)
    const evil = report.items.find((i) => i.fileName === 'evil.jar')!
    expect(evil.risk).toBe('danger')
    await core.trustJar(s.config.id, evil.sha1, true)
    expect(ModScanner.blocking(await core.modSecurityScan(s.config.id))).toEqual([])
    // the trust is stored with the server and survives a restart of BlockPilot
    const again = new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: () => undefined })
    expect(again.server(s.config.id).config.trustedJars).toEqual([evil.sha1])
  })
})

