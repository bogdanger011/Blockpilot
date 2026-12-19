// Collects everything known about players of one server:
//  * console events (UUID, IP + login position, join/leave, gamemode changes, Bedrock/Geyser);
//  * live data via RCON polling (`data get entity`): position, dimension, HP, food, XP, gamemode, AFK;
//  * JSON lists: usercache, ops, whitelist, banned-players, banned-ips;
//  * world/stats/<uuid>.json (deaths, kills, playtime, mined, distance…);
//  * world/playerdata/<uuid>.dat, or world/players/data/<uuid>.dat on 26.x (inventory, ender chest, NBT inspector);
//  * a small persisted history (last IP, first/last seen, client, geo).
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { appendSession, sessionsFile } from './PlayerAnalytics'
import { dirname, join } from 'node:path'
import type {
  Gamemode,
  GeoInfo,
  InventoryItem,
  PlayerInfo,
  PlayerInventory,
  PlayerPosition,
  PlayerStats
} from '@shared/types'
import { isBedrockPlayer, type LogEvent } from './LogParser'
import type { ManagedServer } from './ServerProcessManager'
import type { GeoIpService } from './GeoIp'
import { nbtToJson, parseNbt, type NbtCompound, type NbtValue } from './NbtReader'
import { findPlayerFile, statsDir as statsDirOf } from './worldLayout'
import { t } from '@shared/i18n'

interface Session {
  name: string
  uuid?: string
  ip?: string
  loginAt: number
  pos?: PlayerPosition
  health?: number
  food?: number
  xpLevel?: number
  gamemode?: Gamemode
  client?: string
  geo?: GeoInfo
  lastMoveAt: number
  lastPosKey?: string
  ping?: number
}

interface HistoryEntry {
  name: string
  uuid?: string
  lastIp?: string
  firstSeen?: number
  lastSeen?: number
  client?: string
  geo?: GeoInfo
}

const GAMEMODE_BY_ID: Gamemode[] = ['survival', 'creative', 'adventure', 'spectator']

/** UUID used by offline-mode servers: UUID.nameUUIDFromBytes("OfflinePlayer:" + name). */
export function offlineUuid(name: string): string {
  const md5 = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest()
  md5[6] = (md5[6] & 0x0f) | 0x30
  md5[8] = (md5[8] & 0x3f) | 0x80
  const h = md5.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function worldToDimension(world?: string): string {
  if (!world) return 'minecraft:overworld'
  if (world.endsWith('_nether')) return 'minecraft:the_nether'
  if (world.endsWith('_the_end')) return 'minecraft:the_end'
  return 'minecraft:overworld'
}

export function parseStatsJson(json: unknown): PlayerStats {
  const stats = ((json as { stats?: Record<string, Record<string, number>> })?.stats ?? {}) as Record<
    string,
    Record<string, number>
  >
  const custom = stats['minecraft:custom'] ?? {}
  const sum = (o?: Record<string, number>) => Object.values(o ?? {}).reduce((a, b) => a + (Number(b) || 0), 0)
  let distanceCm = 0
  for (const [k, v] of Object.entries(custom)) if (k.endsWith('_one_cm')) distanceCm += Number(v) || 0
  return {
    deaths: custom['minecraft:deaths'] ?? 0,
    mobKills: custom['minecraft:mob_kills'] ?? 0,
    playerKills: custom['minecraft:player_kills'] ?? 0,
    playTimeTicks: custom['minecraft:play_time'] ?? custom['minecraft:play_one_minute'] ?? 0,
    blocksMined: sum(stats['minecraft:mined']),
    distanceCm,
    jumps: custom['minecraft:jump'] ?? 0,
    itemsCrafted: sum(stats['minecraft:crafted']),
    damageDealt: custom['minecraft:damage_dealt'] ?? 0,
    damageTaken: custom['minecraft:damage_taken'] ?? 0
  }
}

/** Value part of "Steve has the following entity data: <value>". */
export function entityDataValue(out: string | null): string | null {
  if (!out) return null
  const i = out.indexOf('entity data: ')
  return i >= 0 ? out.slice(i + 13).trim() : null
}

export function parseSnbtNumber(v: string | null): number | undefined {
  if (v == null) return undefined
  const n = parseFloat(v.replace(/[bBsSlLfFdD]$/, ''))
  return Number.isFinite(n) ? n : undefined
}

export function parseSnbtPos(v: string | null): { x: number; y: number; z: number } | undefined {
  if (!v) return undefined
  const m = /\[\s*(-?[\d.E-]+)d?,\s*(-?[\d.E-]+)d?,\s*(-?[\d.E-]+)d?\s*\]/i.exec(v)
  if (!m) return undefined
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }
}

