import { describe, expect, it } from 'vitest'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import yazl from 'yazl'
import { ItemIcons, textureCandidates } from '../src/main/core/ItemIcons'

describe('item icons', () => {
  it('tries item, variant and block textures', () => {
    expect(textureCandidates('compass')).toContain('item/compass_00.png')
    expect(textureCandidates('oak_slab')).toContain('block/oak_planks.png')
    expect(textureCandidates('stone_brick_stairs')).toContain('block/stone_bricks.png')
  })
})

// ---------------------------------------------------------------- offline: a fake client cache and a fake mod jar

const CRC = (() => {
  const t: number[] = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t.push(c >>> 0)
  }
  return (b: Buffer) => {
    let c = 0xffffffff
    for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
})()

/** A real 16×(16·frames) PNG of one colour. */
function png(rgb: [number, number, number], frames = 1): Buffer {
  const w = 16
  const h = 16 * frames
  const raw = Buffer.alloc(h * (1 + w * 4))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([...rgb, 255], y * (1 + w * 4) + 1 + x * 4)
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(CRC(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const put = (root: string, rel: string, data: string | Buffer | object) => {
  const f = join(root, rel)
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data))
}

const svgOf = (url: string | null) => {
  expect(url).toMatch(/^data:image\/svg\+xml;base64,/)
  return Buffer.from(url!.split(',')[1], 'base64').toString('utf8')
}

const CUBE = { from: [0, 0, 0], to: [16, 16, 16], faces: { down: { texture: '#down' }, up: { texture: '#up' }, north: { texture: '#north' }, south: { texture: '#south' }, west: { texture: '#west' }, east: { texture: '#east' } } }

function fakeVanilla(cache: string, version: string) {
  const v = join(cache, version)
  put(v, '.done-v3', 'x')
  put(v, 'models/item/generated.json', { parent: 'builtin/generated' })
  put(v, 'models/block/block.json', {})
  put(v, 'models/block/cube.json', { parent: 'block/block', elements: [CUBE] })
  put(v, 'models/block/cube_all.json', { parent: 'block/cube', textures: { particle: '#all', down: '#all', up: '#all', north: '#all', east: '#all', south: '#all', west: '#all' } })
  put(v, 'models/block/stone.json', { parent: 'minecraft:block/cube_all', textures: { all: 'minecraft:block/stone' } })
  put(v, 'models/item/stone.json', { parent: 'minecraft:block/stone' })
  put(v, 'textures/block/stone.png', png([120, 120, 120]))
  // grass block: tinted top (tintindex 0), 1.21.4 item definition with a grass tint
  put(v, 'models/block/grass_block.json', {
    parent: 'block/block',
    textures: { top: 'block/grass_block_top', side: 'block/grass_block_side' },
    elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: { up: { texture: '#top', tintindex: 0 }, north: { texture: '#side' }, west: { texture: '#side' } } }]
  })
  put(v, 'items/grass_block.json', { model: { type: 'minecraft:model', model: 'minecraft:block/grass_block', tints: [{ type: 'minecraft:grass', temperature: 0.5, downfall: 1 }] } })
  put(v, 'textures/block/grass_block_top.png', png([200, 200, 200]))
  put(v, 'textures/block/grass_block_side.png', png([130, 90, 60]))
  // an item whose hand model differs from the inventory one
  put(v, 'items/spyglass.json', {
    model: { type: 'minecraft:select', property: 'minecraft:display_context', cases: [{ when: ['gui', 'ground'], model: { type: 'minecraft:model', model: 'minecraft:item/spyglass' } }], fallback: { type: 'minecraft:model', model: 'minecraft:item/spyglass_in_hand' } }
  })
  put(v, 'models/item/spyglass.json', { parent: 'minecraft:item/generated', textures: { layer0: 'minecraft:item/spyglass' } })
  put(v, 'textures/item/spyglass.png', png([180, 120, 40]))
  // potion: overlay tinted, bottle on top
  put(v, 'models/item/potion.json', { parent: 'item/generated', textures: { layer0: 'item/potion_overlay', layer1: 'item/potion' } })
  put(v, 'textures/item/potion_overlay.png', png([255, 255, 255]))
  put(v, 'textures/item/potion.png', png([20, 20, 20]))
  // chest: drawn from the entity texture
  put(v, 'items/chest.json', { model: { type: 'minecraft:special', base: 'minecraft:item/chest', model: { type: 'minecraft:chest', texture: 'minecraft:normal' } } })
  put(v, 'models/item/chest.json', { parent: 'builtin/entity', textures: { particle: 'block/oak_planks' } })
  put(v, 'textures/entity/chest/normal.png', png([150, 100, 40], 4))
  // an animated texture (a strip of 3 frames)
  put(v, 'models/item/clock.json', { parent: 'item/generated', textures: { layer0: 'item/clock_00' } })
  put(v, 'textures/item/clock_00.png', png([250, 220, 0], 3))
}

