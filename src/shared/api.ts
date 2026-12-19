// The typed contract between renderer and main process.
// Every method of `InvokeApi` becomes an IPC channel named `<namespace>.<method>`.
import type {
  PlayerAnalytics,
  MigrationPlan,
  MigrationResult,
  WorldZipInfo,
  PlayerPackInfo,
  ModpackPage,
  ModpackQuery,
  DriveBackup,
  DriveServerStatus,
  DriveSettings,
  DriveStatus,
  ProtectionStatus,
  AreaPreview,
  AreaSpec,
  AreaUndo,
  ItemTimeline,
  RollbackPart,
  RollbackPreview,
  RollbackResult,
  RollbackUndo,
  AdminLists,
  VpsInstallInput,
  VpsResult,
  VpsStatus,
  LocalWorld,
  WorldImportResult,
  BedrockStatus,
  CatalogCollection,
  CatalogPage,
  CatalogQuery,
  CatalogSource,
  ServerToolsStatus,
  ToolId,
  TelegramEvents,
  TelegramStatus,
  TunnelStatus,
  ClientPackResult,
  ModpackInfo,
  ModpackSource, ModpackVersion,
  UpdateCenterStatus,
  WatchdogStatus,
  UpdateCheck,
  UpdateHistoryEntry,
  CloneInput,
  ClonePlan,
  ModDoctorReport,
  ModFixResult,
  ModSecurityReport,
  LocalAddress,
  AppInfo,
  AppSettings,
  BackupInfo,
  BackupSettings,
  BackupStatus,
  CatalogType,
  CatalogVersion,
  CommandResult,
  CraftEvents,
  CloudStatus,
  CreateServerInput,
  ExternalCheck,
  NetworkReport,
  FileContent,
  FileEntry,
  FolderInspection,
  GameruleValue,
  JavaInstall,
  LogLine,
  ModFolder,
  ModInfo,
  ModInstallResult,
  ModrinthHit,
  NewServerInput,
  PlayerAction,
  PlayerInfo,
  PlayerInventory,
  ServerConfig,
  ServerStats,
  ServerSummary,
  UpdateStatus
} from './types'
import type { AccessMe, AccessUser, AuditEntry, AuditFilter, InviteCreated, InviteInfo, InviteInput, SessionInfo, UserPatch } from './access'

