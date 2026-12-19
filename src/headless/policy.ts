// Server-side permission checks of the 24/7 panel. Every API method has a rule here (the type makes a
// missing one a compile error); a call is refused unless the user — read from the trusted account store,
// never from the request — holds the permission, on that very server for server operations.
// Path arguments of non-owners must point at their own uploads; patches that would reach the machine
// itself (Java, JVM flags, folders) are owner-only. Events are filtered the same way.
import { resolve, sep } from 'node:path'
import type { InvokeApi, Namespace } from '@shared/api'
import { can, canAccessServer, effectivePermissions, isBasicCommand, type AccessGrants, type Permission } from '@shared/access'
import { AIKAR_FLAGS } from '@shared/minecraft'
import { t } from '@shared/i18n'
import type { CloudStatus, CraftEvents, ServerConfig, ServerSummary } from '@shared/types'

export class Forbidden extends Error {
  readonly forbidden = true
}

export interface PolicyCtx {
  /** Java installations BlockPilot found (the only ones a non-owner may pick). */
  javaPaths(): Promise<string[]>
  config(id: string): ServerConfig | undefined | Promise<ServerConfig | undefined>
  /** The user's own upload folder (/api/upload puts their files there). */
  uploadsDir(userId: string): string
}

export interface PolicyUser extends AccessGrants {
  id: string
}

interface Rule {
  /** Any of these (or 'any': every signed-in user). */
  perm: Permission | Permission[] | 'any'
  /** Index of the server id argument. */
  server?: number
  /** Indices of arguments that are paths on the machine (string or string[]). */
  paths?: number[]
  /** A critical operation: one at a time per server. */
  lock?: string
  /** Index of the taskId argument: progress of that task goes to this user. */
  task?: number
  /** State-changing: written to the journal. */
  audit?: boolean
  check?: (u: PolicyUser, args: unknown[], ctx: PolicyCtx) => void | Promise<void>
  result?: (u: PolicyUser, r: unknown) => unknown
}

type Rules = { [NS in Namespace]: { [M in keyof InvokeApi[NS]]: Rule } }

const R = (perm: Rule['perm'], o: Omit<Rule, 'perm'> = {}): Rule => ({ perm, ...o })
const W = (perm: Rule['perm'], o: Omit<Rule, 'perm'> = {}): Rule => ({ perm, audit: true, ...o })
const S = (perm: Rule['perm'], o: Omit<Rule, 'perm' | 'server'> = {}): Rule => ({ perm, server: 0, ...o })
const SW = (perm: Rule['perm'], o: Omit<Rule, 'perm' | 'server'> = {}): Rule => ({ perm, server: 0, audit: true, ...o })

const deny = (msg: string): never => {
  throw new Forbidden(msg)
}

const isOwnerLike = (u: PolicyUser) => effectivePermissions(u).has('host.files')

/** Patches that reach the machine (which Java runs, with which flags, from which folder) stay with the owner. */
async function checkServerPatch(u: PolicyUser, args: unknown[], ctx: PolicyCtx): Promise<void> {
  if (isOwnerLike(u)) return
  const id = String(args[0])
  const patch = (args[1] ?? {}) as Partial<ServerConfig>
  const cur = await ctx.config(id)
  if (!cur) return
  for (const k of ['directory', 'jarFile', 'serverArgs'] as const)
    if (patch[k] !== undefined && patch[k] !== cur[k]) deny(t("Менять «{0}» может только владелец", k))
  if (patch.jvmArgs !== undefined && patch.jvmArgs !== cur.jvmArgs && patch.jvmArgs !== '' && patch.jvmArgs !== AIKAR_FLAGS) deny(t("Свои флаги JVM может задать только владелец"))
  if (patch.javaPath !== undefined && patch.javaPath !== cur.javaPath && !(await ctx.javaPaths()).includes(patch.javaPath)) deny(t("Выберите одну из Java, которые нашёл BlockPilot"))
}

async function checkCreate(u: PolicyUser, args: unknown[], ctx: PolicyCtx): Promise<void> {
  if (isOwnerLike(u)) return
  const input = (args[0] ?? {}) as { parentDirectory?: string; javaPath?: string; jvmArgs?: string; modpack?: { path?: string } }
  if (input.parentDirectory) deny(t("Папку для новых серверов выбирает только владелец"))
  if (input.jvmArgs && input.jvmArgs !== AIKAR_FLAGS) deny(t("Свои флаги JVM может задать только владелец"))
  if (input.javaPath && !(await ctx.javaPaths()).includes(input.javaPath)) deny(t("Выберите одну из Java, которые нашёл BlockPilot"))
  if (input.modpack?.path) ownUpload(u, input.modpack.path, ctx)
}

