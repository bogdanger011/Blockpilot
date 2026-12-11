import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ItemIcons, textureCandidates } from '../src/main/core/ItemIcons'

describe('item icons', () => {
  it('tries item, variant and block textures', () => {
    expect(textureCandidates('compass')).toContain('item/compass_00.png')
    expect(textureCandidates('oak_slab')).toContain('block/oak_planks.png')
    expect(textureCandidates('stone_brick_stairs')).toContain('block/stone_bricks.png')
  })
})

// CC_NET=1 (downloads the 1.21.1 client jar from Mojang); CC_REAL_PACK=<modded server dir> adds modded items
describe.runIf(process.env.CC_NET === '1')('item icons (network)', () => {
  it('vanilla items and blocks from the official client jar, modded from mod jars', async () => {
    const icons = new ItemIcons(mkdtempSync(join(tmpdir(), 'icons-')))
    const pack = process.env.CC_REAL_PACK && existsSync(process.env.CC_REAL_PACK) ? process.env.CC_REAL_PACK : mkdtempSync(join(tmpdir(), 'srv-'))
    const ids = ['minecraft:diamond_sword', 'minecraft:oak_planks', 'minecraft:compass', 'minecraft:crossbow', 'minecraft:stone_brick_stairs', 'minecraft:oak_slab', 'minecraft:torch', 'minecraft:shield', 'farmersdelight:tomato', 'wizards:wand_novice']
    const r = await icons.icons(pack, '1.21.1', ids)
    console.log(Object.entries(r).map(([k, v]) => `${k}=${v ? 'ok' : '—'}`).join(' '))
    for (const id of ids.slice(0, 7)) expect(r[id], id).toMatch(/^data:image\/png;base64,/)
    if (process.env.CC_REAL_PACK) expect(r['farmersdelight:tomato']).toMatch(/^data:image\/png/)
  }, 300_000)
})
