import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { compareVersions, exportWorldToSaves, exportWorldZip, importWorld, inspectWorldZip, listLocalWorlds, readLevel, savesRoots } from '../src/main/core/WorldTransfer'
import { createZip, walkFiles } from '../src/main/core/safeZip'
import { listTopLevel, openZip } from '../src/main/core/zip'

// --- a tiny NBT writer for level.dat
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff])
const nstr = (s: string) => {
  const b = Buffer.from(s, 'utf8')
  return Buffer.concat([u16(b.length), b])
}
const tagString = (name: string, v: string) => Buffer.concat([Buffer.from([8]), nstr(name), nstr(v)])
const tagLong = (name: string, v: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigInt64BE(v)
  return Buffer.concat([Buffer.from([4]), nstr(name), b])
}
const tagCompound = (name: string, ...children: Buffer[]) => Buffer.concat([Buffer.from([10]), nstr(name), ...children, Buffer.from([0])])
function levelDat(name: string, version: string, lastPlayed = 1_700_000_000_000n): Buffer {
  return gzipSync(tagCompound('', tagCompound('Data', tagString('LevelName', name), tagLong('LastPlayed', lastPlayed), tagCompound('Version', tagString('Name', version)))))
}
function makeWorld(dir: string, name: string, version: string, extra: Record<string, string> = {}) {
  mkdirSync(join(dir, 'region'), { recursive: true })
  writeFileSync(join(dir, 'level.dat'), levelDat(name, version))
  writeFileSync(join(dir, 'region', 'r.0.0.mca'), 'overworld')
  writeFileSync(join(dir, 'session.lock'), 'lock')
  for (const [p, v] of Object.entries(extra)) {
    mkdirSync(join(dir, p, '..'), { recursive: true })
    writeFileSync(join(dir, p), v)
  }
}
function server(level = 'world') {
  const dir = mkdtempSync(join(tmpdir(), 'bp-srv-'))
  writeFileSync(join(dir, 'server.properties'), `level-name=${level}\n`)
  return dir
}