function checkClone(u: PolicyUser, args: unknown[]): void {
  if (isOwnerLike(u)) return
  if ((args[1] as { parentDirectory?: string } | undefined)?.parentDirectory) deny(t("Папку для новых серверов выбирает только владелец"))
}

function ownUpload(u: PolicyUser, p: unknown, ctx: PolicyCtx): void {
  if (typeof p !== 'string') return deny(t("Нужен путь к файлу"))
  const root = resolve(ctx.uploadsDir(u.id))
  const full = resolve(p)
  if (!full.startsWith(root + sep)) deny(t("Можно использовать только файлы, загруженные через этот браузер"))
}

/** Operators may type a few harmless commands; everything else needs console.command. */
function checkCommand(u: PolicyUser, args: unknown[]): void {
  const id = String(args[0])
  if (can(u, 'console.command', id)) return
  if (!isBasicCommand(String(args[1] ?? ''))) deny(t("Эта команда требует права «Любые команды консоли»"))
}

/** Account and licence details stay with the owner. */
function cloudForViewers(u: PolicyUser, r: unknown): unknown {
  if (isOwnerLike(u) || !r) return r
  const { telegram: _t, installId: _i, banReason: _b, ...rest } = r as CloudStatus
  return rest
}

export const RULES: Rules = {
  app: {
    getInfo: R('any', { result: (u, r) => {
      if (isOwnerLike(u) || !r) return r
      const { userDataDir: _u, defaultBackupRoot: _b, defaultServersDir: _s, ...safe } = r as Record<string, unknown>
      return safe
    } }),
    getSettings: R('any', { result: (u, r) => {
      if (!r || can(u, 'app.settings')) return r
      const { backupRoot: _root, backupMirror: _mirror, ...safe } = r as Record<string, unknown>
      return { ...safe, backupRoot: '' }
    } }),
    updateSettings: W('app.settings'),
    selectDirectory: R('host.files'),
    selectFile: R('host.files'),
    openPath: R('host.files'),
    showItemInFolder: R('host.files'),
    openExternal: R('any'),
    diagnostics: R('app.settings'),
    openLogs: R('app.settings'),
    checkUpdates: R('app.settings'),
    updateStatus: R('any'),
    installUpdate: W('app.settings'),
    minimize: R('any'),
    toggleMaximize: R('any'),
    close: R('any'),
    protection: R('app.settings')
  },
  java: {
    detect: R(['server.create', 'server.configure']),
    probe: R('host.files'),
    requirement: R('any'),
    ensure: W(['server.create', 'server.configure'], { task: 1 })
  },
  servers: {
    list: R('any'),
    inspectFolder: R('host.files'),
    add: W('host.files'),
    update: SW('server.configure', { check: checkServerPatch }),
    remove: SW('server.delete', { lock: 'delete' }),
    start: SW('server.control'),
    stop: SW('server.control'),
    forceStop: SW('server.control'),
    restart: SW('server.control'),
    dismissDiagnosis: S('server.control'),
    resetBrokenConfigs: SW('server.configure'),
    acceptEula: SW('server.configure'),
    sendCommand: SW(['console.basic', 'console.command'], { check: checkCommand }),
    getLogs: S('console.view'),
    clearLogs: SW('console.command'),
    getStats: S('server.view'),
    openFolder: R('host.files'),
    catalogVersions: R('server.create'),
    create: W('server.create', { task: 1, check: checkCreate }),
    inspectModpack: R('server.create', { paths: [0] }),
    exportClientPack: SW('files.view'),
    playerPack: S('server.view'),
    pickWorldZip: R('server.create'),
    templateVersions: R('server.create'),
    savePlayerPack: SW('files.view'),
    installPlayerPack: SW('files.view'),
    searchModpacks: R('server.create'),
    modpackVersions: R('server.create'),
    clonePlan: S('server.create', { check: checkClone }),
    clone: SW('server.create', { lock: 'clone', task: 2, check: checkClone }),
    cancelClone: W('server.create')
  },
  players: {
    analytics: S('players.view'),
    list: S('players.view'),
    inventory: S('players.view'),
    action: SW('players.manage'),
    itemIcons: S('players.view'),
    rollbackPreview: S('backups.view'),
    rollback: SW('backups.restore', { lock: 'world' }),
    rollbackUndoList: S('backups.view'),
    rollbackUndo: SW('backups.restore', { lock: 'world' }),
    rollbackTimeline: S('backups.view')
  },
  cloud: {
    status: R('any', { result: cloudForViewers }),
    acceptConsent: W('integrations'),
    decline: W('integrations'),
    refresh: R('integrations'),
    linkTelegram: W('integrations'),
    openBot: R('integrations'),
    openRollback: R('integrations')
  },
  tools: {
    status: S('server.view'),
    install: SW('server.configure'),
    sparkProfile: SW('server.configure'),
    chunky: SW('server.configure'),
    acceptBluemap: SW('server.configure'),
    resetDimension: SW('world.manage', { lock: 'world' })
  },
  telegram: {
    status: R('integrations'),
    setToken: W('integrations'),
    clear: W('integrations'),
    link: W('integrations'),
    setEvents: W('integrations'),
    setBridge: W('integrations'),
    test: R('integrations')
  },
  network: {
    tunnelStatus: R('any'),
    tunnelStart: W('integrations'),
    tunnelUnlink: W('integrations'),
    tunnelStop: W('integrations'),
    setTunnelAddress: SW('network.manage'),
    addresses: R('network.manage'),
    diagnose: S('network.manage'),
    openPort: SW('network.manage'),
    closePort: SW('network.manage'),
    checkExternal: S('server.view'),
    allowFirewall: SW('network.manage'),
    unblockJava: SW('network.manage'),
    setAutoOpen: SW('network.manage'),
    bedrockStatus: S('server.view'),
    installBedrock: SW('network.manage', { lock: 'update' })
  },
  admin: {
    lists: S('players.view'),
    gamerules: S('server.view'),
    setGamerule: SW('server.configure'),
    setServerIcon: SW('server.configure'),
    setHardcore: SW('server.configure', { lock: 'world' }),
    setHardcoreWipe: SW('server.configure'),
    // stopping a wipe is always allowed to whoever may run the server: it only keeps the world
    cancelHardcoreWipe: SW('server.control')
  },
  mods: {
    list: S('mods.view'),
    setEnabled: SW('mods.manage'),
    remove: SW('mods.manage'),
    install: SW('mods.manage', { paths: [1] }),
    openFolder: R('host.files'),
    reveal: SW('mods.view'),
    checkUpdates: S('mods.view'),
    update: SW('mods.manage', { lock: 'update' }),
    updateAll: SW('mods.manage', { lock: 'update', task: 1 }),
    searchModrinth: S('mods.view'),
    installModrinth: SW('mods.manage'),
    doctor: S('mods.view'),
    fixIssues: SW('mods.manage', { lock: 'update' }),
    catalogInfo: S('mods.view'),
    curseforgeStatus: R('any'),
    setCurseforgeKey: W('integrations'),
    searchCatalog: S('mods.view'),
    featured: S('mods.view'),
    installCatalog: SW('mods.manage'),
    securityScan: S('mods.view'),
    // letting a file with a malware finding run is the owner's call alone
    trustJar: { perm: 'app.settings', server: 0, audit: true }
  },
  files: {
    list: S('files.view'),
    read: S('files.view'),
    write: SW('files.manage'),
    mkdir: SW('files.manage'),
    createFile: SW('files.manage'),
    remove: SW('files.manage'),
    rename: SW('files.manage'),
    reveal: SW('files.view'),
    openExternal: S('files.view'),
    importFiles: SW('files.manage', { paths: [2] })
  },
  properties: {
    // server.properties holds the RCON password
    get: S('server.configure'),
    save: SW('server.configure')
  },
  backups: {
    list: S('backups.view'),
    status: S('backups.view'),
    createManual: SW('backups.manage', { lock: 'backup' }),
    runAutoNow: SW('backups.manage', { lock: 'backup' }),
    restore: SW('backups.restore', { lock: 'restore' }),
    remove: SW('backups.manage'),
    reveal: SW('backups.manage'),
    updateSettings: SW('backups.manage'),
    areaPreview: S('backups.view'),
    areaRollback: SW('backups.restore', { lock: 'restore' }),
    areaUndoList: S('backups.view'),
    areaUndo: SW('backups.restore', { lock: 'restore' })
  },
  drive: {
    status: R('integrations'),
    connect: W('integrations'),
    disconnect: W('integrations'),
    updateSettings: W('integrations'),
    serverStatus: S('backups.view'),
    list: S('backups.view'),
    upload: SW('backups.manage'),
    download: SW('backups.manage'),
    remove: SW('backups.manage')
  },
  vps: {
    status: R('integrations'),
    install: W('integrations'),
    password: R('integrations'),
    resetPassword: W('integrations'),
    openPanel: R('integrations'),
    check: R('integrations'),
    forget: W('integrations')
  },
  journal: {
    list: R('audit.view'),
    clear: W('host.files'),
    export: R('audit.view')
  },
  watchdog: {
    status: S('server.view'),
    check: SW('server.control'),
    reset: SW('server.control')
  },
  updates: {
    status: S('server.view'),
    check: S('updates.manage'),
    apply: SW('updates.manage', { lock: 'update', task: 2 }),
    rollback: SW('updates.manage', { lock: 'update', task: 2 }),
    setPinned: SW('updates.manage'),
    // lifting a safety block after a manual look at the files: owners only
    clearRecovery: { perm: 'app.settings', server: 0, audit: true },
    migrationPlan: S('updates.manage'),
    migrate: SW('updates.manage', { lock: 'update', task: 3 })
  },
  world: {
    localWorlds: R('host.files'),
    importLocal: SW('world.manage', { lock: 'world', paths: [1] }),
    importPick: SW('host.files', { lock: 'world' }),
    exportZip: SW('world.manage'),
    exportToGame: SW('host.files')
  },
  access: {
    me: R('any'),
    users: R('users.manage'),
    updateUser: W('users.manage'),
    removeUser: W('users.manage'),
    invite: W('users.manage'),
    invites: R('users.manage'),
    revokeInvite: W('users.manage'),
    sessions: R('any'),
    endSession: W('any'),
    endUserSessions: W('users.manage'),
    audit: R('audit.view'),
    changePassword: W('any'),
    twoFactorStatus: R('any'),
    twoFactorBegin: W('any'),
    twoFactorEnable: W('any'),
    twoFactorDisable: W('any'),
    twoFactorReset: W('users.manage')
  }
}

