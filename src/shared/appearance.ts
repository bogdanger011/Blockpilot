// Appearance settings (theme, accent, density, scale, server list, server tabs): the stored shape, its
// cleaning and colour helpers. Pure — the renderer applies it (src/renderer/src/appearance.ts).

/** The server tabs of the UI. */
export type ServerTabId = 'dashboard' | 'console' | 'players' | 'mods' | 'files' | 'properties' | 'admin' | 'backups' | 'updates'

export type ThemeName = 'dark' | 'black' | 'light' | 'system'
export type SidebarMode = 'left' | 'right' | 'icons'

export interface Appearance {
  theme: ThemeName
  accent: string
  density: 'normal' | 'compact'
  /** Percent, 90…125. */
  scale: number
  sidebar: SidebarMode
  /** Server tabs in the order the user chose. */
  tabOrder: ServerTabId[]
  hiddenTabs: ServerTabId[]
}

export const ALL_TABS: ServerTabId[] = ['dashboard', 'console', 'players', 'mods', 'files', 'properties', 'admin', 'backups', 'updates']

export const ACCENTS = ['#22c55e', '#3b82f6', '#8b5cf6', '#f97316', '#ec4899', '#14b8a6', '#eab308']

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'dark',
  accent: ACCENTS[0],
  density: 'normal',
  scale: 100,
  sidebar: 'left',
  tabOrder: ALL_TABS,
  hiddenTabs: []
}

const HEX = /^#[0-9a-f]{6}$/i

/** Whatever is stored, cleaned: unknown values fall back to the defaults, new tabs are added at the end. */
export function normalizeAppearance(raw: unknown): Appearance {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Partial<Appearance>
  const d = DEFAULT_APPEARANCE
  const order = Array.isArray(a.tabOrder) ? a.tabOrder.filter((t): t is ServerTabId => ALL_TABS.includes(t as ServerTabId)) : []
  return {
    theme: (['dark', 'black', 'light', 'system'] as const).includes(a.theme as ThemeName) ? (a.theme as ThemeName) : d.theme,
    accent: typeof a.accent === 'string' && HEX.test(a.accent) ? a.accent.toLowerCase() : d.accent,
    density: a.density === 'compact' ? 'compact' : 'normal',
    scale: typeof a.scale === 'number' && a.scale >= 90 && a.scale <= 125 ? Math.round(a.scale / 5) * 5 : d.scale,
    sidebar: (['left', 'right', 'icons'] as const).includes(a.sidebar as SidebarMode) ? (a.sidebar as SidebarMode) : d.sidebar,
    tabOrder: [...new Set([...order, ...ALL_TABS])],
    // the overview always stays
    hiddenTabs: Array.isArray(a.hiddenTabs) ? [...new Set(a.hiddenTabs.filter((t): t is ServerTabId => ALL_TABS.includes(t as ServerTabId) && t !== 'dashboard'))] : []
  }
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Dark text on light accents (green, yellow), white on dark ones (blue, violet). */
export function onAccent(hex: string): string {
  return luminance(hex) > 0.28 ? '#0b130d' : '#ffffff'
}

