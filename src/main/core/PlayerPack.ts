// «Сборка для игроков»: puts the server's modpack into the player's own Minecraft. A separate version and
// game folder (.minecraft/versions/BlockPilot-<pack>) with the loader and every mod of the pack — the
// client-only ones too — plus a profile in the official launcher and the server in the multiplayer list.
// The player's own worlds and mods are never touched. The game is started from their launcher, not from us.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CatalogType } from '@shared/types'
import { getJson } from './http'
import { installMrpack } from './Modpack'
import { installCurseForgePack, type ManualMod } from './CurseForgeModpack'
import { installClientLoader } from './ServerCatalog'
import { readNbtTree, writeNbtTree, type CompoundTag, type Tag } from './NbtTree'
import { t } from '@shared/i18n'

/** The game folder the official launcher and TLauncher use. */
export function minecraftDir(): string {
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), '.minecraft')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'minecraft')
  return join(homedir(), '.minecraft')
}

const CYRILLIC: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g'
}

/**
 * "All the Mods 10" → "All-the-Mods-10", "Тест FO" → "Test-FO": a safe folder and version name. Cyrillic is
 * spelled in Latin letters; whatever else is dropped gets a short hash, so two packs never share a folder.
 */
export function packSlug(name: string): string {
  const latin = [...name.normalize('NFC')].map((ch) => {
    const low = ch.toLowerCase()
    const tr = CYRILLIC[low]
    if (tr === undefined) return ch
    return ch !== low && tr ? tr[0].toUpperCase() + tr.slice(1) : tr
  }).join('')
  const ascii = latin.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  const slug = ascii.replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, '-').slice(0, 48)
  // something was lost (CJK, emoji…) or nothing is left: a short hash keeps names apart
  const lost = ascii.replace(/[\w\s.-]/g, '').replace(/[«»"'!?:;,()[\]{}+&|/\\#@*~^%$=<>`—–]/g, '').length > 0
  if (slug && !lost) return slug
  return `${slug || 'pack'}-${createHash('sha1').update(name).digest('hex').slice(0, 6)}`
}

export interface PlayerInstallInput {
  mcDir: string
  /** The pack file: .mrpack, or a CurseForge .zip. */
  packPath: string
  name: string
  loader: CatalogType
  mcVersion: string
  loaderVersion?: string
  /** Added to the multiplayer list. */
  server?: { name: string; address: string }
  memoryGB: number
  /** Java for the Forge/NeoForge installer. */
  javaPath: string
  /** CurseForge packs: the key and the project id (to look the mods up). */
  curseforge?: { key: string; modId: string }
}

export interface PlayerInstallResult {
  versionId: string
  profileName: string
  gameDir: string
  manual: ManualMod[]
  /** TLauncher is installed: the version shows up in its list too. */
  tlauncher: boolean
  /** …and its mods load there (Fabric reads them through fabric.addMods; Forge/NeoForge need the official launcher). */
  tlauncherMods: boolean
}

/** TLauncher keeps one game folder for every version; its files sit in .minecraft. */
export const hasTLauncher = (mcDir: string) => existsSync(join(mcDir, 'TlauncherProfiles.json')) || existsSync(join(mcDir, 'TLauncher.exe'))

/** Writes a file through a temp copy, so a crash never leaves a half-written launcher file. */
async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  // a fresh name each time, created exclusively: nothing else can have put a file there first
  const tmp = `${path}.${randomBytes(6).toString('hex')}.blockpilot-tmp`
  await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
  await rename(tmp, path)
}

