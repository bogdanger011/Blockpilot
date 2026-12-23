// Why a server does not start, found before or right after the attempt: damaged mod configs, a vanished
// Java (the launcher's own runtime), a busy port, the mod that failed while initialising.
import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../src/main/core/JavaInstaller', async (orig) => {
  const real = await orig<typeof import('../src/main/core/JavaInstaller')>()
  return {
    ...real,
    javaRequirement: async () => 21,
    ensureJava: async (major: number) => (await new Promise((r) => setTimeout(r, (globalThis as { javaDelay?: number }).javaDelay ?? 0)), { path: join(tmpdir(), 'bp-fake-java', 'bin', 'java.exe'), version: `${major}.0.5`, major, vendor: 'Temurin · BlockPilot', managed: true })
  }
})

import { configProblem, findBrokenConfigs, setAsideConfigs } from '../src/main/core/ConfigCheck'
import { diagnoseLog } from '../src/main/core/ModDoctor'
import { isLauncherRuntime, pickJava } from '../src/shared/minecraft'
import { CraftCore } from '../src/main/CraftCore'
import type { JavaInstall } from '../src/shared/types'

const roots: string[] = []
const servers: Server[] = []
afterAll(() => {
  servers.forEach((s) => s.close())
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }))
})
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'bp-startup-'))
  roots.push(d)
  return d
}
const put = (root: string, rel: string, data: string | Buffer) => {
  mkdirSync(join(root, rel, '..'), { recursive: true })
  writeFileSync(join(root, rel), data)
}

describe('damaged mod configs', () => {
  it('recognises empty, null, cut-off and zero-filled files — and leaves valid ones alone', () => {
    expect(configProblem('villages.json', Buffer.from('null'))).toBe('null')
    expect(configProblem('a.json', Buffer.from('  \n'))).toBe('empty')
    expect(configProblem('a.json', Buffer.from('{"entries": [1, 2'))).toBe('invalid')
    expect(configProblem('a.toml', Buffer.alloc(64))).toBe('zero-bytes')
    // comments and trailing commas are common in mod .json files
    expect(configProblem('a.json', Buffer.from('{\n  // comment\n  "a": "http://x//y", /* b */\n  "list": [1, 2,],\n}'))).toBeNull()
    expect(configProblem('a.toml', Buffer.from('[general]\nenabled = true\n'))).toBeNull()
    expect(configProblem('a.toml', Buffer.from(''))).toBeNull()
  })

  it('finds them in config/ and defaultconfigs/ and sets them aside by renaming', async () => {
    const dir = tmp()
    put(dir, 'config/archers/villages.json', 'null')
    put(dir, 'config/archers/tweaks.json', '{"enable_infinity_for_crossbows": true}')
    put(dir, 'defaultconfigs/x-server.toml', Buffer.alloc(16))
    put(dir, 'world/level.json', 'null') // not a config folder
    const broken = await findBrokenConfigs(dir)
    expect(broken.map((b) => b.file).sort()).toEqual(['config/archers/villages.json', 'defaultconfigs/x-server.toml'])
    const renamed = await setAsideConfigs(dir, [...broken.map((b) => b.file), '../outside.json', 'world/level.json'])
    expect(renamed).toHaveLength(2)
    expect(existsSync(join(dir, 'config/archers/villages.json'))).toBe(false)
    expect(readdirSync(join(dir, 'config/archers')).some((f) => f.startsWith('villages.json.broken-'))).toBe(true)
    expect(existsSync(join(dir, 'world/level.json'))).toBe(true)
    expect(await findBrokenConfigs(dir)).toEqual([])
  })
})

describe('crash explanations', () => {
  it('names the mod that failed while initialising (the real DuoSoul crash)', () => {
    const log = [
      '[16:37:45] [main/ERROR]: Failed to start the minecraft server',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'archers' at 'net.archers.fabric.FabricMod'!",
      'Caused by: java.lang.NullPointerException: Cannot read field "entries" because "config" is null'
    ].join('\n')
    const d = diagnoseLog(log)
    expect(d?.hint).toBe('unknown')
    expect(d?.suspects).toEqual(['archers'])
    expect(diagnoseLog('Failed to create mod instance. ModID: create, class com.simibubi.create.Create')?.suspects).toEqual(['create'])
  })
})

