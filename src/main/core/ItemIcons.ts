// Item icons for the inventory view. Vanilla textures come from the official client jar of the server's
// Minecraft version (downloaded once from Mojang, like a launcher does, then cached — nothing is bundled);
// modded items use the textures inside the server's own mod jars.
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { downloadFile, getJson } from './http'
import { openZip } from './zip'

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const ID_RE = /^([a-z0-9_.-]+):([a-z0-9_./-]+)$/

/** Texture file names to try for an item id (items, then blocks; animated/variant items have suffixes). */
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

export class ItemIcons {
  private vanillaJobs = new Map<string, Promise<string>>()
  private modIndex = new Map<string, { key: string; byNs: Map<string, string[]> }>()
  private cache = new Map<string, string | null>()

  constructor(private readonly cacheDir: string) {}

  /** Extracts item/block textures of `version` into the cache (once). Returns the folder. */
  private vanilla(version: string): Promise<string> {
    const safe = version.replace(/[^\w.-]/g, '_')
    const dir = join(this.cacheDir, safe)
    let job = this.vanillaJobs.get(safe)
    if (!job) {
      job = (async () => {
        if (existsSync(join(dir, '.done'))) return dir
        const manifest = await getJson<{ versions: { id: string; url: string }[] }>(MANIFEST)
        const v = manifest.versions.find((x) => x.id === version)
        if (!v) throw new Error(`unknown Minecraft version ${version}`)
        const meta = await getJson<{ downloads: { client: { url: string; sha1: string } } }>(v.url)
        await mkdir(dir, { recursive: true })
        const jar = join(dir, 'client.jar.download')
        await downloadFile(meta.downloads.client.url, jar, { hash: { algorithm: 'sha1', expected: meta.downloads.client.sha1 } })
        const zip = await openZip(jar)
        try {
          for (const name of zip.entries.keys()) {
            const m = /^assets\/minecraft\/textures\/(item|block)\/([a-z0-9_]+\.png)$/.exec(name)
            if (!m) continue
            const buf = await zip.read(name, 64 * 1024)
            if (!buf) continue
            await mkdir(join(dir, m[1]), { recursive: true })
            await writeFile(join(dir, m[1], m[2]), buf)
          }
        } finally {
          zip.close()
        }
        await rm(jar, { force: true })
        await writeFile(join(dir, '.done'), new Date().toISOString())
        return dir
      })()
      job.catch(() => this.vanillaJobs.delete(safe))
      this.vanillaJobs.set(safe, job)
    }
    return job
  }

  /** Which mod jars carry textures for which namespace (rebuilt when the mods folder changes). */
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
            const m = /^assets\/([a-z0-9_.-]+)\/textures\/(?:item|block)\//.exec(name)
            if (m) nss.add(m[1])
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

  private async fromMods(serverDir: string, ns: string, name: string): Promise<Buffer | null> {
    for (const jar of (await this.mods(serverDir)).get(ns) ?? []) {
      const z = await openZip(jar)
      try {
        for (const cand of textureCandidates(name)) {
          const buf = await z.read(`assets/${ns}/textures/${cand}`, 64 * 1024)
          if (buf) return buf
        }
      } finally {
        z.close()
      }
    }
    return null
  }

  /** data: URLs for the given item ids (null = no texture found; the UI shows a placeholder). */
  async icons(serverDir: string, version: string, ids: string[]): Promise<Record<string, string | null>> {
    const out: Record<string, string | null> = {}
    const wanted = [...new Set(ids)].filter((id) => ID_RE.test(id)).slice(0, 300)
    let vanillaDir: string | null = null
    for (const id of wanted) {
      const key = `${version}|${serverDir}|${id}`
      if (this.cache.has(key)) {
        out[id] = this.cache.get(key)!
        continue
      }
      const [, ns, name] = ID_RE.exec(id)!
      let buf: Buffer | null = null
      if (ns === 'minecraft') {
        if (!vanillaDir) vanillaDir = await this.vanilla(version).catch(() => '')
        if (vanillaDir) {
          for (const cand of textureCandidates(name)) {
            const f = join(vanillaDir, cand)
            if (existsSync(f)) {
              buf = await readFile(f)
              break
            }
          }
        }
      } else {
        buf = await this.fromMods(serverDir, ns, name).catch(() => null)
      }
      const url = buf ? `data:image/png;base64,${buf.toString('base64')}` : null
      this.cache.set(key, url)
      out[id] = url
    }
    return out
  }
}
