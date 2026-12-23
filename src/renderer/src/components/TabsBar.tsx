import { useEffect } from 'react'
import { useAppearance } from '../appearance'
import type { ReactElement } from 'react'
import { Archive, ArrowUpCircle, FolderOpen, LayoutDashboard, Puzzle, ShieldCheck, SlidersHorizontal, Terminal, Users } from 'lucide-react'
import { clsx } from 'clsx'
import type { TabId } from '../store'
import { useApp } from '../store'
import { t } from '@shared/i18n'

export function TabsBar({ playersOnline, mods = true }: { playersOnline: number; mods?: boolean }) {
  const tab = useApp((s) => s.tab)
  const setTab = useApp((s) => s.setTab)
  const all: { id: TabId; label: string; icon: ReactElement }[] = [
    { id: 'dashboard', label: t("Обзор"), icon: <LayoutDashboard className="size-4" /> },
    { id: 'console', label: t("Консоль"), icon: <Terminal className="size-4" /> },
    { id: 'players', label: t("Игроки ({0})", playersOnline), icon: <Users className="size-4" /> },
    { id: 'mods', label: t("Моды и плагины"), icon: <Puzzle className="size-4" /> },
    { id: 'files', label: t("Файлы"), icon: <FolderOpen className="size-4" /> },
    { id: 'properties', label: t("Свойства сервера"), icon: <SlidersHorizontal className="size-4" /> },
    { id: 'admin', label: t("Админ-панель"), icon: <ShieldCheck className="size-4" /> },
    { id: 'backups', label: t("Бэкапы"), icon: <Archive className="size-4" /> },
    { id: 'updates', label: t("Обновления"), icon: <ArrowUpCircle className="size-4" /> }
  ]
  const { tabOrder, hiddenTabs } = useAppearance((s) => s.a)
  const tabs = all
    .filter((x) => (mods || x.id !== 'mods') && !hiddenTabs.includes(x.id))
    .sort((a, b) => tabOrder.indexOf(a.id) - tabOrder.indexOf(b.id))
  // a tab the user just hid: show the overview instead of an empty screen
  useEffect(() => {
    if (!tabs.some((x) => x.id === tab)) setTab('dashboard')
  }, [tabs.map((x) => x.id).join(','), tab])
  return (
    <div className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line px-6">
      {tabs.map((t) => (
        <button
          key={t.id}
          data-tour={`tab-${t.id}`}
          onClick={() => setTab(t.id)}
          className={clsx(
            'relative flex h-10 shrink-0 items-center gap-2 rounded-t-lg px-3 text-[12.5px] font-medium transition-colors',
            tab === t.id ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
          )}
        >
          <span className={tab === t.id ? 'text-brand' : ''}>{t.icon}</span>
          {t.label}
          <span
            className={clsx(
              'absolute right-2 bottom-[-1px] left-2 h-[2px] rounded-full bg-brand transition-all duration-200',
              tab === t.id ? 'opacity-100' : 'scale-x-50 opacity-0'
            )}
          />
        </button>
      ))}
    </div>
  )
}
