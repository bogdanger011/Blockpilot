// «Переезд с Aternos»: the world .zip from Aternos → a ready server of the same version → a message for friends
// with the new address. No queue, no 'server is starting…' — the world lives on this computer from now on.
import { useEffect, useState } from 'react'
import { Copy, FileArchive, TriangleAlert } from 'lucide-react'
import type { CatalogType, CatalogVersion, ServerSummary, WorldZipInfo } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, Select, Spinner, Toggle } from '../components/ui'
import { CrackedFriendsField, EulaCheckbox, StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

const CORES: { id: CatalogType; label: string }[] = [
  { id: 'paper', label: t("Paper — если на Aternos были плагины") },
  { id: 'vanilla', label: t("Vanilla — чистая игра") },
  { id: 'fabric', label: 'Fabric' },
  { id: 'forge', label: 'Forge' },
  { id: 'neoforge', label: 'NeoForge' },
  { id: 'purpur', label: 'Purpur' }
]

/** Cores with mods: a first start without the mods wipes their blocks from the world. */
const MODDED: CatalogType[] = ['fabric', 'forge', 'neoforge']

/** The address friends should type: the tunnel, a virtual LAN (Radmin…) or the home network. */
async function friendAddress(s: ServerSummary): Promise<string> {
  if (s.config.tunnelAddress) return s.config.tunnelAddress
  const port = s.state.address.split(':').pop() || '25565'
  const a = await api.network.addresses().catch(() => null)
  const vpn = a?.vpn[0]?.address
  return vpn ? `${vpn}${port === '25565' ? '' : `:${port}`}` : s.state.address
}

export function AternosForm({ onClose }: { onClose: () => void }) {
  const progressMap = useApp((s) => s.progress)
  const [world, setWorld] = useState<WorldZipInfo | null>(null)
  const [type, setType] = useState<CatalogType>('paper')
  const [versions, setVersions] = useState<CatalogVersion[] | null>(null)
  const [version, setVersion] = useState('')
  const [eula, setEula] = useState(false)
  const [cracked, setCracked] = useState(false)
  // null = not touched: on for plain cores, off for modded ones
  const [startChoice, setStartChoice] = useState<boolean | null>(null)
  const modded = MODDED.includes(type)
  const startAfter = startChoice ?? !modded
  const [taskId, setTaskId] = useState('')
  const [state, setState] = useState<'form' | 'installing' | 'error' | 'done'>('form')
  const [error, setError] = useState('')
  const [created, setCreated] = useState<ServerSummary | null>(null)
  const [address, setAddress] = useState('')
  const progress = taskId ? progressMap[taskId] : undefined

  useEffect(() => {
    setVersions(null)
    let live = true
    api.servers.catalogVersions(type).then(
      (list) => {
        if (!live) return
        setVersions(list)
        // the world's own version when this core has it, otherwise the newest
        setVersion(world?.version && list.some((v) => v.id === world.version) ? world.version : (list[0]?.id ?? ''))
      },
      () => live && setVersions([])
    )
    return () => {
      live = false
    }
  }, [type, world])

  useEffect(() => {
    if (progress?.done && progress.error && state === 'installing') {
      setState('error')
      setError(progress.error)
    }
  }, [progress, state])

  const pick = async () => {
    try {
      const w = await api.servers.pickWorldZip()
      if (w) setWorld(w)
    } catch (e) {
      useApp.getState().toast('error', t("Не удалось прочитать архив"), errorMessage(e))
    }
  }

  const move = async () => {
    if (!world || !version) return
    const id = `aternos-${Date.now()}`
    setTaskId(id)
    setState('installing')
    setError('')
    try {
      const s = await api.servers.create(
        { type, version, name: world.name || undefined, javaPath: 'auto', acceptEula: eula, autoRcon: true, startAfter: startAfter && eula, offlineMode: cracked || undefined, worldZip: world.path },
        id
      )
      setCreated(s)
      setAddress(await friendAddress(s))
      useApp.getState().select(s.config.id)
      setState('done')
    } catch (e) {
      setState('error')
      setError(errorMessage(e).replace(/^\[[A-Z_]+\]\s*/, ''))
    }
  }

  const newer = !!world?.version && !!version && version !== world.version && /^\d/.test(world.version) && world.version.localeCompare(version, undefined, { numeric: true }) > 0

  if (state === 'done' && created) {
    const message = [
      t("Мы переехали с Aternos! Очередей больше нет, сервер работает сразу."),
      t("Новый адрес: {0}", address),
      t("Minecraft → Сетевая игра → выбери старый сервер → «Настроить» → вставь новый адрес → «Готово»."),
      t("Версия Minecraft: {0}", version)
    ].join('\n')
    return (
      <div className="space-y-3 animate-fade-in">
        <div className="rounded-xl border border-brand/40 bg-brand/8 p-3.5 text-[13px]">
          <div className="font-semibold">{t("Готово! Мир «{0}» переехал на твой сервер", world?.name ?? '')}</div>
          <div className="mt-1 text-[12px] text-ink-2">{t("Друзьям нужен новый адрес — старый адрес на aternos.me больше не твой сервер. Отправь им текст ниже.")}</div>
        </div>
        {modded && !(startAfter && eula) && <div className="text-[12px] text-warn-ink">{t("Сначала поставь моды во вкладке «Моды и плагины», потом запускай: без них сервер может удалить их блоки из мира.")}</div>}
        <pre className="rounded-lg border border-line-soft bg-input p-3 font-sans text-[12.5px] whitespace-pre-wrap">{message}</pre>
        <div className="text-[11.5px] text-ink-3">{t("Если друзья не из твоей сети, открой «Как друзьям подключиться» в шапке сервера — там Radmin, порт и проверка из интернета.")}</div>
        <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
          <Button
            icon={<Copy className="size-4" />}
            onClick={() => {
              copyText(message)
              useApp.getState().toast('success', t("Текст для друзей скопирован"))
            }}
          >
            {t("Скопировать для друзей")}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t("Закрыть")}
          </Button>
        </div>
      </div>
    )
  }

  if (state !== 'form') {
    const steps = progress?.steps ?? ['Java', t("Ядро сервера"), t("Настройка"), t("Запуск")]
    const cur = progress?.step ?? 0
    return (
      <div className="animate-fade-in">
        <div className="mb-3 text-[14px] font-semibold">{t("Переезд мира «{0}»", world?.name ?? '')}</div>
        {steps.map((s, i) => (
          <StepRow
            key={s}
            title={s}
            state={state === 'error' && i === cur ? 'error' : i < cur || progress?.done ? (state === 'error' && i >= cur ? 'pending' : 'done') : i === cur ? 'active' : 'pending'}
            phase={state === 'error' && i === cur ? error : i === cur ? progress?.phase : undefined}
            progress={i === cur ? progress?.progress : undefined}
          />
        ))}
        {state === 'error' && (
          <div className="mt-1 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12.5px] text-danger-ink">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 break-words">{error || t("Переезд не удался")}</div>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2 border-t border-line-soft pt-3">
          {state === 'error' ? (
            <Button onClick={() => setState('form')}>{t("Назад к настройкам")}</Button>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              {t("Скрыть окно")}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
        <div className="mb-1.5 font-semibold">{t("1. Скачай мир с Aternos")}</div>
        <ol className="list-decimal space-y-0.5 pl-5 text-ink-2">
          <li>{t("Зайди на aternos.org → свой сервер → «Миры».")}</li>
          <li>{t("У нужного мира нажми кнопку скачивания — придёт .zip.")}</li>
          <li>{t("Выбери этот .zip здесь. Распаковывать не нужно.")}</li>
        </ol>
        <div className="mt-2.5 flex items-center gap-3">
          <Button variant={world ? 'secondary' : 'primary'} icon={<FileArchive className="size-4" />} onClick={() => void pick()}>
            {world ? t("Другой архив") : t("Выбрать .zip мира")}
          </Button>
          {world && (
            <span className="min-w-0 truncate text-ink-2">
              <span className="font-semibold text-ink">{world.name}</span>
              {world.version ? ` · Minecraft ${world.version}` : ''} · {world.sizeMB} MB
            </span>
          )}
        </div>
      </div>

      {world && (
        <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3 animate-fade-in">
          <div className="text-[12.5px] font-semibold">{t("2. Какой был сервер")}</div>
          <div className="grid grid-cols-[1fr_160px] gap-2.5">
            <Select value={type} onChange={(e) => {
                setType(e.target.value as CatalogType)
                setStartChoice(null)
              }}>
              {CORES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
            {versions ? (
              <Select value={version} onChange={(e) => setVersion(e.target.value)}>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.id}
                    {v.id === world.version ? ` · ${t("как у мира")}` : ''}
                  </option>
                ))}
              </Select>
            ) : (
              <Spinner />
            )}
          </div>
          {newer && <div className="text-[11.5px] text-warn-ink">{t("Мир из Minecraft {0} — на сервере {1} он не откроется. Выбери {0} или новее.", world.version ?? '', version)}</div>}
          <div className="text-[11.5px] text-ink-3">{t("Плагины и моды с Aternos не переносятся — их добавишь во вкладке «Моды и плагины».")}</div>
          <CrackedFriendsField value={cracked} onChange={setCracked} />
          <EulaCheckbox checked={eula} onChange={setEula} note={t("(нужно для запуска)")} />
          <label className="flex items-center justify-between gap-3 text-[12.5px]">
            {t("Сразу запустить")}
            <Toggle checked={startAfter} onChange={setStartChoice} />
          </label>
          {modded && startAfter && <div className="text-[11.5px] text-warn-ink">{t("Сначала поставь моды во вкладке «Моды и плагины», потом запускай: без них сервер может удалить их блоки из мира.")}</div>}
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("Отмена")}
        </Button>
        <Button variant="primary" disabled={!world || !version || newer} onClick={() => void move()}>
          {t("Переехать")}
        </Button>
      </div>
    </div>
  )
}
