// World transfer against a REAL Paper server: a real vanilla world (with DIM-1 inside) goes onto Paper,
// the server migrates the Nether and starts on it; then the world is exported back while the server runs.
// Run: CC_REAL_SERVER=1 CC_NET=1 CC_TEST_DIR=... CC_WORLD=/path/to/vanilla/world npx vitest run tests/realworld.test.ts
import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { installServerSoftware } from '../src/main/core/ServerCatalog'
import { writePropertiesFile } from '../src/main/core/ConfigParser'
import { readLevel } from '../src/main/core/WorldTransfer'
import { openZip } from '../src/main/core/zip'

const RUN = process.env.CC_REAL_SERVER === '1' && process.env.CC_NET === '1' && !!process.env.CC_TEST_DIR && !!process.env.CC_WORLD

async function waitFor(fn: () => boolean, timeoutMs: number, label: string) {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`)
    await new Promise((r) => setTimeout(r, 1000))
  }
}

describe.skipIf(!RUN)('real world transfer', () => {
  it('singleplayer world → Paper → back to a singleplayer zip', async () => {
    const base = process.env.CC_TEST_DIR!
    const dir = join(base, 'world-paper')
    mkdirSync(dir, { recursive: true })
    const sw = await installServerSoftware('paper', '1.21.1', dir, 'java', () => undefined)
    await writePropertiesFile(join(dir, 'server.properties'), { 'server-port': '25641', 'level-type': 'minecraft:flat' })
    const core = new CraftCore({ dataDir: join(base, 'appdata-world'), emit: () => undefined })
    const created = await core.addServer({ name: 'World test', directory: dir, jarFile: sw.jarFile, javaPath: 'java', memoryMaxGB: 2, type: 'paper', version: '1.21.1', autoRcon: true, acceptEula: true })
    const id = created.config.id
    const s = core.server(id)
    try {
      // first start creates a flat world that the import must replace
      await core.startServer(id)
      await waitFor(() => s.state.status === 'online', 400_000, 'online #1')
      await s.stop()
      await s.waitForExit()

      const src = process.env.CC_WORLD!
      const srcInfo = await readLevel(src)
      const r = await core.importWorld(id, src)
      console.log('import →', r)
      expect(r.backupId).toMatch(/^manual\//)
      expect((await core.backups.list(id)).some((b) => b.id === r.backupId)).toBe(true)
      expect((await readLevel(join(dir, 'world'))).name).toBe(srcInfo.name)
      expect(existsSync(join(dir, 'world_nether'))).toBe(false)

      await core.startServer(id)
      await waitFor(() => s.state.status === 'online', 400_000, 'online #2')
      const log = s.getLogs().map((l) => l.text).join('\n')
      expect(existsSync(join(dir, 'world_nether', 'DIM-1'))).toBe(true) // Paper migrated the Nether
      expect(log).not.toMatch(/Failed to load|Exception/)

      // export while running (save-off / save-all / save-on)
      const out = join(base, 'exported.zip')
      const bytes = await core.exportWorldZip(id, out)
      console.log('export →', Math.round(bytes / 1024), 'KB')
      const z = await openZip(out)
      const names = [...z.entries.keys()]
      z.close()
      const root = names[0].split('/')[0]
      expect(names).toContain(`${root}/level.dat`)
      expect(names.some((n) => n.startsWith(`${root}/DIM-1/`))).toBe(true)
      expect(names.some((n) => n.startsWith(`${root}/region/`))).toBe(true)
      // saving was switched back on: a second save-on says it is already on (RCON reply or console line)
      const reply = (await s.query('save-on')) ?? ''
      console.log('save-on again →', reply || '(no rcon)')
      if (reply) expect(reply).toMatch(/already/i)
    } finally {
      await core.shutdown()
    }
  }, 1_200_000)
})
