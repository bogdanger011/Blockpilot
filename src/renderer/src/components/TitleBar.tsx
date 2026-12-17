import { api } from '../api'
import { useApp } from '../store'
import { LogoMark } from './Logo'
import { t } from '@shared/i18n'

export function TitleBar() {
  const info = useApp((s) => s.info)
  const isMac = info?.platform === 'darwin'
  return (
    <div className={`${api.isWeb ? '' : 'drag '}flex h-[38px] shrink-0 items-center gap-2 border-b border-line-soft bg-sidebar px-3`} onDoubleClick={() => !api.isWeb && void api.app.toggleMaximize()}>
      {isMac && <div className="w-[64px]" />}
      <LogoMark size={16} />
      <span className="text-[12px] font-medium text-ink-2">BlockPilot</span>
      {api.isDemo && <span className="ml-2 rounded bg-violet/15 px-1.5 text-[10.5px] font-semibold text-violet-ink">{t("DEMO · данные-примеры")}</span>}
      {api.isWeb && <span className="ml-2 rounded bg-brand/15 px-1.5 text-[10.5px] font-semibold text-brand-ink">{t("24/7 · веб-панель")}</span>}
      <div className="flex-1" />
      {api.isWeb ? (
        <button className="rounded-md px-2 py-1 text-[11.5px] text-ink-3 hover:bg-elevated hover:text-ink" onClick={() => void api.logout?.()}>
          {t("Выйти@@logout")}
        </button>
      ) : (
        !isMac && <div className="w-[138px]" /> /* space for the native window controls overlay */
      )}
    </div>
  )
}
