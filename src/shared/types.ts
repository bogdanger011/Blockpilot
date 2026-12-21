// Shared domain types used by the main process (Node), preload and renderer (React).

export type ServerType =
  | 'vanilla'
  | 'paper'
  | 'purpur'
  | 'spigot'
  | 'fabric'
  | 'quilt'
  | 'forge'
  | 'neoforge'
  | 'unknown'

export type ServerStatus = 'offline' | 'starting' | 'online' | 'stopping' | 'crashed'

export type BackupScope = 'worlds' | 'full'

export interface BackupSettings {
  /** Auto backups on/off (pause). */
  autoEnabled: boolean
  /** Interval between auto backups, minutes (default 15). */
  intervalMinutes: number
  /** How many auto backups to keep (default 5). Manual backups are never counted. */
  maxAutoBackups: number
  /** Only create auto backups while the server is running. */
  onlyWhenRunning: boolean
  /** What goes into the archive. */
  scope: BackupScope
}

export interface ServerConfig {
  id: string
  name: string
  /** Absolute path of the server folder. */
  directory: string
  /** Jar file (relative to directory) or a Forge/NeoForge `*_args.txt` file. */
  jarFile: string
  /** `java` (PATH) or absolute path to a java executable. */
  javaPath: string
  memoryMinGB: number
  memoryMaxGB: number
  /** Extra JVM flags, e.g. Aikar's flags. */
  jvmArgs: string
  /** Arguments after the jar (default `nogui`). */
  serverArgs: string
  type: ServerType
  version: string
  /** Let BlockPilot manage RCON in server.properties (needed for TPS, live player data). */
  autoRcon: boolean
  rconPort?: number
  rconPassword?: string
  /** Restart automatically after a crash. */
  autoRestart: boolean
  backup: BackupSettings
  createdAt: number
  /** Sidebar icon preset if there is no server-icon.png. */
  icon: ServerIconPreset
  /** Open the port on the router via UPnP while the server runs. */
  openPortOnStart?: boolean
  /** Public address of a tunnel (playit.gg, e.g. "name.joinmc.link") — shown to friends instead of the IP. */
  tunnelAddress?: string
  /** Daily restart and scheduled commands (local time). */
  schedule?: ServerSchedule
  /** Stop when empty, wake on the first join attempt. */
  sleep?: SleepSettings
  /** Hardcore runs: when everyone has died the world goes to the graveyard and a new one starts. */
  hardcoreRun?: HardcoreRun
  /** This server is a copy made with «Создать копию» (BlockPilot keeps no other link to the original). */
  clonedFrom?: { id: string; name: string; at: number; mode: CloneMode }
  /** Update Center: components kept at their current version (UpdateItem.key). */
  updatePins?: string[]
  /** The modpack the server was built from (its file is kept for the players). */
  pack?: ServerPack
  /** Started automatically when BlockPilot starts (with «launch at login»: a 24/7 server on this PC). */
  startOnLaunch?: boolean
  /** «Pack for players» was installed into this computer's Minecraft. */
  playerInstall?: { profileName: string; at: number }
  /** SHA-1 of mod/plugin files the owner trusts despite a security finding. */
  trustedJars?: string[]
  /** Health monitoring and recovery; absent = off (the classic autoRestart still applies). */
  watchdog?: WatchdogSettings
}

/** notify = only tell the owner; once = one restart; multi = several, with exponential backoff. */
export type WatchdogMode = 'notify' | 'once' | 'multi'

export interface WatchdogSettings {
  enabled: boolean
  mode: WatchdogMode
  /** Attempts before giving up (mode multi). */
  maxAttempts: number
  /** First wait before a restart; doubles each attempt up to maxDelaySec. */
  baseDelaySec: number
  maxDelaySec: number
  /** After this long healthy, the attempt counter starts over. */
  resetAfterMin: number
  /** Seconds between health checks of a running server. */
  checkIntervalSec: number
  /** Failed checks in a row before a problem counts as real. */
  confirmChecks: number
  /** A start that has not printed "Done" after this long is hung. */
  startTimeoutMin: number
  /** Send Watchdog events to Telegram. */
  telegram: boolean
}

export type WatchdogHealth = 'healthy' | 'starting' | 'unresponsive' | 'degraded' | 'crashed' | 'stopping' | 'sleeping' | 'recovering' | 'maintenance' | 'offline'

export interface WatchdogEvent {
  at: number
  serverId: string
  serverName: string
  kind: 'problem' | 'recovering' | 'recovered' | 'failed' | 'exhausted' | 'check'
  reason: string
  attempt?: number
  result?: string
}

export interface WatchdogStatus {
  health: WatchdogHealth
  /** Why the server is in this state (last failed check, maintenance operation…). */
  reason?: string
  attempts: number
  /** Automatic recovery stopped until the owner starts the server or resets it. */
  exhausted: boolean
  nextAttemptAt?: number
  lastCheckAt?: number
  history: WatchdogEvent[]
}

export type UpdateCategory = 'core' | 'mods' | 'plugins' | 'tools' | 'bedrock'

