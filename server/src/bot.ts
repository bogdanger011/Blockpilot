// Telegram bot: links the app to a Telegram account and sells extra server slots for Telegram Stars (XTR).
// Follows the Stars rules: /terms must be accepted before buying, /paysupport answers payment questions,
// pre-checkout queries are answered immediately, payments are idempotent (by telegram_payment_charge_id).
import { randomBytes } from 'node:crypto'
import { BotAdmin } from './botAdmin'
import type { Service } from './service'
import { esc, type TelegramApi, type TgUpdate, type TgUser } from './telegram'

type Lang = 'ru' | 'en'
const langOf = (u?: TgUser): Lang => (/^(ru|uk|be|kk)/.test(u?.language_code ?? '') ? 'ru' : 'en')
const L = (lang: Lang, ru: string, en: string) => (lang === 'ru' ? ru : en)

export class Bot {
  private offset = 0
  private running = false
  /** Resolves when the polling loop exits. */
  loop: Promise<void> | null = null
  readonly admin: BotAdmin

  constructor(
    private svc: Service,
    private tg: TelegramApi
  ) {
    this.admin = new BotAdmin(svc, tg, (chargeId, actor) => this.refund(chargeId, actor))
  }

  start(): void {
    if (!this.tg.enabled || this.running) return
    this.running = true
    this.loop = (async () => {
      while (this.running) {
        try {
          const updates = await this.tg.call<TgUpdate[]>('getUpdates', {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ['message', 'callback_query', 'pre_checkout_query']
          })
          for (const u of updates) {
            this.offset = u.update_id + 1
            await this.handle(u).catch((err) => console.error('[bot] update failed:', err))
          }
        } catch (err) {
          if (!this.running) break
          console.error('[bot] polling error:', (err as Error).message)
          await new Promise((r) => setTimeout(r, 3000))
        }
      }
    })()
  }

  async stop(): Promise<void> {
    this.running = false
  }

  get isRunning(): boolean {
    return this.running
  }

  // ------------------------------------------------------------------ dispatch

  async handle(u: TgUpdate): Promise<void> {
    if (u.pre_checkout_query) return this.onPreCheckout(u.pre_checkout_query)
    if (u.callback_query) return this.onCallback(u.callback_query)
    const m = u.message
    if (!m?.from || m.chat.type !== 'private') return
    if (m.successful_payment) return this.onPaid(m.from, m.chat.id, m.successful_payment)
    const text = (m.text ?? '').trim()
    if (!text.startsWith('/')) return this.help(m.from, m.chat.id)
    const [cmdRaw] = text.split(/\s+/)
    const cmd = cmdRaw.split('@')[0].toLowerCase()
    const arg = text.slice(cmdRaw.length).trim()
    if (await this.admin.command(m.from, m.chat.id, cmd, arg)) return
    switch (cmd) {
      case '/start':
        return this.onStart(m.from, m.chat.id, arg)
      case '/buy':
        return this.showPacks(m.from, m.chat.id)
      case '/invite':
      case '/ref':
        return this.invite(m.from, m.chat.id)
      case '/status':
        return this.status(m.from, m.chat.id)
      case '/terms':
        return this.terms(m.from, m.chat.id, false)
      case '/paysupport':
        return this.paySupport(m.from, m.chat.id, arg)
      case '/stats':
        return this.adminStats(m.from, m.chat.id)
      default:
        return this.help(m.from, m.chat.id)
    }
  }

  private user(from: TgUser) {
    return this.svc.db.upsertTgUser(from.id, from.username ?? null, from.first_name ?? null)
  }

  private get referralOn(): boolean {
    return this.svc.cfg.referralInvites > 0 && this.svc.cfg.referralServers > 0
  }

  private limitText(tgId: number, lang: Lang): string {
    const u = this.svc.db.tgUser(tgId)!
    const installs = this.svc.installsOf(tgId)
    const ref = this.svc.referralServersOf(tgId)
    const limit = this.svc.cfg.freeServers + u.extra_servers + ref
    const refPart = ref ? L(lang, ` + за друзей ${ref}`, ` + referrals ${ref}`) : ''
    return L(
      lang,
      `Лимит серверов: <b>${limit}</b> (бесплатно ${this.svc.cfg.freeServers} + куплено ${u.extra_servers}${refPart}). Привязано установок: ${installs.length}.`,
      `Server limit: <b>${limit}</b> (free ${this.svc.cfg.freeServers} + purchased ${u.extra_servers}${refPart}). Linked installs: ${installs.length}.`
    )
  }

