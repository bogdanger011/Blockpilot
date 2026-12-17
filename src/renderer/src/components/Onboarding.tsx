// First-run welcome and the optional quick tour.
// The welcome shows once, on a real first start (settings.onboardingDone === false — the core decides
// that, so it never comes back after an update). The tour highlights the real element of each step
// (marked with data-tour="…"), never blocks the app, follows window resizes and tab changes, and when an
// element is not on screen (no server yet, another tab) the step shows as a centered card instead.
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { Rocket, X } from 'lucide-react'
import { api, isWebPanel } from '../api'
import { useApp } from '../store'
import { Button } from './ui'
import { LogoMark } from './Logo'
import { t } from '@shared/i18n'

interface Step {
  target: string
  title: () => string
  text: () => string
  /** Shown when the element is not there yet (no server created). */
  needsServer?: boolean
}

const STEPS: Step[] = [
  { target: 'add-server', title: () => t("Добавить сервер"), text: () => t("Выбираешь ядро и версию — остальное BlockPilot скачает и настроит сам, даже Java.") },
  { target: 'server-controls', title: () => t("Запуск и остановка"), text: () => t("START, STOP и RELOAD с сохранением мира. Упадёт — Watchdog поднимет сам."), needsServer: true },
  { target: 'friends', title: () => t("Друзьям"), text: () => t("Адрес для друзей и проброс порта в одну кнопку. Не выходит — подскажет, что мешает: роутер, CGNAT или антивирус."), needsServer: true },
  { target: 'tab-backups', title: () => t("Бэкапы"), text: () => t("Автобэкап каждые 15 минут уже включён. Ручной — с комментарием, перед рискованными штуками."), needsServer: true },
  { target: 'tab-mods', title: () => t("Моды и плагины"), text: () => t("Каталог Modrinth, обновления в один клик и проверка на вредоносный код."), needsServer: true },
  { target: 'tab-players', title: () => t("Игроки"), text: () => t("Кто онлайн, пинг, страна, инвентарь. Отсюда же — откат вещей игрока из бэкапа."), needsServer: true }
]

interface TourState {
  welcome: boolean
  step: number | null
  setWelcome(v: boolean): void
  start(): void
  go(step: number | null): void
}

export const useTour = create<TourState>((set) => ({
  welcome: false,
  step: null,
  setWelcome: (welcome) => set({ welcome }),
  start: () => set({ welcome: false, step: 0 }),
  go: (step) => set({ step })
}))

/** Marks onboarding done in settings (kept across updates). */
function markDone(): void {
  void api.app.updateSettings({ onboardingDone: true }).catch(() => undefined)
}

/** Restart from Settings ("Пройти тур заново"). */
export function restartTour(): void {
  useApp.getState().openDialog(null)
  useTour.getState().start()
}

export function Onboarding() {
  const ready = useApp((s) => s.ready)
  const cloud = useApp((s) => s.cloud)
  const dialog = useApp((s) => s.dialog)
  const { welcome, step, setWelcome } = useTour()

  useEffect(() => {
    if (!ready || isWebPanel) return
    void api.app.getSettings().then((s) => {
      if (s.onboardingDone === false) setWelcome(true)
    }, () => undefined)
  }, [ready, setWelcome])

  // never on top of the cloud consent / ban screens or another dialog: the tour waits for them
  const blocked = (cloud?.enabled && (!cloud.consent || cloud.banned)) || dialog !== null
  if (blocked) return null
  if (welcome) return <Welcome />
  if (step !== null) return <TourStep index={step} />
  return null
}

function Welcome() {
  const { setWelcome, start } = useTour()
  const close = () => {
    markDone()
    setWelcome(false)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-6 animate-fade-in">
      <div role="dialog" aria-modal="true" aria-label={t("Добро пожаловать в BlockPilot")} className="w-full max-w-[380px] rounded-2xl border border-line bg-panel p-5 shadow-2xl shadow-black/50 animate-pop-in">
        <div className="flex items-center gap-2.5">
          <LogoMark className="size-7" />
          <h2 className="text-[16px] font-semibold">{t("Добро пожаловать в BlockPilot")}</h2>
        </div>
        <p className="mt-2.5 text-[13px] leading-relaxed text-ink-2">{t("Сервер для друзей за пару минут: ядро, Java и порт BlockPilot настроит сам. Показать, что тут где? Это 40 секунд.")}</p>
        <div className="mt-4 flex flex-col gap-2">
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              close()
              useApp.getState().openDialog({ kind: 'add' })
            }}
          >
            {t("Создать первый сервер")}
          </Button>
          <Button
            size="lg"
            icon={<Rocket className="size-4" />}
            onClick={() => {
              markDone()
              start()
            }}
          >
            {t("Быстрый тур · {0} шагов", STEPS.length)}
          </Button>
          <button className="pt-1 text-[12px] text-ink-3 hover:text-ink-2" onClick={close}>
            {t("Пропустить")}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Where the step's element is on screen right now (null = not there or hidden), and whether it exists at all. */
