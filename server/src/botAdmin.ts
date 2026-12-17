// Admin panel inside the Telegram bot. Only for ADMIN_TELEGRAM_IDS; every action is written to the audit log
// as `tg-admin:<id>`, like the web panel. Destructive or mass actions (refund, ban, broadcast) ask for confirmation.
import type { Service } from './service'
import type { PaymentRow, TgUserRow } from './db'
import { esc, type TelegramApi, type TgUser } from './telegram'

type Kb = { text: string; callback_data: string }[][]

const PAGE = 8
const fmtDate = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '—')
const who = (u: { id: number; username: string | null; first_name?: string | null }) =>
  u.username ? `@${esc(u.username)}` : esc(u.first_name || String(u.id))

export class BotAdmin {
  /** Broadcast text waiting for confirmation, per admin. */
  private pendingBroadcast = new Map<number, string>()
  private broadcasting = false

  constructor(
    private svc: Service,
    private tg: TelegramApi,
    private refund: (chargeId: string, actor: string) => Promise<void>,
    private notifyGrant: (tgId: number, until: number) => Promise<void> = async () => undefined
  ) {}

  isAdmin(id: number): boolean {
    return this.svc.cfg.adminTelegramIds.includes(id)
  }

  private actor(from: TgUser): string {
    return `tg-admin:${from.id}`
  }

  /** Edits the message the button belongs to; sends a new one if that is impossible. */
  private async show(chatId: number, msgId: number | undefined, text: string, kb?: Kb): Promise<void> {
    const markup = kb ? { reply_markup: { inline_keyboard: kb } } : {}
    if (msgId) {
      try {
        await this.tg.call('editMessageText', { chat_id: chatId, message_id: msgId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...markup })
        return
      } catch (err) {
        if (/not modified/.test((err as Error).message)) return
      }
    }
    await this.tg.send(chatId, text, markup)
  }

  private back(): Kb[number] {
    return [{ text: '⬅️ Меню', callback_data: 'adm:menu' }]
  }

  // ------------------------------------------------------------------ text commands

  /** Returns true when the command was an admin command (handled here). */
  async command(from: TgUser, chatId: number, cmd: string, arg: string): Promise<boolean> {
    if (!this.isAdmin(from.id)) return false
    switch (cmd) {
      case '/admin':
        await this.menu(chatId)
        return true
      case '/user':
      case '/find': {
        if (!arg) await this.tg.send(chatId, 'Кого искать? <code>/user 123456789</code>, <code>/user @username</code> или начало ID установки.')
        else await this.findUser(chatId, arg)
        return true
      }
      case '/slots': {
        const [q, n] = arg.split(/\s+/)
        const u = q ? this.lookup(q) : undefined
        const v = Number(n)
        if (!u || !/^[+-]?\d+$/.test(n ?? '')) await this.tg.send(chatId, 'Формат: <code>/slots @username 5</code> (купленные слоты), <code>/slots 123 +2</code> или <code>/slots 123 -1</code>.')
        else {
          const value = /^[+-]/.test(n) ? u.extra_servers + v : v
          this.svc.setTgSlots(u.id, value, this.actor(from))
          await this.userCard(chatId, undefined, u.id)
        }
        return true
      }
      case '/plus': {
        const [q, n] = arg.split(/\s+/)
        const u = q ? this.lookup(q) : undefined
        if (!u || !/^\d+$/.test(n ?? '')) await this.tg.send(chatId, 'Формат: <code>/plus @username 30</code> — подарить BlockPilot+ на 30 дней (продлевает текущую), <code>/plus @username 0</code> — снять подарки.')
        else await this.setPlus(from, chatId, undefined, u.id, Number(n))
        return true
      }
      case '/ban':
      case '/unban': {
        const [q, ...reason] = arg.split(/\s+/)
        const u = q ? this.lookup(q) : undefined
        if (!u) await this.tg.send(chatId, `Формат: <code>${cmd} @username${cmd === '/ban' ? ' причина' : ''}</code>`)
        else {
          this.svc.setTgBan(u.id, cmd === '/ban', reason.join(' ') || null, this.actor(from))
          await this.userCard(chatId, undefined, u.id)
        }
        return true
      }
      case '/msg': {
        const m = /^(\S+)\s+([\s\S]+)$/.exec(arg)
        const u = m ? this.lookup(m[1]) : undefined
        if (!m || !u) await this.tg.send(chatId, 'Формат: <code>/msg @username текст</code>')
        else {
          try {
            await this.tg.call('sendMessage', { chat_id: u.id, text: m[2].slice(0, 4000) })
            this.svc.db.audit(this.actor(from), 'message', String(u.id))
            await this.tg.send(chatId, `✉️ Отправлено ${who(u)}.`)
          } catch (err) {
            await this.tg.send(chatId, `❌ Не доставлено: ${esc((err as Error).message)}`)
          }
        }
        return true
      }
      case '/broadcast': {
        if (!arg) {
          await this.tg.send(chatId, '📢 Напишите текст после команды:\n<code>/broadcast Вышло обновление 1.3!</code>\nПеред отправкой я покажу, как это выглядит, и спрошу подтверждение.')
          return true
        }
        const text = arg.slice(0, 4000)
        this.pendingBroadcast.set(from.id, text)
        const n = this.recipients().length
        await this.tg.send(chatId, `📢 <b>Рассылка</b> — получат ${n} пользователей (кроме забаненных):\n\n${esc(text)}`, {
          reply_markup: {
            inline_keyboard: [
              [{ text: `✅ Отправить (${n})`, callback_data: 'adm:bc:go' }],
              [{ text: '✖️ Отмена', callback_data: 'adm:bc:cancel' }]
            ]
          }
        })
        return true
      }
      default:
        return false
    }
  }

