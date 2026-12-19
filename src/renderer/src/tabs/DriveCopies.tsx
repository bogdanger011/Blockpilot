// Backups tab → the server's copies on Google Drive (shown only when a Drive is connected).
import { useEffect, useState } from 'react'
import { CloudDownload, HardDriveUpload } from 'lucide-react'
import type { DriveBackup, DriveServerStatus } from '@shared/types'
import { api } from '../api'
import { run, useApp } from '../store'
import { formatBytes, formatDateTime, timeAgo } from '../lib/format'
import { Button, Card, ProgressBar } from '../components/ui'
import { t } from '@shared/i18n'

/** Whether this computer has a Drive connected (the table's "to Drive" button uses it too). */
export function useDriveConnected(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    void api.drive.status().then((s) => setOn(s.available && s.connected), () => setOn(false))
  }, [])
  return on
}

export function DriveCopies({ serverId, now, version }: { serverId: string; now: number; version: number }) {
  const connected = useDriveConnected()
  const [files, setFiles] = useState<DriveBackup[] | null>(null)
  const [st, setSt] = useState<DriveServerStatus | null>(null)
  const [taking, setTaking] = useState<string | null>(null)
  const toast = useApp((s) => s.toast)

  const load = async () => {
    const r = await run(() => api.drive.list(serverId))
    if (r) setFiles(r)
  }
  useEffect(() => {
    if (!connected) return
    void load()
    void api.drive.serverStatus(serverId).then(setSt)
    return api.on('drive:status', (s) => {
      if (s.serverId !== serverId) return
      setSt(s)
      if (s.state === 'ok') void load()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, connected, version])

  if (!connected) return null
  const uploading = st?.state === 'uploading'

  return (
    <Card
      className="shrink-0"
      icon={<HardDriveUpload className="size-4" />}
      title={t("Копии на Google Drive")}
      subtitle={
        uploading
          ? t("Загрузка {0}…", st?.fileName ?? '')
          : st?.state === 'error'
            ? t("Ошибка: {0}", st.error ?? '')
            : files?.[0]
              ? t("Последняя {0}", timeAgo(files[0].createdAt, now))
              : t("Копий пока нет — появятся после следующего бэкапа")
      }
    >
      {uploading && (
        <div className="px-4 py-2">
          <ProgressBar value={(st?.progress ?? 0) * 100} />
        </div>
      )}
      {!!files?.length && (
        <div className="max-h-36 overflow-auto px-4 pb-2">
          {files.map((f) => (
            <div key={f.id} className="flex items-center gap-3 border-t border-line-soft py-2 text-[12.5px] first:border-t-0">
              <span className="flex-1 tabular-nums">
                {formatDateTime(f.createdAt)} · {f.name.startsWith('manual') ? t("ручной") : t("авто")}
              </span>
              <span className="text-ink-3 tabular-nums">{formatBytes(f.size)}</span>
              <Button
                size="sm"
                icon={<CloudDownload className="size-3.5" />}
                loading={taking === f.id}
                onClick={async () => {
                  setTaking(f.id)
                  const id = await run(() => api.drive.download(serverId, f.id))
                  setTaking(null)
                  if (id) toast('success', t("Копия скачана в ручные бэкапы"), t("Теперь её можно восстановить из списка выше"))
                }}
              >
                {t("Вернуть")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
