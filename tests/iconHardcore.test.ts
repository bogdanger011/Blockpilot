import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { pngSize, setLevelHardcore } from '../src/main/CraftCore'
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
})