export interface InvokeApi {
  app: {
    getInfo(): Promise<AppInfo>
    getSettings(): Promise<AppSettings>
    updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
    selectDirectory(title?: string, defaultPath?: string): Promise<string | null>
    selectFile(title: string, defaultPath?: string, extensions?: string[]): Promise<string | null>
    openPath(path: string): Promise<void>
    showItemInFolder(path: string): Promise<void>
    openExternal(url: string): Promise<void>
    /** Version, OS, servers and the tail of the log — for bug reports. */
    diagnostics(): Promise<string>
    openLogs(): Promise<void>
    checkUpdates(): Promise<UpdateStatus>
    updateStatus(): Promise<UpdateStatus>
    /** Stops running servers gracefully, then restarts into the new version. */
    installUpdate(): Promise<void>
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    /** Resource protection: the computer's memory and disks, warnings. */
    protection(): Promise<ProtectionStatus>
  }
  java: {
    detect(): Promise<JavaInstall[]>
    probe(path: string): Promise<JavaInstall | null>
    /** Java major a Minecraft version needs. */
    requirement(mcVersion: string): Promise<number>
    /** Finds a matching installed Java or downloads Temurin (progress via `progress` events). */
    ensure(major: number, taskId: string): Promise<JavaInstall>
  }
  servers: {
    list(): Promise<ServerSummary[]>
    inspectFolder(directory: string): Promise<FolderInspection>
    add(input: NewServerInput): Promise<ServerSummary>
    update(id: string, patch: Partial<Omit<ServerConfig, 'id' | 'createdAt'>>): Promise<ServerSummary>
    remove(id: string, deleteFiles: boolean): Promise<void>
    /** skipModCheck: start even if the mod doctor found errors. */
    start(id: string, opts?: { skipModCheck?: boolean }): Promise<void>
    stop(id: string): Promise<void>
    forceStop(id: string): Promise<void>
    restart(id: string): Promise<void>
    /** Hides the crash explanation banner. */
    dismissDiagnosis(id: string): Promise<void>
    /** Renames damaged mod config files so the mods write their defaults again; returns the new names. */
    resetBrokenConfigs(id: string): Promise<string[]>
    acceptEula(id: string): Promise<void>
    sendCommand(id: string, command: string): Promise<CommandResult>
    getLogs(id: string): Promise<LogLine[]>
    clearLogs(id: string): Promise<void>
    getStats(id: string): Promise<ServerStats>
    openFolder(id: string): Promise<void>
    catalogVersions(type: CatalogType, includeUnstable?: boolean): Promise<CatalogVersion[]>
    create(input: CreateServerInput, taskId: string): Promise<ServerSummary>
    /** Reads a .mrpack: core, versions, how many files go to the server. */
    inspectModpack(path: string): Promise<ModpackInfo>
    /** «Сборка для друга»: asks where to save and writes a client .mrpack from the server's mods (null = cancelled). */
    exportClientPack(id: string, address?: string): Promise<ClientPackResult | null>
    /** «Pack for players»: what the server's players need and whether it is in this computer's Minecraft. */
    playerPack(id: string): Promise<PlayerPackInfo>
    /** Paper versions every plugin of the template has a file for, newest first. */
    templateVersions(template: string): Promise<CatalogVersion[]>
    /** Picks a world .zip for a move (Aternos «Download»…) and reads its name and version; null = cancelled. */
    pickWorldZip(): Promise<WorldZipInfo | null>
    /** Saves the players' pack file (the original pack, or one made from the server's mods); null = cancelled. */
    savePlayerPack(id: string): Promise<string | null>
    /** Installs the pack into this computer's Minecraft (desktop app); progress comes as `progress` events. */
    installPlayerPack(id: string, taskId: string): Promise<{ profileName: string; manual: number; versionId: string; tlauncher: boolean; tlauncherMods: boolean }>
    /** Modpack catalog (Fabric/Forge/NeoForge) of Modrinth (default) or CurseForge. */
    searchModpacks(query: ModpackQuery, source?: ModpackSource): Promise<ModpackPage>
    /** Versions of a catalog modpack that can run as a server, newest first. */
    modpackVersions(projectId: string, source?: ModpackSource): Promise<ModpackVersion[]>
    /** «Создать копию»: what the copy would take and whether it can be made (nothing is written). */
    clonePlan(id: string, input: CloneInput): Promise<ClonePlan>
    /** Makes an independent copy; progress comes as `progress` events with this taskId. */
    clone(id: string, input: CloneInput, taskId: string): Promise<ServerSummary>
    cancelClone(taskId: string): Promise<void>
  }
  players: {
    list(id: string): Promise<PlayerInfo[]>
    /** Online by hour and day, the peak, who came back, the top by play time (last `days` days). */
    analytics(id: string, days: number): Promise<PlayerAnalytics>
    inventory(id: string, player: string): Promise<PlayerInventory>
    action(id: string, action: PlayerAction): Promise<CommandResult>
    /** Item textures as data: URLs (vanilla from the official client jar, modded from mod jars); null = none. */
    itemIcons(id: string, ids: string[]): Promise<Record<string, string | null>>
    /** What the player had in a backup next to what they have now (free). */
    rollbackPreview(id: string, player: string, backupId: string): Promise<RollbackPreview>
    /** Returns the chosen parts from the backup to this player only (needs the rollback subscription). */
    rollback(id: string, player: string, backupId: string, parts: RollbackPart[]): Promise<RollbackResult>
    /** Undo copies kept before each rollback, newest first. */
    rollbackUndoList(id: string): Promise<RollbackUndo[]>
    rollbackUndo(id: string, undoId: string): Promise<RollbackResult>
    /** The player's items over the backups: when what disappeared (subscription). */
    rollbackTimeline(id: string, player: string): Promise<ItemTimeline>
  }
  cloud: {
    status(): Promise<CloudStatus>
    /** First-run data notice accepted. */
    acceptConsent(): Promise<CloudStatus>
    /** Declined: close the app. */
    decline(): Promise<void>
    refresh(): Promise<CloudStatus>
    /** Opens the Telegram bot with a one-time link code. */
    linkTelegram(): Promise<void>
    /** Opens the bot's purchase menu. */
    openBot(): Promise<void>
    /** Opens the bot on the player rollback subscription. */
    openRollback(): Promise<void>
  }
  tools: {
    status(id: string): Promise<ServerToolsStatus>
    /** Installs spark / Chunky / BlueMap from Modrinth for this server's loader and version. */
    install(id: string, tool: ToolId): Promise<string[]>
    /** 30 s profile → link to the spark report. */
    sparkProfile(id: string): Promise<string>
    chunky(id: string, action: 'start' | 'pause' | 'continue' | 'cancel', radius?: number): Promise<void>
    acceptBluemap(id: string): Promise<void>
    resetDimension(id: string, dim: 'nether' | 'end'): Promise<void>
  }
  telegram: {
    status(): Promise<TelegramStatus>
    /** Checks the token from @BotFather and starts listening for commands. */
    setToken(token: string): Promise<TelegramStatus>
    clear(): Promise<TelegramStatus>
    /** Opens t.me/<bot>?start=<code> — pressing Start links that chat. */
    link(): Promise<void>
    setEvents(patch: Partial<TelegramEvents>): Promise<TelegramStatus>
    /** Chat bridge between the linked chat and the game (turning it on needs BlockPilot+). */
    setBridge(on: boolean): Promise<TelegramStatus>
    test(): Promise<void>
  }
  network: {
    /** playit.gg tunnel (for CGNAT): status, start (downloads the agent on first use), stop. */
    tunnelStatus(): Promise<TunnelStatus>
    /** First time: opens playit.gg to link this computer; then runs the agent and creates the tunnel for this server. */
    tunnelStart(id: string): Promise<TunnelStatus>
    /** Forget the playit.gg link. */
    tunnelUnlink(): Promise<TunnelStatus>
    tunnelStop(): Promise<TunnelStatus>
    /** Saves the tunnel address shown to friends ('' clears it). */
    setTunnelAddress(id: string, address: string): Promise<void>
    /** This computer's addresses: home network + virtual LANs (instant, nothing is sent anywhere). */
    addresses(): Promise<{ lan: string; vpn: LocalAddress[] }>
    /** Addresses, router (UPnP), NAT type, firewall. Local only, plus a public-IP lookup. */
    diagnose(id: string): Promise<NetworkReport>
    /** Opens the port on the router via UPnP (TCP + UDP for Geyser). */
    openPort(id: string): Promise<NetworkReport>
    closePort(id: string): Promise<NetworkReport>
    /** Asks an external service to connect to the server from the internet. */
    checkExternal(id: string): Promise<ExternalCheck>
    /** Windows: adds an inbound firewall rule (UAC prompt). */
    allowFirewall(id: string): Promise<NetworkReport>
    /** Windows: turns off firewall rules that block Java (UAC prompt). */
    unblockJava(id: string): Promise<NetworkReport>
    setAutoOpen(id: string, enabled: boolean): Promise<NetworkReport>
    /** Geyser + Floodgate: can Bedrock players (phones, consoles) join? */
    bedrockStatus(id: string): Promise<BedrockStatus>
    /** Installs Geyser + Floodgate (+ ViaVersion when needed) in one click. */
    installBedrock(id: string): Promise<BedrockStatus>
  }
  admin: {
    lists(id: string): Promise<AdminLists>
    gamerules(id: string, names: string[]): Promise<GameruleValue[]>
    setGamerule(id: string, name: string, value: string): Promise<CommandResult>
    /** server-icon.png (a 64×64 PNG as base64), shown in the game's server list; null removes it. */
    setServerIcon(id: string, pngBase64: string | null): Promise<void>
    /** Hardcore on/off: server.properties and the world's level.dat. A running server is stopped and started again. */
    setHardcore(id: string, on: boolean): Promise<void>
    /** Hardcore runs: wipe the world when everyone has died (needs hardcore on). */
    setHardcoreWipe(id: string, on: boolean): Promise<void>
    /** Calls off a pending wipe; false when there was none. */
    cancelHardcoreWipe(id: string): Promise<boolean>
  }
  mods: {
    list(id: string): Promise<ModInfo[]>
    setEnabled(id: string, folder: ModFolder, fileName: string, enabled: boolean): Promise<void>
    remove(id: string, folder: ModFolder, fileName: string): Promise<void>
    install(id: string, paths: string[]): Promise<ModInstallResult[]>
    openFolder(id: string, folder?: ModFolder): Promise<void>
    reveal(id: string, folder: ModFolder, fileName: string): Promise<void>
    checkUpdates(id: string): Promise<ModInfo[]>
    update(id: string, folder: ModFolder, fileName: string): Promise<void>
    updateAll(id: string, taskId: string): Promise<number>
    searchModrinth(id: string, query: string): Promise<ModrinthHit[]>
    installModrinth(id: string, projectId: string): Promise<string[]>
    /** Catalog sources for this server (Modrinth; Hangar and SpigotMC for plugin servers) and their categories. */
    catalogInfo(id: string): Promise<{ sources: CatalogSource[]; categories: Record<CatalogSource, string[]> }>
    searchCatalog(id: string, query: CatalogQuery): Promise<CatalogPage>
    /** CurseForge needs the user's own API key (console.curseforge.com). */
    /** configured: the user's own key; builtin: the official build carries a key (CurseForge works without one). */
    curseforgeStatus(): Promise<{ configured: boolean; builtin?: boolean }>
    /** Checks and saves the key ('' removes it). */
    setCurseforgeKey(key: string): Promise<{ configured: boolean }>
    /** Curated collections that fit this server. */
    featured(id: string): Promise<CatalogCollection[]>
    installCatalog(id: string, source: CatalogSource, projectId: string): Promise<string[]>
    /** Mod doctor: missing dependencies, wrong versions, duplicates, conflicts. */
    doctor(id: string): Promise<ModDoctorReport>
    /** Fixes what can be fixed automatically (all errors, or only the given mod ids). */
    fixIssues(id: string, modIds?: string[]): Promise<ModFixResult>
    /** Security check of every mod and plugin (Modrinth lookup by SHA-1 + known malware indicators). */
    securityScan(id: string): Promise<ModSecurityReport>
    /** The owner trusts (or no longer trusts) one file despite a finding, by its SHA-1. */
    trustJar(id: string, sha1: string, trusted: boolean): Promise<void>
  }
  files: {
    list(id: string, rel: string): Promise<FileEntry[]>
    read(id: string, rel: string): Promise<FileContent>
    write(id: string, rel: string, content: string): Promise<void>
    mkdir(id: string, rel: string): Promise<void>
    createFile(id: string, rel: string): Promise<void>
    remove(id: string, rel: string): Promise<void>
    rename(id: string, rel: string, newName: string): Promise<string>
    reveal(id: string, rel: string): Promise<void>
    openExternal(id: string, rel: string): Promise<void>
    importFiles(id: string, relDir: string, paths: string[]): Promise<number>
  }
  properties: {
    get(id: string): Promise<Record<string, string>>
    save(id: string, values: Record<string, string>): Promise<void>
  }
  backups: {
    list(id: string): Promise<BackupInfo[]>
    status(id: string): Promise<BackupStatus>
    createManual(id: string, comment?: string): Promise<BackupInfo>
    runAutoNow(id: string): Promise<BackupInfo | null>
    restore(id: string, backupId: string, safetySnapshot: boolean): Promise<void>
    remove(id: string, backupId: string): Promise<void>
    reveal(id: string, backupId: string): Promise<void>
    updateSettings(id: string, patch: Partial<BackupSettings>): Promise<BackupSettings>
    /** How much of a rectangle differs between a backup and now (free). */
    areaPreview(id: string, backupId: string, area: AreaSpec): Promise<AreaPreview>
    /** Takes a rectangle of the world back from a backup (subscription); `restart` stops and starts a running server. */
    areaRollback(id: string, backupId: string, area: AreaSpec, restart: boolean): Promise<AreaUndo>
    areaUndoList(id: string): Promise<AreaUndo[]>
    areaUndo(id: string, undoId: string, restart: boolean): Promise<AreaUndo>
  }
  vps: {
    /** "Server 24/7" wizard: saved VPS (Oracle Cloud…) and whether this app can install. */
    status(): Promise<VpsStatus>
    /** Installs/updates BlockPilot 24/7 over SSH; progress comes as `vps:log` events. */
    install(input: VpsInstallInput): Promise<VpsResult>
    /** The panel password saved on this computer. */
    password(): Promise<string | null>
    /** Sets a new random panel password on the server (password auth: pass it again). */
    resetPassword(sshPassword?: string): Promise<string>
    /** Opens the panel in the browser through an SSH tunnel (password auth: pass the SSH password). */
    openPanel(sshPassword?: string): Promise<void>
    /** Checks through the SSH tunnel that the panel answers. */
    check(sshPassword?: string): Promise<boolean>
    forget(): Promise<void>
  }
  /** Copies of backups in the user's own Google Drive. */
  drive: {
    /** available: this build can sign in to Google; connected: a Drive is linked. */
    status(): Promise<DriveStatus>
    /** Opens Google's sign-in in the browser and waits for the user to allow access. */
    connect(): Promise<DriveStatus>
    /** Forgets the Drive here and revokes the access at Google. The copies on the Drive stay. */
    disconnect(): Promise<DriveStatus>
    updateSettings(patch: Partial<DriveSettings>): Promise<DriveSettings>
    /** The server's last copy: uploading, done or failed (also comes as `drive:status`). */
    serverStatus(id: string): Promise<DriveServerStatus>
    list(id: string): Promise<DriveBackup[]>
    /** Copies a backup now, whatever the schedule. */
    upload(id: string, backupId: string): Promise<void>
    /** Takes a copy back into the server's backups; returns its backup id, for the usual restore. */
    download(id: string, fileId: string): Promise<string>
    remove(id: string, fileId: string): Promise<void>
  }
  /** The journal of actions: the app, the 24/7 panel, Telegram commands and system events. */
  journal: {
    list(filter?: AuditFilter, limit?: number): Promise<AuditEntry[]>
    /** Removes entries older than this many days; returns how many were removed. */
    clear(olderThanDays: number): Promise<number>
    /** The filtered journal as JSON or CSV text. */
    export(format: 'json' | 'csv', filter?: AuditFilter): Promise<string>
  }
  access: {
    /** Who is signed in and what they may do (desktop: the one local user, everything). */
    me(): Promise<AccessMe>
    users(): Promise<AccessUser[]>
    updateUser(id: string, patch: UserPatch): Promise<AccessUser>
    removeUser(id: string): Promise<void>
    /** A one-time invitation; the code is returned once. */
    invite(input: InviteInput): Promise<InviteCreated>
    invites(): Promise<InviteInfo[]>
    revokeInvite(id: string): Promise<InviteInfo>
    /** Owners: every session; others: their own. */
    sessions(): Promise<SessionInfo[]>
    endSession(id: string): Promise<void>
    endUserSessions(userId: string): Promise<number>
    audit(limit?: number, userId?: string, serverId?: string): Promise<AuditEntry[]>
    changePassword(oldPassword: string, newPassword: string): Promise<void>
    /** Two-factor sign-in (TOTP) of the current user. */
    twoFactorStatus(): Promise<{ enabled: boolean; recoveryLeft: number }>
    /** A new secret and its otpauth:// link for the QR code; on only after twoFactorEnable. */
    twoFactorBegin(): Promise<{ secret: string; uri: string }>
    /** Confirms with a code from the app; returns 10 one-time recovery codes (shown once). */
    twoFactorEnable(code: string): Promise<string[]>
    twoFactorDisable(password: string, code: string): Promise<void>
    /** Owner: turn off another user's 2FA (lost phone). */
    twoFactorReset(userId: string): Promise<void>
  }
  watchdog: {
    /** Health, attempts, the next planned attempt and the history. */
    status(id: string): Promise<WatchdogStatus>
    /** Runs one health check now. */
    check(id: string): Promise<WatchdogStatus>
    /** Clears «attempts exhausted» (without starting the server). */
    reset(id: string): Promise<WatchdogStatus>
  }
  updates: {
    /** Update Center: last check, history, whether a transaction runs. */
    status(id: string): Promise<UpdateCenterStatus>
    /** Asks the official sources what is newer for this server. */
    check(id: string): Promise<UpdateCheck>
    /** One safe transaction (backup → download → stop → swap → start → verify, rollback on failure). */
    apply(id: string, keys: string[], taskId: string): Promise<UpdateHistoryEntry>
    /** Puts back the program files an update replaced (the world is not touched). */
    rollback(id: string, txId: string, taskId: string): Promise<UpdateHistoryEntry>
    /** Keep a component at its current version; returns the server's pins. */
    setPinned(id: string, key: string, pinned: boolean): Promise<string[]>
    /** The owner checked the files after a failed automatic recovery: allow starting again. */
    clearRecovery(id: string): Promise<void>
    /** What moving to another Minecraft version would do to each mod and plugin (nothing changes). */
    migrationPlan(id: string, to: string): Promise<MigrationPlan>
    /** One-click version change with a test start; a failed start puts everything back (world too). */
    migrate(id: string, to: string, disableMissing: boolean, taskId: string): Promise<MigrationResult>
  }
  world: {
    /** Singleplayer worlds found in the launchers on this computer (official, Prism, Modrinth App, CurseForge). */
    localWorlds(): Promise<LocalWorld[]>
    /** Replaces the server world with a singleplayer world from localWorlds() (backup first). */
    importLocal(id: string, path: string, force?: boolean): Promise<WorldImportResult>
    /** Same, from a folder or .zip picked in a dialog; null if cancelled. */
    importPick(id: string, kind: 'folder' | 'zip', force?: boolean): Promise<WorldImportResult | null>
    /** Saves the server world as a .zip that opens in singleplayer; null if cancelled. */
    exportZip(id: string): Promise<{ path: string; sizeMB: number } | null>
    /** Copies the server world straight into the official launcher's saves. */
    exportToGame(id: string): Promise<{ path: string }>
  }
}

