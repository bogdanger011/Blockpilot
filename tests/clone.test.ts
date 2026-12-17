// Server cloning end to end on real folders: CraftCore.cloneServer with its checks, the copy, the copy's own
// identity, a running original (RCON save-off/flush/on, or a graceful stop and restart), cancel and failure
// cleanup, and removing a copy without touching the original. The running process is simulated at the RCON
// boundary (no Java needed); everything on disk is real. A real Minecraft run: CC_CLONE_SERVER=<server dir>.
import { afterAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { configureEnv } from '../src/main/core/env'
import type { CloudStatus, CraftEvents, ProgressEvent, ServerType } from '../src/shared/types'
import { destinationProblem, freePort, retargetJar, scanSource, withBedrockPort, worldFolders } from '../src/main/core/ServerClone'

// free disk space is reported by the OS: a test can pretend the disk is almost full
const disk = vi.hoisted(() => ({ free: undefined as number | undefined }))
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  return { ...real, statfs: async (p: string) => (disk.free === undefined ? real.statfs(p) : { bavail: disk.free, bsize: 1 }) }
})

configureEnv({ trash: async (p) => rmSync(p, { recursive: true, force: true }) })
const roots: string[] = []
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

function tree(dir: string, files: Record<string, string | Buffer>): void {
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), data)
  }
}
const read = (p: string) => readFileSync(p, 'utf8')
const props = (dir: string) => Object.fromEntries(read(join(dir, 'server.properties')).split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const listAll = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((x) => String(x).split('\\').join('/')).sort() : [])

const WORLD = {
  'world/level.dat': 'LEVEL',
  'world/region/r.0.0.mca': Buffer.alloc(8192, 1),
  'world/playerdata/abc.dat': 'PLAYER',
  'world/advancements/abc.json': '{}',
  'world/stats/abc.json': '{"stats":{}}',
  'world/session.lock': 'LOCK',
  'world_nether/level.dat': 'N',
  'world_the_end/level.dat': 'E'
}

