// What the signed-in user may do, for hiding buttons. Only cosmetic: the Headless checks every call itself.
import { can, type Permission } from '@shared/access'
import { useApp } from './store'

export function useCan(perm: Permission, serverId?: string): boolean {
  const me = useApp((s) => s.me)
  if (!me || !me.multiUser) return true
  return can(me, perm, serverId)
}

/** Several people share this panel (24/7 mode with accounts). */
export function useMultiUser(): boolean {
  return useApp((s) => !!s.me?.multiUser)
}