/** spark: "Player Steve has 45 ms ping." */
export function parseSparkPing(out: string): number | null {
  const m = /has\s+(\d+(?:\.\d+)?)\s*ms\s+ping/i.exec(out)
  return m ? Math.round(Number(m[1])) : null
}

/** `There are 2 of a max of 20 players online: Steve (uuid), Alex (uuid)` */
export function parseListUuids(out: string): { max: number; players: { name: string; uuid?: string }[] } | null {
  const m = /There are (\d+) of a max(?: of)? (\d+) players online:?\s*(.*)$/s.exec(out.trim())
  if (!m) return null
  const rest = m[3].trim()
  const players = rest
    ? rest
        .split(/,\s*/)
        .map((p): { name: string; uuid?: string } | null => {
          const pm = /^(\S+?)(?:\s*\(([0-9a-f-]{36})\))?$/i.exec(p.trim())
          return pm ? { name: pm[1], uuid: pm[2]?.toLowerCase() } : null
        })
        .filter((x): x is { name: string; uuid?: string } => x !== null)
    : []
  return { max: Number(m[2]), players }
}

// ---------- inventory (NBT) ----------

function asCompound(v: NbtValue | undefined): NbtCompound | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) ? (v as NbtCompound) : undefined
}

function textOf(v: NbtValue | undefined): string | undefined {
  if (typeof v === 'string') {
    try {
      const j = JSON.parse(v)
      if (typeof j === 'string') return j
      if (j && typeof j === 'object') return (j.text as string) ?? JSON.stringify(j)
    } catch {
      return v
    }
    return v
  }
  const c = asCompound(v)
  if (c && typeof c.text === 'string') return c.text
  return undefined
}

export function parseItem(v: NbtValue): InventoryItem | null {
  const c = asCompound(v)
  if (!c || typeof c.id !== 'string') return null
  const count = typeof c.count === 'number' ? c.count : typeof c.Count === 'number' ? c.Count : 1
  const item: InventoryItem = { slot: typeof c.Slot === 'number' ? c.Slot : -1, id: c.id, count }
  const tag = asCompound(c.tag)
  const comps = asCompound(c.components)
  const damage = tag?.Damage ?? comps?.['minecraft:damage']
  if (typeof damage === 'number' && damage > 0) item.damage = damage
  const name = textOf(asCompound(tag?.display)?.Name) ?? textOf(comps?.['minecraft:custom_name'])
  if (name) item.customName = name
  const enchants: { id: string; level: number }[] = []
  const legacy = tag?.Enchantments
  if (Array.isArray(legacy)) {
    for (const e of legacy) {
      const ec = asCompound(e)
      if (ec && typeof ec.id === 'string') enchants.push({ id: ec.id, level: Number(ec.lvl ?? 1) })
    }
  }
  const compEnch = asCompound(comps?.['minecraft:enchantments'])
  if (compEnch) {
    const levels = asCompound(compEnch.levels) ?? compEnch
    for (const [id, lvl] of Object.entries(levels)) if (typeof lvl === 'number') enchants.push({ id, level: lvl })
  }
  if (enchants.length) item.enchantments = enchants
  return item
}

