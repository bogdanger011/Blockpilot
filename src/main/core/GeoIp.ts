// IP geolocation with caching and rate limiting (ip-api.com free tier: 45 req/min).
// Private/LAN addresses are resolved locally and never sent anywhere.
import type { GeoInfo } from '@shared/types'
import { env } from './env'
import { getLanguage, t } from '@shared/i18n'
import { virtualLanName } from './NetworkHelper'

export function isPrivateIp(ip: string): boolean {
  if (!ip) return true
  if (ip === '::1' || ip === 'localhost' || /^0:0:0:0:0:0:0:1$/.test(ip)) return true
  if (/^(fc|fd|fe80)/i.test(ip)) return true
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip.replace(/^::ffff:/, ''))
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

export class GeoIpService {
  private cache = new Map<string, GeoInfo>()
  private inflight = new Map<string, Promise<GeoInfo | undefined>>()
  private lastRequest = 0
  enabled = true

  cached(ip: string): GeoInfo | undefined {
    if (isPrivateIp(ip)) return { local: true, country: t("Локальная сеть") }
    // Radmin VPN / Hamachi addresses look public but belong to a virtual LAN: geolocating them gives nonsense
    const vlan = virtualLanName(ip)
    if (vlan) return { local: true, country: vlan }
    return this.cache.get(ip)
  }

  async lookup(ip: string): Promise<GeoInfo | undefined> {
    const c = this.cached(ip)
    if (c) return c
    if (!this.enabled) return undefined
    const existing = this.inflight.get(ip)
    if (existing) return existing
    const p = this.fetchGeo(ip).finally(() => this.inflight.delete(ip))
    this.inflight.set(ip, p)
    return p
  }

  private async fetchGeo(ip: string): Promise<GeoInfo | undefined> {
    const wait = this.lastRequest + 1500 - Date.now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    this.lastRequest = Date.now()
    try {
      const res = await env.fetch(
        `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,city,isp&lang=${getLanguage()}`,
        { headers: { 'User-Agent': env.userAgent } }
      )
      if (!res.ok) return undefined
      const d = (await res.json()) as { status: string; country?: string; countryCode?: string; city?: string; isp?: string }
      if (d.status !== 'success') return undefined
      const info: GeoInfo = { country: d.country, countryCode: d.countryCode, city: d.city, isp: d.isp }
      this.cache.set(ip, info)
      return info
    } catch {
      return undefined
    }
  }
}
