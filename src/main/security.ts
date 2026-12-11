// Security helpers without Electron imports (unit-testable).

/** Only our own window (packaged file:// page or the dev server) may call the API. */
export function isTrustedSender(url: string | undefined, devUrl = process.env['ELECTRON_RENDERER_URL']): boolean {
  if (!url) return false
  if (devUrl && url.startsWith(devUrl)) return true
  return url.startsWith('file://') && /\/out\/renderer\/index\.html(?:[?#].*)?$/.test(url.replace(/\\/g, '/'))
}
