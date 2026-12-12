// Item icons for the inventory view, built the way the game builds them: item definition → item model →
// parent models → textures. Flat items (swords, food, potions) are their texture layers, tinted like in game;
// blocks are drawn as the small isometric cube of the inventory (top lit, sides shaded), slabs and carpets
// lower. Vanilla assets come from the official client jar of the server's Minecraft version (downloaded once
// from Mojang, like a launcher does, then cached — nothing is bundled); modded items use the models and
// textures inside the server's own mod jars (their models may build on vanilla ones).
// The result is a data: URL — PNG for a plain texture, SVG when layers, tints or a cube are needed.
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { downloadFile, getJson } from './http'
import { openZip, type ZipReader } from './zip'

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const ID_RE = /^([a-z0-9_.-]+):([a-z0-9_./-]+)$/
/** Bump when the extracted layout changes: old caches are re-extracted. */
const CACHE_MARK = '.done-v3'
const MAX_ASSET = 512 * 1024

/** Texture file names to try for an item id when no model can be resolved (items, then blocks). */
export function textureCandidates(name: string): string[] {
  // "oak_slab" → "oak", "stone_brick_stairs" → "stone_brick" (texture: stone_bricks), "oak_wood" → oak_log
  const base = name.replace(/_(slab|stairs|wall|fence_gate|fence|pressure_plate|button|door|trapdoor)$/, '')
  const out = [
    `item/${name}.png`,
    `item/${name}_00.png`, // compass, clock
    `item/${name}_standby.png`, // crossbow
    `block/${name}.png`,
    `block/${name}_front.png`,
    `block/${name}_side.png`,
    `block/${name}_top.png`,
    `block/${name.replace(/_wood$/, '_log')}.png`,
    `block/${base}.png`,
    `block/${base}s.png`, // brick → bricks, tile → tiles
    `block/${base}_planks.png`,
    `block/${base}_block.png`
  ]
  return [...new Set(out)]
}

// ---------------------------------------------------------------- colours the game computes in code

const GRASS = 0x91bd59
const FOLIAGE = 0x48b518
/** Items whose layers the game tints in code (versions before 1.21.4 have no tint data in their files). */
const LEGACY_TINTS: [RegExp, number[]][] = [
  [/^leather_(helmet|chestplate|leggings|boots|horse_armor)$/, [0xa06540]],
  [/^(potion|splash_potion|lingering_potion)$/, [0x385dc6]],
  [/^tipped_arrow$/, [-1, 0x385dc6]],
  [/^(short_grass|grass|tall_grass|fern|large_fern)$/, [GRASS]],
  [/^(vine|oak_leaves|jungle_leaves|acacia_leaves|dark_oak_leaves|mangrove_leaves)$/, [FOLIAGE]],
  [/^spruce_leaves$/, [0x619961]],
  [/^birch_leaves$/, [0x80a755]],
  [/^lily_pad$/, [0x208030]],
  [/^grass_block$/, [GRASS]],
  [/^filled_map$/, [-1, 0x46402e]],
  [/^firework_star$/, [-1, 0x8a8a8a]]
]

function legacyTints(name: string): number[] {
  return LEGACY_TINTS.find(([re]) => re.test(name))?.[1] ?? []
}

/** Tint sources of 1.21.4+ item definitions → a fixed colour (what the game shows without extra data). */
function tintColor(t: unknown): number {
  const o = (t ?? {}) as { type?: string; value?: number; default?: number }
  const type = String(o.type ?? '').replace(/^minecraft:/, '')
  if (type === 'grass') return GRASS
  if (type === 'constant' && typeof o.value === 'number') return o.value & 0xffffff
  if (typeof o.default === 'number') return o.default & 0xffffff
  return -1
}

// ---------------------------------------------------------------- assets: vanilla cache + mod jars

/** Reads `assets/<ns>/<path>` from the vanilla cache or the mod jars of one server (opened lazily, per request). */
class Assets {
  private open = new Map<string, Promise<ZipReader | null>>()
  constructor(
    private readonly vanillaDir: string | null,
    private readonly modJars: Map<string, string[]>
  ) {}

