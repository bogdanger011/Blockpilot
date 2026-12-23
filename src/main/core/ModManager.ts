// Mods (/mods) and plugins (/plugins): metadata, enable/disable (.disabled), install, delete,
// Modrinth search / install / update checks (by SHA-1 hash).
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { ModFolder, ModInfo, ModInstallResult, ModLoader, ModrinthHit, ModUpdateInfo, ServerType } from '@shared/types'
import { isModdedServer, isPluginServer } from '@shared/minecraft'
import { env } from './env'
import { downloadFile, getJson } from './http'
import { openZip } from './zip'
import { t } from '@shared/i18n'

const MODRINTH = 'https://api.modrinth.com/v2'

interface Meta {
  id?: string
  name?: string
  version?: string
  description?: string
  authors?: string[]
  loader: ModLoader
  iconDataUrl?: string
}

// ---------- metadata parsing ----------

function yamlValue(text: string, key: string): string | undefined {
  const m = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'm').exec(text)
  if (!m) return undefined
  return m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim()
}

function yamlList(text: string, key: string): string[] | undefined {
  const inline = new RegExp(`^${key}\\s*:\\s*\\[(.*)\\]`, 'm').exec(text)
  if (inline) return inline[1].split(',').map((s) => s.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean)
  const block = new RegExp(`^${key}\\s*:\\s*\\n((?:\\s+-\\s*.+\\n?)+)`, 'm').exec(text)
  if (block) return block[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean)
  return undefined
}

export function parsePluginYml(text: string, loader: ModLoader): Meta {
  const author = yamlValue(text, 'author')
  return {
    name: yamlValue(text, 'name'),
    version: yamlValue(text, 'version'),
    description: yamlValue(text, 'description'),
    authors: yamlList(text, 'authors') ?? (author ? [author] : undefined),
    loader
  }
}

function tomlString(block: string, key: string): string | undefined {
  const multi = new RegExp(`^\\s*${key}\\s*=\\s*'''([\\s\\S]*?)'''`, 'm').exec(block)
  if (multi) return multi[1].trim()
  const multi2 = new RegExp(`^\\s*${key}\\s*=\\s*"""([\\s\\S]*?)"""`, 'm').exec(block)
  if (multi2) return multi2[1].trim()
  const m = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'm').exec(block)
  return m ? (m[1] ?? m[2]) : undefined
}

export function parseModsToml(text: string, loader: ModLoader, manifestVersion?: string): Meta & { logoFile?: string } {
  const idx = text.indexOf('[[mods]]')
  const top = idx >= 0 ? text.slice(0, idx) : text
  let block = idx >= 0 ? text.slice(idx + 8) : text
  const next = block.search(/^\s*\[/m)
  if (next >= 0) block = block.slice(0, next)
  let version = tomlString(block, 'version')
  if (!version || version.includes('${')) version = manifestVersion ?? version
  const authors = tomlString(block, 'authors') ?? tomlString(top, 'authors')
  return {
    id: tomlString(block, 'modId'),
    name: tomlString(block, 'displayName'),
    version,
    description: tomlString(block, 'description')?.replace(/\s+/g, ' '),
    authors: authors ? authors.split(/,\s*/) : undefined,
    loader,
    logoFile: tomlString(block, 'logoFile') ?? tomlString(top, 'logoFile')
  }
}

function parseFabricJson(text: string, loader: ModLoader): Meta & { icon?: string } {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(text)
  } catch {
    // some mods ship JSON with raw newlines inside strings
    j = JSON.parse(text.replace(/\r?\n/g, ' '))
  }
  const q = (j.quilt_loader as Record<string, unknown>) ?? null
  const meta = (q?.metadata as Record<string, unknown>) ?? j
  let icon = (meta.icon ?? j.icon) as string | Record<string, string> | undefined
  if (icon && typeof icon === 'object') {
    const sizes = Object.keys(icon).sort((a, b) => Number(b) - Number(a))
    icon = icon[sizes.find((s) => Number(s) <= 128) ?? sizes[0]]
  }
  const authorsRaw = (meta.authors ?? meta.contributors) as unknown
  let authors: string[] | undefined
  if (Array.isArray(authorsRaw)) authors = authorsRaw.map((a) => (typeof a === 'string' ? a : String((a as { name?: string }).name ?? ''))).filter(Boolean)
  else if (authorsRaw && typeof authorsRaw === 'object') authors = Object.keys(authorsRaw)
  return {
    id: (q?.id ?? j.id) as string | undefined,
    name: (meta.name ?? j.name) as string | undefined,
    version: (q?.version ?? j.version) as string | undefined,
    description: (meta.description ?? j.description) as string | undefined,
    authors,
    loader,
    icon: icon as string | undefined
  }
}

