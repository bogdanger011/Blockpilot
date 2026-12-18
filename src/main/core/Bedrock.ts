// Bedrock players (phones, consoles, Windows 10/11 edition) in one click: Geyser translates the Bedrock
// protocol, Floodgate lets them in without a Java account.
// Plugin servers get the newest Geyser-Spigot + Floodgate-Spigot from GeyserMC's own download API (sha256),
// because Bedrock clients update every few weeks and old Geyser builds stop accepting them; ViaVersion is
// added when the server is older than the Java version Geyser speaks. Fabric/NeoForge builds are tied to
// the Minecraft version and come from Modrinth.
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BedrockStatus, ServerType } from '@shared/types'
import { isPluginServer } from '@shared/minecraft'
import type { ModManager, ModServerRef } from './ModManager'
import { downloadFile, getJson } from './http'
import { geyserPort } from './NetworkHelper'
import { compareVersions } from './WorldTransfer'
import { t } from '@shared/i18n'

const GEYSER_API = 'https://download.geysermc.org/v2/projects'
const MODRINTH = 'https://api.modrinth.com/v2'

const GEYSER_JAR = /geyser/i
const FLOODGATE_JAR = /floodgate/i
const VIA_JAR = /^viaversion/i

export function bedrockSupport(type: ServerType): { ok: true; kind: 'plugins' | 'mods' } | { ok: false; reason: string } {
  if (isPluginServer(type)) return { ok: true, kind: 'plugins' }
  if (type === 'fabric' || type === 'quilt' || type === 'neoforge') return { ok: true, kind: 'mods' }
  if (type === 'forge') return { ok: false, reason: t("Geyser не работает на Forge. Для Bedrock-друзей нужен сервер Paper, Fabric или NeoForge.") }
  return { ok: false, reason: t("На чистом Vanilla плагины не ставятся. Создайте сервер Paper той же версии — мир можно перенести, и Bedrock включится одной кнопкой.") }
}

async function jars(dir: string): Promise<string[]> {
  return existsSync(dir) ? (await readdir(dir)).filter((f) => /\.jar$/i.test(f)) : []
}

function folderOf(type: ServerType): 'plugins' | 'mods' {
  return isPluginServer(type) ? 'plugins' : 'mods'
}

/** Geyser config paths per platform (created on the first start). */
export function geyserConfigs(serverDir: string): string[] {
  return [
    join(serverDir, 'plugins', 'Geyser-Spigot', 'config.yml'),
    join(serverDir, 'config', 'Geyser-Fabric', 'config.yml'),
    join(serverDir, 'config', 'Geyser-NeoForge', 'config.yml')
  ]
}

/** With Floodgate installed Bedrock players must not need a Java account: auth-type floodgate. */
export async function ensureFloodgateAuth(serverDir: string): Promise<boolean> {
  const all = [...(await jars(join(serverDir, 'plugins'))), ...(await jars(join(serverDir, 'mods')))]
  if (!all.some((f) => FLOODGATE_JAR.test(f))) return false
  let changed = false
  for (const cfg of geyserConfigs(serverDir)) {
    if (!existsSync(cfg)) continue
    const text = await readFile(cfg, 'utf8')
    const next = text.replace(/^([ \t]*auth-type:[ \t]*)(online|offline)\b/m, '$1floodgate')
    if (next !== text) {
      await writeFile(cfg, next, 'utf8')
      changed = true
    }
  }
  return changed
}

export async function bedrockStatus(ref: ModServerRef): Promise<BedrockStatus> {
  const support = bedrockSupport(ref.type)
  const dir = join(ref.dir, folderOf(ref.type))
  const list = await jars(dir)
  const geyser = list.some((f) => GEYSER_JAR.test(f))
  const floodgate = list.some((f) => FLOODGATE_JAR.test(f))
  let outdated: BedrockStatus['outdated']
  const jar = list.find((f) => GEYSER_JAR.test(f))
  if (support.ok && support.kind === 'mods' && jar) {
    const installed = /(\d+\.\d+\.\d+)/.exec(jar)?.[1]
    const latest = await latestGeyser().catch(() => undefined)
    if (installed && latest && compareVersions(installed, latest) < 0) outdated = { installed, latest }
  }
  return {
    outdated,
    failed: geyser ? await geyserFailed(ref.dir) : undefined,
    supported: support.ok,
    reason: support.ok ? undefined : support.reason,
    geyser,
    floodgate,
    port: geyser ? ((await geyserPort(ref.dir)) ?? 19132) : 19132,
    configured: geyserConfigs(ref.dir).some((p) => existsSync(p))
  }
}

/**
 * Did Geyser fail to start in the last run? Paper/Spigot keep the server up and only log the plugin's
 * failure, so Bedrock players just cannot connect while everything looks fine.
 */
