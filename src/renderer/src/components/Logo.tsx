// BlockPilot brand mark: an isometric cube with a navigation arrow on its top face (original artwork).
import { useId } from 'react'

export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-label="BlockPilot" role="img">
      <defs>
        <linearGradient id={`${id}t`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6ee7a0" />
          <stop offset="1" stopColor="#34d07a" />
        </linearGradient>
        <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#22c55e" />
          <stop offset="1" stopColor="#16a34a" />
        </linearGradient>
        <linearGradient id={`${id}r`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#15803d" />
          <stop offset="1" stopColor="#0f5f2e" />
        </linearGradient>
      </defs>
      <path d="M32 6 L54 18.5 L32 31 L10 18.5 Z" fill={`url(#${id}t)`} />
      <path d="M10 18.5 L32 31 L32 58 L10 45.5 Z" fill={`url(#${id}l)`} />
      <path d="M32 31 L54 18.5 L54 45.5 L32 58 Z" fill={`url(#${id}r)`} />
      <path d="M32 10.5 L40.5 21.2 L32 18.4 L23.5 21.2 Z" fill="#ffffff" />
      <path d="M32 31 L32 58" stroke="rgba(255,255,255,0.18)" strokeWidth="0.8" />
    </svg>
  )
}
