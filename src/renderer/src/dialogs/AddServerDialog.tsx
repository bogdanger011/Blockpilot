// "+ Add server": one-click wizard for a new server (any core, any version, Java included)
// or import of an existing server folder (auto-detect).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Coffee,
  Download,
  FolderInput,
  FolderOpen,
  Loader2,
  PackagePlus,
  Rocket,
  Search,
  Server,
  TriangleAlert,
  X
} from 'lucide-react'
import type { CatalogType, CatalogVersion, FolderInspection, JavaInstall, ServerIconPreset, ServerType } from '@shared/types'
import { AIKAR_FLAGS, SERVER_TYPE_LABELS, pickJava, recommendedJavaFor } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { Badge, Button, Field, Input, Modal, ProgressBar, Segmented, Select, Spinner, Toggle, cx } from '../components/ui'
import { ICON_PRESETS, BlockIcon } from '../components/ServerIcon'
import { t } from '@shared/i18n'
import { AternosForm } from './AternosForm'
import { TemplateForm } from './TemplateForm'
import { ModpackForm } from './ModpackForm'

// ------------------------------------------------------------------ shared pieces

/** Downloads/locates a Java and reports progress inline. */
export function useJavaInstaller() {
  const progressMap = useApp((s) => s.progress)
  const [taskId, setTaskId] = useState<string | null>(null)
  const install = async (major: number): Promise<JavaInstall | undefined> => {
    const id = `java-${major}-${Date.now()}`
    setTaskId(id)
    const j = await run(() => api.java.ensure(major, id))
    setTaskId(null)
    return j
  }
  return { install, busy: taskId !== null, progress: taskId ? progressMap[taskId] : undefined }
}

