// Hardcore runs: who is in the run, whether all of them are dead, and the graveyard for finished worlds.
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { HardcoreRun, PlayerInfo } from '@shared/types'
import { readNbtTree } from './NbtTree'
import { findPlayerFile } from './worldLayout'
import { t } from '@shared/i18n'

export const WIPE_COUNTDOWN_MS = 60_000
/** A player not seen for this long no longer counts: someone who joined once and left must not keep the world alive. */
export const PARTICIPANT_WINDOW_MS = 7 * 86_400_000
/** Finished worlds kept in the graveyard, newest first. */
export const GRAVEYARD_KEEP = 3

export function newRun(prev: HardcoreRun | undefined, wipe: boolean, now = Date.now()): HardcoreRun {
  return { wipe, run: prev?.run ?? 1, startedAt: prev?.startedAt ?? now, deaths: prev?.deaths ?? [] }
}

/** Players in the run: online now, or seen since the run started and within the last 7 days. */
export function participants(players: PlayerInfo[], run: HardcoreRun, now = Date.now()): PlayerInfo[] {
  const since = Math.max(run.startedAt, now - PARTICIPANT_WINDOW_MS)
  return players.filter((p) => !p.banned && (p.online || (p.lastSeen ?? 0) >= since))
}

/** In hardcore a dead player is a spectator, or still on the death screen (no health). */
export function isDead(p: { gamemode?: string; health?: number }): boolean {
  return p.gamemode === 'spectator' || (typeof p.health === 'number' && p.health <= 0)
}

/**
 * Everyone is dead: each participant is dead now AND died during this run (a death message was seen).
 * Both are needed: an admin flying around in spectator is not dead, and a death line alone is only a hint.
 */
export function everyoneDead(states: { name: string; dead: boolean }[], run: HardcoreRun): boolean {
  const died = new Set(run.deaths.map((d) => d.name.toLowerCase()))
  return states.length > 0 && states.every((p) => p.dead && died.has(p.name.toLowerCase()))
}

/** An offline player's state from their file in the world: null when there is no file. */
export async function offlineDead(world: string, uuid: string): Promise<boolean | null> {
  const file = findPlayerFile(world, uuid)
  if (!file) return null
  const { root } = readNbtTree(await readFile(file))
  const mode = root.value.get('playerGameType')
  const health = root.value.get('Health')
  return isDead({
    gamemode: mode && mode.type === 3 && mode.value === 3 ? 'spectator' : undefined,
    health: health && (health.type === 5 || health.type === 6) ? health.value : undefined
  })
}

export function formatRunTime(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  const h = Math.floor(min / 60)
  const d = Math.floor(h / 24)
  if (d > 0) return t("{0} д {1} ч", d, h % 24)
  if (h > 0) return t("{0} ч {1} мин", h, min % 60)
  return t("{0} мин", min)
}

/** "Run #3 lasted 4 h 12 min, 5 deaths, the last one: Steve was blown up by Creeper". */
export function runSummary(run: HardcoreRun, now = Date.now()): string {
  const last = run.deaths[run.deaths.length - 1]
  return (
    t("Забег №{0} длился {1}, смертей: {2}.", run.run, formatRunTime(now - run.startedAt), run.deaths.length) +
    (last ? ' ' + t("Последним погиб {0}: «{1}».", last.name, last.message) : '')
  )
}

/** Moves a folder, also across disks (rename cannot). */
async function moveDir(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    await cp(from, to, { recursive: true })
    await rm(from, { recursive: true, force: true })
  }
}

/** Moves the world folders (level, Bukkit's _nether/_the_end) into the graveyard; returns the folder made. */
export async function moveToGraveyard(serverDir: string, levelName: string, graveyard: string, label: string): Promise<string> {
  const dest = join(graveyard, label)
  await mkdir(dest, { recursive: true })
  for (const name of [levelName, `${levelName}_nether`, `${levelName}_the_end`]) {
    const src = join(serverDir, name)
    if (existsSync(src)) await moveDir(src, join(dest, name))
  }
  return dest
}

/** Keeps the newest `keep` finished worlds. */
export async function pruneGraveyard(graveyard: string, keep = GRAVEYARD_KEEP): Promise<void> {
  let names: string[]
  try {
    names = await readdir(graveyard)
  } catch {
    return
  }
  const dated = await Promise.all(names.map(async (n) => ({ n, at: (await stat(join(graveyard, n))).mtimeMs })))
  dated.sort((a, b) => b.at - a.at)
  for (const old of dated.slice(keep)) await rm(join(graveyard, old.n), { recursive: true, force: true })
}
