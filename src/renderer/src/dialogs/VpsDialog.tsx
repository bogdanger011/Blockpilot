// «Сервер 24/7»: a step-by-step guide to a free Oracle Cloud server (or any Ubuntu/Debian VPS) and a
// one-click install of the BlockPilot web panel on it over SSH.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ChevronRight, Cloud, Copy, ExternalLink, Eye, EyeOff, FileKey, KeyRound, Loader2, RefreshCw, Server, Trash2 } from 'lucide-react'
import type { VpsResult, VpsStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, Field, Input, Modal, Segmented, cx } from '../components/ui'
import { t } from '@shared/i18n'

type Step = 0 | 1 | 2 | 3 | 4

const STEPS: { title: string; hint: string }[] = [
  { title: t("Что это"), hint: t("и что понадобится") },
  { title: t("Регистрация"), hint: t("аккаунт Oracle Cloud") },
  { title: t("Создать сервер"), hint: t("бесплатный ARM, 24 ГБ") },
  { title: t("Открыть порты"), hint: t("25565, 19132") },
  { title: t("Установка"), hint: t("BlockPilot сам") }
]

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <button type="button" className="inline-flex items-center gap-1 text-brand hover:underline" onClick={() => void api.app.openExternal(href)}>
      {children}
      <ExternalLink className="size-3" />
    </button>
  )
}

/** "Menu → Item" path as in the Oracle console (English labels, as the site shows them). */
function Ui({ children }: { children: ReactNode }) {
  return <span className="rounded bg-raised px-1.5 py-px font-medium whitespace-nowrap text-ink">{children}</span>
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-2.5">
      {items.map((it, i) => (
        <li key={i} className="flex gap-3">
          <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-brand/15 text-[11px] font-semibold text-brand">{i + 1}</span>
          <div className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-ink-2">{it}</div>
        </li>
      ))}
    </ol>
  )
}

function Note({ tone = 'info', title, children }: { tone?: 'info' | 'warn'; title?: string; children: ReactNode }) {
  return (
    <div className={cx('rounded-xl border p-3 text-[12px] leading-relaxed', tone === 'warn' ? 'border-warn/35 bg-warn/8 text-ink-2' : 'border-info/25 bg-info/8 text-ink-2')}>
      {title && <div className="mb-0.5 flex items-center gap-1.5 font-semibold text-ink">{tone === 'warn' && <AlertTriangle className="size-3.5 text-warn" />}{title}</div>}
      {children}
    </div>
  )
}

function Trouble({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-xl border border-line-soft">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-ink-2 hover:text-ink" onClick={() => setOpen(!open)}>
        <ChevronRight className={cx('size-3.5 transition-transform', open && 'rotate-90')} />
        {t("Если что-то пошло не так")}
      </button>
      {open && <div className="space-y-1.5 border-t border-line-soft px-3 py-2.5 text-[12px] leading-relaxed text-ink-3">{children}</div>}
    </div>
  )
}