function fakeMod(serverDir: string): Promise<void> {
  mkdirSync(join(serverDir, 'mods'), { recursive: true })
  const z = new yazl.ZipFile()
  const add = (n: string, d: object | Buffer) => z.addBuffer(Buffer.isBuffer(d) ? d : Buffer.from(JSON.stringify(d)), n)
  add('fabric.mod.json', { id: 'gems' })
  add('assets/gems/models/item/ruby.json', { parent: 'minecraft:item/generated', textures: { layer0: 'gems:item/ruby' } })
  add('assets/gems/textures/item/ruby.png', png([220, 20, 60]))
  // a modded block built on the vanilla cube_all model
  add('assets/gems/models/block/ruby_block.json', { parent: 'minecraft:block/cube_all', textures: { all: 'gems:block/ruby_block' } })
  add('assets/gems/models/item/ruby_block.json', { parent: 'gems:block/ruby_block' })
  add('assets/gems/textures/block/ruby_block.png', png([180, 0, 30]))
  // only a texture, no model: found by name
  add('assets/gems/textures/item/sapphire.png', png([20, 60, 220]))
  z.end()
  return new Promise((res) => z.outputStream.pipe(createWriteStream(join(serverDir, 'mods', 'gems-1.0.jar'))).on('close', () => res()))
}

describe('item icons from models (offline)', () => {
  it('draws vanilla and modded items like the game: flat items, tinted layers, isometric blocks, chests', async () => {
    const cache = mkdtempSync(join(tmpdir(), 'icons-cache-'))
    const server = mkdtempSync(join(tmpdir(), 'icons-srv-'))
    fakeVanilla(cache, '1.21.4')
    await fakeMod(server)
    const icons = new ItemIcons(cache)
    const ids = ['minecraft:stone', 'minecraft:grass_block', 'minecraft:spyglass', 'minecraft:potion', 'minecraft:chest', 'minecraft:clock', 'gems:ruby', 'gems:ruby_block', 'gems:sapphire', 'gems:nothing', 'othermod:thing']
    const r = await icons.icons(server, '1.21.4', ids)

    // a block: three faces of the stone texture mapped onto the isometric cube
    const stone = svgOf(r['minecraft:stone'])
    expect(stone.match(/matrix\(/g)).toHaveLength(3)
    expect(stone).toContain(png([120, 120, 120]).toString('base64'))
    // grass: the top carries the grass colour (0x91BD59 → 0.569 0.741 0.349), the sides are not tinted
    const grass = svgOf(r['minecraft:grass_block'])
    expect(grass).toContain('values="0.569 0 0 0 0 0 0.741 0 0 0 0 0 0.349 0 0 0 0 0 1 0"')
    // the inventory model, not the one held in the hand
    expect(r['minecraft:spyglass']).toBe(`data:image/png;base64,${png([180, 120, 40]).toString('base64')}`)
    // potion: two layers, the overlay in water colour (0x385DC6)
    const potion = svgOf(r['minecraft:potion'])
    expect(potion.match(/<use /g)).toHaveLength(2)
    expect(potion).toContain('0.220 0 0 0 0 0 0.365 0 0 0 0 0 0.776')
    // the chest from the chest texture: body, lid and latch
    const chest = svgOf(r['minecraft:chest'])
    expect(chest).toContain(png([150, 100, 40], 4).toString('base64'))
    expect(chest.match(/matrix\(/g)!.length).toBeGreaterThanOrEqual(6)
    // animated: the first frame of the strip (an SVG cropping the strip to 16×16)
    expect(svgOf(r['minecraft:clock'])).toContain('height="48"')

    // mods: their own models and textures, building on vanilla models
    expect(r['gems:ruby']).toBe(`data:image/png;base64,${png([220, 20, 60]).toString('base64')}`)
    const block = svgOf(r['gems:ruby_block'])
    expect(block).toContain(png([180, 0, 30]).toString('base64'))
    expect(block.match(/matrix\(/g)).toHaveLength(3)
    expect(r['gems:sapphire']).toBe(`data:image/png;base64,${png([20, 60, 220]).toString('base64')}`)
    expect(r['gems:nothing']).toBeNull()
    expect(r['othermod:thing']).toBeNull()
  })
})

// CC_NET=1 (downloads the 1.21.1 client jar from Mojang); CC_REAL_PACK=<modded server dir> adds modded items
describe.runIf(process.env.CC_NET === '1')('item icons (network)', () => {
  it('vanilla items and blocks from the official client jar, modded from mod jars', async () => {
    const icons = new ItemIcons(mkdtempSync(join(tmpdir(), 'icons-')))
    const pack = process.env.CC_REAL_PACK && existsSync(process.env.CC_REAL_PACK) ? process.env.CC_REAL_PACK : mkdtempSync(join(tmpdir(), 'srv-'))
    const ids = ['minecraft:diamond_sword', 'minecraft:oak_planks', 'minecraft:compass', 'minecraft:crossbow', 'minecraft:stone_brick_stairs', 'minecraft:oak_slab', 'minecraft:torch', 'minecraft:chest', 'farmersdelight:tomato', 'wizards:wand_novice']
    const r = await icons.icons(pack, '1.21.1', ids)
    console.log(Object.entries(r).map(([k, v]) => `${k}=${v ? 'ok' : '—'}`).join(' '))
    for (const id of ids.slice(0, 8)) expect(r[id], id).toMatch(/^data:image\/(png|svg\+xml);base64,/)
    if (process.env.CC_REAL_PACK) expect(r['farmersdelight:tomato']).toMatch(/^data:image\//)
  }, 300_000)
})
