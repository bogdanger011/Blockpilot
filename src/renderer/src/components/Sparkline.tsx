// Single-series sparkline with crosshair + tooltip on hover (no chart library).
import { useMemo, useRef, useState } from 'react'
import { dateLocale } from '@shared/i18n'

export function Sparkline({
  values,
  max,
  min = 0,
  color,
  height = 44,
  format,
  times
}: {
  values: (number | null)[]
  max: number
  min?: number
  color: string
  height?: number
  format: (v: number) => string
  times?: number[]
}) {
  const ref = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const W = 200
  const H = height
  const n = values.length
  const pts = useMemo(() => {
    const span = Math.max(1e-6, max - min)
    return values.map((v, i) => {
      if (v === null || !Number.isFinite(v)) return null
      const x = n <= 1 ? W : (i / (n - 1)) * W
      const y = H - 3 - ((Math.min(max, Math.max(min, v)) - min) / span) * (H - 8)
      return [x, y] as const
    })
  }, [values, max, min, n, H])

  const segments: string[] = []
  let cur = ''
  for (const p of pts) {
    if (!p) {
      if (cur) segments.push(cur)
      cur = ''
      continue
    }
    cur += `${cur ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`
  }
  if (cur) segments.push(cur)
  const areas = segments.map((d) => {
    const first = /M([\d.]+)/.exec(d)?.[1]
    const last = /([\d.]+),[\d.]+$/.exec(d)?.[1]
    return `${d}L${last},${H}L${first},${H}Z`
  })
  const gid = useMemo(() => `g${Math.random().toString(36).slice(2)}`, [])

  const onMove = (e: React.MouseEvent) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect || n === 0) return
    const i = Math.round(((e.clientX - rect.left) / rect.width) * (n - 1))
    setHover(Math.max(0, Math.min(n - 1, i)))
  }
  const hp = hover !== null ? pts[hover] : null
  const hv = hover !== null ? values[hover] : null

  return (
    <div className="relative">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block h-full w-full"
        style={{ height: H }}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {areas.map((d, i) => (
          <path key={`a${i}`} d={d} fill={`url(#${gid})`} />
        ))}
        {segments.map((d, i) => (
          <path key={`l${i}`} d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {hp && <line x1={hp[0]} x2={hp[0]} y1={0} y2={H} stroke="rgba(255,255,255,0.25)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      </svg>
      {hp && hv !== null && (
        <div
          className="pointer-events-none absolute -top-7 z-10 -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-[#0f1115] px-1.5 py-0.5 text-[11px] text-ink shadow-lg"
          style={{ left: `${(hp[0] / W) * 100}%` }}
        >
          {format(hv)}
          {times?.[hover!] && <span className="ml-1 text-ink-3">{new Date(times[hover!]).toLocaleTimeString(dateLocale())}</span>}
        </div>
      )}
      {hp && <span className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel" style={{ left: `${(hp[0] / W) * 100}%`, top: hp[1], background: color }} />}
    </div>
  )
}
