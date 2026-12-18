import { useEffect, useState } from 'react'
import { ClipboardCopy, Download, FolderOpen, Languages, RefreshCw, Rocket, ScrollText, Send, Settings, Star, Users } from 'lucide-react'
import { DEFAULT_PROTECTION, type AppSettings, type ProtectionSettings } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, Field, Input, Modal, ProgressBar, Segmented, Toggle } from '../components/ui'
import { LogoMark } from '../components/Logo'
import { getLanguage, t } from '@shared/i18n'
import { TelegramSection } from './TelegramSection'
import { AppearanceSection } from './AppearanceSection'
import { CurseForgeSection } from './CurseForgeSection'
import { DriveSection } from './DriveSection'
import { AuditDialog } from './AuditDialog'
import { restartTour } from '../components/Onboarding'
import { checkForUpdates, downloadUpdateManually, installUpdate } from '../updates'

const UPDATE_TEXT: Record<string, string> = {
  dev: t("Режим разработки — обновления отключены"),
  idle: t("Обновления проверяются автоматически"),
  checking: t("Проверка обновлений…"),
  latest: t("Установлена последняя версия"),
  downloading: t("Загрузка обновления…"),
  ready: t("Обновление загружено — перезапустите приложение"),
  error: t("Не удалось проверить обновления")
}

const CLOUD_MODE: Record<string, string> = {
  online: t("Синхронизировано"),
  cached: t("Данные с последней проверки"),
  offline: t("Нет связи с сервисом — действует бесплатный лимит"),
  'needs-consent': t("Нужно принять условия"),
  disabled: t("Облако не подключено")
}

function AccountSection() {
  const cloud = useApp((s) => s.cloud)
  const count = useApp((s) => s.servers.length)
  const [busy, setBusy] = useState(false)
  if (!cloud?.enabled) return null
  return (
    <div className="rounded-xl border border-line-soft bg-card p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="text-[13px] font-semibold">{t("Аккаунт и лимиты")}</div>
        <Button
          size="sm"
          icon={<RefreshCw className="size-3.5" />}
          loading={busy}
          onClick={async () => {
            setBusy(true)
            const st = await run(() => api.cloud.refresh())
            setBusy(false)
            if (st) useApp.setState({ cloud: st })
          }}
        >
          {t("Обновить")}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
        <span className="text-ink-3">{t("Серверы")}</span>
        <span className="font-semibold">
          {count} {t("из")} {cloud.maxServers ?? '∞'} <span className="font-normal text-ink-3">{t("(бесплатно")} {cloud.free})</span>
        </span>
        <span className="text-ink-3">Telegram</span>
        <span>{cloud.telegram ? `@${cloud.telegram.username ?? cloud.telegram.id}` : t("не привязан")}</span>
        <span className="text-ink-3">{t("Статус")}</span>
        <span>{CLOUD_MODE[cloud.mode]}{cloud.error ? ` · ${cloud.error}` : ''}</span>
        <span className="text-ink-3">{t("ID установки")}</span>
        <span className="font-mono text-[11px]">{cloud.installId?.slice(0, 8) ?? '—'}</span>
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" icon={<Send className="size-3.5" />} onClick={() => void run(() => api.cloud.linkTelegram())}>
          {cloud.telegram ? t("Привязать другой Telegram") : t("Привязать Telegram")}
        </Button>
        <Button size="sm" variant="primary" icon={<Star className="size-3.5" />} onClick={() => void run(() => api.cloud.openBot())}>
          {t("Увеличить лимит ⭐")}
        </Button>
      </div>
    </div>
  )
}