  async read(ns: string, path: string): Promise<Buffer | null> {
    if (ns === 'minecraft' && this.vanillaDir) {
      const f = join(this.vanillaDir, path)
      if (existsSync(f)) return readFile(f)
    }
    for (const jar of this.modJars.get(ns) ?? []) {
      let z = this.open.get(jar)
      if (!z) {
        z = openZip(jar).catch(() => null)
        this.open.set(jar, z)
      }
      const zip = await z
      const buf = zip ? await zip.read(`assets/${ns}/${path}`, MAX_ASSET).catch(() => null) : null
      if (buf) return buf
    }
    return null
  }

  async json<T>(ns: string, path: string): Promise<T | null> {
    const b = await this.read(ns, path)
    if (!b) return null
    try {
      return JSON.parse(b.toString('utf8').replace(/^﻿/, '')) as T
    } catch {
      return null
    }
  }

  async close(): Promise<void> {
    for (const z of this.open.values()) (await z)?.close()
    this.open.clear()
  }
}

/** A resource location without a namespace is a vanilla one: "block/stone" → minecraft:block/stone. */
function loc(ref: string): { ns: string; path: string } {
  const i = ref.indexOf(':')
  return i < 0 ? { ns: 'minecraft', path: ref } : { ns: ref.slice(0, i), path: ref.slice(i + 1) }
}

/** Width and height from the PNG header (animated textures are vertical strips of square frames). */
function pngSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
}

// ---------------------------------------------------------------- models

interface Resolved {
  kind: 'generated' | 'block' | 'none'
  textures: Record<string, string>
  /** The nearest model's elements (a child's replace its parents'). */
  elements: ModelElement[]
  /** Model ids of the chain, child first (minecraft:block/slab → a half-height block). */
  chain: string[]
}

interface ItemDef {
  model: string
  tints: number[]
  /** Special models drawn from entity textures (chests). */
  special?: { type: string; texture?: string }
}

/** The model an item shows in the inventory: 1.21.4+ item definition, else the classic item model. */
async function itemDefinition(a: Assets, ns: string, name: string): Promise<ItemDef> {
  const def = await a.json<{ model?: unknown }>(ns, `items/${name}.json`)
  if (def?.model) {
    const found = findModel(def.model, 0)
    if (found) return found
  }
  return { model: `${ns}:item/${name}`, tints: [] }
}

/** Walks select / condition / range_dispatch / composite nodes down to the first plain model. */
function findModel(n: unknown, depth: number): ItemDef | null {
  if (!n || typeof n !== 'object' || depth > 12) return null
  const o = n as Record<string, unknown>
  const type = String(o.type ?? '').replace(/^minecraft:/, '')
  if (type === 'model' && typeof o.model === 'string') return { model: o.model, tints: Array.isArray(o.tints) ? o.tints.map(tintColor) : [] }
  if (type === 'special' && typeof o.base === 'string') {
    const sp = (o.model ?? {}) as { type?: string; texture?: string }
    return { model: o.base, tints: [], special: { type: String(sp.type ?? '').replace(/^minecraft:/, ''), texture: sp.texture } }
  }
  // what the inventory shows: the "gui" case of a display-context switch (spyglass, trident)
  if (type === 'select' && String(o.property ?? '').replace(/^minecraft:/, '') === 'display_context' && Array.isArray(o.cases)) {
    const gui = (o.cases as { when?: unknown; model?: unknown }[]).find((c) => (Array.isArray(c.when) ? c.when : [c.when]).includes('gui'))
    const r = gui && findModel(gui.model, depth + 1)
    if (r) return r
  }
  for (const k of ['fallback', 'on_false', 'on_true', 'model']) {
    const r = findModel(o[k], depth + 1)
    if (r) return r
  }
  for (const k of ['cases', 'entries', 'models']) {
    if (!Array.isArray(o[k])) continue
    for (const e of o[k] as unknown[]) {
      const r = findModel((e as { model?: unknown })?.model ?? e, depth + 1)
      if (r) return r
    }
  }
  return null
}

