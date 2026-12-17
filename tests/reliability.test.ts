// Reliability fixes: backup restore with staging and rollback, honest hot backups, the HTTPS downloader,
// and the JSON store's write queue.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BackupManager, RestoreRollbackError, type BackupIo, type BackupTarget } from '../src/main/core/BackupManager'
import { DEFAULT_MAX_DOWNLOAD, downloadFile } from '../src/main/core/http'
import { configureEnv, env } from '../src/main/core/env'
import { JsonStore } from '../src/main/core/Store'

const tmp = mkdtempSync(join(tmpdir(), 'bp-rel-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

// ---------------------------------------------------------------- backups

function world(dir: string, name: string, text: string) {
  mkdirSync(join(dir, name, 'region'), { recursive: true })
  writeFileSync(join(dir, name, 'level.dat'), text)
  writeFileSync(join(dir, name, 'region', 'r.0.0.mca'), text + '-region')
}

interface Rig {
  dir: string
  bm: BackupManager
  target: BackupTarget & { commands: string[]; running: boolean }
  io: BackupIo & { renames: number; failAt: number; failFrom?: number; free: number | null }
}

function rig(name: string): Rig {
  const dir = join(tmp, name, 'server')
  mkdirSync(dir, { recursive: true })
  const io = {
    renames: 0,
    failAt: -1,
    failFrom: undefined as number | undefined,
    free: null as number | null,
    async rename(a: string, b: string) {
      io.renames++
      if (io.renames === io.failAt || (io.failFrom !== undefined && io.renames >= io.failFrom)) throw new Error('EBUSY: file is locked')
      await rename(a, b)
    },
    async freeBytes() {
      return io.free
    }
  }
  const bm = new BackupManager(() => join(tmp, name, 'backups'), io)
  bm.retryDelayMs = 1
  const target = {
    id: 's1',
    dir,
    name: 'Test',
    version: '1.21.1',
    settings: { autoEnabled: false, intervalMinutes: 15, maxAutoBackups: 5, onlyWhenRunning: true, scope: 'worlds' as const },
    commands: [] as string[],
    running: false,
    isRunning: () => target.running,
    isOnline: () => target.running,
    command: async (c: string) => {
      target.commands.push(c)
      return true
    },
    saveAll: async () => true,
    log: () => undefined
  }
  bm.register(target)
  return { dir, bm, target, io }
}

afterEach(() => undefined)

describe('backup restore', () => {
  it('a failure in the middle of the swap puts every previous file back', async () => {
    const r = rig('mid')
    world(r.dir, 'world', 'NEW')
    world(r.dir, 'world_nether', 'NEW-N')
    const b = await r.bm.createBackup('s1', 'manual')
    world(r.dir, 'world', 'OLD')
    world(r.dir, 'world_nether', 'OLD-N')
    r.io.renames = 0
    r.io.failAt = 3 // world swapped in, then moving world_nether aside fails
    await expect(r.bm.restore('s1', b.id, false)).rejects.toThrow(/EBUSY/)
    expect(readFileSync(join(r.dir, 'world', 'level.dat'), 'utf8')).toBe('OLD')
    expect(readFileSync(join(r.dir, 'world_nether', 'level.dat'), 'utf8')).toBe('OLD-N')
    expect(readFileSync(join(r.dir, 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe('OLD-region')
    expect(existsSync(join(r.dir, '.blockpilot-restore'))).toBe(false)
    expect(existsSync(join(r.dir, '.blockpilot-restore-old'))).toBe(false)
    // and it works when the disk behaves
    r.io.failAt = -1
    await r.bm.restore('s1', b.id, false)
    expect(readFileSync(join(r.dir, 'world', 'level.dat'), 'utf8')).toBe('NEW')
    expect(readFileSync(join(r.dir, 'world_nether', 'level.dat'), 'utf8')).toBe('NEW-N')
  })

  it('when even the rollback fails, the old files are kept aside and the error says so', async () => {
    const r = rig('rb')
    world(r.dir, 'world', 'NEW')
    world(r.dir, 'world_nether', 'NEW-N')
    const b = await r.bm.createBackup('s1', 'manual')
    world(r.dir, 'world', 'OLD')
    world(r.dir, 'world_nether', 'OLD-N')
    r.io.renames = 0
    r.io.failFrom = 3 // the swap fails and every rename after it too
    await expect(r.bm.restore('s1', b.id, false)).rejects.toBeInstanceOf(RestoreRollbackError)
    expect(readFileSync(join(r.dir, '.blockpilot-restore-old', 'world', 'level.dat'), 'utf8')).toBe('OLD')
  })

  it('not enough free space: nothing is touched, no snapshot is made', async () => {
    const r = rig('space')
    world(r.dir, 'world', 'NEW')
    const b = await r.bm.createBackup('s1', 'manual')
    world(r.dir, 'world', 'OLD')
    r.io.free = 1024
    const before = (await r.bm.list('s1')).length
    await expect(r.bm.restore('s1', b.id, true)).rejects.toThrow(/Не хватает места/)
    expect(readFileSync(join(r.dir, 'world', 'level.dat'), 'utf8')).toBe('OLD')
    expect((await r.bm.list('s1')).length).toBe(before)
  })

  it('a damaged archive is refused before anything is replaced', async () => {
    const r = rig('bad')
    world(r.dir, 'world', 'NEW')
    const b = await r.bm.createBackup('s1', 'manual')
    writeFileSync(b.filePath, 'not a zip at all')
    world(r.dir, 'world', 'OLD')
    await expect(r.bm.restore('s1', b.id, false)).rejects.toThrow(/повреждён/)
    expect(readFileSync(join(r.dir, 'world', 'level.dat'), 'utf8')).toBe('OLD')
  })

  it('a backup is refused when the disk cannot take it', async () => {
    const r = rig('bspace')
    world(r.dir, 'world', 'X'.repeat(10_000))
    r.io.free = 100
    await expect(r.bm.createBackup('s1', 'manual')).rejects.toThrow(/Не хватает места/)
  })
})

describe('hot backup', () => {
  it('save-all not confirmed (timeout): the archive is kept but marked incomplete, saving is turned back on', async () => {
    const r = rig('hot1')
    world(r.dir, 'world', 'W')
    r.target.running = true
    r.target.saveAll = async () => false
    const b = await r.bm.createBackup('s1', 'manual')
    expect(b.warning).toMatch(/save-all/)
    expect((await r.bm.list('s1'))[0].warning).toMatch(/save-all/)
    expect((await r.bm.status('s1')).lastError).toMatch(/неполный/)
    expect(r.target.commands).toEqual(['save-off', 'save-on'])
  })

  it('an RCON error on save-off or save-all still ends with save-on', async () => {
    const r = rig('hot2')
    world(r.dir, 'world', 'W')
    r.target.running = true
    r.target.command = async (c) => {
      r.target.commands.push(c)
      if (c === 'save-off') throw new Error('RCON: connection reset')
      return true
    }
    r.target.saveAll = async () => {
      throw new Error('RCON: timeout')
    }
    const b = await r.bm.createBackup('s1', 'manual')
    expect(b.warning).toBeDefined()
    expect(r.target.commands.at(-1)).toBe('save-on')
  })

  it('save-on keeps failing: three attempts, then a critical warning (never a silent success)', async () => {
    const r = rig('hot3')
    world(r.dir, 'world', 'W')
    r.target.running = true
    r.target.command = async (c) => {
      r.target.commands.push(c)
      if (c === 'save-on') throw new Error('RCON: not connected')
      return true
    }
    const critical: string[] = []
    r.bm.on('critical', (e: { message: string }) => critical.push(e.message))
    await r.bm.createBackup('s1', 'manual')
    expect(r.target.commands.filter((c) => c === 'save-on')).toHaveLength(3)
    expect(critical[0]).toMatch(/КРИТИЧНО.*save-on/)
    expect((await r.bm.status('s1')).lastError).toMatch(/КРИТИЧНО/)
  })

  it('a clean hot backup has no warning', async () => {
    const r = rig('hot4')
    world(r.dir, 'world', 'W')
    r.target.running = true
    const b = await r.bm.createBackup('s1', 'manual')
    expect(b.warning).toBeUndefined()
    expect((await r.bm.status('s1')).lastError).toBeUndefined()
  })
})

// ---------------------------------------------------------------- downloader

describe('downloadFile', () => {
  const realFetch = env.fetch
  afterEach(() => configureEnv({ fetch: realFetch }))
  const stream = (chunks: Uint8Array[], gapMs = 0) =>
    new ReadableStream<Uint8Array>({
      async start(c) {
        for (const ch of chunks) {
          if (gapMs) await new Promise((r) => setTimeout(r, gapMs))
          c.enqueue(ch)
        }
        c.close()
      }
    })
  const dest = (n: string) => join(tmp, `dl-${n}.bin`)

  it('refuses a redirect to plain HTTP and leaves nothing behind', async () => {
    const seen: string[] = []
    configureEnv({
      fetch: (async (u: string) => {
        seen.push(u)
        if (u === 'https://good.example/a.jar') return new Response(null, { status: 302, headers: { location: 'http://evil.example/a.jar' } })
        return new Response('MALWARE', { status: 200 })
      }) as typeof fetch
    })
    await expect(downloadFile('https://good.example/a.jar', dest('redir'))).rejects.toThrow(/HTTPS/)
    expect(seen).toEqual(['https://good.example/a.jar']) // the http URL is never requested
    expect(existsSync(dest('redir'))).toBe(false)
    expect(existsSync(dest('redir') + '.partial')).toBe(false)
  })

  it('follows HTTPS redirects (relative ones too)', async () => {
    configureEnv({
      fetch: (async (u: string) => {
        if (u === 'https://a.example/x') return new Response(null, { status: 301, headers: { location: '/y' } })
        if (u === 'https://a.example/y') return new Response(null, { status: 302, headers: { location: 'https://cdn.example/z' } })
        return new Response('DATA', { status: 200, headers: { 'content-length': '4' } })
      }) as typeof fetch
    })
    await downloadFile('https://a.example/x', dest('ok'))
    expect(readFileSync(dest('ok'), 'utf8')).toBe('DATA')
  })

  it('refuses files over the size limit, declared or not', async () => {
    configureEnv({ fetch: (async () => new Response('x'.repeat(100), { status: 200, headers: { 'content-length': '100' } })) as typeof fetch })
    await expect(downloadFile('https://a.example/big', dest('big1'), { maxBytes: 50 })).rejects.toThrow(/слишком большой/)
    configureEnv({ fetch: (async () => new Response(stream([new Uint8Array(40), new Uint8Array(40)]), { status: 200 })) as typeof fetch })
    await expect(downloadFile('https://a.example/big', dest('big2'), { maxBytes: 50 })).rejects.toThrow(/слишком большой/)
    expect(existsSync(dest('big2') + '.partial')).toBe(false)
    expect(DEFAULT_MAX_DOWNLOAD).toBeGreaterThan(1024 ** 3)
  })

  it('notices a truncated download', async () => {
    configureEnv({ fetch: (async () => new Response(stream([new Uint8Array(10)]), { status: 200, headers: { 'content-length': '20' } })) as typeof fetch })
    await expect(downloadFile('https://a.example/t', dest('trunc'))).rejects.toThrow(/не полностью/)
    expect(existsSync(dest('trunc'))).toBe(false)
  })

  it('times out when the server goes quiet, and can be cancelled', async () => {
    configureEnv({ fetch: (async (_u: string, init?: RequestInit) => new Response(stream([new Uint8Array(5), new Uint8Array(5)], 300), { status: 200, ...{ signal: init?.signal } })) as typeof fetch })
    await expect(downloadFile('https://a.example/slow', dest('slow'), { idleTimeoutMs: 100 })).rejects.toThrow(/перестал отвечать/)
    const ctrl = new AbortController()
    setTimeout(() => ctrl.abort(), 50)
    await expect(downloadFile('https://a.example/slow', dest('cancel'), { signal: ctrl.signal })).rejects.toThrow(/отменена/)
    expect(existsSync(dest('cancel') + '.partial')).toBe(false)
  })
})

// ---------------------------------------------------------------- JSON store

describe('JsonStore', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmp, 'store-'))
  })

  it('one failed write is reported and does not block the next ones', async () => {
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'a file where a folder should be')
    const store = new JsonStore(join(blocker, 'settings.json'), { a: 1 })
    await expect(store.set({ a: 2 })).rejects.toThrow()
    rmSync(blocker)
    await store.set({ a: 3 })
    expect(JSON.parse(readFileSync(join(blocker, 'settings.json'), 'utf8'))).toEqual({ a: 3 })
    await Promise.all([store.set({ a: 4 }), store.set({ a: 5 })])
    expect(JSON.parse(readFileSync(join(blocker, 'settings.json'), 'utf8'))).toEqual({ a: 5 })
  })
})
