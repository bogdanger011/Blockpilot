// Exposes a typed, minimal API to the renderer (contextIsolation + sandbox).
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { API_METHODS, EVENT_NAMES, type CraftApi, type Namespace } from '@shared/api'

const api: Record<string, unknown> = {}
for (const ns of Object.keys(API_METHODS) as Namespace[]) {
  const obj: Record<string, unknown> = {}
  for (const method of API_METHODS[ns] as string[]) {
    obj[method] = (...args: unknown[]) => ipcRenderer.invoke(`${ns}.${method}`, ...args)
  }
  api[ns] = obj
}

api.on = (event: string, cb: (payload: unknown) => void) => {
  if (!(EVENT_NAMES as string[]).includes(event)) throw new Error(`Unknown event ${event}`)
  const handler = (_e: unknown, payload: unknown) => cb(payload)
  ipcRenderer.on(event, handler)
  return () => ipcRenderer.removeListener(event, handler)
}
api.getPathForFile = (file: File) => webUtils.getPathForFile(file)
api.uploadFiles = async (files: File[]) => files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)
api.isDemo = false
// Synchronous so the very first render already uses the right language.
api.lang = ipcRenderer.sendSync('bp:lang')

contextBridge.exposeInMainWorld('craft', api as unknown as CraftApi)
