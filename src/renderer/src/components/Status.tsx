import { clsx } from 'clsx'
import type { ServerStatus } from '@shared/types'
import { t } from '@shared/i18n'

export const STATUS_META: Record<ServerStatus, { label: string; dot: string; text: string }> = {
  online: { label: t("Онлайн"), dot: 'bg-brand shadow-[0_0_0_3px_rgb(34_197_94/0.18)]', text: 'text-[#4ade80]' },
  offline: { label: t("Офлайн"), dot: 'bg-[#5b616c]', text: 'text-ink-3' },
  starting: { label: t("Запуск…"), dot: 'bg-warn animate-pulse', text: 'text-[#facc15]' },
  stopping: { label: t("Остановка…"), dot: 'bg-orange-400 animate-pulse', text: 'text-orange-300' },
  crashed: { label: t("Сбой"), dot: 'bg-danger', text: 'text-[#f87171]' }
}

export function StatusDot({ status, sleeping, className }: { status: ServerStatus; sleeping?: boolean; className?: string }) {
  return <span className={clsx('inline-block size-2 shrink-0 rounded-full', statusMeta(status, sleeping).dot, className)} />
}

/** Status label/colours with the "sleeping" variant of offline. */
export function statusMeta(status: ServerStatus, sleeping?: boolean) {
  if (sleeping && status === 'offline') return { label: t("💤 Спит"), dot: 'bg-sky-400', text: 'text-sky-300' }
  return STATUS_META[status]
}