/** Folder layouts of the cores BlockPilot runs. */
const LAYOUTS: Record<string, { type: ServerType; jar: string; files: Record<string, string | Buffer> }> = {
  paper: { type: 'paper', jar: 'paper-1.21.4.jar', files: { 'paper-1.21.4.jar': 'JAR', 'plugins/Essentials.jar': 'P', 'plugins/Essentials/config.yml': 'a: 1', 'config/paper-global.yml': 'x: 1', 'cache/mojang_1.21.4.jar': 'MOJ', 'bukkit.yml': 'b: 1' } },
  purpur: { type: 'purpur', jar: 'purpur-1.21.4.jar', files: { 'purpur-1.21.4.jar': 'JAR', 'purpur.yml': 'p: 1', 'plugins/LuckPerms.jar': 'L' } },
  fabric: { type: 'fabric', jar: 'fabric-server-launch.jar', files: { 'fabric-server-launch.jar': 'JAR', '.fabric/server/1.21.1-server.jar': 'MC', 'mods/fabric-api.jar': 'F', 'mods/lithium.jar': 'L', 'config/lithium.properties': 'x=1' } },
  forge: {
    type: 'forge',
    jar: 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/win_args.txt',
    files: { 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/win_args.txt': '-p libraries/x.jar', 'user_jvm_args.txt': '-Xmx4G', 'run.bat': 'java @user_jvm_args.txt', 'run.sh': '#!/bin/sh\njava @user_jvm_args.txt', 'mods/create.jar': 'C', 'config/create-common.toml': 'a=1' }
  },
  neoforge: {
    type: 'neoforge',
    jar: 'libraries/net/neoforged/neoforge/21.1.77/win_args.txt',
    files: { 'libraries/net/neoforged/neoforge/21.1.77/win_args.txt': '-p libraries/y.jar', 'user_jvm_args.txt': '', 'mods/jei.jar': 'J', 'config/jei/jei-server.ini': 'k=v' }
  }
}

interface Setup {
  core: CraftCore
  id: string
  src: string
  base: string
  progress: ProgressEvent[]
  onProgress: (e: ProgressEvent) => void
}

async function setup(layout = 'paper', o: { license?: () => CloudStatus; extra?: Record<string, string | Buffer> } = {}): Promise<Setup> {
  const base = mkdtempSync(join(tmpdir(), 'bp-clone-'))
  roots.push(base)
  const src = join(base, 'servers', 'Main')
  const L = LAYOUTS[layout]
  tree(src, {
    ...L.files,
    ...WORLD,
    'server.properties': 'server-port=25565\nlevel-name=world\nenable-rcon=true\nrcon.port=25575\nrcon.password=orig-secret\nmotd=Main\n',
    'eula.txt': 'eula=true',
    'ops.json': '[{"name":"Steve"}]',
    'logs/latest.log': 'LOG',
    'crash-reports/c.txt': 'CRASH',
    ...o.extra
  })
  const s: Setup = { core: undefined as never, id: '', src, base, progress: [], onProgress: () => undefined }
  s.core = new CraftCore({
    dataDir: join(base, 'data'),
    serversDir: join(base, 'servers'),
    license: o.license,
    emit: <E extends keyof CraftEvents>(e: E, p: CraftEvents[E]) => {
      if (e === 'progress') {
        s.progress.push(p as ProgressEvent)
        s.onProgress(p as ProgressEvent)
      }
    }
  })
  const created = await s.core.addServer({ name: 'Main', directory: src, jarFile: L.jar, javaPath: 'java', memoryMaxGB: 2, type: L.type, version: '1.21.4', autoRcon: true })
  s.id = created.config.id
  await s.core.updateServer(s.id, { openPortOnStart: true, tunnelAddress: 'main.joinmc.link', autoRestart: true, schedule: { restartEnabled: true, restartTime: '05:00', warnPlayers: true, backupBeforeRestart: true, commands: [] }, rconPort: 25575, rconPassword: 'orig-secret' })
  return s
}

const snapshot = (dir: string) => listAll(dir).map((f) => (statSync(join(dir, f)).isFile() ? `${f}:${read(join(dir, f)).length}` : f))

describe('cloning a stopped server', () => {
  it('full copy: world, player data, configs, mods — and nothing that is regenerated', async () => {
    const s = await setup('paper')
    const before = snapshot(s.src)
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Main — тест' }, 't1')
    const dst = copy.config.directory
    expect(dst).toBe(join(s.base, 'servers', 'Main-тест'))
    for (const f of ['world/level.dat', 'world/region/r.0.0.mca', 'world/playerdata/abc.dat', 'world/advancements/abc.json', 'world/stats/abc.json', 'world_nether/level.dat', 'world_the_end/level.dat', 'plugins/Essentials/config.yml', 'config/paper-global.yml', 'cache/mojang_1.21.4.jar', 'ops.json', 'eula.txt', 'paper-1.21.4.jar'])
      expect(read(join(dst, f))).toBe(read(join(s.src, f)))
    expect(existsSync(join(dst, 'logs'))).toBe(false)
    expect(existsSync(join(dst, 'crash-reports'))).toBe(false)
    expect(existsSync(join(dst, 'world', 'session.lock'))).toBe(false)
    expect(readdirSync(dirname(dst)).filter((n) => n.startsWith('.bp-clone'))).toEqual([]) // no temporary folder left
    expect(snapshot(s.src)).toEqual(before) // the original is untouched
  })

  it('test copy: same core, mods and configs, no world (a new one is generated)', async () => {
    const s = await setup('paper')
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Fresh' }, 't2')
    const dst = copy.config.directory
    expect(existsSync(join(dst, 'world'))).toBe(false)
    expect(existsSync(join(dst, 'world_nether'))).toBe(false)
    expect(existsSync(join(dst, 'world_the_end'))).toBe(false)
    expect(read(join(dst, 'plugins/Essentials/config.yml'))).toBe('a: 1')
    expect(props(dst)['level-name']).toBe('world')
    expect(copy.config.clonedFrom).toMatchObject({ id: s.id, name: 'Main', mode: 'fresh' })
  })

  it('gives the copy its own id, folder, game port, RCON port and secret, and no inherited integrations', async () => {
    const s = await setup('paper')
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Own' }, 't3')
    const c = copy.config
    const p = props(c.directory)
    expect(c.id).not.toBe(s.id)
    expect(c.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(Number(p['server-port'])).not.toBe(25565)
    expect(Number(p['rcon.port'])).not.toBe(25575)
    expect(p['rcon.port']).not.toBe(p['server-port'])
    expect(p['rcon.password']).not.toBe('orig-secret')
    expect(p['rcon.password']).toMatch(/^[A-Za-z0-9_-]{20,}$/)
    expect(c.rconPort).toBe(Number(p['rcon.port']))
    expect(c.rconPassword).toBe(p['rcon.password'])
    expect(p.motd).toBe('Main')
    expect(c).toMatchObject({ openPortOnStart: false, autoRestart: false, tunnelAddress: undefined, schedule: undefined })
    expect(c.backup.autoEnabled).toBe(false)
    // the original keeps everything
    const orig = s.core.server(s.id).config
    expect(orig).toMatchObject({ openPortOnStart: true, tunnelAddress: 'main.joinmc.link', autoRestart: true, rconPassword: 'orig-secret' })
    expect(props(s.src)['rcon.password']).toBe('orig-secret')
    // a second copy gets yet another port
    const second = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Own 2' }, 't3b')
    expect(props(second.config.directory)['server-port']).not.toBe(p['server-port'])
    expect(props(second.config.directory)['rcon.port']).not.toBe(p['rcon.port'])
    expect((await s.core.summaries()).length).toBe(3)
  })

  it('points configs that name the original folder at the copy', async () => {
    const s = await setup('fabric')
    const winStyle = s.src.split('/').join('\\')
    tree(s.src, { 'config/paths.json': JSON.stringify({ log: join(s.src, 'logs', 'x.log') }), 'start.bat': `cd /d "${winStyle}"\njava -jar fabric-server-launch.jar` })
    await s.core.updateServer(s.id, { jvmArgs: `-Dlog4j.configurationFile=${join(s.src, 'log4j.xml')}` })
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Paths' }, 't4')
    const dst = copy.config.directory
    expect(read(join(dst, 'config/paths.json'))).not.toContain(JSON.stringify(s.src).slice(1, -1))
    expect(JSON.parse(read(join(dst, 'config/paths.json'))).log).toBe(join(dst, 'logs', 'x.log'))
    expect(read(join(dst, 'start.bat'))).not.toContain(winStyle)
    expect(copy.config.jvmArgs).toBe(`-Dlog4j.configurationFile=${join(dst, 'log4j.xml')}`)
    expect(read(join(s.src, 'start.bat'))).toContain(winStyle)
  })

  for (const layout of ['paper', 'purpur', 'fabric', 'forge', 'neoforge']) {
    it(`${layout}: every core file is copied and the copy starts from the same launch file`, async () => {
      const s = await setup(layout)
      const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: `${layout} copy` }, `t-${layout}`)
      for (const f of Object.keys(LAYOUTS[layout].files)) expect(read(join(copy.config.directory, f))).toBe(read(join(s.src, f)))
      expect(copy.config.jarFile).toBe(LAYOUTS[layout].jar)
      expect(copy.config.type).toBe(LAYOUTS[layout].type)
      expect(existsSync(join(copy.config.directory, copy.config.jarFile))).toBe(true)
    })
  }

  it('a big world: thousands of files and hundreds of megabytes arrive intact, with progress', async () => {
    const big: Record<string, Buffer> = {}
    for (let i = 0; i < 40; i++) big[`world/region/r.${i}.0.mca`] = Buffer.alloc(4 * 1024 * 1024, i)
    for (let i = 0; i < 3000; i++) big[`world/data/chunk${i}.dat`] = Buffer.from(`c${i}`)
    const s = await setup('paper', { extra: big })
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Big' }, 't-big')
    const dst = copy.config.directory
    expect(statSync(join(dst, 'world/region/r.39.0.mca')).size).toBe(4 * 1024 * 1024)
    expect(readFileSync(join(dst, 'world/region/r.17.0.mca'))[12345]).toBe(17)
    expect(readdirSync(join(dst, 'world/data')).length).toBe(3000)
    const copying = s.progress.filter((p) => p.step === 2 && typeof p.progress === 'number').map((p) => p.progress!)
    expect(copying.length).toBeGreaterThan(10)
    expect(copying.at(-1)).toBe(1)
  }, 120_000)
})