export function ruleOf(ns: string, method: string): Rule | undefined {
  const table = (RULES as unknown as Record<string, Record<string, Rule>>)[ns]
  return table && Object.hasOwn(table, method) ? table[method] : undefined
}

/** Throws Forbidden unless the call is allowed. Returns the server id the call is about, if any. */
export async function authorize(u: PolicyUser, ns: string, method: string, args: unknown[], ctx: PolicyCtx): Promise<{ rule: Rule; serverId?: string }> {
  const rule = ruleOf(ns, method)
  if (!rule) deny(t("Неизвестный метод {0}.{1}", ns, method))
  const r = rule!
  const serverId = r.server !== undefined ? args[r.server] : undefined
  if (r.server !== undefined && (typeof serverId !== 'string' || !serverId)) deny(t("Не указан сервер"))
  if (serverId !== undefined && !canAccessServer(u, serverId as string)) deny(t("нет доступа к этому серверу"))
  if (r.perm !== 'any') {
    const perms = Array.isArray(r.perm) ? r.perm : [r.perm]
    if (!perms.some((p) => can(u, p, serverId as string | undefined))) deny(t("нужно право «{0}»", perms.join(' / ')))
  }
  if (r.paths && !isOwnerLike(u))
    for (const i of r.paths) {
      const v = args[i]
      for (const p of Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]) ownUpload(u, p, ctx)
    }
  await r.check?.(u, args, ctx)
  return { rule: r, serverId: serverId as string | undefined }
}

