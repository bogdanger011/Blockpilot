// "Friends" wizard: scans the network, then walks the player through one way of letting friends in at a
// time — open port → playit.gg tunnel → Radmin VPN → 24/7 server — doing everything it can by itself and
// moving on to the next way when one does not work, until a friend has actually joined.
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, CheckCircle2, Circle, ClipboardCopy, Cloud, Copy, Loader2, PartyPopper, RefreshCw, Router, ShieldCheck, Wand2, XCircle } from 'lucide-react'
import type { ExternalCheck, NetworkReport, TunnelStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, cx } from '../components/ui'
import { t } from '@shared/i18n'
import { Link, TunnelPanel } from './TunnelPanel'
import { routerGuide } from '@shared/routers'
import { greyIp, planOrder, type PlanId } from '@shared/connectPlan'
import { confirmAntivirus } from './antivirusNotice'

const PLAN_TITLE: Record<PlanId, () => string> = {
  port: () => t("Открыть порт на роутере"),
  tunnel: () => t("Туннель playit.gg"),
  radmin: () => t("Radmin VPN — общая сеть с друзьями"),
  cloud: () => t("Сервер 24/7 в облаке")
}
const PLAN_WHY: Record<PlanId, () => string> = {
  port: () => t("Самый удобный для друзей: им ничего не нужно ставить, просто вводят адрес в Minecraft."),
  tunnel: () => t("Работает почти у всех, даже когда порт открыть нельзя. Друзьям тоже ничего не нужно ставить."),
  radmin: () => t("Работает всегда, но Radmin VPN придётся поставить и вам, и каждому другу."),
  cloud: () => t("Бесплатный сервер Oracle Cloud: работает, даже когда ваш компьютер выключен, и ему не мешают роутер и провайдер.")
}

