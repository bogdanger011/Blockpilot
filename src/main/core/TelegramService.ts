// Telegram notifications through the user's own bot: crashes, start/stop, players joining, backups —
// and remote control (/status, /run, /stop, /restart) from the one chat linked to this computer.
// Notifications go to the linked chat (it may be a group); commands and buttons are obeyed only from the
// Telegram users in `admins` — whoever opened the link — never from everyone who happens to be in that chat.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { TelegramEvents, TelegramStatus } from '@shared/types'
import { env } from './env'
import { t } from '@shared/i18n'

export interface TelegramProtect {
  available(): boolean
  encrypt(s: string): string
  decrypt(s: string): string
}

/** What the service needs from the app (kept small so it is testable without Electron). */
export interface TelegramHost {
  servers(): { id: string; name: string; status: string; players: number; maxPlayers: number }[]
  start(id: string): Promise<void>
  stop(id: string): Promise<void>
  restart(id: string): Promise<void>
  /** Shows a Telegram message in the chat of every running server; returns how many got it. */
  chatToGame?(from: string, text: string): Promise<number>
  /** The chat bridge is paid (BlockPilot+): checked on every message. */
  bridgeAllowed?(): boolean
  /** Calls off a pending hardcore world wipe (the cancel button under the warning); false if none was pending. */
  cancelWipe?(id: string): Promise<boolean>
  /** The journal: commands run from Telegram and refused attempts. */
  audit?(e: { action: string; serverId?: string; ok: boolean; error?: string; detail?: string; category?: 'security' }): void
}

interface Stored {
  token?: string
  tokenProtected?: boolean
  botUsername?: string
  chatId?: number
  chatTitle?: string
  /** Telegram user ids allowed to run commands (the one who linked the chat). */
  admins?: number[]
  events: TelegramEvents
  bridge?: boolean
}

export const DEFAULT_TG_EVENTS: TelegramEvents = { crash: true, startStop: true, players: true, backups: false }

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

export class TelegramService {
  private data: Stored = { events: { ...DEFAULT_TG_EVENTS } }
  private linkCode = ''
  private offset = 0
  private polling = false
  private stopped = false
  private error: string | undefined
  private abort: AbortController | null = null

  constructor(
    private readonly file: string,
    private readonly host: TelegramHost,
    private readonly protect?: TelegramProtect,
    private readonly api = 'https://api.telegram.org'
  ) {}

  async load(): Promise<void> {
    if (!existsSync(this.file)) return
    try {
      this.data = { events: { ...DEFAULT_TG_EVENTS }, ...JSON.parse(await readFile(this.file, 'utf8')) }
    } catch {
      /* corrupted: start over */
    }
    // linked by an older version (no admins kept): in a private chat the chat id is the user id; a group
    // keeps its notifications, but nobody there can run commands until the chat is linked again
    if (this.data.chatId !== undefined && !Array.isArray(this.data.admins)) this.data.admins = this.data.chatId > 0 ? [this.data.chatId] : []
    if (this.token()) this.startPolling()
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    await writeFile(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.file)
  }

  private token(): string | undefined {
    if (!this.data.token) return undefined
    try {
      return this.data.tokenProtected && this.protect ? this.protect.decrypt(this.data.token) : this.data.token
    } catch {
      return undefined
    }
  }

  status(): TelegramStatus {
    return {
      configured: !!this.data.token,
      botUsername: this.data.botUsername,
      linked: this.data.chatId !== undefined,
      chatTitle: this.data.chatTitle,
      events: this.data.events,
      bridge: !!this.data.bridge,
      polling: this.polling,
      error: this.error
    }
  }

