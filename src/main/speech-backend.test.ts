import { confirmWithConsent } from './consent-test-helper'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionController } from './session-controller'
import { RecordingSpeechBridge } from './recording-speech-bridge'
import type { SpeechServiceEvent } from './speech-service'
import type { RecordingOwner } from './recording-speech-bridge'
import type { BackendEvents } from '../shared/phase2'
import { createSpeechBackend } from './speech-backend'

const fake = vi.hoisted(() => ({ service: null as any, captures: [] as any[] }))
vi.mock('./speech-service', () => ({ getAppSpeech: () => fake.service }))
vi.mock('./audio/recording-capture', () => ({ RecordingCapture: class {
  finalPadding = { mic: 7 }
  constructor(readonly frame: any, readonly level: any, readonly failure: any) { fake.captures.push(this) }
  start = vi.fn(async () => { await this.frame('mic', new Uint8Array(3200), { startSample: 0 }); this.level('mic', 0.5) })
  stop = vi.fn(async () => { await this.frame('mic', new Uint8Array(3200), { startSample: 1600 }) })
  resume = vi.fn(async () => { await this.frame('mic', new Uint8Array(3200), { startSample: 32000 }) })
  abort = vi.fn().mockResolvedValue(undefined)
} }))

const config = { title: 'Integration', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: 'selected' }

