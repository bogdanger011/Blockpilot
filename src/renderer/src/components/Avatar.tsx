import { useState } from 'react'
import { clsx } from 'clsx'

const COLORS = ['#3b82f6', '#22c55e', '#eab308', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316', '#ec4899']

/** Player head from mc-heads.net (works with names and UUIDs); falls back to a colored initial offline. */
export function Avatar({ name, uuid, size = 24, className }: { name: string; uuid?: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false)
  const id = uuid && !uuid.startsWith('00000000-0000-0000') ? uuid.replace(/-/g, '') : name.replace(/^[.*]/, '')
  if (failed) {
    const color = COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length]
    return (
      <span
        className={clsx('inline-flex shrink-0 items-center justify-center rounded-[4px] font-bold text-white', className)}
        style={{ width: size, height: size, background: color, fontSize: size * 0.5 }}
      >
        {name.replace(/^[.*]/, '')[0]?.toUpperCase() ?? '?'}
      </span>
    )
  }
  return (
    <img
      src={`https://mc-heads.net/avatar/${encodeURIComponent(id)}/${Math.max(16, size * 2)}`}
      width={size}
      height={size}
      onError={() => setFailed(true)}
      className={clsx('pixelated shrink-0 rounded-[4px] bg-elevated', className)}
      alt=""
      loading="lazy"
    />
  )
}