async function resolveModel(a: Assets, ref: string): Promise<Resolved> {
  const textures: Record<string, string> = {}
  const chain: string[] = []
  let kind: Resolved['kind'] = 'none'
  let hasElements = false
  let elements: ModelElement[] = []
  let cur: string | undefined = ref
  for (let i = 0; cur && i < 24; i++) {
    const { ns, path } = loc(cur)
    const id = `${ns}:${path}`
    chain.push(id)
    if (path === 'builtin/generated') {
      kind = 'generated'
      break
    }
    if (path === 'builtin/entity') break
    const m: { parent?: string; textures?: Record<string, string>; elements?: unknown[] } | null = await a.json(ns, `models/${path}.json`)
    if (!m) break
    for (const [k, v] of Object.entries(m.textures ?? {})) if (!(k in textures) && typeof v === 'string') textures[k] = v
    if (Array.isArray(m.elements) && m.elements.length && !hasElements) {
      hasElements = true
      elements = m.elements as ModelElement[]
    }
    cur = m.parent
  }
  if (kind === 'none' && (hasElements || chain.some((c) => c === 'minecraft:block/block'))) kind = 'block'
  if (kind === 'none' && textures.layer0) kind = 'generated'
  // resolve "#side" references
  const out: Record<string, string> = {}
  for (const k of Object.keys(textures)) {
    let v = textures[k]
    for (let i = 0; i < 8 && v.startsWith('#'); i++) v = textures[v.slice(1)] ?? ''
    if (v && !v.startsWith('#')) out[k] = v
  }
  return { kind, textures: out, chain, elements }
}

// ---------------------------------------------------------------- drawing

interface Tex {
  data: string
  w: number
  h: number
}

async function texture(a: Assets, ref: string | undefined): Promise<Tex | null> {
  if (!ref) return null
  const { ns, path } = loc(ref)
  const buf = await a.read(ns, `textures/${path}.png`)
  if (!buf) return null
  const size = pngSize(buf) ?? { w: 16, h: 16 }
  return { data: buf.toString('base64'), w: size.w, h: size.h }
}

class Svg {
  private defs: string[] = []
  private ids = new Map<string, string>()

  image(t: Tex): string {
    const key = t.data
    let id = this.ids.get(key)
    if (!id) {
      id = `i${this.ids.size}`
      this.ids.set(key, id)
      // a frame is square: height in frames of 16 units
      this.defs.push(`<image id="${id}" width="16" height="${(16 * t.h) / Math.max(1, t.w)}" preserveAspectRatio="none" image-rendering="optimizeSpeed" style="image-rendering:pixelated" href="data:image/png;base64,${t.data}"/>`)
    }
    return id
  }

  /** Multiplies colours: tint (0xRRGGBB, -1 none) × brightness. */
  filter(tint: number, shade: number): string {
    if (tint < 0 && shade === 1) return ''
    const key = `f${tint}_${shade}`
    if (!this.ids.has(key)) {
      const [r, g, b] = tint < 0 ? [1, 1, 1] : [((tint >> 16) & 255) / 255, ((tint >> 8) & 255) / 255, (tint & 255) / 255]
      const f = (x: number) => (x * shade).toFixed(3)
      this.ids.set(key, key)
      this.defs.push(`<filter id="${key}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${f(r)} 0 0 0 0 0 ${f(g)} 0 0 0 0 0 ${f(b)} 0 0 0 0 0 1 0"/></filter>`)
    }
    return ` filter="url(#${key})"`
  }

  build(viewBox: string, body: string): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox}" shape-rendering="crispEdges"><defs>${this.defs.join('')}</defs>${body}</svg>`
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  }
}