function useTargetRect(target: string): { rect: DOMRect | null; exists: boolean } {
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [exists, setExists] = useState(true)
  useEffect(() => {
    let alive = true
    // an element scrolled out of its strip (a tab in a narrow window) is brought into view once per step
    document.querySelector<HTMLElement>(`[data-tour="${target}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const measure = () => {
      if (!alive) return
      const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`)
      setExists(!!el)
      const r = el?.getBoundingClientRect()
      const visible = !!r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
      setRect((prev) => {
        if (!visible) return null
        if (prev && prev.x === r!.x && prev.y === r!.y && prev.width === r!.width && prev.height === r!.height) return prev
        return r!
      })
    }
    measure()
    // resizes, scrolling, tab switches and lazy layouts all move things: re-measure on events and a light timer
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const timer = setInterval(measure, 300)
    return () => {
      alive = false
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      clearInterval(timer)
    }
  }, [target])
  return { rect, exists }
}

function TourStep({ index }: { index: number }) {
  const go = useTour((s) => s.go)
  const step = STEPS[index]
  const { rect, exists } = useTargetRect(step.target)
  const last = index === STEPS.length - 1
  const [done, setDone] = useState(false)
  const exit = () => {
    markDone()
    go(null)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exit()
      if (e.key === 'ArrowRight' && !last) go(index + 1)
      if (e.key === 'ArrowLeft' && index > 0) go(index - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (done)
    return (
      <Card style={{ left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }}>
        <div className="text-[13.5px] font-semibold">{t("Готово")}</div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{t("Тур можно пройти заново в Настройках.")}</p>
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="primary" onClick={exit}>
            {t("Понятно")}
          </Button>
        </div>
      </Card>
    )

  // the card goes below the element, or above when there is no room; centered when the element is not on screen
  const W = 280
  let pos: React.CSSProperties = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }
  if (rect) {
    const below = rect.bottom + 12 + 170 < window.innerHeight
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - W / 2), window.innerWidth - W - 12)
    pos = below ? { left, top: rect.bottom + 12 } : { left, top: Math.max(12, rect.top - 12), transform: 'translateY(-100%)' }
  }

  return (
    <>
      {rect && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-40 rounded-lg border-2 border-brand transition-all duration-200"
          style={{ left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8, boxShadow: '0 0 0 4px rgb(34 197 94 / 0.18)' }}
        />
      )}
      <Card style={{ ...pos, width: W }}>
        <div className="flex items-start justify-between gap-2">
          <div className="text-[11px] text-ink-3">{t("Шаг {0} из {1}", index + 1, STEPS.length)}</div>
          <button className="-mt-0.5 rounded p-0.5 text-ink-3 hover:text-ink" aria-label={t("Выйти из тура")} onClick={exit}>
            <X className="size-3.5" />
          </button>
        </div>
        <div className="mt-0.5 text-[13.5px] font-semibold">{step.title()}</div>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{step.text()}</p>
        {!exists && step.needsServer && <p className="mt-1.5 text-[11.5px] text-ink-3">{t("Появится, когда создашь или выберешь сервер.")}</p>}
        <div className="mt-3 flex items-center justify-between">
          <button className="text-[11.5px] text-ink-3 hover:text-ink-2" onClick={exit}>
            {t("Выйти из тура")}
          </button>
          <div className="flex gap-1.5">
            {index > 0 && (
              <Button size="sm" onClick={() => go(index - 1)}>
                {t("Назад")}
              </Button>
            )}
            <Button size="sm" variant="primary" onClick={() => (last ? setDone(true) : go(index + 1))}>
              {last ? t("Готово") : t("Далее")}
            </Button>
          </div>
        </div>
      </Card>
    </>
  )
}

function Card({ style, children }: { style: React.CSSProperties; children: React.ReactNode }) {
  return (
    <div role="dialog" aria-label={t("Быстрый тур")} className="fixed z-50 rounded-xl border border-line bg-panel p-3.5 shadow-2xl shadow-black/50 animate-pop-in" style={{ width: 280, ...style }}>
      {children}
    </div>
  )
}
