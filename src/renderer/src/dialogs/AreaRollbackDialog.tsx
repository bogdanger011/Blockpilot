// Area rollback: take a rectangle of the world back from a backup (after griefing), the rest stays as is.
// Coordinates by hand or around a player; "Check" shows how many chunks differ (free); the rollback
// itself is BlockPilot+ and needs the server stopped (it can stop and start it again).
import { useEffect, useMemo, useState } from 'react'
import { Map as MapIcon, Search, Undo2 } from 'lucide-react'
import { MAX_AREA_CHUNKS, type AreaPreview, type AreaSpec, type AreaUndo, type BackupInfo } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { formatDateTime } from '../lib/format'
import { Button, Field, Input, Modal, Segmented, Select } from '../components/ui'
import { PlusLock, usePlus } from '../components/PlusLock'
import { t } from '@shared/i18n'

const DIMS: { value: AreaSpec['dimension']; label: string }[] = [
  { value: 'overworld', label: 'Overworld' },
  { value: 'nether', label: 'Nether' },
  { value: 'end', label: 'End' }
]

const DIM_OF: Record<string, AreaSpec['dimension']> = { 'minecraft:overworld': 'overworld', 'minecraft:the_nether': 'nether', 'minecraft:the_end': 'end' }

export function AreaRollbackDialog({ serverId, backup, onClose }: { serverId: string; backup: BackupInfo; onClose: () => void }) {
  const plus = usePlus()
  const confirm = useApp((s) => s.confirm)
  const toast = useApp((s) => s.toast)
  const players = useApp((s) => s.players[serverId] ?? [])
  const running = useApp((s) => {
    const st = s.servers.find((x) => x.config.id === serverId)?.state.status
    return st === 'online' || st === 'starting'
  })
  const [dim, setDim] = useState<AreaSpec['dimension']>('overworld')
  const [cx, setCx] = useState('0')
  const [cz, setCz] = useState('0')
  const [radius, setRadius] = useState('48')
  const [preview, setPreview] = useState<AreaPreview | null>(null)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [undos, setUndos] = useState<AreaUndo[]>([])

  const area: AreaSpec | null = useMemo(() => {
    const x = Math.round(Number(cx))
    const z = Math.round(Number(cz))
    const r = Math.round(Number(radius))
    if (![x, z, r].every(Number.isFinite) || r < 0 || r > 512) return null
    return { dimension: dim, x1: x - r, z1: z - r, x2: x + r, z2: z + r }
  }, [dim, cx, cz, radius])
  const chunks = area ? (Math.floor(area.x2 / 16) - Math.floor(area.x1 / 16) + 1) * (Math.floor(area.z2 / 16) - Math.floor(area.z1 / 16) + 1) : 0

  useEffect(() => setPreview(null), [dim, cx, cz, radius])
  useEffect(() => {
    void api.backups.areaUndoList(serverId).then(setUndos, () => undefined)
  }, [serverId])

  const withPos = players.filter((p) => p.pos)

  const check = async () => {
    if (!area) return
    setChecking(true)
    setPreview((await run(() => api.backups.areaPreview(serverId, backup.id, area))) ?? null)
    setChecking(false)
  }

  const apply = async () => {
    if (!area) return
    const r = await confirm({
      title: t("Откатить участок?"),
      message:
        t("Блоки, мобы и предметы в рамках X {0}…{1}, Z {2}…{3} ({4}) станут такими, как в бэкапе от {5}. Остальной мир не изменится. Текущее состояние сохранится в копию, откат можно отменить.", area.x1, area.x2, area.z1, area.z2, DIMS.find((d) => d.value === dim)!.label, formatDateTime(backup.createdAt)) +
        (running ? '\n\n' + t("Сервер будет остановлен на время отката и запущен снова — игроков выкинет.") : ''),
      confirmLabel: t("Откатить")
    })
    if (!r.ok) return
    setBusy(true)
    const res = await run(() => api.backups.areaRollback(serverId, backup.id, area, true))
    setBusy(false)
    if (!res) return
    toast('success', t("Участок откатан: {0} чанков", res.chunks))
    setUndos(await api.backups.areaUndoList(serverId).catch(() => undos))
    setPreview(null)
  }

  const undo = async (u: AreaUndo) => {
    if (!(await confirm({ title: t("Отменить откат участка?"), message: t("Участок станет таким, каким был перед откатом в {0}.", formatDateTime(u.createdAt)) + (running ? '\n\n' + t("Сервер будет остановлен на время отката и запущен снова — игроков выкинет.") : ''), confirmLabel: t("Отменить откат") })).ok) return
    setBusy(true)
    const res = await run(() => api.backups.areaUndo(serverId, u.id, true), t("Откат участка отменён"))
    setBusy(false)
    if (res) setUndos(await api.backups.areaUndoList(serverId).catch(() => undos))
  }

  return (
    <Modal open onClose={onClose} width={520} icon={<MapIcon className="size-4" />} title={t("Откат участка")} subtitle={t("Из бэкапа от {0}", formatDateTime(backup.createdAt))}>
      <div className="flex flex-col gap-3 text-[12.5px]">
        <p className="text-ink-3">{t("Вернёт кусок мира после грифа: блоки, сундуки, мобов и рамки. Всё за пределами участка останется как сейчас.")}</p>
        <Segmented value={dim} onChange={setDim} options={DIMS} />
        <div className="grid grid-cols-3 gap-2">
          <Field label={t("Центр X")}>
            <Input value={cx} onChange={(e) => setCx(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label={t("Центр Z")}>
            <Input value={cz} onChange={(e) => setCz(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label={t("Радиус, блоков")}>
            <Input value={radius} onChange={(e) => setRadius(e.target.value)} inputMode="numeric" />
          </Field>
        </div>
        {withPos.length > 0 && (
          <Select
            value=""
            onChange={(e) => {
              const p = withPos.find((x) => x.name === e.target.value)
              if (!p?.pos) return
              setCx(String(Math.round(p.pos.x)))
              setCz(String(Math.round(p.pos.z)))
              setDim(DIM_OF[p.pos.dimension] ?? 'overworld')
            }}
          >
            <option value="">{t("Взять центр у игрока…")}</option>
            {withPos.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} — {Math.round(p.pos!.x)} {Math.round(p.pos!.z)}
              </option>
            ))}
          </Select>
        )}
        <div className="text-[11.5px] text-ink-3">
          {area ? t("Участок {0}×{0} блоков, {1} чанков (можно до {2}).", Number(radius) * 2 + 1, chunks, MAX_AREA_CHUNKS) : t("Введите числа: центр и радиус до 512 блоков.")}
        </div>
        <div className="flex items-center gap-2">
          <Button icon={<Search className="size-3.5" />} loading={checking} disabled={!area || chunks > MAX_AREA_CHUNKS} onClick={() => void check()}>
            {t("Проверить")}
          </Button>
          {preview && (
            <span className="text-[12px] text-ink-2">
              {t("Изменилось {0} из {1} чанков", preview.changed, preview.chunks)}
              {preview.missingInBackup > 0 && <span className="text-ink-3"> · {t("{0} в бэкапе ещё не было — они создадутся заново", preview.missingInBackup)}</span>}
            </span>
          )}
        </div>
        {plus ? (
          <Button variant="primary" loading={busy} disabled={!area || chunks > MAX_AREA_CHUNKS} onClick={() => void apply()}>
            {running ? t("Остановить, откатить и запустить") : t("Откатить участок")}
          </Button>
        ) : (
          <PlusLock title={t("Откат участка — в подписке")} />
        )}
        {undos[0] && (
          <div className="flex items-center justify-between gap-2 border-t border-line pt-2 text-[11.5px] text-ink-3">
            <span>
              {t("Последний откат участка: {0}", formatDateTime(undos[0].createdAt))} · X {undos[0].area.x1}…{undos[0].area.x2}, Z {undos[0].area.z1}…{undos[0].area.z2}
            </span>
            <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} loading={busy} onClick={() => void undo(undos[0])}>
              {t("Отменить")}
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}
