// Runtime checks for everything that crosses into the main process (Electron IPC and the 24/7 web API).
// TypeScript types vanish at runtime: a compromised renderer or a hand-written web request can send anything.
// Every API method has an argument schema here (the mapped type makes a missing one a compile error);
// withValidation() wraps the API so each call is checked before any handler runs.
import { PERMISSIONS, ROLES } from '@shared/access'
import type { ApiImpl, InvokeApi, Namespace } from '@shared/api'
import { t } from '@shared/i18n'

export class InvalidRequestError extends Error {}

/** Returns the checked (and for objects: cleaned) value, or throws with the path of the bad field. */
export type V<T = unknown> = (value: unknown, path: string) => T

const fail = (path: string, what: string): never => {
  throw new InvalidRequestError(t("Неверные данные запроса ({0}): {1}", path, what))
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const CONTROL_EXCEPT_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

interface StrOpts {
  min?: number
  max: number
  pattern?: RegExp
  /** Allow newlines and tabs (file contents, multi-line text). */
  multiline?: boolean
}

export const str =
  (o: StrOpts): V<string> =>
  (v, p) => {
    if (typeof v !== 'string') return fail(p, t("нужна строка"))
    if (v.length < (o.min ?? 0) || v.length > o.max) return fail(p, t("длина от {0} до {1}", o.min ?? 0, o.max))
    if ((o.multiline ? CONTROL_EXCEPT_TEXT : CONTROL).test(v)) return fail(p, t("недопустимые символы"))
    if (o.pattern && !o.pattern.test(v)) return fail(p, t("неверный формат"))
    return v
  }

export const num =
  (min: number, max: number, integer = false): V<number> =>
  (v, p) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || (integer && !Number.isInteger(v)) || v < min || v > max)
      return fail(p, integer ? t("целое число от {0} до {1}", min, max) : t("число от {0} до {1}", min, max))
    return v
  }
export const int = (min: number, max: number) => num(min, max, true)

export const bool: V<boolean> = (v, p) => (typeof v === 'boolean' ? v : fail(p, t("нужно да/нет")))

export const oneOf =
  <T extends string>(...values: readonly T[]): V<T> =>
  (v, p) =>
    typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : fail(p, t("одно из: {0}", values.join(', ')))

/** Missing, undefined and null (what JSON makes of undefined in arrays) are all "not given". */
export const opt =
  <T>(inner: V<T>): V<T | undefined> =>
  (v, p) =>
    v === undefined || v === null ? undefined : inner(v, p)

export const arr =
  <T>(inner: V<T>, max: number): V<T[]> =>
  (v, p) => {
    if (!Array.isArray(v)) return fail(p, t("нужен список"))
    if (v.length > max) return fail(p, t("не больше {0} элементов", max))
    return Array.from(v, (x, i) => inner(x, `${p}[${i}]`))
  }

type Shape = Record<string, V>
type Out<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> }

/**
 * An object with exactly these fields. `unknown: 'reject'` refuses any other field; 'drop' leaves it out —
 * for objects the renderer echoes back from stored data (old configs may carry fields no longer used).
 * `partial`: every field optional (patches).
 */
export const obj =
  <S extends Shape>(shape: S, o: { unknown?: 'reject' | 'drop'; partial?: boolean } = {}): V<Partial<Out<S>>> =>
  (v, p) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(p, t("нужен объект"))
    const src = v as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(src)) {
      if (Object.hasOwn(shape, k)) continue
      if ((o.unknown ?? 'reject') === 'reject') return fail(`${p}.${k}`, t("неизвестное поле"))
    }
    for (const [k, check] of Object.entries(shape)) {
      if (!Object.hasOwn(src, k)) {
        if (!o.partial) {
          const r = check(undefined, `${p}.${k}`) // optional fields accept undefined, required ones throw
          if (r !== undefined) out[k] = r
        }
        continue
      }
      out[k] = check(src[k], `${p}.${k}`)
    }
    return out as Partial<Out<S>>
  }

