// Accounts of the 24/7 web panel: users with roles, one-time invitations, sessions.
// Passwords: scrypt hashes. Sessions and invitation codes: random tokens, only their SHA-256 is stored.
// Login and registration are rate limited per IP and globally. Everything lives in one local file
// (web-auth.json, mode 0600) next to the rest of the Headless data — no database, no external service.
//
// The single-password file of earlier versions is migrated on first start: its password becomes the
// owner account «owner» (signing in with the password alone keeps working), its sessions stay valid,
// and the original file is kept as a backup.
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, closeSync, copyFileSync, fstatSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import {
  OWNER_ONLY,
  PERMISSIONS,
  ROLES,
  type AccessGrants,
  type AccessUser,
  type InviteCreated,
  type InviteInfo,
  type InviteInput,
  type Permission,
  type Role,
  type SessionInfo,
  type UserPatch,
  type UserStatus
} from '@shared/access'
import { t as tr } from '@shared/i18n'

export interface StoredUser extends AccessGrants {
  id: string
  username: string
  displayName: string
  /** scrypt$N$r$p$salt$hash (base64) */
  password: string
  status: UserStatus
  createdAt: number
  createdBy?: string
  lastActiveAt?: number
}

interface StoredSession {
  id: string
  hash: string
  userId: string
  created: number
  lastSeen: number
  ip: string
  agent: string
}

interface StoredInvite {
  id: string
  codeHash: string
  role: Role
  servers: '*' | string[]
  extra: Permission[]
  revoked: Permission[]
  note?: string
  createdAt: number
  createdBy: string
  expiresAt: number
  usedAt?: number
  usedBy?: string
  revokedAt?: number
}

interface AuthFileV2 {
  version: 2
  /** The account the old single password became: signing in with a password and no name means this one. */
  primaryOwnerId?: string
  users: StoredUser[]
  invites: StoredInvite[]
  sessions: StoredSession[]
}

/** The file of BlockPilot ≤ 1.3: one password, sessions without users. */
interface AuthFileV1 {
  password: string
  sessions?: { hash: string; created: number; lastSeen: number; ip: string; agent: string }[]
}

