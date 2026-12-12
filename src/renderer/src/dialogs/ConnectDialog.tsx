// "Connect friends": the guided wizard (ConnectWizard) by default; "Details" keeps the full view — addresses,
// a checklist (server, firewall, router/UPnP, NAT type, check from the internet), a verdict and the fallbacks.
import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Package, Smartphone, ChevronDown, ChevronRight, Copy, ExternalLink, Globe2, Home, Laptop, Loader2, Network, RefreshCw, Router, Share2, ShieldCheck, Wifi, XCircle } from 'lucide-react'
import type { BedrockStatus, ExternalCheck, NetworkReport, TunnelStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, Modal, Segmented, Toggle, cx } from '../components/ui'
import { ConnectWizard } from './ConnectWizard'
import { dateLocale, t } from '@shared/i18n'
import { isModdedServer } from '@shared/minecraft'
import { routerGuide } from '@shared/routers'

type RowState = 'ok' | 'warn' | 'bad' | 'idle' | 'loading'

const STATE_ICON: Record<RowState, ReactNode> = {
  ok: <CheckCircle2 className="size-4 text-brand" />,
  warn: <AlertTriangle className="size-4 text-warn" />,
  bad: <XCircle className="size-4 text-danger" />,
  idle: <span className="block size-4 rounded-full border-2 border-line" />,
  loading: <Loader2 className="size-4 animate-spin text-info" />
}

