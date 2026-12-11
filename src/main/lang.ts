// Main-process language: the saved setting, or the system locale when it is 'auto'.
// No Electron import: the desktop entry plugs in Electron's locale, the web server uses the OS one.
import { resolveLanguage, setLanguage, type Lang, type LangSetting } from '@shared/i18n'

let localeProvider = (): string => process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || 'en'

export function setSystemLocaleProvider(fn: () => string): void {
  localeProvider = fn
}

export function systemLocale(): string {
  return localeProvider()
}

export function applyLanguage(setting?: LangSetting): Lang {
  const lang = resolveLanguage(setting, systemLocale())
  setLanguage(lang)
  return lang
}
