// BlockPilot Cloud end-to-end: real server + fake Telegram Bot API + the app's CloudClient.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCloud, type Cloud } from '../server/src/main'
import { generateKeyPair, privateKeyFrom, signRequest } from '../server/src/protocol'
import { CloudClient } from '../src/main/core/CloudClient'

const tmp = mkdtempSync(join(tmpdir(), 'bp-cloud-'))
const calls: { method: string; params: Record<string, any> }[] = []
const queue: unknown[] = []
let tgServer: Server
let tgUrl = ''
let cloud: Cloud
const ADMIN_PASSWORD = 'correct-horse-battery-staple'

function lastCall(method: string) {
  return [...calls].reverse().find((c) => c.method === method)
}

beforeAll(async () => {
  tgServer = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const method = req.url!.split('/').pop()!
      const params = body ? JSON.parse(body) : {}
      calls.push({ method, params })
      res.setHeader('Content-Type', 'application/json')
      if (method === 'getUpdates') {
        const items = queue.splice(0)
        setTimeout(() => res.end(JSON.stringify({ ok: true, result: items })), items.length ? 0 : 150)
        return
      }
      res.end(JSON.stringify({ ok: true, result: method === 'sendMessage' ? { message_id: 1 } : true }))
    })
  })
  await new Promise<void>((r) => tgServer.listen(0, '127.0.0.1', () => r()))
  tgUrl = `http://127.0.0.1:${(tgServer.address() as { port: number }).port}`
  cloud = await createCloud(
    {
      DATA_DIR: join(tmp, 'data'),
      PORT: '0',
      HOST: '127.0.0.1',
      PUBLIC_URL: 'http://127.0.0.1',
      ADMIN_PASSWORD,
      BOT_TOKEN: 'TEST:TOKEN',
      BOT_USERNAME: 'BlockPilotTestBot',
      TELEGRAM_API: tgUrl,
      ADMIN_TELEGRAM_IDS: '999',
      FREE_SERVERS: '2'
    },
    { publicDir: join(__dirname, '..', 'server', 'public') }
  )
})

afterAll(async () => {
  await cloud.close()
  tgServer.close()
  rmSync(tmp, { recursive: true, force: true })
})

function makeClient(file = join(tmp, 'identity.json')) {
  return new CloudClient({ url: cloud.url, serverPublicKey: cloud.svc.keys.publicKey, file, appVersion: '1.0.0', os: 'win32', arch: 'x64', locale: 'ru' })
}

const msg = (text: string, from = { id: 555, username: 'player', language_code: 'ru' }) => ({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: 1, from, chat: { id: from.id, type: 'private' }, text } })
const cb = (data: string, from = { id: 555, username: 'player', language_code: 'ru' }) => ({ update_id: 1, callback_query: { id: 'cq', from, data, message: { chat: { id: from.id }, message_id: 2 } } })

let adminCookie = ''
async function admin(path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${cloud.url}/admin/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { cookie: adminCookie, ...(body ? { 'Content-Type': 'application/json', 'X-BP-Admin': '1' } : {}), ...extra },
    body: body ? JSON.stringify(body) : undefined
  })
  return { status: res.status, data: (await res.json()) as any, headers: res.headers }
}

