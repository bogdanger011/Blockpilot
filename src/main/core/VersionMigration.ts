// Moving a server to another Minecraft version (1.21.1 → 1.21.4): the plan (which mods and plugins have a
// file for the new version on Modrinth, which do not, which Modrinth does not know), and the program-file
// snapshot that a failed test start is rolled back to. The steps themselves run in CraftCore.migrateVersion.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MigrationItem, MigrationPlan, ServerType } from '@shared/types'
import { env } from './env'
import { t } from '@shared/i18n'

let MODRINTH = 'https://api.modrinth.com/v2'
/** Tests point this at a fake server. */
export function setMigrationApi(url: string): void {
  MODRINTH = url
}

/** Loaders a Modrinth file must declare to load on this server. */
export function loadersFor(type: ServerType): string[] {
  if (type === 'fabric') return ['fabric']
  if (type === 'quilt') return ['quilt', 'fabric']
  if (type === 'forge') return ['forge']
  if (type === 'neoforge') return ['neoforge']
  if (type === 'paper' || type === 'purpur') return ['paper', 'purpur', 'spigot', 'bukkit']
  return []
}

export const addonFolder = (type: ServerType) => (type === 'paper' || type === 'purpur' ? 'plugins' : 'mods')

const sha1 = (file: string) =>
  new Promise<string>((res, rej) => {
    const h = createHash('sha1')
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej)
  })

interface MrVersionFile {
  url: string
  filename: string
  primary: boolean
  hashes: { sha1: string; sha512?: string }
}
interface MrVersion {
  project_id: string
  name: string
  version_number: string
  game_versions: string[]
  files: MrVersionFile[]
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await env.fetch(`${MODRINTH}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': env.userAgent },
    body: JSON.stringify(body)
  })
  if (!res.ok) throw new Error(t("Modrinth ответил HTTP {0}", res.status))
  return (await res.json()) as T
}

/**
 * What happens to every mod/plugin jar on the way to `to`: a newer file for that version ('update'), the
 * current file already declares it ('ok'), no file for it ('missing'), or the jar is not on Modrinth ('unknown').
 */
export async function planMigration(dir: string, type: ServerType, from: string, to: string): Promise<MigrationPlan> {
  const blockers: string[] = []
  const warnings: string[] = []
  if (to === from) blockers.push(t("Сервер уже на версии {0}", to))
  if (compareMc(to, from) < 0) blockers.push(t("Понизить версию нельзя: мир из {0} на {1} не откроется. Для отката есть бэкапы.", from, to))
  const folder = addonFolder(type)
  const root = join(dir, folder)
  const jars = existsSync(root) ? (await readdir(root)).filter((f) => /\.jar$/i.test(f)) : []
  const items: MigrationItem[] = []
  if (jars.length && loadersFor(type).length) {
    const hashes = new Map<string, string>()
    for (const f of jars) hashes.set(await sha1(join(root, f)), f)
    const all = [...hashes.keys()]
    const known = await post<Record<string, MrVersion>>('/version_files?algorithm=sha1', { hashes: all, algorithm: 'sha1' })
    const next = await post<Record<string, MrVersion>>('/version_files/update?algorithm=sha1', { hashes: all, algorithm: 'sha1', loaders: loadersFor(type), game_versions: [to] })
    for (const [hash, file] of hashes) {
      const cur = known[hash]
      if (!cur) {
        items.push({ file, status: 'unknown' })
        continue
      }
      const v = next[hash]
      const target = v?.files.find((x) => x.primary) ?? v?.files[0]
      if (!v || !target) items.push({ file, name: cur.name, status: 'missing' })
      else if (target.hashes.sha1 === hash) items.push({ file, name: cur.name, status: 'ok' })
      else items.push({ file, name: cur.name, status: 'update', newFile: target.filename, newVersion: v.version_number, url: target.url, sha1: target.hashes.sha1 })
    }
  }
  items.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.file.localeCompare(b.file))
  const missing = items.filter((i) => i.status === 'missing').length
  const unknown = items.filter((i) => i.status === 'unknown').length
  if (missing) warnings.push(t("У {0} мод(ов) нет версии для {1}: их можно выключить на время, иначе сервер скорее всего не запустится.", missing, to))
  if (unknown && folder === 'mods') warnings.push(t("{0} мод(ов) нет на Modrinth — проверить их нельзя. Если сервер не запустится, всё вернётся как было.", unknown))
  return { from, to, type, folder, items, blockers, warnings }
}

const ORDER: Record<MigrationItem['status'], number> = { missing: 0, unknown: 1, update: 2, ok: 3 }

/** Program files a version change replaces; the world and configs are not touched here. */
export function programPaths(type: ServerType, jarFile: string): string[] {
  const paths = [jarFile, 'libraries', 'versions', '.fabric', 'run.bat', 'run.sh', 'user_jvm_args.txt', 'cache']
  return [...new Set(paths)]
}

/** Copies the program files and the mod/plugin jars into a snapshot; returns its folder. */
export async function snapshotProgram(dir: string, type: ServerType, jarFile: string): Promise<string> {
  const snap = join(dir, '.blockpilot', `migrate-${Date.now()}`)
  await mkdir(join(snap, 'files'), { recursive: true })
  for (const p of programPaths(type, jarFile)) {
    if (existsSync(join(dir, p))) await cp(join(dir, p), join(snap, 'files', p), { recursive: true })
  }
  const folder = addonFolder(type)
  const root = join(dir, folder)
  await mkdir(join(snap, 'addons'), { recursive: true })
  if (existsSync(root)) for (const f of await readdir(root)) if (/\.jar(\.disabled)?$/i.test(f)) await cp(join(root, f), join(snap, 'addons', f))
  await writeFile(join(snap, 'paths.json'), JSON.stringify({ type, jarFile, folder }))
  return snap
}

/** Puts the snapshot back: the new program files and jars go, the old ones return. */
export async function restoreProgram(dir: string, snap: string, type: ServerType, jarFiles: string[]): Promise<void> {
  for (const jar of jarFiles) await rm(join(dir, jar), { force: true })
  for (const p of programPaths(type, jarFiles[0])) if (p !== jarFiles[0]) await rm(join(dir, p), { recursive: true, force: true })
  if (existsSync(join(snap, 'files'))) await cp(join(snap, 'files'), dir, { recursive: true })
  const root = join(dir, addonFolder(type))
  if (existsSync(root)) for (const f of await readdir(root)) if (/\.jar(\.disabled)?$/i.test(f)) await rm(join(root, f), { force: true })
  await mkdir(root, { recursive: true })
  if (existsSync(join(snap, 'addons'))) await cp(join(snap, 'addons'), root, { recursive: true })
}

/** "1.21.4" > "1.21.1"; "26.1" > "1.21.11". */
export function compareMc(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}
