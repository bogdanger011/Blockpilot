// End-to-end test against a REAL Minecraft server (downloads Vanilla 1.21.1, needs Java 21).
// Run: CC_REAL_SERVER=1 CC_TEST_DIR=/some/empty/dir npx vitest run tests/realserver.test.ts
import { describe, expect, it } from 'vitest'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { parseProperties } from '../src/main/core/ConfigParser'

const RUN = process.env.CC_REAL_SERVER === '1'

async function waitFor(cond: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

describe.skipIf(!RUN)('real Minecraft server (Vanilla 1.21.1)', () => {
  it('create → start → RCON → TPS → actions → hot backups + rotation → stop → restore', async () => {
    const base = process.env.CC_TEST_DIR!
    mkdirSync(base, { recursive: true })
    const events: [string, unknown][] = []
    const log = (m: string) => console.log(`[test] ${m}`)
    const core = new CraftCore({ dataDir: join(base, 'appdata'), emit: (e, p) => events.push([e, p]) })

    log('creating server (download via ServerCatalog)…')
    const created = await core.createServer(
      {
        name: 'Integration SMP',
        parentDirectory: base,
        folderName: 'srv',
        type: 'vanilla',
        version: '1.21.1',
        javaPath: 'java',
        memoryMaxGB: 2,
        acceptEula: true,
        autoRcon: true
      },
      'task-1'
    )
    const id = created.config.id
    expect(created.config.jarFile).toBe('server.jar')
    expect(events.some(([e, p]) => e === 'progress' && (p as { done?: boolean }).done)).toBe(true)

    const s = core.server(id)
    try {
    log('starting…')
    await s.start()
    await waitFor(() => s.state.status === 'online', 300_000, 'server online')
    log(`online, version ${s.state.detectedVersion}`)
    expect(s.state.detectedVersion).toBe('1.21.1')
    await waitFor(() => s.rcon.connected, 60_000, 'rcon connected')

    const props = parseProperties(await readFile(join(s.dir, 'server.properties'), 'utf8'))
    expect(props['enable-rcon']).toBe('true')
    expect(props['broadcast-rcon-to-ops']).toBe('false')
    expect(props['rcon.password']).toBe(s.config.rconPassword)

    const list = await s.exec('list', 'rcon')
    log(`list → ${list.output}`)
    expect(list.via).toBe('rcon')
    expect(list.output).toMatch(/There are 0 of a max of 20 players online/)

    // TPS/entities from ResourceMonitor (polls every ~10s)
    await waitFor(
      () => core.monitor.history(id).some((x) => x.tps !== null && x.entities !== null),
      60_000,
      'tps sample'
    )
    const sample = core.monitor.history(id).at(-1)!
    log(`stats: cpu ${sample.cpu.toFixed(1)}% mem ${sample.memMB.toFixed(0)}MB tps ${sample.tps} mspt ${sample.mspt} entities ${sample.entities}`)
    expect(sample.tps).toBeGreaterThan(5)
    expect(sample.memMB).toBeGreaterThan(100)

    // Console command over stdin shows up in the log
    await core.server(id).exec('time set day', 'stdin')
    await waitFor(() => s.getLogs().some((l) => /Set the time to 1000/.test(l.text)), 10_000, 'time set feedback')

    // Gamerules
    const rules = await core.gamerules(id, ['keepInventory', 'doDaylightCycle'])
    log(`gamerules: ${JSON.stringify(rules)}`)
    expect(rules[0].value).toBe('false')
    const set = await core.setGamerule(id, 'keepInventory', 'true')
    expect(set.ok).toBe(true)
    expect((await core.gamerules(id, ['keepInventory']))[0].value).toBe('true')

    // Player action validation (no player online → server answers, but command is well-formed)
    const kick = await core.playerAction(id, { type: 'kick', player: 'Nobody', reason: 'test' })
    log(`kick → ${kick.output}`)
    expect(kick.via).toBe('rcon')
    await expect(core.playerAction(id, { type: 'kick', player: 'bad name; stop' })).rejects.toThrow()

    // Hot backups while running: 1 manual + 7 auto with limit 5
    await core.updateBackupSettings(id, { maxAutoBackups: 5 })
    const manual = await core.backups.createBackup(id, 'manual', 'before test')
    log(`manual backup ${manual.fileName} ${manual.size} bytes, worlds ${manual.worlds.join(',')}`)
    expect(manual.worlds).toContain('world')
    expect(manual.size).toBeGreaterThan(10_000)
    for (let i = 0; i < 7; i++) await core.backups.createBackup(id, 'auto')
    const all = await core.backups.list(id)
    expect(all.filter((b) => b.type === 'auto')).toHaveLength(5)
    expect(all.filter((b) => b.type === 'manual')).toHaveLength(1)
    expect(s.getLogs().some((l) => /Ротация автобэкапов: удалено/.test(l.text))).toBe(true)
    // save-on was restored after hot backups
    const saveOn = await s.exec('save-on', 'rcon')
    expect(saveOn.output).toMatch(/already turned on|Automatic saving is now enabled/i)

    log('stopping…')
    await s.stop()
    await s.waitForExit()
    expect(s.state.status).toBe('offline')

    log('restoring manual backup…')
    await core.backups.restore(id, manual.id, true)
    const afterRestore = await core.backups.list(id)
    expect(afterRestore.filter((b) => b.type === 'manual')).toHaveLength(2) // + safety snapshot
    expect(afterRestore.filter((b) => b.type === 'auto')).toHaveLength(5)

    const players = await core.tracker(id).list()
    expect(Array.isArray(players)).toBe(true)
    log('done')
    } finally {
      // never leave a java process behind, even when an assertion fails
      if (s.isRunning()) {
        s.forceStop()
        await s.waitForExit()
      }
      await core.shutdown()
    }
  }, 900_000)
})
