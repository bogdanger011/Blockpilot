// World transfer: bring a singleplayer world onto the server and take the server world back home.
// Sources: the launchers' saves folders (official, Prism/MultiMC, Modrinth App, CurseForge), any folder
// with level.dat, or a .zip. Bukkit-style servers keep the Nether/End in world_nether / world_the_end:
// on import those are removed so the server migrates DIM-1/DIM1 itself; on export they are put back
// into DIM-1/DIM1 so the world opens in singleplayer.
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { LocalWorld, WorldImportResult } from '@shared/types'
import { parseNbt, type NbtCompound } from './NbtReader'
import { createZip, extractZipSafe, isSafeEntryName, walkFiles, type ZipSource } from './safeZip'
import { openZip } from './zip'
import { readPropertiesFile } from './ConfigParser'
import { t } from '@shared/i18n'

/** Where launchers keep singleplayer worlds on this OS (only existing ones are scanned). */
export function savesRoots(home = homedir(), platform = process.platform, appData = process.env.APPDATA): { launcher: string; dir: string; instances?: boolean }[] {
  const roam = appData || join(home, 'AppData', 'Roaming')
  if (platform === 'win32')
    return [
      { launcher: 'Minecraft', dir: join(roam, '.minecraft', 'saves') },
      { launcher: 'Prism', dir: join(roam, 'PrismLauncher', 'instances'), instances: true },
      { launcher: 'MultiMC', dir: join(home, 'MultiMC', 'instances'), instances: true },
      { launcher: 'Modrinth', dir: join(roam, 'ModrinthApp', 'profiles'), instances: true },
      { launcher: 'CurseForge', dir: join(home, 'curseforge', 'minecraft', 'Instances'), instances: true }
    ]
  if (platform === 'darwin') {
    const as = join(home, 'Library', 'Application Support')
    return [
      { launcher: 'Minecraft', dir: join(as, 'minecraft', 'saves') },
      { launcher: 'Prism', dir: join(as, 'PrismLauncher', 'instances'), instances: true },
      { launcher: 'Modrinth', dir: join(as, 'ModrinthApp', 'profiles'), instances: true },
      { launcher: 'CurseForge', dir: join(home, 'Documents', 'curseforge', 'minecraft', 'Instances'), instances: true }
    ]
  }
  const share = join(home, '.local', 'share')
  return [
    { launcher: 'Minecraft', dir: join(home, '.minecraft', 'saves') },
    { launcher: 'Prism', dir: join(share, 'PrismLauncher', 'instances'), instances: true },
    { launcher: 'Modrinth', dir: join(share, 'ModrinthApp', 'profiles'), instances: true }
  ]
}

function str(c: NbtCompound | undefined, k: string): string | undefined {
  const v = c?.[k]
  return typeof v === 'string' ? v : undefined
}

/** Name, Minecraft version and last-played time from level.dat. */
export async function readLevel(worldDir: string): Promise<{ name?: string; version?: string; lastPlayed?: number }> {
  try {
    const root = parseNbt(await readFile(join(worldDir, 'level.dat')))
    const data = root.Data as NbtCompound | undefined
    const lp = data?.LastPlayed
    return {
      name: str(data, 'LevelName'),
      version: str(data?.Version as NbtCompound | undefined, 'Name'),
      lastPlayed: typeof lp === 'bigint' ? Number(lp) : typeof lp === 'number' ? lp : undefined
    }
  } catch {
    return {}
  }
}

