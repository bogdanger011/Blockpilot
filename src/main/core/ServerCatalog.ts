// Downloads server software for the "Create new server" wizard.
// Vanilla (Mojang), Paper (PaperMC Fill v3), Purpur, Fabric (meta.fabricmc.net), NeoForge (installer).
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CatalogType, CatalogVersion, ServerType } from '@shared/types'
import { compareMcVersions } from '@shared/minecraft'
import { downloadFile, getJson, getText } from './http'
import { findArgsFile } from './ServerDetector'
import { t } from '@shared/i18n'
import { javaEnv } from './javaEnv'

interface MojangManifest {
  versions: { id: string; type: string; url: string }[]
}

let manifestCache: { at: number; data: MojangManifest } | null = null
async function mojangManifest(): Promise<MojangManifest> {
  if (manifestCache && Date.now() - manifestCache.at < 10 * 60_000) return manifestCache.data
  const data = await getJson<MojangManifest>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')
  manifestCache = { at: Date.now(), data }
  return data
}

/** Java major required by a Minecraft version according to Mojang metadata. */
export async function mojangJavaMajor(version: string): Promise<number | null> {
  try {
    const m = await mojangManifest()
    const v = m.versions.find((x) => x.id === version)
    if (!v) return null
    const meta = await getJson<{ javaVersion?: { majorVersion: number } }>(v.url)
    return meta.javaVersion?.majorVersion ?? null
  } catch {
    return null
  }
}

function neoforgeToMc(v: string): string {
  const p = v.split('.')
  if (Number(p[0]) >= 26) return p[2] === '0' ? `${p[0]}.${p[1]}` : `${p[0]}.${p[1]}.${p[2]}`
  return p[1] === '0' ? `1.${p[0]}` : `1.${p[0]}.${p[1]}`
}

async function neoforgeVersions(): Promise<string[]> {
  const d = await getJson<{ versions: string[] }>(
    'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge'
  )
  return d.versions.filter((v) => /^\d+\.\d+\.\d+(\.\d+)?$/.test(v))
}

interface ForgePromos {
  promos: Record<string, string>
}

let forgeCache: { at: number; promos: Record<string, string>; versions: string[] } | null = null
async function forgeData(): Promise<{ promos: Record<string, string>; versions: string[] }> {
  if (forgeCache && Date.now() - forgeCache.at < 10 * 60_000) return forgeCache
  const [promos, xml] = await Promise.all([
    getJson<ForgePromos>('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'),
    getText('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml')
  ])
  const versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1])
  forgeCache = { at: Date.now(), promos: promos.promos, versions }
  return forgeCache
}

/**
 * Full Forge maven version for a Minecraft version, e.g. "1.20.1-47.4.28" or the legacy
 * "1.7.10-10.13.4.1614-1.7.10". Recommended build first, latest otherwise.
 */
export function resolveForgeVersion(mc: string, promos: Record<string, string>, mavenVersions: string[]): string | null {
  const build = promos[`${mc}-recommended`] ?? promos[`${mc}-latest`]
  if (!build) return null
  const base = `${mc}-${build}`
  return mavenVersions.find((v) => v === base) ?? mavenVersions.find((v) => v.startsWith(`${base}-`)) ?? base
}

const isUnstable = (v: string) => /-(pre|rc|snapshot)|^\d\dw\d\d|-beta|-alpha/i.test(v)

