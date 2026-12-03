import { PcmEncoder } from '../../shared/pcm'
import type { AudioFrameMetadata } from '../../shared/contracts'

export interface NativePacket { pcm: Buffer; position: number; qpcMs: number; flags: number }
/** Length-delimited raw PCM; never assume child stdout chunk boundaries are packets. */
export class NativePacketDecoder {
  private buffer = Buffer.alloc(0)
  constructor(private readonly packet: (packet: NativePacket) => void) {}
  push(chunk: Buffer): void {
    // Node pipes deliver small chunks; reject a hostile/corrupt oversized input before copying.
    if (chunk.length > 1024 * 1024 || this.buffer.length + chunk.length > 1024 * 1024) throw new Error('Meeting helper buffer overflow.')
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 32) {
      const bytes = this.buffer.readUInt32LE(4)
      if (this.buffer.readUInt32LE(0) !== 0x31415856 || bytes < 4 || bytes > 192000 || bytes % 4 || this.buffer.readUInt32LE(28) !== 0) throw new Error('Invalid meeting helper PCM packet.')
      if (this.buffer.length < bytes + 32) break
      const position = Number(this.buffer.readBigUInt64LE(8)), qpc = Number(this.buffer.readBigUInt64LE(16))
      if (!Number.isSafeInteger(position) || !Number.isSafeInteger(qpc)) throw new Error('Invalid meeting helper timestamp.')
      this.packet({ pcm: this.buffer.subarray(32, bytes + 32), position, qpcMs: qpc / 10000, flags: this.buffer.readUInt32LE(24) })
      this.buffer = this.buffer.subarray(bytes + 32)
    }
  }
  finish(): void { if (this.buffer.length) throw new Error('Meeting helper ended with an incomplete PCM packet.') }
}

/** Reuses the capture resampler. WASAPI's native acquisition clock is mapped into main's mic epoch. */
export class MeetingPcmBridge {
  private encoder?: PcmEncoder
  private nextPosition?: number
  private lastQpc?: number
  private nextQpc?: number
  private startSample = 0
  private emitted = 0
  private sequence = 0
  private endSample = 0
  constructor(private readonly epoch: number,
    private readonly emit: (pcm: Uint8Array, metadata: AudioFrameMetadata) => void,
    private readonly gap: () => void = () => {}) {}
  packet(packet: NativePacket, offsetMs: number, uncertaintyMs: number): void {
    const count = packet.pcm.length / 4
    if (packet.flags & 4) throw new Error('WASAPI reported an invalid acquisition timestamp.')
    if (this.nextPosition !== undefined && packet.position < this.nextPosition) throw new Error('Meeting audio clock moved backwards.')
    const elapsedMs = this.nextQpc === undefined ? 0 : packet.qpcMs - this.nextQpc
    // Compare packet starts, rather than the predicted end of the previous
    // packet: valid WASAPI timestamps can jitter by fractions of a millisecond.
    if (this.lastQpc !== undefined && packet.qpcMs < this.lastQpc) throw new Error('Meeting acquisition timestamp moved backwards.')
    // Position gaps and sleep/resume must remain gaps in saved audio and the existing source-gap protocol.
    if (this.nextPosition !== undefined && (packet.position !== this.nextPosition || elapsedMs > 250 || (packet.flags & 1))) {
      const missing = packet.position - this.nextPosition
      if (missing > 0 && missing <= 12000 && elapsedMs <= 250 && !(packet.flags & 1) && this.encoder) {
        // Like the existing worklet, bounded short gaps are zero-filled on the same clock.
        // Flushing a partial frame here would shift subsequent audio by its padding.
        this.encoder.push([new Float32Array(missing)])
      } else this.finish()
      this.gap()
    }
    if (!this.encoder) {
      this.startSample = Math.max(this.endSample, 0, Math.round((packet.qpcMs + offsetMs - this.epoch) * 16))
      this.emitted = 0
      this.encoder = new PcmEncoder(48000, 1, frame => {
        const startSample = this.startSample + this.emitted++ * 1600
        this.endSample = startSample + 1600
        this.emit(new Uint8Array(frame, 1), { sequence: this.sequence++, startSample,
          captureTimeMs: this.epoch + startSample / 16, captureErrorMs: uncertaintyMs + 128 / 48,
          sampleCount: 1600, captureKind: 'render-estimate' })
      })
    }
    const left = new Float32Array(count), right = new Float32Array(count)
    for (let index = 0; index < count; index++) {
      left[index] = packet.pcm.readInt16LE(index * 4) / 32768
      right[index] = packet.pcm.readInt16LE(index * 4 + 2) / 32768
    }
    this.encoder.push([left, right])
    this.nextPosition = packet.position + count
    this.lastQpc = packet.qpcMs
    this.nextQpc = packet.qpcMs + count / 48
  }
  finish(): number {
    const padding = this.encoder?.finish() ?? 0
    this.encoder = undefined; this.nextPosition = undefined; this.lastQpc = undefined; this.nextQpc = undefined
    return padding
  }
}
