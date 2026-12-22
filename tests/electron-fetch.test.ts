// Electron's net.fetch rejects redirect: 'manual' with "Redirect was cancelled": the wrapper hands out the 3xx.
import { describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import { electronFetch } from '../src/main/electronFetch'

const fakeNet = (location: string, fetchError = 'Redirect was cancelled') => {
  const seen = { headers: {} as Record<string, string>, aborted: 0 }
  const net = {
    fetch: async (_url: string, init?: RequestInit) => {
      if (init?.redirect === 'manual') throw new Error(fetchError)
      return new Response('ok')
    },
    request: () => {
      const req = Object.assign(new EventEmitter(), {
        setHeader: (k: string, v: string) => void (seen.headers[k] = v),
        abort: () => void seen.aborted++,
        end: () => void (location && setTimeout(() => req.emit('redirect', 302, 'GET', location, {}), 0))
      })
      return req
    }
  }
  return { fetch: electronFetch(net as never), seen }
}

describe('electronFetch', () => {
  it('hands out the redirect that net.fetch refuses to', async () => {
    const { fetch, seen } = fakeNet('https://cdn.example/file')
    const res = await fetch('https://example/file', { redirect: 'manual', headers: { 'User-Agent': 'BP' } })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://cdn.example/file')
    expect(seen.headers['user-agent']).toBe('BP')
    expect(seen.aborted).toBe(1)
  })
  it('leaves other errors and ordinary requests alone', async () => {
    await expect(fakeNet('x', 'net::ERR_INTERNET_DISCONNECTED').fetch('https://example/', { redirect: 'manual' })).rejects.toThrow('DISCONNECTED')
    expect(await (await fakeNet('x').fetch('https://example/')).text()).toBe('ok')
  })
  it('stops when cancelled', async () => {
    const ctrl = new AbortController()
    const p = fakeNet('').fetch('https://example/', { redirect: 'manual', signal: ctrl.signal })
    setTimeout(() => ctrl.abort(new Error('cancelled')), 5)
    await expect(p).rejects.toThrow('cancelled')
  })
})
