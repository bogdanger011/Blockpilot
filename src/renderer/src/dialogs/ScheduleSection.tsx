// Server settings → «Расписание»: daily restart with warnings + daily commands.
import { CalendarClock, Plus, X } from 'lucide-react'
import type { ServerSchedule } from '@shared/types'
import { Button, Input, Toggle } from '../components/ui'
import { t } from '@shared/i18n'

export const EMPTY_SCHEDULE: ServerSchedule = { restartEnabled: false, restartTime: '05:00', warnPlayers: true, backupBeforeRestart: true, commands: [] }

export function ScheduleSection({ value, onChange }: { value?: ServerSchedule; onChange: (v: ServerSchedule) => void }) {
  const s = value ?? EMPTY_SCHEDULE
  const set = (patch: Partial<ServerSchedule>) => onChange({ ...s, ...patch })
  return (
    <div className="space-y-2.5 rounded-xl border border-line-soft bg-[#171a20] p-3 text-[12.5px]">
      <div className="flex items-center gap-2 font-semibold">
        <CalendarClock className="size-4 text-ink-3" />
        {t("Расписание")}
      </div>
      <label className="flex items-center justify-between gap-3">
        <span>
          {t("Перезапуск каждый день")}
          <span className="block text-[11px] text-ink-3">{t("Освобождает память и убирает накопившиеся лаги. Время — по часам компьютера.")}</span>
        </span>
        <div className="flex items-center gap-2">
          <input type="time" value={s.restartTime} onChange={(e) => set({ restartTime: e.target.value })} className="h-8 rounded-lg border border-line bg-[#14171c] px-2 text-[12.5px]" />
          <Toggle checked={s.restartEnabled} onChange={(v) => set({ restartEnabled: v })} />
        </div>
      </label>
      {s.restartEnabled && (
        <div className="grid grid-cols-2 gap-3 pl-1">
          <label className="flex items-center justify-between gap-2 text-ink-2">
            {t("Предупреждать игроков в чате")}
            <Toggle checked={s.warnPlayers} onChange={(v) => set({ warnPlayers: v })} />
          </label>
          <label className="flex items-center justify-between gap-2 text-ink-2">
            {t("Бэкап перед перезапуском")}
            <Toggle checked={s.backupBeforeRestart} onChange={(v) => set({ backupBeforeRestart: v })} />
          </label>
        </div>
      )}
      <div className="space-y-1.5">
        <div className="text-ink-2">{t("Команды по расписанию")}</div>
        {s.commands.map((c, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              type="time"
              value={c.time}
              onChange={(e) => set({ commands: s.commands.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)) })}
              className="h-8 rounded-lg border border-line bg-[#14171c] px-2 text-[12.5px]"
            />
            <Input value={c.command} placeholder="say Доброе утро! / time set day" onChange={(e) => set({ commands: s.commands.map((x, j) => (j === i ? { ...x, command: e.target.value } : x)) })} />
            <button className="rounded-md p-1 text-ink-3 hover:bg-elevated hover:text-ink" onClick={() => set({ commands: s.commands.filter((_, j) => j !== i) })}>
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        <Button size="sm" icon={<Plus className="size-3.5" />} disabled={s.commands.length >= 20} onClick={() => set({ commands: [...s.commands, { time: '12:00', command: '' }] })}>
          {t("Добавить команду")}
        </Button>
      </div>
    </div>
  )
}
