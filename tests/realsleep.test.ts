// Sleep/wake against a REAL server: empty for 1 min → sleeps, the gatekeeper answers on the port,
// a bot's join attempt wakes it, then the bot can play.
// Run: CC_REAL_SERVER=1 CC_TEST_DIR=... CC_SERVER_JAR=/path/server.jar(1.21.1) CC_BOT=/path/bot.js npx vitest run tests/realsleep.test.ts
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'
import { writePropertiesFile } from '../src/main/core/ConfigParser'

const RUN = process.env.CC_REAL_SERVER === '1' && !!process.env.CC_BOT && !!process.env.CC_SERVER_JAR

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs: number, label: string): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v as T
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}

function bot(port: number, name: string): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [process.env.CC_BOT!, '127.0.0.1', String(port), name], { stdio: 'pipe' })
    let out = ''
    p.stdout?.on('data', (d) => {
      out += d
      if (out.includes('BOT_SPAWNED')) {
        p.kill()
        resolve('spawned')
      }
    })
    p.on('exit', () => resolve(out.trim()))
  })
}

describe.skipIf(!RUN)('real server sleep / wake', () => {
  it('falls asleep when empty and wakes on a join attempt', async () => {
    const base = process.env.CC_TEST_DIR!
    const dir = join(base, 'sleep-srv')
    mkdirSync(dir, { recursive: true })
    copyFileSync(process.env.CC_SERVER_JAR!, join(dir, 'server.jar'))
    await writePropertiesFile(join(dir, 'server.properties'), { 'online-mode': 'false', 'server-port': '25620', 'level-type': 'minecraft:flat', 'generate-structures': 'false' })
    const tg: string[] = []
    const core = new CraftCore({ dataDir: join(base, 'appdata-sleep'), emit: () => undefined })
    ;(core.telegram as unknown as { notify: (t: string) => Promise<void> }).notify = async (t) => void tg.push(t)
    const created = await core.addServer({ name: 'Sleepy', directory: dir, jarFile: 'server.jar', javaPath: 'java', memoryMaxGB: 2, type: 'vanilla', version: '1.21.1', autoRcon: true, acceptEula: true })
    const id = created.config.id
    await core.updateServer(id, { sleep: { enabled: true, emptyMinutes: 1, wakeOnJoin: true } })
    const s = core.server(id)
    try {
      await core.startServer(id)
      await waitFor(() => s.state.status === 'online', 300_000, 'online')
      expect(await bot(25620, 'Early')).toBe('spawned')
      const t0 = Date.now()
      await waitFor(() => s.state.sleeping, 200_000, 'sleeping')
      console.log(`slept after ${Math.round((Date.now() - t0) / 1000)} s`)
      expect(s.state.status).toBe('offline')
      expect(core.sleep.isSleeping(id)).toBe(true)

      const kick = await bot(25620, 'Waker')
      console.log('join while asleep →', kick)
      expect(kick).toContain('просыпается')
      await waitFor(() => s.state.status === 'online', 300_000, 'online after wake')
      expect(s.state.sleeping).toBeFalsy()
      expect(await bot(25620, 'Waker')).toBe('spawned')
      console.log('telegram:', tg)
      expect(tg.some((t) => t.includes('уснул'))).toBe(true)
      expect(tg.some((t) => t.includes('Waker'))).toBe(true)

      // STOP while asleep: no gatekeeper left on the port
      await core.sleep.sleep(id)
      expect(s.state.sleeping).toBe(true)
      await core.stopServer(id)
      expect(s.state.sleeping).toBeFalsy()
      expect(await bot(25620, 'Late')).toContain('BOT_ERROR')
    } finally {
      await core.shutdown()
    }
  }, 900_000)
})