export function inventoryFromNbt(root: NbtCompound, player: string): PlayerInventory {
  const inv: PlayerInventory = { player, found: true, inventory: [], armor: {}, enderChest: [] }
  const list = Array.isArray(root.Inventory) ? root.Inventory : []
  for (const raw of list) {
    const item = parseItem(raw)
    if (!item) continue
    if (item.slot >= 0 && item.slot <= 35) inv.inventory.push(item)
    else if (item.slot === 100) inv.armor.feet = item
    else if (item.slot === 101) inv.armor.legs = item
    else if (item.slot === 102) inv.armor.chest = item
    else if (item.slot === 103) inv.armor.head = item
    else if (item.slot === -106) inv.offhand = item
  }
  const equipment = asCompound(root.equipment) // 1.21.5+
  if (equipment) {
    for (const key of ['head', 'chest', 'legs', 'feet'] as const) {
      const it = equipment[key] ? parseItem(equipment[key]) : null
      if (it) inv.armor[key] = it
    }
    const off = equipment.offhand ? parseItem(equipment.offhand) : null
    if (off) inv.offhand = off
  }
  const ender = Array.isArray(root.EnderItems) ? root.EnderItems : []
  for (const raw of ender) {
    const item = parseItem(raw)
    if (item) inv.enderChest.push(item)
  }
  if (typeof root.SelectedItemSlot === 'number') inv.selectedSlot = root.SelectedItemSlot
  inv.nbt = nbtToJson(root)
  return inv
}

// ---------- tracker ----------

export interface PlayerTrackerOptions {
  geo: GeoIpService
  historyFile: string
  afkMinutes: () => number
}

/** Events: `changed` (PlayerInfo[] is fetched by the caller via list()). */
export class PlayerTracker extends EventEmitter {
  private online = new Map<string, Session>()
  private uuidByName = new Map<string, string>()
  private history: Record<string, HistoryEntry> = {}
  private historyLoaded = false
  private historySaveTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout
  private changeTimer: NodeJS.Timeout | null = null
  private polling = false
  private tick = 0
  /** spark (mod/plugin) provides `spark ping --player <name>`; undefined = not probed yet. */
  private sparkPing: boolean | undefined
  private jsonCache = new Map<string, { mtime: number; data: unknown }>()

  constructor(
    private server: ManagedServer,
    private opts: PlayerTrackerOptions
  ) {
    super()
    server.on('log-event', (ev: LogEvent) => this.onEvent(ev))
    server.on('state', () => {
      if (!server.isRunning() && this.online.size) {
        const now = Date.now()
        for (const s of this.online.values()) {
          this.touchHistory(s, now)
          this.endSession(s, now)
        }
        this.online.clear()
        this.server.setState({ playersOnline: 0 })
        this.changed()
      }
    })
    server.on('rcon-ready', () => {
      this.sparkPing = undefined
      void this.syncList()
    })
    this.pollTimer = setInterval(() => void this.poll(), 5000)
    void this.loadHistory()
  }

  dispose(): void {
    clearInterval(this.pollTimer)
    if (this.historySaveTimer) clearTimeout(this.historySaveTimer)
    this.removeAllListeners()
  }

