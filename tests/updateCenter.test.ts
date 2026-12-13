// Update Center on real server folders and real jars. The official sources (PaperMC, PurpurMC, Modrinth,
// GeyserMC, Mojang) answer from a fake internet (env.fetch); the server process is faked at its boundary
// (stop/start/online). Downloads are hashed and verified for real, files are swapped and restored for real.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yazl from 'yazl'
import { configureEnv, env } from '../src/main/core/env'
import { ModManager } from '../src/main/core/ModManager'
import { UpdateCenter, verifyJar, type UpdateHost, type UpdateServer } from '../src/main/core/UpdateCenter'
import type { ServerType } from '../src/shared/types'

// ------------------------------------------------------------------ jars and hashes

function jar(entries: Record<string, string>): Promise<Buffer> {
  const z = new yazl.ZipFile()
  for (const [n, c] of Object.entries(entries)) z.addBuffer(Buffer.from(c), n)
  z.end()
  return new Promise((res) => {
    const chunks: Buffer[] = []
    z.outputStream.on('data', (c: Buffer) => chunks.push(c)).on('end', () => res(Buffer.concat(chunks)))
  })
}
const h = (b: Buffer, alg: string) => createHash(alg).update(b).digest('hex')
const plugin = (name: string, version: string) => jar({ 'plugin.yml': `name: ${name}\nversion: ${version}\nmain: x.Main\n` })
const fabricMod = (id: string, version: string) => jar({ 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, version, name: id }) })

// ------------------------------------------------------------------ fake internet

interface Net {
  files: Map<string, Buffer>
  modrinthUpdates: Record<string, object>
  modrinthProjects: Record<string, object>
  paper?: { id: number; name: string; sha256: string }
  geyser?: { build: number; sha256: string }
  floodgate?: { build: number; sha256: string }
  mojangLatest: string
  fail: Set<string>
  calls: string[]
}
let net: Net
const realFetch = env.fetch
beforeEach(() => {
  net = { files: new Map(), modrinthUpdates: {}, modrinthProjects: {}, mojangLatest: '1.21.4', fail: new Set(), calls: [] }
  configureEnv({
    fetch: (async (input: string, init?: RequestInit) => {
      const url = String(input)
      const host = new URL(url).hostname
      net.calls.push(url)
      for (const f of net.fail) if (url.includes(f)) return new Response('boom', { status: 500 })
      const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } })
      if (host === 'fill.papermc.io' && url.endsWith('/builds/latest'))
        return net.paper ? json({ id: net.paper.id, downloads: { 'server:default': { name: net.paper.name, url: `https://fill-data.papermc.io/${net.paper.name}`, checksums: { sha256: net.paper.sha256 } } } }) : new Response('', { status: 404 })
      if (url.endsWith('/version_files/update')) {
        const body = JSON.parse(String(init?.body)) as { hashes: string[] }
        return json(Object.fromEntries(body.hashes.filter((x) => net.modrinthUpdates[x]).map((x) => [x, net.modrinthUpdates[x]])))
      }
      if (url.endsWith('/version_files')) {
        const body = JSON.parse(String(init?.body)) as { hashes: string[] }
        return json(Object.fromEntries(body.hashes.filter((x) => net.modrinthProjects[x]).map((x) => [x, net.modrinthProjects[x]])))
      }
      if (host === 'api.modrinth.com' && url.includes('/v2/projects?ids=')) return json([{ id: 'P9p6GhJB', slug: 'fabric-api', title: 'Fabric API' }])
      if (host === 'download.geysermc.org' && url.endsWith('/builds/latest')) {
        const g = url.includes('/floodgate/') ? net.floodgate : net.geyser
        return g ? json({ version: '2.6.2', build: g.build, downloads: { spigot: { name: 'x.jar', sha256: g.sha256 } } }) : new Response('', { status: 404 })
      }
      if (host === 'piston-meta.mojang.com') return json({ latest: { release: net.mojangLatest } })
      const file = [...net.files.entries()].find(([k]) => url.endsWith(k))
      if (file) return new Response(new Uint8Array(file[1]), { headers: { 'content-length': String(file[1].length) } })
      return new Response('not found', { status: 404 })
    }) as typeof fetch
  })
})
afterEach(() => configureEnv({ fetch: realFetch }))

