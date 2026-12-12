// Server settings → «Watchdog»: health monitoring and automatic recovery, its current state and history.
import { useEffect, useState, type ReactNode } from 'react'
import { Activity, RefreshCw, RotateCcw } from 'lucide-react'
import type { WatchdogHealth, WatchdogSettings, WatchdogStatus } from '@shared/types'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { formatDateTime } from '../lib/format'
import { Badge, Button, Segmented, Toggle } from '../components/ui'
import { t } from '@shared/i18n'

export const DEFAULT_WATCHDOG: WatchdogSettings = {
  enabled: false,
  mode: 'multi',
  maxAttempts: 3,
  baseDelaySec: 10,
  maxDelaySec: 300,
  resetAfterMin: 30,
  checkIntervalSec: 30,
  confirmChecks: 3,
  startTimeoutMin: 10,
  telegram: true
}

export const HEALTH: Record<WatchdogHealth, { tone: 'green' | 'yellow' | 'red' | 'blue' | 'violet' | 'gray'; label: () => string }> = {
  healthy: { tone: 'green', label: () => t("Работает") },
  starting: { tone: 'yellow', label: () => t("Запускается") },
  unresponsive: { tone: 'red', label: () => t("Не отвечает") },
  degraded: { tone: 'yellow', label: () => t("С проблемами") },
  crashed: { tone: 'red', label: () => t("Упал") },
  stopping: { tone: 'yellow', label: () => t("Останавливается") },
  sleeping: { tone: 'blue', label: () => t("Спит") },
  recovering: { tone: 'violet', label: () => t("Восстанавливается") },
  maintenance: { tone: 'blue', label: () => t("Обслуживание") },
  offline: { tone: 'gray', label: () => t("Остановлен") }
}

const EVENT: Record<string, () => string> = {
  problem: () => t("проблема"),
  recovering: () => t("восстановление"),
  recovered: () => t("восстановлен"),
  failed: () => t("не удалось"),
  exhausted: () => t("попытки исчерпаны"),
  check: () => t("проверка")
}

function Num({ label, hint, value, min, max, unit, onChange }: { label: string; hint?: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span>
        {label}
        {hint && <span className="block text-[11px] text-ink-3">{hint}</span>}
      </span>
      <span className="flex items-center gap-2">
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min))))}
          className="h-8 w-20 rounded-lg border border-line bg-[#14171c] px-2 text-[12.5px]"
        />
        <span className="w-8 text-ink-3">{unit}</span>
      </span>
    </label>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <div className="space-y-2 pl-1 text-ink-2">{children}</div>
}