function setup(cold = false) {
  const listeners = new Set<(event: SpeechServiceEvent) => void>()
  const manager = { ready: !cold, setMicrophoneState: vi.fn().mockResolvedValue(undefined), start: vi.fn().mockResolvedValue(undefined), sendFrame: vi.fn().mockReturnValue(true),
    sourceEnd: vi.fn().mockResolvedValue(undefined), pause: vi.fn().mockResolvedValue(undefined),
    resume: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) }
  fake.service = { manager, selectedModel: 'base.en', selectedLanguage: 'en', configuration: { twoStage: cold },
    subscribe: (listener: (event: SpeechServiceEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    createBridge: (owner: RecordingOwner) => new RecordingSpeechBridge(manager, owner) }
  const backend = createSpeechBackend({} as any)
  const consent = vi.fn().mockResolvedValue(undefined)
  const controller = new SessionController(backend, consent)
  const emit = (event: SpeechServiceEvent) => { for (const listener of listeners) listener(event) }
  return { backend, controller, manager, consent, emit }
}

beforeEach(() => { fake.captures = [] })

describe('speech backend with the real session controller and recording bridge', () => {
  it.each([false, true])('saves early audio during preparation and handles Stop before readiness (stopEarly=%s)', async stopEarly => {
    const test = setup(true)
    let ready!: () => void
    fake.service.initialize = vi.fn(() => new Promise<void>(resolve => { ready = () => { test.manager.ready = true; resolve() } }))
    const saved = vi.fn().mockResolvedValue(undefined)
    const events: BackendEvents = { transcript: vi.fn(), levels: vi.fn(), notice: vi.fn(), failure: vi.fn(), audioFrame: saved, sourceEnded: vi.fn() }
    test.backend.bindOwner?.({ getState: () => 'recording', hasConsent: () => true })
    await test.backend.start(config, 'recording', events)
    expect(saved).toHaveBeenCalledOnce()
    expect(test.manager.sendFrame).not.toHaveBeenCalled()
    if (stopEarly) await test.backend.stop()
    ready()
    await vi.waitFor(() => expect(test.manager.start).toHaveBeenCalledTimes(stopEarly ? 0 : 1))
    // Let the prepared attachment's continuation run even in the early-stop case.
    await Promise.resolve(); await Promise.resolve()
    if (stopEarly) expect(test.manager.sendFrame).not.toHaveBeenCalled()
    else {
      await vi.waitFor(() => expect(test.manager.sendFrame).toHaveBeenCalledOnce())
      await test.backend.stop()
    }
    expect(events.failure).not.toHaveBeenCalled()
    expect(events.sourceEnded).toHaveBeenCalledWith('mic', 7)
    test.backend.dispose?.()
  })
  it.each([false, true])('delivers PCM before disk completion but retains write failure/backpressure (reject=%s)', async (rejectWrite) => {
    const test = setup()
    let resolveWrite!: () => void
    let failWrite!: (error: Error) => void
    const saved = new Promise<void>((resolve, reject) => { resolveWrite = resolve; failWrite = reject })
    const events: BackendEvents = { transcript: vi.fn(), levels: vi.fn(), notice: vi.fn(), failure: vi.fn(),
      audioFrame: vi.fn(() => saved) }
    test.backend.bindOwner?.({ getState: () => 'recording', hasConsent: () => true })
    let settled = false
    const starting = test.backend.start(config, 'recording', events).then(
      () => { settled = true; return null },
      error => { settled = true; return error as Error }
    )
    try {
      await vi.waitFor(() => expect(test.manager.sendFrame).toHaveBeenCalledOnce())
      expect(events.audioFrame).toHaveBeenCalledOnce()
      expect(settled).toBe(false)
      if (rejectWrite) failWrite(new Error('Disk full'))
      else resolveWrite()
      const result = await starting
      if (rejectWrite) {
        expect(result?.message).toBe('Disk full')
        expect(fake.captures[0].abort).toHaveBeenCalled()
      } else expect(result).toBeNull()
    } finally {
      resolveWrite()
      await starting
      await test.backend.stop()
      test.backend.dispose?.()
    }
  })

  it('opens capture only after consent and retains final publication while Stop drains trailing audio', async () => {
    const test = setup()
    expect(fake.captures).toHaveLength(0)
    test.controller.requestStart()
    expect(fake.captures).toHaveLength(0)
    await confirmWithConsent(test.controller, config)
    expect(test.consent).toHaveBeenCalledOnce()
    expect(fake.captures[0].start).toHaveBeenCalledWith(config, expect.any(Number))
    expect(test.manager.sendFrame).toHaveBeenCalledOnce()
    const id = test.controller.snapshot().sessionId!
    test.manager.stop.mockImplementationOnce(async () => test.emit({ type: 'transcript', segment: {
      id: 'last', meetingId: id, source: 'mic', speakerId: null, text: 'Last words', startMs: 0, endMs: 500, isFinal: true
    } }))
    await test.controller.stop()
    expect(test.manager.sendFrame).toHaveBeenCalledTimes(2)
    expect(test.manager.sourceEnd).toHaveBeenCalledWith('mic', 7)
    expect(test.controller.snapshot()).toMatchObject({ state: 'completed', segments: [{ text: 'Last words', speakerId: 'you' }] })
    test.backend.dispose?.()
  })

  it('removes unfinished provisional rows at Stop while retaining received finals', async () => {
    const test = setup()
    test.controller.requestStart(); await confirmWithConsent(test.controller, config)
    const id = test.controller.snapshot().sessionId!
    const segment = { meetingId: id, source: 'mic' as const, speakerId: null, startMs: 0, endMs: 500 }
    test.emit({ type: 'transcript', segment: { ...segment, id: 'final', text: 'Saved words', isFinal: true } })
    test.emit({ type: 'transcript', segment: { ...segment, id: 'partial', text: 'Unfinished preview', isFinal: false } })
    expect(test.controller.snapshot().segments).toHaveLength(2)
    await test.controller.stop()
    expect(test.controller.snapshot().segments.map(s => s.text)).toEqual(['Saved words'])
    expect(test.controller.snapshot().state).toBe('completed')
    test.backend.dispose?.()
  })

  it('releases devices before pausing and authorizes the first frame produced during resume', async () => {
    const test = setup()
    test.controller.requestStart()
    await confirmWithConsent(test.controller, config)
    await test.controller.pauseResume()
    expect(test.controller.snapshot().state).toBe('paused')
    expect(fake.captures[0].stop).toHaveBeenCalledOnce()
    expect(test.manager.sourceEnd.mock.invocationCallOrder[0]).toBeLessThan(test.manager.pause.mock.invocationCallOrder[0])
    await test.controller.pauseResume()
    expect(test.controller.snapshot().state).toBe('recording')
    expect(test.manager.resume).toHaveBeenCalledOnce()
    expect(test.manager.sendFrame).toHaveBeenCalledTimes(3)
    await test.controller.stop()
    test.backend.dispose?.()
  })

  it('removes failed-generation provisional text while keeping final text', async () => {
    const test = setup()
    test.controller.requestStart()
    await confirmWithConsent(test.controller, config)
    const id = test.controller.snapshot().sessionId!
    const segment = { id: 'done', meetingId: id, source: 'mic' as const, speakerId: null, text: 'Committed', startMs: 0, endMs: 300, isFinal: true }
    test.emit({ type: 'transcript', segment })
    test.emit({ type: 'transcript', segment: { ...segment, id: 'pending', text: 'Provisional', isFinal: false } })
    test.emit({ type: 'status', sessionId: id, generation: 1, status: 'restarting' })
    expect(test.controller.snapshot().segments.map((value) => value.id)).toEqual(['done'])
    await test.controller.stop()
    test.backend.dispose?.()
  })

  it('keeps the same microphone session authorized through five pause/resume cycles', async () => {
    const test = setup()
    test.controller.requestStart()
    await confirmWithConsent(test.controller, config)
    const id = test.controller.snapshot().sessionId
    for (let cycle = 0; cycle < 5; cycle++) {
      await test.controller.pauseResume()
      expect(test.controller.snapshot()).toMatchObject({ state: 'paused', sessionId: id, error: null })
      await test.controller.pauseResume()
      expect(test.controller.snapshot()).toMatchObject({ state: 'recording', sessionId: id, error: null })
    }
    expect(test.manager.pause).toHaveBeenCalledTimes(5)
    expect(test.manager.resume).toHaveBeenCalledTimes(5)
    expect(test.manager.sendFrame).toHaveBeenCalledTimes(11)
    await test.controller.stop()
    expect(test.controller.snapshot()).toMatchObject({ state: 'completed', error: null })
    test.backend.dispose?.()
  })
})