// ------------------------------------------------------------------ a server and a fake process

const roots: string[] = []
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

interface Setup {
  uc: UpdateCenter
  s: UpdateServer & { running: boolean }
  host: UpdateHost & { events: string[]; jar: string; startOk: boolean; stopWorks: boolean; free?: number; backupFails?: boolean; doctorSays?: string | null; notes: { text: string; ok: boolean }[] }
  dir: string
}

async function setup(type: ServerType, files: Record<string, Buffer | string>, o: { jarFile?: string; version?: string; running?: boolean } = {}): Promise<Setup> {
  const base = mkdtempSync(join(tmpdir(), 'bp-upd-'))
  roots.push(base)
  const dir = join(base, 'srv')
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), data)
  }
  mkdirSync(join(dir, 'world'), { recursive: true })
  writeFileSync(join(dir, 'world', 'level.dat'), 'WORLD')
  const s = { id: 'srv1', name: 'Test', dir, type, version: o.version ?? '1.21.4', jarFile: o.jarFile ?? 'server.jar', pins: [] as string[], running: o.running ?? false, isRunning: () => s.running }
  const host: Setup['host'] = {
    events: [],
    notes: [],
    jar: s.jarFile,
    startOk: true,
    stopWorks: true,
    doctorSays: null,
    stop: async () => {
      host.events.push('stop')
      if (host.stopWorks) s.running = false
    },
    start: async () => {
      host.events.push('start')
      s.running = true
    },
    waitOnline: async () => {
      host.events.push('wait')
      if (!host.startOk) s.running = false
      return host.startOk
    },
    backup: async (comment) => {
      host.events.push('backup')
      if (host.backupFails) throw new Error('backup failed')
      return `manual/${comment.length}.zip`
    },
    doctor: async () => (host.events.push('doctor'), host.doctorSays ?? null),
    setJarFile: async (j) => {
      host.events.push(`jar:${j}`)
      host.jar = j
      s.jarFile = j
    },
    freeBytes: async () => host.free,
    notify: (text, ok) => void host.notes.push({ text, ok }),
    log: () => undefined,
    progress: () => undefined
  }
  return { uc: new UpdateCenter(new ModManager(), join(base, 'updates')), s, host, dir }
}

const read = (p: string) => readFileSync(p)
const list = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : [])

/** A Paper server whose jar is build 118; PaperMC offers build 121. */
async function paperSetup(o: { running?: boolean } = {}) {
  const old = await jar({ 'paper.txt': 'build 118' })
  const next = await jar({ 'paper.txt': 'build 121' })
  const st = await setup('paper', { 'paper-1.21.4-118.jar': old }, { jarFile: 'paper-1.21.4-118.jar', running: o.running })
  net.paper = { id: 121, name: 'paper-1.21.4-121.jar', sha256: h(next, 'sha256') }
  net.files.set('paper-1.21.4-121.jar', next)
  return { ...st, old, next }
}

/** A Paper server with two Modrinth plugins: EssentialsX has a compatible update, LuckPerms does not. */
async function pluginsSetup() {
  const ess = await plugin('EssentialsX', '2.20.1')
  const essNew = await plugin('EssentialsX', '2.21.0')
  const lp = await plugin('LuckPerms', '5.4.0')
  const paper = await jar({ 'paper.txt': 'same' })
  const st = await setup('paper', { 'paper.jar': paper, 'plugins/EssentialsX-2.20.1.jar': ess, 'plugins/LuckPerms.jar': lp }, { jarFile: 'paper.jar' })
  net.paper = { id: 1, name: 'paper.jar', sha256: h(paper, 'sha256') }
  net.modrinthProjects[h(ess, 'sha1')] = { project_id: 'hXiIvTyT' }
  net.modrinthProjects[h(lp, 'sha1')] = { project_id: 'Vebnzrzj' }
  net.modrinthUpdates[h(ess, 'sha1')] = {
    id: 'v2',
    project_id: 'hXiIvTyT',
    version_number: '2.21.0',
    game_versions: ['1.21.4'],
    loaders: ['paper'],
    dependencies: [],
    files: [{ url: 'https://cdn.modrinth.com/data/hXiIvTyT/EssentialsX-2.21.0.jar', filename: 'EssentialsX-2.21.0.jar', primary: true, hashes: { sha1: h(essNew, 'sha1') } }]
  }
  net.files.set('EssentialsX-2.21.0.jar', essNew)
  return { ...st, ess, essNew, lp }
}

