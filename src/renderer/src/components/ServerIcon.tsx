// Pixel-art block icons drawn in SVG (presets) or the server's own server-icon.png.
import type { ReactElement } from 'react'
import { clsx } from 'clsx'
import type { ServerIconPreset } from '@shared/types'

const PALETTES: Record<ServerIconPreset, { top: string[]; body: string[]; spots?: string[] }> = {
  grass: { top: ['#5fa83a', '#6dbb44', '#4f9530'], body: ['#8b5a3c', '#7a4e33', '#9a6847', '#6d452d'] },
  stone: { top: ['#8a8d91', '#7d8084', '#96999d'], body: ['#7d8084', '#6f7276', '#8a8d91', '#666a6e'] },
  nether: { top: ['#8e2d2d', '#a33636', '#7a2424'], body: ['#7a2424', '#8e2d2d', '#6a1f1f', '#9b3333'] },
  end: { top: ['#e7e4ae', '#dcd99c', '#f0edbd'], body: ['#d8d59a', '#cfcb8c', '#e4e1a8', '#c6c283'] },
  sand: { top: ['#e3d398', '#d9c88a', '#ecdea6'], body: ['#d9c88a', '#cfbd7d', '#e3d398', '#c8b674'] },
  diamond: { top: ['#7d8084', '#8a8d91', '#6f7276'], body: ['#7d8084', '#6f7276', '#8a8d91', '#666a6e'], spots: ['#5de3e0', '#3fc6c4'] }
}

function rand(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
}

export function BlockIcon({ preset, size = 32, className }: { preset: ServerIconPreset; size?: number; className?: string }) {
  const p = PALETTES[preset] ?? PALETTES.grass
  const r = rand(preset.length * 977 + 13)
  const cells: ReactElement[] = []
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const isTop = y < 2 || (y === 2 && r() > 0.55)
      const pal = isTop ? p.top : p.body
      let fill = pal[Math.floor(r() * pal.length)]
      if (p.spots && y > 1 && r() > 0.82) fill = p.spots[Math.floor(r() * p.spots.length)]
      cells.push(<rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill={fill} />)
    }
  }
  return (
    <svg viewBox="0 0 8 8" width={size} height={size} className={clsx('pixelated rounded-[5px]', className)} shapeRendering="crispEdges" aria-hidden>
      {cells}
      <rect x={0} y={0} width={8} height={8} fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth={0.3} />
    </svg>
  )
}

export function ServerIcon({ preset, dataUrl, size = 32, className }: { preset: ServerIconPreset; dataUrl?: string; size?: number; className?: string }) {
  if (dataUrl) return <img src={dataUrl} width={size} height={size} className={clsx('pixelated rounded-[5px]', className)} alt="" />
  return <BlockIcon preset={preset} size={size} className={className} />
}

export const ICON_PRESETS: ServerIconPreset[] = ['grass', 'stone', 'diamond', 'sand', 'nether', 'end']
