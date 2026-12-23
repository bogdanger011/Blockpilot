// Unit tests for the Node-side core modules (no Electron, no network).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server, type Socket } from 'node:net'
import { gzipSync } from 'node:zlib'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import yazl from 'yazl'
import { parseProperties, updatePropertiesText } from '../src/main/core/ConfigParser'
import { classifyLine, parseAddress, parseEvent, stripFormatting } from '../src/main/core/LogParser'
import { encodePacket, RconClient } from '../src/main/core/RconClient'
import { parseNbt } from '../src/main/core/NbtReader'
import {
  entityDataValue,
  inventoryFromNbt,
  offlineUuid,
  parseListUuids,
  parseSnbtNumber,
  parseSnbtPos,
  parseSparkPing,
  parseStatsJson
} from '../src/main/core/PlayerTracker'
import { parseMsptOutput, parseTpsOutput } from '../src/main/core/ResourceMonitor'
import { ModManager, parseModsToml, parsePluginYml } from '../src/main/core/ModManager'
import { BackupManager, type BackupTarget } from '../src/main/core/BackupManager'
import { safeResolve } from '../src/main/core/FileManager'
import { buildLaunchArgs, ManagedServer, saveAllCommand, splitArgs } from '../src/main/core/ServerProcessManager'
import { versionFromFileName } from '../src/main/core/ServerDetector'
import { isJavaShim, parseJavaHome, parseJavaVersionOutput } from '../src/main/core/JavaDetector'
import { isPrivateIp } from '../src/main/core/GeoIp'
import { actionToCommands } from '../src/main/CraftCore'
import { compareMcVersions, DEFAULT_BACKUP_SETTINGS, recommendedJavaFor } from '../src/shared/minecraft'
import type { ServerConfig } from '../src/shared/types'

const tmp = mkdtempSync(join(tmpdir(), 'cc-test-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

// ---------------------------------------------------------------- properties
describe('ConfigParser (server.properties)', () => {
  const text = '#Minecraft server properties\n#Mon Dec 01\nmotd=A Minecraft Server\nrcon.password=a\\:b\\=c\nlevel-name=world\npvp=true\n'
  it('parses escapes and keeps values', () => {
    const p = parseProperties(text)
    expect(p.motd).toBe('A Minecraft Server')
    expect(p['rcon.password']).toBe('a:b=c')
    expect(p.pvp).toBe('true')
  })
  it('updates in place, keeps comments/order, appends new keys, escapes unicode', () => {
    const out = updatePropertiesText(text, { pvp: 'false', 'enable-rcon': 'true', motd: 'Привет §a' })
    expect(out.startsWith('#Minecraft server properties\n#Mon Dec 01\n')).toBe(true)
    expect(out).toContain('pvp=false')
    expect(out.indexOf('pvp=false')).toBeLessThan(out.indexOf('enable-rcon=true'))
    expect(out).toContain('motd=\\u041f\\u0440\\u0438\\u0432\\u0435\\u0442 \\u00a7a')
    expect(parseProperties(out).motd).toBe('Привет §a')
  })
})

// ---------------------------------------------------------------- logs
describe('LogParser', () => {
  it('classifies vanilla / paper / forge levels and stack traces', () => {
    expect(classifyLine('[12:00:00] [Server thread/INFO]: Done (3.1s)!')).toBe('info')
    expect(classifyLine('[12:00:00 WARN]: Can\'t keep up!')).toBe('warn')
    expect(classifyLine('[10Dec2026 12:34:56.123] [Server thread/ERROR] [net.minecraft.server.MinecraftServer/]: boom')).toBe('error')
    expect(classifyLine('\tat net.minecraft.Foo.bar(Foo.java:1)', 'error')).toBe('error')
    expect(classifyLine('[12:00:00] [Server thread/INFO]: <Steve> hello')).toBe('chat')
  })
  it('strips ANSI and § codes', () => {
    expect(stripFormatting('\u001b[32m§aTPS\u001b[0m')).toBe('TPS')
  })
  it('extracts player and server events', () => {
    expect(parseEvent('[12:00:00] [User Authenticator #1/INFO]: UUID of player Steve is 069a79f4-44e9-4726-a5be-fca90e38aaf5')).toEqual({
      kind: 'uuid',
      name: 'Steve',
      uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5'
    })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: Steve[/127.0.0.1:54321] logged in with entity id 123 at (0.5, 64.0, -10.25)')).toMatchObject({
      kind: 'login',
      name: 'Steve',
      ip: '127.0.0.1',
      x: 0.5,
      y: 64,
      z: -10.25
    })
    expect(parseEvent('[12:00:00 INFO]: Alex[/95.10.1.2:5555] logged in with entity id 7 at ([world_nether]1.0, 70.0, 2.0)')).toMatchObject({
      kind: 'login',
      name: 'Alex',
      ip: '95.10.1.2',
      world: 'world_nether'
    })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: Steve joined the game')).toEqual({ kind: 'join', name: 'Steve' })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: Steve lost connection: Disconnected')).toEqual({ kind: 'leave', name: 'Steve', reason: 'Disconnected' })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: Done (8.412s)! For help, type "help"')).toEqual({ kind: 'done', seconds: 8.412 })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: Starting minecraft server version 26.4')).toEqual({ kind: 'version', version: '26.4' })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: RCON running on 0.0.0.0:25575')).toEqual({ kind: 'rcon-ready', port: 25575 })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: [Rcon: Saved the game]')).toEqual({ kind: 'saved' })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: [Steve: Set own game mode to Creative Mode]')).toEqual({ kind: 'gamemode', name: 'Steve', mode: 'creative' })
    expect(parseEvent('[12:00:00] [Server thread/INFO]: You need to agree to the EULA in order to run the server.')).toEqual({ kind: 'eula' })
  })
  it('parses IPv4 / IPv6 addresses', () => {
    expect(parseAddress('/127.0.0.1:5555')).toBe('127.0.0.1')
    expect(parseAddress('/[0:0:0:0:0:0:0:1]:5555')).toBe('0:0:0:0:0:0:0:1')
  })
})