/** Versions offered by the wizard. `includeUnstable` adds snapshots / pre-releases / release candidates. */
export async function catalogVersions(type: CatalogType, includeUnstable = false): Promise<CatalogVersion[]> {
  switch (type) {
    case 'vanilla': {
      const m = await mojangManifest()
      return m.versions
        .filter((v) => (v.type === 'release' && compareMcVersions(v.id, '1.2.5') >= 0) || (includeUnstable && v.type === 'snapshot'))
        .map((v) => ({ id: v.id, stable: v.type === 'release' }))
    }
    case 'paper': {
      const d = await getJson<{ versions: Record<string, string[]> }>('https://fill.papermc.io/v3/projects/paper')
      return Object.values(d.versions)
        .flat()
        .filter((v) => includeUnstable || !/-/.test(v))
        .map((id) => ({ id, stable: !/-/.test(id) }))
    }
    case 'purpur': {
      const d = await getJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur')
      return [...d.versions].reverse().map((id) => ({ id, stable: true }))
    }
    case 'fabric': {
      const d = await getJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/game')
      return d.filter((v) => v.stable || includeUnstable).map((v) => ({ id: v.version, stable: v.stable }))
    }
    case 'forge': {
      const { promos } = await forgeData()
      const mcs = [...new Set(Object.keys(promos).map((k) => k.replace(/-(latest|recommended)$/, '')))]
        .filter((v) => includeUnstable || !isUnstable(v))
        .filter((v) => compareMcVersions(v, '1.5.2') >= 0)
      mcs.sort((a, b) => compareMcVersions(b, a) || b.localeCompare(a))
      return mcs.map((id) => ({ id, stable: !!promos[`${id}-recommended`] }))
    }
    case 'neoforge': {
      const versions = await neoforgeVersions()
      const mc = [...new Set(versions.map(neoforgeToMc))]
      mc.sort((a, b) => compareMcVersions(b, a))
      return mc.map((id) => ({ id, stable: true }))
    }
  }
}

/** The official installers download dozens of files and give up on the first broken connection. */
export const isDownloadFailure = (output: string): boolean => /invalid checksum|failed to download|download(?:ing)? .*failed|libraries? failed|SocketException|SocketTimeout|UnknownHost|SSLException|Connection reset|timed out|Premature EOF/i.test(output)

/** Runs an installer; after a broken download once more: it keeps the files it already has. */
async function runInstaller(javaPath: string, installer: string, dir: string, label: string, onProgress: Progress, args?: string[]): Promise<void> {
  try {
    await runInstallerOnce(javaPath, installer, dir, label, onProgress, args)
  } catch (err) {
    if (!isDownloadFailure((err as Error).message)) throw err
    onProgress(t("{0}: связь прервалась, пробую ещё раз…", label))
    await new Promise((r) => setTimeout(r, 2000))
    await runInstallerOnce(javaPath, installer, dir, label, onProgress, args)
  }
}

/** Runs an installer jar (`--installServer`) and streams its last output line as progress. */
function runInstallerOnce(javaPath: string, installer: string, dir: string, label: string, onProgress: Progress, args: string[] = ['--installServer']): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const p = spawn(javaPath || 'java', ['-jar', installer, ...args], { cwd: dir, windowsHide: true, env: javaEnv() })
    let tail = ''
    const onOut = (d: Buffer) => {
      tail = (tail + d.toString()).slice(-4000)
      const last = tail.trim().split('\n').pop()
      if (last) onProgress(`${label}: ${last.slice(0, 110)}`)
    }
    p.stdout.on('data', onOut)
    p.stderr.on('data', onOut)
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(t("Установщик {0} завершился с кодом {1}:\n{2}", label, code, tail.slice(-800))))))
  })
}

/**
 * Installs Forge or NeoForge into a game folder (.minecraft) with the official installer's client mode.
 * Returns the version id it created (e.g. "1.20.1-forge-47.3.0", "neoforge-21.1.77").
 */
export async function installClientLoader(type: 'forge' | 'neoforge', mcVersion: string, loaderVersion: string, mcDir: string, javaPath: string, workDir: string, onProgress: Progress): Promise<string> {
  const full = type === 'forge' ? `${mcVersion}-${loaderVersion}` : loaderVersion
  const url =
    type === 'forge'
      ? `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`
      : `https://maven.neoforged.net/releases/net/neoforged/neoforge/${full}/neoforge-${full}-installer.jar`
  const installer = join(workDir, `${type}-${full}-installer.jar`)
  await downloadFile(url, installer, { hash: await mavenSha1(url), onProgress: pct(onProgress, type === 'forge' ? 'Forge' : 'NeoForge') })
  await runInstaller(javaPath, installer, workDir, type === 'forge' ? 'Forge' : 'NeoForge', onProgress, ['--installClient', mcDir])
  return type === 'forge' ? `${mcVersion}-forge-${loaderVersion}` : `neoforge-${loaderVersion}`
}

