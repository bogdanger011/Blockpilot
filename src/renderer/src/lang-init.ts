// Imported first in main.tsx: picks the UI language before any other module evaluates t("…").
// Desktop: the main process decides (settings or system locale). Browser demo: #en / #ru in the URL,
// then the saved choice, then the browser language.
import { detectLanguage, setLanguage, type Lang } from '@shared/i18n'

const isLang = (v: unknown): v is Lang => v === 'ru' || v === 'en'

function pick(): Lang {
  const fromHash = location.hash.slice(1).split(/[&,]/).map((p) => p.replace(/^lang=/, '')).find(isLang)
  if (fromHash) return fromHash
  const fromMain = (window as { craft?: { lang?: unknown } }).craft?.lang
  if (isLang(fromMain)) return fromMain
  // 24/7 web panel: the server puts its language into the page
  const fromServer = document.querySelector('meta[name="blockpilot-lang"]')?.getAttribute('content')
  if (isLang(fromServer)) return fromServer
  try {
    const saved = localStorage.getItem('bp:lang')
    if (isLang(saved)) return saved
  } catch {
    /* storage unavailable */
  }
  return detectLanguage(navigator.language)
}

const lang = pick()
setLanguage(lang)
document.documentElement.lang = lang