function CopyLine({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const toast = useApp((s) => s.toast)
  const [show, setShow] = useState(!secret)
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line-soft bg-input px-3 py-2">
      <span className="w-20 shrink-0 text-[11.5px] text-ink-3">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold">{show ? value : '•••••-•••••-•••••-•••••'}</span>
      {secret && (
        <button className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" onClick={() => setShow(!show)} title={show ? t("Скрыть") : t("Показать")}>
          {show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </button>
      )}
      <button
        className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink"
        title={t("Скопировать")}
        onClick={() => {
          copyText(value)
          toast('success', t("Скопировано"), secret ? undefined : value)
        }}
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- steps

function Intro({ other, setOther }: { other: boolean; setOther: (v: boolean) => void }) {
  return (
    <div className="space-y-3.5">
      <div className="grid grid-cols-3 gap-2">
        {[
          [t("Работает всегда"), t("Сервер Minecraft живёт в дата-центре и не зависит от твоего компьютера: выключил ПК — друзья играют дальше.")],
          [t("Бесплатно"), t("Oracle Cloud Free Tier даёт бесплатный сервер ARM: до 4 ядер и 24 ГБ памяти. Хватает даже на сборку модов.")],
          [t("Та же панель"), t("Управляешь в браузере — интерфейс как в программе. Панель открывается через защищённый SSH-туннель и не торчит в интернет.")]
        ].map(([title, text]) => (
          <div key={title} className="rounded-xl border border-line-soft bg-card p-3">
            <div className="text-[12.5px] font-semibold">{title}</div>
            <div className="mt-1 text-[11.5px] leading-relaxed text-ink-3">{text}</div>
          </div>
        ))}
      </div>
      <div>
        <div className="mb-1.5 text-[12.5px] font-semibold">{t("Что понадобится")}</div>
        <ul className="list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-ink-2">
          <li>{t("Банковская карта Visa или Mastercard для проверки личности. Oracle временно блокирует около 1 $ и возвращает. Деньги не списываются, пока сам не перейдёшь на платный тариф. Российские карты Oracle не принимает.")}</li>
          <li>{t("Аккаунт Oracle можно завести только с 18 лет и на карту владельца. Если тебе меньше 18 — попроси родителей зарегистрироваться со своей картой. Нет подходящей карты — есть другие пути: старый ноутбук, который можно не выключать, или любой другой VPS (галочка «Другой VPS» ниже).")}</li>
          <li>{t("Почта и телефон для подтверждения.")}</li>
          <li>{t("Минут 20–30. Дальше всё делает BlockPilot.")}</li>
        </ul>
      </div>
      <Note tone="warn" title={t("Честно о минусах")}>
        <ul className="list-disc space-y-1 pl-4">
          <li>{t("Бесплатных серверов иногда «нет в наличии» (Out of capacity) — тогда пробуют позже или с меньшими ресурсами. На шаге 3 есть советы.")}</li>
          <li>{t("Oracle может забрать бесплатный сервер, который неделями почти ничего не делает. Режим сна на нём лучше не включать.")}</li>
          <li>{t("Условия Oracle могут меняться — сверяйся с их сайтом.")}</li>
        </ul>
      </Note>
      <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-line-soft p-3 text-[12.5px] hover:bg-card">
        <input type="checkbox" className="size-4 accent-brand" checked={other} onChange={(e) => setOther(e.target.checked)} />
        <span>
          {t("У меня уже есть другой VPS (Ubuntu или Debian)")}
          <span className="block text-[11.5px] text-ink-3">{t("Сразу к установке: понадобятся IP, пользователь и ключ или пароль.")}</span>
        </span>
      </label>
    </div>
  )
}

function Register() {
  return (
    <div className="space-y-3.5">
      <Steps
        items={[
          <>
            {t("Открой страницу бесплатного тарифа:")} <Link href="https://www.oracle.com/cloud/free/">oracle.com/cloud/free</Link> {t("и нажми")} <Ui>Start for free</Ui>.
          </>,
          <>
            <Ui>Country/Territory</Ui> {t("— страна, где выпущена твоя карта. Имя и фамилию пиши латиницей, как на карте. Введи почту и нажми")} <Ui>Verify my email</Ui>{t(", затем открой ссылку из письма.")}
          </>,
          <>
            {t("Придумай пароль. В поле")} <Ui>Cloud Account Name</Ui> {t("впиши любое имя латиницей, например steve-mc.")} <b className="text-ink">{t("Запиши его")}</b> {t("— оно нужно для входа.")}
          </>,
          <>
            <Ui>Home Region</Ui> {t("— где будет стоять сервер.")} <b className="text-ink">{t("Поменять потом нельзя")}</b>{t(", и бесплатный сервер создаётся только в этом регионе. Выбирай ближайший к игрокам. Для России и СНГ это Европа: Germany Central (Frankfurt), Netherlands Northwest (Amsterdam), Sweden Central (Stockholm) и подобные. Самые популярные регионы чаще бывают переполнены.")}
          </>,
          <>{t("Заполни адрес и телефон (латиницей).")}</>,
          <>
            <Ui>Add payment verification method</Ui> → <Ui>Credit Card</Ui> {t("→ данные карты. Oracle проверит карту небольшой блокировкой и вернёт деньги.")}
          </>,
          <>
            {t("Прими соглашение и нажми")} <Ui>Start my free trial</Ui>
            {t(". Аккаунт создаётся 5–15 минут, придёт письмо «Your Oracle Cloud account is ready».")}
          </>
        ]}
      />
      <Note title={t("Про пробный период")}>
        {t("Первые 30 дней Oracle даёт ещё и пробный баланс на 300 $. Когда он закончится, всё с пометкой Always Free продолжит работать бесплатно. Не нажимай")} <Ui>Upgrade to Paid</Ui>{t(" — и платить ничего не придётся.")}{' '}
        {t("Одно исключение: если бесплатных серверов неделями «нет в наличии» (Out of capacity), переход на Pay As You Go почти всегда это решает, а всё с пометкой Always Free остаётся бесплатным. Но тогда платным станет всё, что без этой пометки, — создавай только Always Free.")}
      </Note>
      <Trouble>
        <p>{t("• «Карта отклонена»: попробуй другую карту (не виртуальную и не предоплаченную) или включи в банке оплату за рубежом и онлайн-платежи.")}</p>
        <p>{t("• Нет письма — проверь «Спам». Ссылки из писем Oracle действуют ограниченное время: если истекла, начни регистрацию заново.")}</p>
        <p>{t("• Ошибка «Error processing transaction» часто бывает, когда страна в форме не совпадает со страной карты или адрес написан кириллицей.")}</p>
      </Trouble>
    </div>
  )
}

function CreateVm() {
  return (
    <div className="space-y-3.5">
      <Steps
        items={[
          <>
            {t("Войди на")} <Link href="https://cloud.oracle.com">cloud.oracle.com</Link>{t(": Cloud Account Name → Next → почта и пароль.")}
          </>,
          <>
            {t("Меню ☰ слева сверху →")} <Ui>Compute</Ui> → <Ui>Instances</Ui> → <Ui>Create instance</Ui>.
          </>,
          <>
            <Ui>Name</Ui>{t(": например blockpilot.")}
          </>,
          <>
            {t("В блоке")} <Ui>Image and shape</Ui> {t("нажми")} <Ui>Edit</Ui>{t(":")}
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>
                <Ui>Change image</Ui> → <Ui>Ubuntu</Ui> → <Ui>Canonical Ubuntu 24.04</Ui> {t("(обычная, не Minimal) →")} <Ui>Select image</Ui>.
              </li>
              <li>
                <Ui>Change shape</Ui> → <Ui>Ampere</Ui> → <Ui>VM.Standard.A1.Flex</Ui>{t(". Number of OCPUs:")} <b className="text-ink">4</b>{t(", Amount of memory (GB):")} <b className="text-ink">24</b> → <Ui>Select shape</Ui>
                {t(". Рядом должна быть пометка Always Free-eligible.")}
              </li>
            </ul>
          </>,
          <>
            <Ui>Networking</Ui>
            {t(": оставь как есть (создастся новая сеть). Проверь, что включено")} <Ui>Automatically assign public IPv4 address</Ui>.
          </>,
          <>
            <Ui>Add SSH keys</Ui> → <Ui>Generate a key pair for me</Ui> → {t("нажми")} <Ui>Save private key</Ui>
            {t(". Скачается файл вида ssh-key-2026-…key.")} <b className="text-ink">{t("Сохрани его: без него к серверу не подключиться, второй раз Oracle его не покажет.")}</b>
          </>,
          <>
            {t("Boot volume не трогай. Нажми")} <Ui>Create</Ui>
            {t(". Через 1–3 минуты статус станет")} <Ui>RUNNING</Ui>
            {t(". На странице сервера скопируй")} <Ui>Public IP address</Ui>{t(" — он понадобится на шаге 5.")}
          </>
        ]}
      />
      <Trouble>
        <p>
          {t("• «Out of capacity for shape VM.Standard.A1.Flex» — свободных бесплатных серверов сейчас нет. Попробуй: другой")} <Ui>Availability domain</Ui> {t("в блоке Placement (AD-2, AD-3); 2 OCPU и 12 ГБ вместо 4 и 24; позже, ночью мест обычно больше.")}
        </p>
        <p>{t("• Не выбирай VM.Standard.E2.1.Micro: он тоже бесплатный, но там всего 1 ГБ памяти — для Minecraft мало.")}</p>
        <p>{t("• Забыл сохранить ключ — проще всего удалить сервер (Terminate) и создать заново, на этот раз сохранив ключ.")}</p>
      </Trouble>
    </div>
  )
}

function Ports() {
  return (
    <div className="space-y-3.5">
      <p className="text-[12.5px] leading-relaxed text-ink-2">{t("Oracle закрывает всё, кроме SSH. Открой порты для игры. Это делается один раз. Порт панели открывать не нужно: она работает через SSH.")}</p>
      <Steps
        items={[
          <>
            {t("На странице сервера найди")} <Ui>Primary VNIC</Ui> {t("(вкладка Networking или блок Instance details) и нажми на ссылку")} <Ui>Subnet</Ui>.
          </>,
          <>
            {t("В подсети открой")} <Ui>Security</Ui> {t("(или Security Lists) →")} <Ui>Default Security List for …</Ui>.
          </>,
          <>
            <Ui>Security rules</Ui> → <Ui>Add Ingress Rules</Ui>{t(":")}
            <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-line-soft bg-input p-2.5 font-mono text-[12px]">
              <span className="text-ink-3">Source CIDR</span>
              <span>0.0.0.0/0</span>
              <span className="text-ink-3">IP Protocol</span>
              <span>TCP</span>
              <span className="text-ink-3">Destination Port Range</span>
              <span>25565,19132</span>
            </div>
            {t("Галочку")} <Ui>Stateless</Ui> {t("не ставь. Если поле не принимает порты через запятую — добавь два правила: 25565 и 19132. Потом нажми")} <Ui>Add Ingress Rules</Ui>.
          </>,
          <>
            {t("Ещё одно правило для Bedrock:")}
            <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-line-soft bg-input p-2.5 font-mono text-[12px]">
              <span className="text-ink-3">Source CIDR</span>
              <span>0.0.0.0/0</span>
              <span className="text-ink-3">IP Protocol</span>
              <span>UDP</span>
              <span className="text-ink-3">Destination Port Range</span>
              <span>19132</span>
            </div>
          </>
        ]}
      />
      <div className="overflow-hidden rounded-xl border border-line-soft text-[12px]">
        {[
          ['25565', 'TCP', t("Minecraft Java — сюда заходят друзья")],
          ['19132', 'TCP + UDP', t("Bedrock: телефоны и Windows 10/11 (если включишь)")],
          ['22', 'TCP', t("SSH — уже открыт: через него ставится BlockPilot и открывается панель")]
        ].map(([port, proto, what]) => (
          <div key={port} className="flex gap-3 border-b border-line-soft px-3 py-1.5 last:border-0">
            <span className="w-14 font-mono font-semibold">{port}</span>
            <span className="w-20 text-ink-3">{proto}</span>
            <span className="text-ink-2">{what}</span>
          </div>
        ))}
      </div>
      <Note>{t("Файрвол внутри самого сервера (iptables в Ubuntu от Oracle) BlockPilot откроет сам при установке.")}</Note>
    </div>
  )
}

function Install({ other, status, reload }: { other: boolean; status: VpsStatus | null; reload: () => Promise<void> }) {
  const saved = status?.saved
  const [host, setHost] = useState(saved?.host ?? '')
  const [user, setUser] = useState(saved?.user ?? (other ? 'root' : 'ubuntu'))
  const [port, setPort] = useState(String(saved?.port ?? 22))
  const [auth, setAuth] = useState<'key' | 'password'>(saved && !saved.keyPath ? 'password' : 'key')
  const [keyPath, setKeyPath] = useState(saved?.keyPath ?? '')
  const [passphrase, setPassphrase] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<{ line: string; step?: string }[]>([])
  const [result, setResult] = useState<VpsResult | null>(null)
  const [panelPassword, setPanelPassword] = useState<string | null>(null)
  /** Back to the form to update / reinstall a saved server. */
  const [editing, setEditing] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)

  useEffect(() => api.on('vps:log', (e) => setLog((l) => [...l, e])), [])
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [log])
  useEffect(() => {
    if (status?.hasPassword) void api.vps.password().then(setPanelPassword)
  }, [status?.hasPassword])

  const install = async () => {
    setBusy(true)
    setLog([])
    setResult(null)
    const r = await run(() =>
      api.vps.install({ host: host.trim(), port: Number(port) || 22, user: user.trim(), keyPath: auth === 'key' ? keyPath : undefined, keyPassphrase: auth === 'key' && passphrase ? passphrase : undefined, password: auth === 'password' ? password : undefined })
    )
    setBusy(false)
    if (r) {
      setEditing(false)
      setResult(r)
      if (r.password) setPanelPassword(r.password)
      toast('success', t("BlockPilot установлен на сервер"), r.panelUrl)
    }
    await reload()
  }

  const panelUrl = result?.panelUrl ?? saved?.panelUrl
  const sshPort = Number(/:(\d+)\/?$/.exec(panelUrl ?? '')?.[1]) || 8080
  const sshTarget = saved ?? { host: host.trim(), user: user.trim(), port: Number(port) || 22 }
  // with an Oracle key the plain command fails with "Permission denied (publickey)": point ssh at the key file
  const keyFile = saved?.keyPath ?? (auth === 'key' ? keyPath : '')
  const tunnelCommand = `ssh -L ${sshPort}:127.0.0.1:${sshPort}${sshTarget.port !== 22 ? ` -p ${sshTarget.port}` : ''}${keyFile ? ` -i "${keyFile}"` : ''} ${sshTarget.user}@${sshTarget.host}`
  /** Password-auth VPS: the SSH password typed in the form opens the tunnel too (never saved). */
  const sshPassword = auth === 'password' && password ? password : undefined
  const reachable = result?.reachable ?? saved?.reachable
  const done = !!panelUrl && !busy && !editing

  return (
    <div className="space-y-3.5">
      {!done && (
        <>
          <div className="grid grid-cols-[1fr_140px_90px] gap-2.5">
            <Field label={t("IP-адрес сервера (Public IP address)")}>
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="140.238.12.34" spellCheck={false} />
            </Field>
            <Field label={t("Пользователь")}>
              <Input value={user} onChange={(e) => setUser(e.target.value)} spellCheck={false} />
            </Field>
            <Field label={t("Порт SSH")}>
              <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
            </Field>
          </div>
          {other && <Segmented value={auth} onChange={setAuth} options={[{ value: 'key', label: t("Файл ключа") }, { value: 'password', label: t("Пароль") }]} />}
          {auth === 'key' ? (
            <div className="grid grid-cols-[1fr_200px] gap-2.5">
              <Field label={t("Файл приватного ключа (.key)")} hint={!other ? t("Тот, что сохранил кнопкой «Save private key» на шаге 3") : undefined}>
                <div className="flex gap-2">
                  <Input value={keyPath} readOnly placeholder={t("не выбран")} className="font-mono text-[12px]" />
                  <Button
                    icon={<FileKey className="size-4" />}
                    onClick={async () => {
                      const p = await api.app.selectFile(t("Файл ключа SSH"), undefined, [])
                      if (p) setKeyPath(p)
                    }}
                  >
                    {t("Выбрать")}
                  </Button>
                </div>
              </Field>
              <Field label={t("Пароль ключа")} hint={t("если есть (обычно нет)")}>
                <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
              </Field>
            </div>
          ) : (
            <Field label={t("Пароль SSH")} hint={t("Не сохраняется — только для этой установки")}>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          )}
          <div className="flex items-center gap-3">
            <Button variant="primary" size="lg" icon={<Server className="size-4" />} loading={busy} disabled={!host.trim() || !user.trim() || (auth === 'key' ? !keyPath : !password)} onClick={() => void install()}>
              {saved ? t("Установить / обновить BlockPilot на сервере") : t("Установить BlockPilot на сервер")}
            </Button>
            <span className="text-[11.5px] text-ink-3">{t("1–3 минуты. Сервер Minecraft создашь потом в панели.")}</span>
          </div>
        </>
      )}

      {log.length > 0 && (
        <div ref={logRef} className="max-h-[170px] space-y-0.5 overflow-y-auto rounded-xl border border-line-soft bg-deep p-2.5 font-mono text-[11.5px]">
          {log.map((l, i) => (
            <div key={i} className={cx(l.step ? 'text-ink' : 'text-ink-3', l.line.startsWith('⚠') && 'text-warn-ink')}>
              {l.step && (busy && i === log.length - 1 ? <Loader2 className="mr-1.5 inline size-3 animate-spin" /> : <CheckCircle2 className="mr-1.5 inline size-3 text-brand" />)}
              {l.line}
            </div>
          ))}
        </div>
      )}

      {done && (
        <div className="space-y-3">
          <div className={cx('rounded-xl border p-3.5', reachable ? 'border-brand/40 bg-brand/8' : 'border-warn/35 bg-warn/8')}>
            <div className="flex items-center gap-2 text-[13.5px] font-semibold">
              {reachable ? <CheckCircle2 className="size-4.5 text-brand" /> : <AlertTriangle className="size-4.5 text-warn" />}
              {reachable ? t("Готово! BlockPilot работает на сервере") : t("BlockPilot установлен, но панель на сервере не отвечает")}
            </div>
            {!reachable && <div className="mt-1 text-[12px] text-ink-2">{t("Подожди минуту и нажми «Проверить ещё раз». Не помогло — посмотри журнал на сервере: journalctl -u blockpilot -n 50")}</div>}
            {result?.gamePortOpen === false && (
              <div className="mt-1.5 text-[12px] text-warn-ink">{t("Порт 25565 закрыт снаружи — друзья пока не зайдут. Открой его в Oracle: шаг 4 «Открыть порты» (Security List → Ingress Rules), галочку Stateless не ставь.")}</div>
            )}
            {result?.gamePortOpen === true && <div className="mt-1.5 text-[12px] text-ink-2">{t("Порт 25565 открыт снаружи ✓ Друзья смогут зайти.")}</div>}
            {saved?.os && <div className="mt-1 text-[11.5px] text-ink-3">{saved.host} · {saved.os} · {saved.arch} · {saved.memMB ? `${Math.round(saved.memMB / 1024)} GB RAM` : ''}</div>}
          </div>
          <div className="text-[12px] text-ink-3">{t("Панель не открыта в интернет: кнопка «Открыть панель» подключается к ней через SSH. С другого компьютера — та же команда в терминале, потом http://localhost:{0}", sshPort)}</div>
          <CopyLine label={t("SSH-туннель")} value={tunnelCommand} />
          {saved && !saved.keyPath && (
            // a password-auth VPS: the SSH password is never saved, so ask for it to open the panel
            <Field label={t("Пароль SSH (нужен, чтобы открыть панель; не сохраняется)")}>
              <Input
                type="password"
                value={password}
                onChange={(e) => {
                  setAuth('password')
                  setPassword(e.target.value)
                }}
              />
            </Field>
          )}
          {panelPassword ? <CopyLine label={t("Пароль")} value={panelPassword} secret /> : <div className="text-[12px] text-ink-3">{t("Пароль панели не сохранён на этом компьютере — нажми «Новый пароль».")}</div>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<ExternalLink className="size-4" />} onClick={() => void run(() => api.vps.openPanel(sshPassword))}>
              {t("Открыть панель")}
            </Button>
            {!reachable && (
              <Button
                icon={<RefreshCw className="size-4" />}
                onClick={async () => {
                  const ok = await run(() => api.vps.check(sshPassword))
                  toast(ok ? 'success' : 'warning', ok ? t("Панель открывается ✓") : t("Панель на сервере пока не отвечает"))
                  setResult(null)
                  await reload()
                }}
              >
                {t("Проверить ещё раз")}
              </Button>
            )}
            <Button
              icon={<KeyRound className="size-4" />}
              onClick={async () => {
                const r = await confirm({ title: t("Новый пароль панели?"), message: t("На сервере будет задан новый случайный пароль, все браузеры выйдут из панели."), confirmLabel: t("Сменить") })
                if (!r.ok) return
                const pw = await run(() => api.vps.resetPassword(auth === 'password' ? password : undefined))
                if (pw) {
                  setPanelPassword(pw)
                  toast('success', t("Пароль изменён"))
                }
              }}
            >
              {t("Новый пароль")}
            </Button>
            <Button
              icon={<RefreshCw className="size-4" />}
              onClick={() => {
                setResult(null)
                setLog([])
                setEditing(true)
              }}
            >
              {t("Обновить BlockPilot на сервере")}
            </Button>
            <Button
              variant="ghost"
              icon={<Trash2 className="size-4" />}
              onClick={async () => {
                const r = await confirm({ title: t("Забыть сервер?"), message: t("BlockPilot забудет адрес, ключ и пароль панели на этом компьютере. На самом сервере ничего не удалится."), confirmLabel: t("Забыть") })
                if (!r.ok) return
                await run(() => api.vps.forget())
                setResult(null)
                setPanelPassword(null)
                await reload()
              }}
            >
              {t("Забыть сервер")}
            </Button>
          </div>
          <div className="rounded-xl border border-line-soft bg-card p-3">
            <div className="mb-1.5 text-[12.5px] font-semibold">{t("Что дальше")}</div>
            <Steps
              items={[
                <>{t("Открой панель и войди с паролем.")}</>,
                <>{t("Нажми «Добавить сервер» — дальше всё как в программе: ядро, версия, моды.")}</>,
                <>
                  {t("Друзьям дай адрес")} <b className="font-mono text-ink">{saved?.host ?? host}</b> {t("— порт 25565 указывать не нужно.")}
                </>,
                <>{t("Режим сна на Oracle не включай: простаивающий бесплатный сервер Oracle может забрать.")}</>
              ]}
            />
          </div>
        </div>
      )}
    </div>
  )
}

export function VpsDialog() {
  const close = () => useApp.getState().openDialog(null)
  const [status, setStatus] = useState<VpsStatus | null>(null)
  const [step, setStep] = useState<Step>(0)
  const [other, setOther] = useState(false)
  const reload = async () => setStatus((await run(() => api.vps.status())) ?? null)
  useEffect(() => {
    void api.vps.status().then((s) => {
      setStatus(s)
      if (s.saved) setStep(4)
    })
  }, [])

  const visible: Step[] = other ? [0, 4] : [0, 1, 2, 3, 4]
  const idx = visible.indexOf(step)
  return (
    <Modal open onClose={close} width={900} icon={<Cloud className="size-4" />} title={t("Сервер 24/7")} subtitle={t("Бесплатный сервер в Oracle Cloud: Minecraft работает, даже когда твой компьютер выключен")}>
      {status && !status.available ? (
        <Note tone="warn">{t("Установка на VPS доступна только в программе на компьютере.")}</Note>
      ) : (
        <div className="flex gap-5">
          <nav className="w-[190px] shrink-0 space-y-1">
            {STEPS.map((s, i) =>
              visible.includes(i as Step) ? (
                <button
                  key={i}
                  onClick={() => setStep(i as Step)}
                  className={cx('flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors', step === i ? 'bg-elevated' : 'hover:bg-elevated/50')}
                >
                  <span
                    className={cx(
                      'mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                      i < step || (i === 4 && status?.saved) ? 'bg-brand text-on-brand' : step === i ? 'bg-brand/20 text-brand' : 'bg-raised text-ink-3'
                    )}
                  >
                    {i < step || (i === 4 && status?.saved) ? '✓' : visible.indexOf(i as Step) + 1}
                  </span>
                  <span className="min-w-0">
                    <span className={cx('block text-[12.5px] font-medium', step === i ? 'text-ink' : 'text-ink-2')}>{s.title}</span>
                    <span className="block text-[11px] text-ink-3">{s.hint}</span>
                  </span>
                </button>
              ) : null
            )}
          </nav>
          <div className="min-h-[440px] min-w-0 flex-1">
            <div className="mb-3 text-[15px] font-semibold">
              {t("Шаг {0}.", idx + 1)} {STEPS[step].title}
            </div>
            <div className="max-h-[58vh] overflow-y-auto pr-1">
              {step === 0 && <Intro other={other} setOther={setOther} />}
              {step === 1 && <Register />}
              {step === 2 && <CreateVm />}
              {step === 3 && <Ports />}
              {step === 4 && <Install other={other} status={status} reload={reload} />}
            </div>
            <div className="mt-4 flex justify-between border-t border-line-soft pt-3">
              <Button variant="ghost" disabled={idx <= 0} onClick={() => setStep(visible[idx - 1])}>
                {t("Назад")}
              </Button>
              {idx < visible.length - 1 && (
                <Button variant="primary" onClick={() => setStep(visible[idx + 1])}>
                  {step === 0 ? t("Начать") : t("Готово, дальше")}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
