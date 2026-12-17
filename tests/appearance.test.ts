// Settings → Appearance: stored values are cleaned, the overview cannot be hidden, new tabs appear, and text on
// the accent colour stays readable.
import { describe, expect, it } from 'vitest'
import { ALL_TABS, DEFAULT_APPEARANCE, normalizeAppearance, onAccent } from '../src/shared/appearance'

describe('appearance settings', () => {
  it('falls back to the defaults for missing or broken values', () => {
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE)
    expect(normalizeAppearance({ theme: 'neon', accent: 'red', density: 'tiny', scale: 400, sidebar: 'top' })).toEqual(DEFAULT_APPEARANCE)
  })

  it('keeps valid choices, rounds the scale and normalises the colour', () => {
    const a = normalizeAppearance({ theme: 'light', accent: '#3B82F6', density: 'compact', scale: 112, sidebar: 'icons' })
    expect(a).toMatchObject({ theme: 'light', accent: '#3b82f6', density: 'compact', scale: 110, sidebar: 'icons' })
  })

  it('never hides the overview, drops unknown tabs and adds tabs a newer version brings', () => {
    const a = normalizeAppearance({ tabOrder: ['mods', 'console', 'nope'], hiddenTabs: ['dashboard', 'files', 'nope'] })
    expect(a.hiddenTabs).toEqual(['files'])
    expect(a.tabOrder.slice(0, 2)).toEqual(['mods', 'console'])
    expect([...a.tabOrder].sort()).toEqual([...ALL_TABS].sort())
  })

  it('dark text on light accents, white text on dark ones', () => {
    expect(onAccent('#22c55e')).not.toBe('#ffffff') // green
    expect(onAccent('#eab308')).not.toBe('#ffffff') // yellow
    expect(onAccent('#8b5cf6')).toBe('#ffffff') // violet
    expect(onAccent('#1d4ed8')).toBe('#ffffff') // dark blue
  })
})
