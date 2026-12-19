// Overview → «Сборка для игроков»: the server's modpack for the players — into this computer's Minecraft in
// one click, as a file for any launcher, or as a ready message for friends (pack link + server address).
import { useEffect, useState } from 'react'
import { Copy, Download, FileArchive, Users } from 'lucide-react'
import type { PlayerPackInfo } from '@shared/types'
import { api, errorMessage } from '../api'
import { run, useApp } from '../store'
import { copyText } from '../lib/storage'
import { Button, ProgressBar } from '../components/ui'
import { t } from '@shared/i18n'

const LOADER: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  vanilla: 'Vanilla'
}

/** The address friends should use: the tunnel, a virtual LAN (Radmin…) or the home network. */
async function friendAddress(serverId: string): Promise<string> {
  const s = useApp.getState().servers.find((x) => x.config.id === serverId)
  if (!s) return ''
  if (s.config.tunnelAddress) return s.config.tunnelAddress
  const port = s.state.address.split(':').pop() || '25565'
  const a = await api.network.addresses().catch(() => null)
  const vpn = a?.vpn[0]?.address
  return vpn ? `${vpn}${port === '25565' ? '' : `:${port}`}` : s.state.address
}

export function PlayerPackStrip({ serverId }: { serverId: string }) {
  const [info, setInfo] = useState<PlayerPackInfo | null>(null)
  const [taskId, setTaskId] = useState('')
  const [saving, setSaving] = useState(false)
  const progress = useApp((s) => (taskId ? s.progress[taskId] : undefined))
  const toast = useApp((s) => s.toast)
  const isWeb = useApp((s) => !!s.me?.multiUser)

  useEffect(() => {
    setInfo(null)
    void api.servers.playerPack(serverId).then(setInfo, () => setInfo(null))
  }, [serverId])
  if (!info?.available) return null

  const name = info.pack ? `${info.pack.name} · ${info.pack.version}` : t('Моды сервера')
  const detail = `${LOADER[info.pack?.loader ?? info.loader] ?? info.loader} ${info.pack?.mcVersion ?? info.mcVersion}`
  const installing = !!taskId && !progress?.done

  const install = async () => {
    const id = `players-${Date.now()}`
    setTaskId(id)
    try {
      const r = await api.servers.installPlayerPack(serverId, id)
      toast(
        'success',
        t('Сборка установлена в Minecraft'),
        t('Открой лаунчер Minecraft → профиль «{0}» → Играть. Сервер уже в списке серверов.', r.profileName) +
          (r.tlauncher ? ' ' + (r.tlauncherMods ? t('В TLauncher выбери версию «{0}».', r.versionId) : t('В TLauncher моды Forge/NeoForge из сборки не подхватятся — играй через официальный лаунчер.')) : '') +
          (r.manual ? ' ' + t('{0} мод(ов) нужно скачать вручную — список в mods-to-download.txt.', r.manual) : '')
      )
      setInfo(await api.servers.playerPack(serverId))
    } catch (e) {
      toast('error', t('Не удалось установить сборку'), errorMessage(e))
    } finally {
      setTaskId('')
    }
  }

  const friends = async () => {
    const address = await friendAddress(serverId)
    const lines = info.pack
      ? [
          t('Сборка: {0} {1} ({2})', info.pack.name, info.pack.version, detail),
          info.pack.url ? t('Скачать: {0} — нужна именно версия {1}', info.pack.url, info.pack.version) : t('Файл сборки пришлю отдельно'),
          t('Адрес сервера: {0}', address)
        ]
      : [t('На сервере моды ({0}). Файл сборки пришлю отдельно — открой его в Modrinth App или Prism Launcher.', detail), t('Адрес сервера: {0}', address)]
    copyText(lines.join('\n'))
    toast('success', t('Текст для друзей скопирован'), lines.join('\n'))
  }

  return (
    <div className="flex items-center gap-3 rounded-xl border border-line-soft bg-card px-4 py-2.5">
      <Users className="size-4 shrink-0 text-brand" />
      <div className="min-w-0 flex-1 text-[12.5px]">
        <div className="truncate">
          <span className="font-semibold">{t('Сборка для игроков')}</span>
          <span className="text-ink-3">
            {' — '}
            {name} · {detail}
            {info.installed && ` · ${t('уже в твоём Minecraft')}`}
          </span>
        </div>
        {installing ? (
          <div className="mt-1 flex items-center gap-2">
            <ProgressBar className="flex-1" value={(progress?.progress ?? 0) * 100} />
            <span className="max-w-[55%] truncate text-[11px] text-ink-3">{progress?.phase ?? t('Подготовка сборки…')}</span>
          </div>
        ) : (
          !info.pack && <div className="truncate text-[11px] text-ink-3">{t('Сервер создан не из сборки: игрокам уйдут моды сервера, моды только для игрока добавьте сами.')}</div>
        )}
      </div>
      {!isWeb && (
        <Button
          size="sm"
          variant="primary"
          icon={<Download className="size-3.5" />}
          loading={installing}
          disabled={!info.minecraftFound}
          title={info.minecraftFound ? t('Отдельный профиль в лаунчере Minecraft: твои миры и моды не трогаются') : t('Minecraft не найден на этом компьютере')}
          onClick={() => void install()}
        >
          {info.installed ? t('Обновить в Minecraft') : t('Установить в Minecraft')}
        </Button>
      )}
      <Button
        size="sm"
        icon={<FileArchive className="size-3.5" />}
        loading={saving}
        title={t('Для CurseForge App, Modrinth App, Prism Launcher')}
        onClick={async () => {
          setSaving(true)
          const path = await run(() => api.servers.savePlayerPack(serverId))
          setSaving(false)
          if (path) {
            toast('success', t('Файл сборки сохранён'), path)
            void api.app.showItemInFolder(path)
          }
        }}
      >
        {t('Файл сборки')}
      </Button>
      <Button size="sm" icon={<Copy className="size-3.5" />} title={t('Ссылка на сборку, версия и адрес сервера — кинуть в Discord')} onClick={() => void friends()}>
        {t('Для друзей')}
      </Button>
    </div>
  )
}
