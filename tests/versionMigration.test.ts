// Version migration: the plan for every mod (update / fits / missing / not on Modrinth), the blockers, and
// the program snapshot that a failed test start goes back to.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureEnv, env } from '../src/main/core/env'
import { compareMc, planMigration, restoreProgram, snapshotProgram } from '../src/main/core/VersionMigration'

const realFetch = env.fetch
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')
let lastUpdateBody: { loaders: string[]; game_versions: string[] } | undefined

function server(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'))
  mkdirSync(join(dir, 'mods'))
  writeFileSync(join(dir, 'mods', 'sodium.jar'), 'sodium-old')
  writeFileSync(join(dir, 'mods', 'spark.jar'), 'spark-any')
  writeFileSync(join(dir, 'mods', 'old.jar'), 'old-addon')
  writeFileSync(join(dir, 'mods', 'custom.jar'), 'my-own-mod')
  writeFileSync(join(dir, 'fabric-server-launch.jar'), 'jar-1.21.1')
  mkdirSync(join(dir, 'libraries', 'net'), { recursive: true })
  writeFileSync(join(dir, 'libraries', 'net', 'lib.jar'), 'lib-old')
  mkdirSync(join(dir, 'world'))
  writeFileSync(join(dir, 'world', 'level.dat'), 'world')
  return dir
}

const v = (name: string, content: string) => ({ project_id: name, name, version_number: '2.0', game_versions: ['1.21.4'], files: [{ url: `https://cdn.modrinth.com/${name}.jar`, filename: `${name}-2.0.jar`, primary: true, hashes: { sha1: sha1(content) } }] })

beforeAll(() => {
  configureEnv({
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (url.includes('/version_files/update')) {
        lastUpdateBody = body
        return new Response(JSON.stringify({ [sha1('sodium-old')]: v('Sodium', 'sodium-new'), [sha1('spark-any')]: v('spark', 'spark-any') }), { status: 200 })
      }
      if (url.includes('/version_files')) return new Response(JSON.stringify({ [sha1('sodium-old')]: v('Sodium', 'sodium-old'), [sha1('spark-any')]: v('spark', 'spark-any'), [sha1('old-addon')]: v('Old Addon', 'old-addon') }), { status: 200 })
      return new Response('{}', { status: 404 })
    }) as typeof fetch
  })
})
afterAll(() => configureEnv({ fetch: realFetch }))

describe('version migration', () => {
  it('compares versions the way Minecraft numbers them', () => {
    expect(compareMc('1.21.4', '1.21.1')).toBeGreaterThan(0)
    expect(compareMc('26.1', '1.21.11')).toBeGreaterThan(0)
    expect(compareMc('1.20', '1.20.0')).toBe(0)
  })

  it('plans each mod for the new version', async () => {
    const p = await planMigration(server(), 'fabric', '1.21.1', '1.21.4')
    expect(lastUpdateBody).toMatchObject({ loaders: ['fabric'], game_versions: ['1.21.4'] })
    const by = Object.fromEntries(p.items.map((i) => [i.file, i.status]))
    expect(by).toEqual({ 'sodium.jar': 'update', 'spark.jar': 'ok', 'old.jar': 'missing', 'custom.jar': 'unknown' })
    // the ones that need a decision come first
    expect(p.items[0].status).toBe('missing')
    expect(p.items.find((i) => i.file === 'sodium.jar')).toMatchObject({ newFile: 'Sodium-2.0.jar', sha1: sha1('sodium-new') })
    expect(p.blockers).toEqual([])
    expect(p.warnings.join(' ')).toMatch(/нет версии для 1\.21\.4/)
  })

  it('refuses the same or an older version', async () => {
    expect((await planMigration(server(), 'fabric', '1.21.4', '1.21.4')).blockers.join()).toMatch(/уже на версии/)
    expect((await planMigration(server(), 'fabric', '1.21.4', '1.21.1')).blockers.join()).toMatch(/Понизить/)
  })

  it('puts the old program files and mods back, and leaves the world alone', async () => {
    const dir = server()
    const snap = await snapshotProgram(dir, 'fabric', 'fabric-server-launch.jar')
    // the "new version": another jar, new libraries, a swapped and a disabled mod
    writeFileSync(join(dir, 'fabric-server-launch.jar'), 'jar-1.21.4')
    writeFileSync(join(dir, 'fabric-1.21.4.jar'), 'extra-new-jar')
    writeFileSync(join(dir, 'libraries', 'net', 'lib.jar'), 'lib-new')
    writeFileSync(join(dir, 'libraries', 'net', 'added.jar'), 'added')
    writeFileSync(join(dir, 'mods', 'Sodium-2.0.jar'), 'sodium-new')
    writeFileSync(join(dir, 'mods', 'old.jar.disabled'), 'old-addon')
    writeFileSync(join(dir, 'world', 'level.dat'), 'world-touched')
    await restoreProgram(dir, snap, 'fabric', ['fabric-server-launch.jar', 'fabric-1.21.4.jar'])
    expect(readFileSync(join(dir, 'fabric-server-launch.jar'), 'utf8')).toBe('jar-1.21.1')
    expect(existsSync(join(dir, 'fabric-1.21.4.jar'))).toBe(false)
    expect(readFileSync(join(dir, 'libraries', 'net', 'lib.jar'), 'utf8')).toBe('lib-old')
    expect(existsSync(join(dir, 'libraries', 'net', 'added.jar'))).toBe(false)
    expect(readdirSync(join(dir, 'mods')).sort()).toEqual(['custom.jar', 'old.jar', 'sodium.jar', 'spark.jar'])
    // the world comes back from the backup in CraftCore, not from here
    expect(readFileSync(join(dir, 'world', 'level.dat'), 'utf8')).toBe('world-touched')
  })
})
