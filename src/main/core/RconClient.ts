// Minimal Source-RCON client tuned for the vanilla Minecraft implementation.
//
// Vanilla quirks handled here:
//  * the server reads ONE packet per TCP read and drops the connection if two packets arrive
//    coalesced — so commands are strictly serialized and never pipelined;
//  * responses longer than 4096 bytes are split into several packets with the same id.
//    After the first chunk arrives we send a packet with an unknown type; the server answers it
//    ("Unknown request …") only after it has written every chunk of the previous response, so
//    its reply marks the end of the response.
import { Socket } from 'node:net'
import { EventEmitter } from 'node:events'
import { stripFormatting } from './LogParser'
import { t as tr } from '@shared/i18n'

const TYPE_AUTH = 3
const TYPE_EXEC = 2
const TYPE_AUTH_RESPONSE = 2
const TYPE_TERMINATOR = 100

interface Packet {
  id: number
  type: number
  body: string
}

interface Pending {
  id: number
  terminatorId: number
  terminatorSent: boolean
  chunks: string[]
  resolve: (v: string) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

export function encodePacket(id: number, type: number, body: string): Buffer {
  const bodyBuf = Buffer.from(body, 'utf8')
  const size = 4 + 4 + bodyBuf.length + 2
  const buf = Buffer.alloc(4 + size)
  buf.writeInt32LE(size, 0)
  buf.writeInt32LE(id, 4)
  buf.writeInt32LE(type, 8)
  bodyBuf.copy(buf, 12)
  return buf // last two bytes already zero
}

export class RconClient extends EventEmitter {
  private socket: Socket | null = null
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private pending: Pending | null = null
  private authWaiter: { id: number; resolve: () => void; reject: (e: Error) => void } | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private _connected = false

  get connected(): boolean {
    return this._connected
  }

  async connect(host: string, port: number, password: string, timeoutMs = 5000): Promise<void> {
    this.close()
    const socket = new Socket()
    this.socket = socket
    socket.setNoDelay(true)
    socket.on('data', (d) => this.onData(d))
    socket.on('close', () => this.onClose())
    socket.on('error', (err) => {
      this.failAll(err)
      this.emit('error', err)
    })

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(tr("RCON: таймаут подключения"))), timeoutMs)
      socket.once('error', (e) => {
        clearTimeout(t)
        reject(e)
      })
      socket.connect(port, host, () => {
        clearTimeout(t)
        resolve()
      })
    })

    const id = this.allocId()
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        this.authWaiter = null
        reject(new Error(tr("RCON: таймаут авторизации")))
      }, timeoutMs)
      this.authWaiter = {
        id,
        resolve: () => {
          clearTimeout(t)
          resolve()
        },
        reject: (e) => {
          clearTimeout(t)
          reject(e)
        }
      }
      socket.write(encodePacket(id, TYPE_AUTH, password))
    })
    this._connected = true
    this.emit('connected')
  }

  /** Executes a command and resolves with its (color-stripped) output. Calls are serialized. */
  exec(command: string, timeoutMs = 10000): Promise<string> {
    const run = this.chain.then(() => this.execNow(command, timeoutMs))
    this.chain = run.catch(() => undefined)
    return run
  }

  private execNow(command: string, timeoutMs: number): Promise<string> {
    const socket = this.socket
    if (!socket || !this._connected) return Promise.reject(new Error(tr("RCON не подключён")))
    return new Promise<string>((resolve, reject) => {
      const id = this.allocId()
      const terminatorId = this.allocId()
      const timer = setTimeout(() => {
        if (this.pending?.id === id) {
          this.pending = null
          reject(new Error(tr("RCON: таймаут команды \"{0}\"", command)))
          // the connection is now in an unknown state
          this.close()
        }
      }, timeoutMs)
      this.pending = {
        id,
        terminatorId,
        terminatorSent: false,
        chunks: [],
        resolve,
        reject,
        timer
      }
      socket.write(encodePacket(id, TYPE_EXEC, command))
    })
  }

  close(): void {
    if (this.socket) {
      this.socket.removeAllListeners('data')
      this.socket.destroy()
    }
    this.socket = null
    this.buffer = Buffer.alloc(0)
    const wasConnected = this._connected
    this._connected = false
    this.failAll(new Error(tr("RCON соединение закрыто")))
    if (wasConnected) this.emit('disconnected')
  }

  private allocId(): number {
    this.nextId = (this.nextId % 0x7ffffff0) + 1
    return this.nextId
  }

  private onClose(): void {
    const wasConnected = this._connected
    this._connected = false
    this.socket = null
    this.failAll(new Error(tr("RCON соединение закрыто")))
    if (wasConnected) this.emit('disconnected')
  }

  private failAll(err: Error): void {
    if (this.pending) {
      clearTimeout(this.pending.timer)
      this.pending.reject(err)
      this.pending = null
    }
    if (this.authWaiter) {
      this.authWaiter.reject(err)
      this.authWaiter = null
    }
  }

  private onData(data: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, data])
    while (this.buffer.length >= 4) {
      const size = this.buffer.readInt32LE(0)
      if (size < 10 || size > 1024 * 1024) {
        this.close()
        return
      }
      if (this.buffer.length < 4 + size) break
      const packet: Packet = {
        id: this.buffer.readInt32LE(4),
        type: this.buffer.readInt32LE(8),
        body: this.buffer.toString('utf8', 12, 4 + size - 2)
      }
      this.buffer = this.buffer.subarray(4 + size)
      this.onPacket(packet)
    }
  }

  private onPacket(p: Packet): void {
    if (this.authWaiter) {
      if (p.type !== TYPE_AUTH_RESPONSE) return
      const waiter = this.authWaiter
      this.authWaiter = null
      if (p.id === -1) waiter.reject(new Error(tr("RCON: неверный пароль")))
      else waiter.resolve()
      return
    }
    const pending = this.pending
    if (!pending) return
    if (p.id === pending.id) {
      pending.chunks.push(p.body)
      if (!pending.terminatorSent) {
        pending.terminatorSent = true
        this.socket?.write(encodePacket(pending.terminatorId, TYPE_TERMINATOR, ''))
      }
    } else if (p.id === pending.terminatorId) {
      clearTimeout(pending.timer)
      this.pending = null
      pending.resolve(stripFormatting(pending.chunks.join('')))
    }
  }
}
