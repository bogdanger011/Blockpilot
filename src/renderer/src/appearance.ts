// Settings → Appearance: theme, accent colour, density, scale, where the server list sits and which server tabs
// show. Kept per device (localStorage), applied to <html> before the first paint so nothing flickers.
import { create } from 'zustand'
import { readStore, writeStore } from './lib/storage'

import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  onAccent,
  type Appearance,
  type ThemeName
} from '@shared/appearance'

export { ACCENTS, ALL_TABS, DEFAULT_APPEARANCE, normalizeAppearance, onAccent } from '@shared/appearance'
export type { Appearance, SidebarMode, ThemeName } from '@shared/appearance'

const KEY = 'bp:appearance'

function load(): Appearance {
  try {
    return normalizeAppearance(JSON.parse(readStore(KEY) ?? '{}'))
  } catch {
    return DEFAULT_APPEARANCE
  }
}

const systemDark = () => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches

export function resolvedTheme(a: Appearance): Exclude<ThemeName, 'system'> {
  return a.theme === 'system' ? (systemDark() ? 'dark' : 'light') : a.theme
}

export function applyAppearance(a: Appearance): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = resolvedTheme(a)
  root.dataset.density = a.density
  root.style.setProperty('--color-brand', a.accent)
  root.style.setProperty('--color-brand-strong', `color-mix(in oklab, ${a.accent} 82%, black)`)
  root.style.setProperty('--color-on-brand', onAccent(a.accent))
  // zoom scales the whole UI, also the many sizes given in px
  root.style.setProperty('zoom', a.scale === 100 ? '' : String(a.scale / 100))
}

interface AppearanceState {
  a: Appearance
  set(patch: Partial<Appearance>): void
  reset(): void
}

export const useAppearance = create<AppearanceState>((set, get) => ({
  a: load(),
  set(patch) {
    const a = normalizeAppearance({ ...get().a, ...patch })
    writeStore(KEY, JSON.stringify(a))
    applyAppearance(a)
    set({ a })
  },
  reset() {
    writeStore(KEY, JSON.stringify(DEFAULT_APPEARANCE))
    applyAppearance(DEFAULT_APPEARANCE)
    set({ a: DEFAULT_APPEARANCE })
  }
}))

/** Before the first render; follows Windows when the theme is "system". */
export function initAppearance(): void {
  applyAppearance(useAppearance.getState().a)
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    const a = useAppearance.getState().a
    if (a.theme === 'system') applyAppearance(a)
  })
}