export const record =
  <T>(key: V<string>, value: V<T>, maxKeys: number): V<Record<string, T>> =>
  (v, p) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(p, t("нужен объект"))
    const entries = Object.entries(v as Record<string, unknown>)
    if (entries.length > maxKeys) return fail(p, t("не больше {0} полей", maxKeys))
    const out: Record<string, T> = Object.create(null)
    for (const [k, x] of entries) out[key(k, `${p} (key)`)] = value(x, `${p}.${k}`)
    return out
  }

/** One of several object shapes, chosen by its `type` field. */
export const tagged =
  (shapes: Record<string, Shape>): V =>
  (v, p) => {
    const type = (v as { type?: unknown } | null)?.type
    if (typeof type !== 'string' || !Object.hasOwn(shapes, type)) return fail(`${p}.type`, t("неизвестный тип"))
    return obj({ type: oneOf(type), ...shapes[type] })(v, p)
  }

// ------------------------------------------------------------------ building blocks

const ID = str({ min: 1, max: 64, pattern: /^[A-Za-z0-9_-]+$/ })
const TASK = str({ min: 1, max: 100, pattern: /^[\w.:-]+$/ })
/** An absolute or relative file-system path (checked again where it is used). */
const PATH = str({ min: 1, max: 4096 })
const PERM = oneOf(...PERMISSIONS)
const SERVER_SET = (v: unknown, p: string): '*' | string[] => (v === '*' ? '*' : arr(ID, 500)(v, p))
const PASSWORD = str({ min: 1, max: 200 })
/** A path inside a server folder; '' = the folder itself. Traversal is refused by safeResolve. */
const REL = str({ max: 4096 })
const FILE_NAME = str({ min: 1, max: 255, pattern: /^[^/\\]+$/ })
const TITLE = str({ max: 300 })
const SHORT = str({ max: 200 })
const SECRET = str({ min: 1, max: 1024 })
const VERSION = str({ max: 100 })
const PROJECT = str({ min: 1, max: 128, pattern: /^[\w./-]+$/ })
const AUDIT_FILTER = obj(
  {
    serverId: opt(ID),
    category: opt(oneOf('server', 'files', 'mods', 'backups', 'players', 'security', 'integrations', 'settings', 'world', 'system')),
    result: opt(oneOf('ok', 'failed', 'warning')),
    source: opt(oneOf('local', 'web', 'telegram', 'system')),
    q: opt(str({ max: 200 })),
    from: opt(num(0, 1e14, true)),
    to: opt(num(0, 1e14, true))
  },
  { unknown: 'drop', partial: true }
)
const COORD = num(-30_000_000, 30_000_000, true)
const AREA = obj({ dimension: oneOf('overworld', 'nether', 'end'), x1: COORD, z1: COORD, x2: COORD, z2: COORD })
const PLAYER = str({ min: 1, max: 40, pattern: /^[A-Za-z0-9_.*-]+$/ })
const REASON = opt(str({ max: 256 }))
/** One console line: no newline, or a single call could run several commands. */
const COMMAND = str({ min: 1, max: 4096 })
const ARGS_LINE = str({ max: 8192 })
const HOST = str({ min: 1, max: 253 })
const PORT = int(1, 65535)
const SERVER_TYPE = oneOf('vanilla', 'paper', 'purpur', 'spigot', 'fabric', 'quilt', 'forge', 'neoforge', 'unknown')
const CATALOG_TYPE = oneOf('vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge')
const ICON = oneOf('grass', 'stone', 'nether', 'end', 'sand', 'diamond')
const FOLDER = oneOf('mods', 'plugins')
const SOURCE = oneOf('modrinth', 'curseforge', 'hangar', 'spigot')
const MEMORY = num(0, 1024)
const TIME = str({ min: 5, max: 5, pattern: /^\d{2}:\d{2}$/ })

