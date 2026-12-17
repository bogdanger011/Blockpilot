// Wire protocol shared by the BlockPilot desktop app and BlockPilot Cloud.
//  * Every app request is signed with the install's own Ed25519 key (generated on first launch), so an
//    install ID alone is useless to anyone else; timestamps + nonces stop replays.
//  * The server answers with an entitlement token signed by the server key. The app verifies it with the
//    embedded public key, so limits and bans cannot be edited in local files.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'

export const PROTOCOL_VERSION = 1
export const MAX_CLOCK_SKEW_MS = 5 * 60_000
export const TOKEN_TTL_MS = 7 * 24 * 3600_000

export interface Entitlements {
  v: number
  installId: string
  /** Servers this install may have configured. */
  maxServers: number
  /** Free tier size (used offline when the token expires). */
  free: number
  banned: boolean
  banReason?: string
  telegram?: { id: number; username?: string }
  /** Player rollback subscription paid until (ms); absent = none. */
  rollbackUntil?: number
  /** Issued at / expires at, ms. */
  iat: number
  exp: number
}

export const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url')
export const fromB64url = (s: string) => Buffer.from(s, 'base64url')

export function generateKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')
  }
}

export function publicKeyFrom(b64Der: string): KeyObject {
  return createPublicKey({ key: Buffer.from(b64Der, 'base64'), format: 'der', type: 'spki' })
}

export function privateKeyFrom(b64Der: string): KeyObject {
  return createPrivateKey({ key: Buffer.from(b64Der, 'base64'), format: 'der', type: 'pkcs8' })
}

export function isValidPublicKey(b64Der: string): boolean {
  try {
    return publicKeyFrom(b64Der).asymmetricKeyType === 'ed25519'
  } catch {
    return false
  }
}

// ---------------- entitlement tokens: base64url(json).base64url(signature)

export function signToken(payload: Entitlements, serverPrivateKey: KeyObject): string {
  const body = b64url(JSON.stringify(payload))
  return `${body}.${b64url(sign(null, Buffer.from(body), serverPrivateKey))}`
}

/** Returns the payload if the signature is valid (expiry is checked by the caller). */
export function verifyToken(token: string, serverPublicKey: KeyObject): Entitlements | null {
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return null
  try {
    if (!verify(null, Buffer.from(body), serverPublicKey, fromB64url(sig))) return null
    const p = JSON.parse(fromB64url(body).toString('utf8')) as Entitlements
    if (p.v !== PROTOCOL_VERSION || typeof p.installId !== 'string' || typeof p.maxServers !== 'number' || typeof p.banned !== 'boolean') return null
    return p
  } catch {
    return null
  }
}

// ---------------- signed requests

export interface SignedHeaders {
  'x-bp-install': string
  'x-bp-timestamp': string
  'x-bp-nonce': string
  'x-bp-signature': string
}

export function canonicalRequest(method: string, path: string, body: string, ts: string, nonce: string, installId: string): string {
  const hash = createHash('sha256').update(body).digest('hex')
  return [`BP${PROTOCOL_VERSION}`, method.toUpperCase(), path, installId, ts, nonce, hash].join('\n')
}

export function signRequest(method: string, path: string, body: string, installId: string, privateKey: KeyObject, now = Date.now()): SignedHeaders {
  const ts = String(now)
  const nonce = randomBytes(16).toString('hex')
  const sig = sign(null, Buffer.from(canonicalRequest(method, path, body, ts, nonce, installId)), privateKey)
  return { 'x-bp-install': installId, 'x-bp-timestamp': ts, 'x-bp-nonce': nonce, 'x-bp-signature': sig.toString('base64') }
}

export function verifyRequest(method: string, path: string, body: string, h: Partial<SignedHeaders>, publicKey: KeyObject): boolean {
  if (!h['x-bp-install'] || !h['x-bp-timestamp'] || !h['x-bp-nonce'] || !h['x-bp-signature']) return false
  try {
    return verify(null, Buffer.from(canonicalRequest(method, path, body, h['x-bp-timestamp'], h['x-bp-nonce'], h['x-bp-install'])), publicKey, Buffer.from(h['x-bp-signature'], 'base64'))
  } catch {
    return false
  }
}

export const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