  // ------------------------------------------------------------------ buttons

  async callback(from: TgUser, chatId: number, msgId: number | undefined, data: string): Promise<void> {
    if (!this.isAdmin(from.id)) return
    const [, action, a, b] = data.split(':')
    switch (action) {
      case 'menu':
        return this.menu(chatId, msgId)
      case 'stats':
        return this.stats(chatId, msgId)
      case 'users':
        return this.users(chatId, msgId, Number(a) || 0)
      case 'u':
        return this.userCard(chatId, msgId, Number(a))
      case 'slots': {
        const u = this.svc.db.tgUser(Number(a))
        if (!u) return
        this.svc.setTgSlots(u.id, u.extra_servers + Number(b), this.actor(from))
        return this.userCard(chatId, msgId, u.id)
      }
      case 'plus':
        return this.setPlus(from, chatId, msgId, Number(a), Number(b))
      case 'ban':
        return this.show(chatId, msgId, `🚫 Забанить ${this.userName(Number(a))}? Все его установки получат бан при следующей синхронизации, покупки будут недоступны.\n\nСвоя причина: <code>/ban ${a} причина</code>`, [
          [{ text: '🚫 Да, забанить', callback_data: `adm:banok:${a}` }],
          [{ text: '✖️ Отмена', callback_data: `adm:u:${a}` }]
        ])
      case 'banok':
        this.svc.setTgBan(Number(a), true, null, this.actor(from))
        return this.userCard(chatId, msgId, Number(a))
      case 'unban':
        this.svc.setTgBan(Number(a), false, null, this.actor(from))
        return this.userCard(chatId, msgId, Number(a))
      case 'pays':
        return this.payments(chatId, msgId, a ? Number(a) : undefined)
      case 'rf':
        return this.confirmRefund(chatId, msgId, Number(a))
      case 'rfok':
        return this.doRefund(from, chatId, msgId, Number(a))
      case 'audit':
        return this.auditLog(chatId, msgId)
      case 'bc':
        return this.broadcastButton(from, chatId, msgId, a)
      case 'help':
        return this.show(chatId, msgId, this.helpText(), [this.back()])
    }
  }

  // ------------------------------------------------------------------ screens

