// Settings → «Пользователи и доступ» (24/7 panel): users, one-time invitations, sessions, the action journal;
// for everyone: their own account (password, sessions). The Headless enforces every right on its side.
import { useEffect, useState, type ReactNode } from 'react'
import { ClipboardCopy, KeyRound, LogOut, Plus, ShieldCheck, Trash2, UserCog, Users } from 'lucide-react'
import {
  ROLE_PERMISSIONS,
  OWNER_ONLY,
  PERMISSIONS,
  type AccessUser,
  type AuditEntry,
  type InviteInfo,
  type InviteInput,
  type Permission,
  type Role,
  type SessionInfo
} from '@shared/access'
import { api, errorMessage } from '../api'
import { useApp } from '../store'
import { copyText } from '../lib/storage'
import { formatDateTime, timeAgo } from '../lib/format'
import { Badge, Button, Field, Input, Modal, Segmented, Select } from '../components/ui'
import { t } from '@shared/i18n'
import { AppearanceSection } from './AppearanceSection'
import qrcode from 'qrcode-generator'

export const ROLE_LABEL: Record<Role, () => string> = {
  owner: () => t("Владелец"),
  admin: () => t("Администратор"),
  operator: () => t("Оператор"),
  viewer: () => t("Наблюдатель")
}
const ROLE_HINT: Record<Role, () => string> = {
  owner: () => t("Всё, включая пользователей, приглашения и настройки"),
  admin: () => t("Серверы, моды и плагины, игроки, бэкапы, логи, файлы. Без пользователей и глобальной безопасности"),
  operator: () => t("Запуск и остановка, игроки, логи, безопасные команды консоли"),
  viewer: () => t("Только смотреть: состояние, игроки, статистика")
}
const ROLE_TONE: Record<Role, 'green' | 'blue' | 'yellow' | 'gray'> = { owner: 'green', admin: 'blue', operator: 'yellow', viewer: 'gray' }

export const PERM_LABEL: Record<Permission, () => string> = {
  'server.view': () => t("Видеть сервер"),
  'server.control': () => t("Запуск и остановка"),
  'server.configure': () => t("Настройки сервера"),
  'server.delete': () => t("Удаление сервера"),
  'console.view': () => t("Консоль и логи"),
  'console.basic': () => t("Безопасные команды (list, say, tps…)"),
  'console.command': () => t("Любые команды консоли"),
  'players.view': () => t("Видеть игроков"),
  'players.manage': () => t("Кик, бан, OP, white-list"),
  'mods.view': () => t("Видеть моды и плагины"),
  'mods.manage': () => t("Ставить и удалять моды"),
  'files.view': () => t("Читать и скачивать файлы"),
  'files.manage': () => t("Менять файлы"),
  'backups.view': () => t("Видеть бэкапы"),
  'backups.manage': () => t("Делать, скачивать, удалять бэкапы"),
  'backups.restore': () => t("Восстанавливать бэкапы"),
  'updates.manage': () => t("Обновления ядра и модов"),
  'world.manage': () => t("Загрузка и выгрузка мира"),
  'network.manage': () => t("Порты, брандмауэр, Bedrock"),
  'server.create': () => t("Создавать и копировать серверы"),
  'audit.view': () => t("Журнал действий"),
  'app.settings': () => t("Настройки BlockPilot"),
  'integrations': () => t("Telegram, облако, VPS"),
  'host.files': () => t("Любые папки и Java на машине"),
  'users.manage': () => t("Пользователи и приглашения")
}

type Tab = 'users' | 'invites' | 'sessions' | 'audit' | 'me'

