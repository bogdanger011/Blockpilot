// Minimal i18n: Russian source strings are the keys, English comes from the dictionary.
// t('Порт {0} открыт', port) → "Port 25565 opened" in English.
import { EN } from './i18n.en'

export type Lang = 'ru' | 'en'

let current: Lang = 'ru'

export function setLanguage(lang: Lang): void {
  current = lang
}

export function getLanguage(): Lang {
  return current
}

/** Russian for ru/uk/be/kk system locales, English otherwise. */
export function detectLanguage(locale?: string | null): Lang {
  return /^(ru|uk|be|kk)/i.test(locale ?? '') ? 'ru' : 'en'
}

/**
 * Translate a Russian source string. A key may carry a context after `@@` (e.g. "Обновить@@mod")
 * when one Russian word needs different English translations; the context is never shown.
 */
export function t(key: string, ...args: unknown[]): string {
  const at = key.indexOf('@@')
  const base = at === -1 ? key : key.slice(0, at)
  const s = current === 'en' ? (EN[key] ?? base) : base
  if (!args.length) return s
  return s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m))
}

/** Locale for dates and numbers. */
export type LangSetting = 'auto' | Lang
export function resolveLanguage(setting: LangSetting | undefined, locale?: string | null): Lang {
  return setting === 'ru' || setting === 'en' ? setting : detectLanguage(locale)
}
export function dateLocale(): string {
  return current === 'ru' ? 'ru-RU' : 'en-US'
}