// ---------------------------------------------------------------- RCON
/** Fake server with vanilla's quirk: >1 packet in a single read kills the connection. */
function fakeRcon(password: string): Promise<{ server: Server; port: number; coalesced: () => number }> {
  let coalesced = 0
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      let authed = false
      sock.on('data', (buf) => {
        const size = buf.readInt32LE(0)
        if (size !== buf.length - 4) {
          coalesced++
          sock.destroy()
          return
        }
        const id = buf.readInt32LE(4)
        const type = buf.readInt32LE(8)
        const body = buf.toString('utf8', 12, buf.length - 2)
        if (type === 3) {
          authed = body === password
          sock.write(encodePacket(authed ? id : -1, 2, ''))
        } else if (type === 2 && authed) {
          const out = body === 'big' ? 'x'.repeat(10000) : body === 'tps' ? '§6TPS from last 1m, 5m, 15m: §a20.0, §a19.5, §a19.8' : `ok:${body}`
          for (let i = 0; i < out.length; i += 4096) sock.write(encodePacket(id, 0, out.slice(i, i + 4096)))
          if (out.length === 0) sock.write(encodePacket(id, 0, ''))
        } else {
          sock.write(encodePacket(id, 0, `Unknown request ${type.toString(16)}`))
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({ server, port: typeof addr === 'object' && addr ? addr.port : 0, coalesced: () => coalesced })
    })
  })
}

describe('RconClient', () => {
  let srv: Awaited<ReturnType<typeof fakeRcon>>
  beforeAll(async () => {
    srv = await fakeRcon('secret')
  })
  afterAll(() => srv.server.close())

  it('rejects a wrong password', async () => {
    const c = new RconClient()
    await expect(c.connect('127.0.0.1', srv.port, 'nope')).rejects.toThrow(/пароль/)
    c.close()
  })
  it('executes serialized commands, reassembles >4096 byte responses, strips colors', async () => {
    const c = new RconClient()
    await c.connect('127.0.0.1', srv.port, 'secret')
    const [a, big, b, tps] = await Promise.all([c.exec('list'), c.exec('big'), c.exec('say hi'), c.exec('tps')])
    expect(a).toBe('ok:list')
    expect(big).toHaveLength(10000)
    expect(b).toBe('ok:say hi')
    expect(tps).toBe('TPS from last 1m, 5m, 15m: 20.0, 19.5, 19.8')
    expect(srv.coalesced()).toBe(0)
    expect(c.connected).toBe(true)
    c.close()
  })
})

// ---------------------------------------------------------------- NBT + players
function nbtWriter() {
  const parts: Buffer[] = []
  const str = (s: string) => {
    const b = Buffer.from(s, 'utf8')
    const l = Buffer.alloc(2)
    l.writeUInt16BE(b.length)
    parts.push(l, b)
  }
  const byte = (n: number) => parts.push(Buffer.from([n & 0xff]))
  const int = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeInt32BE(n)
    parts.push(b)
  }
  const float = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeFloatBE(n)
    parts.push(b)
  }
  const double = (n: number) => {
    const b = Buffer.alloc(8)
    b.writeDoubleBE(n)
    parts.push(b)
  }
  return {
    parts,
    str,
    tag(type: number, name: string) {
      byte(type)
      str(name)
    },
    byte,
    int,
    float,
    double,
    end: () => byte(0),
    buf: () => Buffer.concat(parts)
  }
}

