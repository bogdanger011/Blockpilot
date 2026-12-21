// A version change that fails and cannot be rolled back completely: the owner is told so, and the only copy of
// the old program files stays on disk. Also: where the app itself reaches a server bound to one address.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { configureEnv, env } from '../src/main/core/env'

const broken = vi.hoisted(() => ({ restore: false }))
vi.mock('../src/main/core/VersionMigration', async (load) => {
  const real = await load<typeof import('../src/main/core/VersionMigration')>()
  return { ...real, restoreProgram: async (...a: Parameters<typeof real.restoreProgram>) => (broken.restore ? Promise.reject(new Error('EBUSY: server.jar')) : real.restoreProgram(...a)) }
})

const realFetch = env.fetch
const base = mkdtempSync(join(tmpdir(), 'bp-rollback-'))
// no internet: the new core cannot be downloaded, so every change of version fails after the backup
beforeAll(() => configureEnv({ fetch: (async () => new Response('{}', { status: 404 })) as typeof fetch }))
afterAll(() => {
  configureEnv({ fetch: realFetch })
  rmSync(base, { recursive: true, force: true })
})

async function setup(name: string, props = '') {
  const dir = join(base, name)
  mkdirSync(join(dir, 'world'), { recursive: true })
  writeFileSync(join(dir, 'server.jar'), 'old-core')
  writeFileSync(join(dir, 'world', 'level.dat'), 'world')
  writeFileSync(join(dir, 'server.properties'), `server-port=25565\nlevel-name=world\n${props}`)
  writeFileSync(join(dir, 'eula.txt'), 'eula=true')
  const core = new CraftCore({ dataDir: join(base, `${name}-data`), serversDir: base, emit: () => undefined })
  const c = await core.addServer({ name, directory: dir, jarFile: 'server.jar', javaPath: 'java', memoryMaxGB: 1, type: 'vanilla', version: '1.21.1' } as never)
  return { core, dir, id: c.config.id }
}
const snaps = (dir: string) => (existsSync(join(dir, '.blockpilot')) ? readdirSync(join(dir, '.blockpilot')).filter((f) => f.startsWith('migrate-')) : [])

describe('version change that fails', () => {
  it('rolls back and removes the copy when everything is back', async () => {
    broken.restore = false
    const { core, dir, id } = await setup('good')
    expect(await core.migrateVersion(id, '1.21.4', false, 't1')).toMatchObject({ ok: false })
    expect(readFileSync(join(dir, 'server.jar'), 'utf8')).toBe('old-core')
    expect(core.server(id).config.version).toBe('1.21.1')
    expect(snaps(dir)).toEqual([])
  })

  it('says the rollback is incomplete and keeps the old files when they could not be put back', async () => {
    broken.restore = true
    const { core, dir, id } = await setup('bad')
    await expect(core.migrateVersion(id, '1.21.4', false, 't2')).rejects.toThrow(/вернуть не удалось.*migrate-/s)
    expect(snaps(dir)).toHaveLength(1)
    expect(readFileSync(join(dir, '.blockpilot', snaps(dir)[0], 'files', 'server.jar'), 'utf8')).toBe('old-core')
  }, 20_000)
})

describe('a server with server-ip set', () => {
  it('is reached at that address, not at localhost where it does not listen', async () => {
    const one = await setup('radmin', 'server-ip=26.1.2.3\n')
    expect(await one.core.server(one.id).localHost()).toBe('26.1.2.3')
    const all = await setup('any', 'server-ip=0.0.0.0\n')
    expect(await all.core.server(all.id).localHost()).toBe('127.0.0.1')
  })
})