const BACKUP = {
  autoEnabled: bool,
  intervalMinutes: num(1, 24 * 60),
  maxAutoBackups: num(1, 100),
  onlyWhenRunning: bool,
  scope: oneOf('worlds', 'full')
}

/** Everything ServerSettingsDialog sends back (the config without id/createdAt). */
const SERVER_PATCH = obj(
  {
    name: str({ min: 1, max: 100 }),
    directory: PATH,
    jarFile: str({ min: 1, max: 1024 }),
    javaPath: str({ min: 1, max: 4096 }),
    memoryMinGB: MEMORY,
    memoryMaxGB: MEMORY,
    jvmArgs: ARGS_LINE,
    serverArgs: ARGS_LINE,
    type: SERVER_TYPE,
    version: VERSION,
    autoRcon: bool,
    rconPort: opt(PORT),
    rconPassword: opt(str({ max: 128 })),
    autoRestart: bool,
    startOnLaunch: opt(bool),
    backup: obj(BACKUP, { partial: true }),
    icon: ICON,
    openPortOnStart: opt(bool),
    tunnelAddress: opt(str({ max: 260 })),
    schedule: opt(
      obj({
        restartEnabled: bool,
        restartTime: TIME,
        warnPlayers: bool,
        backupBeforeRestart: bool,
        commands: arr(obj({ time: TIME, command: str({ max: 1000 }) }), 50)
      })
    ),
    sleep: opt(obj({ enabled: bool, emptyMinutes: num(1, 24 * 60), wakeOnJoin: bool })),
    watchdog: opt(
      obj(
        {
          enabled: bool,
          mode: oneOf('notify', 'once', 'multi'),
          maxAttempts: int(1, 10),
          baseDelaySec: int(1, 3600),
          maxDelaySec: int(1, 24 * 3600),
          resetAfterMin: int(1, 7 * 24 * 60),
          checkIntervalSec: int(5, 3600),
          confirmChecks: int(1, 20),
          startTimeoutMin: int(1, 120),
          telegram: bool
        },
        { unknown: 'drop', partial: true }
      )
    )
  },
  { unknown: 'drop', partial: true }
)

/** The exact item id format is checked where the command is built (CraftCore actionToCommands). */
const ITEM = str({ min: 1, max: 100 })

const PLAYER_ACTION = tagged({
  kick: { player: PLAYER, reason: REASON },
  ban: { player: PLAYER, reason: REASON },
  'ban-ip': { target: str({ min: 1, max: 64 }), reason: REASON },
  pardon: { player: PLAYER },
  'pardon-ip': { ip: str({ min: 1, max: 64, pattern: /^[0-9a-fA-F.:]+$/ }) },
  op: { player: PLAYER },
  deop: { player: PLAYER },
  'whitelist-add': { player: PLAYER },
  'whitelist-remove': { player: PLAYER },
  mute: { player: PLAYER, reason: REASON },
  unmute: { player: PLAYER },
  kill: { player: PLAYER },
  clear: { player: PLAYER, item: opt(ITEM) },
  gamemode: { player: PLAYER, mode: oneOf('survival', 'creative', 'adventure', 'spectator') },
  'tp-to-player': { player: PLAYER, target: PLAYER },
  'tp-player-here': { player: PLAYER, target: PLAYER },
  'tp-coords': { player: PLAYER, x: num(-3e7, 3e7), y: num(-3e7, 3e7), z: num(-3e7, 3e7), dimension: opt(str({ max: 100 })) },
  give: { player: PLAYER, item: ITEM, count: num(0, 1_000_000) },
  message: { player: PLAYER, text: str({ min: 1, max: 256 }) },
  heal: { player: PLAYER }
})

/** 'core', 'bedrock:geyser' or '<mods|plugins>/<file name>' (no folders, no '..'). */
const UPDATE_KEY = str({ min: 1, max: 300, pattern: /^(core|bedrock:(geyser|floodgate)|(mods|plugins)\/[^/\\]+)$/ })

