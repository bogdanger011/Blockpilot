import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { EN } from '@shared/i18n.en'
import { dateLocale, detectLanguage, resolveLanguage, setLanguage, t } from '@shared/i18n'

const placeholders = (s: string) => [...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',')

describe('i18n', () => {
  afterEach(() => setLanguage('ru'))

  it('Russian is the source language and placeholders are filled', () => {
    setLanguage('ru')
    expect(t('Сервер не найден')).toBe('Сервер не найден')
    expect(t('Серверов онлайн:')).toBe('Серверов онлайн:')
    expect(t('Используется {0} из {1}', 2, 5)).toBe('Используется 2 из 5')
    expect(dateLocale()).toBe('ru-RU')
  })

  it('English replaces keys and keeps machine-readable prefixes', () => {
    setLanguage('en')
    expect(t('Сервер не найден')).toBe('Server not found')
    expect(t('Используется {0} из {1}', 2, 5)).toBe('Using 2 of 5')
    expect(t('[LIMIT] Достигнут лимит серверов: {0} из {1}. Увеличьте лимит в Telegram-боте (Настройки → Аккаунт).', 2, 2)).toMatch(/^\[LIMIT\] Server limit reached: 2 of 2/)
    expect(t('Ключ без перевода')).toBe('Ключ без перевода')
    expect(dateLocale()).toBe('en-US')
  })

  it('every English string has the same placeholders, no Cyrillic, same edge spaces', () => {
    for (const [ru, en] of Object.entries(EN)) {
      expect(placeholders(en), ru).toBe(placeholders(ru))
      expect(en, ru).not.toMatch(/[а-яё]/i)
      expect(/^\s/.test(en), ru).toBe(/^\s/.test(ru))
      expect(/\s$/.test(en), ru).toBe(/\s$/.test(ru))
      const prefix = /^\[[A-Z]+\]/.exec(ru)?.[0]
      if (prefix) expect(en.startsWith(prefix), ru).toBe(true)
    }
  })

  it('detects the language from the locale and the setting', () => {
    expect(detectLanguage('ru-RU')).toBe('ru')
    expect(detectLanguage('uk')).toBe('ru')
    expect(detectLanguage('en-GB')).toBe('en')
    expect(detectLanguage('de-DE')).toBe('en')
    expect(detectLanguage(undefined)).toBe('en')
    expect(resolveLanguage('auto', 'ru-RU')).toBe('ru')
    expect(resolveLanguage('en', 'ru-RU')).toBe('en')
    expect(resolveLanguage('ru', 'en-US')).toBe('ru')
  })

  it('every t("…") key used in the source has an English translation', () => {
    const out = execFileSync(process.execPath, [resolve(__dirname, '../scripts/i18n-check.cjs')], { encoding: 'utf8' })
    expect(out).toMatch(/missing: 0/)
  })
})

describe('i18n context keys', () => {
  afterEach(() => setLanguage('ru'))
  it('hides the @@context in Russian and picks the specific English string', () => {
    setLanguage('ru')
    expect(t('Обновить@@mod')).toBe('Обновить')
    setLanguage('en')
    expect(t('Обновить')).toBe('Refresh')
    expect(t('Обновить@@mod')).toBe('Update')
  })
})
