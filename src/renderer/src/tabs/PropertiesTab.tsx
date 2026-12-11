// Graphical editor for server.properties (known keys get proper controls, unknown keys stay editable as text).
import { useEffect, useMemo, useState } from 'react'
import { Eye, EyeOff, RotateCcw, Save, Search, SlidersHorizontal } from 'lucide-react'
import { PROPERTY_GROUPS, PROPERTY_KEYS, PROPERTY_SCHEMA, type PropertyDef } from '@shared/propertiesSchema'
import { api } from '../api'
import { run, useApp } from '../store'
import { Badge, Button, Card, Input, Select, Spinner, Toggle, cx } from '../components/ui'
import { t } from '@shared/i18n'

function Control({ def, value, onChange, locked }: { def: PropertyDef; value: string; onChange: (v: string) => void; locked: boolean }) {
  const [show, setShow] = useState(false)
  switch (def.kind) {
    case 'boolean':
      return <Toggle checked={value === 'true'} onChange={(v) => onChange(String(v))} disabled={locked} />
    case 'enum':
      return (
        <Select className="w-44" value={value} onChange={(e) => onChange(e.target.value)} disabled={locked}>
          {!def.options?.some((o) => o.value === value) && <option value={value}>{value || '—'}</option>}
          {def.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      )
    case 'number':
      return (
        <Input
          className="w-28 text-right tabular-nums"
          inputMode="numeric"
          value={value}
          disabled={locked}
          onChange={(e) => onChange(e.target.value.replace(/[^\d-]/g, ''))}
          min={def.min}
          max={def.max}
        />
      )
    case 'password':
      return (
        <div className="flex w-56 items-center gap-1">
          <Input type={show ? 'text' : 'password'} value={value} disabled={locked} onChange={(e) => onChange(e.target.value)} />
          <button className="rounded p-1 text-ink-3 hover:text-ink" onClick={() => setShow(!show)} title={show ? t("Скрыть") : t("Показать")}>
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
      )
    default:
      return <Input className="w-64" value={value} disabled={locked} onChange={(e) => onChange(e.target.value)} />
  }
}

export function PropertiesTab({ serverId }: { serverId: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === serverId))
  const [original, setOriginal] = useState<Record<string, string> | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)
  const running = server?.state.status !== 'offline' && server?.state.status !== 'crashed'
  const autoRcon = server?.config.autoRcon ?? false

  const load = async () => {
    const r = await run(() => api.properties.get(serverId))
    if (r) {
      setOriginal(r)
      setValues(r)
    }
  }
  useEffect(() => {
    setOriginal(null)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId])

  const changed = useMemo(() => Object.keys(values).filter((k) => values[k] !== (original?.[k] ?? undefined)), [values, original])
  const query = q.trim().toLowerCase()
  const visible = (d: { key: string; label?: string }) => !query || d.key.includes(query) || d.label?.toLowerCase().includes(query)
  const unknownKeys = Object.keys(values)
    .filter((k) => !PROPERTY_KEYS.has(k))
    .sort()

  if (!original)
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    )

  const valueOf = (d: PropertyDef) => values[d.key] ?? d.default ?? ''

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-2.5">
        <SlidersHorizontal className="size-4 text-brand" />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold">server.properties</div>
          <div className="text-[11.5px] text-ink-3">
            {Object.keys(original).length === 0
              ? t("Файл ещё не создан — значения по умолчанию, сохранение создаст файл.")
              : running
                ? t("Сервер запущен: изменения вступят в силу после перезапуска.")
                : t("Изменения применятся при следующем запуске.")}
          </div>
        </div>
        <div className="relative w-60">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-3" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Поиск параметра…")} className="pl-8" />
        </div>
        <Button variant="ghost" icon={<RotateCcw className="size-4" />} disabled={!changed.length} onClick={() => setValues(original)}>
          {t("Сбросить")}
        </Button>
        <Button
          variant="primary"
          icon={<Save className="size-4" />}
          loading={saving}
          disabled={!changed.length}
          onClick={async () => {
            setSaving(true)
            const patch = Object.fromEntries(changed.map((k) => [k, values[k]]))
            const ok = await run(() => api.properties.save(serverId, patch).then(() => true), t("Сохранено параметров: {0}", changed.length))
            setSaving(false)
            if (ok) setOriginal({ ...original, ...patch })
          }}
        >
          {t("Сохранить")}{changed.length ? ` (${changed.length})` : ''}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="columns-1 gap-4 xl:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid">
          {PROPERTY_GROUPS.map((g) => {
            const defs = PROPERTY_SCHEMA.filter((d) => d.group === g.id && visible(d))
            if (!defs.length) return null
            return (
              <Card key={g.id} title={g.label} actions={g.id === 'rcon' && autoRcon ? <Badge tone="blue">{t("управляется BlockPilot")}</Badge> : undefined}>
                <div className="divide-y divide-line-soft">
                  {defs.map((d) => {
                    const locked = !!d.rcon && autoRcon && d.key !== 'broadcast-console-to-ops'
                    const isChanged = values[d.key] !== undefined && values[d.key] !== original[d.key]
                    return (
                      <div key={d.key} className="flex items-center gap-4 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-[12.5px] font-medium">
                            {d.label}
                            {isChanged && <span className="size-1.5 rounded-full bg-warn" title={t("Изменено")} />}
                          </div>
                          <div className="truncate font-mono text-[10.5px] text-ink-3">{d.key}</div>
                          {d.description && <div className="mt-0.5 text-[11px] text-ink-3">{d.description}</div>}
                        </div>
                        <Control def={d} value={valueOf(d)} locked={locked} onChange={(v) => setValues({ ...values, [d.key]: v })} />
                      </div>
                    )
                  })}
                </div>
              </Card>
            )
          })}
          {unknownKeys.filter((k) => visible({ key: k })).length > 0 && (
            <Card title={t("Прочие параметры")}>
              <div className="divide-y divide-line-soft">
                {unknownKeys
                  .filter((k) => visible({ key: k }))
                  .map((k) => (
                    <div key={k} className="flex items-center gap-4 px-4 py-2">
                      <div className={cx('min-w-0 flex-1 truncate font-mono text-[11.5px]', values[k] !== original[k] ? 'text-warn' : 'text-ink-2')}>{k}</div>
                      <Input className="w-64" value={values[k] ?? ''} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
                    </div>
                  ))}
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}
