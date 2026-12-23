// «Переезд с Aternos»: what the window gets back after the move, and the console it shows.
import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

vi.mock('../src/main/core/JavaInstaller', async (orig) => ({
  ...(await orig<typeof import('../src/main/core/JavaInstaller')>()),
  javaRequirement: async () => 21,
  ensureJava: async (major: number) => ({ path: 'java', version: `${major}.0.5`, major, vendor: 'Temurin', managed: true })
}))
vi.mock('../src/main/core/ServerCatalog', async (orig) => ({
  ...(await orig<typeof import('../src/main/core/ServerCatalog')>()),
  installServerSoftware: async (type: string, version: string, dir: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'server.jar'), 'jar')
    if (version === 'no-network') throw new Error('net::ERR_ABORTED')
    return { jarFile: 'server.jar', type, version }
  }
}))

import { CraftCore } from '../src/main/CraftCore'
import { createZip, walkFiles } from '../src/main/core/safeZip'
import { appendLogs } from '../src/shared/logs'
import type { LogLine } from '../src/shared/types'

const root = mkdtempSync(join(tmpdir(), 'bp-move-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const str = (s: string) => Buffer.concat([Buffer.from([0, Buffer.byteLength(s)]), Buffer.from(s)])
const text = (k: string, v: string) => Buffer.concat([Buffer.from([8]), str(k), str(v)])
const compound = (k: string, ...c: Buffer[]) => Buffer.concat([Buffer.from([10]), str(k), ...c, Buffer.from([0])])

async function worldZip(): Promise<string> {
  const src = join(root, 'src')
  mkdirSync(join(src, 'world', 'region'), { recursive: true })
  writeFileSync(join(src, 'world', 'level.dat'), gzipSync(compound('', compound('Data', text('LevelName', 'Our SMP'), compound('Version', text('Name', '1.21.1'))))))
  writeFileSync(join(src, 'world', 'region', 'r.0.0.mca'), 'x')
  const zip = join(root, 'aternos.zip')
  await createZip(zip, await walkFiles(src, ''))
  return zip
}

describe('a creation that failed', () => {
  const input = { type: 'paper' as const, version: 'no-network', javaPath: 'auto', acceptEula: true, autoRcon: false, startAfter: false, memoryMaxGB: 1 }

  it('leaves no folder behind and says what happened in plain words', async () => {
    const seen: string[] = []
    const dir = join(root, 'failed')
    const core = new CraftCore({ dataDir: join(root, 'data-f'), serversDir: dir, emit: (_c: string, p: unknown) => void seen.push(String((p as { error?: string })?.error ?? '')) } as never)
    await expect(core.createServer({ ...input, name: 'x' }, 'a')).rejects.toThrow()
    expect(readdirSync(dir)).toEqual([])
    expect(seen.join(' ')).toMatch(/Нет связи с интернетом.*ERR_ABORTED/)
    expect(seen.join(' ')).not.toContain('net::')
  })

  it("keeps a folder that was there before, with everything in it", async () => {
    const dir = join(root, 'failed2')
    mkdirSync(join(dir, 'mine'), { recursive: true })
    writeFileSync(join(dir, 'mine', 'world.txt'), 'x')
    mkdirSync(join(dir, 'empty'))
    const core = new CraftCore({ dataDir: join(root, 'data-g'), serversDir: dir, emit: () => undefined })
    await expect(core.createServer({ ...input, name: 'mine' }, 'a')).rejects.toThrow()
    await expect(core.createServer({ ...input, name: 'empty' }, 'b')).rejects.toThrow()
    expect(readdirSync(join(dir, 'mine'))).toEqual(['world.txt'])
    expect(existsSync(join(dir, 'empty'))).toBe(true)
    expect(existsSync(join(dir, 'mine-2'))).toBe(false)
  })
})

describe('move from Aternos', () => {
  it('returns the real port when 25565 is taken, and reports the world once', async () => {
    const core = new CraftCore({ dataDir: join(root, 'data'), serversDir: join(root, 'servers'), emit: () => undefined })
    const base = { version: '1.21.1', javaPath: 'auto', acceptEula: true, autoRcon: false, startAfter: false, memoryMaxGB: 1 }
    const first = await core.createServer({ ...base, type: 'paper', name: 'first' }, 'a')
    expect(first.state.address).toMatch(/:25565$/)
    const moved = await core.createServer({ ...base, type: 'neoforge', name: 'world', worldZip: await worldZip() }, 'b')
    expect(moved.state.port).toBe(25566)
    expect(moved.state.address).toMatch(/:25566$/)
    const about = core.server(moved.config.id).getLogs().filter((l) => l.text.includes('Our SMP'))
    expect(about).toHaveLength(1)
    await core.shutdown()
  })
})

describe('console lines', () => {
  const line = (id: number, time = 1000 + id): LogLine => ({ id, time, text: `line ${id}`, level: 'info' })
  it('skips lines that the loaded history already has', () => {
    expect(appendLogs([line(1), line(2)], [line(1), line(2), line(3)]).map((l) => l.id)).toEqual([1, 2, 3])
  })
  it('keeps lines after a program restart, when the ids start again', () => {
    expect(appendLogs([line(1), line(2)], [line(1, 9000)])).toHaveLength(3)
  })
})
