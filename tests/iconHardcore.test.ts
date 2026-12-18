import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { pngSize, setLevelHardcore, worldHardcoreFiles } from '../src/main/CraftCore'
import { readNbtTree, writeNbtTree, type CompoundTag, type Tag } from '../src/main/core/NbtTree'

const tmp = mkdtempSync(join(tmpdir(), 'bp-hc-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

const compound = (entries: [string, Tag][]): CompoundTag => ({ type: 10, value: new Map(entries) })

describe('server picture', () => {
  it('reads the size from a PNG header and refuses what is not a PNG', () => {
    const head = Buffer.alloc(24)
    head.write('\x89PNG\r\n\x1a\n', 0, 'latin1')
    head.writeUInt32BE(13, 8)
    head.write('IHDR', 12, 'latin1')
    head.writeUInt32BE(64, 16)
    head.writeUInt32BE(64, 20)
    expect(pngSize(head)).toEqual({ width: 64, height: 64 })
    expect(pngSize(Buffer.from('GIF89a not a png at all......'))).toBeNull()
  })
})

describe('hardcore in level.dat', () => {
  it('sets the flag and hard difficulty, keeps every other field, and turns it off again', async () => {
    const file = join(tmp, 'level.dat')
    const root = compound([['Data', compound([['LevelName', { type: 8, value: 'world' }], ['hardcore', { type: 1, value: 0 }], ['Difficulty', { type: 1, value: 1 }], ['Time', { type: 4, value: 123n }]])]])
    writeFileSync(file, writeNbtTree(root))
    await setLevelHardcore(file, true)
    let data = (readNbtTree(readFileSync(file)).root.value.get('Data') as CompoundTag).value
    expect(data.get('hardcore')).toEqual({ type: 1, value: 1 })
    expect(data.get('Difficulty')).toEqual({ type: 1, value: 3 })
    expect(data.get('LevelName')).toEqual({ type: 8, value: 'world' })
    expect(data.get('Time')).toEqual({ type: 4, value: 123n })
    await setLevelHardcore(file, false)
    data = (readNbtTree(readFileSync(file)).root.value.get('Data') as CompoundTag).value
    expect(data.get('hardcore')).toEqual({ type: 1, value: 0 })
  })

  it('26.x: writes into Data.difficulty_settings (difficulty as a word), not next to it', async () => {
    const file = join(tmp, 'level26.dat')
    const settings = compound([['difficulty', { type: 8, value: 'easy' }], ['hardcore', { type: 1, value: 0 }], ['locked', { type: 1, value: 0 }]])
    writeFileSync(file, writeNbtTree(compound([['Data', compound([['difficulty_settings', settings], ['LevelName', { type: 8, value: 'world' }]])]])))
    await setLevelHardcore(file, true)
    const data = (readNbtTree(readFileSync(file)).root.value.get('Data') as CompoundTag).value
    const ds = (data.get('difficulty_settings') as CompoundTag).value
    expect(ds.get('hardcore')).toEqual({ type: 1, value: 1 })
    expect(ds.get('difficulty')).toEqual({ type: 8, value: 'hard' })
    expect(ds.get('locked')).toEqual({ type: 1, value: 0 })
    expect(data.has('hardcore')).toBe(false)
    expect(data.has('Difficulty')).toBe(false)
  })

  it("Paper/Purpur 26.x: also every dimension's level_overrides.dat, which wins over level.dat", async () => {
    const server = join(tmp, 'paper')
    const settings = () => compound([['difficulty', { type: 8, value: 'easy' }], ['hardcore', { type: 1, value: 0 }]])
    mkdirSync(join(server, 'world'), { recursive: true })
    writeFileSync(join(server, 'world', 'level.dat'), writeNbtTree(compound([['Data', compound([['difficulty_settings', settings()]])]])))
    for (const dim of ['overworld', 'the_nether', 'the_end']) {
      const dir = join(server, 'world', 'dimensions', 'minecraft', dim, 'data', 'paper')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'level_overrides.dat'), writeNbtTree(compound([['DataVersion', { type: 3, value: 5136 }], ['data', compound([['difficulty_settings', settings()]])]])))
    }
    const files = await worldHardcoreFiles(server, 'world')
    expect(files).toHaveLength(4)
    for (const f of files) await setLevelHardcore(f, true)
    for (const f of files) {
      const root = readNbtTree(readFileSync(f)).root.value
      const ds = ((root.get('Data') ?? root.get('data')) as CompoundTag).value.get('difficulty_settings') as CompoundTag
      expect(ds.value.get('hardcore')).toEqual({ type: 1, value: 1 })
      expect(ds.value.get('difficulty')).toEqual({ type: 8, value: 'hard' })
    }
  })
})