/** A world .zip (Aternos «Download», a singleplayer save…): its name and Minecraft version, without unpacking. */
export async function inspectWorldZip(path: string): Promise<{ name?: string; version?: string; sizeMB: number; folder: string }> {
  const zip = await openZip(path)
  try {
    // the shallowest level.dat is the world; deeper ones are datapacks or backups inside it
    const levels = [...zip.entries.keys()].filter((n) => /(^|\/)level\.dat$/.test(n) && isSafeEntryName(n)).sort((a, b) => a.split('/').length - b.split('/').length)
    if (!levels[0]) throw new Error(t("Это не мир Minecraft: в архиве нет файла level.dat"))
    const raw = await zip.read(levels[0], 64 * 1024 * 1024)
    let name: string | undefined
    let version: string | undefined
    try {
      const data = parseNbt(raw!).Data as NbtCompound | undefined
      name = str(data, 'LevelName')
      version = str(data?.Version as NbtCompound | undefined, 'Name')
    } catch {
      throw new Error(t("level.dat повреждён — мир не прочитать"))
    }
    const folder = levels[0].includes('/') ? levels[0].slice(0, levels[0].lastIndexOf('/')).split('/').pop()! : basename(path).replace(/\.zip$/i, '')
    return { name, version, sizeMB: Math.round((await stat(path)).size / 1024 / 1024), folder }
  } finally {
    zip.close()
  }
}

async function dirSize(dir: string): Promise<number> {
  return (await walkFiles(dir, '')).reduce((a, f) => a + f.size, 0)
}

async function worldsIn(savesDir: string, launcher: string, instance?: string): Promise<LocalWorld[]> {
  const out: LocalWorld[] = []
  for (const e of await readdir(savesDir, { withFileTypes: true }).catch(() => [])) {
    const dir = join(savesDir, e.name)
    if (!e.isDirectory() || !existsSync(join(dir, 'level.dat'))) continue
    const info = await readLevel(dir)
    const icon = await readFile(join(dir, 'icon.png')).catch(() => null)
    out.push({
      path: dir,
      folder: e.name,
      name: info.name || e.name,
      version: info.version,
      lastPlayed: info.lastPlayed ?? (await stat(join(dir, 'level.dat'))).mtimeMs,
      launcher: instance ? `${launcher} · ${instance}` : launcher,
      iconDataUrl: icon && icon.length < 200_000 ? `data:image/png;base64,${icon.toString('base64')}` : undefined
    })
  }
  return out
}

/** Singleplayer worlds from every launcher found on this computer, newest first. */
export async function listLocalWorlds(roots = savesRoots()): Promise<LocalWorld[]> {
  const all: LocalWorld[] = []
  for (const r of roots) {
    if (!existsSync(r.dir)) continue
    if (!r.instances) {
      all.push(...(await worldsIn(r.dir, r.launcher)))
      continue
    }
    for (const inst of await readdir(r.dir, { withFileTypes: true }).catch(() => [])) {
      if (!inst.isDirectory()) continue
      for (const sub of [join(r.dir, inst.name, 'saves'), join(r.dir, inst.name, '.minecraft', 'saves'), join(r.dir, inst.name, 'minecraft', 'saves')])
        if (existsSync(sub)) all.push(...(await worldsIn(sub, r.launcher, inst.name)))
    }
  }
  return all.sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))
}

/** "1.21.1" vs "1.20.4": -1 / 0 / 1; snapshots and unknown formats compare as equal. */
export function compareVersions(a: string, b: string): number {
  const pa = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(a)
  const pb = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(b)
  if (!pa || !pb) return 0
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i] ?? 0) - Number(pb[i] ?? 0)
    if (d) return Math.sign(d)
  }
  return 0
}

/** Finds the folder with level.dat at most 3 levels deep (zips often wrap the world in a folder). */
async function findLevelDir(dir: string, depth = 0): Promise<string | null> {
  if (existsSync(join(dir, 'level.dat'))) return dir
  if (depth >= 3) return null
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name === '__MACOSX') continue
    const hit = await findLevelDir(join(dir, e.name), depth + 1)
    if (hit) return hit
  }
  return null
}

async function levelName(serverDir: string): Promise<string> {
  const props = await readPropertiesFile(join(serverDir, 'server.properties')).catch(() => ({}) as Record<string, string>)
  const name = ((props as Record<string, string>)['level-name'] || 'world').trim()
  // level-name is a relative folder; refuse anything that would leave the server folder
  if (!name || /(^|[\\/])\.\.([\\/]|$)/.test(name) || /^[\\/]|^[a-z]:/i.test(name)) throw new Error(t("Странное значение level-name в server.properties: {0}", name))
  return name
}

