// Pings a server by the address a player types in: Minecraft looks up the SRV record first (playit.gg gives Java
// tunnels a name without a port), then falls back to port 25565.
import { resolveSrv } from 'node:dns/promises'
import { pingMinecraft } from './Watchdog'

export async function pingPublic(address: string, timeoutMs = 6000): Promise<{ ok: boolean; ms?: number; error?: string }> {
  const m = /^(.+?)(?::(\d{1,5}))?$/.exec(address.trim())
  if (!m) return { ok: false }
  if (m[2]) return pingMinecraft(m[1], Number(m[2]), timeoutMs)
  const [srv] = await resolveSrv(`_minecraft._tcp.${m[1]}`).catch(() => [])
  return pingMinecraft(srv?.name ?? m[1], srv?.port ?? 25565, timeoutMs)
}
