// Settings → «Уведомления в Telegram»: own bot token, chat link, which events to send.
import { useEffect, useState } from 'react'
import { BellRing, Link2, Send } from 'lucide-react'
import type { TelegramEvents, TelegramStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Input, Toggle } from '../components/ui'
import { t } from '@shared/i18n'
import { PlusLock, usePlus } from '../components/PlusLock'

const EVENTS: { key: keyof TelegramEvents; label: string }[] = [
  { key: 'crash', label: t("Падения сервера и ошибки бэкапов") },
  { key: 'startStop', label: t("Запуск и остановка") },
  { key: 'players', label: t("Игроки зашли / вышли") },
  { key: 'backups', label: t("Готовые бэкапы") }
]

export function TelegramSection() {
  const [st, setSt] = useState<TelegramStatus | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)
  const plus = usePlus()
  useEffect(() => {
    void api.telegram.status().then(setSt)
    // the chat gets linked in Telegram — refresh while the dialog is open
    const h = setInterval(() => void api.telegram.status().then(setSt), 3000)
    return () => clearInterval(h)
  }, [])
  if (!st) return null
  return (
    <div className="rounded-xl border border-line-soft bg-card p-3">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        <BellRing className="size-4 text-ink-3" />
        {t("Уведомления в Telegram")}
      </div>
      {!st.configured ? (
        <div className="space-y-2 text-[12px] text-ink-2">
          <p className="text-ink-3">{t("Создайте своего бота у @BotFather (команда /newbot) и вставьте сюда токен. Бот будет писать, когда сервер упал или друг зашёл, а командами /status, /run, /stop можно управлять с телефона.")}</p>
          <div className="flex gap-2">
            <Input value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" type="password" />
            <Button
              variant="primary"
              loading={busy}
              disabled={!token.trim()}
              onClick={async () => {
                setBusy(true)
                const r = await run(() => api.telegram.setToken(token))
                setBusy(false)
                if (r) {
                  setSt(r)
                  setToken('')
                }
              }}
            >
              {t("Подключить")}
            </Button>
          </div>
          <button className="text-[11.5px] text-brand hover:underline" onClick={() => void api.app.openExternal('https://t.me/BotFather')}>
            {t("Открыть @BotFather")}
          </button>
        </div>
      ) : (
        <div className="space-y-2 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <span>
              {t("Бот")} <b>@{st.botUsername}</b> · {st.linked ? t("чат: {0}", st.chatTitle ?? '') : <span className="text-warn">{t("чат не привязан")}</span>}
            </span>
            <div className="flex gap-2">
              <Button size="sm" icon={<Link2 className="size-3.5" />} onClick={() => void run(() => api.telegram.link())}>
                {st.linked ? t("Привязать другой чат") : t("Привязать чат")}
              </Button>
              {st.linked && (
                <Button size="sm" icon={<Send className="size-3.5" />} onClick={() => void run(() => api.telegram.test(), t("Тестовое сообщение отправлено"))}>
                  {t("Тест")}
                </Button>
              )}
            </div>
          </div>
          {!st.linked && <p className="text-[11.5px] text-ink-3">{t("Нажмите «Привязать чат» — откроется Telegram, нажмите там «Start».")}</p>}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            {EVENTS.map((e) => (
              <label key={e.key} className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
                {e.label}
                <Toggle checked={st.events[e.key]} onChange={async (v) => setSt((await run(() => api.telegram.setEvents({ [e.key]: v }))) ?? st)} />
              </label>
            ))}
          </div>
          {st.linked && (
            <div className="rounded-lg border border-line px-3 py-2">
              <label className="flex items-center justify-between gap-2 text-[12px] text-ink">
                <span>
                  <b>{t("Чат-мост")}</b> <span className="text-ink-3">· {t("чат игры ↔ этот Telegram-чат")}</span>
                </span>
                {plus && <Toggle checked={st.bridge} onChange={async (v) => setSt((await run(() => api.telegram.setBridge(v))) ?? st)} />}
              </label>
              {plus ? (
                <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
                  {t("Сообщения игроков приходят в чат, а то, что пишут в чат, видно в игре на всех запущенных серверах. Если чат — группа, сделайте бота админом группы или выключите ему Privacy mode в @BotFather, иначе он не видит сообщения.")}
                </p>
              ) : (
                <div className="mt-2">
                  <PlusLock title={t("Чат-мост — в подписке")} />
                </div>
              )}
            </div>
          )}
          {st.error && <p className="text-[11px] text-danger-ink">{st.error}</p>}
          <button
            className="text-[11.5px] text-ink-3 hover:text-danger-ink"
            onClick={async () => {
              const r = await run(() => api.telegram.clear())
              if (r) {
                setSt(r)
                toast('success', t("Бот отключён"))
              }
            }}
          >
            {t("Отключить бота")}
          </button>
        </div>
      )}
    </div>
  )
}