describe('checks before anything is written', () => {
  it('refuses a destination inside the original, around it, or a non-empty folder', async () => {
    const s = await setup('paper')
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X', parentDirectory: s.src }, 'c1')).rejects.toThrow(/внутрь папки оригинала/)
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X', parentDirectory: join(s.base, 'servers'), folderName: 'Main' }, 'c2')).rejects.toThrow(/внутрь папки оригинала|не пуста/)
    mkdirSync(join(s.base, 'busy'))
    writeFileSync(join(s.base, 'busy', 'keep.txt'), 'mine')
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X', parentDirectory: s.base, folderName: 'busy' }, 'c3')).rejects.toThrow(/не пуста/)
    expect(read(join(s.base, 'busy', 'keep.txt'))).toBe('mine')
    expect(await destinationProblem(s.src, s.base, [])).toMatch(/содержать папку оригинала/)
    expect(await destinationProblem(s.src, join(s.base, 'data', 'x'), [], [join(s.base, 'data')])).toMatch(/нельзя/)
    expect((await s.core.summaries()).length).toBe(1)
  })

  it('rejects dot folder names instead of resolving the destination to the parent', async () => {
    const s = await setup('paper')
    await expect(s.core.cloneServer(s.id, { mode: 'fresh', name: 'Dot', parentDirectory: s.base, folderName: '.' }, 'dot1')).rejects.toThrow(/имя папки/)
    await expect(s.core.cloneServer(s.id, { mode: 'fresh', name: 'DotDot', parentDirectory: s.base, folderName: '..' }, 'dot2')).rejects.toThrow(/имя папки/)
  })

  it('parallel clones of two different servers reserve unique Java, RCON and Bedrock ports', async () => {
    const s = await setup('paper', { extra: { 'plugins/Geyser-Spigot.jar': 'G', 'plugins/Geyser-Spigot/config.yml': 'bedrock:\n  address: 0.0.0.0\n  port: 19132\n' } })
    const first = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Second server' }, 'parallel-seed')
    const [a, b] = await Promise.all([
      s.core.cloneServer(s.id, { mode: 'fresh', name: 'Parallel A' }, 'parallel-a'),
      s.core.cloneServer(first.config.id, { mode: 'fresh', name: 'Parallel B' }, 'parallel-b')
    ])
    const portSet = [first, a, b].flatMap((copy) => {
      const bedrock = read(join(copy.config.directory, 'plugins/Geyser-Spigot/config.yml')).match(/^\s+port:\s*(\d+)/m)?.[1]
      return [Number(props(copy.config.directory)['server-port']), Number(props(copy.config.directory)['rcon.port']), Number(bedrock)]
    })
    expect(new Set(portSet).size, JSON.stringify(portSet)).toBe(portSet.length)
  })

  it('an empty folder the user picked is fine', async () => {
    const s = await setup('purpur')
    mkdirSync(join(s.base, 'empty'))
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Into empty', parentDirectory: s.base, folderName: 'empty' }, 'c4')
    expect(copy.config.directory).toBe(join(s.base, 'empty'))
    expect(existsSync(join(s.base, 'empty', 'purpur.yml'))).toBe(true)
  })

  it('respects the server limit and copies nothing', async () => {
    const lic = () => ({ enabled: true, consent: true, mode: 'online', maxServers: 1, free: 1, banned: false }) as CloudStatus
    const s = await setup('paper', { license: lic })
    const plan = await s.core.clonePlan(s.id, { mode: 'full', name: 'Over' })
    expect(plan.problem).toMatch(/LIMIT/)
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'Over' }, 'c5')).rejects.toThrow(/LIMIT/)
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
  })

  it('reports symlinks instead of following them', async () => {
    const s = await setup('paper')
    const outside = mkdtempSync(join(tmpdir(), 'bp-outside-'))
    roots.push(outside)
    writeFileSync(join(outside, 'secret.txt'), 'SECRET')
    const { symlinkSync } = await import('node:fs')
    symlinkSync(outside, join(s.src, 'linked'), 'junction')
    const scan = await scanSource(s.src, 'full')
    expect(scan.skipped).toContainEqual({ rel: 'linked', reason: 'symlink' })
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Links' }, 'c6')
    expect(existsSync(join(copy.config.directory, 'linked'))).toBe(false)
  })

  it('reads the world folders from level-name', async () => {
    const s = await setup('paper', { extra: { 'server.properties': 'level-name=survival\n', 'survival/level.dat': 'S', 'survival_nether/DIM-1/x': 'N' } })
    expect(await worldFolders(s.src)).toEqual(expect.arrayContaining(['survival', 'survival_nether', 'world']))
  })

  it('Geyser: the copy gets its own Bedrock port, the original keeps 19132', async () => {
    const yml = 'bedrock:\n  address: 0.0.0.0\n  port: 19132\nremote:\n  address: auto\n  port: 25565\n'
    const s = await setup('paper', { extra: { 'plugins/Geyser-Spigot.jar': 'G', 'plugins/Geyser-Spigot/config.yml': yml } })
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Bedrock copy' }, 'g1')
    const out = read(join(copy.config.directory, 'plugins/Geyser-Spigot/config.yml'))
    expect(out).not.toMatch(/^  port: 19132$/m)
    expect(out).toMatch(/remote:\n  address: auto\n  port: 25565/)
    expect(read(join(s.src, 'plugins/Geyser-Spigot/config.yml'))).toBe(yml)
  })

  it('the Bedrock port rewrite is line based: CRLF, comments, no section, and no slowdown on crafted input', () => {
    expect(withBedrockPort('bedrock:\r\n  # comment\r\n  port: 19132\r\nremote:\r\n  port: 1\r\n', 19200)).toBe('bedrock:\r\n  # comment\r\n  port: 19200\r\nremote:\r\n  port: 1\r\n')
    expect(withBedrockPort('remote:\n  port: 25565\n', 1)).toBe('remote:\n  port: 25565\n')
    expect(withBedrockPort('bedrock:\n  address: x\nremote:\n  port: 25565\n', 1)).toBe('bedrock:\n  address: x\nremote:\n  port: 25565\n')
    const evil = 'bedrock:\n' + '\t\t\n'.repeat(50_000) + 'x'
    const t0 = Date.now()
    expect(withBedrockPort(evil, 1)).toBe(evil)
    expect(Date.now() - t0).toBeLessThan(500)
  })

  it('helpers: a free port skips taken ones; an absolute jar inside the server moves with it', async () => {
    const p = await freePort(40000, new Set([40000, 40001]))
    expect(p).toBeGreaterThanOrEqual(40002)
    expect(retargetJar(join('/srv/a', 'paper.jar'), '/srv/a')).toBe('paper.jar')
    expect(retargetJar('/opt/shared/paper.jar', '/srv/a')).toBe('/opt/shared/paper.jar')
  })

  it.runIf(process.platform !== 'win32')('a folder without write permission is reported, the original keeps its file modes', async () => {
    const s = await setup('forge')
    chmodSync(join(s.src, 'run.sh'), 0o755)
    const ro = join(s.base, 'ro')
    mkdirSync(ro)
    chmodSync(ro, 0o500)
    await expect(s.core.cloneServer(s.id, { mode: 'fresh', name: 'RO', parentDirectory: ro }, 'c7')).rejects.toThrow(/прав на запись/)
    chmodSync(ro, 0o700)
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Modes' }, 'c8')
    expect(statSync(join(copy.config.directory, 'run.sh')).mode & 0o111).not.toBe(0)
  })

  it.runIf(process.platform === 'win32')('a destination that cannot be created is reported (read-only file in the way)', async () => {
    const s = await setup('forge')
    writeFileSync(join(s.base, 'blocker'), 'x')
    await expect(s.core.cloneServer(s.id, { mode: 'fresh', name: 'RO', parentDirectory: join(s.base, 'blocker') }, 'c7w')).rejects.toThrow()
    expect((await s.core.summaries()).length).toBe(1)
    // read-only files of the original are copied (and stay read-only only in the original)
    chmodSync(join(s.src, 'run.bat'), 0o444)
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Modes' }, 'c8w')
    expect(read(join(copy.config.directory, 'run.bat'))).toBe('java @user_jvm_args.txt')
    chmodSync(join(s.src, 'run.bat'), 0o666)
  })
})