/** One component of a server as the Update Center sees it. */
export interface UpdateItem {
  /** Stable id (pinning, selection): 'core', 'bedrock:geyser', 'mods/<file>', … */
  key: string
  category: UpdateCategory
  name: string
  /** The file in the server folder (relative), when the component is one file. */
  file?: string
  currentVersion?: string
  availableVersion?: string
  /** Where the update comes from: Modrinth, PaperMC, PurpurMC, GeyserMC, Mojang… */
  source: string
  /** Minecraft version and loader the offered version is made for. */
  compatibility: string
  /**
   * update = a compatible newer version; latest = nothing newer; manual = newer exists but cannot be applied
   * safely in place (new Minecraft version, loader installer) — test it on a copy; unknown = the source cannot
   * be checked (file not from a known catalog).
   */
  status: 'update' | 'latest' | 'manual' | 'unknown'
  /** Required dependencies of the new version that are not installed. */
  missingDependencies: string[]
  warnings: string[]
  pinned: boolean
  /** Included in «Обновить всё совместимое». */
  auto: boolean
  /** The source publishes a checksum for the download. */
  checksum?: 'sha512' | 'sha256' | 'sha1' | 'md5'
}

export interface UpdateCheck {
  serverId: string
  checkedAt: number
  items: UpdateItem[]
  /** Sources that could not be reached: their components are shown as unknown, not as up to date. */
  errors: { source: string; message: string }[]
}

export interface UpdateHistoryEntry {
  id: string
  at: number
  kind: 'update' | 'rollback'
  result: 'ok' | 'rolled-back' | 'failed'
  items: { key: string; name: string; from?: string; to?: string; verified: 'sha512' | 'sha256' | 'sha1' | 'md5' | 'none' }[]
  /** World backup made before the update (BackupManager id) — restoring it is a separate step. */
  backupId?: string
  /** The previous program files are kept: this entry can be rolled back. */
  canRollback: boolean
  message?: string
}

export interface UpdateCenterStatus {
  check?: UpdateCheck
  history: UpdateHistoryEntry[]
  /** A transaction is running for this server. */
  busy: boolean
  /** An interrupted update could not be undone: starting is blocked until the owner allows it. */
  recoveryRequired?: string
}

/** full = everything incl. worlds and player data; fresh = core, mods, plugins, configs — a new world on start. */
export type CloneMode = 'full' | 'fresh'

export interface CloneInput {
  mode: CloneMode
  name: string
  /** Folder that will contain the copy (default: the BlockPilot servers folder). */
  parentDirectory?: string
  /** Folder name inside it (default: from the name, made unique). */
  folderName?: string
  /**
   * A running original: 'hot' copies it while it runs (save-off → save-all flush → copy → save-on, needs RCON);
   * 'stop' stops it gracefully, copies, and starts it again.
   */
  whileRunning?: 'hot' | 'stop'
}

/** What a copy would take, checked before anything is written. */
export interface ClonePlan {
  sourceId: string
  sourceName: string
  name: string
  destination: string
  mode: CloneMode
  bytes: number
  files: number
  /** Free space on the destination disk (unknown on some systems). */
  freeBytes?: number
  needBytes: number
  /** World folders left out in 'fresh' mode. */
  worlds: string[]
  /** Symlinks, special and unreadable files that are not copied. */
  skipped: { rel: string; reason: 'symlink' | 'special' | 'unreadable' }[]
  running: boolean
  /** RCON is connected: the running original can be copied without stopping it. */
  hotAvailable: boolean
  /** Why the copy cannot be made as asked (destination, space, limit). */
  problem?: string
  warnings: string[]
}

export interface VpsTarget {
  host: string
  port: number
  user: string
}

export interface VpsInstallInput extends VpsTarget {
  /** Private key file (.key from Oracle) — or a password for VPS that give one. */
  keyPath?: string
  password?: string
  keyPassphrase?: string
}

export interface VpsResult {
  panelUrl: string
  /** Only on the first install (later: reset it). */
  password?: string
  /** The panel answered from this computer (Security List / provider firewall is open). */
  reachable: boolean
  /** The game port 25565 answered from this computer: friends can join (undefined = could not test). */
  gamePortOpen?: boolean
  os?: string
  arch?: string
  memMB?: number
}

export interface VpsSaved extends VpsTarget {
  keyPath?: string
  /** SSH host key pinned on the first connection. */
  fingerprint?: string
  panelUrl?: string
  installedAt?: number
  version?: string
  reachable?: boolean
  os?: string
  arch?: string
  memMB?: number
}

export interface VpsStatus {
  /** Only in the desktop app (the 24/7 panel itself cannot install itself elsewhere). */
  available: boolean
  saved?: VpsSaved
  /** The panel password is stored (encrypted) on this computer. */
  hasPassword: boolean
}

export interface LocalWorld {
  /** Absolute folder of the save. */
  path: string
  folder: string
  /** LevelName from level.dat. */
  name: string
  /** Minecraft version the world was last opened in. */
  version?: string
  lastPlayed?: number
  /** "Minecraft", "Prism · Fabric 1.21", ... */
  launcher: string
  iconDataUrl?: string
}

/** Players tab → statistics, from the session log. */
export interface PlayerAnalytics {
  days: number
  /** Average players online in each hour of the day (0–23). */
  byHour: { hour: number; avg: number }[]
  byDay: { day: string; players: number; hours: number }[]
  peak?: { players: number; at: number }
  uniquePlayers: number
  /** First visit ever in this period… */
  newPlayers: number
  /** …and came back on a later day. */
  returned: number
  top: { name: string; hours: number; visits: number }[]
  /** Oldest visit in the log: the stats start here (older visits were not recorded). */
  since?: number
}

