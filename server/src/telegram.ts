// Tiny Telegram Bot API client (fetch-based).
export interface TgUser {
  id: number
  is_bot?: boolean
  first_name?: string
  username?: string
  language_code?: string
}

export interface TgUpdate {
  update_id: number
  message?: {
    message_id: number
    from?: TgUser
    chat: { id: number; type: string }
    text?: string
    successful_payment?: {
      currency: string
      total_amount: number
      invoice_payload: string
      telegram_payment_charge_id: string
      provider_payment_charge_id?: string
      /** Star subscriptions: when the paid period ends (unix seconds). */
      subscription_expiration_date?: number
      is_recurring?: boolean
      is_first_recurring?: boolean
    }
  }
  callback_query?: { id: string; from: TgUser; data?: string; message?: { chat: { id: number }; message_id: number } }
  pre_checkout_query?: { id: string; from: TgUser; currency: string; total_amount: number; invoice_payload: string }
}

export class TelegramApi {
  constructor(
    private base: string,
    private token: string
  ) {}

  get enabled(): boolean {
    return !!this.token
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 35_000): Promise<T> {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: ctrl.signal
      })
      const data = (await res.json()) as { ok: boolean; result?: T; description?: string }
      if (!data.ok) throw new Error(`Telegram ${method}: ${data.description ?? res.status}`)
      return data.result as T
    } finally {
      clearTimeout(t)
    }
  }

  send(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    return this.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra })
  }
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
