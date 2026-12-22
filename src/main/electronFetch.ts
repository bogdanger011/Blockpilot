import type { net as ElectronNet } from 'electron'

type Net = Pick<typeof ElectronNet, 'fetch' | 'request'>

/** Where `url` redirects to. The request is dropped as soon as the redirect is known. */
const readRedirect = (net: Net, url: string, headers: Headers, signal?: AbortSignal | null): Promise<Response> =>
  new Promise((resolve, reject) => {
    const req = net.request({ url, redirect: 'manual' })
    headers.forEach((value, name) => req.setHeader(name, value))
    const stop = () => {
      req.abort()
      reject(signal?.reason ?? new Error('aborted'))
    }
    const settle = (fn: () => void) => {
      signal?.removeEventListener('abort', stop)
      fn()
      req.abort()
    }
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    req.on('redirect', (status, _method, location) => settle(() => resolve(new Response(null, { status, headers: { location } }))))
    req.on('response', (res) => settle(() => reject(new Error(`HTTP ${res.statusCode} — ${url}`))))
    req.on('error', (e) => settle(() => reject(e)))
    req.end()
  })

/**
 * net.fetch (it respects the system proxy) with a working `redirect: 'manual'`: Electron rejects such a
 * request with "Redirect was cancelled" instead of handing out the 3xx answer, so it is read separately.
 */
export const electronFetch =
  (net: Net): typeof fetch =>
  async (input, init) => {
    try {
      return await net.fetch(input as string, init)
    } catch (e) {
      if (init?.redirect !== 'manual' || !/redirect was cancelled/i.test(String((e as Error)?.message))) throw e
      return readRedirect(net, String(input), new Headers(init.headers), init.signal)
    }
  }