/** One mod or plugin on the way to another Minecraft version. */
export interface MigrationItem {
  file: string
  name?: string
  /** update: a file for the new version; ok: the current file fits; missing: none for it; unknown: not on Modrinth */
  status: 'update' | 'ok' | 'missing' | 'unknown'
  newFile?: string
  newVersion?: string
  url?: string
  sha1?: string
}

export interface MigrationPlan {
  from: string
  to: string
  type: ServerType
  folder: 'mods' | 'plugins'
  items: MigrationItem[]
  /** Nothing can happen while any of these stands. */
  blockers: string[]
  warnings: string[]
}

export interface MigrationResult {
  ok: boolean
  to: string
  /** Why the test start failed (everything was put back). */
  reason?: string
  updated: number
  disabled: number
}

/** A world .zip picked for a move (servers.pickWorldZip). */
export interface WorldZipInfo {
  path: string
  name?: string
  version?: string
  sizeMB: number
}

export interface WorldImportResult {
  name: string
  version?: string
  /** The world is from an older version: the server upgrades it on start (a backup was made). */
  upgraded: boolean
  sizeMB: number
  /** Backup of the previous server world, if there was one. */
  backupId?: string
}

export interface BedrockStatus {
  /** Geyser can run on this server type (Paper/Purpur/Spigot, Fabric/Quilt, NeoForge). */
  supported: boolean
  reason?: string
  geyser: boolean
  floodgate: boolean
  /** UDP port Bedrock players connect to (19132 by default). */
  port: number
  /** Geyser has created its config (the server was started with it at least once). */
  configured: boolean
  /** Fabric/NeoForge: the Geyser build for this Minecraft version is older than the current Geyser —
   *  Bedrock players on an updated game may be refused. */
  outdated?: { installed: string; latest: string }
  /** Geyser failed to start in the server's last run (from logs/latest.log). `version`: it does not
   *  support this Minecraft version yet (a Minecraft class it needs is missing). */
  failed?: { version: boolean }
}

export interface SleepSettings {
  enabled: boolean
  /** Minutes without players before the server falls asleep. */
  emptyMinutes: number
  /** Keep answering on the port while asleep; a join attempt starts the server. */
  wakeOnJoin: boolean
}

export interface ServerSchedule {
  restartEnabled: boolean
  /** "HH:MM" */
  restartTime: string
  /** Chat warnings 10 / 5 / 1 min and 10 s before. */
  warnPlayers: boolean
  /** Auto backup right before the restart. */
  backupBeforeRestart: boolean
  commands: { time: string; command: string }[]
}

export type ServerIconPreset = 'grass' | 'stone' | 'nether' | 'end' | 'sand' | 'diamond'

/** A hardcore "run": one world from its start until everyone in it has died. */
export interface HardcoreRun {
  /** Wipe the world when every participant has died. */
  wipe: boolean
  /** 1 for the first world, +1 after every wipe. */
  run: number
  startedAt: number
  /** Deaths seen in the log during this run (newest last). */
  deaths: { name: string; at: number; message: string }[]
}

/** Why a player was turned away at login. */
export type FailedLoginReason = 'auth' | 'whitelist' | 'version'

/** The last player turned away at login, with the reason in the server log. */
export interface FailedLogin {
  /** Unknown when the server dropped the connection before the nick was sent (a version mismatch). */
  name?: string
  reason: FailedLoginReason
  /** The game version the server asked for, if the log said. */
  need?: string
  at: number
}

export interface ServerRuntimeState {
  id: string
  status: ServerStatus
  pid?: number
  startedAt?: number
  /** When the "Done (x.xs)!" line was seen. */
  onlineAt?: number
  playersOnline: number
  maxPlayers: number
  port: number
  /** Local address to show/copy, e.g. `192.168.1.10:25565`. */
  address: string
  rconConnected: boolean
  detectedVersion?: string
  lastExitCode?: number | null
  /** A short human readable reason for the last failure (crash, bind error, EULA...). */
  lastError?: string
  eulaRequired?: boolean
  /** Java major the server asked for in its log (wrong Java installed). */
  javaRequired?: number
  /** The last player who could not join (shown with a one-click fix while the server runs). */
  failedLogin?: FailedLogin
  /** Everyone died in a hardcore run: the world is wiped at this time unless cancelled. */
  hardcoreWipeAt?: number
  /** Why the last start failed, in plain words, with fixes (mods, memory, port...). */
  diagnosis?: CrashDiagnosis
  /** Stopped by sleep; the port is answered by BlockPilot and a join wakes it. */
  sleeping?: boolean
  /** Watchdog health (only when the Watchdog is on for this server). */
  health?: WatchdogHealth
}

export type ModIssueKind = 'missing' | 'version' | 'duplicate' | 'incompatible'

export interface ModIssue {
  kind: ModIssueKind
  severity: 'error' | 'warning'
  /** The mod id the problem is about (the missing dependency, the duplicated mod...). */
  modId: string
  modName?: string
  /** Mods that need it / that conflict with it (display names). */
  requiredBy: string[]
  /** Required version range as written by the mod, e.g. ">=0.16.0" or "[1.21.1,1.22)". */
  requirement?: string
  /** The version that is installed (for 'version'). */
  found?: string
  /** Jar files involved (relative to mods/). */
  files?: string[]
  message: string
  /** BlockPilot can fix it by itself (download from Modrinth, update or disable a jar). */
  fixable: boolean
}

