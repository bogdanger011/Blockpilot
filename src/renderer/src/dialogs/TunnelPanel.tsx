// playit.gg tunnel panel and an external link button, shared by ConnectDialog and ConnectWizard.
import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, Copy, ExternalLink, Loader2 } from 'lucide-react'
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

/** Addresses that playit.gg hands out (a tunnel set up by hand elsewhere has another one). */
export const isPlayitAddress = (a?: string): boolean => /\.(joinmc\.link|ply\.gg|playit\.gg)(:\d+)?$/i.test(a ?? '')

const AGENTS_URL = 'https://playit.gg/account/agents'

/** "Computer limit reached": what it means and how to get past it, in plain words. */
function LimitHelp({ onOtherAccount }: { onOtherAccount: () => void }) {
  return (
    <div className="rounded-lg border border-warn/35 bg-warn/8 p-2.5">
      <div className="font-semibold text-ink">{t("В аккаунте playit.gg кончились места для компьютеров")}</div>
      <div className="mt-0.5 text-[11.5px] leading-relaxed">{t("В одном аккаунте может быть только несколько компьютеров. Место обычно занимает старая привязка: прошлая попытка или отдельная программа playit. Платить не нужно, хватит освободить место:")}</div>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[11.5px] leading-relaxed">
        <li>{t("Откройте список компьютеров и удалите старые. Самый новый оставьте — это BlockPilot.")}</li>
        <li>{t("Вернитесь сюда и подождите около минуты: туннель включится сам.")}</li>
      </ol>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" icon={<ExternalLink className="size-3.5" />} onClick={() => void api.app.openExternal(AGENTS_URL)}>
          {t("Открыть список компьютеров")}
        </Button>
        <Button size="sm" onClick={onOtherAccount}>
          {t("Войти в другой аккаунт")}
        </Button>
      </div>
      <div className="mt-1.5 text-[11px] text-ink-3">{t("Старый компьютер не удаляется? Выйдите из аккаунта на сайте playit.gg и нажмите «Войти в другой аккаунт».")}</div>
    </div>
  )
}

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
  const online = useApp((s) => s.servers.find((x) => x.config.id === id)?.state.status) === 'online'
  // one tunnel at a time: it may lead to another server of this computer
  const mine = !!st && (st.port === undefined || st.port === port)
  const running = st?.state === 'running'
  const busy = st?.state === 'claiming' || st?.state === 'downloading' || st?.state === 'starting'
  const start = async () => setSt((await run(() => api.network.tunnelStart(id))) ?? st)
  const unlink = async (): Promise<boolean> => {
    const next = await run(() => api.network.tunnelUnlink())
    if (next) setSt(next)
    return !!next
  }
  const copy = (a: string) => {
    copyText(a)
    toast('success', t("Адрес скопирован"), a)
  }
  return (
    <div className="space-y-2.5 text-[12px] text-ink-2">
      <p>{t("playit.gg бесплатно даёт серверу адрес в интернете, даже если провайдер не даёт открыть порт (CGNAT). Ваш домашний IP друзьям не виден, ставить им ничего не нужно.")}</p>

      {running && !mine && <p className="text-warn">{t("Сейчас туннель ведёт на другой сервер (порт {0}). Включите его здесь, чтобы он вёл на этот.", st.port ?? '')}</p>}

      {/* the address is shown once the server has really answered at it */}
      {running && mine && st.check === 'server-off' && (
        <div className="flex items-center gap-2 rounded-lg border border-info/30 bg-info/8 p-2.5">
          <span className="flex-1">{t("Туннель включён, но сервер не запущен. Запустите его — BlockPilot проверит адрес и покажет его здесь.")}</span>
          {!online && (
            <Button size="sm" variant="primary" onClick={() => void run(() => api.servers.start(id))}>
              {t("Запустить")}
            </Button>
          )}
        </div>
      )}
      {running && mine && (st.check === 'checking' || !st.check) && (
        <div className="flex items-center gap-2 rounded-lg border border-line-soft p-2.5">
          <Loader2 className="size-3.5 animate-spin text-info" />
          {t("Туннель включён. Проверяем, что сервер отвечает по новому адресу…")}
        </div>
      )}
      {running && mine && st.check === 'no-answer' && (
        <div className="rounded-lg border border-warn/35 bg-warn/8 p-2.5">
          <div className="font-semibold text-ink">{t("Адрес пока не отвечает")}</div>
          <div className="mt-0.5 text-[11.5px] leading-relaxed">{t("Туннель включён, но по адресу {0} сервер ещё не отвечает. Новый адрес иногда начинает работать через несколько минут: BlockPilot проверяет сам, ничего нажимать не нужно.", st.addresses[0] ?? '')}</div>
        </div>
      )}

      {running && mine && st.check === 'ok' && st.addresses.length > 0 && (
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 text-brand">
            <CheckCircle2 className="size-3.5" />
            {t("Проверено: сервер отвечает по этому адресу.")}
          </p>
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

      {st?.state === 'starting' && st.problem === 'limit' && (
        <LimitHelp
          onOtherAccount={async () => {
            if (await unlink()) await start()
          }}
        />
      )}
      {st?.state === 'starting' && st.problem === 'network' && <p className="text-warn">{t("Нет связи с playit.gg, пробуем снова. Если не проходит, проверьте интернет, VPN и антивирус.")}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {(running && mine) || busy ? (
          <Button size="sm" onClick={async () => setSt((await run(() => api.network.tunnelStop())) ?? st)}>
            {busy ? t("Отменить") : t("Выключить туннель")}
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={() => void start()}>
            {st?.linked ? t("Включить туннель") : t("Подключить playit.gg и включить")}
          </Button>
        )}
        <span className="text-[11px] text-ink-3">
          {st?.state === 'downloading'
            ? t("Скачиваем агент playit…")
            : st?.state === 'starting'
              ? st.problem ? t("Ждём playit.gg…") : t("Создаём туннель на порт {0}…", st.port ?? port)
              : st?.state === 'error'
                ? st.error
                : st?.state === 'off'
                  ? st.linked ? t("Компьютер привязан к playit.gg") : t("Туннель выключен")
                  : ''}
        </span>
        {busy && <Loader2 className="size-3.5 animate-spin text-ink-3" />}
        {st?.linked && (st.state === 'off' || st.state === 'error') && (
          <button
            className="text-[11px] text-ink-3 hover:text-danger-ink"
            onClick={async () => {
              if (!(await useApp.getState().confirm({ title: t("Отвязать компьютер от playit.gg?"), message: t("BlockPilot забудет привязку, но в аккаунте playit.gg компьютер останется и будет занимать место. Удалите его и там: playit.gg → Account → Agents."), confirmLabel: t("Отвязать") })).ok) return
              await unlink()
            }}
          >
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
            className="h-8 flex-1 rounded-lg border border-line bg-input px-2.5 font-mono text-[12px] focus:border-brand/60 focus:outline-none"
          />
          <Button size="sm" onClick={async () => (await run(() => api.network.setTunnelAddress(id, manual.trim()))) !== undefined && toast('success', manual.trim() ? t("Адрес туннеля сохранён") : t("Адрес туннеля убран"))}>
            {t("Сохранить")}
          </Button>
        </div>
      )}
      {st && st.lines.length > 0 && (
        <details className="text-[11px] text-ink-3">
          <summary className="cursor-pointer">{t("Вывод агента")}</summary>
          <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-deep p-2 font-mono whitespace-pre-wrap">{st.lines.slice(-20).join('\n')}</pre>
        </details>
      )}
    </div>
  )
}