type StepState = 'ok' | 'todo' | 'bad' | 'run' | 'skip'
function Step({ state, title, text, action }: { state: StepState; title: ReactNode; text?: ReactNode; action?: ReactNode }) {
  const icon =
    state === 'ok' ? <CheckCircle2 className="size-4 text-brand" /> : state === 'bad' ? <XCircle className="size-4 text-danger" /> : state === 'run' ? <Loader2 className="size-4 animate-spin text-info" /> : <Circle className={cx('size-4', state === 'skip' ? 'text-ink-3/40' : 'text-ink-3')} />
  return (
    <div className={cx('flex items-start gap-2.5 py-2', state === 'skip' && 'opacity-50')}>
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-medium">{title}</div>
        {text && <div className="mt-0.5 text-[11.5px] leading-relaxed text-ink-3">{text}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

function Card({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'good' | 'warn' }) {
  return (
    <div className={cx('rounded-xl border p-3.5', tone === 'good' ? 'border-brand/40 bg-brand/10' : tone === 'warn' ? 'border-warn/35 bg-warn/8' : 'border-line-soft bg-card')}>{children}</div>
  )
}

function AddressBox({ address }: { address: string }) {
  const toast = useApp((s) => s.toast)
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg border border-brand/30 bg-deep px-3 py-2">
      <span className="flex-1 font-mono text-[15px] font-bold text-ink select-all">{address}</span>
      <Button
        size="sm"
        variant="primary"
        icon={<Copy className="size-3.5" />}
        onClick={() => {
          copyText(address)
          toast('success', t("Адрес скопирован"), t("Отправьте его другу"))
        }}
      >
        {t("Скопировать")}
      </Button>
    </div>
  )
}

/** Right after start() the store may still say "offline": that only counts as a failure once the server has left it. */
const waitOnline = async (id: string, ms = 180_000): Promise<boolean> => {
  const t0 = Date.now()
  let started = false
  while (Date.now() - t0 < ms) {
    const st = useApp.getState().servers.find((s) => s.config.id === id)?.state.status
    if (st === 'online') return true
    if (st === 'crashed') return false
    if (st === 'offline' && (started || Date.now() - t0 > 15_000)) return false
    if (st && st !== 'offline') started = true
    await new Promise((r) => setTimeout(r, 700))
  }
  return false
}

/** What the friend has to do, plus what usually goes wrong on the friend's side. */
function FriendHelp({ id, address }: { id: string; address: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const [props, setProps] = useState<Record<string, string> | null>(null)
  useEffect(() => {
    void api.properties.get(id).then(setProps).catch(() => setProps(null))
  }, [id])
  const online = props?.['online-mode'] !== 'false'
  const whitelist = props?.['white-list'] === 'true'
  return (
    <div className="mt-3 space-y-2 text-[12px] text-ink-2">
      <div className="font-semibold text-ink">{t("Что сделать другу:")}</div>
      <ol className="list-decimal space-y-1 pl-5">
        <li>{t("Запустить Minecraft Java версии {0}.", server?.config.version ?? '')}</li>
        <li>{t("«Сетевая игра» → «Добавить сервер» → вставить адрес {0} → «Готово».", address)}</li>
        <li>{t("Выбрать сервер в списке и нажать «Подключиться».")}</li>
      </ol>
      <details className="rounded-lg border border-line-soft px-3 py-2">
        <summary className="cursor-pointer text-[12px] font-medium text-ink">{t("Друг видит ошибку при входе?")}</summary>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[11.5px] leading-relaxed">
          <li>
            <b>{t("«Не удалось проверить имя пользователя» / «Failed to verify username»")}</b> — {t("друг играет на пиратском лаунчере (TLauncher и т. п.).")}{' '}
            {online ? (
              <>
                {t("Можно разрешить вход без лицензии, но тогда любой сможет зайти под чужим ником — включите белый список.")}{' '}
                <button
                  className="text-brand hover:underline"
                  onClick={async () => {
                    if (!(await useApp.getState().confirm({ title: t("Пускать без лицензии?"), message: t("В server.properties будет online-mode=false. Зайти под любым ником сможет кто угодно, кто знает адрес, поэтому лучше включить белый список во вкладке «Админ-панель». Изменение вступит в силу после перезапуска сервера."), confirmLabel: t("Разрешить") })).ok)
                      return
                    if (await run(async () => (await api.properties.save(id, { 'online-mode': 'false' }), true), t("Готово — перезапустите сервер"))) setProps({ ...props, 'online-mode': 'false' })
                  }}
                >
                  {t("Разрешить вход без лицензии")}
                </button>
              </>
            ) : (
              t("Вход без лицензии уже разрешён.")
            )}
          </li>
          <li>
            <b>{t("«Outdated client» / «Outdated server»")}</b> — {t("у друга другая версия игры. Нужна ровно {0}.", server?.config.version ?? '')}
          </li>
          {whitelist && (
            <li>
              <b>{t("«You are not white-listed»")}</b> — {t("включён белый список. Добавьте ник друга во вкладке «Админ-панель».")}
            </li>
          )}
          <li>
            <b>{t("«Incompatible mods» / моды")}</b> — {t("на сервере моды. Кнопка «Сборка для друга» во вкладке «Подробно» соберёт другу такие же.")}
          </li>
          <li>
            <b>{t("«Connection timed out» / «Connection refused»")}</b> — {t("друг вводит адрес с ошибкой, или сервер выключили. Если всё верно — нажмите «Друг всё равно не может зайти» ниже, попробуем другой способ.")}
          </li>
        </ul>
      </details>
    </div>
  )
}

/** "It works" screen: the address, how the friend joins, and a way out if the friend still cannot. */
function Success({ id, address, how, onFail }: { id: string; address: string; how: string; onFail: () => void }) {
  return (
    <Card tone="good">
      <div className="flex items-center gap-2 text-[14px] font-bold">
        <PartyPopper className="size-5 text-brand" />
        {t("Готово! Друзья могут заходить")}
      </div>
      <div className="mt-1 text-[12px] text-ink-2">{how}</div>
      <AddressBox address={address} />
      <FriendHelp id={id} address={address} />
      <button className="mt-3 text-[11.5px] text-ink-3 hover:text-ink-2" onClick={onFail}>
        {t("Друг всё равно не может зайти → попробовать другой способ")}
      </button>
    </Card>
  )
}

// ------------------------------------------------------------------ plan 1: open port

function PortPlan({ id, r, setR, onNext, onDone }: { id: string; r: NetworkReport; setR: (r: NetworkReport) => void; onNext: () => void; onDone: (address: string) => void }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const online = server?.state.status === 'online'
  const [busy, setBusy] = useState<string | null>(null)
  const [external, setExternal] = useState<ExternalCheck | null>(null)
  const [attempts, setAttempts] = useState(0)
  const [manual, setManual] = useState(false)
  const port = r.port
  const javaBlocked = (r.javaBlocked?.length ?? 0) > 0
  const bindBad = !!r.bindIp && r.bindIp !== '0.0.0.0'

  const step = async (key: string, fn: () => Promise<NetworkReport>): Promise<NetworkReport | undefined> => {
    setBusy(key)
    const next = await run(fn)
    if (next) setR(next)
    return next
  }

  /** Everything that can be done without the player: fix, open, start, check. Each step returns a fresh report. */
  const auto = async (start: NetworkReport = r) => {
    let cur: NetworkReport | undefined = start
    try {
      if (!!start.bindIp && start.bindIp !== '0.0.0.0') cur = await step('bind', async () => (await api.properties.save(id, { 'server-ip': '' }), api.network.diagnose(id)))
      // the firewall changes make antivirus programs nervous: warn first
      if (cur && (cur.firewall === 'missing' || (cur.javaBlocked?.length ?? 0) > 0) && !(await confirmAntivirus())) return
      if (cur && cur.firewall === 'missing') cur = await step('fw', () => api.network.allowFirewall(id))
      if (cur && (cur.javaBlocked?.length ?? 0) > 0) cur = await step('java', () => api.network.unblockJava(id))
      if (!cur) return
      if (cur.upnp.available && !cur.upnp.mapped) {
        const opened = await step('upnp', () => api.network.openPort(id))
        if (!opened) return setManual(true)
      } else if (!cur.upnp.available) setManual(true)
      await check()
    } finally {
      setBusy(null)
    }
  }

  const check = async () => {
    setBusy('start')
    let status = useApp.getState().servers.find((s) => s.config.id === id)?.state.status
    if (status !== 'online') {
      if (status !== 'starting') await run(() => api.servers.start(id))
      if (!(await waitOnline(id))) {
        setBusy(null)
        useApp.getState().toast('error', t("Сервер не запустился"), t("Посмотрите причину во вкладке «Консоль» или на баннере над вкладками."))
        return
      }
    }
    setBusy('external')
    const res = await run(() => api.network.checkExternal(id))
    setBusy(null)
    if (!res) return
    setExternal(res)
    setAttempts((n) => n + 1)
    if (res.reachable) onDone(res.address.replace(/:25565$/, ''))
  }

  // "the check itself failed" (no internet, the service is down) is not "the server is unreachable"
  const failed = external && !external.reachable && !external.error
  const checkError = external && !external.reachable ? external.error : undefined
  const reason = !failed
    ? null
    : r.nat === 'double-nat'
      ? t("Перед роутером стоит ещё одно устройство (модем провайдера или второй роутер). Порт закрыт на нём, а не на вашем роутере.")
      : r.nat === 'vpn'
        ? t("На компьютере включён VPN или прокси: друзья стучатся не на ваш адрес. Выключите VPN и проверьте ещё раз.")
        : !r.upnp.mapped
          ? t("Порт на роутере так и не открылся.")
          : t("Порт открыт, но снаружи не достучаться. Обычно мешает антивирус со своим брандмауэром (Kaspersky, ESET, Avast) или провайдер режет входящие подключения.")

  return (
    <div className="space-y-3">
      <div className="divide-y divide-line-soft rounded-xl border border-line-soft bg-card px-3.5">
        <Step state={busy === 'start' ? 'run' : online ? 'ok' : 'todo'} title={online ? t("Сервер запущен") : t("Запустить сервер")} text={online ? undefined : t("Помощник запустит его сам.")} />
        {bindBad && <Step state={busy === 'bind' ? 'run' : 'todo'} title={t("Убрать ограничение server-ip = {0}", r.bindIp)} text={t("Сервер принимает подключения только с этого адреса.")} />}
        {r.nat === 'vpn' && <Step state="bad" title={t("Выключите VPN на этом компьютере")} text={t("Интернет видит адрес {0}, а роутер — {1}. Это сделать можно только вручную.", r.publicIp ?? '?', r.upnp.wanIp ?? '?')} />}
        {r.firewall !== 'not-windows' && (
          <Step state={busy === 'fw' ? 'run' : r.firewall === 'ok' ? 'ok' : 'todo'} title={t("Разрешить порт {0} в брандмауэре Windows", port)} text={r.firewall === 'ok' ? undefined : t("Windows спросит права администратора — нажмите «Да».")} />
        )}
        {r.firewall !== 'not-windows' && r.javaBlocked && (
          <Step state={busy === 'java' ? 'run' : javaBlocked ? 'todo' : 'ok'} title={javaBlocked ? t("Снять запрет Java в брандмауэре") : t("Java не заблокирована в брандмауэре")} text={javaBlocked ? t("Windows блокирует Java: так бывает, если на её вопрос когда-то нажали «Отмена».") : undefined} />
        )}
        <Step
          state={busy === 'upnp' ? 'run' : r.upnp.mapped ? 'ok' : manual || !r.upnp.available ? 'bad' : 'todo'}
          title={r.upnp.mapped ? t("Порт {0} открыт на роутере", port) : r.upnp.available ? t("Открыть порт {0} на роутере {1}", port, r.upnp.routerName ?? '') : t("Роутер не даёт открыть порт автоматически")}
          text={r.upnp.mapped ? undefined : r.upnp.error ?? (r.upnp.available ? t("Через UPnP, без захода в настройки роутера.") : t("UPnP выключен или не поддерживается. Можно открыть порт вручную (5–10 минут) или сразу перейти к способу без порта."))}
        />
        <Step
          state={busy === 'external' ? 'run' : external ? (external.reachable ? 'ok' : external.error ? 'todo' : 'bad') : 'todo'}
          title={external?.reachable ? t("Сервер виден из интернета") : failed ? t("Из интернета сервер не виден") : checkError ? t("Не удалось проверить из интернета") : t("Проверить из интернета, как это сделает друг")}
          text={checkError ? t("{0}. Это не значит, что сервер недоступен: проверьте ещё раз чуть позже.", checkError) : undefined}
        />
      </div>

      {!failed && (
        <Button variant="primary" className="w-full" loading={!!busy} icon={<Wand2 className="size-4" />} onClick={() => void auto()}>
          {busy ? t("Настраиваю…") : t("Настроить всё автоматически")}
        </Button>
      )}

      {r.nat === 'double-nat' && <DoubleNatHelp r={r} />}

      {(manual || !r.upnp.available) && !r.upnp.mapped && (
        <RouterHelp
          r={r}
          busy={busy}
          onUpnpEnabled={async () => {
            // the router may take a minute to come back after enabling UPnP: rescan (forced discovery), then redo everything
            const next = await step('rescan', () => api.network.diagnose(id))
            setBusy(null)
            if (!next) return
            if (!next.upnp.available) return useApp.getState().toast('warning', t("Роутер пока не отвечает по UPnP"), t("Если он перезагружается — подождите минуту и нажмите ещё раз."))
            setManual(false)
            await auto(next)
          }}
          onForwarded={() => void check()}
        />
      )}

      {failed && (
        <Card tone="warn">
          <div className="text-[12.5px] font-semibold">{t("Этот способ пока не сработал")}</div>
          <div className="mt-1 text-[12px] leading-relaxed text-ink-2">{reason}</div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<ArrowRight className="size-3.5" />} onClick={onNext}>
              {t("Попробовать другой способ")}
            </Button>
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === 'external'} onClick={() => void check()}>
              {attempts > 1 ? t("Проверить ещё раз ({0})", attempts) : t("Проверить ещё раз")}
            </Button>
          </div>
          <div className="mt-2 text-[11px] text-ink-3">{t("Сервис проверки помнит результат около минуты: если вы только что что-то поменяли, подождите немного.")}</div>
        </Card>
      )}
    </div>
  )
}

/** Router-specific help: where to log in, how to turn on UPnP (one switch), or forward the port by hand. */
function RouterHelp({ r, busy, onUpnpEnabled, onForwarded }: { r: NetworkReport; busy: string | null; onUpnpEnabled: () => void; onForwarded: () => void }) {
  const g = routerGuide(r.router?.vendor)
  const ip = r.gatewayIp
  const model = r.router?.model ?? ''
  // "Keenetic Viva" already says Keenetic; "ArcherC6v2" does not say TP-Link
  const title = model && model.toLowerCase().includes(g.name.toLowerCase().split(' ')[0]) ? model : model ? `${g.name} (${model})` : g.name
  return (
    <Card>
      <div className="text-[12.5px] font-semibold">
        {r.router?.vendor ? t("Ваш роутер: {0}", title) : t("Настроим роутер — 2 минуты")}
      </div>
      {r.upnp.ignored && <div className="mt-1 text-[11.5px] text-warn">{t("По UPnP ответил не ваш роутер, а {0}. Порт нужно открыть на основном роутере {1}.", r.upnp.ignored, ip ?? '')}</div>}
      <div className="mt-2 text-[12px] text-ink-2">
        <span className="font-medium text-ink">{t("1. Войдите в настройки роутера:")}</span>{' '}
        {ip && <Link href={`http://${ip}`}>{ip}</Link>}
        {g.host && (
          <>
            {' '}
            {t("или")} <Link href={`http://${g.host}`}>{g.host}</Link>
          </>
        )}
        <div className="mt-0.5 text-[11.5px] text-ink-3">{t("Пароль: {0}.", g.login)}</div>
      </div>

      <div className="mt-3 rounded-lg border border-brand/30 bg-brand/6 p-2.5">
        <div className="text-[12px] font-semibold text-ink">{t("2. Проще всего: включите UPnP")} <span className="font-normal text-ink-3">{t("— один переключатель, дальше всё сделает BlockPilot")}</span></div>
        <div className="mt-1 text-[12px] text-ink-2">{g.upnp}</div>
        <Button size="sm" variant="primary" className="mt-2" icon={<Wand2 className="size-3.5" />} loading={busy === 'rescan' || busy === 'upnp'} onClick={onUpnpEnabled}>
          {t("Я включил UPnP — настроить снова")}
        </Button>
      </div>

      <details className="mt-2.5 rounded-lg border border-line-soft px-2.5 py-2">
        <summary className="cursor-pointer text-[12px] font-medium text-ink">{t("UPnP нет или не помог? Откройте порт вручную")}</summary>
        <div className="mt-1.5 space-y-1.5 text-[12px] text-ink-2">
          <div>{g.forward}</div>
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md bg-deep px-2.5 py-1.5 text-[11.5px]">
            <span className="text-ink-3">{t("Протокол")}</span>
            <b>TCP{r.bedrockPort ? ` (+ UDP ${r.bedrockPort} ${t("для Bedrock")})` : ''}</b>
            <span className="text-ink-3">{t("Внешний и внутренний порт")}</span>
            <b className="font-mono">{r.port}</b>
            <span className="text-ink-3">{t("IP-адрес компьютера")}</span>
            <b className="font-mono">{r.lanIp}</b>
          </div>
          <div className="text-[11px] text-ink-3">{t("Совет: там же, в разделе DHCP, закрепите за компьютером адрес {0} («Резервирование адресов»), иначе после перезагрузки роутера правило может перестать работать.", r.lanIp)}</div>
          <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === 'external' || busy === 'start'} onClick={onForwarded}>
            {t("Я открыл порт — проверить")}
          </Button>
        </div>
      </details>
      <div className="mt-2 text-[11px] text-ink-3">{t("Названия пунктов меню могут немного отличаться в вашей прошивке. Не получается — нажмите «Пропустить» внизу: туннелю роутер не нужен.")}</div>
    </Card>
  )
}