export function AppSettingsDialog() {
  const close = () => useApp.getState().openDialog(null)
  const info = useApp((s) => s.info)
  const update = useApp((s) => s.update)
  const toast = useApp((s) => s.toast)
  const me = useApp((s) => s.me)
  const [s, setS] = useState<AppSettings | null>(null)
  const [journal, setJournal] = useState(false)
  const [initialLang, setInitialLang] = useState<AppSettings['language']>('auto')
  useEffect(() => {
    void api.app.getSettings().then((v) => {
      setS(v)
      setInitialLang(v.language)
    })
  }, [])
  if (!s) return null
  return (
    <Modal
      open
      onClose={close}
      width={580}
      icon={<Settings className="size-4" />}
      title={t("Настройки BlockPilot")}
      subtitle={t("Данные приложения: {0}", info?.userDataDir ?? '')}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("Отмена")}
          </Button>
          <Button
            variant="primary"
            onClick={async () => {
              const saved = await run(() => api.app.updateSettings(s), t("Настройки сохранены"))
              if (!saved) return
              // UI strings are resolved once at startup, so a new language needs a reload of the window
              if (saved.language !== initialLang) {
                // the browser demo may run without localStorage: keep the choice in the URL (#en / #ru)
                if (api.isDemo) location.hash = saved.language === 'auto' ? '' : saved.language
                location.reload()
              } else close()
            }}
          >
            {t("Сохранить")}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[12.5px]">
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <Languages className="size-4 text-ink-3" />
            <span>
              Язык / Language
              <span className="block text-[11px] text-ink-3">
                {s.language === 'auto' ? t("Как в системе: {0}", getLanguage() === 'ru' ? 'Русский' : 'English') : t("Окно перезагрузится после сохранения")}
              </span>
            </span>
          </span>
          <Segmented
            value={s.language}
            onChange={(v) => setS({ ...s, language: v })}
            options={[
              { value: 'auto', label: t("Авто") },
              { value: 'ru', label: 'Русский' },
              { value: 'en', label: 'English' }
            ]}
          />
        </div>
        <AppearanceSection />

        <Field label={t("Папка для бэкапов")} hint={t("По умолчанию: {0}. Внутри: <id сервера>/auto и <id сервера>/manual", info?.defaultBackupRoot ?? '')}>
          <div className="flex gap-2">
            <Input value={s.backupRoot} placeholder={info?.defaultBackupRoot} onChange={(e) => setS({ ...s, backupRoot: e.target.value })} />
            <Button
              icon={<FolderOpen className="size-4" />}
              onClick={async () => {
                const d = await api.app.selectDirectory(t("Папка для бэкапов"))
                if (d) setS({ ...s, backupRoot: d })
              }}
            >
              {t("Выбрать")}
            </Button>
          </div>
        </Field>
        <Field label={t("Копия бэкапов в облачную папку")} hint={t("Каждый бэкап дополнительно копируется сюда — выберите папку Яндекс Диска, Google Drive или OneDrive, и миры будут в облаке.")}>
          <div className="flex gap-2">
            <Input value={s.backupMirror ?? ''} placeholder={t("Выключено")} onChange={(e) => setS({ ...s, backupMirror: e.target.value })} />
            <Button
              icon={<FolderOpen className="size-4" />}
              onClick={async () => {
                const d = await api.app.selectDirectory(t("Копия бэкапов в облачную папку"))
                if (d) setS({ ...s, backupMirror: d })
              }}
            >
              {t("Выбрать")}
            </Button>
          </div>
        </Field>
        <DriveSection />
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("Таймаут STOP (сек)")} hint={t("Потом процесс завершается принудительно")}>
            <Input value={s.stopTimeoutSec} onChange={(e) => setS({ ...s, stopTimeoutSec: Number(e.target.value) || 90 })} />
          </Field>
          <Field label={t("AFK через (мин)")} hint={t("Без движения игрока; 0 — не отмечать")}>
            <Input value={s.afkMinutes} onChange={(e) => setS({ ...s, afkMinutes: Number(e.target.value) || 0 })} />
          </Field>
        </div>
        <ProtectionSettingsBlock value={s.protection} onChange={(protection) => setS({ ...s, protection })} />
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line-soft bg-card p-3">
          <span>
            {t("Журнал действий")}
            <span className="block text-[11px] text-ink-3">{t("Запуски, бэкапы, изменения файлов и настроек, команды из Telegram и панели 24/7, сбои")}</span>
          </span>
          <Button size="sm" icon={<ScrollText className="size-3.5" />} onClick={() => setJournal(true)}>
            {t("Открыть")}
          </Button>
        </div>
        {journal && <AuditDialog onClose={() => setJournal(false)} />}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line-soft bg-card p-3">
          <span>
            {t("Быстрый тур")}
            <span className="block text-[11px] text-ink-3">{t("Где создать и запустить сервер, позвать друзей, настроить бэкапы, моды и смотреть игроков")}</span>
          </span>
          <Button size="sm" icon={<Rocket className="size-3.5" />} onClick={restartTour}>
            {t("Пройти тур заново")}
          </Button>
        </div>
        <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3">
          <label className="flex items-center justify-between gap-3">
            <span>
              {t("Геолокация IP игроков")}
              <span className="block text-[11px] text-ink-3">{t("Публичные IP отправляются в ip-api.com для определения страны. Локальные адреса никуда не отправляются.")}</span>
            </span>
            <Toggle checked={s.geoIpEnabled} onChange={(v) => setS({ ...s, geoIpEnabled: v })} />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>
              {t("Спрашивать перед выходом")}
              <span className="block text-[11px] text-ink-3">{t("Запущенные серверы всегда корректно останавливаются перед закрытием")}</span>
            </span>
            <Toggle checked={s.confirmOnQuit} onChange={(v) => setS({ ...s, confirmOnQuit: v })} />
          </label>
          {!me?.multiUser && (
            <>
              <label className="flex items-center justify-between gap-3">
                <span>
                  {t("Сворачивать в трей при закрытии")}
                  <span className="block text-[11px] text-ink-3">{t("Крестик прячет окно, серверы продолжают работать. Выйти — правой кнопкой по значку в трее")}</span>
                </span>
                <Toggle checked={s.trayOnClose !== false} onChange={(v) => setS({ ...s, trayOnClose: v })} />
              </label>
              <label className="flex items-center justify-between gap-3">
                <span>
                  {t("Запускать вместе с Windows")}
                  <span className="block text-[11px] text-ink-3">{t("BlockPilot стартует свёрнутым в трей и запускает серверы с галочкой «Запускать вместе с BlockPilot»")}</span>
                </span>
                <Toggle checked={!!s.launchAtLogin} onChange={(v) => setS({ ...s, launchAtLogin: v })} />
              </label>
            </>
          )}
        </div>

        {me?.multiUser && (
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-xl border border-line-soft bg-card p-3 text-left hover:border-line"
            onClick={() => useApp.getState().openDialog({ kind: 'users' })}
          >
            <Users className="size-5 text-brand" />
            <span className="flex-1">
              <span className="block text-[13px] font-semibold">{t("Пользователи и доступ")}</span>
              <span className="block text-[11.5px] text-ink-3">{t("Пригласить друзей, роли и серверы, сессии, журнал действий")}</span>
            </span>
          </button>
        )}

        <AccountSection />

        <TelegramSection />

        <CurseForgeSection />

        <div className="rounded-xl border border-line-soft bg-card p-3">
          <div className="flex items-center gap-3">
            <LogoMark size={40} />
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold">BlockPilot {info?.version}</div>
              <div className="text-[11.5px] text-ink-3">{update ? UPDATE_TEXT[update.state] : UPDATE_TEXT.idle}</div>
            </div>
            {update?.state === 'ready' ? (
              <Button size="sm" variant="primary" icon={<Download className="size-3.5" />} onClick={() => void installUpdate()}>
                {t("Перезапустить и обновить")}
              </Button>
            ) : (
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} disabled={update?.state === 'dev' || update?.state === 'checking' || update?.state === 'downloading'} onClick={() => void checkForUpdates()}>
                {t("Проверить обновления")}
              </Button>
            )}
          </div>
          {update?.state === 'error' && (
            <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-ink-3">
              <span>{t("Автообновление не сработало — скачайте установщик новой версии с GitHub.")}</span>
              <Button size="sm" icon={<Download className="size-3.5" />} onClick={downloadUpdateManually}>
                {t("Скачать вручную")}
              </Button>
            </div>
          )}
          {update?.state === 'downloading' && <ProgressBar value={update.progress ?? 0} className="mt-2" />}
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              icon={<ClipboardCopy className="size-3.5" />}
              onClick={async () => {
                const text = await run(() => api.app.diagnostics())
                if (!text) return
                copyText(text)
                toast('success', t("Отчёт скопирован"), t("Вставьте его в сообщение об ошибке на GitHub или в Telegram."))
              }}
            >
              {t("Скопировать отчёт об ошибке")}
            </Button>
            <Button size="sm" icon={<ScrollText className="size-3.5" />} onClick={() => void run(() => api.app.openLogs())}>
              {t("Папка логов")}
            </Button>
          </div>
          <p className="mt-3 text-[10.5px] leading-snug text-ink-3">
            NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.
            <br />
            {t("Неофициальное приложение. Не одобрено компаниями Mojang и Microsoft и не связано с ними. Minecraft — товарный знак Mojang Synergies AB. Лицензия MIT.")}
          </p>
        </div>
      </div>
    </Modal>
  )
}

