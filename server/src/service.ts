// Business logic shared by the app API, the Telegram bot and the admin panel.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { KeyObject } from 'node:crypto'
import type { Config, Pack } from './config'
import type { Db, InstallRow, PaymentRow, TgUserRow } from './db'
import { generateKeyPair, privateKeyFrom, publicKeyFrom, PROTOCOL_VERSION, signToken, TOKEN_TTL_MS, type Entitlements } from './protocol'

export interface ServerKeys {
  publicKey: string
  privateKey: KeyObject
  publicKeyObject: KeyObject
}

/** Server signing key (data/server-key.json, generated once). Its public half is embedded into the app. */
export function loadServerKeys(dataDir: string): ServerKeys {
  const f = join(dataDir, 'server-key.json')
  let pair: { publicKey: string; privateKey: string }
  if (existsSync(f)) pair = JSON.parse(readFileSync(f, 'utf8'))
  else {
    pair = generateKeyPair()
    writeFileSync(f, JSON.stringify(pair, null, 2), { mode: 0o600 })
  }
  return { publicKey: pair.publicKey, privateKey: privateKeyFrom(pair.privateKey), publicKeyObject: publicKeyFrom(pair.publicKey) }
}

const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.slice(0, n) : null)

export class Service {
  constructor(
    readonly db: Db,
    readonly cfg: Config,
    readonly keys: ServerKeys
  ) {}

  // ---------------- entitlements

  limitFor(install: InstallRow, tg?: TgUserRow): number {
    return this.cfg.freeServers + install.bonus_servers + (tg?.extra_servers ?? 0) + (tg ? this.referralServersOf(tg.id) + this.donorServersOf(tg.id) + this.subscriptionServersOf(tg) : 0)
  }

  /** Slots that come with the paid subscription, only while it is paid (a banned account gets none). */
  subscriptionServersOf(tg: { rollback_until: number | null; banned: number }, now = Date.now()): number {
    return !tg.banned && tg.rollback_until && tg.rollback_until > now ? this.cfg.subscriptionServers : 0
  }

  // ---------------- voluntary donations (stored as payments with pack_id 'donate' and 0 slots)

  donatedStars(tgId: number): number {
    return Number((this.db.sql.prepare(`SELECT COALESCE(SUM(stars), 0) n FROM payments WHERE tg_user_id = ? AND pack_id = 'donate' AND refunded_at IS NULL`).get(tgId) as { n: number }).n)
  }

  /** Thank-you slots for donations: the best tier reached by the total (refunds lower it again). */
  donorServersOf(tgId: number): number {
    const total = this.donatedStars(tgId)
    let servers = 0
    for (const r of this.cfg.donationRewards) if (total >= r.stars) servers = Math.max(servers, r.servers)
    return servers
  }

  /** Idempotent, like recordPayment. */
  recordDonation(chargeId: string, tgId: number, stars: number): boolean {
    const res = this.db.sql
      .prepare(`INSERT OR IGNORE INTO payments (charge_id, tg_user_id, pack_id, stars, servers, created_at) VALUES (?, ?, 'donate', ?, 0, ?)`)
      .run(chargeId, tgId, stars, Date.now())
    if (Number(res.changes) === 0) return false
    this.db.audit(`tg:${tgId}`, 'donation', String(tgId), { chargeId, stars })
    return true
  }

  setWall(tgId: number, on: boolean): void {
    this.db.sql.prepare('UPDATE tg_users SET show_on_wall = ? WHERE id = ?').run(on ? 1 : 0, tgId)
    this.db.audit(`tg:${tgId}`, on ? 'wall-on' : 'wall-off', String(tgId))
  }