/** A flat item: its texture layers on top of each other, each with its tint; the first frame only. */
function flat(layers: (Tex | null)[], tints: number[]): string | null {
  const present = layers.map((t, i) => ({ t, tint: tints[i] ?? -1 })).filter((x): x is { t: Tex; tint: number } => !!x.t)
  if (!present.length) return null
  if (present.length === 1 && present[0].tint < 0 && present[0].t.w === present[0].t.h) return `data:image/png;base64,${present[0].t.data}`
  const s = new Svg()
  const body = present.map(({ t, tint }) => `<use href="#${s.image(t)}"${s.filter(tint, 1)}/>`).join('')
  return s.build('0 0 16 16', body)
}

// The inventory cube: side 48 in a 100×100 box (30° isometric), lit like the game's GUI items.
const ISO_X = 41.569 / 16
const ISO_Y = 24 / 16

/** One face: a 16×16 texture (only the part `fromV`…16 of its first frame) mapped by an affine matrix. */
function face(s: Svg, t: Tex, matrix: number[], tint: number, shade: number, fromV = 0): string {
  const id = s.image(t)
  const h = 16 - fromV
  return `<g transform="matrix(${matrix.map((n) => +n.toFixed(3)).join(' ')})"><svg width="16" height="${h}" viewBox="0 ${fromV} 16 ${h}" overflow="hidden"><use href="#${id}"${s.filter(tint, shade)}/></svg></g>`
}

function cube(top: Tex | null, left: Tex | null, right: Tex | null, tints: { top: number; sides: number }, height = 1): string | null {
  if (!top && !left && !right) return null
  const s = new Svg()
  const drop = 48 * (1 - height)
  const fromV = 16 * (1 - height)
  const parts: string[] = []
  if (left) parts.push(face(s, left, [ISO_X, ISO_Y, 0, 3, 8.431, 26 + drop], tints.sides, 0.8, fromV))
  if (right) parts.push(face(s, right, [ISO_X, -ISO_Y, 0, 3, 50, 50 + drop], tints.sides, 0.6, fromV))
  if (top) parts.push(face(s, top, [ISO_X, ISO_Y, -ISO_X, ISO_Y, 50, 2 + drop], tints.top, 1))
  return s.build('0 0 100 100', parts.join(''))
}

const pick = (t: Record<string, string>, keys: string[]) => keys.map((k) => t[k]).find(Boolean)

interface ModelFace {
  texture?: string
  uv?: number[]
  tintindex?: number
}

export interface ModelElement {
  from: number[]
  to: number[]
  shade?: boolean
  faces?: Partial<Record<'up' | 'down' | 'north' | 'south' | 'east' | 'west', ModelFace>>
}

// Model space (x east, y up, z south, 0…16) → the 100×100 icon. The GUI looks from the north-west and above:
// north faces show on the left, west faces on the right, like the game's inventory.
const PX = [-ISO_X, -ISO_Y]
const PY = [0, -3]
const PZ = [ISO_X, -ISO_Y]
const P0 = [50, 98]
const proj = (x: number, y: number, z: number) => [P0[0] + x * PX[0] + y * PY[0] + z * PZ[0], P0[1] + x * PX[1] + y * PY[1] + z * PZ[1]]

/**
 * Draws a block model from its elements (stairs, fences, walls, anvils, rods…): the up, north and west face
 * of every box, farthest first, each texture rectangle mapped onto its face by an affine matrix.
 */