/** Resource protection thresholds: a switch and three numbers, nothing more. */
function ProtectionSettingsBlock({ value, onChange }: { value?: ProtectionSettings; onChange: (v: ProtectionSettings) => void }) {
  const p = { ...DEFAULT_PROTECTION, ...(value ?? {}) }
  const num = (k: 'ramWarnPercent' | 'diskWarnGB' | 'javaWarnPercent', v: string, min: number, max: number) => {
    const n = Number(v)
    if (Number.isFinite(n)) onChange({ ...p, [k]: Math.min(max, Math.max(min, Math.round(n))) })
  }
  return (
    <div className="space-y-2.5 rounded-xl border border-line-soft bg-card p-3">
      <label className="flex items-center justify-between gap-3">
        <span>
          {t("Защита ресурсов")}
          <span className="block text-[11px] text-ink-3">{t("Следит за памятью компьютера, местом на дисках с серверами и бэкапами и памятью Java. Только предупреждает — серверы не останавливает.")}</span>
        </span>
        <Toggle checked={p.enabled} onChange={(v) => onChange({ ...p, enabled: v })} />
      </label>
      {p.enabled && (
        <div className="grid grid-cols-3 gap-3">
          <Field label={t("RAM компьютера, %")} hint={t("Предупреждать, когда занято столько")}>
            <Input value={p.ramWarnPercent} onChange={(e) => num('ramWarnPercent', e.target.value, 50, 99)} />
          </Field>
          <Field label={t("Свободно на диске, ГБ")} hint={t("Предупреждать, когда меньше")}>
            <Input value={p.diskWarnGB} onChange={(e) => num('diskWarnGB', e.target.value, 1, 10000)} />
          </Field>
          <Field label={t("Память Java, %")} hint={t("От лимита сервера")}>
            <Input value={p.javaWarnPercent} onChange={(e) => num('javaWarnPercent', e.target.value, 50, 100)} />
          </Field>
        </div>
      )}
    </div>
  )
}
