// The 24/7 web panel bridge: the same CraftApi as the Electron preload, over HTTP + server-sent events.
// Server-side "choose a file/folder" dialogs arrive as `web:prompt` events: files from this computer
// are uploaded, paths on the server are typed in. Downloads and links come as `web:download` / `web:open`.
import { API_METHODS, EVENT_NAMES, type CraftApi, type Namespace } from '@shared/api'
import { t } from '@shared/i18n'

const HEADERS = { 'Content-Type': 'application/json', 'x-blockpilot': '1' }

function toLogin(): never {
  location.replace('/login')
  throw new Error(t("Сессия закончилась — войдите снова"))
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: HEADERS, body: JSON.stringify(body), credentials: 'same-origin' })
  if (r.status === 401) toLogin()
  const j = (await r.json().catch(() => ({ error: `HTTP ${r.status}` }))) as { result?: T; error?: string }
  if (!r.ok || j.error) throw new Error(j.error ?? `HTTP ${r.status}`)
  return j.result as T
}

export async function uploadFile(file: File): Promise<string> {
  const r = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'x-blockpilot': '1', 'x-file-name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' },
    body: file,
    credentials: 'same-origin'
  })
  if (r.status === 401) toLogin()
  const j = (await r.json().catch(() => ({}))) as { path?: string; error?: string }
  if (!r.ok || !j.path) throw new Error(t("Не удалось загрузить {0}: {1}", file.name, j.error ?? r.status))
  return j.path
}

/** Opens the browser's file picker; resolves with the file or null when cancelled. */
function pickLocalFile(extensions: string[]): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (extensions.length) input.accept = extensions.map((e) => `.${e}`).join(',')
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null))
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

interface Prompt {
  id: string
  kind: 'file' | 'directory'
  title: string
  defaultPath?: string
  extensions: string[]
}

async function answerPrompt(p: Prompt): Promise<void> {
  let value: string | null = null
  try {
    // a file from this computer (a mod, a modpack, a world .zip) is uploaded; anything that must already
    // be on the server (a folder, java, the server jar) is typed as a server path
    if (p.kind === 'file' && p.extensions.length && !p.defaultPath && !p.extensions.includes('txt')) {
      const f = await pickLocalFile(p.extensions)
      value = f ? await uploadFile(f) : null
    } else {
      value = window.prompt(`${p.title}\n\n${t("Путь на сервере (веб-режим: проводник недоступен)")}`, p.defaultPath ?? '')
    }
  } finally {
    await post('/api/prompt', { id: p.id, value }).catch(() => undefined)
  }
}

export function createWebApi(lang: 'ru' | 'en'): CraftApi {
  const api: Record<string, unknown> = {}
  for (const ns of Object.keys(API_METHODS) as Namespace[]) {
    const obj: Record<string, unknown> = {}
    for (const method of API_METHODS[ns] as string[]) obj[method] = (...args: unknown[]) => post('/api/call', { ns, method, args })
    api[ns] = obj
  }

  const listeners = new Map<string, Set<(p: unknown) => void>>()
  const source = new EventSource('/api/events')
  const dispatch = (name: string, data: string) => {
    const payload = data ? JSON.parse(data) : null
    for (const cb of listeners.get(name) ?? []) cb(payload)
  }
  for (const name of EVENT_NAMES as string[]) source.addEventListener(name, (e) => dispatch(name, (e as MessageEvent).data))
  source.addEventListener('web:prompt', (e) => void answerPrompt(JSON.parse((e as MessageEvent).data) as Prompt))
  source.addEventListener('web:download', (e) => {
    const d = JSON.parse((e as MessageEvent).data) as { url: string; name: string }
    const a = document.createElement('a')
    a.href = d.url
    a.download = d.name
    document.body.appendChild(a)
    a.click()
    a.remove()
  })
  source.addEventListener('web:open', (e) => {
    const { url } = JSON.parse((e as MessageEvent).data) as { url: string }
    if (!/^https?:\/\//i.test(url)) return
    const w = window.open(url, '_blank', 'noopener,noreferrer')
    if (!w) window.prompt(t("Браузер заблокировал новую вкладку. Откройте ссылку вручную:"), url)
  })
  // the server restarted or the session ended: check once the stream drops
  source.addEventListener('error', () => {
    void fetch('/api/call', { method: 'POST', headers: HEADERS, body: JSON.stringify({ ns: 'app', method: 'getSettings', args: [] }) }).then((r) => {
      if (r.status === 401) location.replace('/login')
    }, () => undefined)
  })

  api.on = (event: string, cb: (payload: unknown) => void) => {
    if (!(EVENT_NAMES as string[]).includes(event)) throw new Error(`Unknown event ${event}`)
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)!.add(cb)
    return () => listeners.get(event)?.delete(cb)
  }
  api.getPathForFile = () => ''
  api.uploadFiles = (files: File[]) => Promise.all(files.map(uploadFile))
  api.isDemo = false
  api.isWeb = true
  api.lang = lang
  api.logout = async () => {
    await fetch('/auth/logout', { method: 'POST', headers: HEADERS, credentials: 'same-origin' })
    location.replace('/login')
  }
  return api as unknown as CraftApi
}