export interface ModDoctorReport {
  checkedAt: number
  loader: 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'none'
  mods: number
  issues: ModIssue[]
}

export type CrashHint = 'mods' | 'memory' | 'port' | 'eula' | 'java' | 'world' | 'config' | 'unknown'

export interface CrashDiagnosis {
  at: number
  hint: CrashHint
  title: string
  explanation: string
  issues: ModIssue[]
  /** Mods the crash report blames. */
  suspects: string[]
  /** crash-reports/… file name, when one was written. */
  crashReport?: string
  /** Damaged config files (relative paths) for hint 'config'. */
  files?: string[]
}

export interface ModFixResult {
  fixed: string[]
  failed: { modId: string; error: string }[]
}

export interface ServerSummary {
  config: ServerConfig
  state: ServerRuntimeState
  /** data: URL of server-icon.png if present. */
  iconDataUrl?: string
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug' | 'command' | 'system' | 'chat'

export interface LogLine {
  id: number
  time: number
  text: string
  level: LogLevel
}

export interface StatsSample {
  t: number
  /** Process CPU, % of the whole machine (0..100). */
  cpu: number
  /** Resident memory of the java process, MB. */
  memMB: number
  tps: number | null
  mspt: number | null
  entities: number | null
  chunks: number | null
}

export interface ServerStats {
  serverId: string
  memMaxMB: number
  history: StatsSample[]
}

export type Gamemode = 'survival' | 'creative' | 'adventure' | 'spectator'

export interface GeoInfo {
  local?: boolean
  country?: string
  countryCode?: string
  city?: string
  isp?: string
}

export interface PlayerStats {
  deaths: number
  mobKills: number
  playerKills: number
  playTimeTicks: number
  blocksMined: number
  distanceCm: number
  jumps: number
  itemsCrafted: number
  damageDealt: number
  damageTaken: number
}

export interface PlayerPosition {
  x: number
  y: number
  z: number
  dimension: string
}

export interface PlayerInfo {
  name: string
  uuid?: string
  online: boolean
  afk: boolean
  ip?: string
  geo?: GeoInfo
  /** Milliseconds, null when the server software does not expose it. */
  ping: number | null
  loginAt?: number
  lastSeen?: number
  firstSeen?: number
  /** Detected client/brand: Java, Bedrock (Geyser), Fabric, Forge... */
  client?: string
  gamemode?: Gamemode
  health?: number
  food?: number
  xpLevel?: number
  pos?: PlayerPosition
  op: boolean
  opLevel?: number
  whitelisted: boolean
  banned: boolean
  banReason?: string
  ipBanned: boolean
  stats?: PlayerStats
}

export interface InventoryItem {
  slot: number
  id: string
  count: number
  damage?: number
  customName?: string
  enchantments?: { id: string; level: number }[]
}

export interface PlayerInventory {
  player: string
  uuid?: string
  found: boolean
  /** playerdata file modification time. */
  savedAt?: number
  /** Main inventory incl. hotbar (slots 0..35). */
  inventory: InventoryItem[]
  armor: { head?: InventoryItem; chest?: InventoryItem; legs?: InventoryItem; feet?: InventoryItem }
  offhand?: InventoryItem
  enderChest: InventoryItem[]
  selectedSlot?: number
  /** Simplified NBT tree for the raw inspector. */
  nbt?: unknown
  message?: string
}

/** Monthly price of the player rollback subscription, shown in the app (the bot sells it, see ROLLBACK_STARS in the cloud). */
export const ROLLBACK_STARS = 200
/** Server slots the subscription adds while paid (SUBSCRIPTION_SERVERS in the cloud). */
export const SUBSCRIPTION_SERVERS = 2

/** What a player rollback can return, each independently. */
export type RollbackPart = 'inventory' | 'ender' | 'xp' | 'position'

export interface RollbackState {
  found: boolean
  /** Inventory, armor, offhand and ender chest as the viewer shows them. */
  items: PlayerInventory
  xpLevel?: number
  pos?: { x: number; y: number; z: number; dimension: string }
  /** Minecraft DataVersion of the player file (item formats differ between versions). */
  dataVersion?: number
}

export interface RollbackPreview {
  player: string
  uuid: string
  backupId: string
  backupAt: number
  then: RollbackState
  now: RollbackState
  /** Items (by id) the player had in the backup and has fewer of now. */
  missing: { id: string; count: number }[]
  online: boolean
  /** false = the backup is from another game version: its items cannot be put into the current file. */
  compatible: boolean
  message?: string
}

export interface RollbackUndo {
  id: string
  player: string
  createdAt: number
  backupId: string
  parts: RollbackPart[]
}

export interface RollbackResult {
  undo: RollbackUndo
  kicked: boolean
}

/** One moment in a player's item history: now, or a backup. */
export interface ItemTimelinePoint {
  /** Absent for "now". */
  backupId?: string
  at: number
  found: boolean
  xpLevel?: number
  pos?: { x: number; y: number; z: number; dimension: string }
  /** What this moment has less of than the previous (older) one, and more of. */
  lost: { id: string; count: number }[]
  gained: { id: string; count: number }[]
  /** Rough value of what was lost (netherite and diamonds weigh most), to point at the worst moment. */
  lossScore: number
}

export interface ItemTimeline {
  player: string
  /** Newest first; the first point is the player's file right now. */
  points: ItemTimelinePoint[]
  /** The backup made right before the biggest loss: the one to roll back from. */
  suggestedBackupId?: string
}

/** A rectangle of the world to take back from a backup (block coordinates, corners inclusive). */
export interface AreaSpec {
  dimension: 'overworld' | 'nether' | 'end'
  x1: number
  z1: number
  x2: number
  z2: number
}

export interface AreaPreview {
  /** Chunks (16×16 columns) in the rectangle. */
  chunks: number
  /** Of them, chunks whose blocks differ between the backup and now. */
  changed: number
  /** Chunks the backup does not have (not generated then): they would be generated anew. */
  missingInBackup: number
  regionFiles: number
  running: boolean
}

export interface AreaUndo {
  id: string
  createdAt: number
  backupId: string
  area: AreaSpec
  chunks: number
}

/** The biggest area one rollback may touch: 64×64 chunks = 1024×1024 blocks. */
export const MAX_AREA_CHUNKS = 4096

/** The paid subscription (BlockPilot+) is active in a token signed by the cloud. */
export function plusActive(st: CloudStatus | null | undefined, now = Date.now()): boolean {
  // no status yet, or a build without the cloud: nothing can prove a subscription
  if (!st || !st.enabled) return false
  return !st.banned && !!st.rollbackUntil && st.rollbackUntil > now
}

export type PlayerAction =
  | { type: 'kick'; player: string; reason?: string }
  | { type: 'ban'; player: string; reason?: string }
  | { type: 'ban-ip'; target: string; reason?: string }
  | { type: 'pardon'; player: string }
  | { type: 'pardon-ip'; ip: string }
  | { type: 'op'; player: string }
  | { type: 'deop'; player: string }
  | { type: 'whitelist-add'; player: string }
  | { type: 'whitelist-remove'; player: string }
  | { type: 'mute'; player: string; reason?: string }
  | { type: 'unmute'; player: string }
  | { type: 'kill'; player: string }
  | { type: 'clear'; player: string; item?: string }
  | { type: 'gamemode'; player: string; mode: Gamemode }
  | { type: 'tp-to-player'; player: string; target: string }
  | { type: 'tp-player-here'; player: string; target: string }
  | { type: 'tp-coords'; player: string; x: number; y: number; z: number; dimension?: string }
  | { type: 'give'; player: string; item: string; count: number }
  | { type: 'message'; player: string; text: string }
  | { type: 'heal'; player: string }

export interface CommandResult {
  ok: boolean
  via: 'rcon' | 'stdin' | 'none'
  command?: string
  output?: string
  error?: string
}

export type ModFolder = 'mods' | 'plugins'
export type ModLoader = 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'bukkit' | 'paper' | 'unknown'

export interface ModUpdateInfo {
  projectId: string
  versionId: string
  versionNumber: string
  fileName: string
  url: string
  sha1?: string
  /** Modrinth projects the new version requires. */
  requires?: string[]
  gameVersions?: string[]
  loaders?: string[]
}

export interface ModInfo {
  fileName: string
  folder: ModFolder
  enabled: boolean
  size: number
  modifiedAt: number
  id?: string
  name: string
  version?: string
  description?: string
  authors?: string[]
  loader: ModLoader
  iconDataUrl?: string
  sha1?: string
  update?: ModUpdateInfo
}

export type ModRisk = 'verified' | 'unknown' | 'suspicious' | 'danger'

export interface ModFinding {
  kind: 'ioc' | 'executable' | 'remote-code' | 'broken' | 'host'
  level: 'danger' | 'suspicious'
  detail: string
}

export interface ModSecurityItem {
  folder: string
  fileName: string
  sha1: string
  enabled: boolean
  /** verified = Modrinth distributes exactly this file and nothing dangerous was found in it. */
  risk: ModRisk
  findings: ModFinding[]
  projectId?: string
  trusted: boolean
}

export interface ModSecurityReport {
  scannedAt: number
  items: ModSecurityItem[]
  /** Traces of known malware on this machine itself. */
  host: ModFinding[]
  modrinth: 'ok' | 'offline' | 'skipped'
}

export interface ModInstallResult {
  file: string
  status: 'installed' | 'replaced' | 'failed'
  error?: string
}

export interface ModrinthHit {
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  downloads: number
  iconUrl?: string
  categories: string[]
  installed?: boolean
}

export type CatalogSource = 'modrinth' | 'curseforge' | 'hangar' | 'spigot'

export interface CatalogQuery {
  source: CatalogSource
  query: string
  category?: string
  sort: 'relevance' | 'downloads' | 'newest' | 'updated'
  offset: number
}

export interface CatalogHit {
  source: CatalogSource
  /** Modrinth project id, Hangar slug or Spigot resource id. */
  id: string
  slug: string
  title: string
  description: string
  author: string
  downloads: number
  iconUrl?: string
  categories: string[]
  url: string
  /** false: premium or hosted elsewhere — only "open the page" is offered. */
  installable: boolean
  note?: string
  /** Spigot: tested for this Minecraft version (undefined = the author did not say). */
  compatible?: boolean
  installed?: boolean
}

export interface CatalogPage {
  hits: CatalogHit[]
  total: number
  offset: number
}

export interface CatalogCollection {
  id: string
  title: string
  hits: CatalogHit[]
}

export interface FileEntry {
  name: string
  /** Path relative to the server root, with forward slashes. */
  path: string
  isDirectory: boolean
  size: number
  modifiedAt: number
}

export interface FileContent {
  path: string
  size: number
  binary: boolean
  tooLarge: boolean
  content: string
}

export type BackupType = 'auto' | 'manual'

export interface BackupInfo {
  /** `auto/<file>` or `manual/<file>` */
  id: string
  type: BackupType
  fileName: string
  filePath: string
  createdAt: number
  size: number
  comment?: string
  scope: BackupScope
  worlds: string[]
  serverVersion?: string
  /** The archive exists but is not certain to be complete (e.g. the server did not confirm save-all). */
  warning?: string
}

/** Copies of backups in the user's Google Drive (app-wide). */
export interface DriveSettings {
  /** Copy new backups to the connected Drive. */
  enabled: boolean
  /** Copies kept per server on the Drive (the newest). */
  keep: number
  /** Auto backups go up at most this often, hours; manual ones always. */
  everyHours: number
}

export interface DriveServerStatus {
  serverId: string
  state: 'idle' | 'uploading' | 'ok' | 'error'
  /** 0..1 while uploading */
  progress?: number
  fileName?: string
  error?: string
  at?: number
}

export interface DriveStatus {
  /** This build can sign in to Google (the official builds carry the app's Google client). */
  available: boolean
  connected: boolean
  email?: string
  settings: DriveSettings
  /** Connecting is only possible in the desktop app (Google's sign-in comes back to this computer). */
  canConnect: boolean
}

/** A backup copy on the Drive. */
export interface DriveBackup {
  id: string
  name: string
  size: number
  createdAt: number
}

export interface BackupStatus {
  serverId: string
  running: boolean
  runningType?: BackupType
  phase?: string
  /** 0..1 */
  progress?: number
  nextAutoAt: number | null
  lastAutoAt?: number
  lastError?: string
  autoCount: number
  manualCount: number
  totalSize: number
}

export interface JavaInstall {
  path: string
  version: string
  major: number
  vendor?: string
  /** Downloaded by BlockPilot into its runtimes folder. */
  managed?: boolean
}

export interface FolderInspection {
  directory: string
  exists: boolean
  suggestedName: string
  type: ServerType
  version: string
  jarCandidates: string[]
  suggestedJar: string
  hasEula: boolean
  eulaAccepted: boolean
  hasProperties: boolean
  hasWorld: boolean
  recommendedJava: number
  memoryMaxGB?: number
  iconDataUrl?: string
}

export interface NewServerInput {
  name: string
  directory: string
  jarFile: string
  javaPath: string
  memoryMaxGB: number
  memoryMinGB?: number
  jvmArgs?: string
  type: ServerType
  version: string
  autoRcon: boolean
  icon?: ServerIconPreset
  acceptEula?: boolean
}

export type CatalogType = 'vanilla' | 'paper' | 'purpur' | 'fabric' | 'forge' | 'neoforge'

export interface CatalogVersion {
  id: string
  stable: boolean
}

export interface CreateServerInput {
  /** Empty = "<Core> <version>". */
  name?: string
  /** Parent folder, the server folder is created inside it. Empty = default servers folder. */
  parentDirectory?: string
  /** Empty = derived from the name (made unique). */
  folderName?: string
  type: CatalogType
  version: string
  /** 'auto' = pick a matching installed Java or download one. */
  javaPath: string
  /** 0 / undefined = automatic from system RAM and core type. */
  memoryMaxGB?: number
  acceptEula: boolean
  autoRcon: boolean
  icon?: ServerIconPreset
  jvmArgs?: string
  /** Start the server right after installation. */
  startAfter?: boolean
  /** Friends play without a licence (TLauncher…): online-mode=false. The whitelist stays the owner's choice. */
  offlineMode?: boolean
  /** Build the server from a Modrinth modpack: a local .mrpack file or a Modrinth project id. type/version come from the pack. */
  /** `versionId`: a Modrinth version of the pack; omitted = the newest release. */
  modpack?: { path?: string; projectId?: string; versionId?: string; source?: ModpackSource; slug?: string }
  /** Moving in (Aternos…): a world .zip picked with servers.pickWorldZip, put in before the first start. */
  worldZip?: string
  /** A ready-made plugin server (shared/templates.ts): its plugins and settings. */
  template?: 'smp' | 'anarchy' | 'skyblock' | 'hardcore'
}

export interface ModpackInfo {
  name: string
  version: string
  summary?: string
  type: CatalogType
  mcVersion: string
  loaderVersion?: string
  files: number
  /** Files installed on the server (the rest are client-only). */
  serverFiles: number
  clientOnly: number
  sizeBytes: number
}

export interface ClientPackResult {
  path: string
  /** mods referenced by Modrinth download links */
  fromModrinth: number
  /** jars not on Modrinth, packed into the file itself */
  bundled: string[]
  /** server-only mods left out */
  skippedServerOnly: string[]
  loader: string
  minecraft: string
}

/** One installable version of a Modrinth modpack, newest first. */
export interface ModpackVersion {
  id: string
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  type: 'release' | 'beta' | 'alpha'
  published: string
}

export type ModpackSource = 'modrinth' | 'curseforge'

/** A server's modpack: what the players need on their side. */
export interface ServerPack {
  source: ModpackSource
  projectId?: string
  slug?: string
  name: string
  version: string
  loader: CatalogType
  mcVersion: string
  loaderVersion?: string
  /** File name of the kept pack in <server>/.blockpilot/pack/. */
  file: string
}

/** "Pack for players" on the Overview tab. */
export interface PlayerPackInfo {
  /** A modded server: there is something to give the players. */
  available: boolean
  /** Built from a modpack (complete, client-only mods too); otherwise made from the server's mods. */
  pack?: Omit<ServerPack, 'file'> & { url?: string }
  loader: string
  mcVersion: string
  /** The Minecraft folder was found on this computer. */
  minecraftFound: boolean
  /** Installed into this computer's Minecraft before. */
  installed?: { profileName: string; at: number }
}

/** Themes of the modpack catalog (mapped to each site's own categories). */
export type PackCategory = 'horror' | 'adventure' | 'tech' | 'magic' | 'hardcore' | 'skyblock' | 'light' | 'vanilla'
export const PACK_CATEGORIES: PackCategory[] = ['horror', 'adventure', 'tech', 'magic', 'hardcore', 'skyblock', 'light', 'vanilla']

export interface ModpackQuery {
  query?: string
  category?: PackCategory
  sort?: 'popular' | 'newest' | 'updated'
  /** Minecraft version, e.g. 1.20.1 */
  gameVersion?: string
  loader?: 'fabric' | 'forge' | 'neoforge'
  offset?: number
}

export interface ModpackPage {
  hits: ModpackHit[]
  /** How many packs match in all. */
  total: number
}

/** Page size of the modpack catalog. */
export const PACK_PAGE = 24

export interface ModpackHit {
  /** Absent = Modrinth. */
  source?: ModpackSource
  projectId: string
  slug: string
  title: string
  description: string
  downloads: number
  iconUrl?: string
  gameVersions: string[]
  loaders: string[]
}

export interface ProgressEvent {
  taskId: string
  phase: string
  progress?: number
  done?: boolean
  error?: string
  /** Multi-step tasks (server wizard): index of the current step and the step titles. */
  step?: number
  steps?: string[]
}

export type NatType = 'public' | 'cgnat' | 'double-nat' | 'vpn' | 'unknown'

/** An address of this computer that friends can use (home network or a virtual LAN such as Radmin VPN). */
export interface LocalAddress {
  kind: 'lan' | 'vpn'
  /** "Radmin VPN", "Hamachi", "ZeroTier", "Tailscale" for kind 'vpn' */
  name: string
  address: string
}

export interface NetworkReport {
  serverId: string
  running: boolean
  port: number
  /** server-ip from server.properties (should be empty to accept outside connections). */
  bindIp: string
  lanIp: string
  /** Virtual LANs this computer is in (Radmin VPN, Hamachi, ZeroTier, Tailscale). */
  vpnAddresses: LocalAddress[]
  gatewayIp?: string
  publicIp?: string
  upnp: {
    available: boolean
    routerName?: string
    wanIp?: string
    /** TCP port currently mapped to this computer. */
    mapped: boolean
    /** Mapped to a different computer on the LAN. */
    mappedElsewhere?: string
    error?: string
    /** A UPnP device answered, but it is not this computer's router (mesh node, TV box, second router). */
    ignored?: string
  }
  /** Who made the router (from UPnP or its login page) — picks the right instructions. */
  router?: { vendor?: import('./routers').RouterVendor; model?: string }
  /** Double NAT: the device in front of the router (ISP modem/terminal), found with a short traceroute. */
  upstreamIp?: string
  nat: NatType
  /** Windows only: inbound rule created by BlockPilot. */
  firewall: 'ok' | 'missing' | 'not-windows'
  /** Windows only: enabled inbound block rules for Java (names). They override any allow rule. */
  javaBlocked?: string[]
  bedrockPort?: number
  autoOpen: boolean
}

export interface ExternalCheck {
  reachable: boolean
  address: string
  checkedAt: number
  motd?: string
  cached?: boolean
  error?: string
}

export interface AdminLists {
  whitelistEnabled: boolean
  whitelist: { name: string; uuid?: string }[]
  ops: { name: string; uuid?: string; level: number }[]
  bannedPlayers: { name: string; uuid?: string; reason?: string; source?: string; created?: string; expires?: string }[]
  bannedIps: { ip: string; reason?: string; source?: string; created?: string; expires?: string }[]
}

export interface GameruleValue {
  name: string
  value: string | null
}

export interface AppSettings {
  /** Look up player IP geolocation via ip-api.com (sends player IPs to that service). */
  geoIpEnabled: boolean
  /** Folder that contains backups (`<root>/<serverId>/{auto,manual}`); empty = default. */
  backupRoot: string
  /** Seconds to wait after `stop` before killing the process. */
  stopTimeoutSec: number
  /** Ask before quitting when servers are running. */
  confirmOnQuit: boolean
  /** Closing the window keeps BlockPilot in the tray (servers go on running). Absent = on. */
  trayOnClose?: boolean
  /** Start BlockPilot with Windows/macOS, hidden in the tray. */
  launchAtLogin?: boolean
  /** Minutes without movement to mark a player AFK. */
  afkMinutes: number
  /** Copy every backup to this folder too (e.g. a Яндекс Диск / Google Drive / OneDrive folder). Empty = off. */
  backupMirror?: string
  /** Google Drive copies of backups (when a Drive is connected). */
  drive?: DriveSettings
  /** Interface language; 'auto' follows the system locale. */
  language: 'auto' | 'ru' | 'en'
  /** Resource protection thresholds (absent = defaults). */
  protection?: ProtectionSettings
  /** false = the welcome and quick tour are still to show (a real first start only). */
  onboardingDone?: boolean
}

export interface ProtectionSettings {
  /** Watch the computer's memory and disks and warn. */
  enabled: boolean
  /** Warn when the computer's RAM is this full, % (critical at +10, at least 95). */
  ramWarnPercent: number
  /** Warn when a disk with servers or backups has less free space, GB (critical below a fifth of it, at most 2 GB). */
  diskWarnGB: number
  /** Warn when a server's Java process uses this share of its memory limit, % (only when -Xms is below -Xmx). */
  javaWarnPercent: number
}

export const DEFAULT_PROTECTION: ProtectionSettings = { enabled: true, ramWarnPercent: 85, diskWarnGB: 10, javaWarnPercent: 95 }

export type ProtectionLevel = 'normal' | 'warning' | 'critical'

export interface HostStats {
  t: number
  /** Whole-machine CPU, % (null until two samples exist). */
  cpu: number | null
  memTotalMB: number
  /** What programs can still get without swapping (Linux MemAvailable, macOS free+inactive, Windows free). */
  memAvailableMB: number
  disks: { path: string; label: string; freeGB: number; totalGB: number }[]
}

export interface ProtectionAlert {
  key: string
  level: Exclude<ProtectionLevel, 'normal'>
  title: string
  detail: string
  serverId?: string
  since: number
}

export interface ProtectionStatus {
  enabled: boolean
  level: ProtectionLevel
  host: HostStats | null
  alerts: ProtectionAlert[]
}

export interface AppInfo {
  version: string
  platform: string
  userDataDir: string
  defaultBackupRoot: string
  totalMemGB: number
  cpuCount: number
  /** Where the wizard creates new servers by default. */
  defaultServersDir: string
  demo?: boolean
}

/** Account / licence state from BlockPilot Cloud. */
export interface CloudStatus {
  /** false = this build has no cloud configured: free tier, nothing is sent. */
  enabled: boolean
  /** The user accepted the data notice. */
  consent: boolean
  mode: 'disabled' | 'needs-consent' | 'online' | 'cached' | 'offline'
  /** null = unlimited. */
  maxServers: number | null
  free: number
  banned: boolean
  banReason?: string
  telegram?: { id: number; username?: string }
  /** Player rollback subscription paid until (ms), from the signed token; absent = none. */
  rollbackUntil?: number
  installId?: string
  lastSync?: number
  error?: string
}

export interface UpdateStatus {
  state: 'dev' | 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'error'
  currentVersion: string
  /** Version being downloaded / ready to install. */
  version?: string
  progress?: number
  error?: string
}

export interface ToastEvent {
  kind: 'info' | 'success' | 'warning' | 'error'
  title: string
  message?: string
}

/** Events pushed from the main process to the renderer. */
export interface CraftEvents {
  'servers:changed': ServerSummary[]
  'server:state': ServerRuntimeState
  'server:log': { serverId: string; lines: LogLine[] }
  'server:stats': { serverId: string; sample: StatsSample; memMaxMB: number }
  'players:changed': { serverId: string; players: PlayerInfo[] }
  'mods:changed': { serverId: string }
  'backup:status': BackupStatus
  'backups:changed': { serverId: string }
  'progress': ProgressEvent
  'toast': ToastEvent
  'update': UpdateStatus
  'cloud': CloudStatus
  'tunnel': TunnelStatus
  'vps:log': { line: string; step?: string }
  'drive:status': DriveServerStatus
  protection: ProtectionStatus
}

export type ToolId = 'spark' | 'chunky' | 'bluemap'

export interface ServerToolsStatus {
  installed: Record<ToolId, boolean>
  /** BlueMap is installed but waits for permission to download Minecraft assets. */
  bluemapNeedsAccept: boolean
  bluemapPort: number
  netherExists: boolean
  endExists: boolean
}

export interface TelegramEvents {
  crash: boolean
  startStop: boolean
  players: boolean
  backups: boolean
}

export interface TelegramStatus {
  configured: boolean
  botUsername?: string
  linked: boolean
  chatTitle?: string
  events: TelegramEvents
  /** Chat bridge: game chat goes to the linked chat and messages from it go into the game (BlockPilot+). */
  bridge: boolean
  polling: boolean
  error?: string
}

export interface TunnelStatus {
  state: 'off' | 'claiming' | 'downloading' | 'starting' | 'running' | 'error'
  /** This computer is linked to a playit.gg account. */
  linked?: boolean
  /** Bedrock (Geyser) tunnel address, when there is one. */
  bedrockAddress?: string
  /** playit.gg account state: "ready", "guest", "email-not-verified"… */
  accountStatus?: string
  /** First run: link to attach the agent to a playit.gg account. */
  claimUrl?: string
  /** Public addresses for friends; empty while the agent is not connected (they would lead nowhere). */
  addresses: string[]
  /** The server port this tunnel leads to. */
  port?: number
  /** Why "starting" takes long: no free place for a computer in the account, or playit.gg cannot be reached. */
  problem?: 'limit' | 'network'
  /** Does the server answer at its public address? */
  check?: 'checking' | 'ok' | 'no-answer' | 'server-off'
  /** Last agent output lines (for the details view). */
  lines: string[]
  error?: string
}
