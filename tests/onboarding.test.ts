// The welcome and tour show on a real first start only — never after an update.
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CraftCore } from '../src/main/CraftCore'

const tmp = mkdtempSync(join(tmpdir(), 'bp-onb-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

async function boot(dir: string): Promise<boolean | undefined> {
  const core = new CraftCore({ dataDir: dir, emit: () => undefined, serversDir: join(dir, 'servers') } as never)
  // the flag is written in the background: wait for the file (slow CI disks need more than a few ms)
  for (let i = 0; i < 100 && !existsSync(join(dir, 'settings.json')); i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 50))
  const v = core.settings.get().onboardingDone
  await core.shutdown()
  return v
}

describe('first-run onboarding flag', () => {
  it('a fresh install shows it; the next start (not done yet) still does; done stays done', async () => {
    const dir = join(tmp, 'fresh')
    mkdirSync(dir)
    expect(await boot(dir)).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).onboardingDone).toBe(false)
    expect(await boot(dir)).toBe(false)
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...s, onboardingDone: true }))
    expect(await boot(dir)).toBe(true)
  })

  it('an update from an older version (settings without the flag) never shows it', async () => {
    const dir = join(tmp, 'update')
    mkdirSync(dir)
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ geoIpEnabled: true, language: 'ru' }))
    expect(await boot(dir)).toBe(true)
  })

  it('lost settings but existing servers: not a newcomer', async () => {
    const dir = join(tmp, 'lost')
    mkdirSync(dir)
    writeFileSync(join(dir, 'servers.json'), JSON.stringify({ servers: [{ id: 'a', name: 'A', directory: join(tmp, 'nowhere'), jarFile: 'server.jar', type: 'vanilla', version: '1.21.1' }] }))
    expect(await boot(dir)).toBe(true)
  })
})