  async menu(chatId: number, msgId?: number): Promise<void> {
    const s = this.svc.stats()
    await this.show(
      chatId,
      msgId,
      `🛠 <b>Админ-панель BlockPilot</b>\n\nУстановок: ${s.installs} · активны за сутки: ${s.active24h}\nПользователей Telegram: ${s.tgUsers}\nПлатежей: ${s.payments} · ${s.stars} ⭐`,
      [
        [{ text: '📊 Статистика', callback_data: 'adm:stats' }, { text: '👥 Пользователи', callback_data: 'adm:users:0' }],
        [{ text: '💳 Платежи', callback_data: 'adm:pays' }, { text: '📜 Журнал', callback_data: 'adm:audit' }],
        [{ text: '📢 Рассылка', callback_data: 'adm:bc:help' }, { text: '❓ Команды', callback_data: 'adm:help' }]
      ]
    )
  }

  /** days > 0 gives BlockPilot+ as a gift (extends), 0 takes all gifts back. */
  private async setPlus(from: TgUser, chatId: number, msgId: number | undefined, tgId: number, days: number): Promise<void> {
    if (!this.svc.db.tgUser(tgId)) return this.show(chatId, msgId, 'Пользователь не найден.', [this.back()])
    if (days > 0) {
      const until = this.svc.grantPlus(tgId, Math.min(days, 3650), this.actor(from))
      await this.notifyGrant(tgId, until)
    } else this.svc.revokePlus(tgId, this.actor(from))
    return this.userCard(chatId, msgId, tgId)
  }

  private helpText(): string {
    return [
      '<b>Команды администратора</b>',
      '',
      '/admin — это меню',
      '/user <code>@username</code> | <code>ID</code> | <code>начало ID установки</code> — карточка пользователя',
      '/slots <code>@username 5</code> — задать купленные слоты (<code>+2</code> / <code>-1</code> — изменить)',
      '/plus <code>@username 30</code> — подарить BlockPilot+ на 30 дней (<code>0</code> — снять подарки)',
      '/ban <code>@username причина</code> · /unban <code>@username</code>',
      '/msg <code>@username текст</code> — написать пользователю от имени бота',
      '/broadcast <code>текст</code> — рассылка всем (с подтверждением)',
      '/stats — краткая статистика',
      '',
      `Веб-админка: ${esc(this.svc.cfg.publicUrl)}/admin`
    ].join('\n')
  }

  private async stats(chatId: number, msgId?: number): Promise<void> {
    const s = this.svc.stats()
    const one = (q: string, ...a: number[]) => Number((this.svc.db.sql.prepare(q).get(...a) as { n: number }).n ?? 0)
    const now = Date.now()
    const day = 86400_000
    const newUsers = one('SELECT COUNT(*) n FROM tg_users WHERE created_at > ?', now - 7 * day)
    const newInstalls = one('SELECT COUNT(*) n FROM installs WHERE created_at > ?', now - 7 * day)
    const stars7 = one('SELECT COALESCE(SUM(stars), 0) n FROM payments WHERE refunded_at IS NULL AND created_at > ?', now - 7 * day)
    const stars30 = one('SELECT COALESCE(SUM(stars), 0) n FROM payments WHERE refunded_at IS NULL AND created_at > ?', now - 30 * day)
    const refunds = one('SELECT COUNT(*) n FROM payments WHERE refunded_at IS NOT NULL')
    const versions = this.svc.db.sql
      .prepare(`SELECT COALESCE(app_version, '?') v, COUNT(*) n FROM installs WHERE last_seen > ? GROUP BY v ORDER BY n DESC LIMIT 5`)
      .all(now - 7 * day) as { v: string; n: number }[]
    const oses = this.svc.db.sql.prepare(`SELECT COALESCE(os, '?') o, COUNT(*) n FROM installs GROUP BY o ORDER BY n DESC`).all() as { o: string; n: number }[]
    await this.show(
      chatId,
      msgId,
      [
        '📊 <b>Статистика</b>',
        '',
        `Установок: <b>${s.installs}</b> (новых за неделю: ${newInstalls})`,
        `Активны: за сутки ${s.active24h}, за неделю ${s.active7d}`,
        `Серверов Minecraft у всех: ${s.servers}`,
        `Привязано к Telegram: ${s.linked} · забанено установок: ${s.banned}`,
        `Пользователей Telegram: ${s.tgUsers} (новых за неделю: ${newUsers})`,
        `Приглашено друзей (засчитано): ${s.referrals}`,
        '',
        `💰 Платежей: ${s.payments} · всего ${s.stars} ⭐ (донатов ${s.donations} на ${s.donatedStars} ⭐)`,
        `За 7 дней: ${stars7} ⭐ · за 30 дней: ${stars30} ⭐ · возвратов: ${refunds}`,
        '',
        `Версии (активные за неделю): ${versions.map((r) => `${esc(r.v)} — ${r.n}`).join(', ') || '—'}`,
        `ОС: ${oses.map((r) => `${esc(r.o)} — ${r.n}`).join(', ') || '—'}`
      ].join('\n'),
      [[{ text: '🔄 Обновить', callback_data: 'adm:stats' }], this.back()]
    )
  }