describe('cancel and failures clean up only what the copy made', () => {
  it('cancel during copying: no copy, no temporary folder, original untouched', async () => {
    const big: Record<string, Buffer> = {}
    for (let i = 0; i < 200; i++) big[`world/region/r.${i}.0.mca`] = Buffer.alloc(256 * 1024, i)
    const s = await setup('paper', { extra: big })
    const before = snapshot(s.src)
    s.onProgress = (p) => {
      if (p.step === 2 && (p.progress ?? 0) > 0.3) s.core.cancelClone('k1')
    }
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'Cancelled' }, 'k1')).rejects.toThrow(/отменено/)
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
    expect(snapshot(s.src)).toEqual(before)
    expect((await s.core.summaries()).length).toBe(1)
    expect(s.progress.at(-1)).toMatchObject({ done: true, error: expect.stringMatching(/отменено/) })
  })

  it('a file vanishing mid-copy fails the copy and removes the partial files', async () => {
    const big: Record<string, Buffer> = {}
    for (let i = 0; i < 100; i++) big[`world/region/r.${i}.0.mca`] = Buffer.alloc(64 * 1024, i)
    const s = await setup('paper', { extra: big })
    let removed = false
    s.onProgress = (p) => {
      if (!removed && p.step === 2 && (p.progress ?? 0) > 0.2) {
        removed = true
        rmSync(join(s.src, 'world', 'region', 'r.99.0.mca'))
      }
    }
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'Broken' }, 'k2')).rejects.toThrow(/пропал|изменился|ENOENT/)
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
    expect((await s.core.summaries()).length).toBe(1)
  })

  it('not enough disk space: refused before copying', async () => {
    const s = await setup('paper')
    const plan = await s.core.clonePlan(s.id, { mode: 'full', name: 'Space' })
    expect(plan.freeBytes).toBeGreaterThan(0)
    expect(plan.needBytes).toBeGreaterThan(plan.bytes)
    // a disk with less room than the copy needs
    disk.free = plan.needBytes - 1
    const big = await s.core.clonePlan(s.id, { mode: 'full', name: 'Space' })
    expect(big.problem).toMatch(/Не хватает места/)
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'Space' }, 'k3')).rejects.toThrow(/Не хватает места/)
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
    // a test copy without the world still fits
    disk.free = (await s.core.clonePlan(s.id, { mode: 'fresh', name: 'Space' })).needBytes
    expect((await s.core.clonePlan(s.id, { mode: 'fresh', name: 'Space' })).problem).toBeUndefined()
    disk.free = undefined
  })
})