export function parseGeyserFailure(log: string): { version: boolean } | undefined {
  const at = log.search(/Error occurred while enabling Geyser-\w+|Geyser[^\n]{0,80}(?:failed to start|could not be loaded|Encountered an unexpected exception)/i)
  if (at < 0) return undefined
  // a missing Minecraft class or method = Geyser is older than this Minecraft version
  const version = /(?:ClassNotFoundException|NoClassDefFoundError|NoSuchMethodError|NoSuchFieldError)[^\n]*net\.minecraft/.test(log.slice(at, at + 20_000))
  return { version }
}

async function geyserFailed(serverDir: string): Promise<{ version: boolean } | undefined> {
  try {
    const log = await readFile(join(serverDir, 'logs', 'latest.log'), 'utf8')
    return parseGeyserFailure(log.slice(-2_000_000))
  } catch {
    return undefined
  }
}

let latestCache: { at: number; version: string } | null = null
async function latestGeyser(): Promise<string> {
  if (latestCache && Date.now() - latestCache.at < 3600_000) return latestCache.version
  const b = await getJson<{ version: string }>(`${GEYSER_API}/geyser/versions/latest/builds/latest`)
  latestCache = { at: Date.now(), version: b.version }
  return b.version
}

interface GeyserBuild {
  version: string
  build: number
  downloads: Record<string, { name: string; sha256: string }>
}

async function installFromGeyserApi(project: 'geyser' | 'floodgate', platform: string, dir: string, pattern: RegExp): Promise<string> {
  const b = await getJson<GeyserBuild>(`${GEYSER_API}/${project}/versions/latest/builds/latest`)
  const d = b.downloads[platform]
  if (!d || !/^[0-9a-f]{64}$/i.test(d.sha256)) throw new Error(t("GeyserMC не отдал файл для {0}", platform))
  const name = `${project === 'geyser' ? 'Geyser-Spigot' : 'floodgate-spigot'}-${b.version}-b${b.build}.jar`
  // replace older copies instead of piling up two Geysers
  for (const f of await jars(dir)) if (pattern.test(f) && f !== name) await rm(join(dir, f), { force: true })
  await downloadFile(`${GEYSER_API}/${project}/versions/${encodeURIComponent(b.version)}/builds/${b.build}/downloads/${platform}`, join(dir, name), {
    hash: { algorithm: 'sha256', expected: d.sha256 }
  })
  return name
}

/** Geyser-Spigot speaks only the newest Java protocol; older servers need ViaVersion. True if this is the newest. */
async function geyserSpeaks(version: string): Promise<boolean> {
  const params = new URLSearchParams({ loaders: JSON.stringify(['paper']) })
  const v = await getJson<{ game_versions: string[] }[]>(`${MODRINTH}/project/geyser/version?${params}`)
  const newest = (v[0]?.game_versions ?? []).filter((g) => /^\d+\.\d+(\.\d+)?$/.test(g)).sort(compareVersions).pop()
  return !newest || compareVersions(version, newest) >= 0
}

/** Installs Geyser + Floodgate (and ViaVersion if needed). Returns the installed file names. */
export async function installBedrock(ref: ModServerRef, mods: ModManager): Promise<string[]> {
  const support = bedrockSupport(ref.type)
  if (!support.ok) throw new Error(support.reason)
  if (ref.isRunning()) throw new Error(t("Остановите сервер — плагины подхватятся при следующем запуске"))
  const dir = join(ref.dir, folderOf(ref.type))
  await mkdir(dir, { recursive: true })
  const out: string[] = []
  if (support.kind === 'plugins') {
    out.push(await installFromGeyserApi('geyser', 'spigot', dir, GEYSER_JAR))
    out.push(await installFromGeyserApi('floodgate', 'spigot', dir, FLOODGATE_JAR))
    const hasVia = (await jars(dir)).some((f) => VIA_JAR.test(f))
    if (!hasVia && !(await geyserSpeaks(ref.version).catch(() => true))) out.push(...(await mods.installModrinth(ref, 'viaversion')))
  } else {
    const has = await jars(dir)
    if (!has.some((f) => GEYSER_JAR.test(f))) {
      try {
        out.push(...(await mods.installModrinth(ref, 'geyser')))
      } catch {
        throw new Error(t("Для {0} {1} нет сборки Geyser. Bedrock работает на свежих версиях Minecraft — например, 1.21.x.", ref.type, ref.version))
      }
    }
    if (!has.some((f) => FLOODGATE_JAR.test(f))) out.push(...(await mods.installModrinth(ref, 'floodgate')))
  }
  await ensureFloodgateAuth(ref.dir)
  return out
}
