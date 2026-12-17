// Lossless NBT (Java edition, big-endian): every value keeps its tag type, so a file can be read,
// have some top-level fields swapped and be written back byte-compatible. Used by the player rollback;
// the read-only NbtReader stays the fast path for viewing.
import { gzipSync } from 'node:zlib'
import { decompressNbt } from './NbtReader'
import { t } from '@shared/i18n'

export type Tag =
  | { type: 1 | 2 | 3 | 5 | 6; value: number }
  | { type: 4; value: bigint }
  | { type: 7; value: Int8Array }
  | { type: 8; value: string }
  | { type: 9; itemType: number; value: Tag[] }
  | { type: 10; value: Map<string, Tag> }
  | { type: 11; value: Int32Array }
  | { type: 12; value: BigInt64Array }

export type CompoundTag = Extract<Tag, { type: 10 }>

const MAX_DEPTH = 512

class In {
  o = 0
  constructor(private b: Buffer) {}
  u8(): number {
    return this.b.readUInt8(this.o++)
  }
  i32(): number {
    const v = this.b.readInt32BE(this.o)
    this.o += 4
    return v
  }
  str(): string {
    const len = this.b.readUInt16BE(this.o)
    this.o += 2
    const v = this.b.toString('utf8', this.o, this.o + len)
    this.o += len
    return v
  }
  tag(type: number, depth: number): Tag {
    if (depth > MAX_DEPTH) throw new Error(t("NBT слишком глубокий"))
    const b = this.b
    switch (type) {
      case 1:
        return { type, value: b.readInt8(this.o++) }
      case 2: {
        const value = b.readInt16BE(this.o)
        this.o += 2
        return { type, value }
      }
      case 3:
        return { type, value: this.i32() }
      case 4: {
        const value = b.readBigInt64BE(this.o)
        this.o += 8
        return { type, value }
      }
      case 5: {
        const value = b.readFloatBE(this.o)
        this.o += 4
        return { type, value }
      }
      case 6: {
        const value = b.readDoubleBE(this.o)
        this.o += 8
        return { type, value }
      }
      case 7: {
        const len = this.i32()
        if (len < 0 || this.o + len > b.length) throw new Error(t("Повреждённый NBT"))
        const value = Int8Array.from(b.subarray(this.o, this.o + len), (x) => (x << 24) >> 24)
        this.o += len
        return { type, value }
      }
      case 8:
        return { type, value: this.str() }
      case 9: {
        const itemType = this.u8()
        const len = this.i32()
        if (len < 0 || len > b.length) throw new Error(t("Повреждённый NBT"))
        const value: Tag[] = []
        for (let i = 0; i < len; i++) value.push(this.tag(itemType, depth + 1))
        return { type, itemType, value }
      }
      case 10: {
        const value = new Map<string, Tag>()
        for (;;) {
          const tt = this.u8()
          if (tt === 0) break
          const name = this.str()
          value.set(name, this.tag(tt, depth + 1))
        }
        return { type, value }
      }
      case 11: {
        const len = this.i32()
        if (len < 0 || this.o + len * 4 > b.length) throw new Error(t("Повреждённый NBT"))
        const value = new Int32Array(len)
        for (let i = 0; i < len; i++) value[i] = this.i32()
        return { type, value }
      }
      case 12: {
        const len = this.i32()
        if (len < 0 || this.o + len * 8 > b.length) throw new Error(t("Повреждённый NBT"))
        const value = new BigInt64Array(len)
        for (let i = 0; i < len; i++) {
          value[i] = b.readBigInt64BE(this.o)
          this.o += 8
        }
        return { type, value }
      }
      default:
        throw new Error(t("Неизвестный тип NBT: {0}", type))
    }
  }
}

class Out {
  private parts: Buffer[] = []
  bytes(b: Buffer): void {
    this.parts.push(b)
  }
  u8(v: number): void {
    const b = Buffer.alloc(1)
    b.writeUInt8(v)
    this.parts.push(b)
  }
  i32(v: number): void {
    const b = Buffer.alloc(4)
    b.writeInt32BE(v)
    this.parts.push(b)
  }
  str(s: string): void {
    const data = Buffer.from(s, 'utf8')
    if (data.length > 0xffff) throw new Error(t("Строка NBT слишком длинная"))
    const len = Buffer.alloc(2)
    len.writeUInt16BE(data.length)
    this.parts.push(len, data)
  }
  tag(tag: Tag): void {
    switch (tag.type) {
      case 1: {
        const b = Buffer.alloc(1)
        b.writeInt8(tag.value)
        return this.bytes(b)
      }
      case 2: {
        const b = Buffer.alloc(2)
        b.writeInt16BE(tag.value)
        return this.bytes(b)
      }
      case 3:
        return this.i32(tag.value)
      case 4: {
        const b = Buffer.alloc(8)
        b.writeBigInt64BE(tag.value)
        return this.bytes(b)
      }
      case 5: {
        const b = Buffer.alloc(4)
        b.writeFloatBE(tag.value)
        return this.bytes(b)
      }
      case 6: {
        const b = Buffer.alloc(8)
        b.writeDoubleBE(tag.value)
        return this.bytes(b)
      }
      case 7:
        this.i32(tag.value.length)
        return this.bytes(Buffer.from(tag.value.buffer, tag.value.byteOffset, tag.value.length))
      case 8:
        return this.str(tag.value)
      case 9:
        this.u8(tag.itemType)
        this.i32(tag.value.length)
        for (const v of tag.value) this.tag(v)
        return
      case 10:
        for (const [name, v] of tag.value) {
          this.u8(v.type)
          this.str(name)
          this.tag(v)
        }
        return this.u8(0)
      case 11:
        this.i32(tag.value.length)
        for (const v of tag.value) this.i32(v)
        return
      case 12: {
        this.i32(tag.value.length)
        const b = Buffer.alloc(tag.value.length * 8)
        tag.value.forEach((v, i) => b.writeBigInt64BE(v, i * 8))
        return this.bytes(b)
      }
    }
  }
  done(): Buffer {
    return Buffer.concat(this.parts)
  }
}

/** Parses a (gzip / zlib / raw) NBT file whose root is a compound. */
export function readNbtTree(data: Buffer): { name: string; root: CompoundTag } {
  const r = new In(decompressNbt(data))
  if (r.u8() !== 10) throw new Error(t("Корневой тег NBT должен быть Compound"))
  const name = r.str()
  return { name, root: r.tag(10, 0) as CompoundTag }
}

/** Writes the tree back as gzip NBT — the format Minecraft uses for playerdata/*.dat. */
export function writeNbtTree(root: CompoundTag, name = ''): Buffer {
  const w = new Out()
  w.u8(10)
  w.str(name)
  w.tag(root)
  return gzipSync(w.done())
}
