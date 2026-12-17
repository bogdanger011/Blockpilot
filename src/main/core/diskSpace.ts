// Free disk space checks before operations that write a lot (backups, restores, clones, downloads):
// running out of space in the middle can leave a half-written world or archive.
import { statfs } from 'node:fs/promises'
import { t } from '@shared/i18n'

/** Bytes kept free on top of what an operation needs, so the OS and the server itself are not starved. */
export const SPACE_MARGIN = 512 * 1024 * 1024

export const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)

/** Free bytes for an unprivileged process on the volume holding `path`; null when the OS cannot tell. */
export async function freeBytes(path: string): Promise<number | null> {
  try {
    const s = await statfs(path)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

export class NotEnoughSpaceError extends Error {
  constructor(
    message: string,
    readonly needed: number,
    readonly free: number
  ) {
    super(message)
  }
}

/** Throws a readable error when `path`'s volume cannot take `needed` bytes plus the margin. Unknown free space passes. */
export async function ensureSpace(path: string, needed: number, what: string, free?: number | null): Promise<void> {
  const f = free === undefined ? await freeBytes(path) : free
  if (f === null) return
  if (f < needed + SPACE_MARGIN)
    throw new NotEnoughSpaceError(t("Не хватает места на диске для операции «{0}»: нужно около {1} ГБ, свободно {2} ГБ. Освободите место и повторите.", what, gb(needed + SPACE_MARGIN), gb(f)), needed, f)
}
