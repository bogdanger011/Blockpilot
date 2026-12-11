// End-to-end player tracking against a REAL server with a bot client (mineflayer).
// Run: CC_REAL_SERVER=1 CC_TEST_DIR=... CC_SERVER_JAR=/path/server.jar(1.21.1) CC_BOT=/path/bot.js npx vitest run tests/realplayers.test.ts
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { writePropertiesFile } from '../src/main/core/ConfigParser'
import { offlineUuid } from '../src/main/core/PlayerTracker'
import type { PlayerInfo } from '../src/shared/types'

const RUN = process.env.CC_REAL_SERVER === '1' && !!process.env.CC_BOT && !!process.env.CC_SERVER_JAR

async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs: number, label: string): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}

describe.skipIf(!RUN)('real server + bot player', () => {
  it('tracks join/IP/UUID, live data via RCON, inventory, gamemode, OP, kick', async () => {
    const base = process.env.CC_TEST_DIR!
    const dir = join(base, 'players-srv')
    mkdirSync(dir, { recursive: true })
    copyFileSync(process.env.CC_SERVER_JAR!, join(dir, 'server.jar'))
    await writePropertiesFile(join(dir, 'server.properties'), {
      'online-mode': 'false',
      'server-port': '25600',
      'level-type': 'minecraft:flat',
      'generate-structures': 'false',
      'spawn-protection': '0'
    })
    const changes: number[] = []
    const core = new CraftCore({ dataDir: join(base, 'appdata2'), emit: (e) => e === 'players:changed' && changes.push(Date.now()) })
    const created = await core.addServer({ name: 'Players', directory: dir, jarFile: 'server.jar', javaPath: 'java', memoryMaxGB: 2, type: 'vanilla', version: '1.21.1', autoRcon: true, acceptEula: true })
    const id = created.config.id
    const s = core.server(id)
    const tracker = core.tracker(id)
    const find = async (): Promise<PlayerInfo | undefined> => (await tracker.list()).find((p) => p.name === 'TestBot')
    let bot: ReturnType<typeof spawn> | null = null
    try {
      await s.start()
      await waitFor(async () => s.state.status === 'online' && s.rcon.connected, 300_000, 'online + rcon')

      bot = spawn(process.execPath, [process.env.CC_BOT!, '127.0.0.1', '25600', 'TestBot'], { stdio: 'pipe' })
      bot.stdout?.on('data', (d) => process.stdout.write(`[bot] ${d}`))

      const joined = await waitFor(async () => {
        const p = await find()
        return p?.online ? p : undefined
      }, 60_000, 'TestBot online')
      expect(joined.ip).toBe('127.0.0.1')
      expect(joined.uuid).toBe(offlineUuid('TestBot'))
      expect(joined.client).toBe('Java')
      expect(joined.geo?.local).toBe(true)
      expect(s.state.playersOnline).toBe(1)

      // live data via RCON polling (every 5s)
      const live = await waitFor(async () => {
        const p = await find()
        return p?.pos && p.health !== undefined && p.gamemode ? p : undefined
      }, 30_000, 'live data')
      expect(live.health).toBeGreaterThan(0)
      expect(live.pos?.dimension).toBe('minecraft:overworld')
      expect(live.gamemode).toBe('survival')

      // give + inventory read from playerdata (after save-all)
      const give = await core.playerAction(id, { type: 'give', player: 'TestBot', item: 'diamond', count: 5 })
      expect(give.ok).toBe(true)
      const inv = await tracker.inventory('TestBot')
      expect(inv.found).toBe(true)
      expect(inv.inventory.find((i) => i.id === 'minecraft:diamond')?.count).toBe(5)

      // gamemode / op
      expect((await core.playerAction(id, { type: 'gamemode', player: 'TestBot', mode: 'creative' })).ok).toBe(true)
      await waitFor(async () => (await find())?.gamemode === 'creative', 30_000, 'gamemode creative')
      expect((await core.playerAction(id, { type: 'op', player: 'TestBot' })).ok).toBe(true)
      await waitFor(async () => (await core.adminLists(id)).ops.some((o) => o.name === 'TestBot'), 10_000, 'op')

      // stats file is written by save-all
      expect((await find())?.stats).toBeDefined()

      // kick → offline, history keeps IP / lastSeen
      const kick = await core.playerAction(id, { type: 'kick', player: 'TestBot', reason: 'integration test' })
      expect(kick.ok).toBe(true)
      const gone = await waitFor(async () => {
        const p = await find()
        return p && !p.online ? p : undefined
      }, 20_000, 'TestBot offline')
      expect(gone.ip).toBe('127.0.0.1')
      expect(gone.lastSeen).toBeGreaterThan(0)
      expect(s.state.playersOnline).toBe(0)
      expect(changes.length).toBeGreaterThan(0)
    } finally {
      bot?.kill()
      if (s.isRunning()) {
        await s.stop()
        await s.waitForExit()
      }
      await core.shutdown()
    }
  }, 600_000)
})
