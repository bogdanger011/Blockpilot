// Minecraft-specific helpers shared by main and renderer.
import type { BackupSettings, JavaInstall, ServerType } from './types'
import { t } from './i18n'

/**
 * Picks an installed Java for a requirement.
 * Legacy versions (Java 8) need exactly 8: old Forge breaks on 9+. Modern ones run on any newer Java,
 * so the closest version at or above the requirement wins.
 */
/**
 * Java that the Minecraft launcher keeps for itself (.minecraft/runtime, the Microsoft Store launcher): the
 * launcher replaces or deletes it on its own updates, so a server should not depend on it.
 */
export function isLauncherRuntime(path: string): boolean {
  return /[\\/]\.minecraft[\\/]runtime[\\/]|[\\/]Minecraft Launcher[\\/]runtime[\\/]|[\\/]Packages[\\/]Microsoft\.4297127D64EC6/i.test(path)
}

/** BlockPilot's own Java first, then system installs, the launcher's runtimes last. */
const javaRank = (j: JavaInstall) => (j.managed ? 0 : isLauncherRuntime(j.path) ? 2 : 1)

export function pickJava(installs: JavaInstall[], required: number): JavaInstall | undefined {
  const exact = installs.filter((j) => j.major === required).sort((a, b) => javaRank(a) - javaRank(b))[0]
  if (exact && javaRank(exact) < 2) return exact
  if (required <= 8) return exact
  const newer = [...installs].filter((j) => j.major > required && javaRank(j) < 2).sort((a, b) => a.major - b.major)[0]
  // a stable newer Java beats the launcher's exact one; the launcher's is still better than none
  return newer ?? exact ?? [...installs].filter((j) => j.major >= required).sort((a, b) => a.major - b.major)[0]
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  autoEnabled: true,
  intervalMinutes: 15,
  maxAutoBackups: 5,
  onlyWhenRunning: true,
  scope: 'worlds'
}

/** Aikar's G1GC flags — the de-facto standard for Paper/Fabric servers. */
export const AIKAR_FLAGS = [
  '-XX:+UseG1GC',
  '-XX:+ParallelRefProcEnabled',
  '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC',
  '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=30',
  '-XX:G1MaxNewSizePercent=40',
  '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1'
].join(' ')

/** Parse "1.21.1", "26.4", "1.20.5-rc1" into comparable numbers. */
export function parseMcVersion(v: string): number[] {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(v.trim())
  if (!m) return []
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]
}

export function compareMcVersions(a: string, b: string): number {
  const pa = parseMcVersion(a)
  const pb = parseMcVersion(b)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** Java major version a given Minecraft version needs. */
export function recommendedJavaFor(version: string): number {
  const p = parseMcVersion(version)
  if (p.length === 0) return 21
  // Year-based versions (26.1+) require Java 25.
  if (p[0] >= 26) return 25
  if (compareMcVersions(version, '1.20.5') >= 0) return 21
  if (compareMcVersions(version, '1.18') >= 0) return 17
  if (compareMcVersions(version, '1.17') >= 0) return 16
  return 8
}

export const SERVER_TYPE_LABELS: Record<ServerType, string> = {
  vanilla: 'Vanilla',
  paper: 'Paper',
  purpur: 'Purpur',
  spigot: 'Spigot',
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
  unknown: 'Unknown'
}

/** Vanilla (and unknown cores) load neither mods nor plugins: the UI hides everything about them. */
export function supportsAddons(type: ServerType): boolean {
  return isPluginServer(type) || isModdedServer(type)
}

export function isPluginServer(type: ServerType): boolean {
  return type === 'paper' || type === 'purpur' || type === 'spigot'
}

export function isModdedServer(type: ServerType): boolean {
  return type === 'fabric' || type === 'quilt' || type === 'forge' || type === 'neoforge'
}

export const DIMENSION_LABELS: Record<string, string> = {
  'minecraft:overworld': 'Overworld',
  'minecraft:the_nether': 'Nether',
  'minecraft:the_end': 'End'
}

export function dimensionLabel(id?: string): string {
  if (!id) return '—'
  return DIMENSION_LABELS[id] ?? id.replace(/^minecraft:/, '')
}

/** Pretty item name: `minecraft:diamond_sword` → `Diamond Sword`. */
export function prettyItemName(id: string): string {
  return id
    .replace(/^minecraft:/, '')
    .split('_')
    .map((s) => (s ? s[0].toUpperCase() + s.slice(1) : s))
    .join(' ')
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const v = bytes / 1024 ** i
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return t("{0}д {1}ч {2}м", d, h, m)
  if (h > 0) return t("{0}ч {1}м", h, m)
  if (m > 0) return t("{0}м {1}с", m, s % 60)
  return t("{0}с", s % 60)
}

export const COMMON_ITEMS = [
  'diamond',
  'diamond_sword',
  'diamond_pickaxe',
  'netherite_ingot',
  'netherite_sword',
  'iron_ingot',
  'gold_ingot',
  'emerald',
  'golden_apple',
  'enchanted_golden_apple',
  'cooked_beef',
  'bread',
  'torch',
  'oak_log',
  'cobblestone',
  'stone',
  'obsidian',
  'ender_pearl',
  'elytra',
  'firework_rocket',
  'totem_of_undying',
  'shield',
  'bow',
  'arrow',
  'experience_bottle',
  'tnt',
  'water_bucket',
  'lava_bucket',
  'shulker_box',
  'beacon'
]

export const COMMON_COMMANDS = [
  'list',
  'say ',
  'tell ',
  'time set day',
  'time set night',
  'weather clear',
  'weather rain',
  'difficulty ',
  'gamemode ',
  'give ',
  'tp ',
  'kick ',
  'ban ',
  'ban-ip ',
  'pardon ',
  'op ',
  'deop ',
  'whitelist add ',
  'whitelist remove ',
  'whitelist on',
  'whitelist off',
  'save-all',
  'save-off',
  'save-on',
  'gamerule ',
  'tick query',
  'tps',
  'kill ',
  'clear ',
  'effect give ',
  'enchant ',
  'xp add ',
  'stop'
]
