// Extra tools for a server: spark (what lags), Chunky (pre-generate the world), BlueMap (web map),
// resetting the Nether/End, and mirroring backups to a synced folder (Яндекс Диск, Google Drive, OneDrive).
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ServerToolsStatus, ToolId } from '@shared/types'
import { readPropertiesFile } from './ConfigParser'
import { t } from '@shared/i18n'

/** Modrinth project slugs; each has builds for Fabric, Forge, NeoForge and Paper. */
export const TOOL_PROJECTS: Record<ToolId, string> = { spark: 'spark', chunky: 'chunky', bluemap: 'bluemap' }

const JAR_PATTERNS: Record<ToolId, RegExp> = { spark: /^spark[-_.]/i, chunky: /^chunky[-_.]/i, bluemap: /^bluemap[-_.]/i }

async function jarsIn(dir: string): Promise<string[]> {
  return existsSync(dir) ? (await readdir(dir)).filter((f) => /\.jar$/i.test(f)) : []
}

export async function installedTools(serverDir: string): Promise<Record<ToolId, boolean>> {
  const jars = [...(await jarsIn(join(serverDir, 'mods'))), ...(await jarsIn(join(serverDir, 'plugins')))]
  const has = (id: ToolId) => jars.some((j) => JAR_PATTERNS[id].test(j))
  return { spark: has('spark'), chunky: has('chunky'), bluemap: has('bluemap') }
}

/** BlueMap config: mods → config/bluemap, plugins → plugins/BlueMap. */
function bluemapCore(serverDir: string): string | null {
  for (const p of [join(serverDir, 'config', 'bluemap', 'core.conf'), join(serverDir, 'plugins', 'BlueMap', 'core.conf')]) if (existsSync(p)) return p
  return null
}

/** Dimension folders: Bukkit-style servers keep world_nether/world_the_end, the rest world/DIM-1 and world/DIM1. */
export async function dimensionDirs(serverDir: string): Promise<{ nether: string; end: string }> {
  const props = await readPropertiesFile(join(serverDir, 'server.properties')).catch(() => ({}) as Record<string, string>)
  const level = (props as Record<string, string>)['level-name'] || 'world'
  const bukkitNether = join(serverDir, `${level}_nether`)
  const bukkitEnd = join(serverDir, `${level}_the_end`)
  return {
    nether: existsSync(bukkitNether) ? bukkitNether : join(serverDir, level, 'DIM-1'),
    end: existsSync(bukkitEnd) ? bukkitEnd : join(serverDir, level, 'DIM1')
  }
}

export async function toolsStatus(serverDir: string): Promise<ServerToolsStatus> {
  const installed = await installedTools(serverDir)
  const core = bluemapCore(serverDir)
  const accepted = core ? /^\s*accept-download\s*:\s*true/m.test(await readFile(core, 'utf8')) : false
  const dims = await dimensionDirs(serverDir)
  return {
    installed,
    bluemapNeedsAccept: installed.bluemap && !!core && !accepted,
    bluemapPort: 8100,
    netherExists: existsSync(dims.nether),
    endExists: existsSync(dims.end)
  }
}

/** BlueMap downloads Minecraft's client assets only after the owner agrees (its config says so). */
export async function acceptBluemapDownload(serverDir: string): Promise<void> {
  const core = bluemapCore(serverDir)
  if (!core) throw new Error(t("Запустите сервер один раз — BlueMap создаст свои настройки"))
  const text = await readFile(core, 'utf8')
  await writeFile(core, /accept-download\s*:/.test(text) ? text.replace(/accept-download\s*:\s*\w+/, 'accept-download: true') : `accept-download: true\n${text}`, 'utf8')
}

const RE_SPARK_URL = /https:\/\/spark\.lucko\.me\/[A-Za-z0-9]+/
export function sparkUrl(line: string): string | null {
  return RE_SPARK_URL.exec(line)?.[0] ?? null
}

/** "[Chunky] Task running for minecraft:overworld. Processed: 1234 chunks (12.34%), ETA: 0:10:00, Rate: 50.0 cps" */
export function chunkyProgress(line: string): { percent: number; eta?: string; done: boolean } | null {
  if (/Task finished for/i.test(line)) return { percent: 100, done: true }
  const m = /Processed:\s*[\d,]+\s*chunks\s*\((\d+(?:[.,]\d+)?)%\)(?:,\s*ETA:\s*([\d:]+))?/i.exec(line)
  return m ? { percent: Number(m[1].replace(',', '.')), eta: m[2], done: false } : null
}

export function chunkyCommands(action: 'start' | 'pause' | 'continue' | 'cancel', radius = 2000): string[] {
  switch (action) {
    case 'start':
      return ['chunky world minecraft:overworld', 'chunky center 0 0', `chunky radius ${Math.max(100, Math.min(20000, Math.round(radius)))}`, 'chunky start']
    case 'pause':
      return ['chunky pause']
    case 'continue':
      return ['chunky continue']
    case 'cancel':
      return ['chunky cancel', 'chunky confirm']
  }
}

/** Copies backups that are not in the mirror yet (keeps the same <server>/<auto|manual>/file layout). */
export async function mirrorBackups(backupRoot: string, serverId: string, serverName: string, mirrorRoot: string): Promise<number> {
  let copied = 0
  const safeName = serverName.replace(/[<>:"/\\|?*]+/g, '').trim() || serverId
  for (const kind of ['auto', 'manual']) {
    const src = join(backupRoot, serverId, kind)
    if (!existsSync(src)) continue
    const dst = join(mirrorRoot, safeName, kind)
    await mkdir(dst, { recursive: true })
    const names = (await readdir(src)).filter((f) => f.endsWith('.zip'))
    // auto backups rotate: drop mirrored ones that are gone from the source too
    if (kind === 'auto') for (const old of await readdir(dst)) if (old.endsWith('.zip') && !names.includes(old)) await rm(join(dst, old), { force: true })
    for (const f of names) {
      const target = join(dst, basename(f))
      const s = await stat(join(src, f))
      if (existsSync(target) && (await stat(target)).size === s.size) continue
      await copyFile(join(src, f), target)
      copied++
    }
  }
  return copied
}
