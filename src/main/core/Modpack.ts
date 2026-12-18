// Modrinth modpacks (.mrpack): read the index, install the right core, download the server-side files
// (hash-checked, only from the hosts the format allows) and apply overrides/ + server-overrides/.
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { PACK_PAGE, type CatalogType, type ModpackInfo, type ModpackPage, type ModpackQuery, type ModpackVersion, type PackCategory } from '@shared/types'
import { openZip } from './zip'
import { extractZipSafe, isSafeEntryName } from './safeZip'
import { downloadFile, getJson } from './http'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'
/** The .mrpack format only allows downloads from these hosts. */
const ALLOWED_HOSTS = ['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com']

export interface MrpackFile {
  path: string
  hashes: { sha1?: string; sha512?: string }
  env?: { client?: string; server?: string }
  downloads: string[]
  fileSize?: number
}

export interface MrpackIndex {
  formatVersion: number
  game: string
  versionId: string
  name: string
  summary?: string
  files: MrpackFile[]
  dependencies: Record<string, string>
}

export async function readMrpackIndex(path: string): Promise<MrpackIndex> {
  const zip = await openZip(path)
  try {
    const raw = await zip.read('modrinth.index.json', 16 * 1024 * 1024)
    if (!raw) throw new Error(t("Это не сборка Modrinth (.mrpack): нет modrinth.index.json"))
    const index = JSON.parse(raw.toString('utf8').replace(/^﻿/, '')) as MrpackIndex
    if (index.game !== 'minecraft' || !Array.isArray(index.files) || !index.dependencies?.minecraft) throw new Error(t("Файл сборки повреждён"))
    return index
  } finally {
    zip.close()
  }
}

/** Core type and versions the pack asks for. */
export function packTarget(index: MrpackIndex): { type: CatalogType; mcVersion: string; loaderVersion?: string } {
  const d = index.dependencies
  if (d['fabric-loader']) return { type: 'fabric', mcVersion: d.minecraft, loaderVersion: d['fabric-loader'] }
  if (d.neoforge) return { type: 'neoforge', mcVersion: d.minecraft, loaderVersion: d.neoforge }
  if (d.forge) return { type: 'forge', mcVersion: d.minecraft, loaderVersion: d.forge }
  if (d['quilt-loader']) throw new Error(t("Сборки на Quilt пока не поддерживаются — выберите версию сборки для Fabric"))
  return { type: 'vanilla', mcVersion: d.minecraft }
}

const forServer = (f: MrpackFile) => (f.env?.server ?? 'required') !== 'unsupported'
const forClient = (f: MrpackFile) => (f.env?.client ?? 'required') !== 'unsupported'

export async function inspectMrpack(path: string): Promise<ModpackInfo> {
  const index = await readMrpackIndex(path)
  const target = packTarget(index)
  const server = index.files.filter(forServer)
  return {
    name: index.name,
    version: index.versionId,
    summary: index.summary,
    type: target.type,
    mcVersion: target.mcVersion,
    loaderVersion: target.loaderVersion,
    files: index.files.length,
    serverFiles: server.length,
    clientOnly: index.files.length - server.length,
    sizeBytes: server.reduce((a, f) => a + (f.fileSize ?? 0), 0)
  }
}

function checkFile(f: MrpackFile, root: string): { target: string; url: string } {
  const rel = f.path.replace(/\\/g, '/')
  if (!isSafeEntryName(rel)) throw new Error(t("Небезопасный путь в сборке: {0}", f.path))
  const target = resolve(root, rel)
  if (!target.startsWith(root + sep)) throw new Error(t("Небезопасный путь в сборке: {0}", f.path))
  const url = f.downloads.find((u) => {
    try {
      const h = new URL(u)
      return h.protocol === 'https:' && ALLOWED_HOSTS.includes(h.hostname)
    } catch {
      return false
    }
  })
  if (!url) throw new Error(t("Файл {0} скачивается с неразрешённого адреса: {1}", rel, f.downloads[0] ?? '—'))
  if (!f.hashes.sha512 && !f.hashes.sha1) throw new Error(t("У файла {0} нет контрольной суммы", rel))
  return { target, url }
}

/**
 * Downloads the files of one side and applies overrides (+ server-overrides or client-overrides).
 * Returns the number of files written.
 */
export async function installMrpack(path: string, dir: string, onProgress: (phase: string, p?: number) => void, side: 'server' | 'client' = 'server'): Promise<number> {
  const index = await readMrpackIndex(path)
  const root = resolve(dir)
  const files = index.files.filter(side === 'server' ? forServer : forClient)
  const plan = files.map((f) => ({ f, ...checkFile(f, root) })) // validate everything before the first download
  let done = 0
  const queue = [...plan]
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      await mkdir(dirname(item.target), { recursive: true })
      const hash = item.f.hashes.sha512 ? ({ algorithm: 'sha512', expected: item.f.hashes.sha512 } as const) : ({ algorithm: 'sha1', expected: item.f.hashes.sha1! } as const)
      await downloadFile(item.url, item.target, { hash })
      done++
      onProgress(t("Моды сборки: {0} из {1}", done, plan.length), plan.length ? done / plan.length : 1)
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, plan.length) }, worker))
  onProgress(t("Настройки сборки (overrides)…"))
  let written = await extractZipSafe(path, root, (n) => (n.startsWith('overrides/') ? n.slice('overrides/'.length) : null))
  const extra = `${side}-overrides/`
  written += await extractZipSafe(path, root, (n) => (n.startsWith(extra) ? n.slice(extra.length) : null))
  return done + written
}