/** The loader's own version json (Fabric/Quilt from their meta servers, Forge/NeoForge from their installer). */
async function loaderVersionJson(o: PlayerInstallInput, work: string, onProgress: (phase: string, p?: number) => void): Promise<Record<string, unknown>> {
  const lv = o.loaderVersion
  if (o.loader === 'fabric') {
    if (!lv) throw new Error(t('В сборке не указана версия загрузчика'))
    onProgress('Fabric…')
    return getJson<Record<string, unknown>>(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(o.mcVersion)}/${encodeURIComponent(lv)}/profile/json`)
  }
  if (o.loader === 'forge' || o.loader === 'neoforge') {
    if (!lv) throw new Error(t('В сборке не указана версия загрузчика'))
    // the installer refuses to run without a launcher profile file
    const profiles = join(o.mcDir, 'launcher_profiles.json')
    await writeFile(profiles, JSON.stringify({ profiles: {} }, null, 2), { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e
    })
    const id = await installClientLoader(o.loader, o.mcVersion, lv, o.mcDir, o.javaPath, work, onProgress)
    const file = join(o.mcDir, 'versions', id, `${id}.json`)
    if (!existsSync(file)) throw new Error(t('Установщик {0} не создал версию {1}', o.loader === 'forge' ? 'Forge' : 'NeoForge', id))
    return JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  }
  // vanilla pack: the game itself, only with our folder and profile
  return { inheritsFrom: o.mcVersion, type: 'release' }
}

/** Adds (or updates) the server in the game's multiplayer list (servers.dat). */
export async function addToServerList(gameDir: string, name: string, address: string): Promise<void> {
  const file = join(gameDir, 'servers.dat')
  let root: CompoundTag = { type: 10, value: new Map() }
  if (existsSync(file)) {
    try {
      root = readNbtTree(await readFile(file)).root
    } catch {
      /* unreadable: start a new list */
    }
  }
  const prev = root.value.get('servers')
  const list: Tag[] = prev && prev.type === 9 ? prev.value : []
  const str = (v: string): Tag => ({ type: 8, value: v })
  const entry: CompoundTag = {
    type: 10,
    value: new Map<string, Tag>([
      ['name', str(name)],
      ['ip', str(address)]
    ])
  }
  const at = list.findIndex((s) => s.type === 10 && (s.value.get('ip') as { value?: unknown } | undefined)?.value === address)
  if (at >= 0) list[at] = entry
  else list.unshift(entry)
  root.value.set('servers', { type: 9, itemType: 10, value: list })
  // servers.dat is the one NBT file the game keeps uncompressed
  await writeAtomic(file, writeNbtTree(root, '').subarray(0))
}

/** Adds the profile to the official launcher (launcher_profiles.json), keeping everything else in the file. */
export async function addLauncherProfile(
  mcDir: string,
  key: string,
  profile: {
    name: string
    versionId: string
    gameDir: string
    memoryGB: number
  }
): Promise<void> {
  const file = join(mcDir, 'launcher_profiles.json')
  let data: { profiles?: Record<string, unknown> } & Record<string, unknown> = {
    profiles: {}
  }
  if (existsSync(file)) {
    try {
      data = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      throw new Error(t('Файл профилей лаунчера повреждён: {0}. Запустите лаунчер Minecraft один раз и попробуйте снова.', file))
    }
  }
  const now = new Date().toISOString()
  const old = (data.profiles?.[key] ?? {}) as Record<string, unknown>
  data.profiles = {
    ...(data.profiles ?? {}),
    [key]: {
      ...old,
      name: profile.name,
      type: 'custom',
      created: old.created ?? now,
      lastUsed: now,
      icon: old.icon ?? 'Grass',
      lastVersionId: profile.versionId,
      gameDir: profile.gameDir,
      javaArgs: `-Xmx${profile.memoryGB}G -XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:G1NewSizePercent=20 -XX:MaxGCPauseMillis=50`
    }
  }
  await writeAtomic(file, JSON.stringify(data, null, 2))
}

export async function installPackToMinecraft(o: PlayerInstallInput, onProgress: (phase: string, p?: number) => void): Promise<PlayerInstallResult> {
  if (!existsSync(o.mcDir)) throw new Error(t('Не найден Minecraft ({0}). Установите официальный лаунчер или TLauncher и запустите его один раз.', o.mcDir))
  const slug = packSlug(o.name)
  const versionId = `BlockPilot-${slug}`
  const gameDir = join(o.mcDir, 'versions', versionId)
  const work = await mkdtemp(join(tmpdir(), 'blockpilot-client-'))
  try {
    // 1. the loader, as our own version that inherits from it (one per pack: two packs never share mods)
    const base = await loaderVersionJson(o, work, onProgress)
    const version: Record<string, unknown> = { ...base, id: versionId }
    delete version.jar
    // launchers with one shared game folder (TLauncher) would not look in ours: Fabric is told where the mods are
    // (the official launcher sees the same folder twice, which Fabric skips)
    if (o.loader === 'fabric') {
      const args = (version.arguments ?? {}) as { jvm?: unknown[]; game?: unknown[] }
      const flag = `-Dfabric.addMods=${join(gameDir, 'mods')}`
      version.arguments = { ...args, jvm: [...(args.jvm ?? []).filter((a) => !(typeof a === 'string' && a.startsWith('-Dfabric.addMods='))), flag] }
    }
    await mkdir(gameDir, { recursive: true })
    await writeAtomic(join(gameDir, `${versionId}.json`), JSON.stringify(version, null, 2))

    // 2. every mod of the pack, client-only ones included, and its settings
    let manual: ManualMod[] = []
    if (/\.zip$/i.test(o.packPath)) {
      if (!o.curseforge) throw new Error(t('Сборки CurseForge недоступны: нет ключа CurseForge. Добавьте свой ключ в «Моды и плагины» → CurseForge'))
      manual = (await installCurseForgePack(o.curseforge.key, o.curseforge.modId, { path: o.packPath }, gameDir, onProgress)).manual
      if (manual.length)
        await writeFile(
          join(gameDir, 'mods-to-download.txt'),
          t('Эти моды автор разрешил скачивать только с сайта CurseForge. Скачайте их и положите в папку mods:') + '\n\n' + manual.map((m) => `${m.name}\n  ${m.url}`).join('\n'),
          'utf8'
        )
    } else {
      await installMrpack(o.packPath, gameDir, onProgress, 'client')
    }

    // 3. the server in the multiplayer list, the profile in the launcher
    const tl = hasTLauncher(o.mcDir)
    if (o.server) {
      await addToServerList(gameDir, o.server.name, o.server.address)
      // TLauncher plays from .minecraft itself: the server goes into that list too
      if (tl) await addToServerList(o.mcDir, o.server.name, o.server.address)
    }
    const profileName = `${o.name} (BlockPilot)`
    await addLauncherProfile(o.mcDir, `blockpilot-${slug.toLowerCase()}`, {
      name: profileName,
      versionId,
      gameDir,
      memoryGB: o.memoryGB
    })
    return { versionId, profileName, gameDir, manual, tlauncher: tl, tlauncherMods: tl && o.loader === 'fabric' }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined)
  }
}