  /** Supporters wall: donors who agreed to be listed, biggest total first; `hidden` counts the others. */
  supporters(limit = 20): { rows: { id: number; first_name: string | null; username: string | null; stars: number }[]; hidden: number } {
    const all = this.db.sql
      .prepare(
        `SELECT t.id, t.first_name, t.username, t.show_on_wall, SUM(p.stars) stars FROM payments p JOIN tg_users t ON t.id = p.tg_user_id
         WHERE p.pack_id = 'donate' AND p.refunded_at IS NULL AND t.banned = 0 GROUP BY t.id ORDER BY stars DESC, MIN(p.created_at)`
      )
      .all() as { id: number; first_name: string | null; username: string | null; show_on_wall: number; stars: number }[]
    const shown = all.filter((r) => r.show_on_wall)
    return { rows: shown.slice(0, limit).map(({ show_on_wall: _, ...r }) => ({ ...r, stars: Number(r.stars) })), hidden: all.length - shown.length }
  }

  // ---------------- referral program

  /** Invited users that count: they linked a fresh install and are not banned. */
  referralCount(tgId: number): number {
    return Number((this.db.sql.prepare('SELECT COUNT(*) n FROM tg_users WHERE referred_by = ? AND referral_qualified_at IS NOT NULL AND banned = 0').get(tgId) as { n: number }).n)
  }

  /** Invited users that have not linked an install yet. */
  referralPending(tgId: number): number {
    return Number((this.db.sql.prepare('SELECT COUNT(*) n FROM tg_users WHERE referred_by = ? AND referral_qualified_at IS NULL').get(tgId) as { n: number }).n)
  }

  referralServersOf(tgId: number): number {
    const { referralInvites: per, referralServers: give } = this.cfg
    if (!per || !give) return 0
    return Math.floor(this.referralCount(tgId) / per) * give
  }

  referralUrl(tgId: number): string {
    return this.cfg.botUsername ? `https://t.me/${this.cfg.botUsername}?start=ref_${tgId}` : ''
  }

  /**
   * Remembers who invited a Telegram user. Only for users the bot has never seen before
   * (so existing users cannot be "claimed"), never for oneself, never if the inviter is unknown or banned.
   */
  attachReferral(tgId: number, referrerId: number, isNewUser: boolean): boolean {
    if (!this.cfg.referralInvites || !this.cfg.referralServers) return false
    if (!isNewUser || referrerId === tgId) return false
    const ref = this.db.tgUser(referrerId)
    if (!ref || ref.banned) return false
    const res = this.db.sql.prepare('UPDATE tg_users SET referred_by = ? WHERE id = ? AND referred_by IS NULL').run(referrerId, tgId)
    if (Number(res.changes) === 0) return false
    this.db.audit(`tg:${tgId}`, 'referral', String(referrerId))
    return true
  }

  tokenFor(install: InstallRow): string {
    const tg = install.tg_user_id ? this.db.tgUser(install.tg_user_id) : undefined
    const banned = !!install.banned || !!tg?.banned
    const now = Date.now()
    const payload: Entitlements = {
      v: PROTOCOL_VERSION,
      installId: install.id,
      maxServers: this.limitFor(install, tg),
      free: this.cfg.freeServers,
      banned,
      banReason: banned ? (install.ban_reason ?? tg?.ban_reason ?? undefined) : undefined,
      telegram: tg ? { id: tg.id, username: tg.username ?? undefined } : undefined,
      rollbackUntil: !banned && tg?.rollback_until && tg.rollback_until > now ? tg.rollback_until : undefined,
      iat: now,
      exp: now + TOKEN_TTL_MS
    }
    return signToken(payload, this.keys.privateKey)
  }

  // ---------------- app API

