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
      res.end(JSON.stringify({ ok: true, result: method === 'sendMessage' ? { message_id: 1 } : method === 'createInvoiceLink' ? 'https://t.me/$invoice-test' : true }))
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

  it('disabled cloud = free tier, no consent needed, no subscription', () => {
    const off = new CloudClient({ url: '', serverPublicKey: '', file: join(tmp, 'off.json'), appVersion: '1', os: 'x', arch: 'x', locale: 'en' })
    expect(off.status()).toMatchObject({ enabled: false, mode: 'disabled', maxServers: 2, free: 2, banned: false })
    expect(off.rollbackAllowed()).toBe(false)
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

  it('referral program: +1 server for every 2 friends who link a fresh install', async () => {
    const base = (await client.sync(1)).maxServers!
    const toReferrer = () => [...calls].reverse().find((c) => c.method === 'sendMessage' && c.params.chat_id === 555)!.params.text as string
    async function friendLinks(id: number, file: string) {
      const friend = { id, username: `friend${id}`, language_code: 'ru' }
      await cloud.bot.handle(msg('/start ref_555', friend) as any)
      const c = makeClient(join(tmp, file))
      await c.acceptConsent()
      await c.sync(0)
      const link = await c.linkCode()
      await cloud.bot.handle(msg(`/start ${link.code}`, friend) as any)
      return c
    }

    const a = await friendLinks(1001, 'friend-a.json')
    expect(toReferrer()).toMatch(/Засчитано друзей: 1\. До следующего бонуса: 1/)
    expect((await client.sync(1)).maxServers).toBe(base)

    await friendLinks(1002, 'friend-b.json')
    expect(toReferrer()).toMatch(/Лимит увеличен на 1/)
    expect((await client.sync(1)).maxServers).toBe(base + 1)

    // no abuse: self-invites, users the bot already knows, and re-linking an install that was linked before
    await cloud.bot.handle(msg('/start ref_1002', { id: 1002, username: 'friend1002', language_code: 'ru' }) as any)
    await cloud.bot.handle(msg('/start ref_555', { id: 777, username: 'thief', language_code: 'en' }) as any)
    expect(cloud.svc.referralPending(555)).toBe(0)
    const c3 = { id: 1003, username: 'friend1003', language_code: 'ru' }
    await cloud.bot.handle(msg('/start ref_555', c3) as any)
    expect(cloud.svc.referralPending(555)).toBe(1)
    await cloud.bot.handle(msg(`/start ${(await a.linkCode()).code}`, c3) as any)
    expect(cloud.svc.referralCount(555)).toBe(2)

    await cloud.bot.handle(msg('/invite') as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/start=ref_555[\s\S]*Засчитано друзей: <b>2<\/b>[\s\S]*Получено серверов: <b>\+1<\/b>/)
    expect((await admin('overview')).data.stats.referrals).toBe(2)
    const row = (await admin('installs?q=player')).data.rows.find((r: any) => r.tg_id === 555)
    expect(row).toMatchObject({ tg_referrals: 2, tg_ref_servers: 1, max_servers: base + 1 })
  })

  it('admin panel in the bot: only for admins; user card, slots, ban, refund, broadcast', async () => {
    const boss = { id: 999, username: 'boss', language_code: 'ru' }
    const lastTo = (chat: number) => [...calls].reverse().find((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.params.chat_id === chat)!.params
    const buttons = (p: any) => (p.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data as string)

    // a normal user gets the usual menu, and admin buttons do nothing for them
    await cloud.bot.handle(msg('/admin') as any)
    expect(lastTo(555).text).not.toMatch(/Админ-панель/)
    const n = calls.length
    await cloud.bot.handle(cb('adm:slots:555:5') as any)
    expect(calls.slice(n).filter((c) => c.method !== 'answerCallbackQuery' && c.method !== 'getUpdates')).toEqual([])

    await cloud.bot.handle(msg('/admin', boss) as any)
    expect(lastTo(999).text).toMatch(/Админ-панель BlockPilot/)
    expect(buttons(lastTo(999))).toEqual(expect.arrayContaining(['adm:stats', 'adm:users:0', 'adm:pays', 'adm:audit']))
    await cloud.bot.handle(cb('adm:stats', boss) as any)
    expect(lastCall('editMessageText')!.params.text).toMatch(/Статистика[\s\S]*Установок/)

    await cloud.bot.handle(msg('/user @PLAYER', boss) as any)
    expect(lastTo(999).text).toMatch(/@player[\s\S]*ID <code>555<\/code>/)
    const slotsBefore = cloud.svc.db.tgUser(555)!.extra_servers
    await cloud.bot.handle(cb('adm:slots:555:5', boss) as any)
    expect(cloud.svc.db.tgUser(555)!.extra_servers).toBe(slotsBefore + 5)
    await cloud.bot.handle(msg('/slots 555 1', boss) as any)
    expect(cloud.svc.db.tgUser(555)!.extra_servers).toBe(1)

    await cloud.bot.handle(cb('adm:ban:555', boss) as any)
    expect(cloud.svc.db.tgUser(555)!.banned).toBe(0) // asks first
    await cloud.bot.handle(cb('adm:banok:555', boss) as any)
    expect((await client.sync(1)).banned).toBe(true)
    await cloud.bot.handle(msg('/unban player', boss) as any)
    expect((await client.sync(1)).banned).toBe(false)

    // refund from the bot, with confirmation
    const from = { id: 555, username: 'player', language_code: 'ru' }
    await cloud.bot.handle({ update_id: 8, message: { message_id: 4, from, chat: { id: 555, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 50, invoice_payload: `s1:555:x`, telegram_payment_charge_id: 'charge-2' } } } as any)
    await cloud.bot.handle(cb('adm:pays:555', boss) as any)
    const rf = buttons(lastTo(999)).find((d: string) => d.startsWith('adm:rf:'))!
    await cloud.bot.handle(cb(rf, boss) as any)
    expect(lastTo(999).text).toMatch(/Вернуть <b>50 ⭐<\/b>/)
    await cloud.bot.handle(cb(rf.replace('adm:rf:', 'adm:rfok:'), boss) as any)
    expect(lastCall('refundStarPayment')!.params).toEqual({ user_id: 555, telegram_payment_charge_id: 'charge-2' })
    expect(cloud.svc.db.tgUser(555)!.extra_servers).toBe(1)

    // broadcast: preview, then send to everyone who is not banned
    await cloud.bot.handle(msg('/broadcast Вышло обновление\n<b>1.3</b>', boss) as any)
    expect(lastTo(999).text).toMatch(/&lt;b&gt;1\.3/)
    await cloud.bot.handle(cb('adm:bc:go', boss) as any)
    const t0 = Date.now()
    while (!/Рассылка завершена/.test(lastTo(999).text) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50))
    expect(lastTo(999).text).toMatch(/Рассылка завершена: доставлено \d+/)
    expect(calls.some((c) => c.method === 'sendMessage' && c.params.chat_id === 1002 && c.params.text === 'Вышло обновление\n<b>1.3</b>' && !c.params.parse_mode)).toBe(true)
    expect(cloud.svc.listAudit(50).map((a: any) => a.actor)).toContain('tg-admin:999')
  })

  it('donations: voluntary amounts, rank, gift slots by total, opt-in supporters wall, refund recalculates', async () => {
    const from = { id: 555, username: 'player', language_code: 'ru' }
    const before = (await client.sync(1)).maxServers!
    await cloud.bot.handle(msg('/donate') as any)
    const menu = lastCall('sendMessage')!.params
    expect(menu.text).toMatch(/Поддержать BlockPilot[\s\S]*бесплатная/)
    expect(menu.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual(['don:50', 'don:100', 'don:250', 'don:500', 'don:1000', 'menu:thanks'])

    await cloud.bot.handle(cb('don:77') as any) // not an offered amount
    const nInv = calls.filter((c) => c.method === 'sendInvoice').length
    await cloud.bot.handle(cb('don:100') as any)
    expect(calls.filter((c) => c.method === 'sendInvoice').length).toBe(nInv + 1)
    const inv = lastCall('sendInvoice')!.params
    expect(inv).toMatchObject({ currency: 'XTR', prices: [{ amount: 100 }] })
    expect(inv.payload).toMatch(/^donate:555:100:/)
    await cloud.bot.handle({ update_id: 20, pre_checkout_query: { id: 'pd1', from, currency: 'XTR', total_amount: 50, invoice_payload: inv.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: false })
    await cloud.bot.handle({ update_id: 21, pre_checkout_query: { id: 'pd2', from, currency: 'XTR', total_amount: 100, invoice_payload: inv.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: true })

    const paid = { update_id: 22, message: { message_id: 5, from, chat: { id: 555, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 100, invoice_payload: inv.payload, telegram_payment_charge_id: 'don-1' } } }
    await cloud.bot.handle(paid as any)
    await cloud.bot.handle(paid as any) // duplicate delivery
    const thanks = [...calls].reverse().find((c) => c.method === 'sendMessage' && c.params.chat_id === 555)!.params
    expect(thanks.text).toMatch(/Спасибо за поддержку[\s\S]*Друг проекта[\s\S]*В подарок: \+1/)
    expect(cloud.svc.donatedStars(555)).toBe(100)
    expect((await client.sync(1)).maxServers).toBe(before + 1)
    expect(calls.some((c) => c.method === 'sendMessage' && c.params.chat_id === 999 && /Донат 100/.test(c.params.text))).toBe(true)

    // the wall is opt-in: anonymous until the donor presses the button
    await cloud.bot.handle(msg('/thanks') as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/ещё 1 анонимных/)
    await cloud.bot.handle(cb('wall:on') as any)
    expect(lastCall('sendMessage')!.params.text).toMatch(/1\. 🌱 @player — 100 ⭐/)
    await cloud.bot.handle(cb('wall:on', { id: 4242, username: 'nobody', language_code: 'ru' }) as any) // non-donors cannot appear
    expect(cloud.svc.db.tgUser(4242)!.show_on_wall).toBe(0)

    // refund takes the rank and the gift slot back
    await cloud.bot.refund('don-1', 'test')
    expect(cloud.svc.donatedStars(555)).toBe(0)
    expect((await client.sync(1)).maxServers).toBe(before)
  })

  it('player rollback: a 200-star monthly subscription in the signed token; renewal, cancel, refund', async () => {
    const from = { id: 555, username: 'player', language_code: 'ru' }
    const toUser = () => [...calls].reverse().find((c) => c.method === 'sendMessage' && c.params.chat_id === 555)!.params
    const before = await client.sync(1)
    expect(before.rollbackUntil).toBeUndefined()
    const baseLimit = before.maxServers!
    await cloud.bot.handle(msg('/rollback') as any)
    const link = lastCall('createInvoiceLink')!.params
    expect(link).toMatchObject({ currency: 'XTR', prices: [{ amount: 200 }], subscription_period: 2592000 })
    expect(link.payload).toMatch(/^rollback:555:/)
    const offer = lastCall('sendMessage')!.params
    expect(offer.text).toMatch(/BlockPilot\+<\/b> — 200 ⭐ в месяц[\s\S]*Откат игрока[\s\S]*Откат участка[\s\S]*Где пропали вещи[\s\S]*Чат-мост[\s\S]*\+2<\/b> к лимиту[\s\S]*бесплатно/)
    expect(offer.reply_markup.inline_keyboard[0][0]).toMatchObject({ text: 'Оформить за 200 ⭐', url: 'https://t.me/$invoice-test' })

    await cloud.bot.handle({ update_id: 30, pre_checkout_query: { id: 'pr1', from, currency: 'XTR', total_amount: 50, invoice_payload: link.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: false })
    await cloud.bot.handle({ update_id: 31, pre_checkout_query: { id: 'pr2', from: { ...from, id: 777 }, currency: 'XTR', total_amount: 200, invoice_payload: link.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: false }) // someone else's invoice
    await cloud.bot.handle({ update_id: 32, pre_checkout_query: { id: 'pr3', from, currency: 'XTR', total_amount: 200, invoice_payload: link.payload } } as any)
    expect(lastCall('answerPreCheckoutQuery')!.params).toMatchObject({ ok: true })

    const sec = Math.floor(Date.now() / 1000)
    const pay = (charge: string, exp: number, first: boolean, update_id: number) => ({
      update_id,
      message: { message_id: 9, from, chat: { id: 555, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 200, invoice_payload: link.payload, telegram_payment_charge_id: charge, subscription_expiration_date: exp, is_recurring: true, is_first_recurring: first } }
    })
    await cloud.bot.handle(pay('sub-1', sec + 2592000, true, 33) as any)
    await cloud.bot.handle(pay('sub-1', sec + 2592000, true, 33) as any) // duplicate delivery
    expect(toUser().text).toMatch(/BlockPilot\+ оформлена[\s\S]*по подписке 2/)
    const subbed = await client.sync(1)
    expect(subbed.rollbackUntil).toBe((sec + 2592000) * 1000)
    expect(subbed.maxServers).toBe(baseLimit + 2) // +2 server slots while subscribed

    // a tampered token cannot add a subscription
    const file = join(tmp, 'identity.json')
    const original = readFileSync(file, 'utf8')
    const id = JSON.parse(original)
    const [body, sig] = id.token.split('.')
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString())
    payload.rollbackUntil = Date.now() + 365 * 86400_000
    id.token = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`
    writeFileSync(file, JSON.stringify(id))
    expect(makeClient(file).status().rollbackUntil).toBeUndefined()
    writeFileSync(file, original)

    // Telegram renews it a month later
    await cloud.bot.handle(pay('sub-2', sec + 2 * 2592000, false, 34) as any)
    expect(toUser().text).toMatch(/продлена/)
    expect((await client.sync(1)).rollbackUntil).toBe((sec + 2 * 2592000) * 1000)

    // cancel and resume auto-renewal from the bot
    await cloud.bot.handle(cb('sub:cancel') as any)
    expect(lastCall('editUserStarSubscription')!.params).toMatchObject({ user_id: 555, telegram_payment_charge_id: 'sub-2', is_canceled: true })
    expect(toUser().text).toMatch(/Автопродление выключено/)
    await cloud.bot.handle(msg('/status') as any)
    expect(toUser().text).toMatch(/BlockPilot\+: оплачен до .*автопродление выключено/)
    await cloud.bot.handle(cb('sub:resume') as any)
    expect(lastCall('editUserStarSubscription')!.params).toMatchObject({ is_canceled: false })

    // refunds take the paid periods back
    await cloud.bot.refund('sub-2', 'test')
    expect((await client.sync(1)).rollbackUntil).toBe((sec + 2592000) * 1000)
    await cloud.bot.refund('sub-1', 'test')
    const after = await client.sync(1)
    expect(after.rollbackUntil).toBeUndefined()
    expect(after.maxServers).toBe(baseLimit) // the slots go away with the subscription
  })

  it('admins can gift BlockPilot+ (web panel and bot), extend it and take gifts back without touching paid periods', async () => {
    const before = await client.sync(1)
    expect(before.rollbackUntil).toBeUndefined()
    const base = before.maxServers!
    // web panel
    const r = await admin('tg/555/plus', { days: 30 })
    expect(r.status).toBe(200)
    const st = await client.sync(1)
    expect(st.rollbackUntil).toBeGreaterThan(Date.now() + 29 * 86400_000)
    expect(st.maxServers).toBe(base + 2)
    expect(calls.some((c) => c.method === 'sendMessage' && c.params.chat_id === 555 && /подарили <b>BlockPilot\+/.test(c.params.text))).toBe(true)
    // the user sees it as a gift, with no cancel button (there is no Telegram subscription to cancel)
    await cloud.bot.handle(msg('/rollback') as any)
    const m = [...calls].reverse().find((c) => c.method === 'sendMessage' && c.params.chat_id === 555)!.params
    expect(m.text).toMatch(/подарен до/)
    expect(m.reply_markup).toBeUndefined()
    // bot admin: /plus extends it
    const adm = { id: 999, username: 'boss', language_code: 'ru' }
    await cloud.bot.handle(msg('/plus @player 10', adm) as any)
    const st2 = await client.sync(1)
    expect(st2.rollbackUntil! - st.rollbackUntil!).toBeGreaterThan(9.9 * 86400_000)
    // a real payment on top, then the gifts are taken back: the paid period stays
    const sec = Math.floor(Date.now() / 1000)
    const paid = { update_id: 77, message: { message_id: 9, from: { id: 555, username: 'player', language_code: 'ru' }, chat: { id: 555, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: 200, invoice_payload: 'rollback:555:x', telegram_payment_charge_id: 'sub-paid', subscription_expiration_date: sec + 5 * 86400, is_recurring: true, is_first_recurring: true } } }
    await cloud.bot.handle(paid as any)
    await cloud.bot.handle(cb('adm:plus:555:0', adm) as any)
    const st3 = await client.sync(1)
    expect(st3.rollbackUntil).toBe((sec + 5 * 86400) * 1000)
    expect(cloud.svc.listAudit(20).map((a: any) => a.action)).toEqual(expect.arrayContaining(['grant-plus', 'revoke-plus']))
    // bad input is refused
    expect((await admin('tg/555/plus', { days: 99999 })).status).toBeGreaterThanOrEqual(400)
    await cloud.bot.refund('sub-paid', 'test')
    expect((await client.sync(1)).rollbackUntil).toBeUndefined()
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
