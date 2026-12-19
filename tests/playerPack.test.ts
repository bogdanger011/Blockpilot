// «Pack for players»: a modpack goes into a fake .minecraft — own version and folder, every client mod,
// the launcher profile next to the player's own ones, and the server in the multiplayer list.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import yazl from 'yazl'
import { configureEnv, env } from '../src/main/core/env'
import { addLauncherProfile, addToServerList, installPackToMinecraft, packSlug } from '../src/main/core/PlayerPack'
import { readNbtTree } from '../src/main/core/NbtTree'

// a folder of the repo, not the OS temp folder: these tests stand in for .minecraft
const TEST_TMP = join(__dirname, '.tmp')
mkdirSync(TEST_TMP, { recursive: true })
const JAR = Buffer.from('PK fake mod')
const SHA1 = createHash('sha1').update(JAR).digest('hex')
const realFetch = env.fetch
const fetched: string[] = []

function makePack(): Promise<string> {
  const dir = mkdtempSync(join(TEST_TMP, 'ppack-'))
  const out = join(dir, 'pack.mrpack')
  const z = new yazl.ZipFile()
  const f = (path: string, client: string, server: string) => ({
    path,
    hashes: { sha1: SHA1 },
    env: { client, server },
    downloads: [`https://cdn.modrinth.com/data/x/${path.split('/').pop()}`],
    fileSize: JAR.length
  })
  z.addBuffer(
    Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        game: 'minecraft',
        versionId: '2.0',
        name: 'Horror Night',
        files: [f('mods/common.jar', 'required', 'required'), f('mods/sodium.jar', 'required', 'unsupported'), f('mods/server-only.jar', 'unsupported', 'required')],
        dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.14' }
      })
    ),
    'modrinth.index.json'
  )
  z.addBuffer(Buffer.from('a=1'), 'overrides/config/common.toml')
  z.addBuffer(Buffer.from('shaders=on'), 'client-overrides/options.txt')
  z.addBuffer(Buffer.from('srv=1'), 'server-overrides/config/server.toml')
  z.end()
  return new Promise((res) => z.outputStream.pipe(createWriteStream(out)).on('close', () => res(out)))
}

beforeAll(() => {
  configureEnv({
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      fetched.push(url)
      if (url.startsWith('https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.16.14/profile/json'))
        return new Response(
          JSON.stringify({
            id: 'fabric-loader-0.16.14-1.21.1',
            inheritsFrom: '1.21.1',
            mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
            libraries: []
          }),
          { status: 200 }
        )
      if (url.startsWith('https://cdn.modrinth.com/'))
        return new Response(new Uint8Array(JAR), {
          status: 200,
          headers: { 'content-length': String(JAR.length) }
        })
      return new Response('not found', { status: 404 })
    }) as typeof fetch
  })
})
afterAll(() => configureEnv({ fetch: realFetch }))