/** Maven repositories publish "<file>.sha1" next to every artifact. */
async function mavenSha1(url: string): Promise<{ algorithm: 'sha1'; expected: string } | undefined> {
  try {
    const text = (await getText(`${url}.sha1`)).trim().split(/\s+/)[0]
    return /^[0-9a-f]{40}$/i.test(text) ? { algorithm: 'sha1', expected: text } : undefined
  } catch {
    return undefined
  }
}

export interface InstallResult {
  jarFile: string
  type: ServerType
  version: string
}

type Progress = (phase: string, progress?: number) => void

function pct(onProgress: Progress, phase: string) {
  return (received: number, total: number) => onProgress(phase, total > 0 ? received / total : undefined)
}

/** Downloads/installs server software into `dir`. */
export async function installServerSoftware(
  type: CatalogType,
  version: string,
  dir: string,
  javaPath: string,
  onProgress: Progress,
  /** Exact loader build (Fabric loader / Forge / NeoForge version) — used by modpacks. */
  opts: { loaderVersion?: string } = {}
): Promise<InstallResult> {
  await mkdir(dir, { recursive: true })
  switch (type) {
    case 'vanilla': {
      onProgress(t("Получение метаданных Mojang…"))
      const m = await mojangManifest()
      const v = m.versions.find((x) => x.id === version)
      if (!v) throw new Error(t("Версия {0} не найдена", version))
      const meta = await getJson<{ downloads: { server?: { url: string; sha1: string } } }>(v.url)
      if (!meta.downloads.server) throw new Error(t("Для {0} нет серверного jar", version))
      await downloadFile(meta.downloads.server.url, join(dir, 'server.jar'), {
        hash: { algorithm: 'sha1', expected: meta.downloads.server.sha1 },
        onProgress: pct(onProgress, t("Загрузка server.jar"))
      })
      return { jarFile: 'server.jar', type: 'vanilla', version }
    }
    case 'paper': {
      onProgress(t("Получение сборки Paper…"))
      const b = await getJson<{
        id: number
        downloads: Record<string, { name: string; url: string; checksums: { sha256: string } }>
      }>(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds/latest`)
      const dl = b.downloads['server:default']
      if (!dl) throw new Error(t("Нет файла server:default в сборке Paper"))
      await downloadFile(dl.url, join(dir, dl.name), {
        hash: { algorithm: 'sha256', expected: dl.checksums.sha256 },
        onProgress: pct(onProgress, t("Загрузка {0}", dl.name))
      })
      return { jarFile: dl.name, type: 'paper', version }
    }
    case 'purpur': {
      const name = `purpur-${version}.jar`
      const build = await getJson<{ build: string; md5?: string }>(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/latest`)
      await downloadFile(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/${encodeURIComponent(build.build)}/download`, join(dir, name), {
        hash: build.md5 ? { algorithm: 'md5', expected: build.md5 } : undefined,
        onProgress: pct(onProgress, t("Загрузка {0}", name))
      })
      return { jarFile: name, type: 'purpur', version }
    }
    case 'fabric': {
      onProgress(t("Получение версий Fabric…"))
      const loaders = await getJson<{ version: string; stable: boolean }[]>('https://meta.fabricmc.net/v2/versions/loader')
      const installers = await getJson<{ version: string; stable: boolean }[]>(
        'https://meta.fabricmc.net/v2/versions/installer'
      )
      const loader = (opts.loaderVersion && loaders.find((l) => l.version === opts.loaderVersion)) || loaders.find((l) => l.stable) || loaders[0]
      const installer = installers.find((i) => i.stable) ?? installers[0]
      const url = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(version)}/${loader.version}/${installer.version}/server/jar`
      await downloadFile(url, join(dir, 'fabric-server-launch.jar'), {
        onProgress: pct(onProgress, t("Загрузка Fabric launcher"))
      })
      await mkdir(join(dir, 'mods'), { recursive: true })
      return { jarFile: 'fabric-server-launch.jar', type: 'fabric', version }
    }
    case 'forge': {
      onProgress(t("Поиск сборки Forge…"))
      const { promos, versions } = await forgeData()
      const wanted = opts.loaderVersion ? `${version}-${opts.loaderVersion}` : undefined
      const full = wanted && versions.includes(wanted) ? wanted : resolveForgeVersion(version, promos, versions)
      if (!full) throw new Error(t("Forge для {0} не найден", version))
      const installer = join(dir, `forge-${full}-installer.jar`)
      const forgeUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`
      await downloadFile(forgeUrl, installer, {
        hash: await mavenSha1(forgeUrl),
        onProgress: pct(onProgress, t("Загрузка установщика Forge {0}", full))
      })
      onProgress(t("Установка Forge (скачивание библиотек, 1–3 минуты)…"))
      await runInstaller(javaPath, installer, dir, 'Forge', onProgress)
      await rm(installer, { force: true })
      await rm(`${installer}.log`, { force: true })
      await mkdir(join(dir, 'mods'), { recursive: true })
      // 1.17+: @libraries/.../win_args.txt ; older: forge-<ver>(-universal).jar in the root
      const args = await findArgsFile(dir)
      if (args) return { jarFile: args.file, type: 'forge', version }
      const jar = await findForgeJar(dir, full)
      if (!jar) throw new Error(t("Forge установлен, но jar для запуска не найден"))
      return { jarFile: jar, type: 'forge', version }
    }
    case 'neoforge': {
      onProgress(t("Поиск сборки NeoForge…"))
      const all = (await neoforgeVersions()).filter((v) => neoforgeToMc(v) === version)
      const nf = (opts.loaderVersion && all.find((v) => v === opts.loaderVersion)) || all[all.length - 1]
      if (!nf) throw new Error(t("NeoForge для {0} не найден", version))
      const installer = join(dir, `neoforge-${nf}-installer.jar`)
      const nfUrl = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${nf}/neoforge-${nf}-installer.jar`
      await downloadFile(nfUrl, installer, { hash: await mavenSha1(nfUrl), onProgress: pct(onProgress, t("Загрузка установщика NeoForge")) })
      onProgress(t("Установка NeoForge (может занять пару минут)…"))
      await runInstaller(javaPath, installer, dir, 'NeoForge', onProgress)
      await rm(installer, { force: true })
      await rm(`${installer}.log`, { force: true })
      await mkdir(join(dir, 'mods'), { recursive: true })
      const args = await findArgsFile(dir)
      if (!args) throw new Error(t("Не найден файл аргументов запуска NeoForge"))
      return { jarFile: args.file, type: 'neoforge', version }
    }
  }
}

/** Legacy Forge (≤1.16.5) leaves forge-<full>.jar or forge-<full>-universal.jar next to the vanilla jar. */
export async function findForgeJar(dir: string, full: string): Promise<string | null> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => /^forge-.*\.jar$/i.test(f) && !/installer/i.test(f))
  const preferred = [`forge-${full}.jar`, `forge-${full}-universal.jar`, `forge-${full}-server.jar`, `forge-${full}-shim.jar`]
  return preferred.find((p) => files.includes(p)) ?? files.find((f) => f.includes(full)) ?? files[0] ?? null
}

export async function writeEula(dir: string): Promise<void> {
  await writeFile(
    join(dir, 'eula.txt'),
    `#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\n#Accepted via BlockPilot ${new Date().toISOString()}\neula=true\n`,
    'utf8'
  )
}

export async function isEulaAccepted(dir: string): Promise<boolean> {
  const f = join(dir, 'eula.txt')
  if (!existsSync(f)) return false
  const { readFile } = await import('node:fs/promises')
  return /^\s*eula\s*=\s*true\s*$/im.test(await readFile(f, 'utf8'))
}