  private async users(chatId: number, msgId: number | undefined, page: number): Promise<void> {
    const total = Number((this.svc.db.sql.prepare('SELECT COUNT(*) n FROM tg_users').get() as { n: number }).n)
    const rows = this.svc.db.sql.prepare('SELECT * FROM tg_users ORDER BY created_at DESC LIMIT ? OFFSET ?').all(PAGE, page * PAGE) as unknown as TgUserRow[]
    const kb: Kb = rows.map((u) => [
      { text: `${u.banned ? '⛔ ' : ''}${u.username ? '@' + u.username : u.first_name || u.id} · ${this.svc.installsOf(u.id).length} уст. · +${u.extra_servers}`, callback_data: `adm:u:${u.id}` }
    ])
    const nav: Kb[number] = []
    if (page > 0) nav.push({ text: '◀️', callback_data: `adm:users:${page - 1}` })
    if ((page + 1) * PAGE < total) nav.push({ text: '▶️', callback_data: `adm:users:${page + 1}` })
    if (nav.length) kb.push(nav)
    kb.push(this.back())
    await this.show(chatId, msgId, `👥 <b>Пользователи</b> (${total}), новые сверху. Стр. ${page + 1}/${Math.max(1, Math.ceil(total / PAGE))}\nПоиск: <code>/user @username</code>`, kb)
  }

  /** @username, numeric Telegram id, or the beginning of an install id. */
  private lookup(q: string): TgUserRow | undefined {
    const s = q.trim().replace(/^@/, '')
    if (/^\d{3,15}$/.test(s)) {
      const u = this.svc.db.tgUser(Number(s))
      if (u) return u
    }
    const byName = this.svc.db.sql.prepare('SELECT * FROM tg_users WHERE username = ? COLLATE NOCASE').get(s) as TgUserRow | undefined
    if (byName) return byName
    if (/^[A-Za-z0-9_-]{6,}$/.test(s)) {
      const inst = this.svc.db.sql.prepare('SELECT tg_user_id FROM installs WHERE id LIKE ? AND tg_user_id IS NOT NULL LIMIT 1').get(`${s}%`) as { tg_user_id: number } | undefined
      if (inst) return this.svc.db.tgUser(inst.tg_user_id)
    }
    return undefined
  }

  private userName(id: number): string {
    const u = this.svc.db.tgUser(id)
    return u ? who(u) : String(id)
  }