// ---------------------------------------------------------------- Modrinth catalog

/** Modrinth has tags for most themes; the rest are found by words in the description. */
const MR_CATEGORY: Record<PackCategory, { tag?: string; words?: string }> = {
  horror: { words: 'horror' },
  adventure: { tag: 'adventure' },
  tech: { tag: 'technology' },
  magic: { tag: 'magic' },
  hardcore: { tag: 'challenging' },
  skyblock: { words: 'skyblock' },
  light: { tag: 'lightweight' },
  vanilla: { words: 'vanilla+' }
}

export async function searchModpacks(q: ModpackQuery): Promise<ModpackPage> {
  const cat = q.category ? MR_CATEGORY[q.category] : undefined
  const query = [q.query?.trim(), cat?.words].filter(Boolean).join(' ')
  const facets: string[][] = [['project_type:modpack'], q.loader ? [`categories:${q.loader}`] : ['categories:fabric', 'categories:forge', 'categories:neoforge']]
  if (cat?.tag) facets.push([`categories:${cat.tag}`])
  if (q.gameVersion) facets.push([`versions:${q.gameVersion}`])
  const index = q.sort === 'newest' ? 'newest' : q.sort === 'updated' ? 'updated' : query ? 'relevance' : 'downloads'
  const res = await getJson<{ total_hits: number; hits: { project_id: string; slug: string; title: string; description: string; downloads: number; icon_url?: string; versions: string[]; categories: string[] }[] }>(
    `${MODRINTH}/search?limit=${PACK_PAGE}&offset=${Math.max(0, q.offset ?? 0)}&index=${index}&query=${encodeURIComponent(query)}&facets=${encodeURIComponent(JSON.stringify(facets))}`
  )
  return {
    total: res.total_hits,
    hits: res.hits.map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      downloads: h.downloads,
      iconUrl: h.icon_url || undefined,
      gameVersions: h.versions.slice(-3).reverse(),
      loaders: h.categories.filter((c) => ['fabric', 'forge', 'neoforge', 'quilt'].includes(c))
    }))
  }
}

const SERVER_LOADERS = ['fabric', 'forge', 'neoforge']

interface MrVersion {
  id: string
  name: string
  version_number: string
  version_type: ModpackVersion['type']
  game_versions: string[]
  loaders: string[]
  date_published: string
  files: { url: string; filename: string; primary: boolean; hashes: { sha512: string } }[]
}

const mrpackFile = (v: MrVersion) => v.files.find((f) => f.primary && f.filename.endsWith('.mrpack')) ?? v.files.find((f) => f.filename.endsWith('.mrpack'))

/** Versions of a modpack that can run as a server (Fabric/Forge/NeoForge, with an .mrpack), newest first. */
async function serverVersions(projectId: string): Promise<MrVersion[]> {
  const all = await getJson<MrVersion[]>(`${MODRINTH}/project/${encodeURIComponent(projectId)}/version`)
  return all.filter((v) => v.loaders.some((l) => SERVER_LOADERS.includes(l)) && mrpackFile(v))
}

export async function modpackVersions(projectId: string): Promise<ModpackVersion[]> {
  return (await serverVersions(projectId)).map((v) => ({
    id: v.id,
    name: v.name,
    versionNumber: v.version_number,
    gameVersions: v.game_versions,
    loaders: v.loaders.filter((l) => SERVER_LOADERS.includes(l)),
    type: v.version_type,
    published: v.date_published
  }))
}

/** Downloads a modpack's .mrpack into a temp folder: `versionId`, or the newest release (newest version if none). */
export async function downloadModpack(projectId: string, onProgress: (phase: string, p?: number) => void, versionId?: string): Promise<string> {
  const usable = await serverVersions(projectId)
  const v = versionId ? usable.find((x) => x.id === versionId) : (usable.find((x) => x.version_type === 'release') ?? usable[0])
  if (!v) throw new Error(versionId ? t("Эта версия сборки не подходит для сервера или удалена с Modrinth") : t("У этой сборки нет версии для Fabric/Forge/NeoForge"))
  const file = mrpackFile(v)!
  const dir = await mkdtemp(join(tmpdir(), 'blockpilot-pack-'))
  const out = join(dir, file.filename.replace(/[^\w.+-]/g, '_'))
  await downloadFile(file.url, out, { hash: { algorithm: 'sha512', expected: file.hashes.sha512 }, onProgress: (r, total) => onProgress(t("Загрузка сборки"), total ? r / total : undefined) })
  return out
}