  private buyKeyboard(lang: Lang) {
    const rows = [[{ text: L(lang, '⭐ Увеличить лимит', '⭐ Increase limit'), callback_data: 'menu:buy' }]]
    if (this.referralOn) rows.push([{ text: L(lang, '👥 Пригласить друзей', '👥 Invite friends'), callback_data: 'menu:invite' }])
    return { inline_keyboard: rows }
  }

  /** "+1 server for every 2 friends" */
  private referralRule(lang: Lang): string {
    const { referralInvites: per, referralServers: give } = this.svc.cfg
    return L(lang, `+${give} сервер(ов) за каждых ${per} приглашённых друзей`, `+${give} server(s) for every ${per} invited friends`)
  }

  // ------------------------------------------------------------------ commands

  private async onStart(from: TgUser, chatId: number, code: string): Promise<void> {
    const lang = langOf(from)
    const isNew = !this.svc.db.tgUser(from.id)
    const tgu = this.user(from)
    if (code === 'buy') return this.showPacks(from, chatId)
    if (code === 'invite') return this.invite(from, chatId)
    const ref = /^ref_(\d{1,15})$/.exec(code)
    if (ref) {
      const invited = this.svc.attachReferral(tgu.id, Number(ref[1]), isNew)
      if (invited)
        await this.tg.send(
          chatId,
          L(
            lang,
            '🤝 Вас пригласил друг! Скачайте BlockPilot и привяжите его к этому Telegram (<b>Настройки → Аккаунт → Привязать Telegram</b>), тогда приглашение засчитается.',
            '🤝 A friend invited you! Get BlockPilot and link it to this Telegram (<b>Settings → Account → Link Telegram</b>) so the invite counts.'
          )
        )
      return this.onStart(from, chatId, '')
    }
    if (code) {
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(code)) return void (await this.tg.send(chatId, L(lang, 'Неверный код привязки.', 'Invalid link code.')))
      const install = this.svc.linkTelegram(code, tgu)
      if (!install)
        return void (await this.tg.send(chatId, L(lang, '⌛ Код устарел. В BlockPilot откройте <b>Настройки → Аккаунт → Привязать Telegram</b> ещё раз.', '⌛ The code has expired. In BlockPilot open <b>Settings → Account → Link Telegram</b> again.')))
      await this.tg.send(
        chatId,
        L(lang, `✅ BlockPilot привязан к вашему Telegram (установка <code>${install.id.slice(0, 8)}</code>).\n\n`, `✅ BlockPilot is linked to your Telegram (install <code>${install.id.slice(0, 8)}</code>).\n\n`) + this.limitText(tgu.id, lang),
        { reply_markup: this.buyKeyboard(lang) }
      )
      if (install.referral) await this.notifyReferrer(install.referral.referrerId, install.referral.count, install.referral.reward)
      return
    }
    await this.tg.send(
      chatId,
      L(
        lang,
        `👋 Это бот <b>BlockPilot</b> — менеджера серверов Minecraft.\n\n1. В приложении откройте <b>Настройки → Аккаунт → Привязать Telegram</b>.\n2. Здесь можно увеличить лимит серверов за ⭐ Telegram Stars: /buy` +
          (this.referralOn ? `\n3. Или бесплатно: ${this.referralRule(lang)} — /invite` : '') +
          `\n\n/status — ваш лимит · /terms — условия · /paysupport — помощь с оплатой`,
        `👋 This is the <b>BlockPilot</b> bot — a Minecraft server manager.\n\n1. In the app open <b>Settings → Account → Link Telegram</b>.\n2. Increase your server limit with ⭐ Telegram Stars: /buy` +
          (this.referralOn ? `\n3. Or for free: ${this.referralRule(lang)} — /invite` : '') +
          `\n\n/status — your limit · /terms — terms · /paysupport — payment help`
      ),
      { reply_markup: this.startKeyboard(from, lang) }
    )
  }

  private startKeyboard(from: TgUser, lang: Lang) {
    const kb = this.buyKeyboard(lang)
    if (this.admin.isAdmin(from.id)) kb.inline_keyboard.push([{ text: '🛠 Админ-панель', callback_data: 'adm:menu' }])
    return kb
  }

  private async help(from: TgUser, chatId: number): Promise<void> {
    return this.onStart(from, chatId, '')
  }

  private termsText(lang: Lang): string {
    return L(
      lang,
      `<b>Условия покупки</b>\n\n• Покупка увеличивает лимит серверов в BlockPilot для всех установок, привязанных к этому Telegram-аккаунту.\n• Это цифровая услуга, оплата только в Telegram Stars.\n• Слоты действуют бессрочно, пока работает сервис. Администратор может заблокировать аккаунт за нарушения (мошенничество, злоупотребление возвратами).\n• Вопросы по оплате и возвратам: /paysupport. Возврат возможен по обоснованному запросу.\n• BlockPilot — неофициальное приложение, не связанное с Mojang и Microsoft.`,
      `<b>Terms of purchase</b>\n\n• A purchase increases the BlockPilot server limit for every install linked to this Telegram account.\n• This is a digital service paid only in Telegram Stars.\n• Slots do not expire while the service runs. The administrator may ban accounts for abuse (fraud, refund abuse).\n• Payment questions and refunds: /paysupport. Refunds are possible on a reasonable request.\n• BlockPilot is an unofficial app, not affiliated with Mojang or Microsoft.`
    )
  }

  private async terms(from: TgUser, chatId: number, askAccept: boolean): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    const accepted = !!tgu.terms_accepted_at
    await this.tg.send(chatId, this.termsText(lang), {
      reply_markup: askAccept || !accepted ? { inline_keyboard: [[{ text: L(lang, '✅ Принимаю условия', '✅ I accept the terms'), callback_data: 'terms:accept' }]] } : undefined
    })
  }

  private async showPacks(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    if (tgu.banned) return void (await this.tg.send(chatId, L(lang, '⛔ Аккаунт заблокирован.', '⛔ This account is banned.')))
    if (!tgu.terms_accepted_at) return this.terms(from, chatId, true)
    const linked = this.svc.installsOf(tgu.id).length
    const warn = linked
      ? ''
      : L(lang, '\n\n⚠️ К этому Telegram ещё не привязана ни одна установка. Купленные слоты применятся после привязки (Настройки → Аккаунт).', '\n\n⚠️ No install is linked to this Telegram yet. Purchased slots apply once you link one (Settings → Account).')
    await this.tg.send(chatId, L(lang, 'Выберите пакет:', 'Choose a pack:') + '\n\n' + this.limitText(tgu.id, lang) + warn, {
      reply_markup: {
        inline_keyboard: this.svc.cfg.packs.map((p) => [{ text: L(lang, `+${p.servers} сервер(ов) — ${p.stars} ⭐`, `+${p.servers} server(s) — ${p.stars} ⭐`), callback_data: `buy:${p.id}` }])
      }
    })
  }

  private async status(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    const installs = this.svc.installsOf(tgu.id)
    const lines = installs.map((i) => `• <code>${i.id.slice(0, 8)}</code> ${esc(i.os ?? '')} v${esc(i.app_version ?? '?')} — ${i.servers_count} ${L(lang, 'серв.', 'servers')}${i.banned ? ' ⛔' : ''}`)
    await this.tg.send(chatId, this.limitText(tgu.id, lang) + (lines.length ? '\n\n' + lines.join('\n') : ''), { reply_markup: this.buyKeyboard(lang) })
  }

  private async invite(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    if (!this.referralOn) return this.help(from, chatId)
    if (tgu.banned) return void (await this.tg.send(chatId, L(lang, '⛔ Аккаунт заблокирован.', '⛔ This account is banned.')))
    const per = this.svc.cfg.referralInvites
    const count = this.svc.referralCount(tgu.id)
    const pending = this.svc.referralPending(tgu.id)
    const earned = this.svc.referralServersOf(tgu.id)
    const left = per - (count % per)
    const url = this.svc.referralUrl(tgu.id)
    await this.tg.send(
      chatId,
      L(
        lang,
        `👥 <b>Приглашайте друзей</b>: ${this.referralRule(lang)}.\n\nВаша ссылка:\n${esc(url)}\n\nДруг засчитывается, когда он впервые открывает бота по вашей ссылке и привязывает к своему Telegram новую установку BlockPilot.\n\nЗасчитано друзей: <b>${count}</b>${pending ? ` (ещё ${pending} не привязали BlockPilot)` : ''}\nПолучено серверов: <b>+${earned}</b>\nДо следующего бонуса: ${left}`,
        `👥 <b>Invite friends</b>: ${this.referralRule(lang)}.\n\nYour link:\n${esc(url)}\n\nA friend counts once they open the bot through your link for the first time and link a new BlockPilot install to their Telegram.\n\nFriends counted: <b>${count}</b>${pending ? ` (${pending} more have not linked BlockPilot yet)` : ''}\nServers earned: <b>+${earned}</b>\nUntil the next bonus: ${left}`
      )
    )
  }

  private async notifyReferrer(referrerId: number, count: number, reward: boolean): Promise<void> {
    const ref = this.svc.db.tgUser(referrerId)
    if (!ref) return
    const lang: Lang = 'ru'
    const per = this.svc.cfg.referralInvites
    const text = reward
      ? L(lang, `🎉 Ваш друг привязал BlockPilot! Засчитано друзей: ${count}. Лимит увеличен на ${this.svc.cfg.referralServers}.\n\n`, `🎉 Your friend linked BlockPilot! Friends counted: ${count}. Your limit grew by ${this.svc.cfg.referralServers}.\n\n`) + this.limitText(referrerId, lang)
      : L(lang, `👍 Ваш друг привязал BlockPilot! Засчитано друзей: ${count}. До следующего бонуса: ${per - (count % per)}.`, `👍 Your friend linked BlockPilot! Friends counted: ${count}. Until the next bonus: ${per - (count % per)}.`)
    await this.tg.send(referrerId, text).catch(() => undefined)
  }

  private async paySupport(from: TgUser, chatId: number, text: string): Promise<void> {
    const lang = langOf(from)
    this.user(from)
    const contact = this.svc.cfg.supportContact
    await this.tg.send(
      chatId,
      L(
        lang,
        `💬 Поддержка по оплате.${contact ? ` Напишите: ${esc(contact)}.` : ''} Опишите проблему одним сообщением после команды, например:\n<code>/paysupport не начислились слоты</code>\nАдминистратор ответит в ближайшее время.`,
        `💬 Payment support.${contact ? ` Contact: ${esc(contact)}.` : ''} Describe the problem after the command, e.g.:\n<code>/paysupport slots were not added</code>\nThe administrator will reply soon.`
      )
    )
    if (text) await this.notifyAdmins(`💬 /paysupport от ${esc(from.username ? '@' + from.username : String(from.id))} (id ${from.id}):\n${esc(text.slice(0, 1000))}`)
  }

  private async adminStats(from: TgUser, chatId: number): Promise<void> {
    if (!this.svc.cfg.adminTelegramIds.includes(from.id)) return this.help(from, chatId)
    const s = this.svc.stats()
    await this.tg.send(
      chatId,
      `📊 Установок: ${s.installs} (активны за сутки: ${s.active24h}, за неделю: ${s.active7d})\nПривязано к Telegram: ${s.linked} · Забанено: ${s.banned}\nПлатежей: ${s.payments} · Звёзд: ${s.stars} ⭐ · Приглашено друзей: ${s.referrals}\nАдминка: ${esc(this.svc.cfg.publicUrl)}/admin`,
      { reply_markup: { inline_keyboard: [[{ text: '🛠 Админ-панель', callback_data: 'adm:menu' }]] } }
    )
  }

  private async notifyAdmins(text: string): Promise<void> {
    for (const id of this.svc.cfg.adminTelegramIds) await this.tg.send(id, text).catch(() => undefined)
  }

  // ------------------------------------------------------------------ callbacks & payments

  private async onCallback(q: NonNullable<TgUpdate['callback_query']>): Promise<void> {
    const lang = langOf(q.from)
    const chatId = q.message?.chat.id ?? q.from.id
    await this.tg.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined)
    const data = q.data ?? ''
    if (data.startsWith('adm:')) return this.admin.callback(q.from, chatId, q.message?.message_id, data)
    if (data === 'menu:buy') return this.showPacks(q.from, chatId)
    if (data === 'menu:invite') return this.invite(q.from, chatId)
    if (data === 'terms:accept') {
      this.user(q.from)
      this.svc.db.sql.prepare('UPDATE tg_users SET terms_accepted_at = ? WHERE id = ?').run(Date.now(), q.from.id)
      this.svc.db.audit(`tg:${q.from.id}`, 'accept-terms', String(q.from.id))
      return this.showPacks(q.from, chatId)
    }
    if (data.startsWith('buy:')) {
      const pack = this.svc.pack(data.slice(4))
      const tgu = this.user(q.from)
      if (!pack || tgu.banned) return
      if (!tgu.terms_accepted_at) return this.terms(q.from, chatId, true)
      await this.tg.call('sendInvoice', {
        chat_id: chatId,
        title: L(lang, `BlockPilot: +${pack.servers} сервер(ов)`, `BlockPilot: +${pack.servers} server(s)`),
        description: L(lang, `Увеличение лимита серверов BlockPilot на ${pack.servers}. Действует для всех ваших привязанных установок.`, `Raises your BlockPilot server limit by ${pack.servers} for all linked installs.`),
        payload: `${pack.id}:${q.from.id}:${randomBytes(6).toString('hex')}`,
        currency: 'XTR',
        prices: [{ label: `+${pack.servers}`, amount: pack.stars }]
      })
    }
  }

  /** Must be answered within 10 seconds. */
  private async onPreCheckout(q: NonNullable<TgUpdate['pre_checkout_query']>): Promise<void> {
    const lang = langOf(q.from)
    const [packId, tgId] = q.invoice_payload.split(':')
    const pack = this.svc.pack(packId)
    const tgu = this.svc.db.tgUser(q.from.id)
    let error = ''
    if (!pack || Number(tgId) !== q.from.id) error = L(lang, 'Счёт недействителен, запросите новый: /buy', 'Invalid invoice, request a new one: /buy')
    else if (q.currency !== 'XTR' || q.total_amount !== pack.stars) error = L(lang, 'Цена изменилась, запросите новый счёт: /buy', 'The price changed, request a new invoice: /buy')
    else if (!tgu || tgu.banned) error = L(lang, 'Аккаунт заблокирован.', 'This account is banned.')
    else if (!tgu.terms_accepted_at) error = L(lang, 'Сначала примите условия: /terms', 'Accept the terms first: /terms')
    await this.tg.call('answerPreCheckoutQuery', error ? { pre_checkout_query_id: q.id, ok: false, error_message: error } : { pre_checkout_query_id: q.id, ok: true })
  }

  private async onPaid(from: TgUser, chatId: number, p: NonNullable<NonNullable<TgUpdate['message']>['successful_payment']>): Promise<void> {
    const lang = langOf(from)
    const [packId, tgId] = p.invoice_payload.split(':')
    const pack = this.svc.pack(packId)
    if (!pack || Number(tgId) !== from.id || p.currency !== 'XTR') {
      await this.notifyAdmins(`⚠️ Неожиданный платёж ${esc(p.telegram_payment_charge_id)} от ${from.id}: ${esc(p.invoice_payload)}`)
      return
    }
    this.user(from)
    const isNew = this.svc.recordPayment(p.telegram_payment_charge_id, from.id, pack, p.total_amount)
    if (!isNew) return
    await this.tg.send(
      chatId,
      L(lang, `🎉 Спасибо! Лимит увеличен на ${pack.servers}.\n`, `🎉 Thank you! Limit increased by ${pack.servers}.\n`) +
        this.limitText(from.id, lang) +
        L(lang, '\n\nПриложение обновит лимит в течение нескольких минут (или нажмите «Обновить» в Настройки → Аккаунт).', '\n\nThe app picks up the new limit within minutes (or press “Refresh” in Settings → Account).')
    )
    await this.notifyAdmins(`⭐ Платёж ${p.total_amount} ⭐ от ${esc(from.username ? '@' + from.username : String(from.id))}: +${pack.servers} серв.`)
  }

  /** Used by the admin panel. */
  async refund(chargeId: string, actor: string): Promise<void> {
    const p = this.svc.db.sql.prepare('SELECT * FROM payments WHERE charge_id = ?').get(chargeId) as { tg_user_id: number; refunded_at: number | null } | undefined
    if (!p) throw new Error('payment not found')
    if (p.refunded_at) throw new Error('already refunded')
    await this.tg.call('refundStarPayment', { user_id: p.tg_user_id, telegram_payment_charge_id: chargeId })
    this.svc.markRefunded(chargeId, actor)
  }
}