describe('NBT / players', () => {
  it('computes offline-mode UUIDs like Java', () => {
    expect(offlineUuid('Notch')).toBe('b50ad385-829d-3141-a216-7e7d7539ba7f')
    expect(offlineUuid('Steve')).toBe('5627dd98-e6be-3c21-b8a8-e92344183641')
  })

  it('reads a gzipped playerdata file (1.20.5+ item format + 1.21.5 equipment)', () => {
    const w = nbtWriter()
    w.tag(10, '')
    w.tag(5, 'Health')
    w.float(17.5)
    w.tag(3, 'SelectedItemSlot')
    w.int(2)
    w.tag(9, 'Pos')
    w.byte(6)
    w.int(3)
    w.double(1.5)
    w.double(64)
    w.double(-3)
    // Inventory: [{Slot:0b,id:"minecraft:diamond_sword",count:1,components:{"minecraft:enchantments":{levels:{"minecraft:sharpness":5}}}}, {Slot:103b,id:"minecraft:iron_helmet",count:1}]
    w.tag(9, 'Inventory')
    w.byte(10)
    w.int(2)
    w.tag(1, 'Slot')
    w.byte(0)
    w.tag(8, 'id')
    w.str('minecraft:diamond_sword')
    w.tag(3, 'count')
    w.int(1)
    w.tag(10, 'components')
    w.tag(10, 'minecraft:enchantments')
    w.tag(10, 'levels')
    w.tag(3, 'minecraft:sharpness')
    w.int(5)
    w.end()
    w.end()
    w.end()
    w.end()
    w.tag(1, 'Slot')
    w.byte(103)
    w.tag(8, 'id')
    w.str('minecraft:iron_helmet')
    w.tag(1, 'Count') // legacy byte count
    w.byte(1)
    w.end()
    w.tag(10, 'equipment')
    w.tag(10, 'offhand')
    w.tag(8, 'id')
    w.str('minecraft:shield')
    w.tag(3, 'count')
    w.int(1)
    w.end()
    w.end()
    w.end()
    const root = parseNbt(gzipSync(w.buf()))
    expect(root.Health).toBeCloseTo(17.5)
    const inv = inventoryFromNbt(root, 'Steve')
    expect(inv.inventory).toHaveLength(1)
    expect(inv.inventory[0]).toMatchObject({ id: 'minecraft:diamond_sword', count: 1, enchantments: [{ id: 'minecraft:sharpness', level: 5 }] })
    expect(inv.armor.head?.id).toBe('minecraft:iron_helmet')
    expect(inv.offhand?.id).toBe('minecraft:shield')
    expect(inv.selectedSlot).toBe(2)
  })

  it('parses stats, list uuids, entity data, spark ping', () => {
    const st = parseStatsJson({
      stats: {
        'minecraft:custom': { 'minecraft:deaths': 3, 'minecraft:play_time': 72000, 'minecraft:walk_one_cm': 1000, 'minecraft:sprint_one_cm': 500 },
        'minecraft:mined': { 'minecraft:stone': 10, 'minecraft:dirt': 5 }
      }
    })
    expect(st).toMatchObject({ deaths: 3, playTimeTicks: 72000, distanceCm: 1500, blocksMined: 15 })
    expect(parseListUuids('There are 2 of a max of 20 players online: Steve (069a79f4-44e9-4726-a5be-fca90e38aaf5), Alex (11111111-2222-3333-4444-555555555555)')).toEqual({
      max: 20,
      players: [
        { name: 'Steve', uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5' },
        { name: 'Alex', uuid: '11111111-2222-3333-4444-555555555555' }
      ]
    })
    expect(parseListUuids('There are 0 of a max of 20 players online: ')).toEqual({ max: 20, players: [] })
    expect(parseSnbtPos(entityDataValue('Steve has the following entity data: [12.5d, 64.0d, -3.25d]'))).toEqual({ x: 12.5, y: 64, z: -3.25 })
    expect(parseSnbtNumber(entityDataValue('Steve has the following entity data: 20.0f'))).toBe(20)
    expect(parseSparkPing('[⚡] Player Steve has 45 ms ping.')).toBe(45)
  })
})

// ---------------------------------------------------------------- TPS / misc parsers
describe('parsers', () => {
  it('reads TPS from Paper, Forge, NeoForge and vanilla tick query', () => {
    expect(parseTpsOutput('TPS from last 1m, 5m, 15m: *20.0, 19.9, 19.8')).toEqual({ tps: 20, mspt: null })
    expect(parseTpsOutput('Overall: Mean tick time: 4.000 ms. Mean TPS: 20.000')).toEqual({ tps: 20, mspt: 4 })
    expect(parseTpsOutput('Overall: 18.500 TPS (54.054 ms/tick)')).toEqual({ tps: 18.5, mspt: 54.054 })
    expect(parseTpsOutput('The game is running normallyTarget tick rate: 20.0 per second.\nAverage time per tick: 0.2ms (Target: 50.0ms)')).toEqual({ tps: 20, mspt: 0.2 })
    expect(parseTpsOutput('Average time per tick: 100.0ms (Target: 50.0ms)')?.tps).toBe(10)
  })
  it('reads the same answers with a decimal comma (Russian, German… system locale)', () => {
    expect(parseTpsOutput('The game is running normallyTarget tick rate: 20,0 per second.\nAverage time per tick: 1,3ms (Target: 50,0ms)')).toEqual({ tps: 20, mspt: 1.3 })
    expect(parseTpsOutput('Average time per tick: 306,4ms (Target: 50,0ms)')?.tps).toBeCloseTo(3.26, 2)
    expect(parseTpsOutput('TPS from last 1m, 5m, 15m: 18,5, 19,9, 20,0')).toEqual({ tps: 18.5, mspt: null })
    expect(parseTpsOutput('TPS from last 1m, 5m, 15m: 20, 19, 18')).toEqual({ tps: 20, mspt: null })
    expect(parseTpsOutput('Overall: Mean tick time: 4,000 ms. Mean TPS: 20,000')).toEqual({ tps: 20, mspt: 4 })
    expect(parseTpsOutput('Overall: 18,500 TPS (54,054 ms/tick)')).toEqual({ tps: 18.5, mspt: 54.054 })
    expect(parseMsptOutput('◴ 1,2/0,8/3,1, 1,4/0,9/5,0')).toBe(1.2)
    expect(parseMsptOutput('◴ 1.2/0.8/3.1, 1.4/0.9/5.0')).toBe(1.2)
  })
  it('versions, java, ips', () => {
    expect(versionFromFileName('paper-1.21.1-133.jar')).toBe('1.21.1')
    expect(versionFromFileName('purpur-26.3-2400.jar')).toBe('26.3')
    expect(versionFromFileName('minecraft_server.1.12.2.jar')).toBe('1.12.2')
    expect(compareMcVersions('26.1', '1.21.11')).toBeGreaterThan(0)
    expect(recommendedJavaFor('26.4')).toBe(25)
    expect(recommendedJavaFor('1.21.1')).toBe(21)
    expect(recommendedJavaFor('1.18.2')).toBe(17)
    expect(recommendedJavaFor('1.12.2')).toBe(8)
    expect(parseJavaVersionOutput('openjdk version "21.0.5" 2024-10-15\nOpenJDK Runtime Environment Temurin-21.0.5+11')).toEqual({ version: '21.0.5', major: 21, vendor: 'Eclipse Temurin' })
    // Oracle's PATH launcher: the server would run as its child, and its 10 MB would be shown as the server's memory
    expect(isJavaShim('C:\\Program Files\\Common Files\\Oracle\\Java\\javapath\\java.exe')).toBe(true)
    expect(isJavaShim('C:\\Program Files (x86)\\Common Files\\Oracle\\Java\\java8path\\java.exe')).toBe(true)
    expect(isJavaShim('C:\\Program Files\\Java\\jdk-21\\bin\\java.exe')).toBe(false)
    expect(parseJavaHome('Property settings:\r\n    java.home = C:\\Program Files\\Java\\jdk-26.0.1\r\n    java.version = 26.0.1\r\n')).toBe('C:\\Program Files\\Java\\jdk-26.0.1')
    expect(parseJavaVersionOutput('java version "1.8.0_421"\nJava(TM) SE Runtime Environment')?.major).toBe(8)
    expect(isPrivateIp('192.168.1.5')).toBe(true)
    expect(isPrivateIp('8.8.8.8')).toBe(false)
  })
  it('builds launch args (jar and Forge args file)', () => {
    const cfg = { memoryMinGB: 2, memoryMaxGB: 8, jvmArgs: '-XX:+UseG1GC "-Dfoo=a b"', jarFile: 'server.jar', serverArgs: 'nogui' } as ServerConfig
    const args = buildLaunchArgs(cfg)
    expect(args).toContain('-Dfile.encoding=UTF-8')
    expect(buildLaunchArgs({ ...cfg, jvmArgs: '-Dfile.encoding=cp1251' }).filter((a) => a.startsWith('-Dfile.encoding'))).toEqual(['-Dfile.encoding=cp1251'])
    expect(args.slice(0, 2)).toEqual(['-Xms2G', '-Xmx8G'])
    expect(args).toContain('-Dfoo=a b')
    expect(args.slice(-3)).toEqual(['-jar', 'server.jar', 'nogui'])
    const forge = buildLaunchArgs({ ...cfg, jarFile: 'libraries/net/neoforged/neoforge/21.1.77/win_args.txt' }, true)
    expect(forge[0]).toBe('@user_jvm_args.txt')
    expect(forge).toContain('@libraries/net/neoforged/neoforge/21.1.77/win_args.txt')
    expect(splitArgs(`a "b c" 'd'`)).toEqual(['a', 'b c', 'd'])
  })
  it('maps player actions to safe commands', () => {
    expect(actionToCommands({ type: 'kick', player: 'Steve', reason: 'bye\nstop' }, 'vanilla')).toEqual(['kick Steve bye stop'])
    expect(actionToCommands({ type: 'give', player: 'Steve', item: 'diamond', count: 99999 }, 'vanilla')).toEqual(['give Steve minecraft:diamond 6400'])
    expect(actionToCommands({ type: 'tp-coords', player: 'Steve', x: 1, y: 2, z: 3, dimension: 'minecraft:the_nether' }, 'paper')).toEqual([
      'execute in minecraft:the_nether run tp Steve 1 2 3'
    ])
    expect(() => actionToCommands({ type: 'kick', player: 'x; stop' }, 'vanilla')).toThrow()
    expect(() => actionToCommands({ type: 'mute', player: 'Steve' }, 'vanilla')).toThrow(/плагин/)
    expect(actionToCommands({ type: 'mute', player: 'Steve' }, 'paper')).toEqual(['mute Steve'])
  })
  it('keeps file manager paths inside the server folder', () => {
    expect(safeResolve('/srv/mc', 'world/level.dat')).toBe(resolve('/srv/mc', 'world/level.dat'))
    expect(() => safeResolve('/srv/mc', '../etc/passwd')).toThrow()
    expect(() => safeResolve('/srv/mc', '/../../x')).toThrow()
  })
})

// ---------------------------------------------------------------- mods
function makeJar(path: string, files: Record<string, string | Buffer>): Promise<void> {
  return new Promise((resolve, reject) => {
    const z = new yazl.ZipFile()
    for (const [name, content] of Object.entries(files)) z.addBuffer(Buffer.from(content), name)
    z.end()
    z.outputStream.pipe(createWriteStream(path)).on('close', () => resolve()).on('error', reject)
  })
}

describe('ModManager', () => {
  const dir = join(tmp, 'modsrv')
  const ref = { dir, type: 'fabric' as const, version: '1.21.1', isRunning: () => false }
  beforeAll(async () => {
    mkdirSync(join(dir, 'mods'), { recursive: true })
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    await makeJar(join(dir, 'mods', 'sodium.jar'), {
      'fabric.mod.json': JSON.stringify({ id: 'sodium', name: 'Sodium', version: '0.6.0', description: 'Fast', authors: ['jelly', { name: 'Caffeine' }], icon: 'assets/icon.png' }),
      'assets/icon.png': png
    })
    await makeJar(join(dir, 'mods', 'create.jar.disabled'), {
      'META-INF/mods.toml': `modLoader="javafml"\nlogoFile="logo.png"\n[[mods]]\nmodId="create"\nversion="\${file.jarVersion}"\ndisplayName="Create"\ndescription='''\nMechanical\npower\n'''\n[[dependencies.create]]\nmodId="forge"`,
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nImplementation-Version: 6.0.4\n'
    })
    writeFileSync(join(tmp, 'not-a-jar.jar'), 'hello')
  })

  it('reads fabric + forge metadata incl. icon, manifest version, disabled state', async () => {
    const m = new ModManager()
    const list = await m.list('s1', ref)
    expect(list.map((x) => x.name)).toEqual(['Create', 'Sodium'])
    const sodium = list.find((x) => x.id === 'sodium')!
    expect(sodium).toMatchObject({ version: '0.6.0', loader: 'fabric', enabled: true, authors: ['jelly', 'Caffeine'] })
    expect(sodium.iconDataUrl).toMatch(/^data:image\/png;base64,/)
    const create = list.find((x) => x.id === 'create')!
    expect(create).toMatchObject({ version: '6.0.4', loader: 'forge', enabled: false, description: 'Mechanical power' })
  })

  it('toggles via .disabled and validates installs', async () => {
    const m = new ModManager()
    expect(await m.setEnabled(ref, 'mods', 'create.jar.disabled', true)).toBe('create.jar')
    expect(existsSync(join(dir, 'mods', 'create.jar'))).toBe(true)
    await m.setEnabled(ref, 'mods', 'sodium.jar', false)
    expect(existsSync(join(dir, 'mods', 'sodium.jar.disabled'))).toBe(true)
    const res = await m.install(ref, [join(tmp, 'not-a-jar.jar'), join(dir, 'mods', 'create.jar')])
    expect(res[0].status).toBe('failed')
    expect(res[1].status).toBe('replaced')
    await expect(m.setEnabled(ref, 'mods', '../evil.jar', true)).rejects.toThrow()
  })

  it('parses plugin.yml and mods.toml helpers', () => {
    expect(parsePluginYml('name: LuckPerms\nversion: "5.4.1"\nauthors: [Luck, lucko]\nmain: me.lucko.X', 'bukkit')).toMatchObject({
      name: 'LuckPerms',
      version: '5.4.1',
      authors: ['Luck', 'lucko']
    })
    expect(parseModsToml('[[mods]]\nmodId="x"\nversion="1.2"\ndisplayName="X"', 'neoforge').version).toBe('1.2')
  })
})

// ---------------------------------------------------------------- backups
describe('BackupManager (rotation never touches manual backups)', () => {
  const serverDir = join(tmp, 'bksrv')
  const root = join(tmp, 'backups')
  let bm: BackupManager
  const target: BackupTarget = {
    id: 'srv1',
    dir: serverDir,
    name: 'Test',
    version: '1.21.1',
    settings: { ...DEFAULT_BACKUP_SETTINGS, maxAutoBackups: 5 },
    isRunning: () => false,
    isOnline: () => false,
    command: async () => true,
    saveAll: async () => true,
    log: () => undefined
  }
  beforeAll(() => {
    for (const w of ['world', 'world_nether']) {
      mkdirSync(join(serverDir, w, 'region'), { recursive: true })
      writeFileSync(join(serverDir, w, 'level.dat'), `level-${w}`)
      writeFileSync(join(serverDir, w, 'region', 'r.0.0.mca'), Buffer.alloc(20000, 7))
      writeFileSync(join(serverDir, w, 'session.lock'), 'lock')
    }
    mkdirSync(join(serverDir, 'logs'), { recursive: true })
    writeFileSync(join(serverDir, 'logs', 'latest.log'), 'x')
    writeFileSync(join(serverDir, 'server.properties'), 'pvp=true\n')
    bm = new BackupManager(() => root)
    bm.register(target)
  })
  afterAll(() => bm.dispose())

  it('keeps at most N auto backups, manual ones are untouched', async () => {
    const m1 = await bm.createBackup('srv1', 'manual', 'first')
    expect(m1.worlds).toEqual(['world', 'world_nether'])
    for (let i = 0; i < 7; i++) await bm.createBackup('srv1', 'auto')
    const m2 = await bm.createBackup('srv1', 'manual')
    const list = await bm.list('srv1')
    expect(list.filter((b) => b.type === 'auto')).toHaveLength(5)
    expect(list.filter((b) => b.type === 'manual').map((b) => b.id).sort()).toEqual([m1.id, m2.id].sort())
    expect(readdirSync(join(root, 'srv1', 'manual')).filter((f) => f.endsWith('.zip'))).toHaveLength(2)
    expect(list.find((b) => b.id === m1.id)?.comment).toBe('first')
    const st = await bm.status('srv1')
    expect(st.autoCount).toBe(5)
    expect(st.manualCount).toBe(2)
  })

  it('restores worlds (session.lock excluded, other files untouched)', async () => {
    const backup = (await bm.list('srv1')).find((b) => b.type === 'manual')!
    writeFileSync(join(serverDir, 'world', 'level.dat'), 'CORRUPTED')
    writeFileSync(join(serverDir, 'world', 'garbage.txt'), 'new file')
    await bm.restore('srv1', backup.id, false)
    expect(readFileSync(join(serverDir, 'world', 'level.dat'), 'utf8')).toBe('level-world')
    expect(existsSync(join(serverDir, 'world', 'garbage.txt'))).toBe(false)
    expect(existsSync(join(serverDir, 'world', 'session.lock'))).toBe(false)
    expect(readFileSync(join(serverDir, 'server.properties'), 'utf8')).toBe('pvp=true\n')
    expect(existsSync(join(serverDir, '.blockpilot-restore'))).toBe(false)
  })

  it('full-scope backups skip logs/', async () => {
    target.settings = { ...target.settings, scope: 'full' }
    const b = await bm.createBackup('srv1', 'manual', 'full')
    const { listTopLevel } = await import('../src/main/core/zip')
    const top = await listTopLevel(b.filePath)
    expect(top).toContain('server.properties')
    expect(top).toContain('world')
    expect(top).not.toContain('logs')
  })
})

// ---------------------------------------------------------------- one-click install helpers
import { adoptiumFeature, adoptiumPlatform } from '../src/main/core/JavaInstaller'
import { resolveForgeVersion } from '../src/main/core/ServerCatalog'
import { pickJava } from '../src/shared/minecraft'

describe('one-click install helpers', () => {
  const j = (major: number) => ({ path: `/java${major}`, version: `${major}.0`, major })
  it('picks Java: exact 8 for legacy, closest newer for modern', () => {
    expect(pickJava([j(17), j(21)], 8)).toBeUndefined()
    expect(pickJava([j(8), j(21)], 8)?.major).toBe(8)
    expect(pickJava([j(25), j(21)], 17)?.major).toBe(21)
    expect(pickJava([j(21)], 16)?.major).toBe(21)
    expect(pickJava([j(21)], 25)).toBeUndefined()
  })
  it('maps requirements to Adoptium builds and platforms', () => {
    expect([8, 16, 17, 21, 25].map(adoptiumFeature)).toEqual([8, 17, 17, 21, 25])
    expect(adoptiumPlatform('win32', 'x64')).toEqual({ os: 'windows', arch: 'x64' })
    expect(adoptiumPlatform('darwin', 'arm64')).toEqual({ os: 'mac', arch: 'aarch64' })
  })
  it('resolves Forge maven versions incl. legacy suffixes', () => {
    const promos = { '1.7.10-recommended': '10.13.4.1614', '1.20.1-recommended': '47.4.28', '1.20.1-latest': '47.4.29', '26.1-latest': '62.0.9' }
    const maven = ['1.7.10-10.13.4.1614-1.7.10', '1.20.1-47.4.28', '1.20.1-47.4.29', '26.1-62.0.9']
    expect(resolveForgeVersion('1.7.10', promos, maven)).toBe('1.7.10-10.13.4.1614-1.7.10')
    expect(resolveForgeVersion('1.20.1', promos, maven)).toBe('1.20.1-47.4.28')
    expect(resolveForgeVersion('26.1', promos, maven)).toBe('26.1-62.0.9')
    expect(resolveForgeVersion('1.2.3', promos, maven)).toBeNull()
  })
  it('detects a wrong Java from the server output', () => {
    expect(
      parseEvent('\tjava.lang.UnsupportedClassVersionError: net/minecraft/bundler/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 52.0')
    ).toEqual({ kind: 'java-mismatch', required: 21 })
    expect(parseEvent('java.lang.ClassCastException: class jdk.internal.loader.ClassLoaders$AppClassLoader cannot be cast to class java.net.URLClassLoader')).toEqual({
      kind: 'java-mismatch',
      required: 8
    })
  })
})

// ---------------------------------------------------------------- security: zip handling
import { crc32 } from 'node:zlib'
import { extractZipSafe, isSafeEntryName } from '../src/main/core/safeZip'

/** Minimal STORED zip writer that allows malicious names/attributes (yazl refuses them). */
function rawZip(entries: { name: string; data: string; symlink?: boolean }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const data = Buffer.from(e.data)
    const crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(data.length, 18)
    lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(name.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(0x031e, 4) // made by unix
    ch.writeUInt16LE(20, 6)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(data.length, 20)
    ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(name.length, 28)
    ch.writeUInt32LE(((e.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38)
    ch.writeUInt32LE(offset, 42)
    locals.push(lh, name, data)
    centrals.push(ch, name)
    offset += lh.length + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

describe('security: archive extraction', () => {
  it('validates entry names', () => {
    expect(isSafeEntryName('world/region/r.0.0.mca')).toBe(true)
    for (const bad of ['../evil.txt', 'world/../../evil', '/etc/passwd', 'C:/Windows/x', 'C:\\x', '..\\..\\x', 'a\0b']) expect(isSafeEntryName(bad)).toBe(false)
  })
  it('extracts normal archives and refuses traversal and symlinks', async () => {
    const dir = join(tmp, 'zipsec')
    mkdirSync(dir, { recursive: true })
    const good = join(dir, 'good.zip')
    writeFileSync(good, rawZip([{ name: 'world/level.dat', data: 'ok' }]))
    await extractZipSafe(good, join(dir, 'out1'))
    expect(readFileSync(join(dir, 'out1', 'world', 'level.dat'), 'utf8')).toBe('ok')

    const evil = join(dir, 'evil.zip')
    writeFileSync(evil, rawZip([{ name: '../escaped.txt', data: 'pwned' }]))
    await expect(extractZipSafe(evil, join(dir, 'out2'))).rejects.toThrow(/Небезопасный путь/)
    expect(existsSync(join(dir, 'escaped.txt'))).toBe(false)

    const link = join(dir, 'link.zip')
    writeFileSync(link, rawZip([{ name: 'world/link', data: '/etc', symlink: true }]))
    await expect(extractZipSafe(link, join(dir, 'out3'))).rejects.toThrow(/Символические ссылки/)
  })
  it('restore refuses a backup whose top-level entry is ".."', async () => {
    const srvDir = join(tmp, 'restoresec')
    mkdirSync(join(srvDir, 'world'), { recursive: true })
    writeFileSync(join(srvDir, 'world', 'level.dat'), 'x')
    const root = join(tmp, 'restoresec-backups')
    mkdirSync(join(root, 'srv2', 'manual'), { recursive: true })
    writeFileSync(join(root, 'srv2', 'manual', 'manual-evil.zip'), rawZip([{ name: '../x.txt', data: 'pwned' }]))
    const bm2 = new BackupManager(() => root)
    bm2.register({
      id: 'srv2',
      dir: srvDir,
      name: 'x',
      version: '1',
      settings: { ...DEFAULT_BACKUP_SETTINGS },
      isRunning: () => false,
      isOnline: () => false,
      command: async () => true,
      saveAll: async () => true,
      log: () => undefined
    })
    await expect(bm2.restore('srv2', 'manual/manual-evil.zip', false)).rejects.toThrow(/небезопасен/)
    expect(existsSync(join(srvDir, 'world', 'level.dat'))).toBe(true)
    bm2.dispose()
  })
})

// ---------------------------------------------------------------- security: IPC origin, executables, symlinks
import { symlinkSync } from 'node:fs'
import { isTrustedSender } from '../src/main/security'
import { isExecutableFile, safeResolveReal } from '../src/main/core/FileManager'

describe('security: app boundaries', () => {
  it('accepts IPC only from the app window', () => {
    expect(isTrustedSender('file:///C:/Program%20Files/BlockPilot/resources/app.asar/out/renderer/index.html', '')).toBe(true)
    expect(isTrustedSender('file:///opt/BlockPilot/resources/app.asar/out/renderer/index.html#x', '')).toBe(true)
    expect(isTrustedSender('http://localhost:5173/', 'http://localhost:5173')).toBe(true)
    expect(isTrustedSender('https://evil.example/', '')).toBe(false)
    expect(isTrustedSender('file:///tmp/evil.html', '')).toBe(false)
    expect(isTrustedSender(undefined, '')).toBe(false)
  })
  it('recognises executables that must never be opened', () => {
    for (const f of ['run.bat', 'start.cmd', 'x.EXE', 'server.jar', 'evil.ps1', 'a.vbs', 'link.lnk', 'start.sh']) expect(isExecutableFile(f)).toBe(true)
    for (const f of ['server.properties', 'ops.json', 'latest.log', 'server-icon.png']) expect(isExecutableFile(f)).toBe(false)
  })
  it.skipIf(process.platform === 'win32')('blocks symlinks that lead outside the server folder', async () => {
    const srv = join(tmp, 'symsrv')
    const outside = join(tmp, 'outside-secret')
    mkdirSync(srv, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'secret.txt'), 'top secret')
    symlinkSync(outside, join(srv, 'escape'))
    await expect(safeResolveReal(srv, 'escape/secret.txt')).rejects.toThrow(/за пределы/)
    await expect(safeResolveReal(srv, 'escape/new-file.txt')).rejects.toThrow(/за пределы/)
    expect(await safeResolveReal(srv, 'world/level.dat')).toBe(join(srv, 'world', 'level.dat'))
  })
})

describe('downloads', () => {
  it('refuses plain-HTTP and non-web URLs before any request is made', async () => {
    const { downloadFile } = await import('../src/main/core/http')
    const dest = join(mkdtempSync(join(tmpdir(), 'bp-dl-')), 'x.jar')
    await expect(downloadFile('http://example.com/server.jar', dest)).rejects.toThrow(/HTTPS/)
    await expect(downloadFile('file:///etc/passwd', dest)).rejects.toThrow(/HTTPS/)
    expect(existsSync(dest)).toBe(false)
  })
})

describe('a server that floods its console', () => {
  it('Paper before 1.10 gets no "flush": it never ends there', () => {
    expect(saveAllCommand('paper', '1.8.8')).toBe('save-all')
    expect(saveAllCommand('paper', '1.9.4')).toBe('save-all')
    expect(saveAllCommand('paper', '1.10.2')).toBe('save-all flush')
    expect(saveAllCommand('paper', '26.4.1')).toBe('save-all flush')
    expect(saveAllCommand('vanilla', '1.8.8')).toBe('save-all flush')
    expect(saveAllCommand('forge', '1.7.10')).toBe('save-all flush')
  })

  it('does not freeze the program: repeats are counted, the buffer stays small', () => {
    const s = new ManagedServer({ id: 'f', name: 'F', directory: '.', type: 'paper', version: '1.8.8' } as never, {} as never)
    const feed = (s as unknown as { onChunk(src: string, d: string): void }).onChunk.bind(s, 'stdout')
    const started = Date.now()
    feed('[12:00:01] [Server thread/INFO]: ThreadedAnvilChunkStorage (world): All chunks are saved\n'.repeat(200_000))
    feed('[12:00:02 INFO]: next\n')
    const texts = s.getLogs().map((l) => l.text)
    expect(texts.length).toBeLessThan(120)
    expect(texts.at(-2)).toMatch(/199.?\d{3}/)
    expect(texts.at(-1)).toMatch(/next/)
    feed(Array.from({ length: 100_000 }, (_, i) => `[12:00:03 INFO]: line ${i}\n`).join(''))
    expect(s.getLogs().length).toBeLessThanOrEqual(6000)
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('plain words instead of system errors', () => {
  it('a mod file held by the running server', async () => {
    const { lockedFile } = await import('../src/main/core/ModManager')
    expect(lockedFile(new Error('Operation was aborted'), 'a.jar').message).toMatch(/a\.jar.*остановите сервер/)
    expect(lockedFile(Object.assign(new Error('x'), { code: 'EBUSY' }), 'a.jar').message).toMatch(/остановите сервер/)
    expect(lockedFile(new Error('ENOENT: no such file'), 'a.jar').message).toBe('ENOENT: no such file')
  })

  it('a file that is not a zip', async () => {
    const { openZipBuffer } = await import('../src/main/core/zip')
    await expect(openZipBuffer(Buffer.from('not a zip at all, just some text'))).rejects.toThrow('не ZIP-архив')
  })
})