async function drawElements(a: Assets, elements: ModelElement[], textures: Record<string, string>, tints: number[]): Promise<string | null> {
  const s = new Svg()
  const faces: { k: number; svg: string }[] = []
  const texCache = new Map<string, Tex | null>()
  const tex = async (ref: string | undefined) => {
    if (!ref) return null
    const key = ref.startsWith('#') ? textures[ref.slice(1)] : ref
    if (!key) return null
    if (!texCache.has(key)) texCache.set(key, await texture(a, key))
    return texCache.get(key)!
  }
  for (const el of elements.slice(0, 64)) {
    if (!Array.isArray(el.from) || !Array.isArray(el.to)) continue
    const [x1, y1, z1] = el.from
    const [x2, y2, z2] = el.to
    const shadeOn = el.shade !== false
    const draw = async (dir: 'up' | 'north' | 'west', f: ModelFace | undefined) => {
      if (!f) return
      const t = await tex(f.texture)
      if (!t) return
      const tint = f.tintindex !== undefined && f.tintindex >= 0 ? (tints[f.tintindex] ?? -1) : -1
      // default UVs follow the box, as the game does
      const uv = f.uv && f.uv.length === 4 ? f.uv : dir === 'up' ? [x1, z1, x2, z2] : dir === 'north' ? [16 - x2, 16 - y2, 16 - x1, 16 - y1] : [z1, 16 - y2, z2, 16 - y1]
      const [u1, v1, u2, v2] = uv
      if (u1 === u2 || v1 === v2) return
      let m: number[]
      let c: number[]
      if (dir === 'up') {
        const kx = (x2 - x1) / (u2 - u1)
        const kz = (z2 - z1) / (v2 - v1)
        c = proj(x1 - u1 * kx, y2, z1 - v1 * kz)
        m = [kx * PX[0], kx * PX[1], kz * PZ[0], kz * PZ[1]]
      } else if (dir === 'north') {
        const kx = (x2 - x1) / (u2 - u1)
        const ky = (y2 - y1) / (v2 - v1)
        c = proj(x2 + u1 * kx, y2 + v1 * ky, z1)
        m = [-kx * PX[0], -kx * PX[1], -ky * PY[0], -ky * PY[1]]
      } else {
        const kz = (z2 - z1) / (u2 - u1)
        const ky = (y2 - y1) / (v2 - v1)
        c = proj(x1, y2 + v1 * ky, z1 - u1 * kz)
        m = [kz * PZ[0], kz * PZ[1], -ky * PY[0], -ky * PY[1]]
      }
      const shade = !shadeOn ? 1 : dir === 'up' ? 1 : dir === 'north' ? 0.8 : 0.6
      const [minU, minV] = [Math.min(u1, u2), Math.min(v1, v2)]
      const [w, h] = [Math.abs(u2 - u1), Math.abs(v2 - v1)]
      const id = s.image(t)
      const mm = [...m, c[0], c[1]].map((n) => +n.toFixed(4)).join(' ')
      // the face centre decides the drawing order (closer to the viewer = later)
      const cx = dir === 'west' ? x1 : (x1 + x2) / 2
      const cy = dir === 'up' ? y2 : (y1 + y2) / 2
      const cz = dir === 'north' ? z1 : (z1 + z2) / 2
      faces.push({
        k: -cx + cy - cz,
        svg: `<g transform="matrix(${mm})"><svg x="${minU}" y="${minV}" width="${w}" height="${h}" viewBox="${minU} ${minV} ${w} ${h}" overflow="hidden"><use href="#${id}"${s.filter(tint, shade)}/></svg></g>`
      })
    }
    await draw('north', el.faces?.north)
    await draw('west', el.faces?.west)
    await draw('up', el.faces?.up)
  }
  if (!faces.length) return null
  faces.sort((p, q) => p.k - q.k)
  return s.build('0 0 100 100', faces.map((f) => f.svg).join(''))
}

/** The chest of the inventory (an entity model in the game): two boxes and the latch from the chest texture. */
function chestElements(): ModelElement[] {
  const q = (u1: number, v1: number, u2: number, v2: number) => [u1 / 4, v1 / 4, u2 / 4, v2 / 4]
  return [
    { from: [1, 0, 1], to: [15, 10, 15], faces: { up: { texture: '#c', uv: q(28, 19, 42, 33) }, north: { texture: '#c', uv: q(42, 33, 56, 43) }, west: { texture: '#c', uv: q(28, 33, 42, 43) } } },
    { from: [1, 9, 1], to: [15, 14, 15], faces: { up: { texture: '#c', uv: q(28, 0, 42, 14) }, north: { texture: '#c', uv: q(42, 14, 56, 19) }, west: { texture: '#c', uv: q(28, 14, 42, 19) } } },
    { from: [7, 7, 0], to: [9, 11, 1], faces: { up: { texture: '#c', uv: q(1, 0, 3, 1) }, north: { texture: '#c', uv: q(1, 1, 3, 5) }, west: { texture: '#c', uv: q(0, 1, 1, 5) } } }
  ]
}