export type Namespace = keyof InvokeApi

/** Server-side implementation shape: same methods, may return plain values. */
export type ApiImpl = {
  [NS in keyof InvokeApi]: {
    [M in keyof InvokeApi[NS]]: InvokeApi[NS][M] extends (...args: infer A) => Promise<infer R>
      ? (...args: A) => R | Promise<R>
      : never
  }
}

export interface CraftApi extends InvokeApi {
  on<E extends keyof CraftEvents>(event: E, cb: (payload: CraftEvents[E]) => void): () => void
  /** Absolute path of a dropped File (Electron `webUtils.getPathForFile`). */
  getPathForFile(file: File): string
  /** Paths the backend can read for dropped/picked files: their own paths on the desktop,
   *  uploaded copies in the 24/7 web panel. */
  uploadFiles(files: File[]): Promise<string[]>
  isDemo: boolean
  /** The 24/7 web panel (browser talking to a headless BlockPilot over HTTP). */
  isWeb?: boolean
  /** Web panel: sign out of this browser. */
  logout?(): Promise<void>
  /** UI language chosen by the main process (settings or system locale). */
  lang?: 'ru' | 'en'
}

/** Method names per namespace — used by preload to generate the bridge. */
export const API_METHODS: { [NS in Namespace]: (keyof InvokeApi[NS])[] } = {
  app: [
    'getInfo',
    'getSettings',
    'updateSettings',
    'selectDirectory',
    'selectFile',
    'openPath',
    'showItemInFolder',
    'openExternal',
    'diagnostics',
    'openLogs',
    'checkUpdates',
    'updateStatus',
    'installUpdate',
    'minimize',
    'toggleMaximize',
    'close',
    'protection'
  ],
  java: ['detect', 'probe', 'requirement', 'ensure'],
  servers: [
    'list',
    'inspectFolder',
    'add',
    'update',
    'remove',
    'start',
    'stop',
    'forceStop',
    'restart',
    'dismissDiagnosis',
    'resetBrokenConfigs',
    'acceptEula',
    'sendCommand',
    'getLogs',
    'clearLogs',
    'getStats',
    'openFolder',
    'catalogVersions',
    'create',
    'inspectModpack',
    'searchModpacks',
    'modpackVersions',
    'clonePlan',
    'clone',
    'cancelClone',
    'exportClientPack',
    'playerPack',
    'pickWorldZip',
    'templateVersions',
    'savePlayerPack',
    'installPlayerPack'
  ],
  players: ['analytics', 'list', 'inventory', 'action', 'itemIcons', 'rollbackPreview', 'rollback', 'rollbackUndoList', 'rollbackUndo', 'rollbackTimeline'],
  cloud: ['status', 'acceptConsent', 'decline', 'refresh', 'linkTelegram', 'openBot', 'openRollback'],
  tools: ['status', 'install', 'sparkProfile', 'chunky', 'acceptBluemap', 'resetDimension'],
  telegram: ['status', 'setToken', 'clear', 'link', 'setEvents', 'setBridge', 'test'],
  network: ['tunnelStatus', 'tunnelStart', 'tunnelUnlink', 'tunnelStop', 'setTunnelAddress', 'addresses', 'diagnose', 'openPort', 'closePort', 'checkExternal', 'allowFirewall', 'unblockJava', 'setAutoOpen', 'bedrockStatus', 'installBedrock'],
  admin: ['lists', 'gamerules', 'setGamerule', 'setServerIcon', 'setHardcore', 'setHardcoreWipe', 'cancelHardcoreWipe'],
  mods: [
    'list',
    'setEnabled',
    'remove',
    'install',
    'openFolder',
    'reveal',
    'checkUpdates',
    'update',
    'updateAll',
    'searchModrinth',
    'installModrinth',
    'doctor',
    'fixIssues',
    'catalogInfo',
    'curseforgeStatus',
    'setCurseforgeKey',
    'searchCatalog',
    'featured',
    'installCatalog',
    'securityScan',
    'trustJar'
  ],
  files: ['list', 'read', 'write', 'mkdir', 'createFile', 'remove', 'rename', 'reveal', 'openExternal', 'importFiles'],
  properties: ['get', 'save'],
  backups: ['list', 'status', 'createManual', 'runAutoNow', 'restore', 'remove', 'reveal', 'updateSettings', 'areaPreview', 'areaRollback', 'areaUndoList', 'areaUndo'],
  watchdog: ['status', 'check', 'reset'],
  access: ['me', 'users', 'updateUser', 'removeUser', 'invite', 'invites', 'revokeInvite', 'sessions', 'endSession', 'endUserSessions', 'audit', 'changePassword', 'twoFactorStatus', 'twoFactorBegin', 'twoFactorEnable', 'twoFactorDisable', 'twoFactorReset'],
  updates: ['status', 'check', 'apply', 'rollback', 'setPinned', 'clearRecovery', 'migrationPlan', 'migrate'],
  world: ['localWorlds', 'importLocal', 'importPick', 'exportZip', 'exportToGame'],
  vps: ['status', 'install', 'password', 'resetPassword', 'openPanel', 'check', 'forget'],
  drive: ['status', 'connect', 'disconnect', 'updateSettings', 'serverStatus', 'list', 'upload', 'download', 'remove'],
  journal: ['list', 'clear', 'export']
}

export const EVENT_NAMES: (keyof CraftEvents)[] = [
  'servers:changed',
  'server:state',
  'server:log',
  'server:stats',
  'players:changed',
  'mods:changed',
  'backup:status',
  'backups:changed',
  'progress',
  'toast',
  'update',
  'cloud',
  'tunnel',
  'vps:log',
  'drive:status',
  'protection'
]
