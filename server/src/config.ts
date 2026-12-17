// BlockPilot Cloud configuration (environment variables; see server/.env.example).
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Pack {
  id: string
  servers: number
  stars: number
}

/** Voluntary donation bonus: once a user's donations reach `stars` in total, they get `servers` extra slots (the best matching tier, not the sum). */
export interface DonationReward {
  stars: number
  servers: number
}

export interface Config {
  port: number
  host: string
  publicUrl: string
  dataDir: string
  trustProxy: boolean
  freeServers: number
  packs: Pack[]
  /** Donation amounts offered in the bot (Telegram Stars). Empty = donations off. */
  donations: number[]
  donationRewards: DonationReward[]
  /** Referral program: every `referralInvites` qualified invites give `referralServers` slots (0 = off). */
  referralInvites: number
  referralServers: number
  /** Monthly Telegram Stars subscription price for the player rollback (0 = not sold). */
  rollbackStars: number
  /** Extra server slots while the subscription is paid (0 = none). */
  subscriptionServers: number
  adminPassword: string
  sessionSecret: Buffer
  botToken: string
  botUsername: string
  telegramApi: string
  adminTelegramIds: number[]
  supportContact: string
}

function loadSecret(dataDir: string): Buffer {
  const f = join(dataDir, 'session.secret')
  if (existsSync(f)) return Buffer.from(readFileSync(f, 'utf8').trim(), 'hex')
  const s = randomBytes(32)
  writeFileSync(f, s.toString('hex'), { mode: 0o600 })
  return s
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = env.DATA_DIR || join(process.cwd(), 'data')
  mkdirSync(dataDir, { recursive: true })
  const adminPassword = env.ADMIN_PASSWORD ?? ''
  if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must be set and at least 12 characters long')
  let packs: Pack[] = [
    { id: 's1', servers: 1, stars: 50 },
    { id: 's3', servers: 3, stars: 120 },
    { id: 's10', servers: 10, stars: 300 }
  ]
  if (env.PACKS) {
    packs = JSON.parse(env.PACKS)
    for (const p of packs) {
      if (p.id === 'donate' || !/^[a-z0-9_-]{1,16}$/i.test(p.id) || !Number.isInteger(p.servers) || p.servers < 1 || !Number.isInteger(p.stars) || p.stars < 1) throw new Error(`Invalid pack: ${JSON.stringify(p)}`)
    }
  }
  const donations = (env.DONATIONS ?? '50,100,250,500,1000')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 10_000)
  const donationRewards = (env.DONATION_REWARDS ?? '100:1,500:3,1000:5')
    .split(',')
    .map((s) => s.trim().split(':').map(Number))
    .filter(([stars, servers]) => Number.isInteger(stars) && stars > 0 && Number.isInteger(servers) && servers > 0)
    .map(([stars, servers]) => ({ stars, servers }))
    .sort((a, b) => a.stars - b.stars)
  return {
    port: Number(env.PORT || 8787),
    host: env.HOST || '0.0.0.0',
    publicUrl: (env.PUBLIC_URL || 'http://localhost:8787').replace(/\/$/, ''),
    dataDir,
    trustProxy: env.TRUST_PROXY === '1',
    freeServers: Math.max(0, Number(env.FREE_SERVERS ?? 2)),
    referralInvites: Math.max(0, Math.floor(Number(env.REFERRAL_INVITES ?? 2)) || 0),
    referralServers: Math.max(0, Math.floor(Number(env.REFERRAL_SERVERS ?? 1)) || 0),
    rollbackStars: Math.max(0, Math.min(10_000, Math.floor(Number(env.ROLLBACK_STARS ?? 200)) || 0)),
    subscriptionServers: Math.max(0, Math.min(100, Math.floor(Number(env.SUBSCRIPTION_SERVERS ?? 2)) || 0)),
    packs,
    donations,
    donationRewards,
    adminPassword,
    sessionSecret: env.SESSION_SECRET ? Buffer.from(env.SESSION_SECRET) : loadSecret(dataDir),
    botToken: env.BOT_TOKEN || '',
    botUsername: (env.BOT_USERNAME || '').replace(/^@/, ''),
    telegramApi: (env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, ''),
    adminTelegramIds: (env.ADMIN_TELEGRAM_IDS || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
    supportContact: env.SUPPORT_CONTACT || ''
  }
}