export interface ImportOptions {
  serverDir: string
  serverVersion: string
  bukkit: boolean
  /** A world folder or a .zip with one. */
  source: string
  /** Allow a world from a newer Minecraft version (it will not load). */
  force?: boolean
}

export async function importWorld(o: ImportOptions): Promise<WorldImportResult> {
  const isZip = /\.zip$/i.test(o.source)
  const tmp = join(o.serverDir, `.bp-import-${Date.now()}`)
  try {
    let src: string | null
    if (isZip) {
      await mkdir(tmp, { recursive: true })
      await extractZipSafe(o.source, tmp)
      src = await findLevelDir(tmp)
    } else src = existsSync(join(o.source, 'level.dat')) ? o.source : await findLevelDir(o.source)
    if (!src) throw new Error(t("Это не мир Minecraft: не найден файл level.dat"))
    const info = await readLevel(src)
    if (!info.version && !(await readFile(join(src, 'level.dat')).then((b) => parseNbt(b)).catch(() => null))) throw new Error(t("level.dat повреждён — мир не прочитать"))
    if (info.version && compareVersions(info.version, o.serverVersion) > 0 && !o.force)
      throw new Error(t("[NEWER] Мир из Minecraft {0}, а сервер — {1}. Более новый мир на старом сервере не откроется. Обновите сервер до {0}.", info.version, o.serverVersion))
    const level = await levelName(o.serverDir)
    const target = resolve(o.serverDir, level)
    if (resolve(src) === target) throw new Error(t("Это и есть мир сервера"))
    await rm(target, { recursive: true, force: true })
    if (o.bukkit) {
      await rm(`${target}_nether`, { recursive: true, force: true })
      await rm(`${target}_the_end`, { recursive: true, force: true })
    }
    await cp(src, target, { recursive: true, filter: (p) => basename(p) !== 'session.lock' })
    return {
      name: info.name || basename(src),
      version: info.version,
      upgraded: !!info.version && compareVersions(info.version, o.serverVersion) < 0,
      sizeMB: Math.round((await dirSize(target)) / 1024 / 1024)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

/** Files of the server world laid out as a singleplayer save (DIM-1/DIM1 inside), under `root/`. */
export async function worldFiles(serverDir: string, root: string): Promise<ZipSource[]> {
  const level = await levelName(serverDir)
  const dir = join(serverDir, level)
  if (!existsSync(join(dir, 'level.dat'))) throw new Error(t("У сервера ещё нет мира — запустите его хотя бы раз"))
  const skip = (rel: string) => /(^|\/)session\.lock$/.test(rel)
  const files = await walkFiles(dir, root, skip)
  for (const [suffix, dim] of [
    ['_nether', 'DIM-1'],
    ['_the_end', 'DIM1']
  ] as const) {
    const extra = join(`${dir}${suffix}`, dim)
    if (existsSync(extra) && !files.some((f) => f.name.startsWith(`${root}/${dim}/`))) files.push(...(await walkFiles(extra, `${root}/${dim}`, skip)))
  }
  return files
}

export function safeFolderName(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '').replace(/^\.+/, '').trim().slice(0, 60) || 'world'
}

export async function exportWorldZip(serverDir: string, worldName: string, outZip: string): Promise<number> {
  const files = await worldFiles(serverDir, safeFolderName(worldName))
  const partial = `${outZip}.partial`
  try {
    await createZip(partial, files)
    await rename(partial, outZip)
  } catch (e) {
    await rm(partial, { force: true })
    throw e
  }
  return files.reduce((a, f) => a + f.size, 0)
}

/** Copies the server world into a launcher saves folder, never overwriting an existing save. */
export async function exportWorldToSaves(serverDir: string, worldName: string, savesDir: string): Promise<string> {
  const base = safeFolderName(worldName)
  let name = base
  for (let i = 2; existsSync(join(savesDir, name)); i++) name = `${base} (${i})`
  const files = await worldFiles(serverDir, name)
  for (const f of files) {
    const dest = join(savesDir, ...f.name.split('/'))
    await mkdir(join(dest, '..'), { recursive: true })
    await cp(f.abs, dest)
  }
  return join(savesDir, name)
}
