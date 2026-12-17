// Telegram bot: links the app to a Telegram account, sells extra server slots for Telegram Stars (XTR)
// and takes voluntary donations (/donate) that come with a supporter rank, thank-you slots and the /thanks wall.
// Follows the Stars rules: /terms must be accepted before buying, /paysupport answers payment questions,
// pre-checkout queries are answered immediately, payments are idempotent (by telegram_payment_charge_id).
import { randomBytes } from 'node:crypto'
import { BotAdmin } from './botAdmin'
import type { Service } from './service'
import { esc, type TelegramApi, type TgUpdate, type TgUser } from './telegram'

type Lang = 'ru' | 'en'
const langOf = (u?: TgUser): Lang => (/^(ru|uk|be|kk)/.test(u?.language_code ?? '') ? 'ru' : 'en')
const L = (lang: Lang, ru: string, en: string) => (lang === 'ru' ? ru : en)

/** Supporter ranks by the total donated (Stars), highest first. */
const RANKS = [
  { stars: 1000, emoji: '👑', ru: 'Меценат', en: 'Patron' },
  { stars: 500, emoji: '💎', ru: 'Спонсор', en: 'Sponsor' },
  { stars: 250, emoji: '⭐', ru: 'Сторонник', en: 'Supporter' },
  { stars: 1, emoji: '🌱', ru: 'Друг проекта', en: 'Friend of the project' }
]
const rankOf = (total: number) => RANKS.find((r) => total >= r.stars)
const rankName = (r: (typeof RANKS)[number], lang: Lang) => `${r.emoji} ${L(lang, r.ru, r.en)}`
/** Telegram Stars subscriptions renew every 30 days (the only period the Bot API accepts). */
const SUBSCRIPTION_PERIOD_S = 2_592_000
const day = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`
}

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
    this.admin = new BotAdmin(svc, tg, (chargeId, actor) => this.refund(chargeId, actor), (tgId, until) => this.notifyGrant(tgId, until))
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
      case '/donate':
        return this.donateMenu(m.from, m.chat.id)
      case '/rollback':
        return this.rollbackMenu(m.from, m.chat.id)
      case '/thanks':
        return this.thanks(m.from, m.chat.id)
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

  private get donationsOn(): boolean {
    return this.svc.cfg.donations.length > 0
  }

  /** The subscription's name, for buttons and texts. */
  private subName(_lang: Lang): string {
    return 'BlockPilot+'
  }

  private get rollbackOn(): boolean {
    return this.svc.cfg.rollbackStars > 0
  }

  private get referralOn(): boolean {
    return this.svc.cfg.referralInvites > 0 && this.svc.cfg.referralServers > 0
  }

  private limitText(tgId: number, lang: Lang): string {
    const u = this.svc.db.tgUser(tgId)!
    const installs = this.svc.installsOf(tgId)
    const ref = this.svc.referralServersOf(tgId)
    const don = this.svc.donorServersOf(tgId)
    const sub = this.svc.subscriptionServersOf(u)
    const limit = this.svc.cfg.freeServers + u.extra_servers + ref + don + sub
    const refPart = ref ? L(lang, ` + за друзей ${ref}`, ` + referrals ${ref}`) : ''
    const donPart = (don ? L(lang, ` + за поддержку ${don}`, ` + supporter gift ${don}`) : '') + (sub ? L(lang, ` + по подписке ${sub}`, ` + subscription ${sub}`) : '')
    const rank = rankOf(this.svc.donatedStars(tgId))
    return (
      L(
        lang,
        `Лимит серверов: <b>${limit}</b> (бесплатно ${this.svc.cfg.freeServers} + куплено ${u.extra_servers}${refPart}${donPart}). Привязано установок: ${installs.length}.`,
        `Server limit: <b>${limit}</b> (free ${this.svc.cfg.freeServers} + purchased ${u.extra_servers}${refPart}${donPart}). Linked installs: ${installs.length}.`
      ) +
      (rank ? L(lang, `\nВаше звание: <b>${rankName(rank, lang)}</b>`, `\nYour rank: <b>${rankName(rank, lang)}</b>`) : '') +
      this.rollbackLine(u, lang)
    )
  }

  private rollbackLine(u: { id: number; rollback_until: number | null; rollback_canceled: number }, lang: Lang): string {
    if (!u.rollback_until || u.rollback_until <= Date.now()) return ''
    const until = day(u.rollback_until)
    if (!this.svc.hasPaidSubscription(u.id)) return L(lang, `\n🎁 BlockPilot+: подарен до ${until}`, `\n🎁 BlockPilot+: gifted until ${until}`)
    return u.rollback_canceled
      ? L(lang, `\n⭐ BlockPilot+: оплачен до ${until}, автопродление выключено`, `\n⭐ BlockPilot+: paid until ${until}, auto-renewal off`)
      : L(lang, `\n⭐ BlockPilot+: подписка до ${until}, продлится сама`, `\n⭐ BlockPilot+: subscribed until ${until}, renews automatically`)
  }

  private buyKeyboard(lang: Lang) {
    const rows = [[{ text: L(lang, '⭐ Увеличить лимит', '⭐ Increase limit'), callback_data: 'menu:buy' }]]
    if (this.rollbackOn) rows.push([{ text: `⭐ ${this.subName(lang)} — ${this.svc.cfg.rollbackStars} ⭐/${L(lang, 'мес', 'mo')}`, callback_data: 'menu:rollback' }])
    if (this.referralOn) rows.push([{ text: L(lang, '👥 Пригласить друзей', '👥 Invite friends'), callback_data: 'menu:invite' }])
    if (this.donationsOn) rows.push([{ text: L(lang, '💚 Поддержать проект', '💚 Support the project'), callback_data: 'menu:donate' }])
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
    if (code === 'donate') return this.donateMenu(from, chatId)
    if (code === 'rollback') return this.rollbackMenu(from, chatId)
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
          (this.rollbackOn ? `\n\n⭐ BlockPilot+: откат игрока и участков, чат с Telegram, +сервера — /rollback` : '') +
          (this.donationsOn ? `\n\n💚 BlockPilot бесплатный. Если он вам помог — поддержите проект: /donate` : '') +
          `\n\n/status — ваш лимит · /terms — условия · /paysupport — помощь с оплатой`,
        `👋 This is the <b>BlockPilot</b> bot — a Minecraft server manager.\n\n1. In the app open <b>Settings → Account → Link Telegram</b>.\n2. Increase your server limit with ⭐ Telegram Stars: /buy` +
          (this.referralOn ? `\n3. Or for free: ${this.referralRule(lang)} — /invite` : '') +
          (this.rollbackOn ? `\n\n⭐ BlockPilot+: player and area rollback, Telegram chat, +servers — /rollback` : '') +
          (this.donationsOn ? `\n\n💚 BlockPilot is free. If it helped you, support the project: /donate` : '') +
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
      `<b>Условия покупки</b>\n\n• Покупка увеличивает лимит серверов в BlockPilot для всех установок, привязанных к этому Telegram-аккаунту.\n• Это цифровая услуга, оплата только в Telegram Stars.\n• Подписка BlockPilot+ (/rollback) открывает в BlockPilot откат вещей игрока и участков мира из бэкапа, историю вещей игрока по бэкапам и чат-мост между игрой и Telegram и, пока она оплачена, добавляет к лимиту серверов слоты, указанные в /rollback, для всех установок, привязанных к этому Telegram-аккаунту. Когда оплаченный срок кончается, эти слоты пропадают: уже созданные серверы остаются, новые сверх лимита создать нельзя. Она продлевается сама каждые 30 дней, пока вы её не отмените (в боте или в настройках Telegram); оплаченный срок после отмены сохраняется. Просмотр бэкапов и всё остальное остаются бесплатными.\n• Слоты действуют бессрочно, пока работает сервис. Администратор может заблокировать аккаунт за нарушения (мошенничество, злоупотребление возвратами).\n• Пожертвования (/donate) добровольны: основные функции BlockPilot бесплатны и от них не зависят. Звание, подарочные слоты и место на стене спонсоров — благодарность, а не товар; при возврате пожертвования они пересчитываются.\n• Вопросы по оплате и возвратам: /paysupport. Возврат возможен по обоснованному запросу.\n• BlockPilot — неофициальное приложение, не связанное с Mojang и Microsoft.`,
      `<b>Terms of purchase</b>\n\n• A purchase increases the BlockPilot server limit for every install linked to this Telegram account.\n• This is a digital service paid only in Telegram Stars.\n• The BlockPilot+ subscription (/rollback) unlocks in BlockPilot returning a player's items and areas of the world from a backup, a player's item history across backups and the chat bridge between the game and Telegram and, while it is paid, adds the server slots shown in /rollback to the limit, for every install linked to this Telegram account. When the paid period ends these slots go away: servers already created stay, new ones above the limit cannot be created. It renews every 30 days until you cancel it (in the bot or in Telegram settings); the paid period stays after cancelling. Viewing backups and everything else stay free.\n• Slots do not expire while the service runs. The administrator may ban accounts for abuse (fraud, refund abuse).\n• Donations (/donate) are voluntary: the core of BlockPilot is free and does not depend on them. The rank, gift slots and the supporters wall are a thank-you, not a product; they are recalculated if a donation is refunded.\n• Payment questions and refunds: /paysupport. Refunds are possible on a reasonable request.\n• BlockPilot is an unofficial app, not affiliated with Mojang or Microsoft.`
    )
  }

  private async terms(from: TgUser, chatId: number, askAccept: boolean, next: 'buy' | 'donate' | 'rollback' = 'buy'): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    const accepted = !!tgu.terms_accepted_at
    await this.tg.send(chatId, this.termsText(lang), {
      reply_markup:
        askAccept || !accepted ? { inline_keyboard: [[{ text: L(lang, '✅ Принимаю условия', '✅ I accept the terms'), callback_data: next === 'buy' ? 'terms:accept' : `terms:accept:${next}` }]] } : undefined
    })
  }

  private rewardsText(lang: Lang): string {
    const r = this.svc.cfg.donationRewards
    if (!r.length) return ''
    return L(
      lang,
      `🎁 В благодарность — серверы в подарок (по сумме всех ваших донатов): ${r.map((x) => `от ${x.stars} ⭐ → +${x.servers}`).join(', ')}.`,
      `🎁 As a thank-you — gift servers (by the total of your donations): ${r.map((x) => `${x.stars} ⭐+ → +${x.servers}`).join(', ')}.`
    )
  }

  private async donateMenu(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    if (!this.donationsOn) return this.help(from, chatId)
    const tgu = this.user(from)
    if (tgu.banned) return void (await this.tg.send(chatId, L(lang, '⛔ Аккаунт заблокирован.', '⛔ This account is banned.')))
    if (!tgu.terms_accepted_at) return this.terms(from, chatId, true, 'donate')
    const total = this.svc.donatedStars(tgu.id)
    const rank = rankOf(total)
    const ranks = [...RANKS].reverse().map((r) => `${r.emoji} ${L(lang, r.ru, r.en)} — ${r.stars === 1 ? L(lang, 'любой донат', 'any donation') : L(lang, `от ${r.stars} ⭐`, `${r.stars} ⭐+`)}`)
    const amounts = this.svc.cfg.donations.map((n) => ({ text: `${n} ⭐`, callback_data: `don:${n}` }))
    const rows: { text: string; callback_data: string }[][] = []
    for (let i = 0; i < amounts.length; i += 3) rows.push(amounts.slice(i, i + 3))
    rows.push([{ text: L(lang, '🏆 Стена спонсоров', '🏆 Supporters wall'), callback_data: 'menu:thanks' }])
    await this.tg.send(
      chatId,
      L(
        lang,
        `💚 <b>Поддержать BlockPilot</b>\n\nПрограмма бесплатная и останется такой: все функции работают без оплаты. Донат — добровольная помощь на развитие, сервер для облака и новые фичи.\n\n` +
          `${this.rewardsText(lang)}\n\n<b>Звания</b> (видны в /status и на стене спонсоров /thanks):\n${ranks.join('\n')}\n\n` +
          (total ? `Вы уже поддержали проект на <b>${total} ⭐</b>${rank ? ` — ${rankName(rank, lang)}` : ''}. Спасибо!\n\n` : '') +
          `Выберите сумму:`,
        `💚 <b>Support BlockPilot</b>\n\nThe app is free and will stay free: every feature works without paying. A donation is voluntary help for development, the cloud server and new features.\n\n` +
          `${this.rewardsText(lang)}\n\n<b>Ranks</b> (shown in /status and on the supporters wall /thanks):\n${ranks.join('\n')}\n\n` +
          (total ? `You have already supported the project with <b>${total} ⭐</b>${rank ? ` — ${rankName(rank, lang)}` : ''}. Thank you!\n\n` : '') +
          `Choose an amount:`
      ),
      { reply_markup: { inline_keyboard: rows } }
    )
  }

  private async thanks(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    const { rows, hidden } = this.svc.supporters(20)
    const name = (r: { first_name: string | null; username: string | null }) => esc(r.first_name || (r.username ? '@' + r.username : L(lang, 'Игрок', 'Player')))
    const lines = rows.map((r, i) => `${i + 1}. ${rankOf(r.stars)?.emoji ?? '🌱'} ${name(r)} — ${r.stars} ⭐`)
    const mine = this.svc.donatedStars(tgu.id)
    const kb: { text: string; callback_data: string }[][] = []
    if (mine) kb.push([tgu.show_on_wall ? { text: L(lang, '🙈 Убрать меня со стены', '🙈 Hide me from the wall'), callback_data: 'wall:off' } : { text: L(lang, '🏆 Показать меня на стене', '🏆 Show me on the wall'), callback_data: 'wall:on' }])
    if (this.donationsOn) kb.push([{ text: L(lang, '💚 Поддержать проект', '💚 Support the project'), callback_data: 'menu:donate' }])
    await this.tg.send(
      chatId,
      L(lang, '🏆 <b>Стена спонсоров BlockPilot</b>\n\n', '🏆 <b>BlockPilot supporters wall</b>\n\n') +
        (lines.length ? lines.join('\n') : L(lang, 'Пока пусто — станьте первым! /donate', 'Empty so far — be the first! /donate')) +
        (hidden ? L(lang, `\n\n…и ещё ${hidden} анонимных спонсоров. Спасибо всем!`, `\n\n…and ${hidden} anonymous supporters. Thank you all!`) : '') +
        (mine && !tgu.show_on_wall ? L(lang, '\n\nВы на стене не показаны: имя появится, только если вы сами нажмёте кнопку ниже.', '\n\nYou are not shown: your name appears only if you press the button below.') : ''),
      { reply_markup: kb.length ? { inline_keyboard: kb } : undefined }
    )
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
      `📊 Установок: ${s.installs} (активны за сутки: ${s.active24h}, за неделю: ${s.active7d})\nПривязано к Telegram: ${s.linked} · Забанено: ${s.banned}\nПлатежей: ${s.payments} · Звёзд: ${s.stars} ⭐ (из них донатов ${s.donations} на ${s.donatedStars} ⭐) · Приглашено друзей: ${s.referrals} · Подписок на откат: ${s.subscribers}\nАдминка: ${esc(this.svc.cfg.publicUrl)}/admin`,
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
    if (data === 'menu:donate') return this.donateMenu(q.from, chatId)
    if (data === 'menu:thanks') return this.thanks(q.from, chatId)
    if (data === 'menu:rollback') return this.rollbackMenu(q.from, chatId)
    if (data === 'sub:cancel' || data === 'sub:resume') return this.setRenewal(q.from, chatId, data === 'sub:cancel')
    if (data === 'wall:on' || data === 'wall:off') {
      this.user(q.from)
      if (this.svc.donatedStars(q.from.id) > 0) this.svc.setWall(q.from.id, data === 'wall:on')
      return this.thanks(q.from, chatId)
    }
    if (data === 'terms:accept' || data === 'terms:accept:donate' || data === 'terms:accept:rollback') {
      this.user(q.from)
      this.svc.db.sql.prepare('UPDATE tg_users SET terms_accepted_at = ? WHERE id = ?').run(Date.now(), q.from.id)
      this.svc.db.audit(`tg:${q.from.id}`, 'accept-terms', String(q.from.id))
      if (data === 'terms:accept:rollback') return this.rollbackMenu(q.from, chatId)
      return data === 'terms:accept:donate' ? this.donateMenu(q.from, chatId) : this.showPacks(q.from, chatId)
    }
    if (data.startsWith('don:')) {
      const stars = Number(data.slice(4))
      const tgu = this.user(q.from)
      if (!this.svc.cfg.donations.includes(stars) || tgu.banned) return
      if (!tgu.terms_accepted_at) return this.terms(q.from, chatId, true, 'donate')
      await this.tg.call('sendInvoice', {
        chat_id: chatId,
        title: L(lang, `Поддержка BlockPilot — ${stars} ⭐`, `Support BlockPilot — ${stars} ⭐`),
        description: L(lang, 'Добровольное пожертвование на развитие BlockPilot. Программа остаётся бесплатной. Спасибо!', 'A voluntary donation for BlockPilot development. The app stays free. Thank you!'),
        payload: `donate:${q.from.id}:${stars}:${randomBytes(6).toString('hex')}`,
        currency: 'XTR',
        prices: [{ label: L(lang, 'Пожертвование', 'Donation'), amount: stars }]
      })
      return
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
    const [packId, tgId, amount] = q.invoice_payload.split(':')
    const tgu = this.svc.db.tgUser(q.from.id)
    let error = ''
    if (packId === 'donate') {
      const stars = Number(amount)
      if (Number(tgId) !== q.from.id || !this.svc.cfg.donations.includes(stars)) error = L(lang, 'Счёт недействителен, откройте /donate ещё раз', 'Invalid invoice, open /donate again')
      else if (q.currency !== 'XTR' || q.total_amount !== stars) error = L(lang, 'Сумма не совпадает, откройте /donate ещё раз', 'The amount does not match, open /donate again')
      else if (!tgu || tgu.banned) error = L(lang, 'Аккаунт заблокирован.', 'This account is banned.')
      else if (!tgu.terms_accepted_at) error = L(lang, 'Сначала примите условия: /terms', 'Accept the terms first: /terms')
      await this.tg.call('answerPreCheckoutQuery', error ? { pre_checkout_query_id: q.id, ok: false, error_message: error } : { pre_checkout_query_id: q.id, ok: true })
      return
    }
    if (packId === 'rollback') {
      const price = this.svc.cfg.rollbackStars
      if (!price || Number(tgId) !== q.from.id) error = L(lang, 'Счёт недействителен, откройте /rollback ещё раз', 'Invalid invoice, open /rollback again')
      else if (q.currency !== 'XTR' || q.total_amount !== price) error = L(lang, 'Цена изменилась, откройте /rollback ещё раз', 'The price changed, open /rollback again')
      else if (!tgu || tgu.banned) error = L(lang, 'Аккаунт заблокирован.', 'This account is banned.')
      else if (!tgu.terms_accepted_at) error = L(lang, 'Сначала примите условия: /terms', 'Accept the terms first: /terms')
      await this.tg.call('answerPreCheckoutQuery', error ? { pre_checkout_query_id: q.id, ok: false, error_message: error } : { pre_checkout_query_id: q.id, ok: true })
      return
    }
    const pack = this.svc.pack(packId)
    if (!pack || Number(tgId) !== q.from.id) error = L(lang, 'Счёт недействителен, запросите новый: /buy', 'Invalid invoice, request a new one: /buy')
    else if (q.currency !== 'XTR' || q.total_amount !== pack.stars) error = L(lang, 'Цена изменилась, запросите новый счёт: /buy', 'The price changed, request a new invoice: /buy')
    else if (!tgu || tgu.banned) error = L(lang, 'Аккаунт заблокирован.', 'This account is banned.')
    else if (!tgu.terms_accepted_at) error = L(lang, 'Сначала примите условия: /terms', 'Accept the terms first: /terms')
    await this.tg.call('answerPreCheckoutQuery', error ? { pre_checkout_query_id: q.id, ok: false, error_message: error } : { pre_checkout_query_id: q.id, ok: true })
  }

  private async onPaid(from: TgUser, chatId: number, p: NonNullable<NonNullable<TgUpdate['message']>['successful_payment']>): Promise<void> {
    const lang = langOf(from)
    const [packId, tgId] = p.invoice_payload.split(':')
    if (packId === 'donate') return this.onDonated(from, chatId, p)
    if (packId === 'rollback') return this.onSubscribed(from, chatId, p)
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

  private async onDonated(from: TgUser, chatId: number, p: NonNullable<NonNullable<TgUpdate['message']>['successful_payment']>): Promise<void> {
    const lang = langOf(from)
    const tgId = Number(p.invoice_payload.split(':')[1])
    if (tgId !== from.id || p.currency !== 'XTR' || !(p.total_amount > 0)) {
      await this.notifyAdmins(`⚠️ Неожиданный донат ${esc(p.telegram_payment_charge_id)} от ${from.id}: ${esc(p.invoice_payload)}`)
      return
    }
    const tgu = this.user(from)
    const before = this.svc.donatedStars(from.id)
    const slotsBefore = this.svc.donorServersOf(from.id)
    if (!this.svc.recordDonation(p.telegram_payment_charge_id, from.id, p.total_amount)) return
    const total = this.svc.donatedStars(from.id)
    const rank = rankOf(total)
    const newRank = rank && rank !== rankOf(before)
    const gift = this.svc.donorServersOf(from.id) - slotsBefore
    const next = RANKS.filter((r) => r.stars > total).pop()
    const lines = [
      L(lang, `💚 Спасибо за поддержку! Получено ${p.total_amount} ⭐, всего от вас — ${total} ⭐.`, `💚 Thank you for the support! Received ${p.total_amount} ⭐, ${total} ⭐ from you in total.`),
      newRank ? L(lang, `🏅 Новое звание: <b>${rankName(rank, lang)}</b>`, `🏅 New rank: <b>${rankName(rank, lang)}</b>`) : '',
      gift > 0 ? L(lang, `🎁 В подарок: +${gift} к лимиту серверов.\n`, `🎁 Gift: +${gift} to your server limit.\n`) + this.limitText(from.id, lang) : '',
      next ? L(lang, `До звания ${rankName(next, lang)} — ещё ${next.stars - total} ⭐.`, `${next.stars - total} ⭐ more to ${rankName(next, lang)}.`) : ''
    ].filter(Boolean)
    await this.tg.send(chatId, lines.join('\n\n'), {
      reply_markup: tgu.show_on_wall ? undefined : { inline_keyboard: [[{ text: L(lang, '🏆 Показать меня на стене спонсоров', '🏆 Show me on the supporters wall'), callback_data: 'wall:on' }]] }
    })
    await this.notifyAdmins(`💚 Донат ${p.total_amount} ⭐ от ${esc(from.username ? '@' + from.username : String(from.id))} (всего ${total} ⭐)`)
  }

  // ------------------------------------------------------------------ player rollback subscription

  private async rollbackMenu(from: TgUser, chatId: number): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    if (!this.rollbackOn) return this.help(from, chatId)
    if (tgu.banned) return void (await this.tg.send(chatId, L(lang, '⛔ Аккаунт заблокирован.', '⛔ This account is banned.')))
    const price = this.svc.cfg.rollbackStars
    const slots = this.svc.cfg.subscriptionServers
    const about = L(
      lang,
      `⭐ <b>${this.subName(lang)}</b> — ${price} ⭐ в месяц\n\n` +
        `⏪ <b>Откат игрока.</b> Друг умер в лаве с незеритом или его обокрали? BlockPilot достаёт из бэкапа его инвентарь, эндер-сундук, опыт и место и возвращает только ему.\n` +
        `🗺 <b>Откат участка.</b> Загриферили базу? Возвращаем из бэкапа кусок мира, остальной мир не трогаем.\n` +
        `🔎 <b>Где пропали вещи.</b> Лента по всем бэкапам: когда и что исчезло у игрока.\n` +
        `💬 <b>Чат-мост.</b> Чат игры приходит в ваш Telegram-чат, а сообщения из чата видны в игре.` +
        (slots ? `\n🖥 <b>+${slots}</b> к лимиту серверов, пока подписка оплачена.` : '') +
        `\n\nСмотреть бэкапы и всё остальное в BlockPilot — бесплатно.`,
      `⭐ <b>${this.subName(lang)}</b> — ${price} ⭐ a month\n\n` +
        `⏪ <b>Player rollback.</b> A friend died in lava with netherite or got robbed? BlockPilot takes their inventory, ender chest, XP and position from a backup and returns them to that player only.\n` +
        `🗺 <b>Area rollback.</b> Base griefed? Take a piece of the world back from a backup, leave the rest as is.\n` +
        `🔎 <b>Where did the items go.</b> A timeline over all backups: when and what a player lost.\n` +
        `💬 <b>Chat bridge.</b> Game chat comes to your Telegram chat, and messages from the chat show in the game.` +
        (slots ? `\n🖥 <b>+${slots}</b> to your server limit while the subscription is paid.` : '') +
        `\n\nViewing backups and everything else in BlockPilot stay free.`
    )
    const active = !!tgu.rollback_until && tgu.rollback_until > Date.now()
    if (active && !this.svc.hasPaidSubscription(tgu.id)) {
      await this.tg.send(chatId, about + '\n' + this.rollbackLine(tgu, lang))
      return
    }
    if (active) {
      const button = tgu.rollback_canceled
        ? { text: L(lang, '🔁 Включить автопродление', '🔁 Turn auto-renewal on'), callback_data: 'sub:resume' }
        : { text: L(lang, '✖️ Отменить автопродление', '✖️ Cancel auto-renewal'), callback_data: 'sub:cancel' }
      await this.tg.send(chatId, about + '\n' + this.rollbackLine(tgu, lang), { reply_markup: { inline_keyboard: [[button]] } })
      return
    }
    if (!tgu.terms_accepted_at) return this.terms(from, chatId, true, 'rollback')
    const linked = this.svc.installsOf(tgu.id).length
    const warn = linked
      ? ''
      : L(lang, '\n\n⚠️ К этому Telegram ещё не привязан BlockPilot. Подписка заработает после привязки (Настройки → Аккаунт).', '\n\n⚠️ No BlockPilot is linked to this Telegram yet. The subscription works once you link one (Settings → Account).')
    const url = await this.tg.call<string>('createInvoiceLink', {
      title: this.subName(lang),
      description:
        L(lang, 'Откат игрока и участков мира, история вещей, чат-мост с Telegram', 'Player and area rollback, item history, Telegram chat bridge') +
        (slots ? L(lang, ` и +${slots} к лимиту серверов`, ` and +${slots} to the server limit`) : '') +
        L(lang, '. Продлевается каждые 30 дней, отмена в любой момент.', '. Renews every 30 days, cancel any time.'),
      payload: `rollback:${tgu.id}:${randomBytes(6).toString('hex')}`,
      currency: 'XTR',
      prices: [{ label: L(lang, '30 дней', '30 days'), amount: price }],
      subscription_period: SUBSCRIPTION_PERIOD_S
    })
    await this.tg.send(chatId, about + warn, { reply_markup: { inline_keyboard: [[{ text: L(lang, `Оформить за ${price} ⭐`, `Subscribe for ${price} ⭐`), url }]] } })
  }

  private async setRenewal(from: TgUser, chatId: number, cancel: boolean): Promise<void> {
    const lang = langOf(from)
    const tgu = this.user(from)
    const charge = this.svc.latestSubscriptionCharge(tgu.id)
    if (!charge || !tgu.rollback_until || tgu.rollback_until <= Date.now()) return this.rollbackMenu(from, chatId)
    await this.tg.call('editUserStarSubscription', { user_id: tgu.id, telegram_payment_charge_id: charge, is_canceled: cancel })
    this.svc.setRollbackCanceled(tgu.id, cancel)
    const until = day(tgu.rollback_until)
    await this.tg.send(
      chatId,
      cancel
        ? L(lang, `Автопродление выключено. Откат работает до ${until}.`, `Auto-renewal is off. Rollback works until ${until}.`)
        : L(lang, `Автопродление снова включено. Следующее списание — ${until}.`, `Auto-renewal is back on. Next charge: ${until}.`)
    )
  }

  private async onSubscribed(from: TgUser, chatId: number, p: NonNullable<NonNullable<TgUpdate['message']>['successful_payment']>): Promise<void> {
    const lang = langOf(from)
    const tgId = Number(p.invoice_payload.split(':')[1])
    if (tgId !== from.id || p.currency !== 'XTR' || !(p.total_amount > 0)) {
      await this.notifyAdmins(`⚠️ Неожиданная подписка ${esc(p.telegram_payment_charge_id)} от ${from.id}: ${esc(p.invoice_payload)}`)
      return
    }
    this.user(from)
    const expiresAt = p.subscription_expiration_date ? p.subscription_expiration_date * 1000 : Date.now() + SUBSCRIPTION_PERIOD_S * 1000
    if (!this.svc.recordSubscription(p.telegram_payment_charge_id, from.id, p.total_amount, expiresAt)) return
    const renewal = !!p.is_recurring && !p.is_first_recurring
    await this.tg.send(
      chatId,
      renewal
        ? L(lang, `⏪ Подписка «${this.subName(lang)}» продлена до ${day(expiresAt)}.`, `⏪ “${this.subName(lang)}” renewed until ${day(expiresAt)}.`)
        : L(
            lang,
            `🎉 Подписка BlockPilot+ оформлена до ${day(expiresAt)} и продлится сама.\n\n` + this.limitText(from.id, lang) + `\n\nВ BlockPilot: игрок → «Откат из бэкапа», вкладка «Бэкапы» → «Участок», Настройки → Telegram → «Чат-мост». Если там ещё замок, нажмите «Я оформил» или «Обновить» в Настройки → Аккаунт.`,
            `🎉 BlockPilot+ is active until ${day(expiresAt)} and renews automatically.\n\n` + this.limitText(from.id, lang) + `\n\nIn BlockPilot: a player → “Rollback from a backup”, the Backups tab → “Area”, Settings → Telegram → “Chat bridge”. If it is still locked, press “I subscribed” or “Refresh” in Settings → Account.`
          )
    )
    await this.notifyAdmins(`⏪ ${renewal ? 'Продление' : 'Подписка'} ${p.total_amount} ⭐ от ${esc(from.username ? '@' + from.username : String(from.id))} до ${day(expiresAt)}`)
  }

  /** Tells the user about a gift from the admin (best effort). */
  async notifyGrant(tgId: number, until: number): Promise<void> {
    const u = this.svc.db.tgUser(tgId)
    if (!u) return
    const lang: Lang = 'ru'
    await this.tg
      .send(tgId, L(lang, `🎁 Вам подарили <b>BlockPilot+</b> до ${day(until)}!\n\nОткат игрока и участков мира, история вещей, чат-мост с Telegram и +${this.svc.cfg.subscriptionServers} к лимиту серверов. В BlockPilot нажмите «Обновить» в Настройки → Аккаунт.`, `🎁 You got <b>BlockPilot+</b> as a gift until ${day(until)}!`))
      .catch(() => undefined)
  }

  /** Used by the admin panel. */
  async refund(chargeId: string, actor: string): Promise<void> {
    const p = this.svc.db.sql.prepare('SELECT * FROM payments WHERE charge_id = ?').get(chargeId) as { tg_user_id: number; refunded_at: number | null } | undefined
    if (!p) throw new Error('payment not found')
    if (p.refunded_at) throw new Error('already refunded')
    // a gift from the admin was never a Telegram payment: there is nothing to send back
    if (chargeId.startsWith('grant:')) return void this.svc.markRefunded(chargeId, actor)
    await this.tg.call('refundStarPayment', { user_id: p.tg_user_id, telegram_payment_charge_id: chargeId })
    this.svc.markRefunded(chargeId, actor)
  }
}