const SESSION_TTL = 30 * 86400_000
const N = 16384
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/
const MAX_INVITE_HOURS = 30 * 24

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password.normalize('NFKC'), salt, 32, { N, r: 8, p: 1 })
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored)
  if (!m) return false
  const expected = Buffer.from(m[5], 'base64')
  const actual = scryptSync(password.normalize('NFKC'), Buffer.from(m[4], 'base64'), expected.length, { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/** 4 groups of 5 letters/digits without look-alikes (~99 bits), every symbol equally likely. */
function randomGroups(): string {
  const chars: string[] = []
  // rejection sampling: bytes ≥ 248 (8 × 31) are skipped, so the remainder is unbiased
  while (chars.length < 20) for (const b of randomBytes(32)) if (b < 248 && chars.length < 20) chars.push(ALPHABET[b % ALPHABET.length])
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-')
}

/** Readable but strong: 4 groups of 5 letters/digits without look-alikes (~99 bits). */
export function generatePassword(): string {
  return randomGroups()
}

/**
 * An invitation code to send in a messenger: BP-XXXXX-XXXXX-XXXXX-XXXXX (~99 random bits, single use).
 * Stored as SHA-256: a random 99-bit secret needs no slow hash, unlike a password people choose.
 */
export function generateInviteCode(): string {
  return 'BP-' + randomGroups().toUpperCase()
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const normCode = (code: string) => code.trim().toUpperCase().replace(/^BP-?/, '').replace(/[^A-Z0-9]/g, '')
/** A hash to compare against when the user does not exist, so timing does not tell which names exist. */
const DUMMY_HASH = hashPassword(randomBytes(12).toString('hex'))

export class AuthError extends Error {
  constructor(
    readonly code: 'wrong' | 'disabled' | 'rate' | 'invite' | 'invalid' | 'forbidden' | 'last-owner' | 'not-found' | 'taken',
    message: string,
    readonly retryAfter?: number
  ) {
    super(message)
  }
}

export interface SessionUser {
  user: StoredUser
  sessionId: string
}

export class Auth {
  private data: AuthFileV2
  private failures = new Map<string, number[]>()
  private globalFailures: number[] = []
  private mtime = 0
  private revokeListeners: ((sessionIds: string[]) => void)[] = []
  /** The last migration of an old file, for the log and the tests. */
  migrated: { backup: string; owner: string; sessions: number } | null = null

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    this.data = { version: 2, users: [], invites: [], sessions: [] }
    this.reload()
  }

  // ------------------------------------------------------------------ storage

  /** `--reset-password` in another process rewrites the file: pick it up. */
  private reload(): void {
    // one open file: its time and its contents come from the same descriptor (no check-then-use window)
    let fd: number
    try {
      fd = openSync(this.file, 'r')
    } catch {
      return // not created yet
    }
    let text: string
    let m: number
    try {
      m = fstatSync(fd).mtimeMs
      if (m === this.mtime) return
      text = readFileSync(fd, 'utf8')
    } finally {
      closeSync(fd)
    }
    const raw = JSON.parse(text) as Partial<AuthFileV2> & Partial<AuthFileV1>
    if (raw.version === 2) {
      this.data = { version: 2, primaryOwnerId: raw.primaryOwnerId, users: raw.users ?? [], invites: raw.invites ?? [], sessions: raw.sessions ?? [] }
      this.mtime = m
    } else this.migrate(raw as AuthFileV1)
  }

  /** Single password → owner account. The old file is copied first and the result is checked before it is used. */
  private migrate(old: AuthFileV1): void {
    const t = this.now()
    const backup = `${this.file}.v1-backup-${t}.json`
    copyFileSync(this.file, backup)
    try {
      chmodSync(backup, 0o600)
    } catch {
      /* Windows */
    }
    const owner: StoredUser = {
      id: randomUUID(),
      username: 'owner',
      displayName: 'Owner',
      password: old.password ?? '',
      role: 'owner',
      servers: '*',
      extra: [],
      revoked: [],
      status: 'active',
      createdAt: t
    }
    const sessions = (old.sessions ?? []).map((s) => ({ ...s, id: randomBytes(9).toString('base64url'), userId: owner.id }))
    const next: AuthFileV2 = { version: 2, primaryOwnerId: owner.id, users: old.password ? [owner] : [], invites: [], sessions: old.password ? sessions : [] }
    this.data = next
    this.save()
    // verify what was written before relying on it; on any mismatch put the original back
    const check = JSON.parse(readFileSync(this.file, 'utf8')) as AuthFileV2
    const ok =
      check.version === 2 &&
      (!old.password || (check.users.length === 1 && check.users[0].password === old.password && check.users[0].role === 'owner')) &&
      check.sessions.length === next.sessions.length
    if (!ok) {
      copyFileSync(backup, this.file)
      throw new Error(`Migration of ${this.file} failed; the original file was restored`)
    }
    this.migrated = { backup, owner: owner.username, sessions: sessions.length }
  }

  private save(): void {
    const tmp = `${this.file}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
    this.mtime = statSync(this.file).mtimeMs
    try {
      chmodSync(this.file, 0o600)
    } catch {
      /* Windows */
    }
  }

  onRevoke(fn: (sessionIds: string[]) => void): void {
    this.revokeListeners.push(fn)
  }

  private dropSessions(pred: (s: StoredSession) => boolean): void {
    const gone = this.data.sessions.filter(pred).map((s) => s.id)
    if (!gone.length) return
    this.data.sessions = this.data.sessions.filter((s) => !pred(s))
    this.save()
    for (const fn of this.revokeListeners) fn(gone)
  }

  // ------------------------------------------------------------------ owner password (console)

  get hasPassword(): boolean {
    this.reload()
    return this.data.users.some((u) => u.role === 'owner' && u.status === 'active' && !!u.password)
  }

  private primaryOwner(): StoredUser | undefined {
    return this.data.users.find((u) => u.id === this.data.primaryOwnerId) ?? this.data.users.find((u) => u.role === 'owner')
  }

  /**
   * Sets the owner's password (first start, `--set-password`, `--reset-password`) and signs the owner out
   * everywhere. Creates the owner account when there is none; re-enables it if it was disabled.
   */
  setPassword(password: string): void {
    this.reload()
    if (password.length < 10) throw new Error('Password must be at least 10 characters')
    let owner = this.primaryOwner()
    if (!owner) {
      owner = { id: randomUUID(), username: 'owner', displayName: 'Owner', password: '', role: 'owner', servers: '*', extra: [], revoked: [], status: 'active', createdAt: this.now() }
      this.data.users.push(owner)
      this.data.primaryOwnerId = owner.id
    }
    owner.password = hashPassword(password)
    owner.status = 'active'
    const id = owner.id
    this.data.sessions = this.data.sessions.filter((s) => s.userId !== id)
    this.save()
  }

  // ------------------------------------------------------------------ rate limit

  /** null = allowed; otherwise seconds to wait. 5 tries per IP per 5 minutes, 30 per minute for everyone. */
  retryAfter(ip: string): number | null {
    const t = this.now()
    const mine = (this.failures.get(ip) ?? []).filter((x) => t - x < 5 * 60_000)
    this.failures.set(ip, mine)
    this.globalFailures = this.globalFailures.filter((x) => t - x < 60_000)
    if (mine.length >= 5) return Math.ceil((mine[0] + 5 * 60_000 - t) / 1000)
    if (this.globalFailures.length >= 30) return Math.ceil((this.globalFailures[0] + 60_000 - t) / 1000)
    return null
  }

  private fail(ip: string): void {
    const t = this.now()
    this.failures.set(ip, [...(this.failures.get(ip) ?? []), t])
    this.globalFailures.push(t)
  }

  private newSession(user: StoredUser, ip: string, agent: string): string {
    const token = randomBytes(32).toString('base64url')
    const t = this.now()
    const alive = this.data.sessions.filter((s) => t - s.lastSeen < SESSION_TTL)
    const mine = alive.filter((s) => s.userId === user.id).slice(-19)
    const others = alive.filter((s) => s.userId !== user.id).slice(-300)
    this.data.sessions = [...others, ...mine, { id: randomBytes(9).toString('base64url'), hash: sha(token), userId: user.id, created: t, lastSeen: t, ip, agent: agent.slice(0, 120) }]
    user.lastActiveAt = t
    this.save()
    return token
  }

  // ------------------------------------------------------------------ login, sessions

  /**
   * Returns a session token on success. An empty username means the owner account the old single password
   * became, so signing in the way earlier versions did keeps working.
   */
  login(password: string, ip: string, agent: string, username = ''): { token?: string; retryAfter?: number; disabled?: boolean } {
    this.reload()
    const wait = this.retryAfter(ip)
    if (wait !== null) return { retryAfter: wait }
    const name = typeof username === 'string' ? username.trim().toLowerCase() : ''
    const user = name ? this.data.users.find((u) => u.username.toLowerCase() === name) : this.primaryOwner()
    const valid = typeof password === 'string' && password.length <= 200 && verifyPassword(password, user?.password || DUMMY_HASH)
    if (!user || !valid) {
      this.fail(ip)
      return {}
    }
    if (user.status !== 'active') return { disabled: true }
    this.failures.delete(ip)
    return { token: this.newSession(user, ip, agent) }
  }

  /** The user behind a session cookie, re-read from the trusted store on every request. */
  session(token: string | undefined): SessionUser | null {
    if (!token || token.length > 100) return null
    this.reload()
    const h = sha(token)
    const s = this.data.sessions.find((x) => x.hash === h)
    if (!s) return null
    const t = this.now()
    if (t - s.lastSeen > SESSION_TTL) return null
    const user = this.data.users.find((u) => u.id === s.userId)
    if (!user || user.status !== 'active') return null
    if (t - s.lastSeen > 5 * 60_000) {
      s.lastSeen = t
      user.lastActiveAt = t
      this.save()
    }
    return { user, sessionId: s.id }
  }

  check(token: string | undefined): boolean {
    return !!this.session(token)
  }

  logout(token: string | undefined): void {
    if (!token) return
    this.reload()
    const h = sha(token)
    this.dropSessions((s) => s.hash === h)
  }

  user(id: string): StoredUser | undefined {
    this.reload()
    return this.data.users.find((u) => u.id === id)
  }

  /** Is this session still valid (not revoked, user active)? Used to keep SSE streams honest. */
  sessionAlive(sessionId: string): boolean {
    this.reload()
    const s = this.data.sessions.find((x) => x.id === sessionId)
    if (!s) return false
    const u = this.data.users.find((x) => x.id === s.userId)
    return !!u && u.status === 'active'
  }

  // ------------------------------------------------------------------ invitations

  private grantsOf(i: { role: Role; servers: '*' | string[]; extra?: Permission[]; revoked?: Permission[] }): AccessGrants {
    if (!ROLES.includes(i.role)) throw new AuthError('invalid', tr("Неизвестная роль"))
    const servers = i.servers === '*' ? '*' : Array.isArray(i.servers) ? [...new Set(i.servers.filter((x) => typeof x === 'string' && x.length <= 100))].slice(0, 200) : []
    const clean = (list?: Permission[]) => [...new Set((list ?? []).filter((p) => PERMISSIONS.includes(p)))]
    // owner-only permissions cannot be handed out: that would be a way around the role
    return { role: i.role, servers: i.role === 'owner' ? '*' : servers, extra: clean(i.extra).filter((p) => !OWNER_ONLY.includes(p)), revoked: i.role === 'owner' ? [] : clean(i.revoked) }
  }

  private inviteInfo(i: StoredInvite): InviteInfo {
    const t = this.now()
    const state = i.revokedAt ? 'revoked' : i.usedAt ? 'used' : i.expiresAt <= t ? 'expired' : 'active'
    const usedBy = i.usedBy ? this.data.users.find((u) => u.id === i.usedBy)?.username ?? i.usedBy : undefined
    return { id: i.id, role: i.role, servers: i.servers, extra: i.extra, revoked: i.revoked, note: i.note, createdAt: i.createdAt, createdBy: i.createdBy, expiresAt: i.expiresAt, state, usedBy, usedAt: i.usedAt }
  }

  createInvite(by: StoredUser, input: InviteInput): InviteCreated {
    this.reload()
    if (by.role !== 'owner') throw new AuthError('forbidden', tr("Приглашать может только владелец"))
    if ((input.role as Role) === 'owner') throw new AuthError('invalid', tr("Владельцев не приглашают: пригласите администратора и повысьте его"))
    const hours = Number(input.expiresHours)
    if (!Number.isFinite(hours) || hours < 1 || hours > MAX_INVITE_HOURS) throw new AuthError('invalid', tr("Срок приглашения: от 1 часа до 30 дней"))
    const g = this.grantsOf(input)
    const code = generateInviteCode()
    const t = this.now()
    const inv: StoredInvite = {
      id: randomBytes(8).toString('hex'),
      codeHash: sha(normCode(code)),
      ...g,
      note: typeof input.note === 'string' ? input.note.replace(/[\u0000-\u001f]/g, '').slice(0, 80) || undefined : undefined,
      createdAt: t,
      createdBy: by.username,
      expiresAt: t + hours * 3600_000
    }
    // keep the list short: drop finished invitations older than 30 days
    this.data.invites = [...this.data.invites.filter((i) => !(i.usedAt || i.revokedAt || i.expiresAt < t) || t - i.createdAt < 30 * 86400_000), inv].slice(-200)
    this.save()
    return { invite: this.inviteInfo(inv), code }
  }

  invites(): InviteInfo[] {
    this.reload()
    return this.data.invites.map((i) => this.inviteInfo(i)).reverse()
  }

  revokeInvite(id: string): InviteInfo {
    this.reload()
    const i = this.data.invites.find((x) => x.id === id)
    if (!i) throw new AuthError('not-found', tr("Приглашение не найдено"))
    if (!i.usedAt && !i.revokedAt) {
      i.revokedAt = this.now()
      this.save()
    }
    return this.inviteInfo(i)
  }

  /** A friend redeems an invitation: creates their account (single use) and signs them in. */
  register(input: { code: string; username: string; displayName?: string; password: string }, ip: string, agent: string): { token: string; user: StoredUser } {
    this.reload()
    const wait = this.retryAfter(ip)
    if (wait !== null) throw new AuthError('rate', tr("Слишком много попыток"), wait)
    const code = typeof input.code === 'string' ? normCode(input.code) : ''
    const inv = code.length >= 10 && code.length <= 40 ? this.data.invites.find((i) => i.codeHash === sha(code)) : undefined
    const t = this.now()
    if (!inv || inv.usedAt || inv.revokedAt || inv.expiresAt <= t) {
      this.fail(ip)
      throw new AuthError('invite', tr("Код приглашения неверный, уже использован, отозван или истёк"))
    }
    const username = String(input.username ?? '').trim()
    if (!USERNAME_RE.test(username)) throw new AuthError('invalid', tr("Имя пользователя: 3–32 латинские буквы, цифры, . _ -"))
    if (this.data.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) throw new AuthError('taken', tr("Это имя уже занято"))
    const password = String(input.password ?? '')
    if (password.length < 10 || password.length > 200) throw new AuthError('invalid', tr("Пароль: не меньше 10 символов"))
    const user: StoredUser = {
      id: randomUUID(),
      username,
      displayName: cleanName(input.displayName) || username,
      password: hashPassword(password),
      role: inv.role,
      servers: inv.servers,
      extra: inv.extra,
      revoked: inv.revoked,
      status: 'active',
      createdAt: t,
      createdBy: inv.createdBy
    }
    // single use: marked in the same synchronous step that checked it
    inv.usedAt = t
    inv.usedBy = user.id
    this.data.users.push(user)
    this.failures.delete(ip)
    const token = this.newSession(user, ip, agent)
    return { token, user }
  }

  // ------------------------------------------------------------------ users

  private activeOwners(): StoredUser[] {
    return this.data.users.filter((u) => u.role === 'owner' && u.status === 'active')
  }

  publicUser(u: StoredUser): AccessUser {
    const t = this.now()
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      servers: u.servers,
      extra: u.extra ?? [],
      revoked: u.revoked ?? [],
      status: u.status,
      createdAt: u.createdAt,
      createdBy: u.createdBy,
      lastActiveAt: u.lastActiveAt,
      sessions: this.data.sessions.filter((s) => s.userId === u.id && t - s.lastSeen < SESSION_TTL).length
    }
  }

  users(): AccessUser[] {
    this.reload()
    return this.data.users.map((u) => this.publicUser(u))
  }

  updateUser(by: StoredUser, id: string, patch: UserPatch): AccessUser {
    this.reload()
    if (by.role !== 'owner') throw new AuthError('forbidden', tr("Менять пользователей может только владелец"))
    const u = this.data.users.find((x) => x.id === id)
    if (!u) throw new AuthError('not-found', tr("Пользователь не найден"))
    const role = patch.role ?? u.role
    const status = patch.status ?? u.status
    if (!ROLES.includes(role) || (status !== 'active' && status !== 'disabled')) throw new AuthError('invalid', tr("Неизвестная роль или статус"))
    // the last active owner can be neither demoted nor disabled
    if (u.role === 'owner' && u.status === 'active' && (role !== 'owner' || status !== 'active') && this.activeOwners().length <= 1)
      throw new AuthError('last-owner', tr("Это последний владелец: сначала сделайте владельцем кого-то ещё"))
    const g = this.grantsOf({ role, servers: patch.servers ?? u.servers, extra: patch.extra ?? u.extra, revoked: patch.revoked ?? u.revoked })
    Object.assign(u, g, { status })
    if (patch.displayName !== undefined) u.displayName = cleanName(patch.displayName) || u.username
    this.save()
    // switched off: out at once, including open browsers and event streams
    if (status !== 'active') this.dropSessions((s) => s.userId === id)
    return this.publicUser(u)
  }

  removeUser(by: StoredUser, id: string): void {
    this.reload()
    if (by.role !== 'owner') throw new AuthError('forbidden', tr("Удалять пользователей может только владелец"))
    const u = this.data.users.find((x) => x.id === id)
    if (!u) throw new AuthError('not-found', tr("Пользователь не найден"))
    if (u.role === 'owner' && this.data.users.filter((x) => x.role === 'owner').length <= 1) throw new AuthError('last-owner', tr("Последнего владельца удалить нельзя"))
    if (u.role === 'owner' && u.status === 'active' && this.activeOwners().length <= 1) throw new AuthError('last-owner', tr("Последнего владельца удалить нельзя"))
    this.data.users = this.data.users.filter((x) => x.id !== id)
    if (this.data.primaryOwnerId === id) this.data.primaryOwnerId = this.activeOwners()[0]?.id
    this.save()
    this.dropSessions((s) => s.userId === id)
  }

  /** A server this user just created or copied: theirs to manage (users with a server list). */
  addServer(userId: string, serverId: string): void {
    this.reload()
    const u = this.data.users.find((x) => x.id === userId)
    if (!u || u.servers === '*' || u.servers.includes(serverId)) return
    u.servers = [...u.servers, serverId]
    this.save()
  }

  changePassword(user: StoredUser, oldPassword: string, newPassword: string, keepSessionId: string): void {
    this.reload()
    const u = this.data.users.find((x) => x.id === user.id)
    if (!u || typeof oldPassword !== 'string' || !verifyPassword(oldPassword, u.password)) throw new AuthError('wrong', tr("Неверный текущий пароль"))
    if (typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 200) throw new AuthError('invalid', tr("Пароль: не меньше 10 символов"))
    u.password = hashPassword(newPassword)
    this.save()
    this.dropSessions((s) => s.userId === u.id && s.id !== keepSessionId)
  }

  // ------------------------------------------------------------------ sessions (for the owner)

  sessions(currentId?: string): SessionInfo[] {
    this.reload()
    const t = this.now()
    return this.data.sessions
      .filter((s) => t - s.lastSeen < SESSION_TTL)
      .map((s) => ({ id: s.id, userId: s.userId, username: this.data.users.find((u) => u.id === s.userId)?.username ?? '?', created: s.created, lastSeen: s.lastSeen, ip: s.ip, agent: s.agent, current: s.id === currentId }))
      .reverse()
  }

  /** Ends one session (an owner may end anyone's, a user only their own). */
  killSession(by: StoredUser, sessionId: string): void {
    this.reload()
    const s = this.data.sessions.find((x) => x.id === sessionId)
    if (!s) throw new AuthError('not-found', tr("Сессия не найдена"))
    if (by.role !== 'owner' && s.userId !== by.id) throw new AuthError('forbidden', tr("Это не ваша сессия"))
    this.dropSessions((x) => x.id === sessionId)
  }

  killUserSessions(by: StoredUser, userId: string): number {
    this.reload()
    if (by.role !== 'owner') throw new AuthError('forbidden', tr("Завершать чужие сессии может только владелец"))
    const n = this.data.sessions.filter((s) => s.userId === userId).length
    this.dropSessions((s) => s.userId === userId)
    return n
  }
}

function cleanName(s: unknown): string {
  return typeof s === 'string' ? s.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) : ''
}
