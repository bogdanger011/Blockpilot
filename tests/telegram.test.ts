import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TelegramService } from '../src/main/core/TelegramService'
import { configureEnv } from '../src/main/core/env'

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0'
// fake Telegram Bot API: queues updates, records sent messages
const sent: { chat_id: number; text: string; disable_notification?: boolean; reply_markup?: { inline_keyboard: { callback_data: string }[][] } }[] = []
let queue: object[] = []
let server: Server
let base = ''
beforeAll(async () => {
  configureEnv({ fetch: (u, i) => fetch(u as string, i) })
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', async () => {
      const m = /\/bot([^/]+)\/(\w+)/.exec(req.url ?? '')!
      const json = body ? JSON.parse(body) : {}
      res.setHeader('Content-Type', 'application/json')
      if (m[1] !== TOKEN) return res.end(JSON.stringify({ ok: false, description: 'Unauthorized' }))
      if (m[2] === 'getMe') return res.end(JSON.stringify({ ok: true, result: { username: 'MyServersBot' } }))
      if (m[2] === 'sendMessage') sent.push(json)
      if (m[2] === 'getUpdates') {
        if (!queue.length) await new Promise((r) => setTimeout(r, 150))
        // a long poll aborted meanwhile (a service that was stopped) must not swallow the next updates
        if (res.destroyed || req.socket.destroyed) return
        const out = queue
        queue = []
        return res.end(JSON.stringify({ ok: true, result: out }))
      }
      res.end(JSON.stringify({ ok: true, result: true }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(() => server.close())

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 30))
  return f()
}

describe('Telegram notifications', () => {
  const calls: string[] = []
  const servers = [{ id: 'aaaa-1', name: 'Survival', status: 'offline', players: 0, maxPlayers: 20 }]
  const host = {
    servers: () => servers,
    start: async (id: string) => void calls.push(`start:${id}`),
    stop: async (id: string) => void calls.push(`stop:${id}`),
    restart: async (id: string) => void calls.push(`restart:${id}`)
  }
  const file = join(mkdtempSync(join(tmpdir(), 'tg-')), 'telegram.json')
  const protect = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('base64'), decrypt: (s: string) => Buffer.from(s, 'base64').toString() }
  let tg: TelegramService
  let upd = 1
  // a private chat: the sender is the chat itself
  const msg = (chat: number, text: string, from: number | null = chat) =>
    queue.push({ update_id: upd++, message: { text, chat: { id: chat, first_name: 'Bogdan' }, ...(from === null ? {} : { from: { id: from } }) } })

  it('rejects a malformed or wrong token', async () => {
    tg = new TelegramService(file, host, protect, base)
    await expect(tg.setToken('hello')).rejects.toThrow(/токен/)
    await expect(tg.setToken('123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).rejects.toThrow(/Unauthorized/)
  })
  it('stores the token encrypted and links a chat by the deep link code', async () => {
    const st = await tg.setToken(TOKEN)
    expect(st).toMatchObject({ configured: true, botUsername: 'MyServersBot', linked: false })
    expect(readFileSync(file, 'utf8')).not.toContain(TOKEN)
    const url = tg.linkUrl()
    expect(url).toMatch(/^https:\/\/t\.me\/MyServersBot\?start=[a-f0-9]{12}$/)
    msg(777, `/start ${url.split('=')[1]}`)
    expect(await until(() => tg.status().linked)).toBe(true)
    expect(tg.status().chatTitle).toBe('Bogdan')
    // the bot confirms in the chat a moment later: wait for it, or it leaks into the next test on slow machines
    expect(await until(() => sent.some((s) => s.chat_id === 777))).toBe(true)
  })
  it('ignores other chats and a reused link', async () => {
    sent.length = 0
    msg(999, '/status')
    msg(999, '/start abcdefabcdef')
    await until(() => sent.filter((s) => s.chat_id === 999).length >= 2)
    // the stranger gets only "not linked" answers: no server list, and nothing else goes anywhere
    expect(sent.filter((s) => s.chat_id === 999).every((s) => !/Survival/.test(s.text))).toBe(true)
    expect(sent.filter((s) => s.chat_id !== 999)).toEqual([])
    expect(tg.status().chatTitle).toBe('Bogdan')
  })
  it('answers /status with buttons and runs commands from the linked chat', async () => {
    sent.length = 0
    msg(777, '/status')
    // only the linked chat's answers: a late reply to another chat from the previous test must not count
    const mine = () => sent.filter((s) => s.chat_id === 777)
    await until(() => mine().length >= 1)
    expect(mine()[0].text).toContain('Survival')
    expect(mine()[0].reply_markup!.inline_keyboard[0][0].callback_data).toBe('run:aaaa-1')
    msg(777, '/run 1')
    await until(() => calls.length >= 1)
    expect(calls).toEqual(['start:aaaa-1'])
    queue.push({ update_id: upd++, callback_query: { id: 'q1', data: 'stop:aaaa-1', from: { id: 777 }, message: { chat: { id: 777 } } } })
    await until(() => calls.length >= 2)
    expect(calls[1]).toBe('stop:aaaa-1')
  })
  it('refuses a button press from someone else, and from nobody', async () => {
    const before = calls.length
    queue.push({ update_id: upd++, callback_query: { id: 'q2', data: 'run:aaaa-1', from: { id: 555 }, message: { chat: { id: 777 } } } })
    queue.push({ update_id: upd++, callback_query: { id: 'q3', data: 'run:aaaa-1', message: { chat: { id: 777 } } } })
    queue.push({ update_id: upd++, callback_query: { id: 'q4', data: 'run:aaaa-1', from: { id: '777' }, message: { chat: { id: 777 } } } })
    // the owner, but the button is in another chat
    queue.push({ update_id: upd++, callback_query: { id: 'q5', data: 'run:aaaa-1', from: { id: 777 }, message: { chat: { id: 31337 } } } })
    msg(777, '/run 1', null) // a message without a sender (sent on behalf of a channel)
    msg(777, '/status') // the owner still works, and marks the end of the batch
    await until(() => sent.some((x) => x.chat_id === 777 && /Survival/.test(x.text)))
    await new Promise((r) => setTimeout(r, 100))
    expect(calls.length).toBe(before)
  })
  it('sends notifications only for enabled events', async () => {
    sent.length = 0
    // only notification texts: a late reply to a command from the previous test must not count
    const notes = () => sent.map((s) => s.text).filter((t) => t === 'crash!' || t === 'backup done')
    await tg.notify('crash!', 'crash')
    await tg.notify('backup done', 'backups') // off by default
    expect(notes()).toEqual(['crash!'])
    await tg.setEvents({ backups: true })
    await tg.notify('backup done', 'backups')
    expect(notes()).toEqual(['crash!', 'backup done'])
    tg.stopPolling()
  })
})

describe('Telegram in a group chat', () => {
  const calls: string[] = []
  const host = {
    servers: () => [{ id: '0f0e0d0c-1111-2222-3333-444455556666', name: 'Group SMP', status: 'offline', players: 0, maxPlayers: 20 }],
    start: async (id: string) => void calls.push(`start:${id}`),
    stop: async (id: string) => void calls.push(`stop:${id}`),
    restart: async (id: string) => void calls.push(`restart:${id}`)
  }
  const GROUP = -100123
  const OWNER = 4242
  const MEMBER = 5151
  let upd = 10_000
  const say = (from: number | undefined, text: string, chat = GROUP) =>
    queue.push({ update_id: upd++, message: { text, chat: { id: chat, type: 'supergroup', title: 'Friends' }, ...(from === undefined ? {} : { from: { id: from } }) } })
  let tg: TelegramService

  it('links the group to the user who opened the link', async () => {
    tg = new TelegramService(join(mkdtempSync(join(tmpdir(), 'tg-g-')), 'telegram.json'), host, undefined, base)
    await tg.setToken(TOKEN)
    const code = tg.linkUrl().split('=')[1]
    say(OWNER, `/start@MyServersBot ${code}`)
    expect(await until(() => tg.status().linked)).toBe(true)
    expect(tg.status().chatTitle).toBe('Friends')
    // the confirmation comes a moment later: it must not count as an answer in the next test
    expect(await until(() => sent.some((x) => x.chat_id === GROUP && /привязан/.test(x.text)))).toBe(true)
  })
  it('other members of the same group cannot run commands or read the server list', async () => {
    sent.length = 0
    say(MEMBER, '/run 1')
    say(MEMBER, '/stop Group SMP')
    say(MEMBER, '/status')
    await until(() => sent.filter((x) => x.chat_id === GROUP).length >= 3)
    expect(calls).toEqual([])
    expect(sent.filter((x) => x.chat_id === GROUP).every((x) => !/Group SMP/.test(x.text) && /только тот/.test(x.text))).toBe(true)
  })
  it('the owner runs commands from the group; buttons pressed by members do nothing', async () => {
    sent.length = 0
    say(OWNER, '/run 1')
    await until(() => calls.length >= 1)
    expect(calls).toEqual(['start:0f0e0d0c-1111-2222-3333-444455556666'])
    queue.push({ update_id: upd++, callback_query: { id: 'g1', data: 'stop:0f0e0d0c-1111-2222-3333-444455556666', from: { id: MEMBER }, message: { chat: { id: GROUP } } } })
    queue.push({ update_id: upd++, callback_query: { id: 'g2', data: 'stop:0f0e0d0c', from: { id: OWNER }, message: { chat: { id: GROUP } } } })
    await until(() => calls.length >= 2)
    expect(calls).toEqual(['start:0f0e0d0c-1111-2222-3333-444455556666', 'stop:0f0e0d0c-1111-2222-3333-444455556666'])
  })
  it('the owner cannot run commands from another chat, nor link it with an old code', async () => {
    sent.length = 0
    say(OWNER, '/run 1', -100999)
    say(OWNER, '/start abcdefabcdef', -100999)
    await until(() => sent.filter((x) => x.chat_id === -100999).length >= 2)
    expect(calls.length).toBe(2)
    expect(tg.status().chatTitle).toBe('Friends')
    tg.stopPolling()
  })
})

describe('Telegram settings from an older version', () => {
  const host = { servers: () => [], start: async () => undefined, stop: async () => undefined, restart: async () => undefined }
  const make = async (chatId: number) => {
    const file = join(mkdtempSync(join(tmpdir(), 'tg-old-')), 'telegram.json')
    writeFileSync(file, JSON.stringify({ botUsername: 'MyServersBot', chatId, chatTitle: 'x', events: {} }))
    const tg = new TelegramService(file, host, undefined, base)
    await tg.load()
    return (tg as unknown as { data: { admins?: number[] } }).data.admins
  }
  it('keeps a private chat working and locks commands in a group until it is linked again', async () => {
    expect(await make(777)).toEqual([777])
    expect(await make(-100555)).toEqual([])
  })
})

describe('Telegram chat bridge (BlockPilot+)', () => {
  const GROUP = -100777
  const OWNER = 3131
  const FRIEND = 3232
  const toGame: string[] = []
  let paid = false
  const host = {
    servers: () => [],
    start: async () => undefined,
    stop: async () => undefined,
    restart: async () => undefined,
    bridgeAllowed: () => paid,
    chatToGame: async (from: string, text: string) => {
      toGame.push(`${from}: ${text}`)
      return 1
    }
  }
  let upd = 20_000
  const say = (from: { id: number; username?: string; first_name?: string; is_bot?: boolean }, text: string) =>
    queue.push({ update_id: upd++, message: { text, chat: { id: GROUP, type: 'supergroup', title: 'Friends' }, from } })
  let tg: TelegramService

  it('carries messages both ways only while switched on and paid', async () => {
    tg = new TelegramService(join(mkdtempSync(join(tmpdir(), 'tg-b-')), 'telegram.json'), host, undefined, base)
    await tg.setToken(TOKEN)
    const code = tg.linkUrl().split('=')[1]
    say({ id: OWNER }, `/start ${code}`)
    expect(await until(() => tg.status().linked)).toBe(true)

    // off: nothing goes anywhere
    say({ id: FRIEND, username: 'vasya' }, 'привет из телеги')
    await new Promise((r) => setTimeout(r, 400))
    expect(toGame).toEqual([])

    // on but not paid: still nothing
    await tg.setBridge(true)
    expect(tg.status().bridge).toBe(true)
    say({ id: FRIEND, username: 'vasya' }, 'ещё раз')
    await new Promise((r) => setTimeout(r, 400))
    expect(toGame).toEqual([])

    paid = true
    say({ id: FRIEND, username: 'vasya' }, 'го на сервер')
    say({ id: FRIEND, first_name: 'Петя' }, 'я тут')
    say({ id: 99, is_bot: true, username: 'otherbot' }, 'spam') // bots are ignored
    say({ id: FRIEND, username: 'vasya' }, '/status') // commands are not chat
    expect(await until(() => toGame.length >= 2)).toBe(true)
    await new Promise((r) => setTimeout(r, 300))
    expect(toGame).toEqual(['@vasya: го на сервер', 'Петя: я тут'])

    // game → Telegram: lines are batched into one silent message, HTML-escaped
    sent.length = 0
    tg.bridgeOut(undefined, 'Steve', 'кто <b>тут</b>?')
    tg.bridgeOut('Skyblock', 'Alex', 'я')
    expect(await until(() => sent.some((m) => m.chat_id === GROUP), 5000)).toBe(true)
    const out = sent.filter((m) => m.chat_id === GROUP)
    expect(out).toHaveLength(1)
    expect(out[0].text).toBe('💬 <b>Steve</b>: кто &lt;b&gt;тут&lt;/b&gt;?\n💬 <i>Skyblock</i> · <b>Alex</b>: я')

    // the subscription ends: the bridge goes quiet even though the switch is on
    paid = false
    sent.length = 0
    tg.bridgeOut(undefined, 'Steve', 'алло')
    await new Promise((r) => setTimeout(r, 3500))
    expect(sent.filter((m) => m.chat_id === GROUP)).toHaveLength(0)
    tg.stopPolling()
  }, 15_000)
})

describe('chat lines for the bridge', () => {
  it('reads signed and unsigned chat lines', async () => {
    const { parseEvent, classifyLine } = await import('../src/main/core/LogParser')
    expect(parseEvent('[12:00:01] [Server thread/INFO]: <Steve> привет')).toEqual({ kind: 'chat', name: 'Steve', message: 'привет' })
    expect(parseEvent('[12:00:01] [Server thread/INFO]: [Not Secure] <Alex> hi')).toEqual({ kind: 'chat', name: 'Alex', message: 'hi' })
    expect(classifyLine('[12:00:01] [Server thread/INFO]: [Not Secure] <Alex> hi', 'info')).toBe('chat')
  })
})
