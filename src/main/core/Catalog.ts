// Mod & plugin catalog: Modrinth (mods and plugins), Hangar (PaperMC plugins), SpigotMC (via Spiget).
// Search with categories/sort/paging, curated collections filtered to what fits the server, install with checks.
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogCollection, CatalogHit, CatalogPage, CatalogQuery, CatalogSource, ServerType } from '@shared/types'
import { isModdedServer, isPluginServer } from '@shared/minecraft'
import { downloadFile, getJson } from './http'
import { parsePluginYml, type ModManager, type ModServerRef } from './ModManager'
import { openZip } from './zip'
import { installCurseForge, searchCurseForge } from './CurseForge'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'
const HANGAR = 'https://hangar.papermc.io/api/v1'
const SPIGET = 'https://api.spiget.org/v2'
const PAGE = 30

export function catalogSources(type: ServerType, curseforge = false): CatalogSource[] {
  const cf: CatalogSource[] = curseforge ? ['curseforge'] : []
  if (isModdedServer(type)) return ['modrinth', ...cf]
  if (type === 'paper' || type === 'purpur') return ['modrinth', ...cf, 'hangar', 'spigot']
  if (isPluginServer(type)) return ['modrinth', ...cf, 'spigot']
  return []
}

function modrinthLoaders(type: ServerType): string[] {
  switch (type) {
    case 'fabric':
      return ['fabric']
    case 'quilt':
      return ['quilt', 'fabric']
    case 'forge':
      return ['forge']
    case 'neoforge':
      return ['neoforge']
    case 'purpur':
      return ['purpur', 'paper', 'spigot', 'bukkit']
    case 'paper':
      return ['paper', 'spigot', 'bukkit']
    default:
      return ['spigot', 'bukkit']
  }
}

