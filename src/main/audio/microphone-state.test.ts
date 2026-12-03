import { describe, expect, it, vi } from 'vitest'
import { VinxaMicrophone } from './microphone-state'

describe('authoritative Vinxa Microphone state', () => {
  it('starts unmuted and serializes 50 rapid commands from all three controls', async () => {
    const mic = new VinxaMicrophone(), broadcasts: unknown[] = []
    mic.subscribe(() => broadcasts.push(mic.snapshot()))
    const apply = vi.fn(async () => { await Promise.resolve() }); mic.bind(apply)
    const hotkey = () => mic.toggleMicMuted(), tray = () => mic.toggleMicMuted(), overlay = () => mic.toggleMicMuted()
    expect(mic.snapshot().micMuted).toBe(false)
    await Promise.all(Array.from({ length: 50 }, (_, i) => [hotkey, tray, overlay][i % 3]()))
    expect(mic.snapshot()).toMatchObject({ micMuted: false, epoch: 50, blocked: false })
    expect(apply).toHaveBeenCalledTimes(100)
    expect(broadcasts.at(-1)).toEqual(mic.snapshot())
  })
  it('closes admission before awaiting queue invalidation, rejects stale epochs, and reopens after the barrier', async () => {
    const mic = new VinxaMicrophone(); mic.recording(true); mic.available(true)
    const old = mic.snapshot().epoch
    expect(mic.accepts(old)).toBe(true)
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    mic.bind(state => state.blocked ? barrier : undefined)
    const muting = mic.setMicMuted(true); await Promise.resolve()
    expect(mic.accepts(old)).toBe(false); expect(mic.snapshot().blocked).toBe(true)
    release(); await muting
    expect(mic.permitsEpoch(mic.snapshot().epoch)).toBe(false)
    await mic.setMicMuted(false)
    expect(mic.accepts(old)).toBe(false); expect(mic.accepts(mic.snapshot().epoch)).toBe(true)
  })
  it('keeps mute across pause, reconnect, new recording, and replica re-sync; checks availability before unmute', async () => {
    const mic = new VinxaMicrophone(); await mic.setMicMuted(true)
    mic.recording(true); mic.available(true); mic.recording(false); mic.available(false, false)
    mic.recording(true); mic.available(true)
    const replica = vi.fn(); mic.bind(replica); await mic.synchronize()
    expect(replica).toHaveBeenLastCalledWith(expect.objectContaining({ micMuted: true }))
    const check = vi.fn().mockResolvedValue(false); mic.availabilityCheck(check)
    await expect(mic.setMicMuted(false)).rejects.toThrow('unavailable')
    expect(mic.snapshot()).toMatchObject({ micMuted: true, micCaptureAvailable: false, recordingActive: true })
    mic.available(true); check.mockResolvedValue(true); await mic.setMicMuted(false)
    expect(mic.snapshot().micMuted).toBe(false)
    await mic.setMicMuted(true)
    let finishCheck!: (available: boolean) => void
    check.mockImplementation(() => new Promise(resolve => { finishCheck = resolve }))
    const request = mic.setMicMuted(false); await Promise.resolve()
    mic.available(false); finishCheck(true)
    await expect(request).rejects.toThrow('unavailable')
    expect(mic.snapshot().micMuted).toBe(true)
  })
})
