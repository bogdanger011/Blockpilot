// CurseForge (needs the user's own free API key from console.curseforge.com): search mods/plugins and install them.
// Files whose authors disabled third-party downloads (allowModDistribution: false) open on the website instead.
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogHit, CatalogPage, CatalogQuery, ServerType } from '@shared/types'
import { isPluginServer } from '@shared/minecraft'
import { downloadFile } from './http'
import { env } from './env'
import { t } from '@shared/i18n'

let API = 'https://api.curseforge.com/v1'
/** Tests point this at a fake server. */
export function setCurseForgeApi(url: string): void {
  API = url
}

const MINECRAFT = 432
const CLASS_MODS = 6
const CLASS_PLUGINS = 5
const PAGE = 30
/** CurseForge only pages through the first 10 000 results. */
const MAX_INDEX = 10_000 - PAGE

export function cfLoader(type: ServerType): number | undefined {
  return { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }[type as string]
}

async function cf<T>(key: string, path: string): Promise<T> {
  const res = await env.fetch(`${API}${path}`, { headers: { 'x-api-key': key, Accept: 'application/json', 'User-Agent': env.userAgent } })
  if (res.status === 401 || res.status === 403) throw new Error(t("CurseForge отклонил ключ — проверьте его в настройках"))
  if (!res.ok) throw new Error(t("CurseForge ответил HTTP {0}", res.status))
  return (await res.json()) as T
}

/** Checks a key with a cheap request. */
export async function validateCurseForgeKey(key: string): Promise<void> {
  if (!/^\S{20,}$/.test(key)) throw new Error(t("Это не похоже на ключ CurseForge"))
  await cf(key, `/games/${MINECRAFT}`)
}

interface CfCategory {
  id: number
  slug: string
  classId?: number
  parentCategoryId?: number
}
const categoryCache = new Map<number, CfCategory[]>()

export async function curseForgeCategories(key: string, type: ServerType): Promise<CfCategory[]> {
  const classId = isPluginServer(type) ? CLASS_PLUGINS : CLASS_MODS
  let list = categoryCache.get(classId)
  if (!list) {
    const res = await cf<{ data: CfCategory[] }>(key, `/categories?gameId=${MINECRAFT}&classId=${classId}`)
    list = res.data.filter((c) => c.parentCategoryId === classId || c.classId === classId)
    categoryCache.set(classId, list)
  }
  return list
}

interface CfMod {
  id: number
  name: string
  slug: string
  summary: string
  downloadCount: number
  logo?: { thumbnailUrl?: string }
  authors?: { name: string }[]
  links?: { websiteUrl?: string }
  categories?: { slug: string }[]
  allowModDistribution?: boolean | null
}

export async function searchCurseForge(key: string, type: ServerType, version: string, q: CatalogQuery): Promise<CatalogPage> {
  const plugin = isPluginServer(type)
  const params = new URLSearchParams({
    gameId: String(MINECRAFT),
    classId: String(plugin ? CLASS_PLUGINS : CLASS_MODS),
    gameVersion: version,
    sortField: q.sort === 'updated' ? '3' : q.sort === 'newest' ? '11' : q.sort === 'downloads' ? '6' : q.query ? '2' : '2',
    sortOrder: 'desc',
    index: String(Math.min(q.offset, MAX_INDEX)),
    pageSize: String(PAGE)
  })
  const loader = cfLoader(type)
  if (!plugin && loader) params.set('modLoaderType', String(loader))
  if (q.query) params.set('searchFilter', q.query)
  if (q.category) {
    const cat = (await curseForgeCategories(key, type)).find((c) => c.slug === q.category)
    if (cat) params.set('categoryId', String(cat.id))
  }
  const res = await cf<{ data: CfMod[]; pagination: { totalCount: number } }>(key, `/mods/search?${params}`)
  return {
    total: Math.min(res.pagination.totalCount, MAX_INDEX + PAGE),
    offset: q.offset,
    hits: res.data.map(
      (m): CatalogHit => ({
        source: 'curseforge',
        id: String(m.id),
        slug: m.slug,
        title: m.name,
        description: m.summary,
        author: m.authors?.[0]?.name ?? '',
        downloads: m.downloadCount,
        iconUrl: m.logo?.thumbnailUrl,
        categories: (m.categories ?? []).map((c) => c.slug),
        url: m.links?.websiteUrl ?? `https://www.curseforge.com/minecraft/${plugin ? 'bukkit-plugins' : 'mc-mods'}/${m.slug}`,
        installable: m.allowModDistribution !== false,
        note: m.allowModDistribution === false ? t("Автор разрешил скачивание только с сайта") : undefined,
        compatible: true
      })
    )
  }
}

interface CfFile {
  id: number
  fileName: string
  downloadUrl: string | null
  releaseType: number
  hashes?: { value: string; algo: number }[]
  dependencies?: { modId: number; relationType: number }[]
  gameVersions?: string[]
}

export async function installCurseForge(key: string, type: ServerType, version: string, serverDir: string, modId: string, seen = new Set<string>()): Promise<string[]> {
  if (!/^\d+$/.test(modId)) throw new Error(t("Неверный идентификатор мода"))
  if (seen.has(modId)) return []
  seen.add(modId)
  const plugin = isPluginServer(type)
  const params = new URLSearchParams({ gameVersion: version, pageSize: '50' })
  const loader = cfLoader(type)
  if (!plugin && loader) params.set('modLoaderType', String(loader))
  const files = (await cf<{ data: CfFile[] }>(key, `/mods/${modId}/files?${params}`)).data
  const file = files.find((f) => f.releaseType === 1) ?? files[0]
  if (!file) throw new Error(t("Нет файла для {0} {1}", type, version))
  if (!file.downloadUrl) throw new Error(t("Автор запретил скачивание через сторонние программы — скачайте мод на сайте CurseForge"))
  const url = new URL(file.downloadUrl)
  if (url.protocol !== 'https:' || !/(^|\.)forgecdn\.net$/.test(url.hostname)) throw new Error(t("Неожиданный адрес файла: {0}", url.hostname))
  const dir = join(serverDir, plugin ? 'plugins' : 'mods')
  await mkdir(dir, { recursive: true })
  const name = file.fileName.replace(/[^\w.+\-[\]() ]/g, '_')
  const out: string[] = []
  if (!existsSync(join(dir, name))) {
    const sha1 = file.hashes?.find((h) => h.algo === 1)?.value
    await downloadFile(file.downloadUrl, join(dir, name), sha1 ? { hash: { algorithm: 'sha1', expected: sha1 } } : {})
    out.push(name)
  }
  for (const dep of file.dependencies ?? []) {
    if (dep.relationType !== 3) continue // 3 = required dependency
    try {
      out.push(...(await installCurseForge(key, type, version, serverDir, String(dep.modId), seen)))
    } catch {
      /* the mod doctor will point out what is still missing */
    }
  }
  return out
}