const CLONE_INPUT = obj({
  mode: oneOf('full', 'fresh'),
  name: str({ max: 100 }),
  parentDirectory: opt(PATH),
  folderName: opt(str({ max: 255, pattern: /^[^/\\]*$/ })),
  whileRunning: opt(oneOf('hot', 'stop'))
})

type Schemas = { [NS in Namespace]: { [M in keyof InvokeApi[NS]]: V[] } }

/** A Google Drive file id. */
const DRIVE_ID = str({ min: 1, max: 200, pattern: /^[\w-]+$/ })

export const SCHEMAS: Schemas = {
  app: {
    getInfo: [],
    getSettings: [],
    // the renderer sends the whole settings object back; unknown (old) fields are left out
    updateSettings: [
      obj(
        {
          geoIpEnabled: bool,
          // empty = the default folder (the field shows it as a placeholder)
          backupRoot: str({ max: 4096 }),
          stopTimeoutSec: num(1, 3600),
          confirmOnQuit: bool,
          trayOnClose: opt(bool),
          launchAtLogin: opt(bool),
          afkMinutes: num(0, 1440),
          backupMirror: opt(str({ max: 4096 })),
          language: oneOf('auto', 'ru', 'en'),
          onboardingDone: opt(bool),
          protection: opt(obj({ enabled: bool, ramWarnPercent: num(50, 99, true), diskWarnGB: num(1, 10_000), javaWarnPercent: num(50, 100, true) }))
        },
        { unknown: 'drop', partial: true }
      )
    ],
    selectDirectory: [opt(TITLE), opt(PATH)],
    selectFile: [TITLE, opt(PATH), opt(arr(str({ min: 1, max: 20, pattern: /^[\w]+$/ }), 30))],
    openPath: [PATH],
    showItemInFolder: [PATH],
    openExternal: [str({ min: 1, max: 4096, pattern: /^https?:\/\//i })],
    diagnostics: [],
    openLogs: [],
    checkUpdates: [],
    updateStatus: [],
    installUpdate: [],
    minimize: [],
    toggleMaximize: [],
    close: [],
    protection: []
  },
  java: {
    detect: [],
    probe: [PATH],
    requirement: [VERSION],
    ensure: [int(8, 99), TASK]
  },
  servers: {
    list: [],
    inspectFolder: [PATH],
    add: [
      obj({
        name: str({ min: 1, max: 100 }),
        directory: PATH,
        jarFile: str({ min: 1, max: 1024 }),
        javaPath: str({ min: 1, max: 4096 }),
        memoryMaxGB: MEMORY,
        memoryMinGB: opt(MEMORY),
        jvmArgs: opt(ARGS_LINE),
        type: SERVER_TYPE,
        version: VERSION,
        autoRcon: bool,
        icon: opt(ICON),
        acceptEula: opt(bool)
      })
    ],
    update: [ID, SERVER_PATCH],
    remove: [ID, bool],
    start: [ID, opt(obj({ skipModCheck: opt(bool) }))],
    stop: [ID],
    forceStop: [ID],
    restart: [ID],
    dismissDiagnosis: [ID],
    resetBrokenConfigs: [ID],
    acceptEula: [ID],
    sendCommand: [ID, COMMAND],
    getLogs: [ID],
    clearLogs: [ID],
    getStats: [ID],
    openFolder: [ID],
    catalogVersions: [CATALOG_TYPE, opt(bool)],
    create: [
      obj({
        name: opt(str({ max: 100 })),
        parentDirectory: opt(PATH),
        folderName: opt(str({ max: 255 })),
        type: CATALOG_TYPE,
        version: VERSION,
        javaPath: str({ min: 1, max: 4096 }),
        memoryMaxGB: opt(MEMORY),
        acceptEula: bool,
        autoRcon: bool,
        icon: opt(ICON),
        jvmArgs: opt(ARGS_LINE),
        startAfter: opt(bool),
        offlineMode: opt(bool),
        modpack: opt(obj({ path: opt(PATH), projectId: opt(PROJECT), versionId: opt(str({ min: 1, max: 64, pattern: /^[\w-]+$/ })), source: opt(oneOf('modrinth', 'curseforge')), slug: opt(str({ max: 128, pattern: /^[\w.-]+$/ })) })),
        worldZip: opt(PATH),
        template: opt(oneOf('smp', 'anarchy', 'skyblock', 'hardcore'))
      }),
      TASK
    ],
    inspectModpack: [PATH],
    exportClientPack: [ID, opt(str({ max: 300 }))],
    playerPack: [ID],
    pickWorldZip: [],
    templateVersions: [oneOf('smp', 'anarchy', 'skyblock', 'hardcore')],
    savePlayerPack: [ID],
    installPlayerPack: [ID, TASK],
    searchModpacks: [
      obj({
        query: opt(SHORT),
        category: opt(oneOf('horror', 'adventure', 'tech', 'magic', 'hardcore', 'skyblock', 'light', 'vanilla')),
        sort: opt(oneOf('popular', 'newest', 'updated')),
        gameVersion: opt(str({ max: 20, pattern: /^[\w.-]+$/ })),
        loader: opt(oneOf('fabric', 'forge', 'neoforge')),
        offset: opt(int(0, 100_000))
      }),
      opt(oneOf('modrinth', 'curseforge'))
    ],
    modpackVersions: [PROJECT, opt(oneOf('modrinth', 'curseforge'))],
    clonePlan: [ID, CLONE_INPUT],
    clone: [ID, CLONE_INPUT, TASK],
    cancelClone: [TASK]
  },
  players: {
    analytics: [ID, int(1, 180)],
    list: [ID],
    inventory: [ID, PLAYER],
    action: [ID, PLAYER_ACTION],
    itemIcons: [ID, arr(str({ min: 1, max: 120, pattern: /^[a-z0-9_:./-]+$/ }), 1000)],
    rollbackPreview: [ID, PLAYER, str({ min: 1, max: 300 })],
    rollback: [ID, PLAYER, str({ min: 1, max: 300 }), arr(oneOf('inventory', 'ender', 'xp', 'position'), 4)],
    rollbackUndoList: [ID],
    rollbackUndo: [ID, str({ min: 1, max: 64, pattern: /^[\w-]+$/ })],
    rollbackTimeline: [ID, PLAYER]
  },
  cloud: { status: [], acceptConsent: [], decline: [], refresh: [], linkTelegram: [], openBot: [], openRollback: [] },
  tools: {
    status: [ID],
    install: [ID, oneOf('spark', 'chunky', 'bluemap')],
    sparkProfile: [ID],
    chunky: [ID, oneOf('start', 'pause', 'continue', 'cancel'), opt(int(1, 1_000_000))],
    acceptBluemap: [ID],
    resetDimension: [ID, oneOf('nether', 'end')]
  },
  telegram: {
    status: [],
    setToken: [str({ min: 1, max: 200 })],
    clear: [],
    link: [],
    setEvents: [obj({ crash: bool, startStop: bool, players: bool, backups: bool }, { partial: true })],
    setBridge: [bool],
    test: []
  },
  network: {
    tunnelStatus: [],
    tunnelStart: [ID],
    tunnelUnlink: [],
    tunnelStop: [],
    setTunnelAddress: [ID, str({ max: 260 })],
    addresses: [],
    diagnose: [ID],
    openPort: [ID],
    closePort: [ID],
    checkExternal: [ID],
    allowFirewall: [ID],
    unblockJava: [ID],
    setAutoOpen: [ID, bool],
    bedrockStatus: [ID],
    installBedrock: [ID]
  },
  admin: {
    lists: [ID],
    gamerules: [ID, arr(str({ min: 1, max: 64, pattern: /^\w+$/ }), 300)],
    setGamerule: [ID, str({ min: 1, max: 64, pattern: /^\w+$/ }), str({ max: 32, pattern: /^[\w.-]*$/ })],
    // a 64×64 PNG is a few KB; 200 000 base64 chars is far more than any real one
    setServerIcon: [ID, opt(str({ min: 8, max: 200_000, pattern: /^[A-Za-z0-9+/]+=*$/ }))],
    setHardcore: [ID, bool],
    setHardcoreWipe: [ID, bool],
    cancelHardcoreWipe: [ID]
  },
  mods: {
    securityScan: [ID],
    trustJar: [ID, str({ min: 40, max: 40, pattern: /^[a-f0-9]{40}$/ }), bool],
    list: [ID],
    setEnabled: [ID, FOLDER, FILE_NAME, bool],
    remove: [ID, FOLDER, FILE_NAME],
    install: [ID, arr(PATH, 500)],
    openFolder: [ID, opt(FOLDER)],
    reveal: [ID, FOLDER, FILE_NAME],
    checkUpdates: [ID],
    update: [ID, FOLDER, FILE_NAME],
    updateAll: [ID, TASK],
    searchModrinth: [ID, SHORT],
    installModrinth: [ID, PROJECT],
    catalogInfo: [ID],
    searchCatalog: [
      ID,
      obj({ source: SOURCE, query: SHORT, category: opt(str({ max: 64 })), sort: oneOf('relevance', 'downloads', 'newest', 'updated'), offset: int(0, 100_000) })
    ],
    curseforgeStatus: [],
    setCurseforgeKey: [str({ max: 200 })],
    featured: [ID],
    installCatalog: [ID, SOURCE, PROJECT],
    doctor: [ID],
    fixIssues: [ID, opt(arr(str({ min: 1, max: 128 }), 1000))]
  },
  files: {
    list: [ID, REL],
    read: [ID, REL],
    write: [ID, REL, str({ max: 20 * 1024 * 1024, multiline: true })],
    mkdir: [ID, REL],
    createFile: [ID, REL],
    remove: [ID, REL],
    rename: [ID, REL, FILE_NAME],
    reveal: [ID, REL],
    openExternal: [ID, REL],
    importFiles: [ID, REL, arr(PATH, 1000)]
  },
  properties: {
    get: [ID],
    // one key=value line each: a newline in a value would smuggle in extra properties
    save: [ID, record(str({ min: 1, max: 100, pattern: /^[\w.-]+$/ }), str({ max: 4096 }), 500)]
  },
  backups: {
    list: [ID],
    status: [ID],
    createManual: [ID, opt(str({ max: 200 }))],
    runAutoNow: [ID],
    restore: [ID, str({ min: 1, max: 300 }), bool],
    remove: [ID, str({ min: 1, max: 300 })],
    reveal: [ID, str({ min: 1, max: 300 })],
    updateSettings: [ID, obj(BACKUP, { unknown: 'drop', partial: true })],
    areaPreview: [ID, str({ min: 1, max: 300 }), AREA],
    areaRollback: [ID, str({ min: 1, max: 300 }), AREA, bool],
    areaUndoList: [ID],
    areaUndo: [ID, str({ min: 1, max: 64, pattern: /^[\w-]+$/ }), bool]
  },
  drive: {
    status: [],
    connect: [],
    disconnect: [],
    updateSettings: [obj({ enabled: opt(bool), keep: opt(int(1, 50)), everyHours: opt(int(1, 168)) })],
    serverStatus: [ID],
    list: [ID],
    upload: [ID, str({ min: 1, max: 300 })],
    download: [ID, DRIVE_ID],
    remove: [ID, DRIVE_ID]
  },
  vps: {
    status: [],
    install: [
      obj({ host: HOST, port: PORT, user: str({ min: 1, max: 32 }), keyPath: opt(PATH), password: opt(SECRET), keyPassphrase: opt(SECRET) })
    ],
    password: [],
    resetPassword: [opt(SECRET)],
    openPanel: [opt(SECRET)],
    check: [opt(SECRET)],
    forget: []
  },
  journal: {
    list: [opt(AUDIT_FILTER), opt(num(1, 5000, true))],
    clear: [num(0, 3650, true)],
    export: [oneOf('json', 'csv'), opt(AUDIT_FILTER)]
  },
  access: {
    me: [],
    users: [],
    updateUser: [
      ID,
      obj(
        {
          role: oneOf(...ROLES),
          servers: SERVER_SET,
          extra: arr(PERM, 50),
          revoked: arr(PERM, 50),
          status: oneOf('active', 'disabled'),
          displayName: str({ min: 0, max: 40 })
        },
        { partial: true }
      )
    ],
    removeUser: [ID],
    invite: [
      obj({
        role: oneOf('admin', 'operator', 'viewer'),
        servers: SERVER_SET,
        extra: opt(arr(PERM, 50)),
        revoked: opt(arr(PERM, 50)),
        expiresHours: num(1, 30 * 24),
        note: opt(str({ min: 0, max: 80 }))
      })
    ],
    invites: [],
    revokeInvite: [ID],
    sessions: [],
    endSession: [ID],
    endUserSessions: [ID],
    audit: [opt(int(1, 1000)), opt(ID), opt(ID)],
    changePassword: [PASSWORD, PASSWORD],
    twoFactorStatus: [],
    twoFactorBegin: [],
    twoFactorEnable: [str({ min: 6, max: 12, pattern: /^[\d\s]+$/ })],
    twoFactorDisable: [PASSWORD, str({ min: 6, max: 40 })],
    twoFactorReset: [ID]
  },
  watchdog: {
    status: [ID],
    check: [ID],
    reset: [ID]
  },
  updates: {
    status: [ID],
    check: [ID],
    apply: [ID, arr(UPDATE_KEY, 500), TASK],
    rollback: [ID, str({ min: 1, max: 100, pattern: /^[\w-]+$/ }), TASK],
    setPinned: [ID, UPDATE_KEY, bool],
    clearRecovery: [ID],
    migrationPlan: [ID, VERSION],
    migrate: [ID, VERSION, bool, TASK]
  },
  world: {
    localWorlds: [],
    importLocal: [ID, PATH, opt(bool)],
    importPick: [ID, oneOf('folder', 'zip'), opt(bool)],
    exportZip: [ID],
    exportToGame: [ID]
  }
}

/** Checks one call's arguments against its schema; returns them cleaned. */
export function validateArgs(ns: string, method: string, args: unknown[]): unknown[] {
  const schema = (SCHEMAS as Record<string, Record<string, V[]>>)[ns]?.[method]
  if (!Object.hasOwn(SCHEMAS, ns) || !schema || !Object.hasOwn(SCHEMAS[ns as Namespace], method)) throw new InvalidRequestError(t("Неизвестный метод {0}.{1}", ns, method))
  if (!Array.isArray(args)) throw new InvalidRequestError(t("Неверные данные запроса ({0}): {1}", `${ns}.${method}`, t("нужен список")))
  // trailing undefined/null are what optional arguments look like after JSON; anything else extra is refused
  let n = args.length
  while (n > schema.length && (args[n - 1] === undefined || args[n - 1] === null)) n--
  if (n > schema.length) throw new InvalidRequestError(t("Неверные данные запроса ({0}): {1}", `${ns}.${method}`, t("лишние аргументы")))
  return schema.map((check, i) => check(args[i], `${ns}.${method}#${i + 1}`))
}

/** The API with every method's arguments checked first. */
export function withValidation(api: ApiImpl): ApiImpl {
  const out: Record<string, Record<string, (...a: unknown[]) => unknown>> = {}
  for (const [ns, methods] of Object.entries(api)) {
    out[ns] = {}
    for (const [m, fn] of Object.entries(methods as Record<string, (...a: unknown[]) => unknown>)) {
      out[ns][m] = (...args: unknown[]) => fn(...validateArgs(ns, m, args))
    }
  }
  return out as unknown as ApiImpl
}