/** Category ids per source (labels are translated in the UI). */
export const CATEGORIES: Record<CatalogSource, string[]> = {
  modrinth: ['optimization', 'adventure', 'magic', 'technology', 'worldgen', 'mobs', 'equipment', 'food', 'decoration', 'storage', 'transportation', 'game-mechanics', 'economy', 'management', 'social', 'utility', 'library'],
  curseforge: [], // loaded from the CurseForge API
  hangar: ['admin_tools', 'gameplay', 'protection', 'world_management', 'economy', 'chat', 'games', 'role_playing', 'misc'],
  spigot: []
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

// ---------------------------------------------------------------- search

async function searchModrinth(type: ServerType, version: string, q: CatalogQuery): Promise<CatalogPage> {
  const plugin = isPluginServer(type)
  const loaders = modrinthLoaders(type)
  const facets: string[][] = [[`project_type:${plugin ? 'plugin' : 'mod'}`], loaders.map((l) => `categories:${l}`), [`versions:${version}`]]
  if (!plugin) facets.push(['server_side:required', 'server_side:optional'])
  if (q.category) facets.push([`categories:${q.category}`])
  const index = q.sort === 'relevance' ? (q.query ? 'relevance' : 'downloads') : q.sort === 'newest' ? 'newest' : q.sort === 'updated' ? 'updated' : 'downloads'
  const res = await getJson<{ total_hits: number; hits: { project_id: string; slug: string; title: string; description: string; author: string; downloads: number; icon_url?: string; categories: string[] }[] }>(
    `${MODRINTH}/search?limit=${PAGE}&offset=${q.offset}&index=${index}&query=${encodeURIComponent(q.query)}&facets=${encodeURIComponent(JSON.stringify(facets))}`
  )
  return {
    total: res.total_hits,
    offset: q.offset,
    hits: res.hits.map((h) => ({
      source: 'modrinth',
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      downloads: h.downloads,
      iconUrl: h.icon_url || undefined,
      categories: h.categories.filter((c) => !loaders.includes(c) && !['fabric', 'forge', 'neoforge', 'quilt', 'bukkit', 'spigot', 'paper', 'purpur', 'folia', 'velocity', 'bungeecord', 'waterfall'].includes(c)),
      url: `https://modrinth.com/project/${h.slug}`,
      installable: true,
      compatible: true
    }))
  }
}

interface HangarProject {
  name: string
  namespace: { owner: string; slug: string }
  stats: { downloads: number }
  description: string
  avatarUrl?: string
  category: string
}

async function searchHangar(version: string, q: CatalogQuery): Promise<CatalogPage> {
  const sort = q.sort === 'newest' ? '-newest' : q.sort === 'updated' ? '-updated' : '-downloads'
  const params = new URLSearchParams({ limit: String(PAGE), offset: String(q.offset), sort, platform: 'PAPER', version })
  if (q.query) params.set('q', q.query)
  if (q.category) params.set('category', q.category)
  const res = await getJson<{ pagination: { count: number }; result: HangarProject[] }>(`${HANGAR}/projects?${params}`)
  return {
    total: res.pagination.count,
    offset: q.offset,
    hits: res.result.map((p) => ({
      source: 'hangar',
      id: p.namespace.slug,
      slug: p.namespace.slug,
      title: p.name,
      description: p.description,
      author: p.namespace.owner,
      downloads: p.stats.downloads,
      iconUrl: p.avatarUrl,
      categories: [p.category],
      url: `https://hangar.papermc.io/${p.namespace.owner}/${p.namespace.slug}`,
      installable: true,
      compatible: true
    }))
  }
}

interface SpigetResource {
  id: number
  name: string
  tag: string
  downloads?: number
  icon?: { data?: string }
  testedVersions?: string[]
  premium?: boolean
  external?: boolean
  file?: { type?: string }
  author?: { id: number }
}

/** "1.21.1" → "1.21": Spigot lists tested versions without the patch number. */
export function spigotCompatible(tested: string[] | undefined, version: string): boolean | undefined {
  if (!tested || !tested.length) return undefined
  const major = version.split('.').slice(0, 2).join('.')
  return tested.some((v) => v === version || v === major)
}

async function searchSpigot(version: string, q: CatalogQuery): Promise<CatalogPage> {
  const sort = q.sort === 'newest' ? '-releaseDate' : q.sort === 'updated' ? '-updateDate' : '-downloads'
  const page = Math.floor(q.offset / PAGE) + 1
  const fields = 'id,name,tag,downloads,icon,testedVersions,premium,external,file,author'
  const url = q.query
    ? `${SPIGET}/search/resources/${encodeURIComponent(q.query)}?field=name&size=${PAGE}&page=${page}&sort=${sort}&fields=${fields}`
    : `${SPIGET}/resources/free?size=${PAGE}&page=${page}&sort=${sort}&fields=${fields}`
  const list = await getJson<SpigetResource[]>(url).catch((e: Error) => {
    if (/404/.test(e.message)) return [] as SpigetResource[] // Spiget answers 404 for "no results"
    throw e
  })
  return {
    // Spiget does not return a total: offer "more" while pages are full
    total: q.offset + list.length + (list.length === PAGE ? PAGE : 0),
    offset: q.offset,
    hits: list.map((r) => {
      const installable = !r.premium && !r.external && (r.file?.type ?? '.jar') === '.jar'
      return {
        source: 'spigot',
        id: String(r.id),
        slug: String(r.id),
        title: r.name,
        description: r.tag,
        author: '',
        downloads: r.downloads ?? 0,
        iconUrl: r.icon?.data ? `data:image/png;base64,${r.icon.data}` : undefined,
        categories: [],
        url: `https://www.spigotmc.org/resources/${r.id}/`,
        installable,
        note: r.premium ? t("Платный плагин — только на сайте") : r.external ? t("Скачивается со стороннего сайта") : undefined,
        compatible: spigotCompatible(r.testedVersions, version)
      }
    })
  }
}

export async function searchCatalog(ref: ModServerRef, q: CatalogQuery, curseforgeKey?: string): Promise<CatalogPage> {
  if (!catalogSources(ref.type, !!curseforgeKey).includes(q.source)) throw new Error(t("Этот источник не подходит для сервера {0}", ref.type))
  const query = { ...q, query: q.query.trim().slice(0, 100), offset: Math.max(0, Math.floor(q.offset || 0)) }
  if (q.source === 'curseforge') return searchCurseForge(curseforgeKey!, ref.type, ref.version, query)
  if (q.source === 'hangar') return searchHangar(ref.version, query)
  if (q.source === 'spigot') return searchSpigot(ref.version, query)
  return searchModrinth(ref.type, ref.version, query)
}

// ---------------------------------------------------------------- curated collections

interface CollectionDef {
  id: string
  title: string
  slugs: string[]
}

/** Hand-picked Modrinth projects; only those with a build for the server's loader and version are shown. */
export const collections = (): { mods: CollectionDef[]; plugins: CollectionDef[] } => ({
  mods: [
    { id: 'must', title: t("Без этого никуда"), slugs: ['simple-voice-chat', 'spark', 'chunky', 'universal-graves', 'appleskin', 'jade', 'luckperms'] },
    { id: 'perf', title: t("Оптимизация — больше TPS"), slugs: ['lithium', 'ferrite-core', 'modernfix', 'c2me-fabric', 'krypton', 'noisium'] },
    { id: 'adventure', title: t("Данжи и боссы"), slugs: ['bosses-of-mass-destruction', 'yungs-better-dungeons', 'dungeons-and-taverns', 'when-dungeons-arise', 'artifacts', 'friends-and-foes'] },
    { id: 'rpg', title: t("Магия и RPG"), slugs: ['wizards', 'paladins-and-priests', 'archers', 'rogues-and-warriors', 'skills', 'simply-swords'] },
    { id: 'cozy', title: t("Уют, еда и мебель"), slugs: ['farmers-delight-refabricated', 'farmers-delight', 'lets-do-vinery', 'handcrafted', 'supplementaries', 'macaws-furniture'] },
    { id: 'tech', title: t("Техника и механизмы"), slugs: ['create', 'ae2'] },
    { id: 'world', title: t("Новые биомы и горы"), slugs: ['terralith', 'tectonic', 'regions-unexplored', 'biomes-o-plenty'] },
    { id: 'friends', title: t("Друзья с телефона и консоли"), slugs: ['geyser', 'floodgate'] },
    { id: 'maps', title: t("Карта мира в браузере"), slugs: ['bluemap', 'squaremap', 'dynmap'] }
  ],
  plugins: [
    { id: 'base', title: t("Основа сервера"), slugs: ['luckperms', 'essentialsx', 'worldedit', 'worldguard', 'coreprotect', 'multiverse-core'] },
    { id: 'friends', title: t("Друзья с телефона и консоли"), slugs: ['geyser', 'floodgate', 'viaversion'] },
    { id: 'perf', title: t("Производительность"), slugs: ['spark', 'chunky'] },
    { id: 'fun', title: t("Удобство для игроков"), slugs: ['simple-voice-chat', 'chestsort', 'tab-was-taken', 'discordsrv'] },
    { id: 'maps', title: t("Карта мира в браузере"), slugs: ['bluemap', 'squaremap', 'dynmap'] }
  ]
})

interface ModrinthProject {
  id: string
  slug: string
  title: string
  description: string
  downloads: number
  icon_url?: string
  categories: string[]
  loaders: string[]
  game_versions: string[]
  server_side: string
}

export async function featuredCollections(ref: ModServerRef): Promise<CatalogCollection[]> {
  const plugin = isPluginServer(ref.type)
  const all = collections() // titles are translated at call time (the UI language can change)
  const defs = plugin ? all.plugins : all.mods
  const slugs = [...new Set(defs.flatMap((d) => d.slugs))]
  const projects = await getJson<ModrinthProject[]>(`${MODRINTH}/projects?ids=${encodeURIComponent(JSON.stringify(slugs))}`)
  const loaders = modrinthLoaders(ref.type)
  const bySlug = new Map(projects.map((p) => [p.slug, p]))
  const fits = (p: ModrinthProject) => p.game_versions.includes(ref.version) && p.loaders.some((l) => loaders.includes(l)) && p.server_side !== 'unsupported'
  return defs
    .map((d) => ({
      id: d.id,
      title: d.title,
      hits: d.slugs
        .map((s) => bySlug.get(s))
        .filter((p): p is ModrinthProject => !!p && fits(p))
        .map(
          (p): CatalogHit => ({
            source: 'modrinth',
            id: p.id,
            slug: p.slug,
            title: p.title,
            description: p.description,
            author: '',
            downloads: p.downloads,
            iconUrl: p.icon_url || undefined,
            categories: p.categories,
            url: `https://modrinth.com/project/${p.slug}`,
            installable: true,
            compatible: true
          })
        )
    }))
    .filter((c) => c.hits.length > 0)
}

// ---------------------------------------------------------------- install

interface HangarVersion {
  name: string
  channel?: { name: string }
  downloads: Record<string, { fileInfo?: { name: string; sha256Hash: string }; externalUrl: string | null; downloadUrl: string | null }>
  pluginDependencies?: Record<string, { name: string; required: boolean; externalUrl: string | null }[]>
}

async function installHangar(ref: ModServerRef, slug: string, seen = new Set<string>()): Promise<string[]> {
  if (seen.has(slug.toLowerCase())) return []
  seen.add(slug.toLowerCase())
  const res = await getJson<{ result: HangarVersion[] }>(`${HANGAR}/projects/${encodeURIComponent(slug)}/versions?limit=20&platform=PAPER&platformVersion=${encodeURIComponent(ref.version)}`)
  const v = res.result.find((x) => (x.channel?.name ?? 'Release').toLowerCase() === 'release') ?? res.result[0]
  if (!v) throw new Error(t("У «{0}» нет версии для Paper {1}", slug, ref.version))
  const dl = v.downloads.PAPER
  if (!dl?.downloadUrl || !dl.fileInfo) throw new Error(t("«{0}» скачивается со стороннего сайта — откройте страницу плагина", slug))
  const dir = join(ref.dir, 'plugins')
  await mkdir(dir, { recursive: true })
  const name = dl.fileInfo.name.replace(/[^\w.+-]/g, '_')
  await downloadFile(dl.downloadUrl, join(dir, name), { hash: { algorithm: 'sha256', expected: dl.fileInfo.sha256Hash } })
  const out = [name]
  for (const dep of v.pluginDependencies?.PAPER ?? []) {
    if (!dep.required || dep.externalUrl) continue
    try {
      out.push(...(await installHangar(ref, dep.name, seen)))
    } catch {
      /* the dependency may be bundled or on another site — the mod doctor / server log will tell */
    }
  }
  return out
}

/** plugin.yml / paper-plugin.yml of a jar (multi-platform jars also carry fabric.mod.json — that is fine). */
export async function pluginYml(path: string): Promise<{ name?: string; version?: string } | null> {
  try {
    const z = await openZip(path)
    try {
      const paper = await z.read('paper-plugin.yml', 256 * 1024)
      const bukkit = paper ?? (await z.read('plugin.yml', 256 * 1024))
      if (!bukkit) return null
      const m = parsePluginYml(bukkit.toString('utf8'), paper ? 'paper' : 'bukkit')
      return { name: m.name, version: m.version }
    } finally {
      z.close()
    }
  } catch {
    return null
  }
}

async function installSpigot(ref: ModServerRef, id: string): Promise<string[]> {
  if (!/^\d+$/.test(id)) throw new Error(t("Неверный идентификатор плагина"))
  const r = await getJson<SpigetResource>(`${SPIGET}/resources/${id}?fields=id,name,premium,external,file`)
  if (r.premium) throw new Error(t("Это платный плагин — купите его на spigotmc.org"))
  if (r.external || (r.file?.type && r.file.type !== '.jar')) throw new Error(t("Этот плагин скачивается со стороннего сайта — откройте его страницу"))
  const dir = join(ref.dir, 'plugins')
  await mkdir(dir, { recursive: true })
  const base = r.name.replace(/[^\w.+-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || `spigot-${id}`
  const tmp = join(dir, `.${base}-${id}.download`)
  // Spiget does not publish checksums: download over HTTPS and make sure it really is a plugin jar
  await downloadFile(`${SPIGET}/resources/${id}/download`, tmp)
  const meta = await pluginYml(tmp)
  if (!meta || (await stat(tmp)).size < 200) {
    await rm(tmp, { force: true })
    throw new Error(t("Скачанный файл — не плагин Bukkit/Paper. Установите его вручную со страницы плагина"))
  }
  const name = `${(meta.name ?? base).replace(/[^\w.+-]+/g, '_')}-${(meta.version ?? id).replace(/[^\w.+-]+/g, '_')}.jar`
  const target = join(dir, name)
  if (existsSync(target)) await rm(target, { force: true })
  await rename(tmp, target)
  return [name]
}

export async function installFromCatalog(mods: ModManager, ref: ModServerRef, source: CatalogSource, id: string, curseforgeKey?: string): Promise<string[]> {
  if (!catalogSources(ref.type, !!curseforgeKey).includes(source)) throw new Error(t("Этот источник не подходит для сервера {0}", ref.type))
  if (source === 'curseforge') return installCurseForge(curseforgeKey!, ref.type, ref.version, ref.dir, id)
  if (source === 'hangar') return installHangar(ref, id)
  if (source === 'spigot') return installSpigot(ref, id)
  return mods.installModrinth(ref, id)
}

/** Plugin/mod names already present, to mark Hangar/Spigot results as installed. */
export function installedNames(names: string[]): Set<string> {
  return new Set(names.map(plain).filter(Boolean))
}

export function isInstalled(hit: CatalogHit, names: Set<string>): boolean {
  return names.has(plain(hit.title)) || names.has(plain(hit.slug))
}