  private async findUser(chatId: number, q: string): Promise<void> {
    const u = this.lookup(q)
    if (u) return this.userCard(chatId, undefined, u.id)
    const s = q.trim().replace(/^@/, '')
    const inst = /^[A-Za-z0-9_-]{6,}$/.test(s) ? this.svc.db.sql.prepare('SELECT * FROM installs WHERE id LIKE ? LIMIT 1').get(`${s}%`) as Record<string, unknown> | undefined : undefined
    if (inst)
      return void (await this.tg.send(
        chatId,
        `Установка <code>${esc(String(inst.id))}</code> не привязана к Telegram.\n${esc(String(inst.os ?? ''))} v${esc(String(inst.app_version ?? '?'))} · серверов ${inst.servers_count} · последний раз ${fmtDate(Number(inst.last_seen))}${inst.banned ? '\n⛔ Забанена' : ''}\nБан установки и бонус — в веб-админке: ${esc(this.svc.cfg.publicUrl)}/admin`
      ))
    await this.tg.send(chatId, `Не нашёл «${esc(q)}». Пользователь должен хотя бы раз написать боту.`)
  }

  async userCard(chatId: number, msgId: number | undefined, id: number): Promise<void> {
    const u = this.svc.db.tgUser(id)
    if (!u) return this.show(chatId, msgId, 'Пользователь не найден.', [this.back()])
    const installs = this.svc.installsOf(u.id)
    const ref = this.svc.referralServersOf(u.id)
    const don = this.svc.donorServersOf(u.id)
    const donated = this.svc.donatedStars(u.id)
    const subSlots = this.svc.subscriptionServersOf(u)
    const limit = this.svc.cfg.freeServers + u.extra_servers + ref + don + subSlots
    const pays = this.svc.db.sql.prepare('SELECT COUNT(*) n, COALESCE(SUM(stars), 0) s FROM payments WHERE tg_user_id = ? AND refunded_at IS NULL').get(u.id) as { n: number; s: number }
    const lines = [
      `👤 <b>${who(u)}</b>${u.username && u.first_name ? ` (${esc(u.first_name)})` : ''} · ID <code>${u.id}</code>`,
      u.banned ? `⛔ <b>Забанен</b>: ${esc(u.ban_reason ?? '')}` : '✅ Активен',
      `С нами с ${fmtDate(u.created_at)} · условия ${u.terms_accepted_at ? 'приняты' : 'не приняты'}`,
      '',
      `Лимит: <b>${limit}</b> = бесплатно ${this.svc.cfg.freeServers} + куплено ${u.extra_servers} + за друзей ${ref} + за донаты ${don} + по подписке ${subSlots}`,
      u.rollback_until && u.rollback_until > Date.now() ? `⭐ BlockPilot+ до ${fmtDate(u.rollback_until)}${this.svc.hasPaidSubscription(u.id) ? (u.rollback_canceled ? ' (оплачена, автопродление выключено)' : ' (оплачена)') : ' (подарок)'}` : '⭐ BlockPilot+ нет',
      `Платежей: ${pays.n} на ${pays.s} ⭐ · из них донатов на ${donated} ⭐${u.show_on_wall ? ' · на стене спонсоров' : ''}`,
      `Друзей засчитано: ${this.svc.referralCount(u.id)}, ждут привязки: ${this.svc.referralPending(u.id)}${u.referred_by ? ` · пригласил: ${this.userName(u.referred_by)}` : ''}`,
      '',
      installs.length ? `Установки (${installs.length}):` : 'Установок не привязано.',
      ...installs.slice(0, 10).map((i) => `• <code>${i.id.slice(0, 8)}</code> ${esc(i.os ?? '')} v${esc(i.app_version ?? '?')} — ${i.servers_count} серв., ${fmtDate(i.last_seen)}${i.banned ? ' ⛔' : ''}${i.bonus_servers ? ` (+${i.bonus_servers} бонус)` : ''}`)
    ]
    await this.show(chatId, msgId, lines.join('\n'), [
      [
        { text: '➖1 слот', callback_data: `adm:slots:${u.id}:-1` },
        { text: '➕1 слот', callback_data: `adm:slots:${u.id}:1` },
        { text: '➕5', callback_data: `adm:slots:${u.id}:5` }
      ],
      [
        { text: '🎁 BlockPilot+ 30 дн', callback_data: `adm:plus:${u.id}:30` },
        { text: '🎁 365 дн', callback_data: `adm:plus:${u.id}:365` },
        ...(this.svc.db.sql.prepare(`SELECT 1 FROM payments WHERE tg_user_id = ? AND charge_id LIKE 'grant:%' AND refunded_at IS NULL LIMIT 1`).get(u.id) ? [{ text: '✖️ Снять подарок', callback_data: `adm:plus:${u.id}:0` }] : [])
      ],
      [u.banned ? { text: '✅ Разбанить', callback_data: `adm:unban:${u.id}` } : { text: '🚫 Забанить', callback_data: `adm:ban:${u.id}` }, { text: '💳 Платежи', callback_data: `adm:pays:${u.id}` }],
      [{ text: '🔄 Обновить', callback_data: `adm:u:${u.id}` }, ...this.back()]
    ])
  }

