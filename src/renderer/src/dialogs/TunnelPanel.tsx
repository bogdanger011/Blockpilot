// playit.gg tunnel panel and an external link button, shared by ConnectDialog and ConnectWizard.
import { useEffect, useState, type ReactNode } from 'react'
import { Copy, ExternalLink, Loader2 } from 'lucide-react'
import type { TunnelStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button } from '../components/ui'
import { t } from '@shared/i18n'

export const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <button className="inline-flex items-center gap-0.5 text-brand hover:underline" onClick={() => void api.app.openExternal(href)}>
    {children}
    <ExternalLink className="size-3" />
  </button>
)

/** playit.gg tunnel: link this computer once in the browser, then the agent and the tunnel are set up automatically. */
export function TunnelPanel({ id, port, saved }: { id: string; port: number; saved?: string }) {
  const [st, setSt] = useState<TunnelStatus | null>(null)
  const [manual, setManual] = useState(saved ?? '')
  const [showManual, setShowManual] = useState(false)
  const toast = useApp((s) => s.toast)
  useEffect(() => {
    void api.network.tunnelStatus().then(setSt)
    return api.on('tunnel', setSt)
  }, [])
  const busy = st?.state === 'claiming' || st?.state === 'downloading' || st?.state === 'starting'
  const copy = (a: string) => {
    copyText(a)
    toast('success', t("Адрес скопирован"), a)
  }
  return (
    <div className="space-y-2.5 text-[12px] text-ink-2">
      <p>{t("playit.gg бесплатно даёт серверу адрес в интернете, даже если провайдер не даёт открыть порт (CGNAT). Ваш домашний IP друзьям не виден, ставить им ничего не нужно.")}</p>

      {st?.state === 'running' && st.addresses.length > 0 && (
        <div className="space-y-1.5">
          {st.addresses.map((a) => (
            <div key={a} className="flex items-center gap-2 rounded-lg border border-brand/30 bg-brand/8 px-3 py-2">
              <span className="text-[11px] text-ink-3">{a === st.bedrockAddress ? t("Bedrock (экспериментально)") : 'Java'}</span>
              <span className="flex-1 font-mono text-[13px] font-semibold text-ink">{a}</span>
              <button className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" title={t("Скопировать")} onClick={() => copy(a)}>
                <Copy className="size-3.5" />
              </button>
            </div>
          ))}
          <p className="text-[11px] text-ink-3">{t("Дайте этот адрес друзьям. Туннель работает, пока запущены BlockPilot и сервер.")}</p>
          {st.accountStatus === 'guest' && <p className="text-[11px] text-warn">{t("Сейчас это гостевой аккаунт playit.gg — зарегистрируйтесь на сайте, чтобы адрес сохранился навсегда.")}</p>}
        </div>
      )}

      {st?.state === 'claiming' && (
        <div className="rounded-lg border border-info/30 bg-info/8 p-2.5">
          <div className="font-semibold text-ink">{t("Подтвердите на сайте playit.gg")}</div>
          <div className="text-[11.5px] text-ink-3">{t("Страница открылась в браузере: войдите (можно гостем) и нажмите «Accept». Дальше BlockPilot всё настроит сам.")}</div>
          {st.claimUrl && (
            <Button size="sm" className="mt-1.5" icon={<ExternalLink className="size-3.5" />} onClick={() => void api.app.openExternal(st.claimUrl!)}>
              {t("Открыть страницу ещё раз")}
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {st?.state === 'running' || busy ? (
          <Button size="sm" onClick={async () => setSt((await run(() => api.network.tunnelStop())) ?? st)}>
            {busy ? t("Отменить") : t("Выключить туннель")}
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={async () => setSt((await run(() => api.network.tunnelStart(id))) ?? st)}>
            {st?.linked ? t("Включить туннель") : t("Подключить playit.gg и включить")}
          </Button>
        )}
        <span className="text-[11px] text-ink-3">
          {st?.state === 'downloading'
            ? t("Скачиваем агент playit…")
            : st?.state === 'starting'
              ? t("Создаём туннель на порт {0}…", port)
              : st?.state === 'error'
                ? st.error
                : st?.state === 'off'
                  ? st.linked ? t("Компьютер привязан к playit.gg") : t("Туннель выключен")
                  : ''}
        </span>
        {busy && <Loader2 className="size-3.5 animate-spin text-ink-3" />}
        {st?.linked && st.state === 'off' && (
          <button className="text-[11px] text-ink-3 hover:text-[#fca5a5]" onClick={async () => setSt((await run(() => api.network.tunnelUnlink())) ?? st)}>
            {t("Отвязать")}
          </button>
        )}
      </div>

      <button className="text-[11px] text-ink-3 hover:text-ink-2" onClick={() => setShowManual(!showManual)}>
        {showManual ? '▾' : '▸'} {t("Ввести адрес туннеля вручную (если настроили его сами)")}
      </button>
      {showManual && (
        <div className="flex items-center gap-2">
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder={t("Адрес туннеля, например name.joinmc.link")}
            className="h-8 flex-1 rounded-lg border border-line bg-[#14171c] px-2.5 font-mono text-[12px] focus:border-brand/60 focus:outline-none"
          />
          <Button size="sm" onClick={async () => (await run(() => api.network.setTunnelAddress(id, manual.trim()))) !== undefined && toast('success', manual.trim() ? t("Адрес туннеля сохранён") : t("Адрес туннеля убран"))}>
            {t("Сохранить")}
          </Button>
        </div>
      )}
      {st && st.lines.length > 0 && (
        <details className="text-[11px] text-ink-3">
          <summary className="cursor-pointer">{t("Вывод агента")}</summary>
          <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-[#0f1115] p-2 font-mono whitespace-pre-wrap">{st.lines.slice(-20).join('\n')}</pre>
        </details>
      )}
    </div>
  )
}