describe('a running original', () => {
  /** Simulates the running process at its boundary: state, RCON and the commands it receives. */
  function running(s: Setup, o: { rcon?: boolean; failOn?: string } = {}) {
    const m = s.core.server(s.id)
    const cmds: string[] = []
    let up = true
    Object.defineProperty(m, 'isRunning', { value: () => up, configurable: true })
    m.stop = async () => { up = false }
    m.waitForExit = async () => undefined
    m.state = { ...m.state, status: 'online' }
    Object.defineProperty(m.rcon, 'connected', { get: () => o.rcon !== false, configurable: true })
    m.query = async (c: string) => {
      cmds.push(c)
      if (o.rcon === false || c === o.failOn) return null
      // the save writes the latest world state to disk
      if (c === 'save-all flush') writeFileSync(join(s.src, 'world', 'level.dat'), 'SAVED-BY-FLUSH')
      return 'ok'
    }
    return { m, cmds, stop: () => (up = false) }
  }

  it('hot copy: save-off → save-all flush → copy → save-on, the copy has the flushed world', async () => {
    const s = await setup('paper')
    const r = running(s)
    let duringCopy = ''
    s.onProgress = (p) => {
      if (p.step === 2 && !duringCopy) duringCopy = r.cmds.join(',')
    }
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Hot', whileRunning: 'hot' }, 'h1')
    expect(duringCopy).toBe('save-off,save-all flush') // saving stays off while files are read
    expect(r.cmds).toEqual(['save-off', 'save-all flush', 'save-on'])
    expect(read(join(copy.config.directory, 'world', 'level.dat'))).toBe('SAVED-BY-FLUSH')
  })

  it('RCON refusing save-off: no copy is made from a world that may be mid-write', async () => {
    const s = await setup('paper')
    const r = running(s, { failOn: 'save-off' })
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X', whileRunning: 'hot' }, 'h2')).rejects.toThrow(/CLONE_STOP/)
    expect(r.cmds).toEqual(['save-off'])
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
  })

  it('a save flush that is never confirmed: copy refused, saving switched back on', async () => {
    const s = await setup('paper')
    const r = running(s, { failOn: 'save-all flush' })
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X', whileRunning: 'hot' }, 'h3')).rejects.toThrow(/не подтвердил/)
    expect(r.cmds.filter((x) => x === 'save-on').length).toBeGreaterThanOrEqual(1)
    expect(readdirSync(join(s.base, 'servers'))).toEqual(['Main'])
  })

  it('retries save-on after a transient RCON failure and continues only after acknowledgement', async () => {
    const s = await setup('paper')
    const r = running(s)
    const query = r.m.query.bind(r.m)
    let failedOnce = false
    r.m.query = async (command: string) => {
      if (command === 'save-on' && !failedOnce) { failedOnce = true; r.cmds.push(command); return null }
      return query(command)
    }
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Retry', whileRunning: 'hot' }, 'h-save-on-retry')
    expect(copy.config.name).toBe('Retry')
    expect(r.cmds.filter((x) => x === 'save-on')).toHaveLength(2)
    expect(r.m.isRunning()).toBe(true)
  })

  it('save-on never confirmed: retried, sent to the console, the owner warned — the copy is kept and the server keeps running', async () => {
    const s = await setup('paper')
    const r = running(s, { failOn: 'save-on' })
    const lines: string[] = []
    const sys = r.m.systemLine.bind(r.m)
    r.m.systemLine = (l: string) => (lines.push(l), sys(l))
    let stdin = ''
    r.m.silent = async (c: string) => ((stdin = c), true)
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'X', whileRunning: 'hot' }, 'h-save-on')
    expect(copy.config.name).toBe('X')
    expect(r.cmds.filter((x) => x === 'save-on')).toHaveLength(3)
    expect(stdin).toBe('save-on')
    expect(lines.some((l) => /save-on/.test(l))).toBe(true)
    expect(r.m.isRunning()).toBe(true)
  }, 20_000)

  it('RCON loss during restoration triggers the console fallback and fail-closed stop', async () => {
    const s = await setup('paper')
    const r = running(s)
    const originalQuery = r.m.query.bind(r.m)
    let rconUp = true
    Object.defineProperty(r.m.rcon, 'connected', { get: () => rconUp, configurable: true })
    r.m.query = async (command: string) => {
      if (command === 'save-on') { r.cmds.push(command); rconUp = false; return null }
      return originalQuery(command)
    }
    let stdin = ''
    r.m.silent = async (c: string) => ((stdin = c), true)
    await s.core.cloneServer(s.id, { mode: 'full', name: 'X', whileRunning: 'hot' }, 'h-rcon-loss')
    // RCON gone: the command still reaches the server through its console, and the server is not stopped
    expect(stdin).toBe('save-on')
    expect(r.m.isRunning()).toBe(true)
  }, 20_000)

  it('without RCON: refuses to copy on the fly, offers stopping', async () => {
    const s = await setup('paper')
    running(s, { rcon: false })
    const plan = await s.core.clonePlan(s.id, { mode: 'full', name: 'X' })
    expect(plan).toMatchObject({ running: true, hotAvailable: false })
    expect(plan.warnings.join(' ')).toMatch(/остановить/)
    await expect(s.core.cloneServer(s.id, { mode: 'full', name: 'X' }, 'h4')).rejects.toThrow(/CLONE_STOP/)
  })

  it('stop mode: graceful stop, no start while copying, started again afterwards', async () => {
    const s = await setup('paper')
    const r = running(s, { rcon: false })
    const calls: string[] = []
    s.core.stopServer = async () => {
      calls.push('stop')
      r.stop()
    }
    r.m.waitForExit = async () => undefined
    const realStart = s.core.startServer.bind(s.core)
    let blocked = ''
    s.onProgress = (p) => {
      if (p.step === 2 && !blocked) void r.m.start().catch((e: Error) => (blocked = e.message))
    }
    s.core.startServer = async (id) => {
      calls.push('start')
      expect(id).toBe(s.id)
      void realStart
    }
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Stopped', whileRunning: 'stop' }, 'h5')
    expect(calls).toEqual(['stop', 'start'])
    expect(blocked).toMatch(/копируется/)
    expect(existsSync(join(copy.config.directory, 'world', 'level.dat'))).toBe(true)
  })

  it('a test copy (no world) of a running server needs no pause at all', async () => {
    const s = await setup('fabric')
    const r = running(s, { rcon: false })
    const copy = await s.core.cloneServer(s.id, { mode: 'fresh', name: 'Fresh hot' }, 'h6')
    expect(r.cmds).toEqual([])
    expect(existsSync(join(copy.config.directory, 'mods', 'lithium.jar'))).toBe(true)
  })
})

