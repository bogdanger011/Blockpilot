import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { HardcoreRun, PlayerInfo } from '../src/shared/types'
import { parseEvent } from '../src/main/core/LogParser'
import { everyoneDead, isDead, moveToGraveyard, offlineDead, participants, pruneGraveyard, runSummary } from '../src/main/core/HardcoreRun'
import { writeNbtTree, type CompoundTag, type Tag } from '../src/main/core/NbtTree'

const tmp = mkdtempSync(join(tmpdir(), 'bp-run-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
const L = (msg: string) => `[12:00:00] [Server thread/INFO]: ${msg}`
const DAY = 86_400_000
const run = (over: Partial<HardcoreRun> = {}): HardcoreRun => ({ wipe: true, run: 3, startedAt: 1_000_000, deaths: [], ...over })
const player = (name: string, over: Partial<PlayerInfo> = {}): PlayerInfo => ({ name, online: false, afk: false, ping: null, op: false, whitelisted: false, banned: false, ipBanned: false, ...over }) as PlayerInfo

describe('death messages', () => {
  it('reads vanilla deaths and leaves other lines alone', () => {
    expect(parseEvent(L('Steve was slain by Zombie'))).toEqual({ kind: 'death', name: 'Steve', message: 'Steve was slain by Zombie' })
    expect(parseEvent(L('Alex_2 fell from a high place'))).toMatchObject({ kind: 'death', name: 'Alex_2' })
    expect(parseEvent(L('Steve tried to swim in lava'))).toMatchObject({ kind: 'death' })
    expect(parseEvent(L('Steve blew up'))).toMatchObject({ kind: 'death' })
    expect(parseEvent(L('Steve joined the game'))).toMatchObject({ kind: 'join' })
    expect(parseEvent(L('Steve has made the advancement [Stone Age]'))).toBeNull()
    expect(parseEvent(L('<Steve> I was slain lol'))).toMatchObject({ kind: 'chat' })
  })
})

describe('Minecraft 26.x log lines ("System chat: …")', () => {
  it('reads joins, leaves, deaths and game mode changes, and ignores advancements', () => {
    expect(parseEvent(L('System chat: karmababyFMC joined the game'))).toEqual({ kind: 'join', name: 'karmababyFMC' })
    expect(parseEvent(L('System chat: karmababyFMC left the game'))).toEqual({ kind: 'leave', name: 'karmababyFMC' })
    expect(parseEvent(L('System chat: karmababyFMC fell from a high place'))).toEqual({ kind: 'death', name: 'karmababyFMC', message: 'karmababyFMC fell from a high place' })
    expect(parseEvent(L('System chat: [karmababyFMC: Set own game mode to Creative Mode]'))).toEqual({ kind: 'gamemode', name: 'karmababyFMC', mode: 'creative' })
    expect(parseEvent(L('System chat: karmababyFMC has made the advancement [Monster Hunter]'))).toBeNull()
    expect(parseEvent(L('System chat: Stopping the server'))).toEqual({ kind: 'stopping' })
  })
})

describe('who is in the run and whether everyone is dead', () => {
  const now = 1_000_000 + 10 * DAY
  it('counts players online or seen since the run started and within 7 days; banned ones never', () => {
    const list = [
      player('Online', { online: true }),
      player('Recent', { lastSeen: now - 2 * DAY }),
      player('Gone', { lastSeen: now - 8 * DAY }),
      player('Banned', { lastSeen: now - DAY, banned: true })
    ]
    expect(participants(list, run(), now).map((p) => p.name)).toEqual(['Online', 'Recent'])
    expect(participants(list, run({ startedAt: now - DAY }), now).map((p) => p.name)).toEqual(['Online'])
  })

  it('a spectator or a player on the death screen is dead', () => {
    expect(isDead({ gamemode: 'spectator' })).toBe(true)
    expect(isDead({ gamemode: 'survival', health: 0 })).toBe(true)
    expect(isDead({ gamemode: 'survival', health: 7 })).toBe(false)
  })

  it('everyone must be dead now AND have died in this run (an admin in spectator is not dead)', () => {
    const died = run({ deaths: [{ name: 'steve', at: 1, message: 'Steve was slain' }, { name: 'Alex', at: 2, message: 'Alex drowned' }] })
    expect(everyoneDead([{ name: 'Steve', dead: true }, { name: 'Alex', dead: true }], died)).toBe(true)
    expect(everyoneDead([{ name: 'Steve', dead: true }, { name: 'Alex', dead: false }], died)).toBe(false)
    expect(everyoneDead([{ name: 'Steve', dead: true }, { name: 'Admin', dead: true }], died)).toBe(false)
    expect(everyoneDead([], died)).toBe(false)
  })

  it("reads an offline player's state from their file", async () => {
    const world = join(tmp, 'world')
    mkdirSync(join(world, 'playerdata'), { recursive: true })
    const file = (uuid: string, mode: number, health: number) =>
      writeFileSync(join(world, 'playerdata', `${uuid}.dat`), writeNbtTree({ type: 10, value: new Map<string, Tag>([['playerGameType', { type: 3, value: mode }], ['Health', { type: 5, value: health }]]) } as CompoundTag))
    file('aaaaaaaa-0000-0000-0000-000000000001', 3, 20)
    file('aaaaaaaa-0000-0000-0000-000000000002', 0, 20)
    expect(await offlineDead(world, 'aaaaaaaa-0000-0000-0000-000000000001')).toBe(true)
    expect(await offlineDead(world, 'aaaaaaaa-0000-0000-0000-000000000002')).toBe(false)
    expect(await offlineDead(world, 'aaaaaaaa-0000-0000-0000-000000000003')).toBeNull()
  })

  it('sums the run up', () => {
    const r = run({ startedAt: 0, deaths: [{ name: 'Steve', at: 1, message: 'Steve was blown up by Creeper' }] })
    expect(runSummary(r, (4 * 60 + 12) * 60_000)).toBe('Забег №3 длился 4 ч 12 мин, смертей: 1. Последним погиб Steve: «Steve was blown up by Creeper».')
  })
})

describe('graveyard', () => {
  it('moves the world with Bukkit dimensions and keeps the newest 3', async () => {
    const server = join(tmp, 'server')
    for (const w of ['world', 'world_nether', 'world_the_end']) {
      mkdirSync(join(server, w), { recursive: true })
      writeFileSync(join(server, w, 'level.dat'), 'x')
    }
    const yard = join(tmp, 'yard')
    const dest = await moveToGraveyard(server, 'world', yard, 'run-1')
    expect(existsSync(join(server, 'world'))).toBe(false)
    expect(readdirSync(dest).sort()).toEqual(['world', 'world_nether', 'world_the_end'])
    for (let i = 2; i <= 5; i++) {
      mkdirSync(join(yard, `run-${i}`))
      utimesSync(join(yard, `run-${i}`), i * 1000, i * 1000)
    }
    utimesSync(dest, 1000, 1000)
    await pruneGraveyard(yard)
    expect(readdirSync(yard).sort()).toEqual(['run-3', 'run-4', 'run-5'])
  })
})
