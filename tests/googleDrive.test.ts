// Google Drive backups against a fake Google: sign-in through the loopback page, folders found again by
// id, uploads in pieces that survive a dropped piece, the download check, and the auto-backup throttle.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureEnv, env } from '../src/main/core/env'
import { authUrl, connectGoogleDrive, DriveAuthError, DriveClient, joinProp, setGoogleUrls, splitProp } from '../src/main/core/GoogleDrive'
import { DriveBackups } from '../src/main/core/DriveBackups'
import type { BackupInfo } from '../src/shared/types'

const APP = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'sec' }
const realFetch = env.fetch
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** A tiny in-memory Drive: files with parents and appProperties, resumable sessions, tokens. */
class FakeGoogle {
  files = new Map<string, { id: string; name: string; mime?: string; parents: string[]; props: Record<string, string>; data: Buffer; created: string }>()
  sessions = new Map<string, { meta: { name: string; parents: string[]; appProperties: Record<string, string> }; total: number; got: Buffer }>()
  next = 1
  refreshOk = true
  /** Throw a network error on this PUT number (1-based), once. */
  dropPut = 0
  puts = 0
  tokenCalls: URLSearchParams[] = []

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(String(input))
    const method = init.method ?? 'GET'
    if (u.host === 'oauth2.test') {
      const p = new URLSearchParams(String(init.body))
      this.tokenCalls.push(p)
      if (u.pathname === '/revoke') return json({})
      if (p.get('grant_type') === 'refresh_token' && !this.refreshOk) return json({ error: 'invalid_grant' }, 400)
      return json({ access_token: 'at', expires_in: 3600, ...(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'rt-1' } : {}) })
    }
    if (u.pathname === '/drive/v3/about') return json(u.searchParams.get('fields')?.includes('user') ? { user: { emailAddress: 'me@example.com' } } : { storageQuota: { usage: '10', limit: '100' } })
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init.body))
      const sid = `s${this.next++}`
      this.sessions.set(sid, { meta, total: Number((init.headers as Record<string, string>)['X-Upload-Content-Length']), got: Buffer.alloc(0) })
      return new Response(null, { status: 200, headers: { Location: `https://upload.test/session/${sid}` } })
    }
    if (u.host === 'upload.test') {
      this.puts++
      if (this.puts === this.dropPut) throw new TypeError('fetch failed')
      const s = this.sessions.get(u.pathname.split('/').pop()!)!
      const range = (init.headers as Record<string, string>)['Content-Range']
      const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(range)
      if (m) {
        const body = Buffer.from(init.body as Uint8Array)
        expect(Number(m[1])).toBe(s.got.length)
        s.got = Buffer.concat([s.got, body])
      }
      if (s.got.length >= s.total) {
        const id = `f${this.next++}`
        this.files.set(id, { id, name: s.meta.name, parents: s.meta.parents, props: s.meta.appProperties, data: s.got, created: new Date().toISOString() })
        return json({ id })
      }
      return new Response(null, { status: 308, headers: s.got.length ? { Range: `bytes=0-${s.got.length - 1}` } : {} })
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(String(init.body))
      const id = `d${this.next++}`
      this.files.set(id, { id, name: meta.name, mime: meta.mimeType, parents: meta.parents ?? [], props: meta.appProperties ?? {}, data: Buffer.alloc(0), created: new Date().toISOString() })
      return json({ id })
    }
    if (u.pathname === '/drive/v3/files') {
      const qs = u.searchParams.get('q')!
      const prop = /key='(\w+)' and value='([^']*)'/.exec(qs)
      const parent = /'([\w-]+)' in parents/.exec(qs)?.[1]
      const folders = qs.includes("mimeType='application/vnd.google-apps.folder'")
      const list = [...this.files.values()].filter(
        (f) => (folders ? f.mime : !f.mime) && (!prop || f.props[prop[1]] === prop[2]) && (!parent || f.parents.includes(parent))
      )
      return json({ files: list.map((f) => ({ id: f.id, name: f.name, size: String(f.data.length), createdTime: f.created, appProperties: f.props })) })
    }
    const fm = /^\/drive\/v3\/files\/([\w-]+)$/.exec(u.pathname)
    if (fm && method === 'DELETE') {
      this.files.delete(fm[1])
      return new Response(null, { status: 204 })
    }
    if (fm && u.searchParams.get('fields') === 'trashed') return this.files.has(fm[1]) ? json({ trashed: false }) : json({ error: { message: 'File not found' } }, 404)
    if (fm && u.searchParams.get('alt') === 'media') return new Response(new Uint8Array(this.files.get(fm[1])!.data), { status: 200 })
    return json({ error: { message: `unexpected ${method} ${u}` } }, 500)
  }
}

