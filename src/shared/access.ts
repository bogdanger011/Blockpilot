// Multi-user access of the 24/7 web panel: roles, permissions and what the API exchanges about users.
// The Headless checks every call against these on its side; the UI uses them only to hide buttons.

export type Role = 'owner' | 'admin' | 'operator' | 'viewer'
export const ROLES: Role[] = ['owner', 'admin', 'operator', 'viewer']

/** Permissions that apply to one server (checked against the user's server list). */
export const SERVER_PERMISSIONS = [
  'server.view',
  'server.control',
  'server.configure',
  'server.delete',
  'console.view',
  'console.basic',
  'console.command',
  'players.view',
  'players.manage',
  'mods.view',
  'mods.manage',
  'files.view',
  'files.manage',
  'backups.view',
  'backups.manage',
  'backups.restore',
  'updates.manage',
  'world.manage',
  'network.manage'
] as const

/** Permissions for the whole installation (not tied to a server). */
export const GLOBAL_PERMISSIONS = ['server.create', 'audit.view', 'app.settings', 'integrations', 'host.files', 'users.manage'] as const

export type ServerPermission = (typeof SERVER_PERMISSIONS)[number]
export type GlobalPermission = (typeof GLOBAL_PERMISSIONS)[number]
export type Permission = ServerPermission | GlobalPermission
export const PERMISSIONS: Permission[] = [...SERVER_PERMISSIONS, ...GLOBAL_PERMISSIONS]

/**
 * Never given to anyone but an owner, not even as an extra permission: they reach the machine itself
 * (any file or folder, Java and JVM flags, the global settings, Telegram/cloud/VPS) or other people's accounts.
 */
export const OWNER_ONLY: Permission[] = ['app.settings', 'integrations', 'host.files', 'users.manage']

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: PERMISSIONS,
  admin: [...SERVER_PERMISSIONS, 'server.create'],
  operator: ['server.view', 'server.control', 'console.view', 'console.basic', 'players.view'],
  viewer: ['server.view', 'players.view']
}

/** Commands an operator may type in the console (console.basic): read-only and chat, nothing that changes the world or rights. */
export const BASIC_COMMANDS = ['list', 'say', 'msg', 'tell', 'w', 'me', 'tps', 'mspt', 'seed', 'help', 'version', 'plugins', 'pl', 'spark']

export function isBasicCommand(command: string): boolean {
  const word = command.trim().replace(/^\//, '').split(/\s+/)[0]?.toLowerCase() ?? ''
  if (word === 'spark') return /^\/?spark\s+(tps|health|ping)\b/i.test(command.trim())
  return BASIC_COMMANDS.includes(word)
}

export interface AccessGrants {
  role: Role
  /** '*' = every server, also new ones. */
  servers: '*' | string[]
  /** Added to the role (owner-only permissions are ignored here). */
  extra: Permission[]
  /** Taken away from the role. */
  revoked: Permission[]
}

/** What a user may do, from the role and the owner's adjustments. */
export function effectivePermissions(g: AccessGrants): Set<Permission> {
  if (g.role === 'owner') return new Set(PERMISSIONS)
  const out = new Set<Permission>(ROLE_PERMISSIONS[g.role] ?? [])
  for (const p of g.extra ?? []) if (PERMISSIONS.includes(p) && !OWNER_ONLY.includes(p)) out.add(p)
  for (const p of g.revoked ?? []) out.delete(p)
  return out
}

export function canAccessServer(g: AccessGrants, serverId: string): boolean {
  return g.role === 'owner' || g.servers === '*' || (Array.isArray(g.servers) && g.servers.includes(serverId))
}

export function can(g: AccessGrants, perm: Permission, serverId?: string): boolean {
  if (!effectivePermissions(g).has(perm)) return false
  if ((SERVER_PERMISSIONS as readonly string[]).includes(perm)) return serverId === undefined ? true : canAccessServer(g, serverId)
  return true
}

// ---------------------------------------------------------------- what the API exchanges

export type UserStatus = 'active' | 'disabled'

export interface AccessUser extends AccessGrants {
  id: string
  username: string
  displayName: string
  status: UserStatus
  createdAt: number
  createdBy?: string
  lastActiveAt?: number
  /** Active sessions (browsers) right now. */
  sessions: number
  /** Two-factor sign-in is on. */
  twoFactor?: boolean
}

export interface AccessMe extends AccessGrants {
  /** false in the desktop app: one person, everything allowed. */
  multiUser: boolean
  id: string
  username: string
  displayName: string
  permissions: Permission[]
}

export interface InviteInput {
  role: Exclude<Role, 'owner'>
  servers: '*' | string[]
  extra?: Permission[]
  revoked?: Permission[]
  /** 1 hour … 30 days. */
  expiresHours: number
  note?: string
}

export interface InviteInfo {
  id: string
  role: Role
  servers: '*' | string[]
  extra: Permission[]
  revoked: Permission[]
  note?: string
  createdAt: number
  createdBy: string
  expiresAt: number
  state: 'active' | 'used' | 'expired' | 'revoked'
  usedBy?: string
  usedAt?: number
}

export interface InviteCreated {
  invite: InviteInfo
  /** Shown once; only its hash is stored. */
  code: string
}

export interface UserPatch {
  role?: Role
  servers?: '*' | string[]
  extra?: Permission[]
  revoked?: Permission[]
  status?: UserStatus
  displayName?: string
}

export interface SessionInfo {
  id: string
  userId: string
  username: string
  created: number
  lastSeen: number
  ip: string
  agent: string
  current: boolean
}

export type AuditSource = 'local' | 'web' | 'telegram' | 'system'
export type AuditCategory = 'server' | 'files' | 'mods' | 'backups' | 'players' | 'security' | 'integrations' | 'settings' | 'world' | 'system'
export type AuditResult = 'ok' | 'failed' | 'warning'

export interface AuditEntry {
  /** Unique id (older entries have none). */
  id?: string
  at: number
  userId?: string
  username?: string
  ip?: string
  /** `<namespace>.<method>` for API calls, or a system event such as `backup.finished`. */
  action: string
  category?: AuditCategory
  source?: AuditSource
  serverId?: string
  /** Server name at the time of the event. */
  serverName?: string
  ok: boolean
  /** ok / failed / warning (older entries: derived from `ok`). */
  result?: AuditResult
  error?: string
  /** Short, secret-free detail. */
  detail?: string
}

export interface AuditFilter {
  userId?: string
  serverId?: string
  category?: AuditCategory
  result?: AuditResult
  source?: AuditSource
  /** Text in the action, detail, error, server or user name. */
  q?: string
  from?: number
  to?: number
}