/** How tall the inventory block is (slabs are half, carpets and plates thin). */
function heightOf(chain: string[]): number {
  if (chain.some((c) => /^minecraft:block\/(slab|slab_top)$/.test(c))) return 0.5
  if (chain.some((c) => /^minecraft:block\/(carpet|pressure_plate_up|thin_block)$/.test(c))) return 1 / 16
  if (chain.some((c) => /^minecraft:block\/snow_height\d+$/.test(c))) return 2 / 16
  return 1
}

// ---------------------------------------------------------------- the cache and the API

export class ItemIcons {
  private vanillaJobs = new Map<string, Promise<string>>()
  private modIndex = new Map<string, { key: string; byNs: Map<string, string[]> }>()
  private cache = new Map<string, string | null>()

  constructor(private readonly cacheDir: string) {}

  /** Extracts item definitions, models and item/block textures of `version` into the cache (once). */
  private vanilla(version: string): Promise<string> {
    const safe = version.replace(/[^\w.-]/g, '_')
    const dir = join(this.cacheDir, safe)
    let job = this.vanillaJobs.get(safe)
    if (!job) {
      job = (async () => {
        if (existsSync(join(dir, CACHE_MARK))) return dir
        const manifest = await getJson<{ latest: { release: string }; versions: { id: string; url: string }[] }>(MANIFEST)
        // an unknown version string (custom builds, not detected yet): the latest release looks right for most items
        const v = manifest.versions.find((x) => x.id === version) ?? manifest.versions.find((x) => x.id === manifest.latest.release)
        if (!v) throw new Error(`unknown Minecraft version ${version}`)
        const meta = await getJson<{ downloads: { client: { url: string; sha1: string } } }>(v.url)
        await rm(dir, { recursive: true, force: true }) // an older cache layout
        await mkdir(dir, { recursive: true })
        const jar = join(dir, 'client.jar.download')
        await downloadFile(meta.downloads.client.url, jar, { hash: { algorithm: 'sha1', expected: meta.downloads.client.sha1 } })
        const zip = await openZip(jar)
        try {
          for (const name of zip.entries.keys()) {
            const m = /^assets\/minecraft\/((?:textures\/(?:item|block|entity\/chest)\/[a-z0-9_/]+\.png)|(?:models\/(?:item|block)\/[a-z0-9_/]+\.json)|(?:items\/[a-z0-9_/]+\.json))$/.exec(name)
            if (!m) continue
            const buf = await zip.read(name, MAX_ASSET)
            if (!buf) continue
            const dest = join(dir, m[1])
            await mkdir(dirname(dest), { recursive: true })
            await writeFile(dest, buf)
          }
        } finally {
          zip.close()
        }
        await rm(jar, { force: true })
        await writeFile(join(dir, CACHE_MARK), new Date().toISOString())
        return dir
      })()
      job.catch(() => this.vanillaJobs.delete(safe))
      this.vanillaJobs.set(safe, job)
    }
    return job
  }

  /** Which mod jars carry assets for which namespace (rebuilt when the mods folder changes). */
  private async mods(serverDir: string): Promise<Map<string, string[]>> {
    const modsDir = join(serverDir, 'mods')
    if (!existsSync(modsDir)) return new Map()
    const jars = (await readdir(modsDir)).filter((f) => /\.jar$/i.test(f)).sort()
    const key = (await Promise.all(jars.map(async (j) => `${j}:${(await stat(join(modsDir, j))).mtimeMs}`))).join('|')
    const c = this.modIndex.get(serverDir)
    if (c && c.key === key) return c.byNs
    const byNs = new Map<string, string[]>()
    for (const j of jars) {
      try {
        const z = await openZip(join(modsDir, j))
        try {
          const nss = new Set<string>()
          for (const name of z.entries.keys()) {
            const m = /^assets\/([a-z0-9_.-]+)\/(?:textures|models|items)\//.exec(name)
            if (m && m[1] !== 'minecraft') nss.add(m[1])
          }
          for (const ns of nss) byNs.set(ns, [...(byNs.get(ns) ?? []), join(modsDir, j)])
        } finally {
          z.close()
        }
      } catch {
        /* unreadable jar */
      }
    }
    this.modIndex.set(serverDir, { key, byNs })
    return byNs
  }

