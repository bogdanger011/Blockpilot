// Which way of letting friends in fits this network: used by the "Friends" wizard and its detailed view.
import type { NetworkReport } from './types'

export type PlanId = 'port' | 'tunnel' | 'radmin' | 'cloud'

/**
 * Grey IP: the provider gives the router an address of its own inner network, so connections from the internet
 * never arrive. 100.64.x is certain (CGNAT). 10.x and 172.16–31.x are most likely the provider's network too:
 * a modem at home hands out 192.168.x.
 */
export function greyIp(r: { nat: NetworkReport['nat']; upnp: { wanIp?: string } }): 'sure' | 'maybe' | null {
  if (r.nat === 'cgnat') return 'sure'
  if (r.nat === 'double-nat' && !!r.upnp.wanIp && !r.upnp.wanIp.startsWith('192.168.')) return 'maybe'
  return null
}

/** The order in which the ways are offered. A certain grey IP: an open port can never work, so it is left out. */
export function planOrder(r: Parameters<typeof greyIp>[0]): PlanId[] {
  const grey = greyIp(r)
  if (grey === 'sure') return ['tunnel', 'radmin', 'cloud']
  if (grey === 'maybe') return ['tunnel', 'radmin', 'port', 'cloud']
  return ['port', 'tunnel', 'radmin', 'cloud']
}