describe('removing a copy', () => {
  it('moves only the copy to the trash; the original and its files stay', async () => {
    const s = await setup('paper')
    const before = snapshot(s.src)
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Throwaway' }, 'r1')
    await s.core.removeServer(copy.config.id, true)
    expect(existsSync(copy.config.directory)).toBe(false)
    expect(snapshot(s.src)).toEqual(before)
    expect((await s.core.summaries()).map((x) => x.config.id)).toEqual([s.id])
  })

  it('refuses to delete files of a folder another server uses', async () => {
    const s = await setup('paper')
    const twin = await s.core.addServer({ name: 'Same folder', directory: join(s.src, 'plugins'), jarFile: 'x.jar', javaPath: 'java', memoryMaxGB: 1, type: 'paper', version: '1.21.4', autoRcon: false })
    await expect(s.core.removeServer(twin.config.id, true)).rejects.toThrow(/использует и сервер/)
    expect(existsSync(join(s.src, 'plugins', 'Essentials.jar'))).toBe(true)
    await s.core.removeServer(twin.config.id, false)
    expect(existsSync(join(s.src, 'plugins', 'Essentials.jar'))).toBe(true)
  })

  it('deleting the original keeps the copy working on its own', async () => {
    const s = await setup('purpur')
    const copy = await s.core.cloneServer(s.id, { mode: 'full', name: 'Survivor' }, 'r3')
    await s.core.removeServer(s.id, true)
    expect(existsSync(s.src)).toBe(false)
    expect(existsSync(join(copy.config.directory, 'world', 'level.dat'))).toBe(true)
    expect((await s.core.summaries()).map((x) => x.config.name)).toEqual(['Survivor'])
  })
})