function manifestValue(mf: string | undefined, key: string): string | undefined {
  if (!mf) return undefined
  return new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(mf)?.[1]?.trim()
}

export async function readJarMetadata(path: string): Promise<Meta> {
  const zip = await openZip(path)
  try {
    const text = async (name: string) => (await zip.read(name, 1024 * 1024))?.toString('utf8')
    const icon = async (p?: string) => {
      if (!p) return undefined
      const buf = await zip.read(p.replace(/^\//, ''), 300 * 1024)
      if (!buf) return undefined
      const ext = extname(p).toLowerCase()
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : 'image/png'
      return `data:${mime};base64,${buf.toString('base64')}`
    }
    const manifest = await text('META-INF/MANIFEST.MF')

    const fabric = await text('fabric.mod.json')
    const quilt = await text('quilt.mod.json')
    if (quilt || fabric) {
      const m = parseFabricJson((quilt ?? fabric)!, quilt ? 'quilt' : 'fabric')
      return { ...m, iconDataUrl: await icon(m.icon) }
    }
    const neo = await text('META-INF/neoforge.mods.toml')
    const forge = await text('META-INF/mods.toml')
    if (neo || forge) {
      const m = parseModsToml((neo ?? forge)!, neo ? 'neoforge' : 'forge', manifestValue(manifest, 'Implementation-Version'))
      return { ...m, iconDataUrl: await icon(m.logoFile) }
    }
    const mcmod = await text('mcmod.info')
    if (mcmod) {
      try {
        const arr = JSON.parse(mcmod.replace(/\r?\n/g, ' '))
        const first = Array.isArray(arr) ? arr[0] : (arr.modList?.[0] ?? arr)
        return {
          id: first.modid,
          name: first.name,
          version: first.version,
          description: first.description,
          authors: first.authorList,
          loader: 'forge'
        }
      } catch {
        /* fall through */
      }
    }
    const paper = await text('paper-plugin.yml')
    if (paper) return parsePluginYml(paper, 'paper')
    const bukkit = await text('plugin.yml')
    if (bukkit) return parsePluginYml(bukkit, 'bukkit')
    return {
      loader: 'unknown',
      name: manifestValue(manifest, 'Implementation-Title'),
      version: manifestValue(manifest, 'Implementation-Version')
    }
  } finally {
    zip.close()
  }
}

export function sha1File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha1')
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })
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
    case 'spigot':
      return ['spigot', 'bukkit']
    default:
      return []
  }
}

interface ModrinthVersion {
  id: string
  project_id: string
  version_number: string
  files: { url: string; filename: string; primary: boolean; hashes: { sha1: string; sha512?: string } }[]
  dependencies?: { project_id: string | null; version_id: string | null; dependency_type: string }[]
  game_versions?: string[]
  loaders?: string[]
}

export interface ModServerRef {
  dir: string
  type: ServerType
  version: string
  isRunning: () => boolean
}

/** Windows does not let a running server's jar be moved or deleted; its own words for that ("Operation was aborted", EBUSY) say nothing. */
export function lockedFile(e: Error, file: string): Error {
  return /EBUSY|EPERM|EACCES|operation was aborted|being used/i.test(`${(e as NodeJS.ErrnoException).code ?? ''} ${e.message}`)
    ? new Error(t("Файл {0} занят. Скорее всего, его держит запущенный сервер: остановите сервер и попробуйте снова.", file))
    : e
}