/** Double NAT: the ISP's modem/terminal in front of the router also has to let the port through. */
function DoubleNatHelp({ r }: { r: NetworkReport }) {
  const modem = r.upstreamIp
  return (
    <Card tone="warn">
      <div className="text-[12.5px] font-semibold">{t("Перед вашим роутером стоит ещё одно устройство")}</div>
      <div className="mt-1 text-[12px] leading-relaxed text-ink-2">
        {modem
          ? t("Это модем или терминал провайдера ({0}). Порт должен быть открыт и на нём, иначе друзья упрутся в него.", modem)
          : t("Роутер получил от него локальный адрес {0} — обычно это модем или терминал провайдера. Порт должен быть открыт и на нём.", r.upnp.wanIp ?? '?')}
      </div>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[12px] text-ink-2">
        <li>
          {t("На модеме добавьте проброс TCP-порта {0} на адрес вашего роутера {1}.", r.port, r.upnp.wanIp ?? '?')} {modem && <Link href={`http://${modem}`}>{t("Открыть модем")}</Link>}
        </li>
        <li>{t("Или попросите провайдера перевести модем в «режим моста» (bridge) — тогда хватит настроек вашего роутера.")}</li>
        <li>{t("Не хочется возиться — пропустите этот способ: туннель playit.gg работает и так.")}</li>
      </ul>
    </Card>
  )
}

