// The `access` API namespace of the 24/7 panel: who am I, users, invitations, sessions, the journal.
// The caller comes from the request context the web server sets (the session cookie), never from arguments.
import { AsyncLocalStorage } from 'node:async_hooks'
import { effectivePermissions } from '@shared/access'
import type { ApiImpl } from '@shared/api'
import type { AuditLog } from './audit'
import type { Auth, StoredUser } from './auth'
import { Forbidden } from './policy'
import { t } from '@shared/i18n'

export interface CallContext {
  userId: string
  sessionId: string
  ip?: string
}

/** Who is making the current API call (set by the web server around each call). */
export const callContext = new AsyncLocalStorage<CallContext>()

export function accessApi(auth: Auth, audit: AuditLog): ApiImpl['access'] {
  const caller = (): { u: StoredUser; c: CallContext } => {
    const c = callContext.getStore()
    const u = c && auth.user(c.userId)
    if (!c || !u || u.status !== 'active') throw new Forbidden(t("Нужно войти"))
    return { u, c }
  }
  return {
    me: () => {
      const { u } = caller()
      return {
        multiUser: true,
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        role: u.role,
        servers: u.servers,
        extra: u.extra ?? [],
        revoked: u.revoked ?? [],
        permissions: [...effectivePermissions(u)]
      }
    },
    users: () => auth.users(),
    updateUser: (id, patch) => auth.updateUser(caller().u, id, patch),
    removeUser: (id) => auth.removeUser(caller().u, id),
    invite: (input) => auth.createInvite(caller().u, input),
    invites: () => auth.invites(),
    revokeInvite: (id) => {
      if (caller().u.role !== 'owner') throw new Forbidden(t("Отзывать приглашения может только владелец"))
      return auth.revokeInvite(id)
    },
    sessions: () => {
      const { u, c } = caller()
      const all = auth.sessions(c.sessionId)
      return u.role === 'owner' ? all : all.filter((s) => s.userId === u.id)
    },
    endSession: (id) => auth.killSession(caller().u, id),
    endUserSessions: (userId) => auth.killUserSessions(caller().u, userId),
    audit: (limit, userId, serverId) => audit.list(limit ?? 200, { userId, serverId }),
    changePassword: (oldPassword, newPassword) => {
      const { u, c } = caller()
      auth.changePassword(u, oldPassword, newPassword, c.sessionId)
    },
    twoFactorStatus: () => auth.twoFactorStatus(caller().u),
    twoFactorBegin: () => auth.twoFactorBegin(caller().u),
    twoFactorEnable: (code) => auth.twoFactorEnable(caller().u, code),
    twoFactorDisable: (password, code) => auth.twoFactorDisable(caller().u, password, code),
    twoFactorReset: (userId) => auth.twoFactorReset(caller().u, userId)
  }
}