  private async call<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal, token = this.token()): Promise<T> {
    if (!token) throw new Error(t("Бот не настроен"))
    const res = await env.fetch(`${this.api}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string }
    if (!json.ok) throw new Error(json.description || `Telegram HTTP ${res.status}`)
    return json.result as T
  }

  /** Checks the token with getMe and stores it (encrypted where the OS allows). */
  async setToken(raw: string): Promise<TelegramStatus> {
    const token = raw.trim()
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error(t("Это не похоже на токен бота. Его выдаёт @BotFather, вида 123456789:AA…"))
    const me = await this.call<{ username: string }>('getMe', {}, undefined, token)
    const protectedOk = !!this.protect?.available()
    this.data = { ...this.data, token: protectedOk ? this.protect!.encrypt(token) : token, tokenProtected: protectedOk, botUsername: me.username, chatId: undefined, chatTitle: undefined, admins: undefined }
    this.error = undefined
    await this.save()
    this.startPolling()
    return this.status()
  }

  async clear(): Promise<TelegramStatus> {
    this.stopPolling()
    this.data = { events: this.data.events }
    await this.save()
    return this.status()
  }

  /** Deep link that links the chat: the user presses Start in Telegram. */
  linkUrl(): string {
    if (!this.data.botUsername) throw new Error(t("Сначала вставьте токен бота"))
    this.linkCode = randomBytes(6).toString('hex')
    return `https://t.me/${this.data.botUsername}?start=${this.linkCode}`
  }

  async setEvents(patch: Partial<TelegramEvents>): Promise<TelegramStatus> {
    this.data.events = { ...this.data.events, ...patch }
    await this.save()
    return this.status()
  }

  async setBridge(on: boolean): Promise<TelegramStatus> {
    this.data.bridge = on
    await this.save()
    return this.status()
  }

  private bridgeOn(): boolean {
    return !!this.data.bridge && this.data.chatId !== undefined && (this.host.bridgeAllowed?.() ?? false)
  }

  private outbox: string[] = []
  private flushTimer: NodeJS.Timeout | null = null

  /**
   * A chat line from a game server. Lines are gathered for a moment and sent as one message, so a busy chat
   * stays within Telegram's limits for groups (about 20 messages a minute).
   */
  bridgeOut(server: string | undefined, player: string, message: string): void {
    if (!this.bridgeOn()) return
    const line = `💬 ${server ? `<i>${esc(server)}</i> · ` : ''}<b>${esc(player)}</b>: ${esc(message.slice(0, 500))}`
    this.outbox.push(line)
    if (this.outbox.length > 50) this.outbox.splice(0, this.outbox.length - 50) // a flood is trimmed, not queued forever
    if (!this.flushTimer) this.flushTimer = setTimeout(() => void this.flushBridge(), 3000)
  }

  private async flushBridge(): Promise<void> {
    this.flushTimer = null
    if (!this.outbox.length || this.data.chatId === undefined) return
    const lines = this.outbox.splice(0)
    let text = ''
    for (const l of lines) {
      if (text.length + l.length + 1 > 3900) break
      text += (text ? '\n' : '') + l
    }
    try {
      await this.call('sendMessage', { chat_id: this.data.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: true })
    } catch (e) {
      this.error = (e as Error).message
    }
  }

  /** An important message sent whatever the notification switches say (e.g. a world about to be wiped), with buttons. */
  async alert(text: string, keyboard?: { text: string; callback_data: string }[][]): Promise<void> {
    if (this.data.chatId === undefined) return
    try {
      await this.reply(this.data.chatId, text, keyboard)
    } catch (e) {
      this.error = (e as Error).message
    }
  }

  async notify(text: string, kind: keyof TelegramEvents): Promise<void> {
    if (this.data.chatId === undefined || !this.data.events[kind]) return
    try {
      await this.call('sendMessage', { chat_id: this.data.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true })
    } catch (e) {
      this.error = (e as Error).message
    }
  }

  async test(): Promise<void> {
    if (this.data.chatId === undefined) throw new Error(t("Чат ещё не привязан"))
    await this.call('sendMessage', { chat_id: this.data.chatId, text: t("✅ BlockPilot на связи. Команды: /status, /run, /stop, /restart") })
  }

  // ------------------------------------------------------------ polling & commands

  private startPolling(): void {
    if (this.polling) return
    this.stopped = false
    this.polling = true
    void this.loop()
  }

  stopPolling(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    this.stopped = true
    this.abort?.abort()
    this.polling = false
  }

  private async loop(): Promise<void> {
    while (!this.stopped && this.token()) {
      try {
        this.abort = new AbortController()
        const updates = await this.call<{ update_id: number; message?: TgMessage; callback_query?: TgCallback }[]>(
          'getUpdates',
          { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
          this.abort.signal
        )
        this.error = undefined
        for (const u of updates) {
          this.offset = u.update_id + 1
          try {
            if (u.message) await this.onMessage(u.message)
            if (u.callback_query) await this.onCallback(u.callback_query)
          } catch (e) {
            this.error = (e as Error).message
          }
        }
      } catch (e) {
        if (this.stopped) break
        this.error = (e as Error).message
        await new Promise((r) => setTimeout(r, 10_000))
      }
    }
    this.polling = false
  }

  private async reply(chatId: number, text: string, keyboard?: { text: string; callback_data: string }[][]): Promise<void> {
    await this.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', reply_markup: keyboard ? { inline_keyboard: keyboard } : undefined })
  }

  /** A command or button press counts only from an admin, in the linked chat. */
  private allowed(chatId: number | undefined, from: { id?: unknown } | undefined): boolean {
    const uid = from?.id
    return chatId !== undefined && chatId === this.data.chatId && typeof uid === 'number' && Number.isSafeInteger(uid) && !!this.data.admins?.includes(uid)
  }

  private async onMessage(m: TgMessage): Promise<void> {
    if (typeof m?.chat?.id !== 'number') return
    const text = (typeof m.text === 'string' ? m.text : '').trim().slice(0, 500)
    const chatId = m.chat.id
    const start = /^\/start(?:@\w+)?\s+([a-f0-9]{12})$/.exec(text)
    if (start) {
      const uid = m.from?.id
      if (this.linkCode && start[1] === this.linkCode && typeof uid === 'number' && !m.from?.is_bot) {
        this.linkCode = ''
        this.data.chatId = chatId
        this.data.chatTitle = m.chat.title ?? m.chat.username ?? m.chat.first_name ?? String(chatId)
        this.data.admins = [uid]
        await this.save()
        await this.reply(chatId, t("✅ Чат привязан к BlockPilot. Сюда будут приходить уведомления.\n\n/status — серверы\n/run, /stop, /restart — управление"))
      } else await this.reply(chatId, t("Ссылка устарела. Откройте её заново из настроек BlockPilot."))
      return
    }
    if (chatId !== this.data.chatId) {
      if (text.startsWith('/')) await this.reply(chatId, t("Этот бот управляет серверами другого человека."))
      return
    }
    // the chat bridge: plain messages from anyone in the linked chat go into the game
    if (text && !text.startsWith('/') && !m.from?.is_bot && this.bridgeOn() && this.host.chatToGame) {
      const name = (m.from?.username ? `@${m.from.username}` : m.from?.first_name || 'Telegram').slice(0, 32)
      await this.host.chatToGame(name, text)
      return
    }
    if (!this.allowed(chatId, m.from)) {
      // the linked chat can be a group: its other members see notifications but cannot control servers
      if (text.startsWith('/')) {
        this.host.audit?.({ action: 'telegram.denied', category: 'security', ok: false, error: 'not the owner of the linked chat', detail: `command=${text.split(/\s+/)[0].slice(0, 30)} from=${m.from?.id ?? '?'}` })
        await this.reply(chatId, t("Управлять серверами может только тот, кто привязал этот чат в BlockPilot."))
      }
      return
    }
    const [cmdRaw, ...rest] = text.split(/\s+/)
    const cmd = cmdRaw.replace(/@\w+$/, '').toLowerCase()
    const arg = rest.join(' ')
    if (cmd === '/status' || cmd === '/start' || cmd === '/servers') return this.sendStatus(chatId)
    if (cmd === '/run' || cmd === '/stop' || cmd === '/restart') {
      const s = this.find(arg)
      if (!s) return this.sendStatus(chatId, t("Какой сервер? Напишите номер или имя: {0} 1", cmd))
      return this.act(chatId, cmd.slice(1) as 'run' | 'stop' | 'restart', s.id)
    }
    if (text.startsWith('/')) await this.reply(chatId, t("Команды: /status, /run &lt;номер&gt;, /stop &lt;номер&gt;, /restart &lt;номер&gt;"))
  }

  private async onCallback(q: TgCallback): Promise<void> {
    const chatId = q?.message?.chat?.id
    const ok = this.allowed(chatId, q?.from)
    if (typeof q?.id === 'string')
      await this.call('answerCallbackQuery', ok ? { callback_query_id: q.id } : { callback_query_id: q.id, text: t("Нет прав: управлять может только тот, кто привязал чат"), show_alert: true }).catch(() => undefined)
    if (!ok && typeof q?.data === 'string' && /^(run|stop|restart|hcwipe):/.test(q.data))
      this.host.audit?.({ action: 'telegram.denied', category: 'security', ok: false, error: 'button pressed by someone else', detail: `button=${q.data.split(':')[0]} from=${typeof q?.from?.id === 'number' ? q.from.id : '?'}` })
    if (!ok || chatId === undefined) return
    const m = /^(run|stop|restart):([\w-]{1,36})$/.exec(typeof q.data === 'string' ? q.data : '')
    const wipe = /^hcwipe:([\w-]{1,36})$/.exec(typeof q.data === 'string' ? q.data : '')
    if (m) await this.act(chatId, m[1] as 'run' | 'stop' | 'restart', m[2])
    else if (wipe && this.host.cancelWipe) {
      const done = await this.host.cancelWipe(wipe[1])
      this.host.audit?.({ action: 'telegram.hardcore-cancel', serverId: wipe[1], ok: done })
      await this.reply(chatId, done ? t("✋ Удаление мира отменено") : t("Удалять уже нечего: отсчёт закончился или был отменён"))
    } else if (q.data === 'status') await this.sendStatus(chatId)
  }

  private find(arg: string): { id: string; name: string } | undefined {
    const list = this.host.servers()
    if (!arg) return list.length === 1 ? list[0] : undefined
    const n = Number(arg)
    if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1]
    const a = arg.toLowerCase()
    return list.find((s) => s.name.toLowerCase() === a) ?? list.find((s) => s.name.toLowerCase().includes(a))
  }

  private async act(chatId: number, action: 'run' | 'stop' | 'restart', id: string): Promise<void> {
    const s = this.host.servers().find((x) => x.id === id) ?? (id.length >= 8 ? this.host.servers().find((x) => x.id.startsWith(id)) : undefined)
    if (!s) return this.reply(chatId, t("Сервер не найден"))
    try {
      if (action === 'run') await this.host.start(s.id)
      else if (action === 'stop') await this.host.stop(s.id)
      else await this.host.restart(s.id)
      this.host.audit?.({ action: `telegram.${action}`, serverId: s.id, ok: true })
      await this.reply(chatId, action === 'run' ? t("▶️ {0}: запускается", esc(s.name)) : action === 'stop' ? t("⏹ {0}: останавливается", esc(s.name)) : t("🔄 {0}: перезапуск", esc(s.name)))
    } catch (e) {
      this.host.audit?.({ action: `telegram.${action}`, serverId: s.id, ok: false, error: (e as Error).message })
      await this.reply(chatId, t("⚠️ {0}: {1}", esc(s.name), esc((e as Error).message.replace(/^\[[A-Z_]+\]\s*/, ''))))
    }
  }

  private async sendStatus(chatId: number, prefix?: string): Promise<void> {
    const list = this.host.servers()
    if (!list.length) return this.reply(chatId, t("Серверов пока нет"))
    const icon: Record<string, string> = { online: '🟢', starting: '🟡', stopping: '🟡', offline: '⚪️', crashed: '🔴' }
    const lines = list.map((s, i) => `${i + 1}. ${icon[s.status] ?? '⚪️'} <b>${esc(s.name)}</b>${s.status === 'online' ? ` — ${s.players}/${s.maxPlayers}` : ''}`)
    const keyboard = list.slice(0, 8).map((s) =>
      s.status === 'online' || s.status === 'starting'
        ? [
            { text: `⏹ ${s.name}`.slice(0, 32), callback_data: `stop:${s.id.slice(0, 36)}` },
            { text: '🔄', callback_data: `restart:${s.id.slice(0, 36)}` }
          ]
        : [{ text: `▶️ ${s.name}`.slice(0, 32), callback_data: `run:${s.id.slice(0, 36)}` }]
    )
    await this.reply(chatId, `${prefix ? `${prefix}\n\n` : ''}${lines.join('\n')}`, [...keyboard, [{ text: t("Обновить"), callback_data: 'status' }]])
  }
}

interface TgMessage {
  text?: string
  /** Missing for messages sent on behalf of a channel. */
  from?: { id: number; is_bot?: boolean; username?: string; first_name?: string }
  chat: { id: number; type?: string; title?: string; username?: string; first_name?: string }
}

interface TgCallback {
  id: string
  data?: string
  message?: TgMessage
  from?: { id: number }
}

export { esc as escapeHtml }