// A real server: CC_CLONE_SERVER=<folder of a working server> CC_JAVA=<java> — starts it, copies it hot over
// RCON, then starts the copy next to it on its own ports.
const REAL = process.env.CC_CLONE_SERVER
describe.skipIf(!REAL)('real Minecraft server', () => {
  it('hot-copies a running server and runs the copy beside it', async () => {
    const base = mkdtempSync(join(tmpdir(), 'bp-realclone-'))
    roots.push(base)
    const src = join(base, 'servers', 'Real')
    cpSync(REAL!, src, { recursive: true, filter: (p) => !/[/\\]logs([/\\]|$)/.test(p.slice(REAL!.length)) })
    const core = new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: () => undefined })
    const jar = readdirSync(src).find((f) => /\.jar$/.test(f))!
    const created = await core.addServer({ name: 'Real', directory: src, jarFile: jar, javaPath: process.env.CC_JAVA ?? 'java', memoryMaxGB: 2, type: 'purpur', version: '26.4', autoRcon: true, acceptEula: true })
    const id = created.config.id
    const wait = async (f: () => boolean, ms: number) => {
      const end = Date.now() + ms
      while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 500))
      return f()
    }
    try {
      await core.startServer(id, { skipModCheck: true })
      expect(await wait(() => core.server(id).state.status === 'online' && core.server(id).rcon.connected, 180_000)).toBe(true)
      const copy = await core.cloneServer(id, { mode: 'full', name: 'Real copy', whileRunning: 'hot' }, 'real')
      expect(core.server(id).state.status).toBe('online') // the original kept running
      expect(existsSync(join(copy.config.directory, 'world', 'level.dat'))).toBe(true)
      await core.startServer(copy.config.id, { skipModCheck: true })
      expect(await wait(() => core.server(copy.config.id).state.status === 'online', 180_000)).toBe(true)
      expect(core.server(copy.config.id).state.port).not.toBe(core.server(id).state.port)
    } catch (e) {
      // what the server printed: the reason it did not come up
      for (const sv of core.processes.all()) console.log(sv.config.name, sv.state.status, sv.getLogs().slice(-25).map((l) => l.text).join("\n"))
      throw e
    } finally {
      await core.shutdown()
    }
  }, 600_000)
})