export function WatchdogSection({ id, value, onChange }: { id: string; value?: WatchdogSettings; onChange: (v: WatchdogSettings) => void }) {
  const w = { ...DEFAULT_WATCHDOG, ...(value ?? {}) }
  const set = (patch: Partial<WatchdogSettings>) => onChange({ ...w, ...patch })
  const toast = useApp((s) => s.toast)
  const [status, setStatus] = useState<WatchdogStatus | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api.watchdog.status(id).then(setStatus, () => setStatus(null))
  }, [id])
  const act = async (fn: () => Promise<WatchdogStatus>) => {
    setBusy(true)
    try {
      setStatus(await fn())
    } catch (e) {
      toast('error', t("Watchdog"), errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const delays = Array.from({ length: Math.min(w.maxAttempts, 5) }, (_, i) => Math.min(w.baseDelaySec * 2 ** i, w.maxDelaySec))

  return (
    <div className="space-y-2.5 rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12.5px]">
      <label className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-semibold">
          <Activity className="size-4 text-ink-3" />
          {t("Watchdog — следить и восстанавливать")}
        </span>
        <Toggle checked={w.enabled} onChange={(v) => set({ enabled: v })} />
      </label>
      <div className="text-[11px] text-ink-3">
        {t("Проверяет процесс, запуск и порт сервера (пинг Minecraft), RCON — если он подключён. Проблема засчитывается после нескольких неудачных проверок подряд. Ручной STOP, сон, плановый рестарт, бэкап, обновление и копирование Watchdog не трогает.")}
      </div>
      {w.enabled && (
        <Row>
          <div className="flex items-center justify-between gap-3">
            <span>{t("Что делать при проблеме")}</span>
            <Segmented
              value={w.mode}
              onChange={(m) => set({ mode: m })}
              options={[
                { value: 'notify', label: t("Только сообщить") },
                { value: 'once', label: t("1 перезапуск") },
                { value: 'multi', label: t("Несколько попыток") }
              ]}
            />
          </div>
          {w.mode === 'multi' && <Num label={t("Попыток восстановления")} value={w.maxAttempts} min={1} max={10} unit="" onChange={(v) => set({ maxAttempts: v })} />}
          {w.mode !== 'notify' && (
            <>
              <Num label={t("Первая пауза перед перезапуском")} hint={t("Каждая следующая вдвое длиннее: {0} с", delays.join(' → '))} value={w.baseDelaySec} min={1} max={3600} unit={t("с")} onChange={(v) => set({ baseDelaySec: v })} />
              <Num label={t("Максимальная пауза")} value={w.maxDelaySec} min={1} max={86400} unit={t("с")} onChange={(v) => set({ maxDelaySec: v })} />
              <Num label={t("Сбрасывать счётчик попыток через")} hint={t("Столько сервер должен проработать без проблем")} value={w.resetAfterMin} min={1} max={10080} unit={t("мин")} onChange={(v) => set({ resetAfterMin: v })} />
            </>
          )}
          <Num label={t("Проверять каждые")} value={w.checkIntervalSec} min={5} max={3600} unit={t("с")} onChange={(v) => set({ checkIntervalSec: v })} />
          <Num label={t("Неудачных проверок до тревоги")} hint={t("Одна неудача — ещё не проблема")} value={w.confirmChecks} min={1} max={20} unit="" onChange={(v) => set({ confirmChecks: v })} />
          <Num label={t("Запуск считается зависшим через")} value={w.startTimeoutMin} min={1} max={120} unit={t("мин")} onChange={(v) => set({ startTimeoutMin: v })} />
          <label className="flex items-center justify-between gap-3">
            <span>
              {t("Сообщать в Telegram")}
              <span className="block text-[11px] text-ink-3">{t("Проблема, восстановление, успех, неудача, исчерпанные попытки. Одинаковые сообщения — не чаще раза в 30 минут.")}</span>
            </span>
            <Toggle checked={w.telegram} onChange={(v) => set({ telegram: v })} />
          </label>
        </Row>
      )}

      {status && w.enabled && (
        <div className="rounded-lg border border-line-soft bg-[#14171c] p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={HEALTH[status.health].tone}>{HEALTH[status.health].label()}</Badge>
            {status.exhausted && <Badge tone="red">{t("попытки исчерпаны")}</Badge>}
            {status.attempts > 0 && <span className="text-[11.5px] text-ink-3">{t("попыток: {0}", status.attempts)}</span>}
            {status.nextAttemptAt && <span className="text-[11.5px] text-ink-3">{t("следующая попытка в {0}", new Date(status.nextAttemptAt).toLocaleTimeString())}</span>}
            <span className="ml-auto flex gap-1.5">
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy} onClick={() => void act(() => api.watchdog.check(id))}>
                {t("Проверить сейчас")}
              </Button>
              {(status.exhausted || status.attempts > 0) && (
                <Button size="sm" icon={<RotateCcw className="size-3.5" />} onClick={() => void act(() => api.watchdog.reset(id))}>
                  {t("Сбросить")}
                </Button>
              )}
            </span>
          </div>
          {status.reason && <div className="mt-1 text-[11.5px] text-ink-3">{status.reason}</div>}
          {status.history.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[11.5px] text-ink-2">{t("История ({0})", status.history.length)}</summary>
              <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-[11.5px] text-ink-3">
                {status.history.map((e, i) => (
                  <li key={i}>
                    <span className="text-ink-2">{formatDateTime(e.at)}</span> · {EVENT[e.kind]?.() ?? e.kind}
                    {e.attempt ? ` · ${t("попытка {0}", e.attempt)}` : ''} · {e.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  )
}