export function JavaPicker({
  value,
  onChange,
  recommended,
  allowAuto = false
}: {
  value: string
  onChange: (v: string) => void
  recommended: number
  allowAuto?: boolean
}) {
  const [list, setList] = useState<JavaInstall[] | null>(null)
  const java = useJavaInstaller()
  useEffect(() => {
    void api.java.detect().then((l) => {
      setList(l)
      if (!allowAuto && (!value || value === 'java') && l.length) {
        const best = pickJava(l, recommended) ?? l[0]
        onChange(best.path)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // When the target Minecraft version changes, switch to a matching Java if the current one does not fit.
  useEffect(() => {
    if (!list?.length || value === 'auto') return
    const cur = list.find((j) => j.path === value)
    if (cur && pickJava([cur], recommended)) return
    const best = pickJava(list, recommended)
    if (best && best.path !== value) onChange(best.path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recommended, list])

  const current = list?.find((j) => j.path === value)
  const suitable = list ? pickJava(list, recommended) : undefined
  return (
    <Field
      label="Java"
      hint={
        value === 'auto' ? (
          suitable ? (
            <span>{t("Будет использована Java")} {suitable.version} ({suitable.vendor ?? t("установлена")})</span>
          ) : (
            <span className="text-info-ink">Java {recommended} {t("будет скачана автоматически при установке (Eclipse Temurin, ~45 МБ)")}</span>
          )
        ) : current && !pickJava([current], recommended) ? (
          <span className="text-warn-ink">{t("⚠ Нужна Java")} {recommended}{recommended > 8 ? '+' : ''} {t("(выбрана")} {current.major})</span>
        ) : (
          <span>{t("Нужна Java")} {recommended}{recommended > 8 ? t(" или новее") : ''}</span>
        )
      }
    >
      <div className="flex gap-2">
        <Select value={value} onChange={(e) => onChange(e.target.value)}>
          {allowAuto && <option value="auto">{t("Автоматически (рекомендуется)")}</option>}
          {list === null && <option>{t("Поиск установленных Java…")}</option>}
          {!allowAuto && <option value="java">{t("java (из PATH)")}</option>}
          {list?.map((j) => (
            <option key={j.path} value={j.path}>
              Java {j.major} — {j.vendor ?? ''} {j.version} — {j.path}
              {pickJava([j], recommended) && j.major === recommended ? '  ★' : ''}
            </option>
          ))}
          {value && value !== 'java' && value !== 'auto' && list && !list.some((j) => j.path === value) && <option value={value}>{value}</option>}
        </Select>
        {!suitable && list && value !== 'auto' && (
          <Button
            variant="primary"
            loading={java.busy}
            icon={<Download className="size-4" />}
            onClick={async () => {
              const j = await java.install(recommended)
              if (!j) return
              setList((l) => [...(l ?? []).filter((x) => x.path !== j.path), j])
              onChange(j.path)
            }}
          >
            {t("Скачать Java")} {recommended}
          </Button>
        )}
        <Button
          icon={<Coffee className="size-4" />}
          onClick={async () => {
            const p = await api.app.selectFile(t("Выберите исполняемый файл java"), undefined, [])
            if (!p) return
            const probe = await api.java.probe(p)
            if (!probe) return useApp.getState().toast('error', t("Это не Java"), p)
            setList((l) => [...(l ?? []).filter((x) => x.path !== probe.path), probe])
            onChange(probe.path)
          }}
        >
          {t("Обзор@@browse")}
        </Button>
      </div>
      {java.progress && (
        <div className="mt-1.5 space-y-1">
          <div className="text-[11px] text-ink-2">{java.progress.phase}</div>
          <ProgressBar value={java.progress.progress ?? 0} tone="blue" />
        </div>
      )}
    </Field>
  )
}

export function RamField({ value, onChange, auto }: { value: number; onChange: (v: number) => void; auto?: boolean }) {
  const total = useApp((s) => s.info?.totalMemGB ?? 16)
  const max = Math.max(2, Math.min(64, total - 1))
  return (
    <Field label={t("Выделенная память (ОЗУ): {0} ГБ{1}", value, auto ? t(" — подобрано автоматически") : '')} hint={t("На компьютере {0} ГБ. Оставьте 2–4 ГБ системе.", total)}>
      <div className="flex items-center gap-3">
        <input type="range" min={1} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="flex-1 accent-brand" />
        <Input className="w-16 text-center" value={value} onChange={(e) => onChange(Math.max(1, Math.min(max, Number(e.target.value) || 1)))} />
      </div>
    </Field>
  )
}

function IconPicker({ value, onChange }: { value: ServerIconPreset; onChange: (v: ServerIconPreset) => void }) {
  return (
    <Field label={t("Иконка (если нет server-icon.png)")}>
      <div className="flex gap-2">
        {ICON_PRESETS.map((p) => (
          <button key={p} type="button" onClick={() => onChange(p)} className={cx('rounded-lg p-1 transition-all', value === p ? 'bg-brand/20 ring-2 ring-brand' : 'hover:bg-elevated')}>
            <BlockIcon preset={p} size={28} />
          </button>
        ))}
      </div>
    </Field>
  )
}

/** "Friends play on TLauncher?": the server lets in players without a licence (online-mode=false). */
export function CrackedFriendsField({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="space-y-1.5 rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
      <label className="flex items-center justify-between gap-3">
        <span>
          {t("Друзья играют на TLauncher (без лицензии)")}
          <span className="block text-[11px] text-ink-3">{t("Сервер будет пускать игроков без лицензии.")}</span>
        </span>
        <Toggle checked={value} onChange={onChange} />
      </label>
      {value && (
        <div className="text-[11.5px] text-warn-ink">
          {t("Без лицензии зайти под любым ником, даже под вашим, сможет любой, кто знает адрес. Если сервер не только для своих, включите белый список во вкладке «Админ-панель».")}
        </div>
      )}
    </div>
  )
}

export function EulaCheckbox({ checked, onChange, note }: { checked: boolean; onChange: (v: boolean) => void; note?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-[12.5px]">
      <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {t("Я принимаю")}{' '}
        <button type="button" className="text-brand hover:underline" onClick={() => void api.app.openExternal('https://aka.ms/MinecraftEULA')}>
          Minecraft EULA
        </button>
        {note && <span className="text-ink-3"> {note}</span>}
      </span>
    </label>
  )
}

// ------------------------------------------------------------------ new server wizard

const CORES: { id: CatalogType; title: string; desc: string; tag?: string; icon: ServerIconPreset }[] = [
  { id: 'paper', title: 'Paper', desc: t("Плагины (EssentialsX, LuckPerms, WorldEdit). Быстрый и стабильный"), tag: t("Популярный"), icon: 'grass' },
  { id: 'fabric', title: 'Fabric', desc: t("Моды и оптимизация (Lithium, Simple Voice Chat)"), icon: 'sand' },
  { id: 'forge', title: 'Forge', desc: t("Классические моды и модпаки — от 1.5 до новейших"), icon: 'stone' },
  { id: 'neoforge', title: 'NeoForge', desc: t("Современные большие модпаки (1.20.2+)"), icon: 'nether' },
  { id: 'vanilla', title: 'Vanilla', desc: t("Чистая игра от Mojang, любые версии и снапшоты"), icon: 'diamond' },
  { id: 'purpur', title: 'Purpur', desc: t("Paper + сотни дополнительных настроек"), icon: 'end' }
]
const CORE_LABEL = Object.fromEntries(CORES.map((c) => [c.id, c.title])) as Record<CatalogType, string>
const POPULAR = ['1.21.1', '1.20.1', '1.19.2', '1.18.2', '1.16.5', '1.12.2', '1.8.8', '1.7.10']

type WizardState = 'form' | 'installing' | 'error'

export function StepRow({ title, state, phase, progress }: { title: string; state: 'pending' | 'active' | 'done' | 'error'; phase?: string; progress?: number }) {
  return (
    <div className="flex gap-3">
      <div
        className={cx(
          'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border',
          state === 'done' && 'border-brand bg-brand text-on-brand',
          state === 'active' && 'border-info text-info',
          state === 'pending' && 'border-line text-ink-3',
          state === 'error' && 'border-danger bg-danger/15 text-danger'
        )}
      >
        {state === 'done' ? <Check className="size-3.5" /> : state === 'active' ? <Loader2 className="size-3.5 animate-spin" /> : state === 'error' ? <X className="size-3.5" /> : null}
      </div>
      <div className="min-w-0 flex-1 pb-4">
        <div className={cx('text-[13px] font-medium', state === 'pending' && 'text-ink-3')}>{title}</div>
        {(state === 'active' || state === 'error') && phase && (
          <div className={cx('mt-0.5 truncate text-[11.5px]', state === 'error' ? 'text-danger-ink' : 'text-ink-2')} title={phase}>
            {phase}
          </div>
        )}
        {state === 'active' && progress !== undefined && <ProgressBar value={progress} tone="blue" className="mt-1.5" />}
      </div>
    </div>
  )
}

function CreateWizard({ onClose }: { onClose: () => void }) {
  const info = useApp((s) => s.info)
  const progressMap = useApp((s) => s.progress)
  const [core, setCore] = useState<CatalogType>('paper')
  const [unstable, setUnstable] = useState(false)
  const [versions, setVersions] = useState<Record<string, CatalogVersion[]>>({})
  const [loadError, setLoadError] = useState<string>()
  const [version, setVersion] = useState('')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [java, setJava] = useState('auto')
  const [installed, setInstalled] = useState<JavaInstall[] | null>(null)
  const [required, setRequired] = useState(21)
  const [ramManual, setRamManual] = useState<number | null>(null)
  const [parent, setParent] = useState('')
  const [eula, setEula] = useState(false)
  const [startAfter, setStartAfter] = useState(true)
  const [cracked, setCracked] = useState(false)
  const [autoRcon, setAutoRcon] = useState(true)
  const [aikar, setAikar] = useState(true)
  const [icon, setIcon] = useState<ServerIconPreset>('grass')
  const [advanced, setAdvanced] = useState(false)
  const [state, setState] = useState<WizardState>('form')
  const [error, setError] = useState('')
  const [taskId, setTaskId] = useState('')
  const versionKey = `${core}:${unstable}`
  const list = versions[versionKey]
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void api.java.detect().then(setInstalled)
  }, [])

  useEffect(() => {
    setLoadError(undefined)
    if (versions[versionKey]) {
      if (!versions[versionKey].some((v) => v.id === version)) setVersion(versions[versionKey][0]?.id ?? '')
      return
    }
    api.servers
      .catalogVersions(core, unstable)
      .then((v) => {
        setVersions((m) => ({ ...m, [versionKey]: v }))
        setVersion((cur) => (v.some((x) => x.id === cur) ? cur : (v.find((x) => x.stable)?.id ?? v[0]?.id ?? '')))
      })
      .catch((e) => setLoadError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionKey])

  useEffect(() => {
    if (!version) return
    setRequired(recommendedJavaFor(version))
    let alive = true
    void api.java.requirement(version).then((r) => alive && setRequired(r))
    return () => {
      alive = false
    }
  }, [version])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (list ?? []).filter((v) => !q || v.id.toLowerCase().includes(q))
  }, [list, query])
  const popular = useMemo(() => POPULAR.filter((p) => list?.some((v) => v.id === p)), [list])
  const latest = list?.find((v) => v.stable)?.id

  const total = info?.totalMemGB ?? 16
  const modded = core === 'forge' || core === 'neoforge' || core === 'fabric'
  const autoRam = modded ? Math.min(8, Math.max(4, Math.floor(total / 3))) : Math.min(6, Math.max(2, Math.floor(total / 4)))
  const ram = ramManual ?? autoRam
  const javaFound = installed ? pickJava(installed, required) : undefined
  const defaultName = version ? `${CORE_LABEL[core]} ${version}` : CORE_LABEL[core]
  const serversDir = parent || info?.defaultServersDir || ''
  const progress = taskId ? progressMap[taskId] : undefined

  useEffect(() => {
    if (!progress?.done || state !== 'installing') return
    if (progress.error) {
      setState('error')
      setError(progress.error)
    }
  }, [progress, state])

  const install = async () => {
    const id = `create-${Date.now()}`
    setTaskId(id)
    setState('installing')
    setError('')
    try {
      const created = await api.servers.create(
        {
          name: name.trim() || undefined,
          parentDirectory: parent || undefined,
          type: core,
          version,
          javaPath: java,
          memoryMaxGB: ramManual ?? 0,
          acceptEula: eula,
          autoRcon,
          icon,
          jvmArgs: aikar ? AIKAR_FLAGS : '',
          startAfter: startAfter && eula,
          offlineMode: cracked || undefined
        },
        id
      )
      useApp.getState().select(created.config.id)
      useApp.getState().setTab(startAfter && eula ? 'console' : 'dashboard')
      useApp.getState().toast('success', t("Сервер установлен"), startAfter && eula ? t("{0} запускается — первый старт генерирует мир", created.config.name) : created.config.name)
      onClose()
    } catch (err) {
      setState('error')
      setError(String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').replace(/^\[[A-Z_]+\]\s*/, ''))
    }
  }

  if (state !== 'form') {
    const steps = progress?.steps ?? ['Java', t("Ядро сервера"), t("Настройка"), t("Запуск")]
    const cur = progress?.step ?? 0
    return (
      <div className="animate-fade-in">
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-line-soft bg-card p-3">
          <BlockIcon preset={icon} size={36} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{name.trim() || defaultName}</div>
            <div className="text-[11.5px] text-ink-3">
              {CORE_LABEL[core]} {version} · Java {required} · {ram} {t("ГБ ОЗУ")}
            </div>
          </div>
        </div>
        <div className="px-1">
          {steps.map((title, i) => (
            <StepRow
              key={title}
              title={title === t("Запуск") && !(startAfter && eula) ? t("Запуск (пропущен)") : title}
              state={state === 'error' && i === cur ? 'error' : i < cur || progress?.done ? (state === 'error' && i >= cur ? 'pending' : 'done') : i === cur ? 'active' : 'pending'}
              phase={state === 'error' && i === cur ? error : i === cur ? progress?.phase : undefined}
              progress={i === cur ? progress?.progress : undefined}
            />
          ))}
        </div>
        {state === 'error' ? (
          <div className="mt-1 flex items-start gap-2 rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12.5px] text-danger-ink">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 break-words whitespace-pre-line">{error || t("Установка не удалась")}</div>
          </div>
        ) : (
          <p className="text-[11.5px] text-ink-3">{t("Можно не ждать: установка продолжится, даже если закрыть окно.")}</p>
        )}
        <div className="mt-4 flex justify-end gap-2 border-t border-line-soft pt-3">
          {state === 'error' ? (
            <>
              <Button variant="ghost" onClick={onClose}>
                {t("Закрыть")}
              </Button>
              <Button variant="primary" onClick={() => setState('form')}>
                {t("Назад к настройкам")}
              </Button>
            </>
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
    <div className="space-y-4">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[12px] font-semibold text-ink-2">{t("1. Какой сервер нужен?")}</div>
          <div className="text-[11px] text-ink-3">{t("Плагины → Paper · Моды → Fabric или Forge (под что сделаны моды) · Без всего → Vanilla")}</div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {CORES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setCore(c.id)
                setIcon(c.icon)
              }}
              className={cx(
                'flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition-all',
                core === c.id ? 'border-brand/60 bg-brand/10 ring-1 ring-brand/40' : 'border-line bg-card hover:border-line-strong'
              )}
            >
              <BlockIcon preset={c.icon} size={26} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                  {c.title}
                  {c.tag && <Badge tone="green">{c.tag}</Badge>}
                </div>
                <div className="text-[11px] leading-snug text-ink-3">{c.desc}</div>
              </div>
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="text-[12px] font-semibold text-ink-2">
            {t("2. Версия Minecraft")} {list && <span className="font-normal text-ink-3">{t("· доступно")} {list.length}</span>}
          </div>
          {core !== 'purpur' && core !== 'neoforge' && (
            <label className="flex items-center gap-2 text-[11.5px] text-ink-2">
              {t("Снапшоты и пре-релизы")}
              <Toggle checked={unstable} onChange={setUnstable} />
            </label>
          )}
        </div>
        {loadError ? (
          <div className="rounded-xl border border-danger/25 bg-danger/8 p-3 text-[12px] text-danger-ink">{t("Не удалось загрузить список версий:")} {loadError}</div>
        ) : !list ? (
          <div className="flex h-[124px] items-center justify-center rounded-xl border border-line-soft bg-input">
            <Spinner />
          </div>
        ) : (
          <div className="rounded-xl border border-line-soft bg-input p-2">
            <div className="mb-2 flex items-center gap-2">
              <div className="relative w-40 shrink-0">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Найти версию")} className="h-7 pl-7 text-[12px]" />
              </div>
              <div className="flex min-w-0 flex-wrap gap-1">
                {latest && (
                  <button type="button" onClick={() => setVersion(latest)} className={cx('rounded-md px-2 py-0.5 text-[11.5px]', version === latest ? 'bg-brand text-on-brand' : 'bg-brand/12 text-brand-ink hover:bg-brand/20')}>
                    {t("Последняя ·")} {latest}
                  </button>
                )}
                {popular
                  .filter((p) => p !== latest)
                  .map((p) => (
                    <button key={p} type="button" onClick={() => setVersion(p)} className={cx('rounded-md px-2 py-0.5 text-[11.5px]', version === p ? 'bg-brand text-on-brand' : 'bg-fg/6 text-ink-2 hover:bg-fg/10')}>
                      {p}
                    </button>
                  ))}
              </div>
            </div>
            <div ref={listRef} className="grid max-h-[88px] grid-cols-6 gap-1 overflow-y-auto pr-1">
              {filtered.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setVersion(v.id)}
                  className={cx(
                    'truncate rounded-md px-1.5 py-1 text-[11.5px] tabular-nums transition-colors',
                    version === v.id ? 'bg-brand font-semibold text-on-brand' : 'text-ink-2 hover:bg-fg/6',
                    !v.stable && version !== v.id && 'text-ink-3 italic'
                  )}
                  title={v.stable ? v.id : t("{0} (нестабильная)", v.id)}
                >
                  {v.id}
                </button>
              ))}
              {filtered.length === 0 && <div className="col-span-6 py-3 text-center text-[12px] text-ink-3">{t("Нет такой версии")}</div>}
            </div>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-line-soft bg-card p-3">
        <div className="mb-2 text-[12px] font-semibold text-ink-2">{t("3. Всё остальное настроится само")}</div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12.5px]">
          <div className="flex items-center gap-2">
            <Coffee className="size-4 text-ink-3" />
            {java !== 'auto' ? (
              <span>{t("Java: выбрана вручную")}</span>
            ) : !installed ? (
              <span className="text-ink-3">{t("Проверка Java…")}</span>
            ) : javaFound ? (
              <span>
                Java {required}: <span className="text-brand-ink">{t("уже установлена ✓")}</span>
              </span>
            ) : (
              <span>
                Java {required}: <span className="text-info-ink">{t("скачается автоматически")}</span>
              </span>
            )}
          </div>
          <div className="truncate text-ink-2">{t("ОЗУ:")} {ram} {t("ГБ")}{ramManual === null ? t(" (авто)") : ''}</div>
          <div className="col-span-2 truncate text-ink-3" title={serversDir}>
            {t("Папка:")} {serversDir}
            {serversDir.includes('\\') ? '\\' : '/'}
            {(name.trim() || defaultName).replace(/\s+/g, '-')}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-[1fr_auto] items-end gap-3">
          <Field label={t("Название")}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={defaultName} />
          </Field>
          <label className="flex h-8 items-center gap-2 text-[12.5px]">
            {t("Сразу запустить")}
            <Toggle checked={startAfter} onChange={setStartAfter} />
          </label>
        </div>
        <div className="mt-3">
          <EulaCheckbox checked={eula} onChange={setEula} note={startAfter ? t("(нужно для запуска)") : undefined} />
        </div>
      </div>

      <CrackedFriendsField value={cracked} onChange={setCracked} />

      <div>
        <button type="button" className="flex items-center gap-1.5 text-[12px] text-ink-2 hover:text-ink" onClick={() => setAdvanced(!advanced)}>
          {advanced ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          {t("Дополнительно: Java, ОЗУ, папка, иконка, RCON")}
        </button>
        {advanced && (
          <div className="mt-3 space-y-4 animate-fade-in">
            <JavaPicker value={java} onChange={setJava} recommended={required} allowAuto />
            <RamField value={ram} onChange={setRamManual} auto={ramManual === null} />
            <Field label={t("Где создать")}>
              <div className="flex gap-2">
                <Input value={parent} placeholder={info?.defaultServersDir} onChange={(e) => setParent(e.target.value)} />
                <Button icon={<FolderOpen className="size-4" />} onClick={async () => setParent((await api.app.selectDirectory(t("Где создать сервер"))) ?? parent)}>
                  {t("Выбрать")}
                </Button>
              </div>
            </Field>
            <IconPicker value={icon} onChange={setIcon} />
            <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
              <label className="flex items-center justify-between gap-3">
                <span>
                  {t("Автонастройка RCON")} <span className="block text-[11px] text-ink-3">{t("TPS, живые данные игроков, вывод команд. Только локально.")}</span>
                </span>
                <Toggle checked={autoRcon} onChange={setAutoRcon} />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span>
                  {t("JVM-флаги Aikar")} <span className="block text-[11px] text-ink-3">{t("Оптимизированный сборщик мусора — меньше лагов.")}</span>
                </span>
                <Toggle checked={aikar} onChange={setAikar} />
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line-soft pt-3">
        {startAfter && !eula && <span className="mr-auto text-[11.5px] text-warn-ink">{t("Отметьте EULA, чтобы сервер можно было запустить")}</span>}
        <Button variant="ghost" onClick={onClose}>
          {t("Отмена")}
        </Button>
        <Button variant="primary" size="lg" icon={<Rocket className="size-4" />} disabled={!version || (startAfter && !eula)} onClick={() => void install()}>
          {t("Установить")} {CORE_LABEL[core]} {version}
        </Button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ import existing folder

function ImportForm({ onClose }: { onClose: () => void }) {
  const select = useApp((s) => s.select)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [ram, setRam] = useState(4)
  const [java, setJava] = useState('java')
  const [icon, setIcon] = useState<ServerIconPreset>('grass')
  const [autoRcon, setAutoRcon] = useState(true)
  const [aikar, setAikar] = useState(true)
  const [eula, setEula] = useState(false)
  const [dir, setDir] = useState('')
  const [inspect, setInspect] = useState<FolderInspection | null>(null)
  const [jar, setJar] = useState('')
  const [type, setType] = useState<ServerType>('unknown')
  const [version, setVersion] = useState('')

  const pickDir = async () => {
    const d = await api.app.selectDirectory(t("Папка существующего сервера"))
    if (!d) return
    setDir(d)
    const r = await run(() => api.servers.inspectFolder(d))
    if (!r) return
    setInspect(r)
    setName((n) => n || r.suggestedName)
    setJar(r.suggestedJar)
    setType(r.type)
    setVersion(r.version)
    if (r.memoryMaxGB) setRam(r.memoryMaxGB)
    setEula(r.eulaAccepted)
  }

  const submit = async () => {
    setBusy(true)
    const created = await run(() =>
      api.servers.add({ name, directory: dir, jarFile: jar, javaPath: java, memoryMaxGB: ram, jvmArgs: aikar ? AIKAR_FLAGS : '', type, version, autoRcon, icon, acceptEula: eula })
    )
    setBusy(false)
    if (created) {
      useApp.getState().toast('success', t("Сервер добавлен"), created.config.name)
      select(created.config.id)
      onClose()
    }
  }

  return (
    <div className="space-y-4">
      <Field label={t("Папка сервера")}>
        <div className="flex gap-2">
          <Input value={dir} readOnly placeholder="C:\Servers\survival" />
          <Button icon={<FolderOpen className="size-4" />} onClick={() => void pickDir()}>
            {t("Выбрать")}
          </Button>
        </div>
      </Field>
      {!inspect ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-line p-3 text-[12px] text-ink-3">
          <PackagePlus className="size-4" />
          {t("Выберите папку — тип ядра, версия, jar-файл, EULA и иконка определятся автоматически.")}
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-line-soft bg-card p-3 animate-fade-in">
            <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="text-ink-3">{t("Обнаружено:")}</span>
              <Badge tone="green">{SERVER_TYPE_LABELS[inspect.type]}</Badge>
              {inspect.version && <Badge tone="blue">{inspect.version}</Badge>}
              {inspect.hasWorld && <Badge>{t("мир есть")}</Badge>}
              {inspect.hasProperties && <Badge>server.properties</Badge>}
              {inspect.eulaAccepted ? <Badge tone="green">{t("EULA принята")}</Badge> : <Badge tone="yellow">{t("EULA не принята")}</Badge>}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label={t("Название")} className="col-span-3">
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label={t("Файл запуска (.jar / args)")} className="col-span-3">
                <div className="flex gap-2">
                  <Select value={jar} onChange={(e) => setJar(e.target.value)}>
                    {inspect.jarCandidates.length === 0 && <option value="">{t("jar не найден")}</option>}
                    {inspect.jarCandidates.map((j) => (
                      <option key={j} value={j}>
                        {j}
                      </option>
                    ))}
                    {jar && !inspect.jarCandidates.includes(jar) && <option value={jar}>{jar}</option>}
                  </Select>
                  <Button
                    onClick={async () => {
                      const p = await api.app.selectFile(t("Выберите jar сервера"), dir, ['jar', 'txt'])
                      if (p) setJar(p)
                    }}
                  >
                    {t("Обзор@@browse")}
                  </Button>
                </div>
              </Field>
              <Field label={t("Тип")}>
                <Select value={type} onChange={(e) => setType(e.target.value as ServerType)}>
                  {Object.entries(SERVER_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("Версия Minecraft")}>
                <Input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.21.1" />
              </Field>
            </div>
          </div>
          <JavaPicker value={java} onChange={setJava} recommended={recommendedJavaFor(version)} />
          <RamField value={ram} onChange={setRam} />
          <IconPicker value={icon} onChange={setIcon} />
          <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
            <label className="flex items-center justify-between gap-3">
              <span>{t("Автонастройка RCON")}</span>
              <Toggle checked={autoRcon} onChange={setAutoRcon} />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span>{t("JVM-флаги Aikar")}</span>
              <Toggle checked={aikar} onChange={setAikar} />
            </label>
            <EulaCheckbox checked={eula} onChange={setEula} note={inspect.eulaAccepted ? t("(уже принята)") : '(eula.txt → eula=true)'} />
          </div>
        </>
      )}
      <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("Отмена")}
        </Button>
        <Button variant="primary" size="lg" disabled={!name.trim() || !dir || !jar || busy} loading={busy} icon={<FolderInput className="size-4" />} onClick={() => void submit()}>
          {t("Импортировать")}
        </Button>
      </div>
    </div>
  )
}

export function AddServerDialog() {
  const close = () => useApp.getState().openDialog(null)
  const [mode, setMode] = useState<'create' | 'template' | 'modpack' | 'aternos' | 'import'>('create')
  return (
    <Modal
      open
      onClose={close}
      width={720}
      icon={<Server className="size-4" />}
      title={t("Добавить сервер")}
      subtitle={
        mode === 'create'
          ? t("Выберите ядро и версию — Java, ядро и настройки BlockPilot установит сам")
          : mode === 'template'
            ? t("Настроенный сервер на плагинах в одну кнопку")
            : mode === 'modpack'
            ? t("Готовая сборка модов с Modrinth или CurseForge — сервер соберётся сам, без клиентских модов")
            : mode === 'aternos'
              ? t("Мир с Aternos → готовый сервер у тебя: без очередей и ожидания запуска")
              : t("Подключите папку уже существующего сервера")
      }
    >
      <div className="space-y-4">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'create', label: t("Новый сервер") },
            { value: 'template', label: t("Готовый сервер") },
            { value: 'modpack', label: t("Сборка модов") },
            { value: 'aternos', label: t("Переезд с Aternos") },
            { value: 'import', label: t("Импорт папки") }
          ]}
        />
        {mode === 'create' ? <CreateWizard onClose={close} /> : mode === 'template' ? <TemplateForm onClose={close} /> : mode === 'modpack' ? <ModpackForm onClose={close} /> : mode === 'aternos' ? <AternosForm onClose={close} /> : <ImportForm onClose={close} />}
      </div>
    </Modal>
  )
}