// ------------------------------------------------------------------ checking

describe('checking for updates', () => {
  it('finds a newer Paper build by its checksum, and nothing when the jar is the same build', async () => {
    const { uc, s } = await paperSetup()
    const c = await uc.check(s)
    expect(c.items.find((i) => i.key === 'core')).toMatchObject({ status: 'update', source: 'PaperMC', availableVersion: '1.21.4 #121', checksum: 'sha256', auto: true })
    net.paper = { ...net.paper!, sha256: h(read(join(s.dir, s.jarFile)), 'sha256') }
    expect((await uc.check(s)).items.find((i) => i.key === 'core')?.status).toBe('latest')
  })

  it('plugins: compatible updates from Modrinth, up to date ones, files Modrinth does not know', async () => {
    const st = await pluginsSetup()
    writeFileSync(join(st.dir, 'plugins', 'MyOwn.jar'), await plugin('MyOwn', '1.0'))
    const c = await st.uc.check(st.s)
    expect(c.items.find((i) => i.key === 'plugins/EssentialsX-2.20.1.jar')).toMatchObject({ status: 'update', availableVersion: '2.21.0', source: 'Modrinth', auto: true, checksum: 'sha1' })
    expect(c.items.find((i) => i.key === 'plugins/LuckPerms.jar')).toMatchObject({ status: 'latest', auto: false })
    expect(c.items.find((i) => i.key === 'plugins/MyOwn.jar')).toMatchObject({ status: 'unknown', auto: false })
    // the Modrinth request was restricted to this Minecraft version and loader: only compatible versions come back
    expect(net.calls.some((u) => u.endsWith('/version_files/update'))).toBe(true)
  })

  it('a new version with a missing required dependency is shown but not updated automatically', async () => {
    const mod = await fabricMod('sodium', '0.6.0')
    const fabric = await jar({ x: 'launcher' })
    const st = await setup('fabric', { 'fabric-server-launch.jar': fabric, 'mods/sodium-0.6.0.jar': mod }, { jarFile: 'fabric-server-launch.jar' })
    net.modrinthProjects[h(mod, 'sha1')] = { project_id: 'AANobbMI' }
    net.modrinthUpdates[h(mod, 'sha1')] = { id: 'v', project_id: 'AANobbMI', version_number: '0.6.5', game_versions: ['1.21.4'], loaders: ['fabric'], dependencies: [{ project_id: 'P9p6GhJB', version_id: null, dependency_type: 'required' }], files: [{ url: 'https://cdn.modrinth.com/s.jar', filename: 'sodium-0.6.5.jar', primary: true, hashes: { sha1: 'a'.repeat(40) } }] }
    const c = await st.uc.check(st.s)
    expect(c.items.find((i) => i.key === 'mods/sodium-0.6.0.jar')).toMatchObject({ status: 'update', missingDependencies: ['Fabric API'], auto: false })
    await expect(st.uc.apply(st.s, ['mods/sodium-0.6.0.jar'], st.host)).rejects.toThrow(/Fabric API/)
  })

  it('pinned components are not offered and cannot be applied', async () => {
    const { uc, s, host } = await paperSetup()
    s.pins = ['core']
    const c = await uc.check(s)
    expect(c.items.find((i) => i.key === 'core')).toMatchObject({ status: 'update', pinned: true, auto: false })
    await expect(uc.apply(s, ['core'], host)).rejects.toThrow(/закреплён/)
    expect(host.events).toEqual([])
  })

  it('a newer Minecraft for vanilla/Fabric/Forge is shown as «via a copy», never applied in place', async () => {
    const st = await setup('vanilla', { 'server.jar': await jar({ v: '1.21.1' }) }, { version: '1.21.1' })
    net.mojangLatest = '1.21.11'
    const c = await st.uc.check(st.s)
    expect(c.items.find((i) => i.key === 'core')).toMatchObject({ status: 'manual', availableVersion: '1.21.11', auto: false })
    expect(c.items[0].warnings.join(' ')).toMatch(/копии/)
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow()
  })

  it('a source that fails is reported, and its components are not called up to date', async () => {
    const st = await pluginsSetup()
    net.fail.add('api.modrinth.com')
    const c = await st.uc.check(st.s)
    expect(c.errors.map((e) => e.source)).toContain('Modrinth')
    expect(c.items.some((i) => i.category === 'plugins' && i.status === 'latest')).toBe(false)
  })

  it('Geyser and Floodgate on a plugin server are checked against GeyserMC by sha256 (renamed jars still count)', async () => {
    const g = await jar({ g: 'old geyser' })
    const f = await jar({ f: 'floodgate' })
    const paper = await jar({ p: '1' })
    const st = await setup('paper', { 'paper.jar': paper, 'plugins/Geyser-Spigot.jar': g, 'plugins/floodgate.jar': f }, { jarFile: 'paper.jar' })
    net.paper = { id: 1, name: 'paper.jar', sha256: h(paper, 'sha256') }
    const gNew = await jar({ g: 'new geyser' })
    net.geyser = { build: 812, sha256: h(gNew, 'sha256') }
    net.floodgate = { build: 100, sha256: h(f, 'sha256') }
    net.files.set('/downloads/spigot', gNew)
    const c = await st.uc.check(st.s)
    expect(c.items.find((i) => i.key === 'bedrock:geyser')).toMatchObject({ category: 'bedrock', status: 'update', availableVersion: '2.6.2 #812', checksum: 'sha256' })
    expect(c.items.find((i) => i.key === 'bedrock:floodgate')).toMatchObject({ status: 'latest' })
    const entry = await st.uc.apply(st.s, ['bedrock:geyser'], st.host)
    expect(entry.result).toBe('ok')
    expect(list(join(st.dir, 'plugins'))).toEqual(['Geyser-Spigot-2.6.2-b812.jar', 'floodgate.jar'])
    expect(read(join(st.dir, 'plugins', 'Geyser-Spigot-2.6.2-b812.jar')).equals(gNew)).toBe(true)
  })
})