  register(id: string, publicKey: string, meta: Record<string, unknown>): { ok: true; token: string } | { ok: false; status: number; error: string } {
    const existing = this.db.install(id)
    if (existing && existing.public_key !== publicKey) return { ok: false, status: 409, error: 'install id already registered with another key' }
    const now = Date.now()
    if (!existing) {
      this.db.sql
        .prepare('INSERT INTO installs (id, public_key, created_at, last_seen, app_version, os, arch, locale) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, publicKey, now, now, clip(meta.appVersion, 32), clip(meta.os, 16), clip(meta.arch, 16), clip(meta.locale, 16))
    }
    return { ok: true, token: this.tokenFor(this.db.install(id)!) }
  }

  checkin(install: InstallRow, meta: Record<string, unknown>): string {
    const servers = Number.isInteger(meta.serversCount) ? Math.max(0, Math.min(10_000, meta.serversCount as number)) : install.servers_count
    this.db.sql
      .prepare('UPDATE installs SET last_seen = ?, app_version = ?, os = ?, arch = ?, servers_count = ?, checkins = checkins + 1 WHERE id = ?')
      .run(Date.now(), clip(meta.appVersion, 32) ?? install.app_version, clip(meta.os, 16) ?? install.os, clip(meta.arch, 16) ?? install.arch, servers, install.id)
    return this.tokenFor(this.db.install(install.id)!)
  }

  createLinkCode(install: InstallRow): { code: string; url: string; expiresAt: number } {
    this.db.sql.prepare('DELETE FROM link_codes WHERE install_id = ? OR expires_at < ?').run(install.id, Date.now())
    const code = randomBytes(12).toString('base64url')
    const expiresAt = Date.now() + 15 * 60_000
    this.db.sql.prepare('INSERT INTO link_codes (code, install_id, expires_at) VALUES (?, ?, ?)').run(code, install.id, expiresAt)
    return { code, url: this.cfg.botUsername ? `https://t.me/${this.cfg.botUsername}?start=${code}` : '', expiresAt }
  }

  /**
   * Called by the bot for /start <code>. `referral` is set when this link made an invite count:
   * the invited user linked an install that had never been linked to any Telegram account.
   */
  linkTelegram(code: string, tg: TgUserRow): (InstallRow & { referral?: { referrerId: number; count: number; servers: number; reward: boolean } }) | null {
    const row = this.db.sql.prepare('SELECT * FROM link_codes WHERE code = ?').get(code) as { install_id: string; expires_at: number } | undefined
    if (!row || row.expires_at < Date.now()) return null
    this.db.sql.prepare('DELETE FROM link_codes WHERE code = ?').run(code)
    const before = this.db.install(row.install_id)
    this.db.sql.prepare('UPDATE installs SET tg_user_id = ? WHERE id = ?').run(tg.id, row.install_id)
    this.db.audit(`tg:${tg.id}`, 'link', row.install_id)
    const install = this.db.install(row.install_id)
    if (!install) return null
    const fresh = this.db.tgUser(tg.id)
    if (before && before.tg_user_id === null && fresh?.referred_by && !fresh.referral_qualified_at) {
      const res = this.db.sql.prepare('UPDATE tg_users SET referral_qualified_at = ? WHERE id = ? AND referral_qualified_at IS NULL').run(Date.now(), tg.id)
      if (Number(res.changes) > 0) {
        const referrerId = fresh.referred_by
        const count = this.referralCount(referrerId)
        const per = this.cfg.referralInvites
        this.db.audit(`tg:${tg.id}`, 'referral-qualified', String(referrerId), { count })
        return { ...install, referral: { referrerId, count, servers: this.referralServersOf(referrerId), reward: per > 0 && count % per === 0 } }
      }
    }
    return install
  }

  installsOf(tgId: number): InstallRow[] {
    return this.db.sql.prepare('SELECT * FROM installs WHERE tg_user_id = ? ORDER BY last_seen DESC').all(tgId) as unknown as InstallRow[]
  }

  // ---------------- payments

  pack(id: string): Pack | undefined {
    return this.cfg.packs.find((p) => p.id === id)
  }

  /** Idempotent: a repeated update with the same charge id changes nothing. */
  recordPayment(chargeId: string, tgId: number, pack: Pack, stars: number): boolean {
    const res = this.db.sql
      .prepare('INSERT OR IGNORE INTO payments (charge_id, tg_user_id, pack_id, stars, servers, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(chargeId, tgId, pack.id, stars, pack.servers, Date.now())
    if (Number(res.changes) === 0) return false
    this.db.sql.prepare('UPDATE tg_users SET extra_servers = extra_servers + ? WHERE id = ?').run(pack.servers, tgId)
    this.db.audit(`tg:${tgId}`, 'payment', String(tgId), { chargeId, pack: pack.id, stars })
    return true
  }

  // ---------------- player rollback subscription (payments with pack_id 'rollback', one row per paid period)

  /** Idempotent. `expiresAt` = end of the period this payment covers (Telegram's subscription_expiration_date). */
  recordSubscription(chargeId: string, tgId: number, stars: number, expiresAt: number): boolean {
    const res = this.db.sql
      .prepare(`INSERT OR IGNORE INTO payments (charge_id, tg_user_id, pack_id, stars, servers, created_at, expires_at) VALUES (?, ?, 'rollback', ?, 0, ?, ?)`)
      .run(chargeId, tgId, stars, Date.now(), expiresAt)
    if (Number(res.changes) === 0) return false
    this.db.sql.prepare('UPDATE tg_users SET rollback_canceled = 0 WHERE id = ?').run(tgId)
    this.recalcRollback(tgId)
    this.db.audit(`tg:${tgId}`, 'subscription', String(tgId), { chargeId, stars, expiresAt })
    return true
  }

  /** Paid-until = the latest period of a payment that was not refunded. */
  recalcRollback(tgId: number): number | null {
    const row = this.db.sql.prepare(`SELECT MAX(expires_at) n FROM payments WHERE tg_user_id = ? AND pack_id = 'rollback' AND refunded_at IS NULL`).get(tgId) as { n: number | null }
    const until = row.n === null ? null : Number(row.n)
    this.db.sql.prepare('UPDATE tg_users SET rollback_until = ? WHERE id = ?').run(until, tgId)
    return until
  }

  /** The charge that started the subscription chain Telegram renews (needed to cancel or resume it); gifts are not Telegram charges. */
  latestSubscriptionCharge(tgId: number): string | undefined {
    const row = this.db.sql.prepare(`SELECT charge_id FROM payments WHERE tg_user_id = ? AND pack_id = 'rollback' AND refunded_at IS NULL AND charge_id NOT LIKE 'grant:%' ORDER BY expires_at DESC LIMIT 1`).get(tgId) as { charge_id: string } | undefined
    return row?.charge_id
  }

  /** A paid (not gifted) subscription period is running now. */
  hasPaidSubscription(tgId: number, now = Date.now()): boolean {
    return !!this.db.sql.prepare(`SELECT 1 FROM payments WHERE tg_user_id = ? AND pack_id = 'rollback' AND refunded_at IS NULL AND charge_id NOT LIKE 'grant:%' AND expires_at > ? LIMIT 1`).get(tgId, now)
  }

  /**
   * Gives BlockPilot+ for `days` without a payment (stored as a 0-star 'rollback' row with a grant: id,
   * so paid periods, refunds and recalculation keep working). Extends a running subscription.
   */
  grantPlus(tgId: number, days: number, actor: string): number {
    const d = Math.floor(days)
    if (!Number.isFinite(d) || d < 1 || d > 3650) throw new Error('days must be 1..3650')
    const u = this.db.tgUser(tgId)
    if (!u) throw new Error('telegram user not found')
    const now = Date.now()
    const from = u.rollback_until && u.rollback_until > now ? u.rollback_until : now
    const until = from + d * 86_400_000
    const id = `grant:${tgId}:${now}:${randomBytes(3).toString('hex')}`
    this.db.sql.prepare(`INSERT INTO payments (charge_id, tg_user_id, pack_id, stars, servers, created_at, expires_at) VALUES (?, ?, 'rollback', 0, 0, ?, ?)`).run(id, tgId, now, until)
    this.recalcRollback(tgId)
    this.db.audit(actor, 'grant-plus', String(tgId), { days: d, until })
    return until
  }

  /** Takes back every gift (paid periods stay: those go away only by a refund). Returns the new paid-until. */
  revokePlus(tgId: number, actor: string): number | null {
    if (!this.db.tgUser(tgId)) throw new Error('telegram user not found')
    this.db.sql.prepare(`UPDATE payments SET refunded_at = ? WHERE tg_user_id = ? AND pack_id = 'rollback' AND charge_id LIKE 'grant:%' AND refunded_at IS NULL`).run(Date.now(), tgId)
    const until = this.recalcRollback(tgId)
    this.db.audit(actor, 'revoke-plus', String(tgId), { until })
    return until
  }

  setRollbackCanceled(tgId: number, canceled: boolean): void {
    this.db.sql.prepare('UPDATE tg_users SET rollback_canceled = ? WHERE id = ?').run(canceled ? 1 : 0, tgId)
    this.db.audit(`tg:${tgId}`, canceled ? 'subscription-cancel' : 'subscription-resume', String(tgId))
  }

  markRefunded(chargeId: string, actor: string): PaymentRow {
    const p = this.db.sql.prepare('SELECT * FROM payments WHERE charge_id = ?').get(chargeId) as PaymentRow | undefined
    if (!p) throw new Error('payment not found')
    if (p.refunded_at) throw new Error('already refunded')
    this.db.sql.prepare('UPDATE payments SET refunded_at = ? WHERE charge_id = ?').run(Date.now(), chargeId)
    this.db.sql.prepare('UPDATE tg_users SET extra_servers = MAX(0, extra_servers - ?) WHERE id = ?').run(p.servers, p.tg_user_id)
    if (p.pack_id === 'rollback') this.recalcRollback(p.tg_user_id)
    this.db.audit(actor, 'refund', chargeId, { stars: p.stars, servers: p.servers })
    return p
  }

  // ---------------- admin actions

  setInstallBan(id: string, banned: boolean, reason: string | null, actor: string): void {
    const res = this.db.sql.prepare('UPDATE installs SET banned = ?, ban_reason = ? WHERE id = ?').run(banned ? 1 : 0, banned ? (reason || 'Нарушение правил').slice(0, 300) : null, id)
    if (Number(res.changes) === 0) throw new Error('install not found')
    this.db.audit(actor, banned ? 'ban-install' : 'unban-install', id, { reason })
  }

  setTgBan(tgId: number, banned: boolean, reason: string | null, actor: string): void {
    const res = this.db.sql.prepare('UPDATE tg_users SET banned = ?, ban_reason = ? WHERE id = ?').run(banned ? 1 : 0, banned ? (reason || 'Нарушение правил').slice(0, 300) : null, tgId)
    if (Number(res.changes) === 0) throw new Error('telegram user not found')
    this.db.audit(actor, banned ? 'ban-telegram' : 'unban-telegram', String(tgId), { reason })
  }

  setInstallBonus(id: string, bonus: number, actor: string): void {
    const v = Math.max(0, Math.min(1000, Math.floor(bonus)))
    const res = this.db.sql.prepare('UPDATE installs SET bonus_servers = ? WHERE id = ?').run(v, id)
    if (Number(res.changes) === 0) throw new Error('install not found')
    this.db.audit(actor, 'set-bonus', id, { bonus: v })
  }

  setTgSlots(tgId: number, extra: number, actor: string): void {
    const v = Math.max(0, Math.min(10_000, Math.floor(extra)))
    const res = this.db.sql.prepare('UPDATE tg_users SET extra_servers = ? WHERE id = ?').run(v, tgId)
    if (Number(res.changes) === 0) throw new Error('telegram user not found')
    this.db.audit(actor, 'set-slots', String(tgId), { extra: v })
  }

  stats(): Record<string, number> {
    const one = (q: string, ...a: (number | string)[]) => Number((this.db.sql.prepare(q).get(...a) as { n: number }).n ?? 0)
    const now = Date.now()
    return {
      installs: one('SELECT COUNT(*) n FROM installs'),
      active24h: one('SELECT COUNT(*) n FROM installs WHERE last_seen > ?', now - 86400_000),
      active7d: one('SELECT COUNT(*) n FROM installs WHERE last_seen > ?', now - 7 * 86400_000),
      linked: one('SELECT COUNT(*) n FROM installs WHERE tg_user_id IS NOT NULL'),
      banned: one('SELECT COUNT(*) n FROM installs WHERE banned = 1'),
      tgUsers: one('SELECT COUNT(*) n FROM tg_users'),
      payments: one('SELECT COUNT(*) n FROM payments WHERE refunded_at IS NULL'),
      referrals: one('SELECT COUNT(*) n FROM tg_users WHERE referral_qualified_at IS NOT NULL'),
      stars: one('SELECT COALESCE(SUM(stars), 0) n FROM payments WHERE refunded_at IS NULL'),
      donations: one(`SELECT COUNT(*) n FROM payments WHERE pack_id = 'donate' AND refunded_at IS NULL`),
      donatedStars: one(`SELECT COALESCE(SUM(stars), 0) n FROM payments WHERE pack_id = 'donate' AND refunded_at IS NULL`),
      subscribers: one('SELECT COUNT(*) n FROM tg_users WHERE rollback_until > ?', now),
      servers: one('SELECT COALESCE(SUM(servers_count), 0) n FROM installs')
    }
  }

  listInstalls(opts: { q?: string; filter?: string; limit?: number; offset?: number }): { total: number; rows: Record<string, unknown>[] } {
    const where: string[] = []
    const args: (string | number)[] = []
    if (opts.q) {
      where.push('(i.id LIKE ? OR t.username LIKE ? OR CAST(t.id AS TEXT) LIKE ? OR i.os LIKE ?)')
      const like = `%${opts.q.replace(/[%_]/g, '')}%`
      args.push(like, like, like, like)
    }
    if (opts.filter === 'banned') where.push('(i.banned = 1 OR t.banned = 1)')
    if (opts.filter === 'linked') where.push('i.tg_user_id IS NOT NULL')
    if (opts.filter === 'paid') where.push('t.extra_servers > 0')
    if (opts.filter === 'active') {
      where.push('i.last_seen > ?')
      args.push(Date.now() - 86400_000)
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number((this.db.sql.prepare(`SELECT COUNT(*) n FROM installs i LEFT JOIN tg_users t ON t.id = i.tg_user_id ${w}`).get(...args) as { n: number }).n)
    const rows = this.db.sql
      .prepare(
        `SELECT i.id, i.created_at, i.last_seen, i.app_version, i.os, i.arch, i.locale, i.servers_count, i.bonus_servers, i.banned, i.ban_reason, i.checkins,
                t.id AS tg_id, t.username AS tg_username, t.first_name AS tg_first_name, t.extra_servers AS tg_extra, t.banned AS tg_banned, t.ban_reason AS tg_ban_reason, t.rollback_until AS tg_rollback_until
         FROM installs i LEFT JOIN tg_users t ON t.id = i.tg_user_id ${w}
         ORDER BY i.last_seen DESC LIMIT ? OFFSET ?`
      )
      .all(...args, Math.min(200, opts.limit ?? 50), Math.max(0, opts.offset ?? 0)) as Record<string, unknown>[]
    for (const r of rows) {
      r.tg_referrals = r.tg_id ? this.referralCount(Number(r.tg_id)) : 0
      r.tg_ref_servers = r.tg_id ? this.referralServersOf(Number(r.tg_id)) : 0
      r.tg_donated = r.tg_id ? this.donatedStars(Number(r.tg_id)) : 0
      r.tg_donor_servers = r.tg_id ? this.donorServersOf(Number(r.tg_id)) : 0
      r.tg_plus_until = r.tg_rollback_until && Number(r.tg_rollback_until) > Date.now() ? Number(r.tg_rollback_until) : null
      r.tg_plus_paid = r.tg_plus_until ? this.hasPaidSubscription(Number(r.tg_id)) : false
      r.tg_sub_servers = r.tg_id ? this.subscriptionServersOf({ rollback_until: (r.tg_rollback_until as number | null) ?? null, banned: Number(r.tg_banned ?? 0) }) : 0
      r.max_servers = this.cfg.freeServers + Number(r.bonus_servers) + Number(r.tg_extra ?? 0) + Number(r.tg_ref_servers) + Number(r.tg_donor_servers) + Number(r.tg_sub_servers)
    }
    return { total, rows }
  }

  listPayments(limit = 100): Record<string, unknown>[] {
    return this.db.sql
      .prepare('SELECT p.*, t.username AS tg_username FROM payments p LEFT JOIN tg_users t ON t.id = p.tg_user_id ORDER BY p.created_at DESC LIMIT ?')
      .all(Math.min(500, limit)) as Record<string, unknown>[]
  }

  listAudit(limit = 100): Record<string, unknown>[] {
    return this.db.sql.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Math.min(500, limit)) as Record<string, unknown>[]
  }
}
