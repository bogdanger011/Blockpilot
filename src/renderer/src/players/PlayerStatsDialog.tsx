// Players → «Статистика»: online by hour of the day and by day, the peak, who came back, the top by play time.
import { useEffect, useState } from 'react'
import { BarChart3 } from 'lucide-react'
import type { PlayerAnalytics } from '@shared/types'
import { api, errorMessage } from '../api'
import { formatDateTime } from '../lib/format'
import { Modal, Segmented, Spinner } from '../components/ui'
import { t } from '@shared/i18n'

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-line-soft bg-card p-3">
      <div className="text-[11.5px] text-ink-3">{label}</div>
      <div className="mt-0.5 text-[20px] font-semibold tabular-nums">{value}</div>
      {note && <div className="truncate text-[11px] text-ink-3">{note}</div>}
    </div>
  )
}

/** Plain bars: label under each, value on hover. */
function Bars({ data, label, title }: { data: number[]; label: (i: number) => string; title: (i: number) => string }) {
  const max = Math.max(...data, 0.0001)
  return (
    <div>
      <div className="flex h-28 items-end gap-[3px]">
        {data.map((v, i) => (
          <div key={i} className="group relative flex h-full flex-1 items-end" title={title(i)}>
            <div className="w-full rounded-t-sm bg-brand/70 transition-colors group-hover:bg-brand" style={{ height: `${Math.max(v > 0 ? 3 : 0, (v / max) * 100)}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-[3px]">
        {data.map((_, i) => (
          <div key={i} className="flex-1 text-center text-[9.5px] text-ink-3 tabular-nums">
            {label(i)}
          </div>
        ))}
      </div>
    </div>
  )
}

export function PlayerStatsDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const [days, setDays] = useState<'7' | '30'>('7')
  const [data, setData] = useState<PlayerAnalytics | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setData(null)
    setError('')
    api.players.analytics(serverId, Number(days)).then(setData, (e) => setError(errorMessage(e)))
  }, [serverId, days])

  const hours = data ? data.byDay.reduce((a, d) => a + d.hours, 0) : 0
  const empty = data && data.uniquePlayers === 0

  return (
    <Modal open onClose={onClose} width={760} icon={<BarChart3 className="size-4" />} title={t("Статистика игроков")} subtitle={data?.since ? t("Данные с {0}", formatDateTime(data.since)) : t("Данные копятся с этого обновления")}>
      <div className="space-y-4">
        <Segmented<'7' | '30'>
          value={days}
          onChange={setDays}
          options={[
            { value: '7', label: t("7 дней") },
            { value: '30', label: t("30 дней") }
          ]}
        />
        {error ? (
          <div className="text-[12px] text-danger-ink">{error}</div>
        ) : !data ? (
          <div className="flex justify-center p-8">
            <Spinner />
          </div>
        ) : empty ? (
          <div className="rounded-xl border border-line-soft bg-card p-6 text-center text-[12.5px] text-ink-3">{t("Пока никто не заходил за этот период. Графики заполнятся, когда игроки начнут играть.")}</div>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2.5">
              <Tile label={t("Игроков")} value={String(data.uniquePlayers)} note={t("заходили хотя бы раз")} />
              <Tile label={t("Пик онлайна")} value={String(data.peak?.players ?? 0)} note={data.peak ? formatDateTime(data.peak.at) : undefined} />
              <Tile
                label={t("Вернулись")}
                value={data.newPlayers ? `${Math.round((data.returned / data.newPlayers) * 100)}%` : '—'}
                note={data.newPlayers ? t("{0} из {1} новых пришли ещё раз в другой день", data.returned, data.newPlayers) : t("новых игроков не было")}
              />
              <Tile label={t("Наиграно")} value={t("{0} ч", Math.round(hours))} note={t("все игроки вместе")} />
            </div>

            <div className="rounded-xl border border-line-soft bg-card p-3">
              <div className="mb-2 text-[12.5px] font-semibold">{t("Онлайн по часам")}</div>
              <Bars data={data.byHour.map((h) => h.avg)} label={(i) => (i % 3 === 0 ? String(i) : '')} title={(i) => t("{0}:00 — в среднем {1} игрок(ов)", i, data.byHour[i].avg)} />
              <div className="mt-1 text-[11px] text-ink-3">{t("Сколько игроков в среднем онлайн в этот час. Лучшее время для ивентов — где столбики выше.")}</div>
            </div>

            <div className="rounded-xl border border-line-soft bg-card p-3">
              <div className="mb-2 text-[12.5px] font-semibold">{t("По дням")}</div>
              <Bars
                data={data.byDay.map((d) => d.players)}
                label={(i) => (data.byDay.length <= 7 || i % 5 === 0 ? data.byDay[i].day.slice(8) : '')}
                title={(i) => t("{0}: игроков {1}, наиграно {2} ч", data.byDay[i].day, data.byDay[i].players, data.byDay[i].hours)}
              />
            </div>

            <div className="rounded-xl border border-line-soft bg-card p-3">
              <div className="mb-1.5 text-[12.5px] font-semibold">{t("Топ по времени в игре")}</div>
              {data.top.map((p, i) => (
                <div key={p.name} className="flex items-center gap-3 border-b border-line-soft py-1.5 text-[12.5px] last:border-0">
                  <span className="w-5 text-ink-3 tabular-nums">{i + 1}</span>
                  <span className="flex-1 truncate font-medium">{p.name}</span>
                  <span className="text-ink-3 tabular-nums">{t("заходов: {0}", p.visits)}</span>
                  <span className="w-16 text-right font-semibold tabular-nums">{t("{0} ч", p.hours)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