/** Filters what a call returns (server lists, account details). */
export function filterResult(u: PolicyUser, ns: string, method: string, result: unknown): unknown {
  const rule = ruleOf(ns, method)
  if (ns === 'servers' && method === 'list' && Array.isArray(result)) return (result as ServerSummary[]).filter((s) => canAccessServer(u, s.config.id))
  return rule?.result ? rule.result(u, result) : result
}

/**
 * What an event stream of this user may see: null = nothing. Events about a server need access to it
 * (and console.view for its log); global events about the machine go to owners only.
 */
export function filterEvent(u: PolicyUser, event: string, payload: unknown, taskOwner?: string): unknown | null {
  const p = payload as Record<string, unknown> | null
  const server = (id: unknown, perm: Permission = 'server.view') => (typeof id === 'string' && can(u, perm, id) ? payload : null)
  switch (event as keyof CraftEvents) {
    case 'servers:changed':
      return (payload as ServerSummary[]).filter((s) => canAccessServer(u, s.config.id) && can(u, 'server.view', s.config.id))
    case 'server:state':
      return server(p?.id)
    case 'server:log':
      return server(p?.serverId, 'console.view')
    case 'server:stats':
      return server(p?.serverId)
    case 'players:changed':
      return server(p?.serverId, 'players.view')
    case 'mods:changed':
      return server(p?.serverId, 'mods.view')
    case 'backup:status':
    case 'backups:changed':
    case 'drive:status':
      return server(p?.serverId, 'backups.view')
    case 'progress':
      // a task started by this user, or (no known starter) owners only
      return taskOwner === u.id || isOwnerLike(u) ? payload : null
    case 'toast':
      // toasts carry no server id but may name any server: people limited to some servers do not get them
      return u.role === 'owner' || u.servers === '*' ? payload : null
    case 'update':
    case 'cloud':
    case 'tunnel':
    case 'vps:log':
      return isOwnerLike(u) ? payload : null
    default:
      return isOwnerLike(u) ? payload : null
  }
}
