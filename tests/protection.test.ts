// Resource protection (levels, cooldown, disks, Java) and the shared journal (secrets, rotation, failures).
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluate, REPEAT_MS, ResourceGuard, type GuardServer } from '../src/main/core/ResourceGuard'
import { AUDIT_FILES, AuditLog, redactSecrets } from '../src/main/core/AuditLog'
import { withAudit } from '../src/main/auditApi'
import { DEFAULT_PROTECTION, type HostStats, type ProtectionAlert } from '../src/shared/types'
import type { ApiImpl } from '../src/shared/api'

const tmp = mkdtempSync(join(tmpdir(), 'bp-prot-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const GB = 1024 ** 3
const host = (memUsedPct: number, freeGB = 100): HostStats => ({ t: 0, cpu: 10, memTotalMB: 16384, memAvailableMB: 16384 * (1 - memUsedPct / 100), disks: [{ path: '/srv', label: 'srv', freeGB, totalGB: 500 }] })
const server = (o: Partial<GuardServer> = {}): GuardServer => ({ id: 's1', name: 'SMP', running: true, memMB: 1000, memMaxMB: 4096, fixedHeap: false, oom: false, ...o })

describe('resource protection: levels', () => {
  it('RAM: warning at the threshold, critical at +10 (at least 95)', () => {
    expect(evaluate(host(50), [], DEFAULT_PROTECTION, 0)).toEqual([])
    expect(evaluate(host(88), [], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ key: 'ram', level: 'warning' })
    expect(evaluate(host(97), [], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ key: 'ram', level: 'critical' })
  })

  it('disk: warning below the threshold, critical below a fifth of it (max 2 GB)', () => {
    expect(evaluate(host(10, 50), [], DEFAULT_PROTECTION, 0)).toEqual([])
    expect(evaluate(host(10, 6), [], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ key: 'disk:/srv', level: 'warning' })
    expect(evaluate(host(10, 1.2), [], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ level: 'critical' })
  })

  it('Java: near its limit is a warning (not with -Xms = -Xmx), OutOfMemoryError is critical, a stopped server is ignored', () => {
    expect(evaluate(host(10), [server({ memMB: 3990 })], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ key: 'java:s1', level: 'warning' })
    expect(evaluate(host(10), [server({ memMB: 4500, fixedHeap: true })], DEFAULT_PROTECTION, 0)).toEqual([])
    expect(evaluate(host(10), [server({ oom: true })], DEFAULT_PROTECTION, 0)[0]).toMatchObject({ key: 'oom:s1', level: 'critical' })
    expect(evaluate(host(10), [server({ running: false, oom: true })], DEFAULT_PROTECTION, 0)).toEqual([])
  })
})

describe('resource protection: the guard', () => {
  function guard(state: { used: number; free: number; now: number; enabled?: boolean }) {
    const g = new ResourceGuard({
      settings: () => ({ ...DEFAULT_PROTECTION, enabled: state.enabled ?? true }),
      paths: () => [
        { path: '/srv', label: 'srv' },
        { path: '/srv/backups', label: 'backups' }
      ],
      servers: () => [],
      memory: async () => ({ totalMB: 16384, availableMB: 16384 * (1 - state.used / 100) }),
      disk: async () => ({ free: state.free * GB, total: 500 * GB }),
      now: () => state.now
    })
    const alerts: ProtectionAlert[] = []
    g.on('alert', (a) => alerts.push(a))
    return { g, alerts }
  }

  it('critical RAM is announced once, again only when it gets worse or after the cooldown', async () => {
    const st = { used: 88, free: 100, now: 1_000 }
    const { g, alerts } = guard(st)
    expect((await g.tick()).level).toBe('warning')
    await g.tick()
    await g.tick()
    expect(alerts.map((a) => a.level)).toEqual(['warning']) // no spam
    st.used = 97
    const s = await g.tick()
    expect(s.level).toBe('critical')
    expect(alerts.map((a) => a.level)).toEqual(['warning', 'critical']) // worse: at once
    st.now += REPEAT_MS - 1
    await g.tick()
    expect(alerts).toHaveLength(2)
    st.now += 2
    await g.tick()
    expect(alerts).toHaveLength(3) // still critical after the cooldown: reminded
    st.used = 40
    expect((await g.tick()).alerts).toEqual([])
    st.used = 97
    await g.tick()
    expect(alerts).toHaveLength(4) // came back: announced again
  })

  it('low disk space: one alert per disk (two folders on one disk count once)', async () => {
    const { g, alerts } = guard({ used: 30, free: 1, now: 5 })
    const s = await g.tick()
    expect(s.host!.disks).toHaveLength(1)
    expect(s.alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ level: 'critical' })
    expect(alerts[0].title).toMatch(/Мало места/)
  })

  it('switched off: no alerts, the numbers are still shown', async () => {
    const { g, alerts } = guard({ used: 99, free: 0.5, now: 5, enabled: false })
    const s = await g.tick()
    expect(s).toMatchObject({ enabled: false, level: 'normal', alerts: [] })
    expect(s.host?.memTotalMB).toBe(16384)
    expect(alerts).toEqual([])
  })
})

describe('journal', () => {
  it('never writes secrets', () => {
    const file = join(tmp, 'secrets.jsonl')
    const log = new AuditLog(file)
    log.add({
      action: 'telegram.setToken',
      ok: false,
      error: 'bad token 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0 for rcon.password=hunter2',
      detail: 'Authorization: Bearer abc.def.ghi password: "my pass" -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY----- apiKey=fake-test-key-123'
    })
    const text = readFileSync(file, 'utf8')
    for (const secret of ['AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', 'hunter2', 'abc.def.ghi', 'my pass', 'b3BlbnNzaC1rZXktdjEAAAAA', 'fake-test-key-123']) expect(text).not.toContain(secret)
    expect(text).toContain('[token]')
    expect(text).toContain('[private key]')
    expect(redactSecrets('start server Survival')).toBe('start server Survival') // ordinary text stays
  })

  it('a failed write never breaks the action', () => {
    const dir = join(tmp, 'is-a-dir')
    mkdirSync(dir)
    const log = new AuditLog(dir) // the "file" is a folder: every write fails
    expect(() => log.add({ action: 'servers.start', ok: true })).not.toThrow()
    expect(log.list()).toEqual([])
  })

  it('rotates: at most three files, each about the size limit', () => {
    const file = join(tmp, 'rot.jsonl')
    const log = new AuditLog(file, Date.now, 2000)
    for (let i = 0; i < 300; i++) log.add({ action: 'servers.start', serverId: 's1', ok: true, detail: `n=${i}` })
    expect(existsSync(`${file}.${AUDIT_FILES - 1}`)).toBe(true)
    expect(existsSync(`${file}.${AUDIT_FILES}`)).toBe(false)
    for (const f of [file, `${file}.1`, `${file}.2`]) expect(statSync(f).size).toBeLessThan(2000 + 400)
    const newest = log.list(1)[0]
    expect(newest.detail).toBe('n=299')
  })

  it('filters, search, period, clearing and export (CSV safe for spreadsheets)', () => {
    let now = 1_000_000
    const log = new AuditLog(join(tmp, 'f.jsonl'), () => now)
    log.nameOf = (id) => (id === 's1' ? 'Survival' : undefined)
    log.add({ action: 'servers.start', source: 'local', serverId: 's1', ok: true })
    now += 10_000
    log.add({ action: 'backup.finished', source: 'system', serverId: 's1', ok: true, result: 'warning', error: 'save-all not confirmed' })
    now += 10_000
    log.add({ action: 'telegram.denied', category: 'security', source: 'telegram', ok: false, detail: '=HYPERLINK("http://x")' })
    expect(log.list(10).map((e) => e.action)).toEqual(['telegram.denied', 'backup.finished', 'servers.start'])
    expect(log.list(10, { category: 'backups' })[0]).toMatchObject({ serverName: 'Survival', result: 'warning' })
    expect(log.list(10, { result: 'failed' })).toHaveLength(1)
    expect(log.list(10, { source: 'local' })).toHaveLength(1)
    expect(log.list(10, { q: 'SAVE-ALL' })).toHaveLength(1)
    expect(log.list(10, { from: 1_005_000 })).toHaveLength(2)
    const csv = log.export('csv')
    expect(csv.split('\n')[0]).toMatch(/^at,id,source,category,result,action/)
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`)
    expect(JSON.parse(log.export('json'))).toHaveLength(3)
    expect(log.clear(1_015_000)).toBe(2)
    expect(log.list(10).map((e) => e.action)).toEqual(['telegram.denied'])
  })

  it('desktop calls: state-changing ones are journaled with their result, reads are not', async () => {
    const log = new AuditLog(join(tmp, 'api.jsonl'))
    const api = {
      servers: {
        start: async () => undefined,
        list: async () => [],
        sendCommand: async () => {
          throw new Error('not running')
        }
      }
    } as unknown as ApiImpl
    const wrapped = withAudit(api, log) as unknown as { servers: Record<string, (...a: unknown[]) => Promise<unknown>> }
    await wrapped.servers.start('s1')
    await wrapped.servers.list()
    await expect(wrapped.servers.sendCommand('s1', 'op Steve secret')).rejects.toThrow('not running')
    const rows = log.list(10)
    expect(rows.map((r) => [r.action, r.result, r.source])).toEqual([
      ['servers.sendCommand', 'failed', 'local'],
      ['servers.start', 'ok', 'local']
    ])
    expect(rows[0].detail).toBe('command=op') // never the rest of the command
  })
})
