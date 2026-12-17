// An update cut short whose files cannot be put back automatically: the server stays blocked — also after
// BlockPilot restarts — until the owner allows starting it again; other servers are not affected.
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { CraftCore } from '../src/main/CraftCore'
import { copyOneFile } from '../src/main/core/ServerClone'
import { readFileSync } from 'node:fs'

const roots: string[] = []
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

function core(base: string): CraftCore {
  return new CraftCore({ dataDir: join(base, 'data'), serversDir: join(base, 'servers'), emit: () => undefined })
}

async function server(c: CraftCore, base: string, name: string): Promise<{ id: string; dir: string }> {
  const dir = join(base, 'servers', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'paper.jar'), 'JAR')
  writeFileSync(join(dir, 'eula.txt'), 'eula=true')
  const s = await c.addServer({ name, directory: dir, jarFile: 'paper.jar', javaPath: 'java', memoryMaxGB: 1, type: 'paper', version: '1.21.4', autoRcon: false })
  return { id: s.config.id, dir }
}

describe('a failed automatic recovery of an interrupted update', () => {
  it('blocks only that server, survives a restart of BlockPilot and is lifted by the owner', async () => {
    const base = mkdtempSync(join(tmpdir(), 'bp-recovery-'))
    roots.push(base)
    const first = core(base)
    const broken = await server(first, base, 'Broken')
    const fine = await server(first, base, 'Fine')
    // a crash in the middle of an update left a journal that cannot be read
    mkdirSync(join(broken.dir, '.blockpilot-update'), { recursive: true })
    writeFileSync(join(broken.dir, '.blockpilot-update', 'journal.json'), '{broken')

    const second = core(base)
    await expect(second.startServer(broken.id)).rejects.toThrow(/заблокирован/)
    expect((await second.updateStatus(broken.id)).recoveryRequired).toMatch(/повреждён/)
    expect((await second.updateStatus(fine.id)).recoveryRequired).toBeUndefined()
    expect(second.server(broken.id).state.lastError).toMatch(/прерванного обновления/)

    // the block is remembered
    const third = core(base)
    await expect(third.startServer(broken.id)).rejects.toThrow(/заблокирован/)

    // the owner looked at the files and allows starting: the damaged journal is kept for reference
    await third.clearUpdateRecovery(broken.id)
    expect((await third.updateStatus(broken.id)).recoveryRequired).toBeUndefined()
    expect(third.server(broken.id).state.lastError).toBeUndefined()
    expect(existsSync(join(broken.dir, '.blockpilot-update', 'journal.json'))).toBe(false)
    expect(readdirSync(join(broken.dir, '.blockpilot-update')).some((f) => f.startsWith('journal.manual-check-'))).toBe(true)

    // and it stays allowed after the next restart
    const fourth = core(base)
    expect((await fourth.updateStatus(broken.id)).recoveryRequired).toBeUndefined()
  })
})

describe('copying one file through its descriptor', () => {
  it('copies large files exactly, chunk by chunk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-copyone-'))
    roots.push(dir)
    const data = randomBytes(3 * 1024 * 1024 + 123)
    writeFileSync(join(dir, 'a.bin'), data)
    expect(await copyOneFile(join(dir, 'a.bin'), join(dir, 'b.bin'), 'a.bin')).toBe(data.length)
    expect(readFileSync(join(dir, 'b.bin')).equals(data)).toBe(true)
    // never overwrites an existing target
    await expect(copyOneFile(join(dir, 'a.bin'), join(dir, 'b.bin'), 'a.bin')).rejects.toThrow()
  })

  it('refuses a path that is gone or not a regular file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bp-copyone-'))
    roots.push(dir)
    mkdirSync(join(dir, 'folder'))
    await expect(copyOneFile(join(dir, 'missing.bin'), join(dir, 'x'), 'missing.bin')).rejects.toThrow(/пропал/)
    await expect(copyOneFile(join(dir, 'folder'), join(dir, 'y'), 'folder')).rejects.toThrow(/пропал/)
  })
})
