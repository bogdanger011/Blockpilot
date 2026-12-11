// One-click install matrix against REAL downloads: every core / version must install and reach "Done".
// Java is chosen or downloaded automatically (javaPath: 'auto').
// Run: CC_REAL_INSTALLS=1 CC_TEST_DIR=/some/empty/dir npx vitest run tests/installs.test.ts
// Optional: CC_INSTALLS="vanilla:26.4,forge:1.12.2" to run a subset.
import { describe, expect, it } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import type { CatalogType } from '../src/shared/types'

const RUN = process.env.CC_REAL_INSTALLS === '1'

const MATRIX: [CatalogType, string][] = (
  process.env.CC_INSTALLS ??
  'vanilla:26.4,vanilla:1.7.10,paper:1.8.8,forge:1.12.2,forge:1.16.5,forge:1.20.1,fabric:1.21.1,neoforge:1.21.1,purpur:1.21.4'
)
  .split(',')
  .map((x) => x.split(':') as [CatalogType, string])

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) return false
    await new Promise((r) => setTimeout(r, 500))
  }
  return true
}

describe.skipIf(!RUN)('one-click install matrix', () => {
  it(`installs and starts ${MATRIX.length} server variants`, async () => {
    const base = process.env.CC_TEST_DIR!
    mkdirSync(base, { recursive: true })
    const core = new CraftCore({ dataDir: join(base, 'appdata'), emit: () => undefined, serversDir: join(base, 'servers') })
    const results: Record<string, unknown>[] = []
    try {
      for (const [type, version] of MATRIX) {
        const t0 = Date.now()
        const r: Record<string, unknown> = { type, version }
        try {
          const created = await core.createServer({ type, version, javaPath: 'auto', acceptEula: true, autoRcon: true, startAfter: true, memoryMaxGB: 2 }, `t-${type}-${version}`)
          const s = core.server(created.config.id)
          r.jar = created.config.jarFile
          r.java = created.config.javaPath
          r.installSec = Math.round((Date.now() - t0) / 1000)
          const ok = await waitFor(() => s.state.status === 'online' || !s.isRunning(), 8 * 60_000)
          r.online = ok && s.state.status === 'online'
          r.startSec = Math.round((Date.now() - t0) / 1000)
          r.detectedVersion = s.state.detectedVersion
          if (r.online) {
            await waitFor(() => s.rcon.connected, 30_000)
            r.rcon = s.rcon.connected
            r.list = (await s.query('list'))?.slice(0, 60)
          } else {
            r.error = s.state.lastError
            r.javaRequired = s.state.javaRequired
            r.tail = s.getLogs().slice(-12).map((l) => l.text)
          }
          if (s.isRunning()) {
            await s.stop()
            const stopped = await Promise.race([s.waitForExit().then(() => true), new Promise((res) => setTimeout(() => res(false), 120_000))])
            if (!stopped) s.forceStop()
            await s.waitForExit()
          }
          r.stoppedClean = s.state.status === 'offline'
          await core.removeServer(created.config.id, false)
          rmSync(created.config.directory, { recursive: true, force: true })
        } catch (err) {
          r.online = false
          r.error = (err as Error).message.slice(0, 600)
        }
        results.push(r)
        writeFileSync(join(base, 'results.json'), JSON.stringify(results, null, 2))
      }
    } finally {
      await core.shutdown()
    }
    const failed = results.filter((r) => !r.online)
    expect(failed, JSON.stringify(failed, null, 2)).toEqual([])
  }, 3 * 60 * 60_000)
})

describe.skipIf(process.env.CC_JAVA_FIX !== '1')('wrong Java → detected → one-click fix', () => {
  it('26.4 on Java 21 asks for Java 25, then starts after ensureJava', async () => {
    const base = process.env.CC_TEST_DIR!
    const core = new CraftCore({ dataDir: join(base, 'appdata'), emit: () => undefined, serversDir: join(base, 'servers') })
    const created = await core.createServer({ type: 'vanilla', version: '26.4', javaPath: process.env.CC_JAVA21 ?? 'java', acceptEula: true, autoRcon: true, startAfter: true, memoryMaxGB: 2 }, 'jf')
    const s = core.server(created.config.id)
    try {
      expect(await waitFor(() => !s.isRunning(), 60_000)).toBe(true)
      expect(s.state.status).toBe('crashed')
      expect(s.state.javaRequired).toBe(25)
      // what the "Установить Java 25 и запустить" button does:
      const java = await core.ensureJava(s.state.javaRequired!, 'jf2')
      expect(java.major).toBe(25)
      await core.updateServer(s.id, { javaPath: java.path })
      await s.start()
      expect(await waitFor(() => s.state.status === 'online', 5 * 60_000)).toBe(true)
      expect(s.state.javaRequired).toBeUndefined()
    } finally {
      if (s.isRunning()) {
        await s.stop()
        await s.waitForExit()
      }
      await core.shutdown()
    }
  }, 15 * 60_000)
})