describe('BlockPilot Cloud', () => {
  let client!: CloudClient
  beforeAll(() => {
    client = makeClient()
  })

  it('disabled cloud = unlimited, no consent needed', () => {
    const off = new CloudClient({ url: '', serverPublicKey: '', file: join(tmp, 'off.json'), appVersion: '1', os: 'x', arch: 'x', locale: 'en' })
    expect(off.status()).toMatchObject({ enabled: false, mode: 'disabled', maxServers: null, banned: false })
  })

  it('requires consent, then registers and gets a signed free-tier token', async () => {
    expect(client.status()).toMatchObject({ mode: 'needs-consent', maxServers: 2 })
    expect((await client.sync(1)).mode).toBe('needs-consent') // nothing is sent without consent
    expect(calls.length).toBe(0)
    await client.acceptConsent()
    const st = await client.sync(1)
    expect(st).toMatchObject({ mode: 'online', maxServers: 2, free: 2, banned: false })
    expect(st.installId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('rejects a tampered local token (limit edited in identity.json)', async () => {
    const file = join(tmp, 'identity.json')
    const original = readFileSync(file, 'utf8')
    const id = JSON.parse(original)
    const [body, sig] = id.token.split('.')
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString())
    payload.maxServers = 999
    id.token = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`
    writeFileSync(file, JSON.stringify(id))
    const hacked = makeClient(file)
    expect(hacked.status()).toMatchObject({ mode: 'offline', maxServers: 2 })
    writeFileSync(file, original)
  })

  it('rejects replays, foreign signatures and install-id hijacking', async () => {
    const installId = client.status().installId!
    const kp = generateKeyPair()
    const body = JSON.stringify({ serversCount: 1 })
    // signed with a key that does not belong to this install
    const foreign = signRequest('POST', '/api/v1/checkin', body, installId, privateKeyFrom(kp.privateKey))
    let res = await fetch(`${cloud.url}/api/v1/checkin`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...foreign }, body })
    expect(res.status).toBe(401)
    // someone tries to re-register the same install id with their own key
    const reg = JSON.stringify({ installId, publicKey: kp.publicKey })
    res = await fetch(`${cloud.url}/api/v1/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...signRequest('POST', '/api/v1/register', reg, installId, privateKeyFrom(kp.privateKey)) }, body: reg })
    expect(res.status).toBe(409)
    // replay of a valid request
    const kp2 = generateKeyPair()
    const id2 = '2c5f3b2e-1d4a-4b6c-9e8f-0a1b2c3d4e5f'
    const reg2 = JSON.stringify({ installId: id2, publicKey: kp2.publicKey })
    const h2 = signRequest('POST', '/api/v1/register', reg2, id2, privateKeyFrom(kp2.privateKey))
    expect((await fetch(`${cloud.url}/api/v1/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h2 }, body: reg2 })).status).toBe(200)
    expect((await fetch(`${cloud.url}/api/v1/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h2 }, body: reg2 })).status).toBe(401)
    // stale timestamp
    const old = signRequest('POST', '/api/v1/checkin', body, id2, privateKeyFrom(kp2.privateKey), Date.now() - 3600_000)
    expect((await fetch(`${cloud.url}/api/v1/checkin`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...old }, body })).status).toBe(401)
    // oversized body
    const big = 'x'.repeat(200_000)
    expect((await fetch(`${cloud.url}/api/v1/checkin`, { method: 'POST', body: big })).status).toBe(413)
  })

  it('detects a clock turned back to stretch an offline token', () => {
    expect(client.status(Date.now() - 2 * 86400_000).mode).toBe('offline')
  })

  it('links Telegram through the bot deep link', async () => {
    const link = await client.linkCode()
    expect(link.url).toBe(`https://t.me/BlockPilotTestBot?start=${link.code}`)
    await cloud.bot.handle(msg(`/start ${link.code}`) as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/привязан/)
    expect((await client.sync(1)).telegram).toEqual({ id: 555, username: 'player' })
    // a used code cannot be reused
    await cloud.bot.handle(msg(`/start ${link.code}`, { id: 777, username: 'thief', language_code: 'en' }) as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/expired/)
  })

  it('sells slots for Stars: terms → invoice → pre-checkout → payment (idempotent)', async () => {
    await cloud.bot.handle(msg('/buy') as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/Условия покупки/) // terms first
    await cloud.bot.handle(cb('terms:accept') as any)
    expect(lastCall('sendMessage')!.params.reply_markup.inline_keyboard.length).toBe(3)
    await cloud.bot.handle(cb('buy:s3') as any)
    const inv = lastCall('sendInvoice')!.params
    expect(inv).toMatchObject({ currency: 'XTR', prices: [{ amount: 120 }] })
    const from = { id: 555, username: 'player', language_code: 'ru' }
    await cloud.bot.handle({ update_id: 5, pre_checkout_query: { id: 'pc1', from, currency: 'XTR', total_amount: 1, invoice_payload: inv.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: false })
    await cloud.bot.handle({ update_id: 6, pre_checkout_query: { id: 'pc2', from, currency: 'XTR', total_amount: 120, invoice_payload: inv.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: true })
    const paid = { update_id: 7, message: { message_id: 3, from, chat: { id: 555, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 120, invoice_payload: inv.payload, telegram_payment_charge_id: 'charge-1' } } }
    await cloud.bot.handle(paid as any)
    await cloud.bot.handle(paid as any) // duplicate delivery
    expect((await client.sync(1)).maxServers).toBe(5)
    expect(calls.some((c) => c.method === 'sendMessage' && c.params.chat_id === 999 && /Платёж 120/.test(c.params.text))).toBe(true)
  })

  it('admin panel: login, CSRF guard, users, ban/unban, bonus, refund, audit', async () => {
    expect((await admin('overview')).status).toBe(401)
    const page = await fetch(`${cloud.url}/admin`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'self'/)
    const login = await fetch(`${cloud.url}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: ADMIN_PASSWORD }) })
    expect(login.status).toBe(200)
    adminCookie = login.headers.get('set-cookie')!.split(';')[0]
    expect(login.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/)

    const ov = await admin('overview')
    expect(ov.data.stats).toMatchObject({ installs: 2, linked: 1, payments: 1, stars: 120 })
    const list = await admin('installs?q=player')
    expect(list.data.total).toBe(1)
    const row = list.data.rows[0]
    expect(row).toMatchObject({ tg_username: 'player', max_servers: 5, os: 'win32' })

    // CSRF: no custom header → refused
    expect((await admin(`installs/${row.id}/ban`, { reason: 'x' }, { 'X-BP-Admin': '' })).status).toBe(403)
    expect((await admin(`installs/${row.id}/ban`, { reason: 'x' }, { Origin: 'https://evil.example' })).status).toBe(403)

    expect((await admin(`installs/${row.id}/ban`, { reason: 'Читерство' })).status).toBe(200)
    let st = await client.sync(1)
    expect(st).toMatchObject({ banned: true, banReason: 'Читерство' })
    // ban survives losing the token (offline)
    const offline = makeClient()
    ;(offline as any).id.token = undefined
    expect(offline.status()).toMatchObject({ mode: 'offline', banned: true })

    expect((await admin(`installs/${row.id}/unban`, {})).status).toBe(200)
    expect((await client.sync(1)).banned).toBe(false)
    expect((await admin(`installs/${row.id}/bonus`, { value: 4 })).status).toBe(200)
    expect((await client.sync(1)).maxServers).toBe(9)

    expect((await admin('payments/charge-1/refund', {})).status).toBe(200)
    expect(lastCall('refundStarPayment')!.params).toEqual({ user_id: 555, telegram_payment_charge_id: 'charge-1' })
    expect((await client.sync(1)).maxServers).toBe(6)
    expect((await admin('payments/charge-1/refund', {})).status).toBe(500)

    const audit = await admin('audit')
    expect(audit.data.rows.map((a: any) => a.action)).toEqual(expect.arrayContaining(['ban-install', 'unban-install', 'set-bonus', 'refund', 'payment', 'link']))
  })

  it('bot long-polling picks up updates', async () => {
    const before = calls.filter((c) => c.method === 'sendMessage').length
    queue.push(msg('/status'))
    const t0 = Date.now()
    while (calls.filter((c) => c.method === 'sendMessage').length === before && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50))
    expect(lastCall('sendMessage')!.params.text).toMatch(/Лимит серверов/)
  })

  it('throttles admin password guessing', async () => {
    const tries = []
    for (let i = 0; i < 7; i++) tries.push((await fetch(`${cloud.url}/admin/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: `guess-${i}` }) })).status)
    expect(tries).toContain(429)
  })
})