describe('choosing Java', () => {
  const j = (path: string, major: number, managed = false): JavaInstall => ({ path, major, version: `${major}`, managed })
  const launcher = 'C:\\Users\\U\\AppData\\Roaming\\.minecraft\\runtime\\java-runtime-epsilon\\windows\\java-runtime-epsilon\\bin\\java.exe'
  it('recognises the Minecraft launcher runtimes', () => {
    expect(isLauncherRuntime(launcher)).toBe(true)
    expect(isLauncherRuntime('C:\\Program Files\\Java\\jdk-21.0.7\\bin\\java.exe')).toBe(false)
    expect(isLauncherRuntime('/home/u/.minecraft/runtime/java-runtime-delta/linux/java-runtime-delta/bin/java')).toBe(true)
  })
  it("prefers BlockPilot's own and system Java over the launcher's", () => {
    const system = j('C:\\Program Files\\Java\\jdk-21.0.7\\bin\\java.exe', 21)
    const own = j('C:\\BP\\runtimes\\temurin-21\\bin\\java.exe', 21, true)
    expect(pickJava([j(launcher, 21), system], 21)).toBe(system)
    expect(pickJava([j(launcher, 21), system, own], 21)).toBe(own)
    // a stable newer Java beats the launcher's exact one; the launcher's is still better than nothing
    const newer = j('C:\\Program Files\\Java\\jdk-25\\bin\\java.exe', 25)
    expect(pickJava([j(launcher, 21), newer], 21)).toBe(newer)
    expect(pickJava([j(launcher, 21)], 21)?.path).toBe(launcher)
  })
})

async function setupServer(props: string, javaPath: string) {
  const base = tmp()
  const dir = join(base, 'servers', 'Main')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'server.jar'), 'JAR')
  writeFileSync(join(dir, 'eula.txt'), 'eula=true')
  writeFileSync(join(dir, 'server.properties'), props)
  const core = new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: () => undefined })
  const s = await core.addServer({ name: 'Main', directory: dir, jarFile: 'server.jar', javaPath, memoryMaxGB: 2, type: 'vanilla', version: '1.21.4', autoRcon: false })
  return { core, id: s.config.id }
}

describe('before the server process starts', () => {
  it('a busy game port is reported at once, with the program holding it on Windows', async () => {
    const holder = createServer()
    servers.push(holder)
    const port = await new Promise<number>((r) => holder.listen(0, '0.0.0.0', () => r((holder.address() as { port: number }).port)))
    const { core, id } = await setupServer(`server-port=${port}\n`, process.execPath)
    const err = await core.startServer(id).catch((e: Error) => e)
    expect(String(err)).toMatch(/PORT_BUSY/)
    if (process.platform === 'win32') expect(String(err)).toMatch(/node(\.exe)? \(PID \d+\)/)
    expect(core.server(id).isRunning()).toBe(false)
  })

  it("a vanished Java (the launcher's runtime) is replaced by a matching one, and remembered", async () => {
    const gone = join(tmpdir(), 'no-such-launcher', '.minecraft', 'runtime', 'java-runtime-epsilon', 'bin', 'java.exe')
    const { core, id } = await setupServer('server-port=0\n', gone)
    await core.startServer(id).catch(() => undefined)
    const s = core.server(id)
    expect(s.config.javaPath).toBe(join(tmpdir(), 'bp-fake-java', 'bin', 'java.exe'))
    expect(s.getLogs().map((l) => l.text).join('\n')).toMatch(/больше нет[\s\S]*выбрана Java 21/)
    await s.waitForExit()
  })
})

