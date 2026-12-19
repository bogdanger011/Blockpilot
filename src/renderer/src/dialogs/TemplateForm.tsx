// «Готовый сервер»: a ready-made plugin server in one click — SMP for friends, anarchy, SkyBlock, hardcore.
import { useEffect, useState, type ReactNode } from 'react'
import { Flame, Skull, Sprout, TriangleAlert, Users } from 'lucide-react'
import type { CatalogVersion } from '@shared/types'
import { SERVER_TEMPLATES, type ServerTemplateId } from '@shared/templates'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { Button, Select, Spinner, Toggle, cx } from '../components/ui'
import { CrackedFriendsField, EulaCheckbox, StepRow } from './AddServerDialog'
import { t } from '@shared/i18n'

const ICON: Record<ServerTemplateId, ReactNode> = {
  smp: <Users className="size-5" />,
  anarchy: <Flame className="size-5" />,
  skyblock: <Sprout className="size-5" />,
  hardcore: <Skull className="size-5" />
}

export function TemplateForm({ onClose }: { onClose: () => void }) {
  const progressMap = useApp((s) => s.progress)
  const [picked, setPicked] = useState<ServerTemplateId>('smp')
  const [versions, setVersions] = useState<CatalogVersion[] | null>(null)
  const [version, setVersion] = useState('')
  const [eula, setEula] = useState(false)
  const [cracked, setCracked] = useState(false)
  const [startAfter, setStartAfter] = useState(true)
  const [taskId, setTaskId] = useState('')
  const [state, setState] = useState<'form' | 'installing' | 'error'>('form')
  const [error, setError] = useState('')
  const progress = taskId ? progressMap[taskId] : undefined
  const template = SERVER_TEMPLATES.find((x) => x.id === picked)!

  useEffect(() => {
    setVersions(null)
    let live = true
    api.servers.templateVersions(picked).then(
      (list) => {
        if (!live) return
        setVersions(list)
        setVersion((v) => (list.some((x) => x.id === v) ? v : (list[0]?.id ?? '')))
      },
      () => live && setVersions([])
    )
    return () => {
      live = false
    }
  }, [picked])

  useEffect(() => {
    if (progress?.done && progress.error && state === 'installing') {
      setState('error')
      setError(progress.error)
    }
  }, [progress, state])

  const create = async () => {
    const id = `template-${Date.now()}`
    setTaskId(id)
    setState('installing')
    setError('')
    try {
      const s = await api.servers.create(
        { type: 'paper', version, name: template.title(), javaPath: 'auto', acceptEula: eula, autoRcon: true, startAfter: startAfter && eula, offlineMode: cracked || undefined, template: picked },
        id
      )
      useApp.getState().select(s.config.id)
      useApp.getState().setTab(startAfter && eula ? 'console' : 'dashboard')
      useApp.getState().toast('success', t("Сервер «{0}» готов", template.title()), template.plugins.length ? t("Плагины: {0}", template.plugins.map((p) => p.name).join(', ')) : undefined)
      onClose()
    } catch (e) {
      setState('error')
      setError(errorMessage(e).replace(/^\[[A-Z_]+\]\s*/, ''))
    }
  }

  if (state !== 'form') {
    const steps = progress?.steps ?? ['Java', t("Ядро сервера"), t("Настройка"), t("Запуск")]
    const cur = progress?.step ?? 0
    return (
      <div className="animate-fade-in">
        <div className="mb-3 text-[14px] font-semibold">{template.title()}</div>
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
            <div className="min-w-0 flex-1 break-words">{error || t("Не удалось создать сервер")}</div>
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
      <div className="grid grid-cols-2 gap-2.5">
        {SERVER_TEMPLATES.map((x) => (
          <button
            key={x.id}
            onClick={() => setPicked(x.id)}
            className={cx('flex items-start gap-3 rounded-xl border p-3 text-left transition-colors', picked === x.id ? 'border-brand/60 bg-brand/8' : 'border-line-soft bg-card hover:border-line')}
          >
            <span className={cx('mt-0.5', picked === x.id ? 'text-brand' : 'text-ink-3')}>{ICON[x.id]}</span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold">{x.title()}</span>
              <span className="block text-[11.5px] text-ink-3">{x.description()}</span>
              {x.plugins.length > 0 && <span className="mt-1 block text-[11px] text-ink-2">{x.plugins.map((p) => p.name).join(' · ')}</span>}
            </span>
          </button>
        ))}
      </div>
      <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3">
        <label className="flex items-center justify-between gap-3 text-[12.5px]">
          <span>
            {t("Версия Minecraft")}
            <span className="block text-[11px] text-ink-3">{t("Ядро Paper. В списке только версии, для которых есть все плагины шаблона.")}</span>
          </span>
          {versions ? (
            <Select className="w-40" value={version} onChange={(e) => setVersion(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </Select>
          ) : (
            <Spinner />
          )}
        </label>
        <CrackedFriendsField value={cracked} onChange={setCracked} />
        <EulaCheckbox checked={eula} onChange={setEula} note={t("(нужно для запуска)")} />
        <label className="flex items-center justify-between gap-3 text-[12.5px]">
          {t("Сразу запустить")}
          <Toggle checked={startAfter} onChange={setStartAfter} />
        </label>
      </div>
      <div className="flex justify-end gap-2 border-t border-line-soft pt-3">
        <Button variant="ghost" onClick={onClose}>
          {t("Отмена")}
        </Button>
        <Button variant="primary" disabled={!version} onClick={() => void create()}>
          {t("Создать сервер")}
        </Button>
      </div>
    </div>
  )
}