export function UsersDialog() {
  const close = () => useApp.getState().openDialog(null)
  const me = useApp((s) => s.me)
  const owner = me?.role === 'owner'
  const [tab, setTab] = useState<Tab>(owner ? 'users' : 'me')
  return (
    <Modal open onClose={close} width={760} icon={<Users className="size-4" />} title={owner ? t("Пользователи и доступ") : t("Моя учётная запись")} subtitle={me ? `${me.displayName} · ${ROLE_LABEL[me.role]()}` : undefined}>
      <div className="space-y-3 text-[12.5px]">
        {owner && (
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: 'users', label: t("Пользователи") },
              { value: 'invites', label: t("Приглашения") },
              { value: 'sessions', label: t("Сессии") },
              { value: 'audit', label: t("Журнал") },
              { value: 'me', label: t("Мой пароль") }
            ]}
          />
        )}
        {tab === 'users' && <UsersTab />}
        {tab === 'invites' && <InvitesTab />}
        {tab === 'sessions' && <SessionsTab />}
        {tab === 'audit' && <AuditTab />}
        {tab === 'me' && <MeTab />}
      </div>
    </Modal>
  )
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []): [T | null, () => void] {
  const [v, setV] = useState<T | null>(null)
  const [n, setN] = useState(0)
  const toast = useApp((s) => s.toast)
  useEffect(() => {
    load().then(setV, (e) => toast('error', t("Не удалось загрузить"), errorMessage(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, ...deps])
  return [v, () => setN((x) => x + 1)]
}

async function act(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
  try {
    await fn()
    if (ok) useApp.getState().toast('success', ok)
    return true
  } catch (e) {
    useApp.getState().toast('error', t("Не получилось"), errorMessage(e))
    return false
  }
}

function Box({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-line-soft bg-card p-3">{children}</div>
}

// ------------------------------------------------------------------ grants editor (users and invitations)

interface Grants {
  role: Role
  servers: '*' | string[]
  extra: Permission[]
  revoked: Permission[]
}

function GrantsEditor({ value, onChange, allowOwner }: { value: Grants; onChange: (g: Grants) => void; allowOwner: boolean }) {
  const servers = useApp((s) => s.servers)
  const [advanced, setAdvanced] = useState(value.extra.length > 0 || value.revoked.length > 0)
  const base = new Set(ROLE_PERMISSIONS[value.role])
  const roles: Role[] = allowOwner ? ['owner', 'admin', 'operator', 'viewer'] : ['admin', 'operator', 'viewer']
  const has = (p: Permission) => (base.has(p) && !value.revoked.includes(p)) || value.extra.includes(p)
  const toggle = (p: Permission) => {
    const on = has(p)
    if (base.has(p)) onChange({ ...value, revoked: on ? [...value.revoked, p] : value.revoked.filter((x) => x !== p) })
    else onChange({ ...value, extra: on ? value.extra.filter((x) => x !== p) : [...value.extra, p] })
  }
  return (
    <div className="space-y-2.5">
      <Field label={t("Роль")} hint={ROLE_HINT[value.role]()}>
        <Select value={value.role} onChange={(e) => onChange({ ...value, role: e.target.value as Role, extra: [], revoked: [] })}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]()}
            </option>
          ))}
        </Select>
      </Field>
      {value.role !== 'owner' && (
        <Field label={t("Серверы")}>
          <div className="space-y-1">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={value.servers === '*'} onChange={(e) => onChange({ ...value, servers: e.target.checked ? '*' : [] })} />
              {t("Все серверы, включая новые")}
            </label>
            {value.servers !== '*' &&
              servers.map((s) => {
                const list = value.servers as string[]
                return (
                  <label key={s.config.id} className="flex items-center gap-2 pl-4 text-ink-2">
                    <input
                      type="checkbox"
                      checked={list.includes(s.config.id)}
                      onChange={(e) => onChange({ ...value, servers: e.target.checked ? [...list, s.config.id] : list.filter((x) => x !== s.config.id) })}
                    />
                    {s.config.name}
                  </label>
                )
              })}
          </div>
        </Field>
      )}
      {value.role !== 'owner' && (
        <div>
          <button type="button" className="text-[12px] text-brand hover:underline" onClick={() => setAdvanced(!advanced)}>
            {advanced ? t("Скрыть отдельные разрешения") : t("Настроить отдельные разрешения")}
          </button>
          {advanced && (
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
              {PERMISSIONS.filter((p) => !OWNER_ONLY.includes(p)).map((p) => (
                <label key={p} className="flex items-center gap-2 text-[12px] text-ink-2">
                  <input type="checkbox" checked={has(p)} onChange={() => toggle(p)} />
                  {PERM_LABEL[p]()}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function serversText(servers: '*' | string[], names: Map<string, string>): string {
  if (servers === '*') return t("все серверы")
  if (!servers.length) return t("нет серверов")
  return servers.map((id) => names.get(id) ?? id).join(', ')
}

// ------------------------------------------------------------------ users

function UsersTab() {
  const me = useApp((s) => s.me)
  const servers = useApp((s) => s.servers)
  const names = new Map(servers.map((s) => [s.config.id, s.config.name]))
  const confirm = useApp((s) => s.confirm)
  const [users, reload] = useLoad(() => api.access.users())
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Grants | null>(null)
  if (!users) return null
  return (
    <div className="space-y-2">
      {users.map((u: AccessUser) => (
        <Box key={u.id}>
          <div className="flex flex-wrap items-center gap-2">
            <UserCog className="size-4 text-ink-3" />
            <span className="font-semibold">{u.displayName}</span>
            <span className="text-ink-3">@{u.username}</span>
            <Badge tone={ROLE_TONE[u.role]}>{ROLE_LABEL[u.role]()}</Badge>
            {u.status === 'disabled' && <Badge tone="red">{t("отключён")}</Badge>}
            {u.id === me?.id && <Badge tone="gray">{t("это вы")}</Badge>}
            <span className="ml-auto text-[11.5px] text-ink-3">
              {u.lastActiveAt ? t("был(а) {0}", timeAgo(u.lastActiveAt)) : t("ещё не входил(а)")} · {t("сессий: {0}", u.sessions)}
            </span>
          </div>
          <div className="mt-1 text-[11.5px] text-ink-3">
            {u.role === 'owner' ? t("все серверы") : serversText(u.servers, names)}
            {u.extra.length > 0 && ` · + ${u.extra.map((p) => PERM_LABEL[p]()).join(', ')}`}
            {u.revoked.length > 0 && ` · − ${u.revoked.map((p) => PERM_LABEL[p]()).join(', ')}`}
          </div>
          {editing === u.id && draft ? (
            <div className="mt-3 space-y-3 border-t border-line-soft pt-3">
              <GrantsEditor value={draft} onChange={setDraft} allowOwner />
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={async () => {
                    if (await act(() => api.access.updateUser(u.id, draft), t("Права изменены"))) {
                      setEditing(null)
                      reload()
                    }
                  }}
                >
                  {t("Сохранить")}
                </Button>
                <Button size="sm" onClick={() => setEditing(null)}>
                  {t("Отмена")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                size="sm"
                icon={<ShieldCheck className="size-3.5" />}
                onClick={() => {
                  setDraft({ role: u.role, servers: u.servers, extra: u.extra, revoked: u.revoked })
                  setEditing(u.id)
                }}
              >
                {t("Права")}
              </Button>
              <Button
                size="sm"
                onClick={async () => {
                  if (await act(() => api.access.updateUser(u.id, { status: u.status === 'active' ? 'disabled' : 'active' }), u.status === 'active' ? t("Пользователь отключён") : t("Пользователь включён"))) reload()
                }}
              >
                {u.status === 'active' ? t("Отключить") : t("Включить")}
              </Button>
              {u.twoFactor && u.id !== me?.id && me?.role === 'owner' && (
                <Button
                  size="sm"
                  icon={<KeyRound className="size-3.5" />}
                  onClick={async () => {
                    const r = await confirm({ title: t("Сбросить двухфакторный вход для {0}?", u.username), message: t("Нужно, если человек потерял телефон. Он выйдет из всех браузеров и войдёт только по паролю, а потом сможет включить 2FA заново."), confirmLabel: t("Сбросить") })
                    if (r.ok && (await act(() => api.access.twoFactorReset(u.id), t("Двухфакторный вход сброшен")))) reload()
                  }}
                >
                  {t("Сбросить 2FA")}
                </Button>
              )}
              {u.sessions > 0 && u.id !== me?.id && (
                <Button size="sm" icon={<LogOut className="size-3.5" />} onClick={async () => (await act(() => api.access.endUserSessions(u.id), t("Сессии завершены"))) && reload()}>
                  {t("Завершить сессии")}
                </Button>
              )}
              {u.id !== me?.id && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="size-3.5" />}
                  onClick={async () => {
                    const r = await confirm({ title: t("Удалить пользователя {0}?", u.username), message: t("Учётная запись и все её сессии удаляются сразу. Журнал действий остаётся."), confirmLabel: t("Удалить"), danger: true })
                    if (r.ok && (await act(() => api.access.removeUser(u.id), t("Пользователь удалён")))) reload()
                  }}
                >
                  {t("Удалить")}
                </Button>
              )}
            </div>
          )}
        </Box>
      ))}
      <p className="text-[11.5px] text-ink-3">{t("Новых пользователей добавляют через приглашения: открытой регистрации нет.")}</p>
    </div>
  )
}

// ------------------------------------------------------------------ invitations

const STATE_LABEL: Record<InviteInfo['state'], () => string> = {
  active: () => t("действует"),
  used: () => t("использовано"),
  expired: () => t("истекло"),
  revoked: () => t("отозвано")
}

function InvitesTab() {
  const servers = useApp((s) => s.servers)
  const names = new Map(servers.map((s) => [s.config.id, s.config.name]))
  const [invites, reload] = useLoad(() => api.access.invites())
  const [g, setG] = useState<Grants>({ role: 'operator', servers: [], extra: [], revoked: [] })
  const [hours, setHours] = useState(24)
  const [note, setNote] = useState('')
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const link = typeof location !== 'undefined' ? `${location.origin}/login#invite` : ''
  const message = code ? t("Приглашение в BlockPilot: откройте {0} и введите код {1}. Код одноразовый.", link, code) : ''
  return (
    <div className="space-y-3">
      <Box>
        <div className="mb-2 flex items-center gap-2 font-semibold">
          <Plus className="size-4 text-ink-3" />
          {t("Новое приглашение")}
        </div>
        <div className="space-y-2.5">
          <GrantsEditor value={g} onChange={setG} allowOwner={false} />
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("Действует")}>
              <Select value={String(hours)} onChange={(e) => setHours(Number(e.target.value))}>
                <option value="1">{t("1 час")}</option>
                <option value="24">{t("1 день")}</option>
                <option value="168">{t("7 дней")}</option>
                <option value="720">{t("30 дней")}</option>
              </Select>
            </Field>
            <Field label={t("Заметка (кому)")}>
              <Input value={note} maxLength={80} onChange={(e) => setNote(e.target.value)} placeholder={t("например, Петя")} />
            </Field>
          </div>
          <Button
            variant="primary"
            loading={busy}
            disabled={g.servers !== '*' && !g.servers.length}
            onClick={async () => {
              setBusy(true)
              try {
                const input: InviteInput = { role: g.role as InviteInput['role'], servers: g.servers, extra: g.extra, revoked: g.revoked, expiresHours: hours, note: note || undefined }
                const r = await api.access.invite(input)
                setCode(r.code)
                reload()
              } catch (e) {
                useApp.getState().toast('error', t("Не получилось"), errorMessage(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {t("Создать код")}
          </Button>
          {code && (
            <div className="rounded-lg border border-brand/40 bg-brand/5 p-2.5">
              <div className="text-[11.5px] text-ink-3">{t("Код показывается один раз. Отправьте его другу в Telegram или другом мессенджере:")}</div>
              <div className="mt-1 select-all font-mono text-[15px] font-semibold tracking-wide">{code}</div>
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} onClick={() => void copyText(code)}>
                  {t("Копировать код")}
                </Button>
                <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} onClick={() => void copyText(message)}>
                  {t("Копировать сообщение")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Box>
      {invites?.map((i) => (
        <Box key={i.id}>
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound className="size-4 text-ink-3" />
            <Badge tone={ROLE_TONE[i.role]}>{ROLE_LABEL[i.role]()}</Badge>
            <Badge tone={i.state === 'active' ? 'green' : 'gray'}>{STATE_LABEL[i.state]()}</Badge>
            {i.note && <span>{i.note}</span>}
            <span className="ml-auto text-[11.5px] text-ink-3">
              {i.state === 'used' ? t("использовал(а) {0}, {1}", i.usedBy ?? '?', formatDateTime(i.usedAt ?? 0)) : t("до {0}", formatDateTime(i.expiresAt))}
            </span>
            {i.state === 'active' && (
              <Button size="sm" variant="danger" onClick={async () => (await act(() => api.access.revokeInvite(i.id), t("Приглашение отозвано"))) && reload()}>
                {t("Отозвать")}
              </Button>
            )}
          </div>
          <div className="mt-1 text-[11.5px] text-ink-3">{serversText(i.servers, names)}</div>
        </Box>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ sessions

function SessionList({ sessions, reload, showUser }: { sessions: SessionInfo[]; reload: () => void; showUser: boolean }) {
  return (
    <div className="space-y-1.5">
      {sessions.map((s) => (
        <div key={s.id} className="flex items-center gap-2 rounded-lg border border-line-soft bg-card px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="truncate">
              {showUser && <b>{s.username} · </b>}
              {s.ip} {s.current && <Badge tone="green">{t("этот браузер")}</Badge>}
            </div>
            <div className="truncate text-[11px] text-ink-3">
              {s.agent || '—'} · {t("вход {0}", formatDateTime(s.created))} · {t("активность {0}", timeAgo(s.lastSeen))}
            </div>
          </div>
          {!s.current && (
            <Button size="sm" icon={<LogOut className="size-3.5" />} onClick={async () => (await act(() => api.access.endSession(s.id), t("Сессия завершена"))) && reload()}>
              {t("Завершить")}
            </Button>
          )}
        </div>
      ))}
    </div>
  )
}

function SessionsTab() {
  const [sessions, reload] = useLoad(() => api.access.sessions())
  return sessions ? <SessionList sessions={sessions} reload={reload} showUser /> : null
}

// ------------------------------------------------------------------ journal

function AuditTab() {
  const servers = useApp((s) => s.servers)
  const names = new Map(servers.map((s) => [s.config.id, s.config.name]))
  const [entries] = useLoad(() => api.access.audit(300))
  if (!entries) return null
  return (
    <div className="max-h-[60vh] overflow-y-auto rounded-xl border border-line-soft">
      <table className="w-full text-[11.5px]">
        <tbody>
          {entries.map((e: AuditEntry, i) => (
            <tr key={i} className="border-b border-line-soft last:border-0">
              <td className="whitespace-nowrap px-2 py-1 text-ink-3">{formatDateTime(e.at)}</td>
              <td className="px-2 py-1">{e.username ?? '—'}</td>
              <td className="px-2 py-1 font-mono">{e.action}</td>
              <td className="px-2 py-1 text-ink-2">{e.serverId ? (names.get(e.serverId) ?? e.serverId) : ''}</td>
              <td className={e.ok ? 'px-2 py-1 text-brand' : 'px-2 py-1 text-danger-ink'}>{e.ok ? t("успех") : (e.error ?? t("ошибка"))}</td>
              <td className="px-2 py-1 text-ink-3">{e.ip}</td>
            </tr>
          ))}
          {!entries.length && (
            <tr>
              <td className="p-3 text-ink-3">{t("Пока пусто")}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

// ------------------------------------------------------------------ my account

function MeTab() {
  const me = useApp((s) => s.me)
  const servers = useApp((s) => s.servers)
  const names = new Map(servers.map((s) => [s.config.id, s.config.name]))
  const [sessions, reload] = useLoad(() => api.access.sessions())
  const [old, setOld] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  if (!me) return null
  return (
    <div className="space-y-3">
      <Box>
        <div className="font-semibold">
          {me.displayName} <span className="font-normal text-ink-3">@{me.username}</span>
        </div>
        <div className="mt-1 text-[11.5px] text-ink-3">
          {ROLE_LABEL[me.role]()} · {me.role === 'owner' ? t("все серверы") : serversText(me.servers, names)}
        </div>
      </Box>
      <Box>
        <div className="mb-2 font-semibold">{t("Сменить пароль")}</div>
        <div className="grid grid-cols-3 gap-2">
          <Input type="password" autoComplete="current-password" placeholder={t("Текущий")} value={old} onChange={(e) => setOld(e.target.value)} />
          <Input type="password" autoComplete="new-password" placeholder={t("Новый (10+ символов)")} value={pw} onChange={(e) => setPw(e.target.value)} />
          <Input type="password" autoComplete="new-password" placeholder={t("Ещё раз")} value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </div>
        <Button
          className="mt-2"
          size="sm"
          variant="primary"
          disabled={!old || pw.length < 10 || pw !== pw2}
          onClick={async () => {
            if (await act(() => api.access.changePassword(old, pw), t("Пароль изменён. Другие браузеры вышли из учётной записи."))) {
              setOld('')
              setPw('')
              setPw2('')
              reload()
            }
          }}
        >
          {t("Сменить пароль")}
        </Button>
      </Box>
      <TwoFactorBox />
      {sessions && <SessionList sessions={sessions} reload={reload} showUser={false} />}
      <AppearanceSection />
    </div>
  )
}

// ------------------------------------------------------------------ two-factor sign-in

/** The otpauth:// link as an SVG QR code, drawn from the matrix (no HTML injected). */
function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 2} ${y + 2}h1v1h-1z`
  return (
    <svg viewBox={`0 0 ${n + 4} ${n + 4}`} className="size-40 shrink-0 rounded-lg bg-white" shapeRendering="crispEdges" role="img" aria-label={t("QR-код для приложения-аутентификатора")}>
      <path d={d} fill="#000" />
    </svg>
  )
}

function TwoFactorBox() {
  const [st, reload] = useLoad(() => api.access.twoFactorStatus())
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState<string[] | null>(null)
  const [off, setOff] = useState(false)
  const [pw, setPw] = useState('')
  if (!st) return null
  if (recovery)
    return (
      <Box>
        <div className="font-semibold">{t("Двухфакторный вход включён")}</div>
        <div className="mt-1 text-[11.5px] text-ink-3">{t("Сохраните резервные коды: каждым можно войти один раз, если телефона нет под рукой. Больше они не покажутся.")}</div>
        <div className="mt-2 grid grid-cols-2 gap-1 font-mono text-[12.5px]">
          {recovery.map((r) => (
            <span key={r} className="rounded bg-elevated px-2 py-1">{r}</span>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} onClick={() => void copyText(recovery.join('\n'))}>
            {t("Скопировать")}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setRecovery(null)}>
            {t("Я сохранил коды")}
          </Button>
        </div>
      </Box>
    )
  return (
    <Box>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{t("Двухфакторный вход")}</div>
          <div className="text-[11.5px] text-ink-3">
            {st.enabled ? t("Включён: при входе нужен код из приложения. Резервных кодов осталось: {0}", st.recoveryLeft) : t("Кроме пароля — код из приложения на телефоне (Google Authenticator, Aegis, 2FAS)")}
          </div>
        </div>
        {st.enabled ? <Badge tone="green">{t("ВКЛ")}</Badge> : <Badge>{t("ВЫКЛ")}</Badge>}
      </div>
      {!st.enabled && !setup && (
        <Button className="mt-2" size="sm" variant="primary" icon={<KeyRound className="size-3.5" />} onClick={async () => { try { setSetup(await api.access.twoFactorBegin()) } catch (e) { useApp.getState().toast('error', t("Не получилось"), errorMessage(e)) } }}>
          {t("Включить")}
        </Button>
      )}
      {!st.enabled && setup && (
        <div className="mt-3 flex gap-3">
          <QrCode text={setup.uri} />
          <div className="min-w-0 flex-1 space-y-2 text-[12px]">
            <div>{t("1. Отсканируйте QR-код приложением-аутентификатором.")}</div>
            <div className="text-ink-3">
              {t("Не сканируется? Введите ключ вручную:")} <span className="break-all font-mono text-ink">{setup.secret}</span>
            </div>
            <div>{t("2. Введите 6 цифр из приложения:")}</div>
            <div className="flex gap-2">
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={8} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} />
              <Button
                variant="primary"
                disabled={code.replace(/\s/g, '').length !== 6}
                onClick={async () => {
                  try {
                    const codes = await api.access.twoFactorEnable(code)
                    setRecovery(codes)
                    setSetup(null)
                    setCode('')
                    reload()
                  } catch (e) {
                    useApp.getState().toast('error', t("Не получилось"), errorMessage(e))
                  }
                }}
              >
                {t("Подтвердить")}
              </Button>
            </div>
          </div>
        </div>
      )}
      {st.enabled && !off && (
        <Button className="mt-2" size="sm" onClick={() => setOff(true)}>
          {t("Отключить")}
        </Button>
      )}
      {st.enabled && off && (
        <div className="mt-2 grid grid-cols-[1fr_1fr_auto] gap-2">
          <Input type="password" autoComplete="current-password" placeholder={t("Пароль")} value={pw} onChange={(e) => setPw(e.target.value)} />
          <Input autoComplete="one-time-code" placeholder={t("Код или резервный код")} value={code} onChange={(e) => setCode(e.target.value)} />
          <Button
            variant="danger"
            disabled={!pw || code.trim().length < 6}
            onClick={async () => {
              if (await act(() => api.access.twoFactorDisable(pw, code), t("Двухфакторный вход отключён"))) {
                setOff(false)
                setPw('')
                setCode('')
                reload()
              }
            }}
          >
            {t("Отключить")}
          </Button>
        </div>
      )}
    </Box>
  )
}