describe('autoRestart after a crash', () => {
  it('starts again through the app (its checks), not around it', async () => {
    const { ServerProcessManager } = await import('../src/main/core/ServerProcessManager')
    const dir = tmp()
    writeFileSync(join(dir, 'server.jar'), 'not a jar')
    writeFileSync(join(dir, 'eula.txt'), 'eula=true')
    writeFileSync(join(dir, 'server.properties'), 'server-port=0\n')
    const viaApp: string[] = []
    const pm = new ServerProcessManager({ stopTimeoutSec: () => 5, onConfigChange: () => undefined, autoStart: async (id) => void viaApp.push(id) })
    // node refuses the JVM flags and exits with an error: a crash right at start
    const s = pm.add({ id: 'crashy', name: 'Crashy', directory: dir, jarFile: 'server.jar', javaPath: process.execPath, memoryMinGB: 0, memoryMaxGB: 1, jvmArgs: '', serverArgs: 'nogui', type: 'vanilla', version: '1.21.1', autoRcon: false, autoRestart: true, createdAt: 0 } as never)
    await s.start()
    await s.waitForExit()
    expect(s.state.status).toBe('crashed')
    await new Promise((r) => setTimeout(r, 5600))
    expect(viaApp).toEqual(['crashy'])
    expect(s.isRunning()).toBe(false)
  }, 20_000)
})

describe('a server that goes down with exit code 0', () => {
  /** Plays a console log to a server object and ends its process with code 0. */
  const play = async (lines: string[]) => {
    const { ManagedServer } = await import('../src/main/core/ServerProcessManager')
    const dir = tmp()
    const s = new ManagedServer({ id: 'x', name: 'X', directory: dir, jarFile: 'server.jar', javaPath: 'java', memoryMinGB: 0, memoryMaxGB: 1, jvmArgs: '', serverArgs: '', type: 'vanilla', version: '1.21.1', autoRcon: false, autoRestart: false, createdAt: 0 } as never, { stopTimeoutSec: () => 5, allocRconPort: async () => 1, onConfigChange: () => undefined })
    const raw = s as unknown as { proc: unknown; onLine(l: string, src: string): void; onProcessGone(code: number): void }
    raw.proc = {}
    s.setState({ status: 'starting' })
    const seen: boolean[] = []
    s.on('exited', (e: { crashed: boolean }) => seen.push(e.crashed))
    for (const l of lines) raw.onLine(`[12:00:00] [Server thread/INFO]: ${l}`, 'stdout')
    raw.onProcessGone(0)
    expect(seen).toEqual([s.state.status === 'crashed'])
    return s.state
  }
  const done = 'Done (3.2s)! For help, type "help"'

  it('is a crash when it never came online or reported a fatal error', async () => {
    expect((await play(["Failed to load datapacks, can't proceed with server load."])).status).toBe('crashed')
    expect((await play(['Loading libraries, please wait...'])).lastError).toMatch(/не успев запуститься/)
    // a crash in the middle of the game: vanilla saves the world, prints "Stopping server" and exits with 0
    expect((await play([done, 'Encountered an unexpected exception', 'Stopping server', 'Saving worlds'])).status).toBe('crashed')
    expect((await play(['**** FAILED TO BIND TO PORT!', 'Stopping server'])).lastError).toMatch(/Порт/)
  })

  it('a failed start whose Java stays alive is closed, not "starting" forever', async () => {
    const { ManagedServer } = await import('../src/main/core/ServerProcessManager')
    const { spawn } = await import('node:child_process')
    const s = new ManagedServer({ id: 'x', name: 'X', directory: tmp(), jarFile: 'server.jar', javaPath: 'java', type: 'fabric', version: '1.21.1' } as never, { stopTimeoutSec: () => 5, allocRconPort: async () => 1, onConfigChange: () => undefined })
    const raw = s as unknown as { proc: unknown; onLine(l: string, src: string): void; onProcessGone(code: number | null): void }
    const lingering = () => {
      const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform !== 'win32' })
      p.on('exit', (code) => raw.onProcessGone(code))
      raw.proc = p
      s.setState({ status: 'starting' })
      return p
    }
    s.lingerMs = 100
    let p = lingering()
    raw.onLine("[12:00:00] [main/WARN]: Failed to load datapacks, can't proceed with server load.", 'stdout')
    await new Promise((r) => p.once('exit', r))
    expect(s.state.status).toBe('crashed')
    expect(s.state.lastError).toMatch(/не успев запуститься/)
    // /stop in the console, the world is saved, and a mod's thread keeps Java alive: a normal stop
    const raw2 = s as unknown as { fatalSeen: boolean }
    raw2.fatalSeen = false
    p = lingering()
    for (const l of [done, 'Stopping the server', 'Stopping server', 'ThreadedAnvilChunkStorage: All dimensions are saved']) raw.onLine(`[12:00:00] [Server thread/INFO]: ${l}`, 'stdout')
    await new Promise((r) => p.once('exit', r))
    expect(s.state.status).toBe('offline')
  }, 15_000)

  it('is a normal stop after /stop, and a missing EULA is no crash', async () => {
    expect((await play([done, 'Stopping the server', 'Stopping server'])).status).toBe('offline')
    expect((await play([done, '[Steve: Stopping the server]', 'Stopping server'])).status).toBe('offline')
    expect((await play([done, 'Stopping server'])).status).toBe('offline')
    expect((await play(['You need to agree to the EULA in order to run the server. Go to eula.txt for more info.'])).status).toBe('offline')
    // chat cannot fake it
    expect((await play([done, '<Steve> Encountered an unexpected exception', 'Stopping server'])).status).toBe('offline')
  })
})