let g: FakeGoogle
const dir = mkdtempSync(join(tmpdir(), 'gdrive-'))

beforeEach(() => {
  g = new FakeGoogle()
  configureEnv({ fetch: g.fetch as typeof fetch })
  setGoogleUrls({ auth: 'https://accounts.test/auth', token: 'https://oauth2.test/token', revoke: 'https://oauth2.test/revoke', api: 'https://www.test/drive/v3', upload: 'https://www.test/upload/drive/v3' })
})
afterAll(() => configureEnv({ fetch: realFetch }))

describe('sign-in', () => {
  it('asks for drive.file only, with PKCE and offline access', () => {
    const u = new URL(authUrl(APP, 'http://127.0.0.1:5555', 'chal', 'st'))
    expect(u.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('access_type')).toBe('offline')
    expect(u.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5555')
  })

  it('takes the code from the loopback page and checks state', async () => {
    const r = await connectGoogleDrive(APP, async (url) => {
      const u = new URL(url)
      const redirect = u.searchParams.get('redirect_uri')!
      // a stray request with the wrong state is refused and does not end the sign-in
      const bad = await realFetch(`${redirect}/?code=evil&state=nope`)
      expect(await bad.text()).toMatch(/Неверный ответ/)
      const ok = await realFetch(`${redirect}/?code=abc&state=${u.searchParams.get('state')}`)
      expect(await ok.text()).toMatch(/подключён/)
    })
    expect(r).toEqual({ refreshToken: 'rt-1', email: 'me@example.com' })
    const call = g.tokenCalls.find((p) => p.get('grant_type') === 'authorization_code')!
    expect(call.get('code')).toBe('abc')
    expect(call.get('code_verifier')).toMatch(/^[\w-]{43}$/)
  })

  it('reports a refused consent', async () => {
    await expect(
      connectGoogleDrive(APP, async (url) => {
        const u = new URL(url)
        await realFetch(`${u.searchParams.get('redirect_uri')}/?error=access_denied&state=${u.searchParams.get('state')}`)
      })
    ).rejects.toThrow(/не разрешили/)
  })
})

describe('DriveClient', () => {
  const file = join(dir, 'big.zip')
  const data = Buffer.alloc(20 * 1024 * 1024 + 123, 7)
  data.write('PK', 0)
  writeFileSync(file, data)

  it('uploads in pieces, survives a dropped piece, finds the folder again and downloads intact', async () => {
    const c = new DriveClient(APP, 'rt')
    const folder = await c.serverFolder('srv1', 'My/Server')
    expect(await c.serverFolder('srv1', 'renamed')).toBe(folder)
    expect(await new DriveClient(APP, 'rt').serverFolder('srv1', 'renamed')).toBe(folder)
    g.dropPut = 2
    const progress: number[] = []
    const id = await c.upload(file, 'big.zip', folder, { bpServer: 'srv1', createdAt: '5' }, (s) => progress.push(s))
    expect(g.files.get(id)!.data.equals(data)).toBe(true)
    expect(progress.at(-1)).toBe(data.length)
    const list = await c.list('srv1', 'x')
    expect(list).toHaveLength(1)
    expect(list[0].createdAt).toBe(5)
    const back = join(dir, 'back.zip')
    await c.download(id, back, data.length)
    expect(readFileSync(back).equals(data)).toBe(true)
    await expect(c.download(id, join(dir, 'short.zip'), data.length + 1)).rejects.toThrow(/Скачано/)
    expect(existsSync(join(dir, 'short.zip'))).toBe(false)
    expect(existsSync(join(dir, 'short.zip.partial'))).toBe(false)
  })

  it('makes the folder again when the user deleted it on the Drive', async () => {
    const c = new DriveClient(APP, 'rt')
    const first = await c.serverFolder('srv9', 'Мир')
    g.files.delete(first)
    const second = await c.serverFolder('srv9', 'Мир')
    expect(second).not.toBe(first)
    expect(g.files.has(second)).toBe(true)
  })

  it('a disk error while downloading fails the download only, not the app', async () => {
    const c = new DriveClient(APP, 'rt')
    const id = await c.upload(file, 'x.zip', await c.serverFolder('srv8', 's'), {})
    // an "error" event nobody listens to would surface here as an uncaught exception and fail the run
    await expect(c.download(id, join(dir, 'no-such-folder', 'b.zip'), data.length)).rejects.toThrow(/ENOENT/)
  })

  it('long Cyrillic world names fit the 124-byte limit of a property and come back whole', () => {
    const worlds = ['Выживание с друзьями', 'Выживание с друзьями_nether', 'Выживание с друзьями_the_end'].join('|')
    const props = splitProp('worlds', worlds)
    for (const [k, v] of Object.entries(props)) expect(Buffer.byteLength(k + v)).toBeLessThanOrEqual(124)
    expect(joinProp('worlds', props)).toBe(worlds)
    expect(splitProp('worlds', 'world')).toEqual({ worlds: 'world' })
  })

  it('turns a revoked access into DriveAuthError', async () => {
    g.refreshOk = false
    await expect(new DriveClient(APP, 'rt').quota()).rejects.toBeInstanceOf(DriveAuthError)
  })
})

describe('DriveBackups', () => {
  const mk = (name: string, createdAt: number, type: 'auto' | 'manual' = 'auto'): BackupInfo => {
    const p = join(dir, name)
    writeFileSync(p, 'PK' + name)
    return { id: `${type}/${name}`, type, fileName: name, filePath: p, createdAt, size: 2 + name.length, scope: 'worlds', worlds: ['world'] }
  }
  const setup = (over: Partial<{ keep: number; everyHours: number; token: string | undefined }> = {}) => {
    const logs: string[] = []
    let lost = false
    const d = new DriveBackups({
      app: APP,
      refreshToken: () => ('token' in over ? over.token : 'rt'),
      server: (id) => (id === 'srv' ? { name: 'Srv' } : undefined),
      settings: () => ({ enabled: true, keep: over.keep ?? 2, everyHours: over.everyHours ?? 6 }),
      manualDir: () => join(dir, 'manual'),
      log: (_id, text) => logs.push(text),
      onAuthLost: () => (lost = true)
    })
    return { d, logs, lost: () => lost }
  }
  const settle = () => new Promise((r) => setTimeout(r, 50))

  it('keeps the newest N copies and takes one back with its details', async () => {
    const { d, logs } = setup({ keep: 2 })
    const h = 3600_000
    for (const [i, b] of [mk('a1.zip', 1 * h), mk('a2.zip', 2 * h), mk('m3.zip', 3 * h, 'manual')].entries()) {
      void i
      await d.upload('srv', b)
    }
    const list = await d.list('srv')
    expect(list.map((f) => f.name)).toEqual(['m3.zip', 'a2.zip'])
    expect(logs.at(-1)).toMatch(/удалено старых копий: 1/)
    const backupId = await d.download('srv', list[1].id)
    expect(backupId).toBe('manual/drive-a2.zip')
    const side = JSON.parse(readFileSync(join(dir, 'manual', 'drive-a2.json'), 'utf8'))
    expect(side).toMatchObject({ createdAt: 2 * h, scope: 'worlds', worlds: ['world'] })
    expect(await d.download('srv', list[1].id)).toBe('manual/drive-a2-2.zip')
  })

  it('sends auto backups at most every N hours, manual ones always', async () => {
    const { d, logs } = setup({ keep: 10, everyHours: 6 })
    /** The copy is up and written down (every finished copy leaves a line in the log). */
    const uploaded = async (n: number) => {
      for (let i = 0; i < 300 && logs.length < n; i++) await new Promise((r) => setTimeout(r, 10))
      expect(logs).toHaveLength(n)
    }
    const h = 3600_000
    d.onBackupCreated('srv', mk('t1.zip', 100 * h))
    await uploaded(1)
    d.onBackupCreated('srv', mk('t2.zip', 101 * h))
    await settle()
    d.onBackupCreated('srv', mk('t3.zip', 101.5 * h, 'manual'))
    await uploaded(2)
    // the manual copy at 101.5 h restarts the clock: the next auto one goes up from 107.5 h
    d.onBackupCreated('srv', mk('t4.zip', 107 * h))
    await settle()
    d.onBackupCreated('srv', mk('t5.zip', 108 * h))
    await uploaded(3)
    expect((await d.list('srv')).map((f) => f.name)).toEqual(['t5.zip', 't3.zip', 't1.zip'])
  })

  it('does nothing without a connected Drive, and forgets a revoked one', async () => {
    const off = setup({ token: undefined })
    off.d.onBackupCreated('srv', mk('n1.zip', 1))
    await settle()
    expect(g.sessions.size).toBe(0)
    g.refreshOk = false
    const on = setup()
    await expect(on.d.upload('srv', mk('n2.zip', 2))).rejects.toBeInstanceOf(DriveAuthError)
    expect(on.lost()).toBe(true)
    expect(on.d.status('srv').state).toBe('error')
  })
})