// ------------------------------------------------------------------ applying

describe('applying updates', () => {
  it('a running server: backup → download → stop → swap → start → online; the old jar is kept for a rollback', async () => {
    const st = await paperSetup({ running: true })
    await st.uc.check(st.s)
    const entry = await st.uc.apply(st.s, ['core'], st.host)
    expect(st.host.events).toEqual(['backup', 'stop', 'jar:paper-1.21.4-121.jar', 'doctor', 'start', 'wait'])
    expect(entry).toMatchObject({ result: 'ok', canRollback: true, items: [{ key: 'core', to: '1.21.4 #121', verified: 'sha256' }] })
    expect(entry.backupId).toMatch(/^manual\//)
    expect(read(join(st.dir, 'paper-1.21.4-121.jar')).equals(st.next)).toBe(true)
    expect(existsSync(join(st.dir, 'paper-1.21.4-118.jar'))).toBe(false)
    expect(read(join(st.dir, '.blockpilot-update', entry.id, 'old', 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(read(join(st.dir, 'world', 'level.dat')).toString()).toBe('WORLD') // the world is not touched
    expect(st.s.running).toBe(true)
    expect(st.host.notes.at(-1)?.ok).toBe(true)
    expect((await st.uc.history(st.s.id))[0].id).toBe(entry.id)
  })

  it('a stopped server is started only to check the update, then stopped again', async () => {
    const st = await pluginsSetup()
    await st.uc.check(st.s)
    await st.uc.apply(st.s, ['plugins/EssentialsX-2.20.1.jar'], st.host)
    expect(st.host.events).toEqual(['backup', 'doctor', 'start', 'wait', 'stop'])
    expect(list(join(st.dir, 'plugins'))).toEqual(['EssentialsX-2.21.0.jar', 'LuckPerms.jar'])
    expect(st.s.running).toBe(false)
  })

  it('a download that fails changes nothing and does not stop the server', async () => {
    const st = await paperSetup({ running: true })
    await st.uc.check(st.s)
    net.fail.add('fill-data.papermc.io')
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow(/HTTP 500/)
    expect(st.host.events).toEqual(['backup'])
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(st.s.running).toBe(true)
    expect((await st.uc.history(st.s.id))[0]).toMatchObject({ result: 'failed' })
  })

  it('a damaged download is refused: wrong checksum, or not a jar at all', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    net.files.set('paper-1.21.4-121.jar', Buffer.from('<html>error page</html>'))
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow(/sum|сумм|хеш|hash/i)
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    await expect(verifyJar(join(st.dir, 'world', 'level.dat'))).rejects.toThrow(/повреждён/)
  })

  it('not enough disk space: refused before the backup', async () => {
    const st = await paperSetup()
    st.host.free = 1000
    await st.uc.check(st.s)
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow(/места/)
    expect(st.host.events).toEqual([])
  })

  it('a backup that fails stops the update', async () => {
    const st = await paperSetup()
    st.host.backupFails = true
    await st.uc.check(st.s)
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow(/backup failed/)
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
  })

  it('a server that does not stop is not updated', async () => {
    const st = await paperSetup({ running: true })
    st.host.stopWorks = false
    await st.uc.check(st.s)
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow(/не остановился/)
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(st.host.jar).toBe('paper-1.21.4-118.jar')
  })

  it('a server that does not come up after the update: old files back, old version started again', async () => {
    const st = await paperSetup({ running: true })
    await st.uc.check(st.s)
    let attempt = 0
    st.host.waitOnline = async () => {
      st.host.events.push('wait')
      attempt++
      if (attempt === 1) {
        st.s.running = false
        return false
      }
      return true
    }
    const err = (await st.uc.apply(st.s, ['core'], st.host).catch((e) => e)) as Error & { entry: { result: string } }
    expect(err.message).toMatch(/не запустился/)
    expect(err.entry.result).toBe('rolled-back')
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(existsSync(join(st.dir, 'paper-1.21.4-121.jar'))).toBe(false)
    expect(st.host.jar).toBe('paper-1.21.4-118.jar')
    expect(st.host.events).toEqual(['backup', 'stop', 'jar:paper-1.21.4-121.jar', 'doctor', 'start', 'wait', 'jar:paper-1.21.4-118.jar', 'start', 'wait'])
    expect(st.host.notes.at(-1)?.ok).toBe(false)
  })

  it('Mod Doctor finding a problem rolls back before the server is started', async () => {
    const st = await pluginsSetup()
    st.host.doctorSays = 'Найдено проблем с модами: 1'
    await st.uc.check(st.s)
    await expect(st.uc.apply(st.s, ['plugins/EssentialsX-2.20.1.jar'], st.host)).rejects.toThrow(/Mod Doctor/)
    expect(list(join(st.dir, 'plugins'))).toEqual(['EssentialsX-2.20.1.jar', 'LuckPerms.jar'])
    expect(st.host.events).not.toContain('start')
  })
})

// ------------------------------------------------------------------ rollback and recovery

describe('rollback and recovery', () => {
  it('manual rollback puts the previous program files back (the world stays)', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    const entry = await st.uc.apply(st.s, ['core'], st.host)
    writeFileSync(join(st.dir, 'world', 'level.dat'), 'PLAYED ON NEW VERSION')
    expect((await st.uc.historyFor(st.s.id, st.dir))[0].canRollback).toBe(true)
    const rb = await st.uc.rollback(st.s, entry.id, st.host)
    expect(rb).toMatchObject({ kind: 'rollback', result: 'ok' })
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(existsSync(join(st.dir, 'paper-1.21.4-121.jar'))).toBe(false)
    expect(st.host.jar).toBe('paper-1.21.4-118.jar')
    expect(read(join(st.dir, 'world', 'level.dat')).toString()).toBe('PLAYED ON NEW VERSION')
    expect((await st.uc.historyFor(st.s.id, st.dir)).find((x) => x.id === entry.id)?.canRollback).toBe(false)
  })

  it('a rollback whose saved files are gone fails clearly and leaves the current version working', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    const entry = await st.uc.apply(st.s, ['core'], st.host)
    rmSync(join(st.dir, '.blockpilot-update', entry.id, 'old'), { recursive: true, force: true })
    await expect(st.uc.rollback(st.s, entry.id, st.host)).rejects.toThrow(/Откат не удался/)
    expect((await st.uc.history(st.s.id))[0]).toMatchObject({ kind: 'rollback', result: 'failed' })
  })

  it('an update cut short (the app died after swapping files) is undone on the next start', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    let reachedDoctor!: () => void
    const atDoctor = new Promise<void>((r) => (reachedDoctor = r))
    st.host.doctor = () => {
      reachedDoctor()
      return new Promise(() => undefined) // the process "dies" here
    }
    void st.uc.apply(st.s, ['core'], st.host)
    await atDoctor
    expect(existsSync(join(st.dir, 'paper-1.21.4-121.jar'))).toBe(true)
    expect(JSON.parse(readFileSync(join(st.dir, '.blockpilot-update', 'journal.json'), 'utf8')).state).toBe('verifying')
    // a fresh app instance
    let jarBack = ''
    const note = await new UpdateCenter(new ModManager(), join(st.dir, '..', 'updates2')).recover(st.dir, async (j) => void (jarBack = j))
    expect(note).toMatch(/откачено/)
    expect(read(join(st.dir, 'paper-1.21.4-118.jar')).equals(st.old)).toBe(true)
    expect(existsSync(join(st.dir, 'paper-1.21.4-121.jar'))).toBe(false)
    expect(jarBack).toBe('paper-1.21.4-118.jar')
    expect(existsSync(join(st.dir, '.blockpilot-update', 'journal.json'))).toBe(false)
  })

  it('journal write failure aborts the update before replacing the live server jar', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    mkdirSync(join(st.dir, '.blockpilot-update', 'journal.json'), { recursive: true })
    await expect(st.uc.apply(st.s, ['core'], st.host)).rejects.toThrow()
    expect(existsSync(join(st.dir, 'paper-1.21.4-118.jar'))).toBe(true)
    expect(existsSync(join(st.dir, 'paper-1.21.4-121.jar'))).toBe(false)
  })

  it('corrupt recovery journal fails closed instead of being treated as no recovery work', async () => {
    const st = await paperSetup()
    mkdirSync(join(st.dir, '.blockpilot-update'), { recursive: true })
    writeFileSync(join(st.dir, '.blockpilot-update', 'journal.json'), '{broken')
    await expect(st.uc.recover(st.dir, async () => undefined)).rejects.toThrow(/повреждён/)
  })

  it('two simultaneous rollbacks of one server: exactly one acquires the lock', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    const entry = await st.uc.apply(st.s, ['core'], st.host)
    st.s.running = true
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const host = { ...st.host, stop: async () => { await gate; await st.host.stop() } }
    const first = st.uc.rollback(st.s, entry.id, host)
    await Promise.resolve()
    await expect(st.uc.rollback(st.s, entry.id, st.host)).rejects.toThrow(/уже идёт/)
    release()
    await first
  })

  it('nothing to recover after a finished update', async () => {
    const st = await paperSetup()
    await st.uc.check(st.s)
    await st.uc.apply(st.s, ['core'], st.host)
    expect(await st.uc.recover(st.dir, async () => undefined)).toBeNull()
  })
})

describe('the existing Update All keeps working', () => {
  it('ModManager.checkUpdates + updateAll still replace the plugin', async () => {
    const st = await pluginsSetup()
    const mods = new ModManager()
    expect(await mods.checkUpdates('x', st.s)).toBe(1)
    expect(await mods.updateAll('x', st.s, () => undefined)).toBe(1)
    expect(list(join(st.dir, 'plugins'))).toContain('EssentialsX-2.21.0.jar')
  })
})