export class ModManager {
  private metaCache = new Map<string, { key: string; meta: Meta }>()
  private hashCache = new Map<string, { key: string; sha1: string }>()
  private updates = new Map<string, Map<string, ModUpdateInfo>>()

  folders(server: ModServerRef): ModFolder[] {
    const out: ModFolder[] = []
    if (existsSync(join(server.dir, 'mods')) || isModdedServer(server.type)) out.push('mods')
    if (existsSync(join(server.dir, 'plugins')) || isPluginServer(server.type)) out.push('plugins')
    return out
  }

  defaultFolder(server: ModServerRef): ModFolder {
    if (isPluginServer(server.type)) return 'plugins'
    if (isModdedServer(server.type)) return 'mods'
    return existsSync(join(server.dir, 'plugins')) ? 'plugins' : 'mods'
  }

  private async meta(path: string, size: number, mtime: number): Promise<Meta> {
    const key = `${size}:${mtime}`
    const c = this.metaCache.get(path)
    if (c && c.key === key) return c.meta
    let meta: Meta
    try {
      meta = await readJarMetadata(path)
    } catch {
      meta = { loader: 'unknown' }
    }
    this.metaCache.set(path, { key, meta })
    return meta
  }

  private async sha1(path: string, size: number, mtime: number): Promise<string> {
    const key = `${size}:${mtime}`
    const c = this.hashCache.get(path)
    if (c && c.key === key) return c.sha1
    const sha1 = await sha1File(path)
    this.hashCache.set(path, { key, sha1 })
    return sha1
  }

