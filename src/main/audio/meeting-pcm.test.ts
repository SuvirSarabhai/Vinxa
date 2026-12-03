import { describe, expect, it } from 'vitest'
import { MeetingPcmBridge, NativePacketDecoder } from './meeting-pcm'
import type { AudioFrameMetadata } from '../../shared/contracts'

function packet(position = 0, qpcMs = 1000, frames = 4800): Buffer {
  const bytes = Buffer.alloc(32 + frames * 4)
  bytes.writeUInt32LE(0x31415856); bytes.writeUInt32LE(frames * 4, 4)
  bytes.writeBigUInt64LE(BigInt(position), 8); bytes.writeBigUInt64LE(BigInt(qpcMs * 10000), 16)
  for (let i = 0; i < frames; i++) {
    bytes.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / 48000)), 32 + i * 4)
    bytes.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * 440 * i / 48000)), 34 + i * 4)
  }
  return bytes
}
describe('native PCM bridge', () => {
  it('accepts small timestamp jitter while retaining measured sample continuity', () => {
    const samples: number[] = [], bridge = new MeetingPcmBridge(0, (_pcm, metadata) => samples.push(metadata.startSample))
    const decoder = new NativePacketDecoder(p => bridge.packet(p, 0, 1))
    decoder.push(packet(0, 1000)); decoder.push(packet(4800, 1099)); decoder.push(packet(9600, 1200))
    bridge.finish()
    expect(samples).toEqual([16000, 17600, 19200])
    expect(() => bridge.packet({ pcm: Buffer.alloc(19200), position: 14400, qpcMs: 1300, flags: 0 }, 0, 1)).not.toThrow()
    expect(() => bridge.packet({ pcm: Buffer.alloc(19200), position: 19200, qpcMs: 1299, flags: 0 }, 0, 1)).toThrow('timestamp moved backwards')
  })
  it('reanchors to acquisition time on a driver discontinuity even when the drained-frame counter is contiguous', () => {
    const samples: number[] = [], bridge = new MeetingPcmBridge(0, (_pcm, metadata) => samples.push(metadata.startSample))
    bridge.packet({ pcm: Buffer.alloc(19200), position: 0, qpcMs: 1000, flags: 0 }, 0, 1)
    bridge.packet({ pcm: Buffer.alloc(19200), position: 4800, qpcMs: 1250, flags: 1 }, 0, 1)
    bridge.finish()
    expect(samples).toEqual([16000, 20000])
  })
  it('decodes fragmented/coalesced packets, downmixes/resamples, and uses the mic session epoch', () => {
    const frames: { pcm: Uint8Array; metadata: AudioFrameMetadata }[] = []
    const bridge = new MeetingPcmBridge(5000, (pcm, metadata) => frames.push({ pcm, metadata }))
    const decoder = new NativePacketDecoder(p => bridge.packet(p, 4500, 2))
    const bytes = Buffer.concat([packet(), packet(4800, 1100)])
    for (let i = 0; i < bytes.length; i += 17) decoder.push(bytes.subarray(i, i + 17))
    decoder.finish(); expect(bridge.finish()).toBe(0)
    expect(frames).toHaveLength(2)
    expect(frames.map(f => f.pcm.length)).toEqual([3200, 3200])
    expect(frames.map(f => f.metadata.startSample)).toEqual([8000, 9600])
    expect(frames.map(f => f.metadata.sequence)).toEqual([0, 1])
    expect(frames[0].metadata.captureTimeMs).toBe(5500)
    const output = Buffer.from(frames[1].pcm)
    let energy = 0
    for (let i = 0; i < 1600; i++) energy += (output.readInt16LE(i * 2) / 32768) ** 2
    expect(Math.sqrt(energy / 1600)).toBeCloseTo(10000 / 32768 / Math.sqrt(2), 2)
  })
  it('keeps dropped packets and sleep on the original timeline without creating huge silence buffers', () => {
    const samples: number[] = [], bridge = new MeetingPcmBridge(0, (_pcm, metadata) => samples.push(metadata.startSample))
    const decoder = new NativePacketDecoder(p => bridge.packet(p, 0, 1))
    decoder.push(packet(0, 1000)); decoder.push(packet(14400, 1300))
    decoder.push(packet(19200, 3600000)); bridge.finish()
    expect(samples).toEqual([16000, 17600, 19200, 20800, 57600000])
  })
  it('preserves silence, rejects corrupt timestamps, and pads only the final partial packet', () => {
    const frames: Uint8Array[] = [], bridge = new MeetingPcmBridge(0, pcm => frames.push(pcm))
    const pcm = Buffer.alloc(2400 * 4)
    bridge.packet({ pcm, position: 0, qpcMs: 100, flags: 2 }, 0, 1)
    expect(bridge.finish()).toBe(800)
    expect(frames).toHaveLength(1); expect(frames[0].every(value => value === 0)).toBe(true)
    expect(() => bridge.packet({ pcm, position: 0, qpcMs: 100, flags: 4 }, 0, 1)).toThrow('timestamp')
  })
  it('rejects malformed, truncated, oversized and backwards native packets', () => {
    const decoder = new NativePacketDecoder(() => {})
    decoder.push(packet().subarray(0, 50)); expect(() => decoder.finish()).toThrow('incomplete')
    expect(() => new NativePacketDecoder(() => {}).push(Buffer.alloc(32))).toThrow('Invalid')
    expect(() => new NativePacketDecoder(() => {}).push(Buffer.alloc(1024 * 1024 + 1))).toThrow('overflow')
    const bridge = new MeetingPcmBridge(0, () => {})
    bridge.packet({ pcm: Buffer.alloc(19200), position: 4800, qpcMs: 1000, flags: 0 }, 0, 1)
    expect(() => bridge.packet({ pcm: Buffer.alloc(19200), position: 0, qpcMs: 1100, flags: 0 }, 0, 1)).toThrow('backwards')
  })
})