  /** One icon: model first, then the old guess by file name. */
  private async icon(a: Assets, ns: string, name: string): Promise<string | null> {
    const def = await itemDefinition(a, ns, name)
    const model = await resolveModel(a, def.model)
    const tints = def.tints.length ? def.tints : ns === 'minecraft' ? legacyTints(name) : []
    if (model.kind === 'generated') {
      const layers: (Tex | null)[] = []
      for (let i = 0; i < 8 && model.textures[`layer${i}`]; i++) layers.push(await texture(a, model.textures[`layer${i}`]))
      const r = flat(layers, tints)
      if (r) return r
    }
    if (def.special?.type === 'chest' || (ns === 'minecraft' && /^(chest|trapped_chest|ender_chest)$/.test(name) && !model.elements.length)) {
      const tex = def.special?.texture ? loc(def.special.texture).path : name === 'trapped_chest' ? 'trapped' : name === 'ender_chest' ? 'ender' : 'normal'
      const r = await drawElements(a, chestElements(), { c: `minecraft:entity/chest/${tex}` }, [])
      if (r) return r
    }
    if (model.kind === 'block' && model.elements.length) {
      const r = await drawElements(a, model.elements, model.textures, tints)
      if (r) return r
    }
    if (model.kind === 'block') {
      const t = model.textures
      const top = await texture(a, pick(t, ['up', 'top', 'end', 'all', 'texture', 'wool', 'plant', 'cross', 'side', 'particle']))
      const left = await texture(a, pick(t, ['front', 'north', 'south', 'side', 'all', 'texture', 'wool', 'end', 'particle']))
      const right = await texture(a, pick(t, ['east', 'west', 'side', 'all', 'texture', 'wool', 'end', 'particle']))
      // grass-like blocks tint only their top; leaves and the like the whole block
      const tint = tints[0] ?? -1
      const topOnly = 'overlay' in t || /grass_block/.test(name)
      const r = cube(top, left, right, { top: tint, sides: topOnly ? -1 : tint }, heightOf(model.chain))
      if (r) return r
    }
    for (const cand of textureCandidates(name)) {
      const t = await texture(a, `${ns}:${cand.replace(/\.png$/, '')}`)
      if (t) return flat([t], [])
    }
    return null
  }

  /** data: URLs for the given item ids (null = no texture found; the UI shows a placeholder). */
  async icons(serverDir: string, version: string, ids: string[]): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {}
    const wanted = [...new Set(ids)].filter((id) => ID_RE.test(id)).slice(0, 300)
    const todo = wanted.filter((id) => {
      const key = `${version}|${serverDir}|${id}`
      if (!this.cache.has(key)) return true
      out[id] = this.cache.get(key)!
      return false
    })
    if (!todo.length) return out
    const vanillaDir = await this.vanilla(version || 'latest').catch(() => null)
    const assets = new Assets(vanillaDir, await this.mods(serverDir).catch(() => new Map()))
    try {
      for (const id of todo) {
        const [, ns, name] = ID_RE.exec(id)!
        const url = await this.icon(assets, ns, name).catch(() => null)
        // a failed download is retried on the next request instead of caching "no icon"
        if (vanillaDir || ns !== 'minecraft') this.cache.set(`${version}|${serverDir}|${id}`, url)
        out[id] = url
      }
    } finally {
      await assets.close()
    }
    return out
  }
}
