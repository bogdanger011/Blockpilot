// Launch settings of a server: name, icon, jar, Java, RAM, JVM flags, RCON, auto-restart, removal.
import { useState } from 'react'
import { Settings2, Trash2 } from 'lucide-react'
import type { ServerConfig } from '@shared/types'
import { AIKAR_FLAGS, recommendedJavaFor } from '@shared/minecraft'
import { api } from '../api'
import { run, useApp } from '../store'
import { Button, Field, Input, Modal, Toggle } from '../components/ui'
import { JavaPicker } from './AddServerDialog'
import { BlockIcon, ICON_PRESETS } from '../components/ServerIcon'
import { cx } from '../components/ui'
import { t } from '@shared/i18n'
import { ScheduleSection } from './ScheduleSection'
import { SleepSection } from './SleepSection'
import { WatchdogSection } from './WatchdogSection'

export function ServerSettingsDialog({ id }: { id: string }) {
  const server = useApp((s) => s.servers.find((x) => x.config.id === id))
  const close = () => useApp.getState().openDialog(null)
  const confirm = useApp((s) => s.confirm)
  const [cfg, setCfg] = useState<ServerConfig | null>(server?.config ?? null)
  const [saving, setSaving] = useState(false)
  if (!server || !cfg) return null
  const set = <K extends keyof ServerConfig>(k: K, v: ServerConfig[K]) => setCfg({ ...cfg, [k]: v })
  const running = server.state.status !== 'offline' && server.state.status !== 'crashed'

  return (
    <Modal
      open
      onClose={close}
      width={620}
      icon={<Settings2 className="size-4" />}
      title={t("Настройки сервера")}
      subtitle={cfg.directory}
      footer={
        <>
          <Button
            variant="danger"
            className="mr-auto"
            icon={<Trash2 className="size-4" />}
            disabled={running}
            onClick={async () => {
              const r = await confirm({
                title: t("Убрать «{0}» из BlockPilot?", cfg.name),
                message: cfg.clonedFrom
                  ? t("Копия исчезнет из списка. Её папка: {0}. Оригинал «{1}» и его файлы не затрагиваются.", cfg.directory, cfg.clonedFrom.name)
                  : t("Сервер исчезнет из списка. Бэкапы останутся на диске."),
                danger: true,
                confirmLabel: t("Убрать"),
                checkbox: { label: t("Также переместить папку сервера в корзину"), defaultChecked: false }
              })
              if (!r.ok) return
              await run(() => api.servers.remove(id, r.checked), t("Сервер удалён из списка"))
              const rest = useApp.getState().servers.filter((s) => s.config.id !== id)
              if (rest[0]) useApp.getState().select(rest[0].config.id)
              else useApp.setState({ selectedId: null })
              close()
            }}
          >
            {t("Удалить")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("Отмена")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={async () => {
              setSaving(true)
              const { id: _id, createdAt: _c, ...patch } = cfg
              void _id
              void _c
              const r = await run(() => api.servers.update(id, patch), t("Настройки сохранены"))
              setSaving(false)
              if (r) close()
            }}
          >
            {t("Сохранить")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Название")}>
            <Input value={cfg.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={t("Версия Minecraft")} hint={t("Определяется автоматически при запуске")}>
            <Input value={cfg.version} onChange={(e) => set('version', e.target.value)} />
          </Field>
        </div>
        <Field label={t("Иконка")}>
          <div className="flex gap-2">
            {ICON_PRESETS.map((p) => (
              <button key={p} type="button" onClick={() => set('icon', p)} className={cx('rounded-lg p-1', cfg.icon === p ? 'bg-brand/20 ring-2 ring-brand' : 'hover:bg-elevated')}>
                <BlockIcon preset={p} size={26} />
              </button>
            ))}
          </div>
        </Field>
        <Field label={t("Файл запуска")} hint={t("Путь относительно папки сервера (.jar или *_args.txt для Forge/NeoForge)")}>
          <div className="flex gap-2">
            <Input value={cfg.jarFile} onChange={(e) => set('jarFile', e.target.value)} />
            <Button
              disabled={running}
              onClick={async () => {
                const p = await api.app.selectFile(t("Выберите jar"), cfg.directory, ['jar', 'txt'])
                if (p) set('jarFile', p.startsWith(cfg.directory) ? p.slice(cfg.directory.length + 1).replace(/\\/g, '/') : p)
              }}
            >
              {t("Обзор@@browse")}
            </Button>
          </div>
        </Field>
        <JavaPicker value={cfg.javaPath} onChange={(v) => set('javaPath', v)} recommended={recommendedJavaFor(cfg.version)} />
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Xmx — максимум ОЗУ (ГБ)")}>
            <Input value={cfg.memoryMaxGB} onChange={(e) => set('memoryMaxGB', Math.max(1, Number(e.target.value) || 1))} />
          </Field>
          <Field label={t("Xms — стартовая ОЗУ (ГБ, 0 = не задавать)")}>
            <Input value={cfg.memoryMinGB} onChange={(e) => set('memoryMinGB', Math.max(0, Number(e.target.value) || 0))} />
          </Field>
        </div>
        <Field
          label={t("Дополнительные JVM-флаги")}
          hint={
            <button type="button" className="text-brand hover:underline" onClick={() => set('jvmArgs', AIKAR_FLAGS)}>
              {t("Подставить флаги Aikar")}
            </button>
          }
        >
          <textarea
            value={cfg.jvmArgs}
            onChange={(e) => set('jvmArgs', e.target.value)}
            rows={3}
            className="console-text w-full rounded-lg border border-line bg-input p-2 text-[11.5px] focus:border-brand/60 focus:outline-none"
          />
        </Field>
        <Field label={t("Аргументы сервера")}>
          <Input value={cfg.serverArgs} onChange={(e) => set('serverArgs', e.target.value)} placeholder="nogui" />
        </Field>
        <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3 text-[12.5px]">
          <label className="flex items-center justify-between">
            <span>
              {t("Автонастройка RCON")}
              <span className="block text-[11px] text-ink-3">
                {cfg.rconPort ? t("Порт {0} · пароль хранится в server.properties", cfg.rconPort) : t("Настроится при следующем запуске")}
              </span>
            </span>
            <Toggle checked={cfg.autoRcon} onChange={(v) => set('autoRcon', v)} />
          </label>
          <label className="flex items-center justify-between">
            <span>
              {t("Автоперезапуск при падении")}
              <span className="block text-[11px] text-ink-3">{t("Не больше 3 раз за 10 минут")}</span>
            </span>
            <Toggle checked={cfg.autoRestart} onChange={(v) => set('autoRestart', v)} />
          </label>
          <label className="flex items-center justify-between">
            <span>
              {t("Запускать вместе с BlockPilot")}
              <span className="block text-[11px] text-ink-3">{t("С «Запуском вместе с Windows» в настройках программы сервер работает сам после включения компьютера")}</span>
            </span>
            <Toggle checked={!!cfg.startOnLaunch} onChange={(v) => set('startOnLaunch', v)} />
          </label>
        </div>
        <SleepSection value={cfg.sleep} onChange={(v) => set('sleep', v)} />
        <ScheduleSection value={cfg.schedule} onChange={(v) => set('schedule', v)} />
        <WatchdogSection id={id} value={cfg.watchdog} onChange={(v) => set('watchdog', v)} />
      </div>
    </Modal>
  )
}
