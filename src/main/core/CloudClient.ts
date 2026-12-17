// BlockPilot Cloud client: install identity, signed check-ins, verified entitlements (server limit, bans).
// Without a configured cloud URL (e.g. self-built from source) nothing is sent and the app stays on the free tier:
// paid features need a subscription in a token signed by the cloud, which such a build can never get.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { plusActive, type CloudStatus } from '@shared/types'
import { generateKeyPair, privateKeyFrom, publicKeyFrom, signRequest, verifyToken, type Entitlements } from '../../../server/src/protocol'
import { env } from './env'
import { t } from '@shared/i18n'

export interface CloudOptions {
  /** '' disables the cloud (free tier, no network). */
  url: string
  /** Server Ed25519 public key (base64 SPKI DER) embedded at build time. */
  serverPublicKey: string
  /** identity.json in userData. */
  file: string
  appVersion: string
  os: string
  arch: string
  locale: string
  /** OS-level encryption for the private key (Electron safeStorage). */
  protect?: { available: () => boolean; encrypt(s: string): string; decrypt(s: string): string }
  fetch?: typeof fetch
  /** Free servers assumed before the first successful contact. */
  defaultFree?: number
}

interface Identity {
  installId: string
  publicKey: string
  privateKey: string
  protected: boolean
  registered?: boolean
  token?: string
  lastSync?: number
  bannedSticky?: { reason?: string }
  lastFree?: number
  /** Highest clock value seen — detects clocks rolled back to stretch an offline token. */
  maxSeen?: number
  consentAt?: number
}

const ONE_HOUR = 3600_000

export class CloudClient extends EventEmitter {
  private id: Identity | null = null
  private lastError: string | undefined
  private timer: NodeJS.Timeout | null = null
  private syncing: Promise<CloudStatus> | null = null

  constructor(private o: CloudOptions) {
    super()
    this.id = this.load()
  }

  get enabled(): boolean {
    return !!this.o.url && !!this.o.serverPublicKey
  }

  private load(): Identity | null {
    try {
      if (existsSync(this.o.file)) return JSON.parse(readFileSync(this.o.file, 'utf8')) as Identity
    } catch {
      /* corrupted — a new identity is created on the next sync */
    }
    return null
  }

