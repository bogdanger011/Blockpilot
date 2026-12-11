// Server settings → «Сон»: stop an empty server after N minutes; a join attempt wakes it.
import { Moon } from 'lucide-react'
import type { SleepSettings } from '@shared/types'
import { Toggle } from '../components/ui'
import { t } from '@shared/i18n'

export const DEFAULT_SLEEP: SleepSettings = { enabled: false, emptyMinutes: 10, wakeOnJoin: true }

export function SleepSection({ value, onChange }: { value?: SleepSettings; onChange: (v: SleepSettings) => void }) {
  const s = value ?? DEFAULT_SLEEP
  const set = (patch: Partial<SleepSettings>) => onChange({ ...s, ...patch })
  return (
    <div className="space-y-2.5 rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12.5px]">
      <div className="flex items-center gap-2 font-semibold">
        <Moon className="size-4 text-ink-3" />
        {t("Сон, когда никого нет")}
      </div>
      <label className="flex items-center justify-between gap-3">
        <span>
          {t("Засыпать, если сервер пуст")}
          <span className="block text-[11px] text-ink-3">{t("Сервер останавливается и не ест память и процессор. Мир сохраняется.")}</span>
        </span>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={240}
            value={s.emptyMinutes}
            onChange={(e) => set({ emptyMinutes: Math.min(240, Math.max(1, Number(e.target.value) || 1)) })}
            className="h-8 w-16 rounded-lg border border-line bg-[#14171c] px-2 text-[12.5px]"
          />
          <span className="text-ink-3">{t("мин")}</span>
          <Toggle checked={s.enabled} onChange={(v) => set({ enabled: v })} />
        </div>
      </label>
      {s.enabled && (
        <label className="flex items-center justify-between gap-3 pl-1 text-ink-2">
          <span>
            {t("Будить, когда кто-то заходит")}
            <span className="block text-[11px] text-ink-3">
              {t("В списке серверов будет «💤 Сервер спит». Первый вошедший будит его, через минуту можно играть. Ещё разбудить можно кнопкой START или /run в Telegram.")}
            </span>
          </span>
          <Toggle checked={s.wakeOnJoin} onChange={(v) => set({ wakeOnJoin: v })} />
        </label>
      )}
    </div>
  )
}