describe('restoring a backup', () => {
  it('no start while the world is being replaced; afterwards it starts normally', async () => {
    const { core, id } = await setupServer('server-port=0\nlevel-name=world\n', process.execPath)
    const dir = core.server(id).dir
    mkdirSync(join(dir, 'world', 'region'), { recursive: true })
    writeFileSync(join(dir, 'world', 'level.dat'), 'OLD')
    writeFileSync(join(dir, 'world', 'region', 'r.0.0.mca'), Buffer.alloc(2 * 1024 * 1024, 1))
    const backup = await core.backups.createBackup(id, 'manual', 'test')
    writeFileSync(join(dir, 'world', 'level.dat'), 'NEW')
    const restoring = core.backups.restore(id, backup.id, false)
    // the very start of the server process is refused while the files are replaced
    await expect(core.server(id).start()).rejects.toThrow(/восстановление из бэкапа/)
    await restoring
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(join(dir, 'world', 'level.dat'), 'utf8')).toBe('OLD')
    expect(core.backups.isRestoring(id)).toBe(false)
  }, 30_000)
})

describe('pressing START twice', () => {
  it('launches one server process, the second start is refused', async () => {
    const { ServerProcessManager } = await import('../src/main/core/ServerProcessManager')
    const dir = tmp()
    writeFileSync(join(dir, 'server.jar'), 'x')
    writeFileSync(join(dir, 'eula.txt'), 'eula=true')
    writeFileSync(join(dir, 'server.properties'), 'server-port=0\n')
    const pm = new ServerProcessManager({ stopTimeoutSec: () => 5, onConfigChange: () => undefined })
    const s = pm.add({ id: 'twice', name: 'Twice', directory: dir, jarFile: 'server.jar', javaPath: process.execPath, memoryMinGB: 0, memoryMaxGB: 1, jvmArgs: '', serverArgs: '', type: 'vanilla', version: '1.21.1', autoRcon: false, autoRestart: false, createdAt: 0 } as never)
    const r = await Promise.allSettled([s.start(), s.start()])
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(s.getLogs().filter((l) => /Запуск:/.test(l.text))).toHaveLength(1)
    await s.waitForExit()
  }, 20_000)

  it('through the app too: a start while another is still in its checks is refused', async () => {
    const { core, id } = await setupServer('server-port=0\n', process.execPath)
    const r = await Promise.allSettled([core.startServer(id), core.startServer(id)])
    expect(r.filter((x) => x.status === 'rejected').map((x) => String((x as PromiseRejectedResult).reason))).toEqual([expect.stringMatching(/RUNNING/)])
    await core.server(id).waitForExit()
  }, 20_000)
})

describe('STOP while a start is still being prepared', () => {
  it('calls the start off instead of launching the server anyway', async () => {
    const gone = join(tmpdir(), 'no-such-java-dir', 'bin', 'java.exe')
    const { core, id } = await setupServer('server-port=0\n', gone)
    ;(globalThis as { javaDelay?: number }).javaDelay = 400
    try {
      const starting = core.startServer(id)
      await new Promise((r) => setTimeout(r, 100))
      await core.stopServer(id)
      await starting
    } finally {
      ;(globalThis as { javaDelay?: number }).javaDelay = 0
    }
    const s = core.server(id)
    expect(s.isRunning()).toBe(false)
    const log = s.getLogs().map((l) => l.text).join('\n')
    expect(log).toMatch(/Запуск отменён/)
    expect(log).not.toMatch(/Запуск: /)
  })
})