  private async payments(chatId: number, msgId: number | undefined, tgId?: number): Promise<void> {
    const rows = (
      tgId
        ? this.svc.db.sql.prepare('SELECT rowid AS rid, * FROM payments WHERE tg_user_id = ? ORDER BY created_at DESC LIMIT 10').all(tgId)
        : this.svc.db.sql.prepare('SELECT rowid AS rid, * FROM payments ORDER BY created_at DESC LIMIT 10').all()
    ) as unknown as (PaymentRow & { rid: number })[]
    const text = [
      tgId ? `💳 <b>Платежи ${this.userName(tgId)}</b>` : '💳 <b>Последние платежи</b>',
      '',
      ...(rows.length
        ? rows.map((p) => `${p.refunded_at ? '↩️' : p.charge_id.startsWith('grant:') ? '🎁' : p.pack_id === 'donate' ? '💚' : '⭐'} ${fmtDate(p.created_at)} · ${p.stars} ⭐ · ${p.charge_id.startsWith('grant:') ? 'подарок BlockPilot+' : p.pack_id === 'rollback' ? 'BlockPilot+' : p.pack_id === 'donate' ? 'донат' : `+${p.servers}`} · ${this.userName(p.tg_user_id)}${p.refunded_at ? ' · возвращён' : ''}`)
        : ['Платежей пока нет.'])
    ].join('\n')
    const kb: Kb = rows.filter((p) => !p.refunded_at && !p.charge_id.startsWith('grant:')).map((p) => [{ text: `↩️ Вернуть ${p.stars} ⭐ (${fmtDate(p.created_at).slice(5)})`, callback_data: `adm:rf:${p.rid}` }])
    kb.push(tgId ? [{ text: '⬅️ К пользователю', callback_data: `adm:u:${tgId}` }, ...this.back()] : this.back())
    await this.show(chatId, msgId, text, kb)
  }

  private payment(rid: number): PaymentRow | undefined {
    return this.svc.db.sql.prepare('SELECT * FROM payments WHERE rowid = ?').get(rid) as PaymentRow | undefined
  }

  private async confirmRefund(chatId: number, msgId: number | undefined, rid: number): Promise<void> {
    const p = this.payment(rid)
    if (!p) return this.show(chatId, msgId, 'Платёж не найден.', [this.back()])
    if (p.refunded_at) return this.show(chatId, msgId, 'Этот платёж уже возвращён.', [this.back()])
    const effect = p.pack_id === 'donate' ? 'Это донат: звание и подарочные слоты пересчитаются.' : `Его купленные слоты уменьшатся на ${p.servers}.`
    await this.show(chatId, msgId, `↩️ Вернуть <b>${p.stars} ⭐</b> пользователю ${this.userName(p.tg_user_id)}?\n${effect} Отменить возврат нельзя.`, [
      [{ text: `↩️ Да, вернуть ${p.stars} ⭐`, callback_data: `adm:rfok:${rid}` }],
      [{ text: '✖️ Отмена', callback_data: `adm:pays:${p.tg_user_id}` }]
    ])
  }

