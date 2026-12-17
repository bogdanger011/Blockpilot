// SQLite storage (node:sqlite, no native dependencies).
import { DatabaseSync } from 'node:sqlite'

export interface InstallRow {
  id: string
  public_key: string
  created_at: number
  last_seen: number
  app_version: string | null
  os: string | null
  arch: string | null
  locale: string | null
  servers_count: number
  tg_user_id: number | null
  bonus_servers: number
  banned: number
  ban_reason: string | null
  checkins: number
}

export interface TgUserRow {
  id: number
  username: string | null
  first_name: string | null
  created_at: number
  extra_servers: number
  terms_accepted_at: number | null
  banned: number
  ban_reason: string | null
  /** Telegram user who invited this one (referral program). */
  referred_by: number | null
  /** When the invite counted: the invited user linked a fresh BlockPilot install. */
  referral_qualified_at: number | null
  /** 1 = the user agreed to be listed on the supporters wall (/thanks). */
  show_on_wall: number
  /** Player rollback subscription: paid until (ms), and whether auto-renewal was turned off. */
  rollback_until: number | null
  rollback_canceled: number
}

export interface PaymentRow {
  charge_id: string
  tg_user_id: number
  pack_id: string
  stars: number
  servers: number
  created_at: number
  refunded_at: number | null
  /** Subscription payments: the period this payment pays for ends here (ms). */
  expires_at: number | null
}

export class Db {
  readonly sql: DatabaseSync

  constructor(path: string) {
    this.sql = new DatabaseSync(path)
    this.sql.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS tg_users (
        id INTEGER PRIMARY KEY,
        username TEXT, first_name TEXT,
        created_at INTEGER NOT NULL,
        extra_servers INTEGER NOT NULL DEFAULT 0,
        terms_accepted_at INTEGER,
        banned INTEGER NOT NULL DEFAULT 0, ban_reason TEXT
      );
      CREATE TABLE IF NOT EXISTS installs (
        id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        app_version TEXT, os TEXT, arch TEXT, locale TEXT,
        servers_count INTEGER NOT NULL DEFAULT 0,
        tg_user_id INTEGER REFERENCES tg_users(id),
        bonus_servers INTEGER NOT NULL DEFAULT 0,
        banned INTEGER NOT NULL DEFAULT 0, ban_reason TEXT,
        checkins INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS installs_tg ON installs(tg_user_id);
      CREATE TABLE IF NOT EXISTS link_codes (
        code TEXT PRIMARY KEY,
        install_id TEXT NOT NULL REFERENCES installs(id),
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS payments (
        charge_id TEXT PRIMARY KEY,
        tg_user_id INTEGER NOT NULL,
        pack_id TEXT NOT NULL,
        stars INTEGER NOT NULL,
        servers INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        refunded_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, details TEXT
      );
    `)
    // migrations for databases created by older versions
    const cols = new Set((this.sql.prepare('PRAGMA table_info(tg_users)').all() as { name: string }[]).map((c) => c.name))
    if (!cols.has('referred_by')) this.sql.exec('ALTER TABLE tg_users ADD COLUMN referred_by INTEGER')
    if (!cols.has('referral_qualified_at')) this.sql.exec('ALTER TABLE tg_users ADD COLUMN referral_qualified_at INTEGER')
    if (!cols.has('show_on_wall')) this.sql.exec('ALTER TABLE tg_users ADD COLUMN show_on_wall INTEGER NOT NULL DEFAULT 0')
    if (!cols.has('rollback_until')) this.sql.exec('ALTER TABLE tg_users ADD COLUMN rollback_until INTEGER')
    if (!cols.has('rollback_canceled')) this.sql.exec('ALTER TABLE tg_users ADD COLUMN rollback_canceled INTEGER NOT NULL DEFAULT 0')
    const pcols = new Set((this.sql.prepare('PRAGMA table_info(payments)').all() as { name: string }[]).map((c) => c.name))
    if (!pcols.has('expires_at')) this.sql.exec('ALTER TABLE payments ADD COLUMN expires_at INTEGER')
    this.sql.exec('CREATE INDEX IF NOT EXISTS tg_users_ref ON tg_users(referred_by)')
  }

  audit(actor: string, action: string, target?: string, details?: unknown): void {
    this.sql.prepare('INSERT INTO audit (at, actor, action, target, details) VALUES (?, ?, ?, ?, ?)').run(Date.now(), actor, action, target ?? null, details === undefined ? null : JSON.stringify(details))
  }

  install(id: string): InstallRow | undefined {
    return this.sql.prepare('SELECT * FROM installs WHERE id = ?').get(id) as InstallRow | undefined
  }

  tgUser(id: number): TgUserRow | undefined {
    return this.sql.prepare('SELECT * FROM tg_users WHERE id = ?').get(id) as TgUserRow | undefined
  }

  upsertTgUser(id: number, username: string | null, firstName: string | null): TgUserRow {
    this.sql
      .prepare(
        `INSERT INTO tg_users (id, username, first_name, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET username = excluded.username, first_name = excluded.first_name`
      )
      .run(id, username, firstName, Date.now())
    return this.tgUser(id)!
  }

  close(): void {
    this.sql.close()
  }
}
