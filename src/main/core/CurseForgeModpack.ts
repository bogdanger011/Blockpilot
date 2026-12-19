// CurseForge modpacks: search, versions, and installing one as a server.
// A pack file is a zip with manifest.json (Minecraft + loader version, the list of project/file ids) and
// overrides/. When the author published a server pack, its mods/ and config/ are used instead of the list:
// it already leaves out the client-only mods that would crash a server. Files whose authors turned off
// third-party downloads are reported back with a link, so the owner can fetch them by hand.
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PACK_PAGE, type CatalogType, type ModpackInfo, type ModpackPage, type ModpackQuery, type ModpackVersion, type PackCategory } from '@shared/types'
import { openZip } from './zip'
import { extractZipSafe, isSafeEntryName } from './safeZip'
import { downloadFile } from './http'
import { env } from './env'
import { t } from '@shared/i18n'

let API = 'https://api.curseforge.com/v1'
/** Tests point this at a fake server. */
export function setCurseForgeModpackApi(url: string): void {
  API = url
}

const MINECRAFT = 432
const CLASS_MODPACKS = 4471
const LOADERS: Record<string, CatalogType> = { forge: 'forge', neoforge: 'neoforge', fabric: 'fabric' }

async function cf<T>(key: string, path: string, body?: unknown): Promise<T> {
  const res = await env.fetch(`${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, Accept: 'application/json', 'User-Agent': env.userAgent, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  })
  if (res.status === 401 || res.status === 403) throw new Error(t("CurseForge отклонил ключ — проверьте его в настройках"))
  if (!res.ok) throw new Error(t("CurseForge ответил HTTP {0}", res.status))
  return (await res.json()) as T
}

/** Only files from CurseForge's own CDN are downloaded. */
function cdnUrl(u: string | null | undefined): string | null {
  if (!u) return null
  try {
    const url = new URL(u)
    return url.protocol === 'https:' && /(^|\.)forgecdn\.net$/.test(url.hostname) ? url.href : null
  } catch {
    return null
  }
}

interface CfPackMod {
  id: number
  slug: string
  name: string
  summary: string
  downloadCount: number
  logo?: { thumbnailUrl?: string }
  links?: { websiteUrl?: string }
  latestFilesIndexes?: { gameVersion: string; modLoader?: number }[]
}

const LOADER_NAMES: Record<number, string> = { 1: 'forge', 4: 'fabric', 6: 'neoforge' }

/** Our themes as CurseForge's modpack category names (looked up by name: ids differ between games). */
const CF_CATEGORY: Record<PackCategory, RegExp> = {
  horror: /^horror$/i,
  adventure: /^adventure/i,
  tech: /^tech/i,
  magic: /^magic$/i,
  hardcore: /^hardcore$/i,
  skyblock: /^skyblock$/i,
  light: /^(small|light)/i,
  vanilla: /^vanilla/i
}
const CF_WORDS: Record<PackCategory, string> = { horror: 'horror', adventure: 'adventure', tech: 'tech', magic: 'magic', hardcore: 'hardcore', skyblock: 'skyblock', light: 'light', vanilla: 'vanilla' }
let cfCategories: Promise<{ id: number; name: string }[]> | undefined

async function cfCategoryId(key: string, c: PackCategory): Promise<number | undefined> {
  cfCategories ??= cf<{ data: { id: number; name: string; classId?: number }[] }>(key, `/categories?gameId=${MINECRAFT}&classId=${CLASS_MODPACKS}`).then(
    (r) => r.data,
    (e) => {
      cfCategories = undefined
      throw e
    }
  )
  return (await cfCategories).find((x) => CF_CATEGORY[c].test(x.name))?.id
}

const CF_LOADER = { forge: '1', fabric: '4', neoforge: '6' } as const
const CF_SORT = { popular: '2', newest: '11', updated: '3' } as const

export async function searchCurseForgeModpacks(key: string, q: ModpackQuery): Promise<ModpackPage> {
  const offset = Math.max(0, Math.min(q.offset ?? 0, 10_000 - PACK_PAGE))
  const params = new URLSearchParams({ gameId: String(MINECRAFT), classId: String(CLASS_MODPACKS), sortField: CF_SORT[q.sort ?? 'popular'], sortOrder: 'desc', pageSize: String(PACK_PAGE), index: String(offset) })
  // popular without words: by downloads (CurseForge's "popularity" favours brand-new packs)
  if (!q.query?.trim() && (q.sort ?? 'popular') === 'popular') params.set('sortField', '6')
  let words = q.query?.trim() ?? ''
  if (q.category) {
    const id = await cfCategoryId(key, q.category).catch(() => undefined)
    if (id) params.set('categoryId', String(id))
    else words = [words, CF_WORDS[q.category]].filter(Boolean).join(' ')
  }
  if (words) params.set('searchFilter', words)
  if (q.gameVersion) params.set('gameVersion', q.gameVersion)
  if (q.loader) params.set('modLoaderType', CF_LOADER[q.loader])
  const res = await cf<{ data: CfPackMod[]; pagination?: { totalCount?: number } }>(key, `/mods/search?${params}`)
  return {
    total: Math.min(res.pagination?.totalCount ?? res.data.length, 10_000),
    hits: res.data.map((m) => {
      const idx = m.latestFilesIndexes ?? []
      return {
        source: 'curseforge' as const,
        projectId: String(m.id),
        slug: m.slug,
        title: m.name,
        description: m.summary,
        downloads: m.downloadCount,
        iconUrl: m.logo?.thumbnailUrl,
        gameVersions: [...new Set(idx.map((i) => i.gameVersion))].slice(0, 3),
        loaders: [...new Set(idx.map((i) => LOADER_NAMES[i.modLoader ?? 0]).filter(Boolean))]
      }
    })
  }
}

interface CfFile {
  id: number
  displayName: string
  fileName: string
  releaseType: number
  fileDate: string
  downloadUrl: string | null
  gameVersions: string[]
  isServerPack?: boolean
  serverPackFileId?: number | null
  hashes?: { value: string; algo: number }[]
}

const RELEASE: Record<number, ModpackVersion['type']> = { 1: 'release', 2: 'beta', 3: 'alpha' }

/** Pack files that can run as a server (Forge/NeoForge/Fabric), newest first. */
async function packFiles(key: string, modId: string): Promise<CfFile[]> {
  if (!/^\d+$/.test(modId)) throw new Error(t("Неверный идентификатор сборки"))
  const res = await cf<{ data: CfFile[] }>(key, `/mods/${modId}/files?pageSize=50`)
  return res.data.filter((f) => !f.isServerPack && f.gameVersions.some((g) => LOADERS[g.toLowerCase()]))
}

export async function curseForgeModpackVersions(key: string, modId: string): Promise<ModpackVersion[]> {
  return (await packFiles(key, modId)).map((f) => ({
    id: String(f.id),
    name: f.displayName,
    versionNumber: f.displayName,
    gameVersions: f.gameVersions.filter((g) => /^\d/.test(g)),
    loaders: f.gameVersions.map((g) => g.toLowerCase()).filter((g) => LOADERS[g]),
    type: RELEASE[f.releaseType] ?? 'release',
    published: f.fileDate
  }))
}

export interface CfManifest {
  minecraft: { version: string; modLoaders: { id: string; primary?: boolean }[] }
  manifestType: string
  name: string
  version?: string
  files: { projectID: number; fileID: number; required?: boolean }[]
  overrides?: string
}

export async function readCfManifest(path: string): Promise<CfManifest> {
  const zip = await openZip(path)
  try {
    const raw = await zip.read('manifest.json', 16 * 1024 * 1024)
    if (!raw) throw new Error(t("Это не сборка CurseForge: нет manifest.json"))
    const m = JSON.parse(raw.toString('utf8').replace(/^﻿/, '')) as CfManifest
    if (m.manifestType !== 'minecraftModpack' || !m.minecraft?.version || !Array.isArray(m.files)) throw new Error(t("Файл сборки повреждён"))
    return m
  } finally {
    zip.close()
  }
}

/** "forge-47.2.0" / "neoforge-21.1.77" / "fabric-0.15.11" → core type and loader version. */
export function cfPackTarget(m: CfManifest): { type: CatalogType; mcVersion: string; loaderVersion?: string } {
  const primary = m.minecraft.modLoaders.find((l) => l.primary) ?? m.minecraft.modLoaders[0]
  const match = /^([a-z]+)-(.+)$/.exec(primary?.id ?? '')
  const type = match && LOADERS[match[1]]
  if (!match || !type) throw new Error(t("Загрузчик сборки {0} не поддерживается — нужны Forge, NeoForge или Fabric", primary?.id ?? '—'))
  return { type, mcVersion: m.minecraft.version, loaderVersion: match[2] }
}

export interface CfPackDownload {
  path: string
  /** The author's server pack for this version, if any. */
  serverPackFileId?: number
}

/** Downloads a pack version (`fileId`, or the newest release) into a temp folder. */
export async function downloadCurseForgeModpack(key: string, modId: string, onProgress: (phase: string, p?: number) => void, fileId?: string): Promise<CfPackDownload> {
  const files = await packFiles(key, modId)
  const f = fileId ? files.find((x) => String(x.id) === fileId) : (files.find((x) => x.releaseType === 1) ?? files[0])
  if (!f) throw new Error(fileId ? t("Эта версия сборки не подходит для сервера или удалена с CurseForge") : t("У этой сборки нет версии для Forge/NeoForge/Fabric"))
  const url = cdnUrl(f.downloadUrl)
  if (!url) throw new Error(t("Автор сборки запретил скачивание через сторонние программы — скачайте её на сайте CurseForge"))
  const dir = await mkdtemp(join(tmpdir(), 'blockpilot-cfpack-'))
  const out = join(dir, f.fileName.replace(/[^\w.+-]/g, '_'))
  const sha1 = f.hashes?.find((h) => h.algo === 1)?.value
  await downloadFile(url, out, { ...(sha1 ? { hash: { algorithm: 'sha1' as const, expected: sha1 } } : {}), onProgress: (r, total) => onProgress(t("Загрузка сборки"), total ? r / total : undefined) })
  return { path: out, serverPackFileId: f.serverPackFileId ?? undefined }
}

export async function inspectCfPack(path: string): Promise<ModpackInfo> {
  const m = await readCfManifest(path)
  const target = cfPackTarget(m)
  return { name: m.name, version: m.version ?? '', type: target.type, mcVersion: target.mcVersion, loaderVersion: target.loaderVersion, files: m.files.length, serverFiles: m.files.length, clientOnly: 0, sizeBytes: 0 }
}

/** A mod the owner has to download by hand (its author turned off downloads from other programs). */
export interface ManualMod {
  name: string
  url: string
}

/** What a server pack adds to the server folder: the mods and settings, not its own server jars or start scripts. */
const SERVER_PACK_DIRS = ['mods', 'config', 'defaultconfigs', 'kubejs', 'scripts', 'global_packs', 'datapacks', 'resources', 'packmenu']

/** The folder inside a server pack that holds mods/ (some packs wrap everything in one top folder). */
export function serverPackRoot(names: string[]): string {
  const withMods = names.find((n) => /(^|\/)mods\/[^/]+\.jar$/i.test(n))
  if (!withMods) return ''
  return withMods.slice(0, withMods.toLowerCase().lastIndexOf('mods/'))
}

async function installFromServerPack(key: string, modId: string, fileId: number, dir: string, onProgress: (phase: string, p?: number) => void): Promise<number> {
  const f = (await cf<{ data: CfFile }>(key, `/mods/${modId}/files/${fileId}`)).data
  const url = cdnUrl(f.downloadUrl)
  if (!url) return -1
  const tmp = await mkdtemp(join(tmpdir(), 'blockpilot-cfserver-'))
  const zipPath = join(tmp, 'server-pack.zip')
  await downloadFile(url, zipPath, { onProgress: (r, total) => onProgress(t("Загрузка серверной версии сборки"), total ? r / total : undefined) })
  const zip = await openZip(zipPath)
  const names = [...zip.entries.keys()]
  zip.close()
  const root = serverPackRoot(names)
  onProgress(t("Распаковка серверной версии сборки…"))
  return extractZipSafe(zipPath, resolve(dir), (n) => {
    if (!n.startsWith(root)) return null
    const rel = n.slice(root.length)
    const top = rel.split('/')[0].toLowerCase()
    return SERVER_PACK_DIRS.includes(top) && isSafeEntryName(rel) ? rel : null
  })
}

/**
 * Installs the pack's mods and settings into a server folder whose core is already installed.
 * Returns the number of files written and the mods to fetch by hand.
 */
export async function installCurseForgePack(
  key: string,
  modId: string,
  pack: CfPackDownload,
  dir: string,
  onProgress: (phase: string, p?: number) => void
): Promise<{ written: number; manual: ManualMod[] }> {
  const root = resolve(dir)
  if (pack.serverPackFileId) {
    const n = await installFromServerPack(key, modId, pack.serverPackFileId, root, onProgress)
    if (n >= 0) return { written: n, manual: [] }
  }
  const m = await readCfManifest(pack.path)
  const ids = m.files.filter((f) => f.required !== false).map((f) => f.fileID)
  const files: (CfFile & { modId: number })[] = []
  for (let i = 0; i < ids.length; i += 100) files.push(...(await cf<{ data: (CfFile & { modId: number })[] }>(key, '/mods/files', { fileIds: ids.slice(i, i + 100) })).data)
  await mkdir(join(root, 'mods'), { recursive: true })
  const manual: ManualMod[] = []
  const queue = files.filter((f) => {
    if (cdnUrl(f.downloadUrl)) return true
    manual.push({ name: f.displayName || f.fileName, url: `https://www.curseforge.com/api/v1/mods/${f.modId}/files/${f.id}/download` })
    return false
  })
  let done = 0
  const total = queue.length
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const name = f.fileName.replace(/[^\w.+\-[\]() ]/g, '_')
      const sha1 = f.hashes?.find((h) => h.algo === 1)?.value
      await downloadFile(cdnUrl(f.downloadUrl)!, join(root, 'mods', name), sha1 ? { hash: { algorithm: 'sha1', expected: sha1 } } : {})
      done++
      onProgress(t("Моды сборки: {0} из {1}", done, total), total ? done / total : 1)
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, total) }, worker))
  onProgress(t("Настройки сборки (overrides)…"))
  const prefix = `${(m.overrides || 'overrides').replace(/\/+$/, '')}/`
  const written = await extractZipSafe(pack.path, root, (n) => (n.startsWith(prefix) ? n.slice(prefix.length) : null))
  return { written: done + written, manual }
}
