import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetingTarget } from '../../shared/meeting-audio'

const fake = vi.hoisted(() => ({ children: [] as any[], discover: vi.fn(), power: undefined as any }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  fake.power = new EventEmitter()
  return { powerMonitor: fake.power }
})
vi.mock('./meeting-targets', async importOriginal => ({ ...await importOriginal<typeof import('./meeting-targets')>(),
  meetingHelperPath: () => 'helper.exe', discoverMeetingAudio: (...args: any[]) => fake.discover(...args) }))
vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events')
  return { spawn: vi.fn(() => {
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stderr.setEncoding = vi.fn()
    let closed = false
    child.kill = vi.fn(() => { if (!closed) { closed = true; queueMicrotask(() => child.emit('close', 0)) } })
    child.stdin = Object.assign(new EventEmitter(), {
      write: vi.fn(() => queueMicrotask(() => child.stderr.emit('data', JSON.stringify({ type: 'clock', qpc: Math.round(performance.now() * 10000) }) + '\n'))),
      end: vi.fn(() => child.kill())
    })
    fake.children.push(child)
    queueMicrotask(() => child.stderr.emit('data', '{"type":"ready","protocol":1,"rate":48000,"channels":2,"bits":16}\n'))
    return child
  }) }
})
import { MeetingProcessCapture } from './meeting-process-capture'
const target: MeetingTarget = { id: 'ms-teams.exe:123:10', pid: 123, name: 'ms-teams.exe', label: 'Teams', title: 'Teams', active: true, dedicated: false }
let capture: MeetingProcessCapture | undefined
function setup(selected = target) {
  const callbacks = { frame: vi.fn(), status: vi.fn(), fallback: vi.fn().mockResolvedValue(undefined), failure: vi.fn(), level: vi.fn() }
  capture = new MeetingProcessCapture(selected, performance.now(), callbacks)
  return callbacks
}
function pcm(position = 0, qpc = performance.now(), frames = 4800, silent = false): Buffer {
  const packet = Buffer.alloc(32 + frames * 4)
  packet.writeUInt32LE(0x31415856); packet.writeUInt32LE(frames * 4, 4)
  packet.writeBigUInt64LE(BigInt(position), 8); packet.writeBigUInt64LE(BigInt(Math.max(0, Math.round(qpc * 10000))), 16)
  for (let index = 0; index < frames; index++) {
    const value = silent ? 0 : Math.round(8000 * Math.sin(index / 10))
    packet.writeInt16LE(value, 32 + index * 4); packet.writeInt16LE(value, 34 + index * 4)
  }
  return packet
}
beforeEach(() => { vi.useFakeTimers(); fake.children.length = 0; fake.discover.mockResolvedValue({ supported: true, candidates: [target] }) })
afterEach(async () => { await capture?.stop(); capture = undefined; fake.power.removeAllListeners(); vi.useRealTimers(); vi.clearAllMocks() })
describe('meeting helper supervision', () => {
  it('starts only on request, delivers 16 kHz Remote PCM and fully stops without callbacks after stop', async () => {
    const callbacks = setup()
    expect(fake.children).toHaveLength(0)
    await capture!.start()
    fake.children[0].stdout.emit('data', pcm())
    await capture!.stop()
    expect(callbacks.frame).toHaveBeenCalled()
    expect(callbacks.frame.mock.calls[0][0]).toHaveLength(3200)
    expect(fake.children[0].stdin.end).toHaveBeenCalledWith('stop\n')
    const calls = callbacks.frame.mock.calls.length
    fake.children[0].stdout.emit('data', pcm(4800))
    expect(callbacks.frame).toHaveBeenCalledTimes(calls)
    expect(fake.power.listenerCount('resume')).toBe(0)
  })
  it('treats prolonged silence as normal and maintains helper health for a simulated hour', async () => {
    const callbacks = setup(); await capture!.start()
    for (let i = 0; i < 3600; i++) {
      fake.children[0].stderr.emit('data', '{"type":"heartbeat"}\n')
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(fake.children).toHaveLength(1)
    expect(callbacks.status).toHaveBeenCalledWith(expect.objectContaining({ state: 'silent', message: 'No meeting audio detected. Check the call and selected app.' }))
    expect(callbacks.failure).not.toHaveBeenCalled(); expect(callbacks.fallback).not.toHaveBeenCalled()
  })
  it('re-detects a restarted Teams PID and falls back visibly after three helper retries', async () => {
    const callbacks = setup(); await capture!.start()
    fake.discover.mockResolvedValue({ supported: true, candidates: [{ ...target, id: 'ms-teams.exe:456:20', pid: 456 }] })
    for (let index = 0; index < 4; index++) {
      fake.children.at(-1).emit('close', 1)
      await vi.advanceTimersByTimeAsync(1100)
    }
    expect(fake.children).toHaveLength(4)
    expect(callbacks.fallback).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('ALL system audio'))
    expect(callbacks.status).toHaveBeenCalledWith(expect.objectContaining({ state: 'failed' }))
  })
  it('does not switch a dedicated browser to an unrelated browser tree on exit', async () => {
    const callbacks = setup({ ...target, name: 'chrome.exe', id: 'chrome.exe:123:10', dedicated: true })
    await capture!.start()
    fake.discover.mockResolvedValue({ supported: true, candidates: [{ ...target, name: 'chrome.exe', id: 'chrome.exe:456:20', dedicated: false }] })
    fake.children[0].emit('close', 1)
    await vi.advanceTimersByTimeAsync(3500)
    expect(fake.children).toHaveLength(1); expect(callbacks.fallback).toHaveBeenCalledOnce()
  })
  it('bounds pending writes during a slow consumer and preserves gaps rather than blocking capture', async () => {
    const callbacks = setup()
    let release!: () => void
    const stalled = new Promise<void>(resolve => { release = resolve })
    callbacks.frame.mockImplementation(() => stalled)
    await capture!.start()
    const start = performance.now()
    for (let i = 0; i < 25; i++) fake.children[0].stdout.emit('data', pcm(i * 4800, start + i * 100))
    expect(callbacks.status).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('overloaded') }))
    release(); await capture!.stop()
    expect(callbacks.frame.mock.calls.length).toBeLessThanOrEqual(12)
  })
  it('stops and reconnects across suspend/resume without restarting microphone capture', async () => {
    setup(); await capture!.start()
    fake.power.emit('suspend'); await vi.advanceTimersByTimeAsync(0)
    expect(fake.children[0].kill).toHaveBeenCalled()
    fake.power.emit('resume'); await vi.advanceTimersByTimeAsync(1100)
    expect(fake.children).toHaveLength(2)
  })
})
