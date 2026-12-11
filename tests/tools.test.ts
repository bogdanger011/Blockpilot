import { describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptBluemapDownload, chunkyCommands, chunkyProgress, dimensionDirs, installedTools, mirrorBackups, sparkUrl, toolsStatus } from '../src/main/core/ServerTools'

const dir = () => mkdtempSync(join(tmpdir(), 'tools-'))

describe('server tools', () => {
  it('parses spark and Chunky output', () => {
    expect(sparkUrl('[⚡] Profiler report: https://spark.lucko.me/AbC123xyz')).toBe('https://spark.lucko.me/AbC123xyz')
    expect(chunkyProgress('[Chunky] Task running for minecraft:overworld. Processed: 1,234 chunks (12.34%), ETA: 0:10:05, Rate: 50.1 cps, Current: 3, 4')).toEqual({ percent: 12.34, eta: '0:10:05', done: false })
    expect(chunkyProgress('[Chunky] Task finished for minecraft:overworld. Processed: 9000 chunks (100.00%), Total time: 0:03:00')).toMatchObject({ done: true })
    expect(chunkyCommands('start', 50)).toContain('chunky radius 100')
    expect(chunkyCommands('cancel')).toEqual(['chunky cancel', 'chunky confirm'])
  })
  it('finds dimension folders for vanilla-style and Bukkit-style servers', async () => {
    const v = dir()
    writeFileSync(join(v, 'server.properties'), 'level-name=myworld\n')
    expect(await dimensionDirs(v)).toEqual({ nether: join(v, 'myworld', 'DIM-1'), end: join(v, 'myworld', 'DIM1') })
    const b = dir()
    mkdirSync(join(b, 'world_nether'))
    expect((await dimensionDirs(b)).nether).toBe(join(b, 'world_nether'))
  })
  it('detects installed tools and the BlueMap download permission', async () => {
    const d = dir()
    mkdirSync(join(d, 'mods'))
    writeFileSync(join(d, 'mods', 'spark-1.10.109-fabric.jar'), '')
    writeFileSync(join(d, 'mods', 'BlueMap-5.4-fabric.jar'), '')
    expect(await installedTools(d)).toEqual({ spark: true, chunky: false, bluemap: true })
    mkdirSync(join(d, 'config', 'bluemap'), { recursive: true })
    writeFileSync(join(d, 'config', 'bluemap', 'core.conf'), '# comment\naccept-download: false\nrender-thread-count: 1\n')
    expect((await toolsStatus(d)).bluemapNeedsAccept).toBe(true)
    await acceptBluemapDownload(d)
    expect(readFileSync(join(d, 'config', 'bluemap', 'core.conf'), 'utf8')).toContain('accept-download: true')
    expect((await toolsStatus(d)).bluemapNeedsAccept).toBe(false)
  })
  it('mirrors backups and follows auto-backup rotation', async () => {
    const root = dir()
    const mirror = dir()
    mkdirSync(join(root, 'srv1', 'auto'), { recursive: true })
    mkdirSync(join(root, 'srv1', 'manual'), { recursive: true })
    writeFileSync(join(root, 'srv1', 'auto', 'a1.zip'), 'x')
    writeFileSync(join(root, 'srv1', 'manual', 'm1.zip'), 'y')
    expect(await mirrorBackups(root, 'srv1', 'My: Server', mirror)).toBe(2)
    expect(await mirrorBackups(root, 'srv1', 'My: Server', mirror)).toBe(0) // already there
    rmSync(join(root, 'srv1', 'auto', 'a1.zip'))
    writeFileSync(join(root, 'srv1', 'auto', 'a2.zip'), 'z')
    await mirrorBackups(root, 'srv1', 'My: Server', mirror)
    expect(readdirSync(join(mirror, 'My Server', 'auto'))).toEqual(['a2.zip'])
    expect(existsSync(join(mirror, 'My Server', 'manual', 'm1.zip'))).toBe(true)
  })
})

// CC_REAL_TOOLS=<fabric 1.21.1 server dir> — installs spark + Chunky from Modrinth, runs a profile and a pregen (network, Java 21)
const SRC = process.env.CC_REAL_TOOLS
describe.runIf(!!SRC && existsSync(SRC ?? ''))('tools on a real server', () => {
  it('spark report link and Chunky progress', async () => {
    const { CraftCore } = await import('../src/main/CraftCore')
    const base = mkdtempSync(join(tmpdir(), 'toolscore-'))
    const srv = join(base, 'srv')
    cpSync(SRC!, srv, { recursive: true, filter: (p) => !/[/\\](world|logs)([/\\]|$)/.test(p.slice(SRC!.length)) })
    const core = new CraftCore({ dataDir: join(base, 'data'), emit: () => undefined })
    const s = await core.addServer({ name: 'tools', directory: srv, jarFile: 'fabric-server-launch.jar', javaPath: process.env.CC_JAVA21 ?? 'java', memoryMaxGB: 2, type: 'fabric', version: '1.21.1', autoRcon: true, acceptEula: true })
    const id = s.config.id
    await core.installTool(id, 'spark')
    await core.installTool(id, 'chunky')
    expect((await core.toolsStatus(id)).installed).toMatchObject({ spark: true, chunky: true })
    await core.startServer(id)
    const m = core.server(id)
    const wait = async (f: () => boolean, ms: number) => {
      const end = Date.now() + ms
      while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 500))
      return f()
    }
    expect(await wait(() => m.state.status === 'online', 180_000)).toBe(true)
    const url = await core.sparkProfile(id)
    console.log('spark report:', url)
    expect(url).toMatch(/^https:\/\/spark\.lucko\.me\//)
    await core.chunky(id, 'start', 100)
    expect(await wait(() => m.getLogs().some((l) => chunkyProgress(l.text)?.done), 240_000)).toBe(true)
    await core.shutdown()
  }, 600_000)
})
