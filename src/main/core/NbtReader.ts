// Read-only NBT parser (big-endian Java edition format, gzip/zlib/raw) for playerdata/*.dat.
import { gunzipSync, inflateSync } from 'node:zlib'
import { t } from '@shared/i18n'

export type NbtValue = number | string | bigint | NbtValue[] | NbtCompound | Int8Array | Int32Array | BigInt64Array
export interface NbtCompound {
  [key: string]: NbtValue
}

class Reader {
  private o = 0
  constructor(private b: Buffer) {}
  byte(): number {
    return this.b.readInt8(this.o++)
  }
  ubyte(): number {
    return this.b.readUInt8(this.o++)
  }
  short(): number {
    const v = this.b.readInt16BE(this.o)
    this.o += 2
    return v
  }
  ushort(): number {
    const v = this.b.readUInt16BE(this.o)
    this.o += 2
    return v
  }
  int(): number {
    const v = this.b.readInt32BE(this.o)
    this.o += 4
    return v
  }
  long(): bigint {
    const v = this.b.readBigInt64BE(this.o)
    this.o += 8
    return v
  }
  float(): number {
    const v = this.b.readFloatBE(this.o)
    this.o += 4
    return v
  }
  double(): number {
    const v = this.b.readDoubleBE(this.o)
    this.o += 8
    return v
  }
  string(): string {
    const len = this.ushort()
    const v = this.b.toString('utf8', this.o, this.o + len)
    this.o += len
    return v
  }
  payload(type: number, depth: number): NbtValue {
    if (depth > 512) throw new Error(t("NBT слишком глубокий"))
    switch (type) {
      case 1:
        return this.byte()
      case 2:
        return this.short()
      case 3:
        return this.int()
      case 4:
        return this.long()
      case 5:
        return this.float()
      case 6:
        return this.double()
      case 7: {
        const len = this.int()
        const arr = new Int8Array(this.b.buffer.slice(this.b.byteOffset + this.o, this.b.byteOffset + this.o + len))
        this.o += len
        return arr
      }
      case 8:
        return this.string()
      case 9: {
        const itemType = this.ubyte()
        const len = this.int()
        const list: NbtValue[] = []
        for (let i = 0; i < len; i++) list.push(this.payload(itemType, depth + 1))
        return list
      }
      case 10: {
        const obj: NbtCompound = {}
        for (;;) {
          const t = this.ubyte()
          if (t === 0) break
          const name = this.string()
          obj[name] = this.payload(t, depth + 1)
        }
        return obj
      }
      case 11: {
        const len = this.int()
        const arr = new Int32Array(len)
        for (let i = 0; i < len; i++) arr[i] = this.int()
        return arr
      }
      case 12: {
        const len = this.int()
        const arr = new BigInt64Array(len)
        for (let i = 0; i < len; i++) arr[i] = this.long()
        return arr
      }
      default:
        throw new Error(t("Неизвестный тип NBT: {0}", type))
    }
  }
}

export function decompressNbt(data: Buffer): Buffer {
  if (data[0] === 0x1f && data[1] === 0x8b) return gunzipSync(data)
  if (data[0] === 0x78) {
    try {
      return inflateSync(data)
    } catch {
      return data
    }
  }
  return data
}

export function parseNbt(data: Buffer): NbtCompound {
  const r = new Reader(decompressNbt(data))
  const type = r.ubyte()
  if (type !== 10) throw new Error(t("Корневой тег NBT должен быть Compound"))
  r.string() // root name (usually empty)
  return r.payload(10, 0) as NbtCompound
}

/** Converts typed arrays / bigints to JSON-friendly values for the UI inspector. */
export function nbtToJson(v: NbtValue): unknown {
  if (typeof v === 'bigint') return v.toString() + 'L'
  if (v instanceof Int8Array || v instanceof Int32Array) return Array.from(v)
  if (v instanceof BigInt64Array) return Array.from(v, (x) => x.toString() + 'L')
  if (Array.isArray(v)) return v.map(nbtToJson)
  if (typeof v === 'object' && v !== null) {
    const o: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) o[k] = nbtToJson(val)
    return o
  }
  return v
}

/** Minecraft stores UUIDs as 4 ints since 1.16. */
export function intArrayToUuid(a: Int32Array | number[]): string {
  const hex = Array.from(a, (n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