  private async save(): Promise<void> {
    if (!this.id) return
    await mkdir(dirname(this.o.file), { recursive: true })
    const tmp = `${this.o.file}.tmp`
    await writeFile(tmp, JSON.stringify(this.id, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.o.file)
  }

  private ensureIdentity(): Identity {
    if (this.id?.installId && this.id.privateKey) return this.id
    const kp = generateKeyPair()
    const canProtect = !!this.o.protect?.available()
    this.id = {
      ...(this.id ?? {}),
      installId: randomUUID(),
      publicKey: kp.publicKey,
      privateKey: canProtect ? this.o.protect!.encrypt(kp.privateKey) : kp.privateKey,
      protected: canProtect,
      registered: false,
      token: undefined
    }
    return this.id
  }

  private privateKey() {
    const id = this.ensureIdentity()
    return privateKeyFrom(id.protected ? this.o.protect!.decrypt(id.privateKey) : id.privateKey)
  }

  /** Current entitlements, computed locally from the last verified token. */
  status(now = Date.now()): CloudStatus {
    const defaultFree = this.o.defaultFree ?? 2
    if (!this.enabled) return { enabled: false, consent: true, mode: 'disabled', maxServers: defaultFree, free: defaultFree, banned: false }
    const id = this.id
    const consent = !!id?.consentAt
    if (!consent) return { enabled: true, consent: false, mode: 'needs-consent', maxServers: defaultFree, free: defaultFree, banned: false, installId: id?.installId }
    const base = { enabled: true, consent: true, installId: id!.installId, lastSync: id!.lastSync, error: this.lastError }
    const payload = this.verifiedToken(now)
    if (payload) {
      return {
        ...base,
        mode: id!.lastSync && now - id!.lastSync < ONE_HOUR ? 'online' : 'cached',
        maxServers: payload.maxServers,
        free: payload.free,
        banned: payload.banned || !!id!.bannedSticky,
        banReason: payload.banReason ?? id!.bannedSticky?.reason,
        telegram: payload.telegram,
        rollbackUntil: payload.rollbackUntil && payload.rollbackUntil > now ? payload.rollbackUntil : undefined
      }
    }
    const free = id!.lastFree ?? defaultFree
    return { ...base, mode: 'offline', maxServers: free, free, banned: !!id!.bannedSticky, banReason: id!.bannedSticky?.reason }
  }

  /** BlockPilot+ is unlocked: a paid subscription in a verified token (never in a build without the cloud). */
  rollbackAllowed(now = Date.now()): boolean {
    return plusActive(this.status(now), now)
  }

  private verifiedToken(now: number): Entitlements | null {
    const id = this.id
    if (!id?.token) return null
    const p = verifyToken(id.token, publicKeyFrom(this.o.serverPublicKey))
    if (!p || p.installId !== id.installId) return null
    if (now > p.exp) return null
    if (id.maxSeen && now + 10 * 60_000 < id.maxSeen) return null // clock was turned back
    return p
  }

  async acceptConsent(): Promise<void> {
    this.ensureIdentity()
    this.id!.consentAt = Date.now()
    await this.save()
    this.emit('status', this.status())
  }

  private async post(path: string, body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> {
    const id = this.ensureIdentity()
    const json = JSON.stringify(body)
    const headers = signRequest('POST', path, json, id.installId, this.privateKey())
    const doFetch = this.o.fetch ?? env.fetch
    const res = await doFetch(`${this.o.url.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': env.userAgent, ...headers },
      body: json
    })
    let data: Record<string, unknown> = {}
    try {
      data = (await res.json()) as Record<string, unknown>
    } catch {
      /* non-JSON error page */
    }
    return { status: res.status, data }
  }

  /** Registers (first time) or checks in; stores the signed token. */
  sync(serversCount: number): Promise<CloudStatus> {
    if (!this.enabled || !this.id?.consentAt) return Promise.resolve(this.status())
    if (this.syncing) return this.syncing
    this.syncing = this.doSync(serversCount).finally(() => {
      this.syncing = null
    })
    return this.syncing
  }

  private async doSync(serversCount: number): Promise<CloudStatus> {
    const meta = { appVersion: this.o.appVersion, os: this.o.os, arch: this.o.arch, locale: this.o.locale, serversCount }
    try {
      let id = this.ensureIdentity()
      let res = id.registered
        ? await this.post('/api/v1/checkin', meta)
        : await this.post('/api/v1/register', { ...meta, installId: id.installId, publicKey: id.publicKey })
      if (res.status === 404 || res.status === 409) {
        // unknown on the server (DB reset) or the id is taken by another key (copied profile): start over
        const consentAt = id.consentAt
        this.id = { ...id, installId: '', privateKey: '', registered: false, token: undefined }
        id = this.ensureIdentity()
        id.consentAt = consentAt
        res = await this.post('/api/v1/register', { ...meta, installId: id.installId, publicKey: id.publicKey })
      }
      if (res.status !== 200 || typeof res.data.token !== 'string') throw new Error(String(res.data.error ?? `HTTP ${res.status}`))
      const payload = verifyToken(res.data.token, publicKeyFrom(this.o.serverPublicKey))
      if (!payload || payload.installId !== id.installId) throw new Error(t("Ответ сервера не прошёл проверку подписи"))
      id.registered = true
      id.token = res.data.token
      id.lastSync = Date.now()
      id.lastFree = payload.free
      id.maxSeen = Math.max(id.maxSeen ?? 0, Date.now(), payload.iat)
      id.bannedSticky = payload.banned ? { reason: payload.banReason } : undefined
      this.lastError = undefined
      await this.save()
    } catch (err) {
      this.lastError = (err as Error).message
    }
    const st = this.status()
    this.emit('status', st)
    return st
  }

  async linkCode(): Promise<{ url: string; code: string; expiresAt: number }> {
    if (!this.enabled) throw new Error(t("Облачные функции отключены в этой сборке"))
    if (!this.id?.registered) await this.sync(0)
    const res = await this.post('/api/v1/link-code', {})
    if (res.status !== 200) throw new Error(String(res.data.error ?? `HTTP ${res.status}`))
    return res.data as unknown as { url: string; code: string; expiresAt: number }
  }

  startAuto(serversCount: () => number, intervalMs = 30 * 60_000): void {
    if (!this.enabled) return
    void this.sync(serversCount())
    this.timer = setInterval(() => void this.sync(serversCount()), intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }
}