function Row({ state, title, text, action }: { state: RowState; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      <div className="mt-0.5">{STATE_ICON[state]}</div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium">{title}</div>
        {text && <div className="mt-0.5 text-[11.5px] leading-snug text-ink-3">{text}</div>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  )
}

function AddressCard({ icon, label, value, note, tone = 'default' }: { icon: ReactNode; label: string; value: string; note?: string; tone?: 'default' | 'good' | 'muted' }) {
  const toast = useApp((s) => s.toast)
  return (
    <div className={cx('rounded-xl border p-3', tone === 'good' ? 'border-brand/40 bg-brand/8' : 'border-line-soft bg-[#171a20]')}>
      <div className="flex items-center gap-1.5 text-[11px] text-ink-3">
        {icon}
        {label}
      </div>
      <div className="mt-1 flex items-center gap-2">
        <span className={cx('min-w-0 flex-1 truncate font-mono text-[14px] font-semibold', tone === 'muted' && 'text-ink-3')}>{value}</span>
        <button
          className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink"
          title={t("Скопировать")}
          onClick={() => {
            copyText(value)
            toast('success', t("Адрес скопирован"), value)
          }}
        >
          <Copy className="size-3.5" />
        </button>
      </div>
      {note && <div className="mt-0.5 text-[10.5px] text-ink-3">{note}</div>}
    </div>
  )
}

/** Modded server: a ready modpack for the friend, so they join with exactly the same mods. */
function FriendPackCard({ id, address }: { id: string; address: string }) {
  const [busy, setBusy] = useState(false)
  const toast = useApp((s) => s.toast)
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line-soft bg-[#171a20] p-3">
      <Package className="size-5 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">{t("Сборка для друга")}</div>
        <div className="text-[11.5px] text-ink-3">{t("Файл .mrpack с теми же модами, что на сервере. Друг открывает его в Modrinth App или Prism Launcher — и заходит без ошибок «Incompatible mods».")}</div>
      </div>
      <Button
        loading={busy}
        icon={<Package className="size-4" />}
        onClick={async () => {
          setBusy(true)
          const r = await run(() => api.servers.exportClientPack(id, address))
          setBusy(false)
          if (!r) return
          toast(
            'success',
            t("Сборка сохранена"),
            t("{0} модов по ссылкам Modrinth{1}. Отправьте файл другу: Modrinth App → «+» → «Импорт».", r.fromModrinth, r.bundled.length ? t(", {0} внутри файла", r.bundled.length) : '')
          )
          void api.app.showItemInFolder(r.path)
        }}
      >
        {t("Создать")}
      </Button>
    </div>
  )
}

/** Bedrock (phones, Windows 10/11 edition, consoles) via Geyser + Floodgate: one click, then the address. */
function BedrockCard({ id, hosts, running }: { id: string; hosts: { label: string; host: string }[]; running: boolean }) {
  const [st, setSt] = useState<BedrockStatus | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api.network.bedrockStatus(id).then(setSt, () => setSt(null))
  }, [id])
  if (!st) return null
  const ready = st.geyser && st.floodgate
  return (
    <div className="rounded-xl border border-line-soft bg-[#171a20] p-3">
      <div className="flex items-center gap-3">
        <Smartphone className="size-5 shrink-0 text-info" />
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold">
            {t("Друзья с телефона и Bedrock")}
            {ready && <span className="ml-2 text-[11px] font-normal text-brand">{t("включено ✓")}</span>}
          </div>
          <div className="text-[11.5px] text-ink-3">
            {!st.supported
              ? st.reason
              : ready
                ? running && st.configured
                  ? t("Geyser и Floodgate работают: Bedrock-игроки заходят без Java-аккаунта.")
                  : t("Geyser и Floodgate установлены — запустите (или перезапустите) сервер, чтобы они включились.")
                : t("Geyser + Floodgate: друзья с Minecraft на телефоне, планшете и Windows 10/11 смогут играть вместе с вами, без Java-аккаунта.")}
          </div>
        </div>
        {st.supported && !ready && (
          <Button
            variant="primary"
            loading={busy}
            disabled={running}
            title={running ? t("Сначала остановите сервер") : undefined}
            icon={<Smartphone className="size-4" />}
            onClick={async () => {
              setBusy(true)
              const r = await run(() => api.network.installBedrock(id), t("Bedrock включён — запустите сервер"))
              setBusy(false)
              if (r) setSt(r)
            }}
          >
            {t("Включить Bedrock")}
          </Button>
        )}
      </div>
      {ready && (
        <div className="mt-2.5 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {hosts.map((h) => (
              <AddressCard key={h.label} icon={<Smartphone className="size-3.5" />} label={h.label} value={`${h.host}`} note={t("Порт: {0} (TCP и UDP)", st.port)} />
            ))}
          </div>
          {st.outdated && (
            <div className="rounded-lg border border-warn/35 bg-warn/8 p-2 text-[11.5px] text-ink-2">
              {t("Для этой версии Minecraft есть только старый Geyser ({0}, актуальный — {1}). Телефоны с обновлённым Minecraft могут не зайти. Надёжнее всего Bedrock работает на сервере последней версии или на Paper.", st.outdated.installed, st.outdated.latest)}
            </div>
          )}
          <div className="text-[11px] leading-relaxed text-ink-3">
            {t("В Minecraft на телефоне: «Играть» → «Серверы» → «Добавить сервер» → адрес и порт {0}. Через интернет порт {0} нужно открыть по TCP и UDP (кнопка «Открыть порт» ниже откроет оба). Ник Bedrock-игрока на сервере начинается с точки, например .Steve. Xbox, PlayStation и Switch не умеют добавлять свои серверы без обходных способов.", st.port)}
          </div>
        </div>
      )}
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

function Collapsible({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="rounded-xl border border-line-soft">
      <button className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[12.5px] font-medium hover:bg-white/[0.02]" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown className="size-4 text-ink-3" /> : <ChevronRight className="size-4 text-ink-3" />}
        {title}
      </button>
      {open && <div className="border-t border-line-soft px-4 py-3 text-[12px] leading-relaxed text-ink-2 animate-fade-in">{children}</div>}
    </div>
  )
}

export const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <button className="inline-flex items-center gap-0.5 text-brand hover:underline" onClick={() => void api.app.openExternal(href)}>
    {children}
    <ExternalLink className="size-3" />
  </button>
)