  private changed(): void {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      this.emit('changed')
    }, 250)
  }

  private async loadHistory(): Promise<void> {
    try {
      if (existsSync(this.opts.historyFile)) this.history = JSON.parse(await readFile(this.opts.historyFile, 'utf8'))
    } catch {
      this.history = {}
    }
    this.historyLoaded = true
  }

  private saveHistorySoon(): void {
    if (this.historySaveTimer) return
    this.historySaveTimer = setTimeout(async () => {
      this.historySaveTimer = null
      if (!this.historyLoaded) return
      try {
        await mkdir(dirname(this.opts.historyFile), { recursive: true })
        await writeFile(this.opts.historyFile, JSON.stringify(this.history, null, 1), 'utf8')
      } catch {
        /* ignore */
      }
    }, 2000)
  }

  private touchHistory(s: Session, lastSeen?: number): void {
    const key = s.name.toLowerCase()
    const h = this.history[key] ?? { name: s.name, firstSeen: s.loginAt }
    h.name = s.name
    h.uuid = s.uuid ?? h.uuid
    h.lastIp = s.ip ?? h.lastIp
    h.client = s.client ?? h.client
    h.geo = s.geo ?? h.geo
    h.lastSeen = lastSeen ?? Date.now()
    this.history[key] = h
    this.saveHistorySoon()
  }

  /** Visits going on right now (player analytics counts them too). */
  currentSessions(): { n: string; a: number }[] {
    return [...this.online.values()].map((s) => ({ n: s.name, a: s.loginAt }))
  }

  /** One finished visit goes to the session log (player analytics). */
  private endSession(s: Session, end: number): void {
    if (end - s.loginAt < 5000) return
    const line = JSON.stringify({ n: s.name, a: s.loginAt, b: end }) + '\n'
    void appendSession(sessionsFile(this.opts.historyFile), line)
  }

  private session(name: string): Session {
    const key = name.toLowerCase()
    let s = this.online.get(key)
    if (!s) {
      const now = Date.now()
      s = { name, loginAt: now, lastMoveAt: now, uuid: this.uuidByName.get(key) }
      this.online.set(key, s)
      this.server.setState({ playersOnline: this.online.size })
    }
    return s
  }

  private detectClient(s: Session): void {
    if (isBedrockPlayer(s.name, s.uuid)) s.client = 'Bedrock (Geyser)'
    else if (!s.client) s.client = 'Java'
  }

  private onEvent(ev: LogEvent): void {
    switch (ev.kind) {
      case 'uuid':
        this.uuidByName.set(ev.name.toLowerCase(), ev.uuid)
        break
      case 'login': {
        const s = this.session(ev.name)
        s.ip = ev.ip
        s.loginAt = Date.now()
        s.lastMoveAt = s.loginAt
        s.uuid = s.uuid ?? this.uuidByName.get(ev.name.toLowerCase())
        s.pos = { x: ev.x, y: ev.y, z: ev.z, dimension: worldToDimension(ev.world) }
        this.detectClient(s)
        s.geo = this.opts.geo.cached(ev.ip)
        if (!s.geo) {
          void this.opts.geo.lookup(ev.ip).then((g) => {
            if (g) {
              s.geo = g
              this.touchHistory(s)
              this.changed()
            }
          })
        }
        this.touchHistory(s)
        this.changed()
        break
      }
      case 'join': {
        const s = this.session(ev.name)
        this.detectClient(s)
        this.touchHistory(s)
        this.changed()
        break
      }
      case 'login-failed':
      case 'leave': {
        if (!ev.name) break
        const key = ev.name.toLowerCase()
        const s = this.online.get(key)
        if (s) {
          this.touchHistory(s, Date.now())
          this.endSession(s, Date.now())
          this.online.delete(key)
          this.server.setState({ playersOnline: this.online.size })
          this.changed()
        }
        break
      }
      case 'gamemode': {
        const s = this.online.get(ev.name.toLowerCase())
        if (s) {
          s.gamemode = ev.mode
          this.changed()
        }
        break
      }
      case 'bedrock': {
        const s = this.online.get(ev.name.toLowerCase())
        if (s) s.client = 'Bedrock (Geyser)'
        this.changed()
        break
      }
      case 'chat':
      case 'player-command': {
        const s = this.online.get(ev.name.toLowerCase())
        if (s) s.lastMoveAt = Date.now()
        break
      }
      default:
        break
    }
  }

  /** Reconcile the online list with `list uuids` (covers missed log lines). */
  async syncList(): Promise<void> {
    const out = (await this.server.query('minecraft:list uuids')) ?? (await this.server.query('list uuids'))
    if (!out) return
    const parsed = parseListUuids(out)
    if (!parsed) return
    const present = new Set(parsed.players.map((p) => p.name.toLowerCase()))
    for (const p of parsed.players) {
      const s = this.session(p.name)
      if (p.uuid) {
        s.uuid = p.uuid
        this.uuidByName.set(p.name.toLowerCase(), p.uuid)
      }
      this.detectClient(s)
    }
    for (const key of [...this.online.keys()]) {
      if (!present.has(key)) {
        this.touchHistory(this.online.get(key)!, Date.now())
        this.endSession(this.online.get(key)!, Date.now())
        this.online.delete(key)
      }
    }
    this.server.setState({ playersOnline: this.online.size, maxPlayers: parsed.max })
    this.changed()
  }

  private async poll(): Promise<void> {
    if (this.polling || this.server.state.status !== 'online' || !this.server.rcon.connected) return
    this.polling = true
    try {
      this.tick++
      if (this.tick % 6 === 1) await this.syncList()
      const now = Date.now()
      for (const s of this.online.values()) {
        const q = (path: string) => this.server.query(`data get entity ${s.name} ${path}`, 4000).then(entityDataValue)
        const pos = parseSnbtPos(await q('Pos'))
        if (!pos) continue // player left or command unavailable
        const dimension = (await q('Dimension'))?.replace(/"/g, '') ?? s.pos?.dimension ?? 'minecraft:overworld'
        s.pos = { ...pos, dimension }
        s.health = parseSnbtNumber(await q('Health'))
        s.food = parseSnbtNumber(await q('foodLevel'))
        s.xpLevel = parseSnbtNumber(await q('XpLevel'))
        const gm = parseSnbtNumber(await q('playerGameType'))
        if (gm !== undefined) s.gamemode = GAMEMODE_BY_ID[gm] ?? s.gamemode
        if (this.sparkPing !== false && this.tick % 2 === 1) {
          const out = await this.server.query(`spark ping --player ${s.name}`, 4000)
          const ping = out ? parseSparkPing(out) : null
          if (ping !== null) {
            s.ping = ping
            this.sparkPing = true
          } else if (out && /Unknown or incomplete command|Unknown command|<--\[HERE\]/i.test(out)) {
            this.sparkPing = false // spark is not installed
          }
        }
        const key = `${dimension}:${Math.round(pos.x * 2)}:${Math.round(pos.y * 2)}:${Math.round(pos.z * 2)}`
        if (key !== s.lastPosKey) {
          s.lastPosKey = key
          s.lastMoveAt = now
        }
      }
      if (this.online.size) this.changed()
    } finally {
      this.polling = false
    }
  }

  private async readJson<T>(file: string, fallback: T): Promise<T> {
    try {
      const st = await stat(file)
      const c = this.jsonCache.get(file)
      if (c && c.mtime === st.mtimeMs) return c.data as T
      const data = JSON.parse(await readFile(file, 'utf8')) as T
      this.jsonCache.set(file, { mtime: st.mtimeMs, data })
      return data
    } catch {
      return fallback
    }
  }

  async levelDir(): Promise<string> {
    const props = await this.server.properties()
    return join(this.server.dir, props['level-name'] || 'world')
  }

  async list(): Promise<PlayerInfo[]> {
    const dir = this.server.dir
    const world = await this.levelDir()
    const [usercache, ops, whitelist, bannedPlayers, bannedIps] = await Promise.all([
      this.readJson<{ name: string; uuid: string }[]>(join(dir, 'usercache.json'), []),
      this.readJson<{ name: string; uuid: string; level: number }[]>(join(dir, 'ops.json'), []),
      this.readJson<{ name: string; uuid: string }[]>(join(dir, 'whitelist.json'), []),
      this.readJson<{ name: string; uuid: string; reason?: string }[]>(join(dir, 'banned-players.json'), []),
      this.readJson<{ ip: string; reason?: string }[]>(join(dir, 'banned-ips.json'), [])
    ])
    const players = new Map<string, PlayerInfo>()
    const get = (name: string, uuid?: string): PlayerInfo => {
      const key = name.toLowerCase()
      let p = players.get(key)
      if (!p) {
        p = { name, online: false, afk: false, ping: null, op: false, whitelisted: false, banned: false, ipBanned: false }
        players.set(key, p)
      }
      if (uuid && !p.uuid) p.uuid = uuid.toLowerCase()
      return p
    }
    for (const u of usercache) if (u?.name) get(u.name, u.uuid)
    for (const w of whitelist) if (w?.name) get(w.name, w.uuid).whitelisted = true
    for (const o of ops) {
      if (!o?.name) continue
      const p = get(o.name, o.uuid)
      p.op = true
      p.opLevel = o.level
    }
    for (const b of bannedPlayers) {
      if (!b?.name) continue
      const p = get(b.name, b.uuid)
      p.banned = true
      p.banReason = b.reason
    }
    for (const h of Object.values(this.history)) {
      const p = get(h.name, h.uuid)
      p.ip = h.lastIp
      p.lastSeen = h.lastSeen
      p.firstSeen = h.firstSeen
      p.client = h.client
      p.geo = h.geo
    }
    const now = Date.now()
    const afkMs = this.opts.afkMinutes() * 60_000
    for (const s of this.online.values()) {
      const p = get(s.name, s.uuid)
      Object.assign(p, {
        online: true,
        ip: s.ip ?? p.ip,
        loginAt: s.loginAt,
        lastSeen: now,
        client: s.client ?? p.client,
        geo: s.geo ?? p.geo,
        gamemode: s.gamemode,
        health: s.health,
        food: s.food,
        xpLevel: s.xpLevel,
        pos: s.pos,
        ping: s.ping ?? null,
        afk: afkMs > 0 && now - s.lastMoveAt > afkMs
      })
    }
    const bannedIpSet = new Set(bannedIps.map((b) => b.ip))
    const statsDir = statsDirOf(world)
    let statFiles: string[] = []
    try {
      statFiles = await readdir(statsDir)
    } catch {
      /* no stats yet */
    }
    const statSet = new Set(statFiles)
    await Promise.all(
      [...players.values()].map(async (p) => {
        if (p.ip && bannedIpSet.has(p.ip)) p.ipBanned = true
        if (p.ip && !p.geo) p.geo = this.opts.geo.cached(p.ip)
        const uuid = p.uuid ?? offlineUuid(p.name)
        if (statSet.has(`${uuid}.json`)) {
          const json = await this.readJson<unknown>(join(statsDir, `${uuid}.json`), null)
          if (json) p.stats = parseStatsJson(json)
        }
      })
    )
    return [...players.values()].sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1
      if (a.online) return (a.loginAt ?? 0) - (b.loginAt ?? 0)
      return (b.lastSeen ?? 0) - (a.lastSeen ?? 0) || a.name.localeCompare(b.name)
    })
  }

  isOnline(name: string): boolean {
    return this.online.has(name.toLowerCase())
  }

  onlineNames(): string[] {
    return [...this.online.values()].map((s) => s.name)
  }

  async inventory(name: string): Promise<PlayerInventory> {
    const world = await this.levelDir()
    const players = await this.list()
    const p = players.find((x) => x.name.toLowerCase() === name.toLowerCase())
    const candidates = [p?.uuid, offlineUuid(name)].filter(Boolean) as string[]
    // Make the server write fresh player data first.
    if (this.isOnline(name) && this.server.isRunning()) await this.server.saveAll(false, 15_000)
    for (const uuid of candidates) {
      const file = findPlayerFile(world, uuid)
      if (!file) continue
      const st = await stat(file)
      const root = parseNbt(await readFile(file))
      const inv = inventoryFromNbt(root, name)
      inv.uuid = uuid
      inv.savedAt = st.mtimeMs
      return inv
    }
    return {
      player: name,
      found: false,
      inventory: [],
      armor: {},
      enderChest: [],
      message: t("Файл игрока не найден — игрок ещё не заходил или мир не сохранён.")
    }
  }
}