describe('pack for players', () => {
  it('makes safe names', () => {
    expect(packSlug('All the Mods 10: «Sky»!')).toBe('All-the-Mods-10-Sky')
    expect(packSlug('Тест FO')).toBe('Test-FO')
    expect(packSlug('DuoSoul: Боёвка + Чилл')).toBe('DuoSoul-Boevka-Chill')
    expect(packSlug('Щит и Юла')).toBe('Schit-i-Yula')
    // nothing Latin left: a hash, different for different names
    expect(packSlug('魔法の旅')).toMatch(/^pack-[0-9a-f]{6}$/)
    expect(packSlug('魔法の旅')).not.toBe(packSlug('冒険の旅'))
    expect(packSlug('   ')).toMatch(/^pack-/)
  })

  it("keeps the player's own profiles and updates ours in place", async () => {
    const mc = mkdtempSync(join(TEST_TMP, 'mc-'))
    writeFileSync(
      join(mc, 'launcher_profiles.json'),
      JSON.stringify({
        profiles: { mine: { name: 'My survival', lastVersionId: '1.21.1' } },
        settings: { keepLauncherOpen: true }
      })
    )
    await addLauncherProfile(mc, 'blockpilot-x', {
      name: 'X (BlockPilot)',
      versionId: 'BlockPilot-X',
      gameDir: 'C:/g',
      memoryGB: 4
    })
    await addLauncherProfile(mc, 'blockpilot-x', {
      name: 'X (BlockPilot)',
      versionId: 'BlockPilot-X',
      gameDir: 'C:/g',
      memoryGB: 6
    })
    const data = JSON.parse(readFileSync(join(mc, 'launcher_profiles.json'), 'utf8'))
    expect(data.settings).toEqual({ keepLauncherOpen: true })
    expect(data.profiles.mine.name).toBe('My survival')
    expect(Object.keys(data.profiles)).toHaveLength(2)
    expect(data.profiles['blockpilot-x']).toMatchObject({
      type: 'custom',
      lastVersionId: 'BlockPilot-X',
      gameDir: 'C:/g'
    })
    expect(data.profiles['blockpilot-x'].javaArgs).toMatch(/^-Xmx6G /)
  })

  it('adds the server to the multiplayer list once', async () => {
    const dir = mkdtempSync(join(TEST_TMP, 'srvdat-'))
    await addToServerList(dir, 'Old', 'localhost:25570')
    await addToServerList(dir, 'Friends', 'localhost:25570')
    await addToServerList(dir, 'Other', 'play.example.com')
    const root = readNbtTree(readFileSync(join(dir, 'servers.dat'))).root
    const list = root.value.get('servers') as {
      value: { value: Map<string, { value: string }> }[]
    }
    expect(list.value.map((s) => [s.value.get('name')!.value, s.value.get('ip')!.value])).toEqual([
      ['Other', 'play.example.com'],
      ['Friends', 'localhost:25570']
    ])
  })

  it('installs a Fabric pack: own version, client mods, client settings, profile, server', async () => {
    const mc = mkdtempSync(join(TEST_TMP, 'mc-'))
    mkdirSync(join(mc, 'versions'))
    const r = await installPackToMinecraft(
      {
        mcDir: mc,
        packPath: await makePack(),
        name: 'Horror Night',
        loader: 'fabric',
        mcVersion: '1.21.1',
        loaderVersion: '0.16.14',
        server: { name: 'Friends', address: 'localhost:25570' },
        memoryGB: 4,
        javaPath: 'java'
      },
      () => undefined
    )
    expect(r.versionId).toBe('BlockPilot-Horror-Night')
    const game = join(mc, 'versions', 'BlockPilot-Horror-Night')
    expect(r.gameDir).toBe(game)
    const version = JSON.parse(readFileSync(join(game, 'BlockPilot-Horror-Night.json'), 'utf8'))
    expect(version).toMatchObject({
      id: 'BlockPilot-Horror-Night',
      inheritsFrom: '1.21.1',
      mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient'
    })
    // launchers with one game folder (TLauncher) find the mods through fabric.addMods
    expect(version.arguments.jvm).toContain(`-Dfabric.addMods=${join(game, 'mods')}`)
    expect(r.tlauncher).toBe(false)
    expect(existsSync(join(game, 'mods', 'common.jar'))).toBe(true)
    expect(existsSync(join(game, 'mods', 'sodium.jar'))).toBe(true)
    expect(existsSync(join(game, 'mods', 'server-only.jar'))).toBe(false)
    expect(readFileSync(join(game, 'config', 'common.toml'), 'utf8')).toBe('a=1')
    expect(readFileSync(join(game, 'options.txt'), 'utf8')).toBe('shaders=on')
    expect(existsSync(join(game, 'config', 'server.toml'))).toBe(false)
    expect(existsSync(join(game, 'servers.dat'))).toBe(true)
    const profiles = JSON.parse(readFileSync(join(mc, 'launcher_profiles.json'), 'utf8')).profiles
    expect(profiles['blockpilot-horror-night']).toMatchObject({
      name: 'Horror Night (BlockPilot)',
      lastVersionId: 'BlockPilot-Horror-Night',
      gameDir: game
    })
    // the player's own mods folder is never touched
    expect(existsSync(join(mc, 'mods'))).toBe(false)
  })

  it('says clearly when Minecraft is not installed', async () => {
    await expect(
      installPackToMinecraft(
        {
          mcDir: join(TEST_TMP, 'no-such-minecraft-dir'),
          packPath: 'x',
          name: 'X',
          loader: 'fabric',
          mcVersion: '1.21.1',
          loaderVersion: '1',
          memoryGB: 4,
          javaPath: 'java'
        },
        () => undefined
      )
    ).rejects.toThrow(/Не найден Minecraft/)
  })
})