/** server-ip in server.properties: the server listens on that one address, so other ways in do not reach it. */
function BindStep({ id, r, setR, text }: { id: string; r: NetworkReport; setR: (r: NetworkReport) => void; text: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <Step
      state={busy ? 'run' : 'bad'}
      title={t("Убрать ограничение server-ip = {0}", r.bindIp)}
      text={text}
      action={
        <Button
          size="sm"
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const next = await run(async () => (await api.properties.save(id, { 'server-ip': '' }), api.network.diagnose(id)), r.running ? t("Готово — перезапустите сервер") : t("server-ip очищен"))
            if (next) setR(next)
            setBusy(false)
          }}
        >
          {t("Исправить")}
        </Button>
      }
    />
  )
}

// ------------------------------------------------------------------ plan 2: playit.gg

function TunnelPlan({ id, r, setR, onDone, onNext }: { id: string; r: NetworkReport; setR: (r: NetworkReport) => void; onDone: (address: string) => void; onNext: () => void }) {
  const port = r.port
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const [st, setSt] = useState<TunnelStatus | null>(null)
  useEffect(() => {
    void api.network.tunnelStatus().then(setSt)
    return api.on('tunnel', setSt)
  }, [])
  const works = st?.state === 'running' && st.check === 'ok' && (st.port === undefined || st.port === port)
  const address = works ? st.addresses.find((a) => a !== st.bedrockAddress) ?? st.addresses[0] : undefined
  return (
    <div className="space-y-3">
      {!!r.bindIp && r.bindIp !== '0.0.0.0' && r.bindIp !== '127.0.0.1' && (
        <div className="rounded-xl border border-line-soft bg-card px-3.5">
          <BindStep id={id} r={r} setR={setR} text={t("Пока он вписан в server.properties, туннель не достучится до сервера.")} />
        </div>
      )}
      <Card>
        {st && !st.linked && (
          <ol className="mb-3 list-decimal space-y-1 pl-5 text-[12px] text-ink-2">
            <li>{t("Нажмите кнопку ниже — откроется сайт playit.gg.")}</li>
            <li>{t("Войдите (можно гостем, без регистрации) и нажмите «Accept».")}</li>
            <li>{t("Вернитесь сюда: дальше BlockPilot всё сделает сам и покажет адрес, когда он заработает.")}</li>
          </ol>
        )}
        <div>
          <TunnelPanel id={id} port={port} saved={server?.config.tunnelAddress} />
        </div>
      </Card>
      {address && (
        <Card tone="good">
          <div className="text-[12.5px] font-semibold">{t("Туннель работает, адрес проверен. Дайте его друзьям:")}</div>
          <AddressBox address={address} />
          <div className="mt-2.5 text-[12px] text-ink-2">{t("Попросите друга зайти по этому адресу. Получилось?")}</div>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" onClick={() => onDone(address)}>
              {t("Да, друг зашёл")}
            </Button>
            <Button size="sm" onClick={onNext}>
              {t("Нет, не заходит")}
            </Button>
          </div>
        </Card>
      )}
      {!address && st?.state === 'running' && st.check === 'no-answer' && (
        <Button size="sm" icon={<ArrowRight className="size-3.5" />} onClick={onNext}>
          {t("Попробовать другой способ")}
        </Button>
      )}
      {!address && st?.state === 'error' && (
        <Card tone="warn">
          <div className="text-[12px] text-ink-2">{t("Туннель не запустился: {0}", st.error ?? '')}</div>
          <Button size="sm" className="mt-2" icon={<ArrowRight className="size-3.5" />} onClick={onNext}>
            {t("Попробовать другой способ")}
          </Button>
        </Card>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ plan 3: Radmin VPN

function RadminPlan({ id, r, setR, onDone, onNext }: { id: string; r: NetworkReport; setR: (r: NetworkReport) => void; onDone: (address: string) => void; onNext: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const status = useApp((s) => s.servers.find((x) => x.config.id === id)?.state.status)
  const online = status === 'online'
  const radmin = r.vpnAddresses.find((v) => /radmin/i.test(v.name)) ?? r.vpnAddresses[0]
  const portSuffix = r.port === 25565 ? '' : `:${r.port}`
  const javaBlocked = (r.javaBlocked?.length ?? 0) > 0
  const fwProblem = r.firewall === 'missing' || javaBlocked
  const act = async (key: string, fn: () => Promise<NetworkReport>) => {
    setBusy(key)
    const next = await run(fn)
    if (next) setR(next)
    setBusy(null)
  }
  return (
    <div className="space-y-3">
      <div className="divide-y divide-line-soft rounded-xl border border-line-soft bg-card px-3.5">
        <Step
          state={radmin ? 'ok' : 'todo'}
          title={radmin ? t("{0} установлен на этом компьютере", radmin.name) : t("Установите Radmin VPN — вы и каждый друг")}
          text={radmin ? undefined : <>{t("Бесплатно, установка за минуту:")} <Link href="https://www.radmin-vpn.com/ru/">radmin-vpn.com</Link>. {t("Уже стоит? Включите его и нажмите «Я установил».")}</>}
          action={
            !radmin && (
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === 'scan'} onClick={() => void act('scan', () => api.network.diagnose(id))}>
                {t("Я установил")}
              </Button>
            )
          }
        />
        <Step state={radmin ? 'todo' : 'skip'} title={t("Создайте сеть: «Сеть» → «Создать сеть»")} text={t("Придумайте имя и пароль и отправьте их другу.")} />
        <Step state={radmin ? 'todo' : 'skip'} title={t("Друг входит в неё: «Сеть» → «Присоединиться к сети»")} text={t("В списке Radmin у вас обоих должен появиться друг с зелёной точкой.")} />
        {!!r.bindIp && r.bindIp !== '0.0.0.0' && r.bindIp !== radmin?.address && <BindStep id={id} r={r} setR={setR} text={t("Сервер слушает только этот адрес, поэтому через Radmin друг не зайдёт.")} />}
        <Step
          state={online ? 'ok' : status === 'starting' ? 'run' : 'todo'}
          title={online ? t("Сервер запущен") : t("Запустить сервер")}
          action={
            (status === 'offline' || status === 'crashed') && (
              <Button size="sm" onClick={() => void run(() => api.servers.start(id))}>
                {t("Запустить")}
              </Button>
            )
          }
        />
        {r.firewall !== 'not-windows' && (
          <Step
            state={busy === 'fw' || busy === 'java' ? 'run' : fwProblem ? 'todo' : 'ok'}
            title={fwProblem ? t("Разрешить Minecraft в брандмауэре") : t("Брандмауэр не мешает")}
            text={fwProblem ? t("Иначе Windows не пустит друга и через Radmin.") : undefined}
            action={
              fwProblem && (
                <Button
                  size="sm"
                  icon={<ShieldCheck className="size-3.5" />}
                  loading={busy === 'fw' || busy === 'java'}
                  onClick={async () => {
                    if (!(await confirmAntivirus())) return
                    if (r.firewall === 'missing') await act('fw', () => api.network.allowFirewall(id))
                    if (javaBlocked) await act('java', () => api.network.unblockJava(id))
                  }}
                >
                  {t("Исправить")}
                </Button>
              )
            }
          />
        )}
      </div>
      {radmin && (
        <Card tone="good">
          <div className="text-[12.5px] font-semibold">{t("Адрес для друга в сети Radmin:")}</div>
          <AddressBox address={`${radmin.address}${portSuffix}`} />
          <div className="mt-2.5 text-[12px] text-ink-2">{online ? t("Друг зашёл?") : t("Сервер должен быть запущен. Друг зашёл?")}</div>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" onClick={() => onDone(`${radmin.address}${portSuffix}`)}>
              {t("Да, друг зашёл")}
            </Button>
            <Button size="sm" onClick={onNext}>
              {t("Нет, не заходит")}
            </Button>
          </div>
        </Card>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ plan 4: 24/7 server

function CloudPlan() {
  const toast = useApp((s) => s.toast)
  return (
    <div className="space-y-3">
      <Card>
        <div className="text-[12px] leading-relaxed text-ink-2">
          {t("Если дома ничего не помогло, вынесите сервер в облако. Oracle Cloud даёт бесплатный сервер навсегда; BlockPilot поставит себя туда сам, а мир можно перенести. Друзья будут заходить по постоянному адресу, даже когда ваш компьютер выключен.")}
        </div>
        <Button variant="primary" className="mt-3" icon={<Cloud className="size-4" />} onClick={() => useApp.getState().openDialog({ kind: 'vps' })}>
          {t("Открыть мастер «Сервер 24/7»")}
        </Button>
      </Card>
      <Card>
        <div className="text-[12.5px] font-semibold">{t("Или напишите нам — разберёмся вместе")}</div>
        <div className="mt-1 text-[12px] text-ink-2">{t("Скопируйте отчёт (там версия, система и лог, без паролей) и пришлите его в Telegram или в Issues на GitHub.")}</div>
        <Button
          size="sm"
          className="mt-2"
          icon={<ClipboardCopy className="size-3.5" />}
          onClick={async () => {
            const text = await run(() => api.app.diagnostics())
            if (!text) return
            copyText(text)
            toast('success', t("Отчёт скопирован"))
          }}
        >
          {t("Скопировать отчёт")}
        </Button>
      </Card>
    </div>
  )
}

// ------------------------------------------------------------------ wizard

const DONE_HOW: Record<PlanId, () => string> = {
  port: () => t("Сервер открыт в интернет и проверен снаружи. Пока он запущен, друзья заходят по этому адресу."),
  tunnel: () => t("Туннель работает, пока запущены BlockPilot и сервер."),
  radmin: () => t("Друзья заходят через сеть Radmin VPN: Radmin должен быть включён у вас и у них."),
  cloud: () => ''
}

export function ConnectWizard({ id, report, setReport, rescan, scanning }: { id: string; report: NetworkReport; setReport: (r: NetworkReport) => void; rescan: () => void; scanning: boolean }) {
  const [order] = useState(() => planOrder(report))
  const grey = greyIp(report)
  const [idx, setIdx] = useState(0)
  const [done, setDone] = useState<{ plan: PlanId; address: string } | null>(null)
  const plan = order[Math.min(idx, order.length - 1)]
  const next = () => {
    setDone(null)
    setIdx((i) => Math.min(i + 1, order.length - 1))
  }

  if (done)
    return (
      <Success
        id={id}
        address={done.address}
        how={DONE_HOW[done.plan]()}
        onFail={() => {
          const i = order.indexOf(done.plan)
          setDone(null)
          setIdx(Math.min(i + 1, order.length - 1))
        }}
      />
    )

  return (
    <div className="space-y-3">
      {grey && idx === 0 && (
        <Card tone="good">
          <div className="text-[13px] font-semibold">{t("Нужен сервер для всех? Вот туннель, скачивать ничего не надо")}</div>
          <div className="mt-1 text-[12px] leading-relaxed text-ink-2">
            {grey === 'sure'
              ? t("У вас «серый» IP ({0}): провайдер делит один адрес на многих, поэтому открыть порт нельзя, и это не ваша вина. Туннелю это не мешает: друзья просто вводят адрес в Minecraft.", report.upnp.wanIp ?? '')
              : t("Похоже, у вас «серый» IP: провайдер дал роутеру внутренний адрес {0}, и открытый порт, скорее всего, не поможет. Туннелю это не мешает: друзья просто вводят адрес в Minecraft.", report.upnp.wanIp ?? '')}
          </div>
        </Card>
      )}

      <div className="flex items-center gap-1.5">
        {order.map((p, i) => (
          <button
            key={p}
            title={PLAN_TITLE[p]()}
            onClick={() => setIdx(i)}
            className={cx('h-1.5 flex-1 rounded-full transition-colors', i < idx ? 'bg-ink-3/50' : i === idx ? 'bg-brand' : 'bg-line')}
          />
        ))}
      </div>

      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{t("Способ {0} из {1}", idx + 1, order.length)}</div>
          <div className="text-[15px] font-bold">{PLAN_TITLE[plan]()}</div>
          <div className="mt-0.5 text-[12px] text-ink-3">{PLAN_WHY[plan]()}</div>
        </div>
        <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', scanning && 'animate-spin')} />} onClick={rescan}>
          {t("Пересканировать")}
        </Button>
      </div>

      {plan === 'port' && <PortPlan id={id} r={report} setR={setReport} onNext={next} onDone={(a) => setDone({ plan, address: a })} />}
      {plan === 'tunnel' && <TunnelPlan id={id} r={report} setR={setReport} onNext={next} onDone={(a) => setDone({ plan, address: a })} />}
      {plan === 'radmin' && <RadminPlan id={id} r={report} setR={setReport} onNext={next} onDone={(a) => setDone({ plan, address: a })} />}
      {plan === 'cloud' && <CloudPlan />}

      <div className="flex items-center justify-between border-t border-line-soft pt-2.5 text-[11.5px] text-ink-3">
        {idx > 0 ? (
          <button className="hover:text-ink-2" onClick={() => setIdx(idx - 1)}>
            ← {t("Предыдущий способ")}
          </button>
        ) : (
          <span />
        )}
        {idx < order.length - 1 && (
          <button className="flex items-center gap-1 hover:text-ink-2" onClick={next}>
            {t("Пропустить: {0}", PLAN_TITLE[order[idx + 1]]())} <ArrowRight className="size-3" />
          </button>
        )}
      </div>
      <p className="flex items-center gap-1.5 text-[11px] text-ink-3">
        <Router className="size-3.5" />
        {t("Друг в той же Wi‑Fi? Ему ничего этого не нужно: адрес {0}", `${report.lanIp}${report.port === 25565 ? '' : `:${report.port}`}`)}
      </p>
    </div>
  )
}