  private async doRefund(from: TgUser, chatId: number, msgId: number | undefined, rid: number): Promise<void> {
    const p = this.payment(rid)
    if (!p) return this.show(chatId, msgId, 'Платёж не найден.', [this.back()])
    try {
      await this.refund(p.charge_id, this.actor(from))
      await this.show(chatId, msgId, `✅ Возвращено ${p.stars} ⭐ пользователю ${this.userName(p.tg_user_id)}, слоты уменьшены на ${p.servers}.`, [
        [{ text: '⬅️ К пользователю', callback_data: `adm:u:${p.tg_user_id}` }, ...this.back()]
      ])
    } catch (err) {
      await this.show(chatId, msgId, `❌ Возврат не прошёл: ${esc((err as Error).message)}`, [this.back()])
    }
  }

  private async auditLog(chatId: number, msgId?: number): Promise<void> {
    const rows = this.svc.listAudit(15) as { at: number; actor: string; action: string; target: string | null }[]
    await this.show(
      chatId,
      msgId,
      ['📜 <b>Журнал</b> (последние 15)', '', ...rows.map((r) => `${fmtDate(r.at).slice(5)} · ${esc(r.actor)} · <b>${esc(r.action)}</b> ${esc((r.target ?? '').slice(0, 24))}`)].join('\n'),
      [[{ text: '🔄 Обновить', callback_data: 'adm:audit' }], this.back()]
    )
  }

  // ------------------------------------------------------------------ broadcast

  private recipients(): number[] {
    return (this.svc.db.sql.prepare('SELECT id FROM tg_users WHERE banned = 0').all() as { id: number }[]).map((r) => r.id)
  }

  private async broadcastButton(from: TgUser, chatId: number, msgId: number | undefined, step: string): Promise<void> {
    if (step === 'help')
      return this.show(chatId, msgId, `📢 <b>Рассылка</b>\n\nНапишите: <code>/broadcast текст сообщения</code>\nПолучат ${this.recipients().length} пользователей (кроме забаненных). Перед отправкой будет предпросмотр и подтверждение.`, [this.back()])
    if (step === 'cancel') {
      this.pendingBroadcast.delete(from.id)
      return this.show(chatId, msgId, '✖️ Рассылка отменена.', [this.back()])
    }
    const text = this.pendingBroadcast.get(from.id)
    if (step !== 'go' || !text) return this.show(chatId, msgId, 'Нет рассылки для отправки. Начните заново: /broadcast текст', [this.back()])
    if (this.broadcasting) return this.show(chatId, msgId, '⏳ Предыдущая рассылка ещё идёт.', [this.back()])
    this.pendingBroadcast.delete(from.id)
    const ids = this.recipients()
    this.svc.db.audit(this.actor(from), 'broadcast', String(ids.length), { text: text.slice(0, 200) })
    await this.show(chatId, msgId, `⏳ Отправляю ${ids.length} пользователям…`)
    this.broadcasting = true
    void this.runBroadcast(ids, text, chatId).finally(() => (this.broadcasting = false))
  }

  /** ~25 messages per second, below Telegram's limit of 30. */
  private async runBroadcast(ids: number[], text: string, reportTo: number): Promise<void> {
    let ok = 0
    let failed = 0
    for (const id of ids) {
      try {
        await this.tg.call('sendMessage', { chat_id: id, text })
        ok++
      } catch (err) {
        const m = /retry after (\d+)/i.exec((err as Error).message)
        if (m) {
          await new Promise((r) => setTimeout(r, (Number(m[1]) + 1) * 1000))
          try {
            await this.tg.call('sendMessage', { chat_id: id, text })
            ok++
            continue
          } catch {
            /* counted below */
          }
        }
        failed++
      }
      await new Promise((r) => setTimeout(r, 40))
    }
    await this.tg.send(reportTo, `📢 Рассылка завершена: доставлено ${ok}, не доставлено ${failed} (заблокировали бота или удалили аккаунт).`).catch(() => undefined)
  }
}
