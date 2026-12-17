// Where things live inside a world folder. Minecraft 26.x (vanilla and Paper) moved them:
//   players:     world/players/data/<uuid>.dat, world/players/stats, world/players/advancements
//                (before: world/playerdata, world/stats, world/advancements)
//   dimensions:  world/dimensions/minecraft/{overworld,the_nether,the_end}/{region,entities,poi}
//                (before: world/region, world/DIM-1, world/DIM1, or Bukkit's world_nether/DIM-1, world_the_end/DIM1)
// Every helper understands both, so old servers and backups keep working.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export type Dimension = 'overworld' | 'nether' | 'end'

const NEW_DIM: Record<Dimension, string> = { overworld: 'overworld', nether: 'the_nether', end: 'the_end' }

/** The world uses the 26.x layout (players/ or dimensions/ folders). */
export function isNewLayout(world: string): boolean {
  return existsSync(join(world, 'players')) || existsSync(join(world, 'dimensions'))
}

/** Player file paths inside a world, relative to it, newest layout first. */
export function playerFileRels(uuid: string): string[] {
  return [`players/data/${uuid}.dat`, `playerdata/${uuid}.dat`]
}

/** The existing player file, or null. */
export function findPlayerFile(world: string, uuid: string): string | null {
  for (const rel of playerFileRels(uuid)) {
    const p = join(world, rel)
    if (existsSync(p)) return p
  }
  return null
}

/** Where a player file goes when it does not exist yet. */
export function newPlayerFile(world: string, uuid: string): string {
  return join(world, isNewLayout(world) ? 'players/data' : 'playerdata', `${uuid}.dat`)
}

export function statsDir(world: string): string {
  const n = join(world, 'players', 'stats')
  return existsSync(n) || isNewLayout(world) ? n : join(world, 'stats')
}

/**
 * The folder that holds a dimension's region/, entities/ and poi/ (or null when the world has none):
 * 26.x dimensions/minecraft/<name>, else world/ (overworld), world/DIM-1 · DIM1, or Bukkit's world_nether/DIM-1.
 */
export function dimensionDir(world: string, dim: Dimension): string | null {
  const modern = join(world, 'dimensions', 'minecraft', NEW_DIM[dim])
  if (existsSync(modern)) return modern
  if (dim === 'overworld') return existsSync(join(world, 'region')) ? world : null
  const sub = dim === 'nether' ? 'DIM-1' : 'DIM1'
  for (const p of [join(world, sub), join(`${world}${dim === 'nether' ? '_nether' : '_the_end'}`, sub)]) if (existsSync(p)) return p
  return null
}

/**
 * The folder to delete to regenerate a dimension: 26.x dimensions/minecraft/<name>, Bukkit's whole
 * world_nether / world_the_end, else world/DIM-1 · DIM1.
 */
export function dimensionResetDir(world: string, dim: Exclude<Dimension, 'overworld'>): string {
  const modern = join(world, 'dimensions', 'minecraft', NEW_DIM[dim])
  if (existsSync(modern) || isNewLayout(world)) return modern
  const bukkit = `${world}${dim === 'nether' ? '_nether' : '_the_end'}`
  if (existsSync(bukkit)) return bukkit
  return join(world, dim === 'nether' ? 'DIM-1' : 'DIM1')
}
