// Settings → «Внешний вид»: theme, accent colour, density, scale, server list position, server tabs.
// Changes apply at once and are kept on this device.
import { useState, type ReactNode } from 'react'
import { Eye, EyeOff, GripVertical, Palette, RotateCcw } from 'lucide-react'
import { clsx } from 'clsx'
import { ACCENTS, useAppearance, type Appearance } from '../appearance'
import type { TabId } from '../store'
import { Segmented } from '../components/ui'
import { t } from '@shared/i18n'

const TAB_LABEL: Record<TabId, () => string> = {
  dashboard: () => t("Обзор"),
  console: () => t("Консоль"),
  players: () => t("Игроки"),
  mods: () => t("Моды и плагины"),
  files: () => t("Файлы"),
  properties: () => t("Свойства сервера"),
  admin: () => t("Админ-панель"),
  backups: () => t("Бэкапы"),
  updates: () => t("Обновления")
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <span>
        {label}
        {hint && <span className="block text-[11px] text-ink-3">{hint}</span>}
      </span>
      {children}
    </div>
  )
}

export function AppearanceSection() {
  const a = useAppearance((s) => s.a)
  const set = useAppearance((s) => s.set)
  const reset = useAppearance((s) => s.reset)
  const [drag, setDrag] = useState<TabId | null>(null)

  const move = (from: TabId, to: TabId) => {
    if (from === to) return
    const order = a.tabOrder.filter((x) => x !== from)
    order.splice(order.indexOf(to), 0, from)
    set({ tabOrder: order })
  }
  const toggle = (id: TabId) => set({ hiddenTabs: a.hiddenTabs.includes(id) ? a.hiddenTabs.filter((x) => x !== id) : [...a.hiddenTabs, id] })

  return (
    <div className="space-y-2 rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
      <div className="flex items-center gap-2 font-semibold">
        <Palette className="size-4 text-ink-3" />
        {t("Внешний вид")}
        <button className="ml-auto flex items-center gap-1 text-[11.5px] font-normal text-ink-3 hover:text-ink" onClick={reset} title={t("Вернуть оформление по умолчанию")}>
          <RotateCcw className="size-3.5" />
          {t("Сбросить")}
        </button>
      </div>

      <Row label={t("Тема")} hint={a.theme === 'system' ? t("Следует за темой Windows") : undefined}>
        <Segmented<Appearance['theme']>
          value={a.theme}
          onChange={(v) => set({ theme: v })}
          options={[
            { value: 'dark', label: t("Тёмная") },
            { value: 'black', label: t("Чёрная") },
            { value: 'light', label: t("Светлая") },
            { value: 'system', label: t("Системная") }
          ]}
        />
      </Row>

      <Row label={t("Акцентный цвет")} hint={t("Кнопки, статусы, выделение")}>
        <div className="flex items-center gap-1.5">
          {ACCENTS.map((c) => (
            <button
              key={c}
              aria-label={c}
              onClick={() => set({ accent: c })}
              className={clsx('size-5 rounded-full border-2 transition-transform hover:scale-110', a.accent === c ? 'border-ink' : 'border-transparent')}
              style={{ background: c }}
            />
          ))}
          <label className={clsx('relative size-5 cursor-pointer overflow-hidden rounded-full border-2', ACCENTS.includes(a.accent) ? 'border-line-strong' : 'border-ink')} title={t("Свой цвет")} style={{ background: 'conic-gradient(#ef4444, #eab308, #22c55e, #3b82f6, #8b5cf6, #ef4444)' }}>
            <input type="color" value={a.accent} onChange={(e) => set({ accent: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
          </label>
        </div>
      </Row>

      <Row label={t("Плотность")} hint={t("Компактная — больше помещается на экране")}>
        <Segmented<Appearance['density']>
          value={a.density}
          onChange={(v) => set({ density: v })}
          options={[
            { value: 'normal', label: t("Обычная") },
            { value: 'compact', label: t("Компактная") }
          ]}
        />
      </Row>

      <Row label={t("Масштаб")}>
        <div className="flex items-center gap-2">
          <input type="range" min={90} max={125} step={5} value={a.scale} onChange={(e) => set({ scale: Number(e.target.value) })} className="w-28 accent-brand" />
          <span className="w-10 text-right text-ink-3">{a.scale}%</span>
        </div>
      </Row>

      <Row label={t("Список серверов")}>
        <Segmented<Appearance['sidebar']>
          value={a.sidebar}
          onChange={(v) => set({ sidebar: v })}
          options={[
            { value: 'left', label: t("Слева") },
            { value: 'right', label: t("Справа") },
            { value: 'icons', label: t("Только иконки") }
          ]}
        />
      </Row>

      <div className="pt-1">
        <div>{t("Вкладки сервера")}</div>
        <div className="mb-1.5 text-[11px] text-ink-3">{t("Перетащите, чтобы поменять порядок; глаз — показать или скрыть. «Обзор» скрыть нельзя.")}</div>
        <div className="flex flex-wrap gap-1.5">
          {a.tabOrder.map((id) => {
            const hidden = a.hiddenTabs.includes(id)
            return (
              <div
                key={id}
                draggable
                onDragStart={() => setDrag(id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => drag && move(drag, id)}
                onDragEnd={() => setDrag(null)}
                className={clsx('flex cursor-grab items-center gap-1 rounded-lg border px-1.5 py-1 select-none', drag === id ? 'border-brand' : 'border-line', hidden && 'opacity-50')}
              >
                <GripVertical className="size-3.5 text-ink-3" />
                <span className={clsx(hidden && 'line-through')}>{TAB_LABEL[id]()}</span>
                {id !== 'dashboard' && (
                  <button className="rounded p-0.5 text-ink-3 hover:text-ink" onClick={() => toggle(id)} title={hidden ? t("Показать") : t("Скрыть")}>
                    {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