describe('world transfer', () => {
  it('reads level.dat and compares versions', async () => {
    const w = mkdtempSync(join(tmpdir(), 'bp-w-'))
    makeWorld(w, 'Остров', '1.21.1')
    expect(await readLevel(w)).toEqual({ name: 'Остров', version: '1.21.1', lastPlayed: 1_700_000_000_000 })
    expect(compareVersions('1.21.1', '1.21')).toBe(1)
    expect(compareVersions('1.20.4', '1.21.1')).toBe(-1)
    expect(compareVersions('26.3', '1.21.1')).toBe(1)
    expect(compareVersions('24w10a', '1.21.1')).toBe(0)
  })

  it('finds worlds in the official launcher and in Prism / Modrinth instances', async () => {
    const home = mkdtempSync(join(tmpdir(), 'bp-home-'))
    makeWorld(join(home, '.minecraft', 'saves', 'A'), 'Alpha', '1.21.1')
    makeWorld(join(home, '.local', 'share', 'PrismLauncher', 'instances', 'Fab', '.minecraft', 'saves', 'B'), 'Beta', '1.20.4')
    makeWorld(join(home, '.local', 'share', 'ModrinthApp', 'profiles', 'FO', 'saves', 'C'), 'Gamma', '1.21.4')
    mkdirSync(join(home, '.minecraft', 'saves', 'not-a-world'), { recursive: true })
    const list = await listLocalWorlds(savesRoots(home, 'linux'))
    expect(list.map((w) => [w.name, w.launcher]).sort()).toEqual([
      ['Alpha', 'Minecraft'],
      ['Beta', 'Prism · Fab'],
      ['Gamma', 'Modrinth · FO']
    ])
    expect(savesRoots('C:\\Users\\S', 'win32', 'C:\\Users\\S\\AppData\\Roaming')[0].dir).toContain('.minecraft')
  })

  it('imports a folder into a Bukkit server: replaces the world, drops old nether/end, skips session.lock', async () => {
    const srv = server()
    makeWorld(join(srv, 'world'), 'Old', '1.21.1')
    mkdirSync(join(srv, 'world_nether', 'DIM-1'), { recursive: true })
    mkdirSync(join(srv, 'world_the_end'), { recursive: true })
    const src = mkdtempSync(join(tmpdir(), 'bp-src-'))
    makeWorld(src, 'Мой мир', '1.20.4', { 'DIM-1/region/r.0.0.mca': 'nether' })
    const r = await importWorld({ serverDir: srv, serverVersion: '1.21.1', bukkit: true, source: src })
    expect(r).toMatchObject({ name: 'Мой мир', version: '1.20.4', upgraded: true })
    expect((await readLevel(join(srv, 'world'))).name).toBe('Мой мир')
    expect(existsSync(join(srv, 'world', 'session.lock'))).toBe(false)
    expect(existsSync(join(srv, 'world', 'DIM-1', 'region', 'r.0.0.mca'))).toBe(true)
    expect(existsSync(join(srv, 'world_nether'))).toBe(false)
    expect(existsSync(join(srv, 'world_the_end'))).toBe(false)
  })

  it('imports a .zip with a wrapping folder and refuses a newer world or non-worlds', async () => {
    const srv = server('survival')
    const src = mkdtempSync(join(tmpdir(), 'bp-zsrc-'))
    makeWorld(join(src, 'Wrapped World'), 'Wrapped', '1.21.1')
    const zip = join(mkdtempSync(join(tmpdir(), 'bp-z-')), 'w.zip')
    await createZip(zip, await walkFiles(src, ''))
    const r = await importWorld({ serverDir: srv, serverVersion: '1.21.1', bukkit: false, source: zip })
    expect(r.upgraded).toBe(false)
    expect((await readLevel(join(srv, 'survival'))).name).toBe('Wrapped')
    expect(existsSync(join(srv, '.bp-import-'))).toBe(false)

    const newer = mkdtempSync(join(tmpdir(), 'bp-new-'))
    makeWorld(newer, 'Future', '1.21.4')
    await expect(importWorld({ serverDir: srv, serverVersion: '1.21.1', bukkit: false, source: newer })).rejects.toThrow(/NEWER/)
    expect((await readLevel(join(srv, 'survival'))).name).toBe('Wrapped') // untouched

    const junk = mkdtempSync(join(tmpdir(), 'bp-junk-'))
    writeFileSync(join(junk, 'readme.txt'), 'hi')
    await expect(importWorld({ serverDir: srv, serverVersion: '1.21.1', bukkit: false, source: junk })).rejects.toThrow(/level\.dat/)
  })

  it('refuses a level-name that escapes the server folder', async () => {
    const srv = server('../../etc')
    const src = mkdtempSync(join(tmpdir(), 'bp-src-'))
    makeWorld(src, 'X', '1.21.1')
    await expect(importWorld({ serverDir: srv, serverVersion: '1.21.1', bukkit: false, source: src })).rejects.toThrow(/level-name/)
  })

  it('exports a Bukkit world as a singleplayer save with DIM-1 / DIM1 inside', async () => {
    const srv = server()
    makeWorld(join(srv, 'world'), 'Server World', '1.21.1')
    makeWorld(join(srv, 'world_nether'), 'n', '1.21.1', { 'DIM-1/region/r.0.0.mca': 'nether' })
    makeWorld(join(srv, 'world_the_end'), 'e', '1.21.1', { 'DIM1/region/r.0.0.mca': 'end' })
    const out = join(mkdtempSync(join(tmpdir(), 'bp-out-')), 'w.zip')
    await exportWorldZip(srv, 'Server World', out)
    expect(await listTopLevel(out)).toEqual(['Server World'])
    const z = await openZip(out)
    const names = [...z.entries.keys()]
    z.close()
    expect(names).toContain('Server World/level.dat')
    expect(names).toContain('Server World/DIM-1/region/r.0.0.mca')
    expect(names).toContain('Server World/DIM1/region/r.0.0.mca')
    expect(names.some((n) => n.endsWith('session.lock'))).toBe(false)

    const saves = mkdtempSync(join(tmpdir(), 'bp-saves-'))
    const p1 = await exportWorldToSaves(srv, 'Server World', saves)
    const p2 = await exportWorldToSaves(srv, 'Server World', saves)
    expect(p1.endsWith('Server World')).toBe(true)
    expect(p2.endsWith('Server World (2)')).toBe(true)
    expect(readFileSync(join(p2, 'DIM1', 'region', 'r.0.0.mca'), 'utf8')).toBe('end')
  })
})

describe('world zip from Aternos', () => {
  it('reads the name and version of the shallowest level.dat without unpacking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atz-'))
    const src = join(dir, 'src')
    makeWorld(join(src, 'world'), 'Our SMP', '1.21.1')
    // a deeper level.dat (a datapack or a backup inside the world) must not win
    makeWorld(join(src, 'world', 'backups', 'old'), 'Old', '1.16.5')
    const zip = join(dir, 'aternos.zip')
    await createZip(zip, await walkFiles(src, ''))
    expect(await inspectWorldZip(zip)).toMatchObject({ name: 'Our SMP', version: '1.21.1', folder: 'world' })
    const bad = join(dir, 'bad.zip')
    writeFileSync(join(dir, 'x.txt'), 'x')
    await createZip(bad, [{ abs: join(dir, 'x.txt'), name: 'x.txt', size: 1, mtime: new Date() }])
    await expect(inspectWorldZip(bad)).rejects.toThrow(/level\.dat/)
  })
})