export function ConnectDialog({ id }: { id: string }) {
  const close = () => useApp.getState().openDialog(null)
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const [report, setReport] = useState<NetworkReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [external, setExternal] = useState<ExternalCheck | null>(null)
  const [view, setView] = useState<'wizard' | 'details'>('wizard')
  const online = server?.state.status === 'online'

  const diagnose = async () => {
    setLoading(true)
    const r = await run(() => api.network.diagnose(id))
    if (r) setReport(r)
    setLoading(false)
  }
  useEffect(() => {
    void diagnose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const act = async (key: string, fn: () => Promise<NetworkReport>, ok?: string) => {
    setBusy(key)
    const r = await run(fn, ok)
    if (r) setReport(r)
    setBusy(null)
  }
  const checkExternal = async () => {
    setBusy('external')
    const r = await run(() => api.network.checkExternal(id))
    if (r) setExternal(r)
    setBusy(null)
  }

  const r = report
  const port = r?.port ?? server?.state.port ?? 25565
  const portSuffix = port === 25565 ? '' : `:${port}`
  const nat = r?.nat
  const impossible = nat === 'cgnat'

  // ---- verdict
  let verdict: { tone: 'good' | 'warn' | 'bad' | 'info'; title: string; text: ReactNode } | null = null
  if (r) {
    if (external?.reachable)
      verdict = { tone: 'good', title: t("Готово — друзья могут подключаться"), text: <>{t("Адрес для друзей:")} <span className="font-mono text-ink">{external.address.replace(/:25565$/, '')}</span>{t(". Сервер виден из интернета.")}</> }
    else if (impossible)
      verdict = {
        tone: 'bad',
        title: t("Открыть порт не получится: у провайдера CGNAT"),
        text: (
          <>
            {t("Провайдер выдал роутеру «серый» адрес")} <span className="font-mono">{r.upnp.wanIp}</span>{t(": один внешний IP делят много абонентов, и подключения из интернета до вашего роутера просто не доходят. Это не настраивается ни в программе, ни в роутере. Варианты — ниже, в разделе «Если открыть порт нельзя».")}
          </>
        )
      }
    else if (nat === 'double-nat')
      verdict = {
        tone: 'warn',
        title: t("Двойной NAT: перед роутером есть ещё одно устройство"),
        text: (
          <>
            {t("Роутер получил локальный адрес")} <span className="font-mono">{r.upnp.wanIp}</span> {t("— значит, он подключён через модем провайдера или второй роутер (или провайдер использует NAT). Порт нужно открыть и на том устройстве, либо перевести модем в режим моста. Если адрес выдаёт сам провайдер — это как CGNAT, смотрите варианты ниже.")}
          </>
        )
      }
    else if (nat === 'vpn')
      verdict = {
        tone: 'warn',
        title: t("Похоже, включён VPN или прокси"),
        text: <>{t("Интернет видит адрес")} {r.publicIp}{t(", а роутер —")} {r.upnp.wanIp}{t(". Выключите VPN на этом компьютере, иначе друзья будут стучаться не туда.")}</>
      }
    else if (external && !external.reachable && !external.error)
      verdict = {
        tone: 'warn',
        title: t("Сервер пока не виден из интернета"),
        text: r.upnp.mapped
          ? t("Порт на роутере открыт, но снаружи достучаться не удалось. Проверьте брандмауэр, антивирус, а также нет ли перед роутером модема провайдера. Иногда провайдеры блокируют входящие подключения — уточните в поддержке.")
          : t("Откройте порт на роутере (кнопкой выше или вручную по инструкции ниже) и проверьте ещё раз.")
      }
    else if (nat === 'public')
      verdict = { tone: 'info', title: t("У вас белый IP — сервер можно открыть для друзей"), text: r.upnp.mapped ? t("Порт уже открыт на роутере. Нажмите «Проверить», чтобы убедиться, что всё работает.") : t("Осталось открыть порт на роутере и проверить.") }
    else if (!r.upnp.available)
      verdict = {
        tone: 'info',
        title: t("Роутер не отвечает по UPnP"),
        text: t("Автоматически открыть порт не получится. Откройте его вручную по инструкции ниже (5 минут), затем нажмите «Проверить». Если на роутере увидите «серый» WAN-адрес — смотрите варианты без открытия порта.")
      }
  }

  const VERDICT_STYLE = {
    good: 'border-brand/40 bg-brand/10',
    warn: 'border-warn/35 bg-warn/8',
    bad: 'border-danger/35 bg-danger/8',
    info: 'border-info/30 bg-info/8'
  }
  const VERDICT_ICON = {
    good: <CheckCircle2 className="size-5 text-brand" />,
    warn: <AlertTriangle className="size-5 text-warn" />,
    bad: <XCircle className="size-5 text-danger" />,
    info: <Globe2 className="size-5 text-info" />
  }

  return (
    <Modal
      open
      onClose={close}
      width={760}
      icon={<Share2 className="size-4" />}
      title={t("Подключение для друзей")}
      subtitle={t("{0} · порт {1}{2}", server?.config.name ?? '', port, r?.bedrockPort ? ` · Bedrock (Geyser) UDP ${r.bedrockPort}` : '')}
    >
      {r && (
        <div className="mb-3.5">
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { value: 'wizard', label: t("Помощник") },
              { value: 'details', label: t("Подробно") }
            ]}
          />
        </div>
      )}
      {loading && !r ? (
        <div className="flex h-60 flex-col items-center justify-center gap-3 text-[12.5px] text-ink-3">
          <Loader2 className="size-5 animate-spin" />
          <div className="text-center leading-relaxed">
            {t("Сканирую сеть: ищу роутер, проверяю брандмауэр,")}
            <br />
            {t("узнаю, какой у вас интернет-адрес…")}
          </div>
        </div>
      ) : r && view === 'wizard' ? (
        <ConnectWizard id={id} report={r} setReport={setReport} rescan={() => void diagnose()} scanning={loading} />
      ) : r ? (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <AddressCard icon={<Laptop className="size-3.5" />} label={t("С этого компьютера")} value={`localhost${portSuffix}`} />
            <AddressCard icon={<Home className="size-3.5" />} label={t("Та же Wi‑Fi / домашняя сеть")} value={`${r.lanIp}${portSuffix}`} note={t("Работает без открытия портов")} />
            <AddressCard
              icon={<Globe2 className="size-3.5" />}
              label={t("Через интернет")}
              value={impossible ? t("недоступно (CGNAT)") : r.publicIp ? `${r.publicIp}${portSuffix}` : t("IP не определён")}
              note={external?.reachable ? t("Проверено: доступен ✓") : impossible ? t("Нужен туннель или VPN") : t("Нужен открытый порт")}
              tone={external?.reachable ? 'good' : impossible ? 'muted' : 'default'}
            />
          </div>
          {r.vpnAddresses.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {r.vpnAddresses.map((v) => (
                <AddressCard key={v.address} icon={<Network className="size-3.5" />} label={v.name} value={`${v.address}${portSuffix}`} note={t("Друг в той же сети {0} — порты не нужны", v.name)} />
              ))}
            </div>
          )}
          {server && (
            <BedrockCard
              id={id}
              running={!!server && server.state.status !== 'offline' && server.state.status !== 'crashed'}
              hosts={[
                { label: t("Та же Wi‑Fi"), host: r.lanIp },
                ...(r.publicIp && !impossible ? [{ label: t("Через интернет"), host: r.publicIp }] : [])
              ]}
            />
          )}
          {server && isModdedServer(server.config.type) && <FriendPackCard id={id} address={external?.reachable ? external.address : r.publicIp ? `${r.publicIp}${portSuffix}` : `${r.lanIp}${portSuffix}`} />}

          {verdict && (
            <div className={cx('flex gap-3 rounded-xl border p-3.5 animate-fade-in', VERDICT_STYLE[verdict.tone])}>
              <div className="mt-0.5">{VERDICT_ICON[verdict.tone]}</div>
              <div>
                <div className="text-[13px] font-semibold">{verdict.title}</div>
                <div className="mt-0.5 text-[12px] leading-relaxed text-ink-2">{verdict.text}</div>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-line-soft bg-[#171a20] px-3.5">
            <div className="flex items-center justify-between border-b border-line-soft py-2">
              <span className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{t("Чек-лист игры через интернет")}</span>
              <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', loading && 'animate-spin')} />} onClick={() => void diagnose()}>
                {t("Обновить")}
              </Button>
            </div>
            <div className="divide-y divide-line-soft">
              <Row
                state={online ? 'ok' : 'warn'}
                title={online ? t("Сервер запущен") : t("Сервер не запущен")}
                text={online ? undefined : t("Для проверки из интернета сервер должен работать.")}
                action={
                  !online && (
                    <Button size="sm" variant="primary" onClick={() => void run(() => api.servers.start(id))}>
                      {t("Запустить")}
                    </Button>
                  )
                }
              />
              {r.bindIp && r.bindIp !== '0.0.0.0' && (
                <Row
                  state="warn"
                  title={t("Сервер слушает только адрес {0}", r.bindIp)}
                  text={t("В server.properties задан server-ip. Чтобы принимать подключения с любых адресов, его нужно очистить (вступит в силу после перезапуска).")}
                  action={
                    <Button size="sm" onClick={() => void act('bind', async () => (await api.properties.save(id, { 'server-ip': '' }), api.network.diagnose(id)), t("server-ip очищен"))}>
                      {t("Исправить")}
                    </Button>
                  }
                />
              )}
              {r.firewall !== 'not-windows' && (
                <Row
                  state={r.firewall === 'ok' ? 'ok' : 'warn'}
                  title={r.firewall === 'ok' ? t("Брандмауэр Windows: правило добавлено") : t("Брандмауэр Windows")}
                  text={
                    r.firewall === 'ok'
                      ? t("Входящие подключения на порт {0} разрешены.", port)
                      : t("Если при первом запуске вы не нажали «Разрешить доступ» для Java, Windows будет блокировать друзей. Кнопка добавит правило (Windows спросит права администратора).")
                  }
                  action={
                    r.firewall !== 'ok' && (
                      <Button size="sm" loading={busy === 'fw'} icon={<ShieldCheck className="size-3.5" />} onClick={() => void act('fw', () => api.network.allowFirewall(id), t("Правило брандмауэра добавлено"))}>
                        {t("Разрешить")}
                      </Button>
                    )
                  }
                />
              )}
              {r.firewall !== 'not-windows' && r.javaBlocked && (
                <Row
                  state={r.javaBlocked.length ? 'bad' : 'ok'}
                  title={r.javaBlocked.length ? t("Брандмауэр Windows запрещает Java") : t("Java не заблокирована в брандмауэре")}
                  text={
                    r.javaBlocked.length
                      ? t("Найдено запрещающих правил: {0} ({1}). Так бывает, если на вопрос Windows о доступе Java нажали «Отмена». Запрет сильнее любого разрешения, поэтому друзья не могут зайти. Кнопка выключит эти правила (Windows спросит права администратора).", r.javaBlocked.length, r.javaBlocked.slice(0, 2).join(', '))
                      : undefined
                  }
                  action={
                    r.javaBlocked.length > 0 && (
                      <Button size="sm" variant="primary" loading={busy === 'java'} icon={<ShieldCheck className="size-3.5" />} onClick={() => void act('java', () => api.network.unblockJava(id), t("Запрет для Java снят"))}>
                        {t("Исправить")}
                      </Button>
                    )
                  }
                />
              )}
              <Row
                state={r.upnp.mapped ? 'ok' : r.upnp.mappedElsewhere ? 'bad' : r.upnp.available ? 'warn' : 'idle'}
                title={
                  r.upnp.mapped
                    ? t("Порт {0} открыт на роутере", port)
                    : r.upnp.mappedElsewhere
                      ? t("Порт {0} на роутере уже направлен на другой компьютер ({1})", port, r.upnp.mappedElsewhere)
                      : r.upnp.available
                        ? t("Роутер {0} найден, порт закрыт", r.upnp.routerName ?? '')
                        : t("Роутер не отвечает по UPnP")
                }
                text={
                  r.upnp.error ??
                  (impossible
                    ? t("Роутер найден, но при CGNAT открытый на нём порт ничего не даст: провайдер не пропускает входящие подключения.")
                    : r.upnp.available
                    ? t("Программа откроет порт сама через UPnP. Можно открывать его автоматически при каждом запуске и закрывать при остановке.")
                    : t("UPnP выключен в настройках роутера или не поддерживается. Откройте порт вручную — инструкция ниже."))
                }
                action={
                  r.upnp.available &&
                  !impossible && (
                    <>
                      <label className="flex items-center gap-1.5 text-[11px] text-ink-3" title={t("Открывать при запуске, закрывать при остановке")}>
                        {t("авто")}
                        <Toggle checked={r.autoOpen} onChange={(v) => void act('auto', () => api.network.setAutoOpen(id, v))} />
                      </label>
                      {r.upnp.mapped ? (
                        <Button size="sm" loading={busy === 'close'} onClick={() => void act('close', () => api.network.closePort(id), t("Порт закрыт"))}>
                          {t("Закрыть")}
                        </Button>
                      ) : (
                        <Button size="sm" variant="primary" loading={busy === 'open'} icon={<Router className="size-3.5" />} onClick={() => void act('open', () => api.network.openPort(id), t("Порт {0} открыт на роутере", port))}>
                          {t("Открыть порт")}
                        </Button>
                      )}
                    </>
                  )
                }
              />
              <Row
                state={nat === 'public' ? 'ok' : nat === 'cgnat' ? 'bad' : nat === 'unknown' ? 'idle' : 'warn'}
                title={
                  nat === 'public'
                    ? t("Белый IP — входящие подключения возможны")
                    : nat === 'cgnat'
                      ? t("CGNAT у провайдера — входящие подключения невозможны")
                      : nat === 'double-nat'
                        ? t("Двойной NAT")
                        : nat === 'vpn'
                          ? t("Внешний адрес не совпадает (VPN?)")
                          : t("Тип подключения не определён")
                }
                text={
                  nat === 'unknown'
                    ? t("Роутер не сообщил свой внешний адрес. Проверьте вручную: зайдите на страницу роутера и сравните WAN-адрес с внешним IP ниже. Адреса 100.64–100.127.x.x, 10.x.x.x, 172.16–31.x.x и 192.168.x.x означают «серый» IP.")
                    : t("Адрес роутера в интернете: {0} · Адрес, который видит интернет: {1}", r.upnp.wanIp ?? '—', r.publicIp ?? '—')
                }
              />
              <Row
                state={busy === 'external' ? 'loading' : external ? (external.reachable ? 'ok' : 'bad') : 'idle'}
                title={external ? (external.reachable ? t("Сервер доступен из интернета: {0}", external.address) : t("Из интернета подключиться не удалось")) : t("Проверка из интернета")}
                text={
                  external?.error ??
                  (external
                    ? t("{0}Проверено {1} через mcstatus.io", external.cached ? t("Результат мог быть закэширован сервисом до минуты. ") : '', new Date(external.checkedAt).toLocaleTimeString(dateLocale()))
                    : t("Сервис mcstatus.io попробует подключиться к серверу снаружи — как это сделает ваш друг. Ему будет передан ваш внешний IP и порт."))
                }
                action={
                  <Button size="sm" variant={external?.reachable ? 'secondary' : 'primary'} loading={busy === 'external'} disabled={!online} onClick={() => void checkExternal()}>
                    {t("Проверить")}
                  </Button>
                }
              />
            </div>
          </div>

          <Collapsible title={t("Как открыть порт на роутере вручную")} defaultOpen={!r.upnp.available && !impossible}>
            <ol className="list-decimal space-y-1.5 pl-4">
              <li>
                {t("Откройте настройки роутера в браузере:")} {r.gatewayIp ? <Link href={`http://${r.gatewayIp}`}>http://{r.gatewayIp}</Link> : t("обычно http://192.168.0.1 или http://192.168.1.1")}{t(". Логин и пароль часто написаны на наклейке снизу роутера.")}
              </li>
              <li>
                {r.router?.vendor ? (
                  <>
                    <b>{routerGuide(r.router.vendor).name}</b>: {routerGuide(r.router.vendor).forward}
                  </>
                ) : (
                  <>
                    {t("Найдите раздел переадресации портов. Он называется по-разному:")} <b>TP-Link</b> {t("— «NAT переадресация → Виртуальные серверы»,")} <b>Keenetic</b> {t("— «Сетевые правила → Переадресация»,")}{' '}
                    <b>ASUS</b> {t("— «Интернет → Переадресация портов», у других — «Port Forwarding», «Virtual Server» или «Проброс портов».")}
                  </>
                )}
              </li>
              <li>
                {t("Добавьте правило: протокол")} <b>TCP</b>{t(", внешний и внутренний порт")} <b className="font-mono">{port}</b>{t(", IP-адрес устройства")} <b className="font-mono">{r.lanIp}</b>
                {r.bedrockPort ? (
                  <>
                    {' '}
                    {t("(для Bedrock-игроков ещё")} <b>UDP</b> <b className="font-mono">{r.bedrockPort}</b>)
                  </>
                ) : null}
                .
              </li>
              <li>
                {t("Закрепите за компьютером этот IP: в разделе DHCP («Резервирование адресов», «Привязка IP к MAC»), иначе после перезагрузки роутера адрес может смениться и правило перестанет работать.")}
              </li>
              <li>{t("Сохраните, запустите сервер и нажмите «Проверить» выше.")}</li>
            </ol>
            <p className="mt-2 text-[11.5px] text-ink-3">
              {t("Если в настройках роутера адрес WAN/Интернет начинается с 100.64–100.127, 10., 172.16–31. или 192.168. — у вас «серый» IP, и правило не поможет. Смотрите раздел ниже.")}
            </p>
          </Collapsible>

          <Collapsible title={t("Туннель playit.gg — играть без открытия порта")} defaultOpen={impossible}>
            <TunnelPanel id={id} port={port} saved={server?.config.tunnelAddress} />
          </Collapsible>
          <Collapsible title={t("Если открыть порт нельзя (CGNAT, общежитие, мобильный интернет)")}>
            <div className="space-y-3">
              <div>
                <div className="font-semibold text-ink">{t("1. Туннель playit.gg — проще всего, бесплатно")}</div>
                <div>
                  {t("Программа-агент сама создаёт подключение наружу, открывать порты не нужно. Зарегистрируйтесь на")} <Link href="https://playit.gg">playit.gg</Link>{t(", скачайте агент, создайте туннель «Minecraft Java» на локальный адрес")} <span className="font-mono">127.0.0.1:{port}</span> {t("— сервис выдаст готовый адрес для друзей. Работает при CGNAT и с Bedrock (UDP). Минус — небольшая дополнительная задержка.")}
                </div>
              </div>
              <div>
                <div className="font-semibold text-ink">{t("2. Виртуальная локальная сеть — Radmin VPN или ZeroTier")}</div>
                <div>
                  {t("Вы и друзья устанавливаете одну программу и входите в общую сеть, после чего подключаетесь по виртуальному IP как будто в одной Wi‑Fi. Бесплатно и без задержек, но программу должен поставить каждый игрок.")} <Link href="https://www.radmin-vpn.com/ru/">Radmin VPN</Link> · <Link href="https://www.zerotier.com/">ZeroTier</Link>
                </div>
              </div>
              <div>
                <div className="font-semibold text-ink">{t("3. Белый IP у провайдера")}</div>
                <div>{t("Позвоните или напишите провайдеру и подключите услугу «белый» / «статический» IP (обычно платно). После этого порт открывается как обычно — кнопкой выше или вручную.")}</div>
              </div>
              <div>
                <div className="font-semibold text-ink">{t("4. Хостинг")}</div>
                <div>{t("Если сервер должен работать круглосуточно без вашего компьютера — арендуйте Minecraft-хостинг или VPS. Бэкап мира из BlockPilot можно перенести туда.")}</div>
              </div>
            </div>
          </Collapsible>

          <p className="flex items-center gap-1.5 text-[11px] text-ink-3">
            <Wifi className="size-3.5" /> {t("Друзья в одной Wi‑Fi с вами подключаются по адресу")} {r.lanIp}
            {portSuffix} {t("без всяких настроек.")}
          </p>
        </div>
      ) : (
        <div className="py-10 text-center text-ink-3">{t("Не удалось проверить сеть")}</div>
      )}
    </Modal>
  )
}
