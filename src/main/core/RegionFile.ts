// Minecraft Anvil region files (r.<x>.<z>.mca): 32×32 chunks, an 8 KiB header (sector offsets, then
// timestamps), chunk payloads in 4 KiB sectors. We never decode chunk NBT: a chunk is copied as its raw
// payload (4-byte length, compression byte, data). A compression byte with 0x80 set means the data lives
// in an external c.<x>.<z>.mcc file next to the region (chunks over 1 MiB).
import { t } from '@shared/i18n'

const SECTOR = 4096
export const CHUNKS_PER_REGION = 1024

export interface Region {
  /** Raw payload per chunk index (x & 31) + (z & 31) * 32; null = not generated. */
  chunks: (Buffer | null)[]
  timestamps: Uint32Array
}

export const emptyRegion = (): Region => ({ chunks: new Array<Buffer | null>(CHUNKS_PER_REGION).fill(null), timestamps: new Uint32Array(CHUNKS_PER_REGION) })

export const chunkIndex = (cx: number, cz: number) => (cx & 31) + (cz & 31) * 32

export function readRegion(buf: Buffer): Region {
  const r = emptyRegion()
  if (buf.length === 0) return r
  if (buf.length < 2 * SECTOR) throw new Error(t("Файл региона повреждён: нет заголовка"))
  for (let i = 0; i < CHUNKS_PER_REGION; i++) {
    const off = (buf[i * 4] << 16) | (buf[i * 4 + 1] << 8) | buf[i * 4 + 2]
    const count = buf[i * 4 + 3]
    r.timestamps[i] = buf.readUInt32BE(SECTOR + i * 4)
    if (off < 2 || count === 0) continue
    const start = off * SECTOR
    if (start + 5 > buf.length) continue // points past the end: treated as missing, as the game does
    const len = buf.readUInt32BE(start)
    if (len < 1 || start + 4 + len > buf.length) continue
    r.chunks[i] = Buffer.from(buf.subarray(start, start + 4 + len))
  }
  return r
}

export function writeRegion(r: Region): Buffer {
  const header = Buffer.alloc(2 * SECTOR)
  const parts: Buffer[] = [header]
  let sector = 2
  for (let i = 0; i < CHUNKS_PER_REGION; i++) {
    const raw = r.chunks[i]
    header.writeUInt32BE(r.timestamps[i] >>> 0, SECTOR + i * 4)
    if (!raw) continue
    const sectors = Math.ceil(raw.length / SECTOR)
    if (sectors > 255) throw new Error(t("Чанк слишком большой для файла региона"))
    header[i * 4] = (sector >> 16) & 0xff
    header[i * 4 + 1] = (sector >> 8) & 0xff
    header[i * 4 + 2] = sector & 0xff
    header[i * 4 + 3] = sectors
    const padded = Buffer.alloc(sectors * SECTOR)
    raw.copy(padded)
    parts.push(padded)
    sector += sectors
  }
  return Buffer.concat(parts)
}

/** The chunk keeps its data in an external .mcc file. */
export const isExternal = (raw: Buffer | null) => !!raw && raw.length >= 5 && (raw[4] & 0x80) !== 0

export const regionCount = (r: Region) => r.chunks.reduce((n, c) => n + (c ? 1 : 0), 0)
