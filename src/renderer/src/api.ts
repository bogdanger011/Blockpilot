// The bridge exposed by preload (Electron) — or an in-memory mock when opened in a plain browser.
import type { CraftApi } from '@shared/api'
import { createMockApi } from './mock/mockApi'
import { createWebApi } from './web/webApi'

declare global {
  interface Window {
    craft?: CraftApi
  }
}

/** Served by the 24/7 web server: it marks the page so the UI talks to it over HTTP. */
/** Running inside the 24/7 web panel (not the desktop app). */
export const isWebPanel = typeof document !== 'undefined' && !!document.querySelector('meta[name="blockpilot-web"]')
const webLang = typeof document !== 'undefined' && document.querySelector('meta[name="blockpilot-web"]') ? (document.querySelector('meta[name="blockpilot-lang"]')?.getAttribute('content') === 'en' ? 'en' : 'ru') : null

export const api: CraftApi = window.craft ?? (webLang ? createWebApi(webLang) : createMockApi())

/** Strips Electron's "Error invoking remote method 'x': Error: " prefix. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