  async list(serverId: string, server: ModServerRef): Promise<ModInfo[]> {
    const result: ModInfo[] = []
    const updates = this.updates.get(serverId)
    for (const folder of this.folders(server)) {
      const dir = join(server.dir, folder)
      let files: string[] = []
      try {
        files = await readdir(dir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!/\.jar(\.disabled)?$/i.test(file)) continue
        const full = join(dir, file)
        const st = await stat(full)
        if (!st.isFile()) continue
        const meta = await this.meta(full, st.size, st.mtimeMs)
        const enabled = !file.toLowerCase().endsWith('.disabled')
        result.push({
          fileName: file,
          folder,
          enabled,
          size: st.size,
          modifiedAt: st.mtimeMs,
          id: meta.id,
          name: meta.name || file.replace(/\.jar(\.disabled)?$/i, ''),
          version: meta.version,
          description: meta.description,
          authors: meta.authors,
          loader: meta.loader,
          iconDataUrl: meta.iconDataUrl,
          sha1: this.hashCache.get(full)?.sha1,
          update: updates?.get(`${folder}/${file}`)
        })
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
  }

  private path(server: ModServerRef, folder: ModFolder, fileName: string): string {
    if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) throw new Error(t("Недопустимое имя файла"))
    return join(server.dir, folder, fileName)
  }

  async setEnabled(server: ModServerRef, folder: ModFolder, fileName: string, enabled: boolean): Promise<string> {
    const from = this.path(server, folder, fileName)
    const base = fileName.replace(/\.disabled$/i, '')
    const target = enabled ? base : `${base}.disabled`
    if (target === fileName) return fileName
    const to = this.path(server, folder, target)
    if (existsSync(to)) throw new Error(t("Файл {0} уже существует", target))
    await rename(from, to).catch((e) => Promise.reject(lockedFile(e as Error, fileName)))
    return target
  }

  async remove(server: ModServerRef, folder: ModFolder, fileName: string): Promise<void> {
    await env.trash(this.path(server, folder, fileName)).catch((e) => Promise.reject(lockedFile(e as Error, fileName)))
  }

  async install(server: ModServerRef, paths: string[]): Promise<ModInstallResult[]> {
    const folder = this.defaultFolder(server)
    const dir = join(server.dir, folder)
    await mkdir(dir, { recursive: true })
    const results: ModInstallResult[] = []
    for (const p of paths) {
      const file = basename(p)
      try {
        if (!/\.jar$/i.test(file)) throw new Error(t("Можно установить только .jar файлы"))
        const zip = await openZip(p).catch(() => null)
        if (!zip) throw new Error(t("Файл повреждён или это не jar-архив"))
        zip.close()
        const dest = join(dir, file)
        const existed = existsSync(dest) || existsSync(`${dest}.disabled`)
        if (existsSync(`${dest}.disabled`)) await env.trash(`${dest}.disabled`)
        await copyFile(p, dest)
        results.push({ file, status: existed ? 'replaced' : 'installed' })
      } catch (err) {
        results.push({ file, status: 'failed', error: (err as Error).message })
      }
    }
    return results
  }

  // ---------- Modrinth ----------

  async checkUpdates(serverId: string, server: ModServerRef): Promise<number> {
    const mods = await this.list(serverId, server)
    const loaders = modrinthLoaders(server.type)
    const byHash = new Map<string, ModInfo>()
    for (const m of mods) {
      const full = join(server.dir, m.folder, m.fileName)
      byHash.set(await this.sha1(full, m.size, m.modifiedAt), m)
    }
    const found = new Map<string, ModUpdateInfo>()
    if (byHash.size && loaders.length && server.version) {
      const res = await getJson<Record<string, ModrinthVersion>>(`${MODRINTH}/version_files/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes: [...byHash.keys()], algorithm: 'sha1', loaders, game_versions: [server.version] })
      })
      for (const [hash, v] of Object.entries(res)) {
        const mod = byHash.get(hash)
        const file = v.files.find((f) => f.primary) ?? v.files[0]
        if (!mod || !file || file.hashes.sha1 === hash) continue
        found.set(`${mod.folder}/${mod.fileName}`, {
          projectId: v.project_id,
          versionId: v.id,
          versionNumber: v.version_number,
          fileName: file.filename,
          url: file.url,
          sha1: file.hashes.sha1,
          requires: (v.dependencies ?? []).filter((d) => d.dependency_type === 'required' && d.project_id).map((d) => d.project_id!),
          gameVersions: v.game_versions,
          loaders: v.loaders
        })
      }
    }
    this.updates.set(serverId, found)
    return found.size
  }

  /** The Modrinth project of each installed file ("mods/x.jar" → project id), looked up by sha1. */
  async projectsOf(serverId: string, server: ModServerRef): Promise<Map<string, string>> {
    const mods = await this.list(serverId, server)
    const byHash = new Map<string, string>()
    for (const m of mods) byHash.set(await this.sha1(join(server.dir, m.folder, m.fileName), m.size, m.modifiedAt), `${m.folder}/${m.fileName}`)
    const out = new Map<string, string>()
    if (!byHash.size) return out
    const res = await getJson<Record<string, ModrinthVersion>>(`${MODRINTH}/version_files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hashes: [...byHash.keys()], algorithm: 'sha1' })
    })
    for (const [hash, v] of Object.entries(res)) {
      const key = byHash.get(hash)
      if (key) out.set(key, v.project_id)
    }
    return out
  }

  /** Found by the last checkUpdates (folder/file → update). */
  pendingUpdates(serverId: string): Map<string, ModUpdateInfo> {
    return new Map(this.updates.get(serverId) ?? [])
  }

  async update(serverId: string, server: ModServerRef, folder: ModFolder, fileName: string): Promise<void> {
    const info = this.updates.get(serverId)?.get(`${folder}/${fileName}`)
    if (!info) throw new Error(t("Обновление не найдено — сначала проверьте обновления"))
    const disabled = fileName.toLowerCase().endsWith('.disabled')
    const target = this.path(server, folder, disabled ? `${info.fileName}.disabled` : info.fileName)
    const tmp = this.path(server, folder, `${info.fileName}.download`)
    await downloadFile(info.url, tmp, info.sha1 ? { hash: { algorithm: 'sha1', expected: info.sha1 } } : {})
    await env.trash(this.path(server, folder, fileName)).catch(async (e) => {
      await rm(tmp, { force: true }).catch(() => undefined)
      throw lockedFile(e as Error, fileName)
    })
    await rename(tmp, target)
    this.updates.get(serverId)?.delete(`${folder}/${fileName}`)
  }

  async updateAll(serverId: string, server: ModServerRef, onProgress: (done: number, total: number, name: string) => void): Promise<number> {
    const entries = [...(this.updates.get(serverId)?.entries() ?? [])]
    let done = 0
    for (const [key, info] of entries) {
      const [folder, ...rest] = key.split('/')
      onProgress(done, entries.length, info.fileName)
      await this.update(serverId, server, folder as ModFolder, rest.join('/'))
      done++
    }
    onProgress(done, entries.length, '')
    return done
  }

  async searchModrinth(server: ModServerRef, query: string): Promise<ModrinthHit[]> {
    const loaders = modrinthLoaders(server.type)
    const folder = this.defaultFolder(server)
    const facets: string[][] = [[`project_type:${folder === 'plugins' ? 'plugin' : 'mod'}`]]
    if (loaders.length) facets.push(loaders.map((l) => `categories:${l}`))
    if (server.version) facets.push([`versions:${server.version}`])
    if (folder === 'mods') facets.push(['server_side:required', 'server_side:optional'])
    const url = `${MODRINTH}/search?limit=30&index=${query ? 'relevance' : 'downloads'}&query=${encodeURIComponent(query)}&facets=${encodeURIComponent(JSON.stringify(facets))}`
    const res = await getJson<{
      hits: {
        project_id: string
        slug: string
        title: string
        description: string
        author: string
        downloads: number
        icon_url?: string
        categories: string[]
      }[]
    }>(url)
    const installed = await this.installedProjects(server)
    return res.hits.map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      downloads: h.downloads,
      iconUrl: h.icon_url || undefined,
      categories: h.categories,
      installed: installed.has(h.project_id)
    }))
  }

  async installedProjects(server: ModServerRef): Promise<Set<string>> {
    const hashes: string[] = []
    for (const folder of this.folders(server)) {
      const dir = join(server.dir, folder)
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        if (!/\.jar(\.disabled)?$/i.test(f)) continue
        const full = join(dir, f)
        const st = await stat(full)
        hashes.push(await this.sha1(full, st.size, st.mtimeMs))
      }
    }
    if (!hashes.length) return new Set()
    try {
      const res = await getJson<Record<string, ModrinthVersion>>(`${MODRINTH}/version_files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes, algorithm: 'sha1' })
      })
      return new Set(Object.values(res).map((v) => v.project_id))
    } catch {
      return new Set()
    }
  }

  /** Installs the newest compatible version of a project plus its required dependencies. */
  async installModrinth(server: ModServerRef, projectId: string): Promise<string[]> {
    const installed = await this.installedProjects(server)
    const loaders = modrinthLoaders(server.type)
    const folder = this.defaultFolder(server)
    const dir = join(server.dir, folder)
    await mkdir(dir, { recursive: true })
    const done: string[] = []
    const queue = [projectId]
    const seen = new Set<string>()
    while (queue.length) {
      const id = queue.shift()!
      if (seen.has(id) || (id !== projectId && installed.has(id))) continue
      seen.add(id)
      const params = new URLSearchParams()
      if (loaders.length) params.set('loaders', JSON.stringify(loaders))
      if (server.version) params.set('game_versions', JSON.stringify([server.version]))
      const versions = await getJson<ModrinthVersion[]>(`${MODRINTH}/project/${encodeURIComponent(id)}/version?${params}`)
      const v = versions[0]
      if (!v) {
        if (id === projectId) throw new Error(t("Нет версии для {0} {1}", server.type, server.version))
        continue
      }
      const file = v.files.find((f) => f.primary) ?? v.files[0]
      await downloadFile(file.url, join(dir, file.filename), { hash: { algorithm: 'sha1', expected: file.hashes.sha1 } })
      done.push(file.filename)
      for (const dep of v.dependencies ?? []) {
        if (dep.dependency_type === 'required' && dep.project_id) queue.push(dep.project_id)
      }
    }
    return done
  }
}
