// "Привратник" for a sleeping server: listens on the server's port and speaks just enough of the Minecraft
// protocol to answer the server list (MOTD "sleeping — join to wake") and to wake the server on a join attempt.
// Packets: VarInt length + VarInt id + data. Handshake 0x00 → status (0x00 request/response, 0x01 ping/pong)
// or login (0x00 login start → 0x00 disconnect with a JSON text). Nothing a client sends is trusted or stored.
import { createServer, type Server, type Socket } from 'node:net'

export function writeVarInt(value: number): Buffer {
  const out: number[] = []
  let v = value >>> 0
  do {
    let b = v & 0x7f
    v >>>= 7
    if (v !== 0) b |= 0x80
    out.push(b)
  } while (v !== 0)
  return Buffer.from(out)
}

/** Reads a VarInt at `offset`; null if the buffer ends first. */
export function readVarInt(buf: Buffer, offset: number): { value: number; size: number } | null {
  let value = 0
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buf.length) return null
    const b = buf[offset + i]
    value |= (b & 0x7f) << (7 * i)
    if (!(b & 0x80)) return { value, size: i + 1 }
  }
  throw new Error('VarInt too long')
}

function mcString(s: string): Buffer {
  const b = Buffer.from(s, 'utf8')
  return Buffer.concat([writeVarInt(b.length), b])
}

export function packet(id: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat([writeVarInt(id), ...parts])
  return Buffer.concat([writeVarInt(body.length), body])
}

export interface GatekeeperOptions {
  port: number
  host?: string
  /** Shown in the server list. */
  motd: string
  /** Shown to the player who tried to join. */
  kickMessage: string
  maxPlayers?: number
  /** Called once on the first join attempt (the server is started by the owner of the gatekeeper). */
  onWake: (player: string | undefined) => void
}

export class Gatekeeper {
  private server: Server | null = null
  private woken = false
  private sockets = new Set<Socket>()

  constructor(private readonly opts: GatekeeperOptions) {}

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const srv = createServer((sock) => this.handle(sock))
      srv.once('error', reject)
      srv.listen(this.opts.port, this.opts.host || undefined, () => {
        srv.off('error', reject)
        srv.on('error', () => undefined)
        this.server = srv
        resolve()
      })
    })
  }

  close(): Promise<void> {
    const srv = this.server
    this.server = null
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    return new Promise((resolve) => (srv ? srv.close(() => resolve()) : resolve()))
  }

  get listening(): boolean {
    return this.server !== null
  }

  private handle(sock: Socket): void {
    this.sockets.add(sock)
    sock.setTimeout(10_000, () => sock.destroy())
    sock.on('close', () => this.sockets.delete(sock))
    sock.on('error', () => undefined)
    let buf = Buffer.alloc(0)
    let state: 'handshake' | 'status' | 'login' = 'handshake'
    let protocol = 767
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length > 4096) return sock.destroy() // nothing legitimate is that big here
      if (state === 'handshake' && buf[0] === 0xfe) return sock.destroy() // legacy (<1.7) ping
      try {
        for (;;) {
          const len = readVarInt(buf, 0)
          if (!len || buf.length < len.size + len.value) return
          const body = buf.subarray(len.size, len.size + len.value)
          buf = buf.subarray(len.size + len.value)
          const id = readVarInt(body, 0)
          if (!id) return sock.destroy()
          let off = id.size
          if (state === 'handshake' && id.value === 0x00) {
            const pv = readVarInt(body, off)
            if (!pv) return sock.destroy()
            protocol = pv.value
            off += pv.size
            const addrLen = readVarInt(body, off)
            if (!addrLen) return sock.destroy()
            off += addrLen.size + addrLen.value + 2 // address + port
            const next = readVarInt(body, off)
            if (!next) return sock.destroy()
            state = next.value === 1 ? 'status' : 'login'
          } else if (state === 'status' && id.value === 0x00) {
            const status = {
              version: { name: 'BlockPilot', protocol },
              players: { max: this.opts.maxPlayers ?? 20, online: 0 },
              description: { text: this.opts.motd }
            }
            sock.write(packet(0x00, mcString(JSON.stringify(status))))
          } else if (state === 'status' && id.value === 0x01) {
            sock.end(packet(0x01, body.subarray(off, off + 8)))
          } else if (state === 'login' && id.value === 0x00) {
            const nameLen = readVarInt(body, off)
            const name = nameLen ? body.subarray(off + nameLen.size, off + nameLen.size + Math.min(nameLen.value, 16)).toString('utf8') : undefined
            sock.end(packet(0x00, mcString(JSON.stringify({ text: this.opts.kickMessage }))))
            if (!this.woken) {
              this.woken = true
              this.opts.onWake(name && /^[A-Za-z0-9_.]{1,16}$/.test(name) ? name : undefined)
            }
            return
          } else return sock.destroy()
        }
      } catch {
        sock.destroy()
      }
    })
  }
}
