import { confirmWithConsent } from './consent-test-helper'
import { describe, expect, it, vi } from 'vitest'
import { SessionController } from './session-controller'
import type { BackendEvents, ConsentRecord, RecordingBackend } from '../shared/phase2'

const config = { title: 'Test meeting', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null }

function harness(saveConsent = vi.fn<(record: ConsentRecord) => Promise<void>>().mockResolvedValue(undefined)) {
  let events: BackendEvents | undefined
  let sessionId = ''
  const backend = {
    mode: 'demo' as const,
    start: vi.fn<RecordingBackend['start']>().mockImplementation(async (_config, id, callbacks) => {
      sessionId = id
      events = callbacks
    }),
    pause: vi.fn<RecordingBackend['pause']>().mockResolvedValue(undefined),
    resume: vi.fn<RecordingBackend['resume']>().mockResolvedValue(undefined),
    stop: vi.fn<RecordingBackend['stop']>().mockResolvedValue(undefined)
  }
  let now = 1000
  const controller = new SessionController(backend, saveConsent, () => now)
  return { controller, backend, saveConsent, events: () => events!, sessionId: () => sessionId, time: (value: number) => { now = value } }
}

describe('SessionController', () => {
  it('rejects missing, mismatched, revoked and reused session consent tokens before any backend work', async () => {
    const target = harness(), c = target.controller
    c.requestStart()
    await expect(c.confirm(config, true)).rejects.toThrow('token')
    const first = c.acknowledgeConsent(config, true)
    await expect(c.confirm({ ...config, systemAudioEnabled: false }, true, first.token)).rejects.toThrow('token')
    c.cancel()
    expect(target.backend.start).not.toHaveBeenCalled(); expect(target.saveConsent).not.toHaveBeenCalled()
    c.requestStart()
    await expect(c.confirm(config, true, first.token)).rejects.toThrow('token')
    const second = c.acknowledgeConsent(config, true)
    expect(second.sessionId).not.toBe(first.sessionId)
    await c.confirm(config, true, second.token); await c.stop(); c.requestStart()
    await expect(c.confirm(config, true, second.token)).rejects.toThrow('token')
    expect(target.backend.start).toHaveBeenCalledTimes(1)
    c.cancel()
  })
  it('discards only uncommitted Local captions at a mute boundary and retains committed text and Remote captions', async () => {
    const target = harness(); target.controller.requestStart(); await confirmWithConsent(target.controller, config)
    const base = { meetingId: target.sessionId(), speakerId: 'you', text: 'saved words', startMs: 0, endMs: 100 }
    target.events().transcript({ ...base, id: 'committed', source: 'mic', isFinal: true })
    target.events().transcript({ ...base, id: 'local-preview', source: 'mic', isFinal: false })
    target.events().transcript({ ...base, id: 'remote-preview', source: 'system', isFinal: false })
    const committed = target.controller.snapshot().segments[0]
    target.controller.discardMicrophonePartials()
    expect(target.controller.snapshot().segments.map(segment => segment.id)).toEqual(['committed', 'remote-preview'])
    expect(target.controller.snapshot().segments[0]).toEqual(committed)
    expect(target.controller.getState()).toBe('recording'); expect(target.backend.stop).not.toHaveBeenCalled()
  })
  it('reports capture as starting until the backend confirms devices are running', async () => {
    const target = harness()
    let entered!: () => void, finish!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    target.backend.start.mockImplementationOnce(async (_config, _id, callbacks) => {
      entered()
      await new Promise<void>(resolve => { finish = resolve })
      callbacks.captureStarted?.()
    })
    target.controller.requestStart()
    const starting = confirmWithConsent(target.controller, config)
    await waiting
    expect(target.controller.snapshot()).toMatchObject({ state: 'recording', busy: true, captureReady: false })
    finish(); await starting
    expect(target.controller.snapshot()).toMatchObject({ busy: false, captureReady: true })
    await target.controller.stop()
  })
  it('clears the deleted meeting from snapshots and preserves an open consent request', async () => {
    const {controller,sessionId} = harness()
    controller.requestStart()
    await confirmWithConsent(controller, config)
    await controller.stop()
    controller.requestStart()
    const request = controller.snapshot().consentRequest
    controller.forgetDeletedMeeting(sessionId())
    expect(controller.snapshot()).toMatchObject({state:'awaiting-consent',sessionId:null,segments:[],consentRequest:request,config:{title:'New meeting'}})
  })
  it('publishes real session times, retains the clock through pauses, and freezes it on Stop', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    expect(target.controller.snapshot()).toMatchObject({ startedAtMs: 1000, endedAtMs: null })
    target.time(2500)
    await target.controller.pauseResume()
    target.time(4000)
    await target.controller.pauseResume()
    expect(target.controller.snapshot()).toMatchObject({ startedAtMs: 1000, endedAtMs: null })
    target.time(6000)
    await target.controller.stop()
    target.time(9000)
    expect(target.controller.snapshot()).toMatchObject({ state: 'completed', startedAtMs: 1000, endedAtMs: 6000 })
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    expect(target.controller.snapshot()).toMatchObject({ startedAtMs: 9000, endedAtMs: null })
    await target.controller.stop()
  })
  it('requires a start request and explicit consent before calling the backend', async () => {
    const target = harness()
    await expect(confirmWithConsent(target.controller, config)).rejects.toThrow('Start a session')
    target.controller.requestStart()
    await expect(target.controller.confirm(config, false)).rejects.toThrow('Consent is required')
    expect(target.backend.start).not.toHaveBeenCalled()
    expect(target.saveConsent).not.toHaveBeenCalled()
    await confirmWithConsent(target.controller, config)
    expect(target.saveConsent).toHaveBeenCalledWith(expect.objectContaining({ mode: 'demo', statementVersion: 'phase2-v1' }))
    expect(target.backend.start).toHaveBeenCalledTimes(1)
    expect(target.controller.snapshot().state).toBe('recording')
  })

  it('does not start capture if cancelled while the consent record is being written', async () => {
    let finishWrite!: () => void
    const pending = new Promise<void>((resolve) => { finishWrite = resolve })
    const target = harness(vi.fn<(record: ConsentRecord) => Promise<void>>().mockReturnValue(pending))
    target.controller.requestStart()
    const confirmation = confirmWithConsent(target.controller, config)
    target.controller.cancel()
    target.controller.requestStart()
    finishWrite()
    await confirmation
    expect(target.backend.start).not.toHaveBeenCalled()
    expect(target.controller.snapshot()).toMatchObject({ state: 'awaiting-consent', busy: false, consentRequest: 2 })
  })

  it('does not capture if consent logging fails, and permits a retry', async () => {
    const target = harness()
    target.saveConsent.mockRejectedValueOnce(new Error('Disk unavailable'))
    target.controller.requestStart()
    await expect(confirmWithConsent(target.controller, config)).rejects.toThrow()
    expect(target.backend.start).not.toHaveBeenCalled()
    expect(target.controller.snapshot()).toMatchObject({ state: 'awaiting-consent', busy: false })
    await confirmWithConsent(target.controller, config)
    expect(target.controller.snapshot().state).toBe('recording')
  })

  it('cleans up and reports an error when the backend fails to start', async () => {
    const target = harness()
    target.backend.start.mockRejectedValueOnce(new Error('Unavailable'))
    target.controller.requestStart()
    await expect(confirmWithConsent(target.controller, config)).rejects.toThrow('could not start')
    expect(target.backend.stop).toHaveBeenCalled()
    expect(target.controller.snapshot()).toMatchObject({ state: 'error', busy: false })
  })

  it('replaces partial text, ignores late partials, and rejects disabled or foreign sources', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, { ...config, systemAudioEnabled: false })
    const partial = { id: 'one', meetingId: target.sessionId(), source: 'mic' as const, speakerId: 'you', text: 'Hello', startMs: 0, endMs: 300, isFinal: false }
    target.events().transcript(partial)
    target.events().transcript({ ...partial, text: 'Hello team', endMs: 500, isFinal: true })
    target.events().transcript(partial)
    target.events().transcript({ ...partial, id: 'remote', source: 'system' })
    target.events().transcript({ ...partial, id: 'foreign', meetingId: 'another-meeting' })
    expect(target.controller.snapshot().segments).toHaveLength(1)
    expect(target.controller.snapshot().segments[0]).toMatchObject({ text: 'Hello team', isFinal: true })
  })

  it('preserves pause gaps and accepts final transcript flushing during stop', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    target.time(1500)
    await target.controller.pauseResume()
    expect(target.controller.snapshot().state).toBe('paused')
    target.time(3500)
    await target.controller.pauseResume()
    expect(target.controller.snapshot().pauses).toEqual([{ startMs: 500, endMs: 2500 }])
    target.backend.stop.mockImplementationOnce(async () => {
      target.events().transcript({ id: 'final', meetingId: target.sessionId(), source: 'mic', speakerId: null, text: 'Last words', startMs: 2600, endMs: 3000, isFinal: true })
    })
    await target.controller.stop()
    expect(target.controller.snapshot().state).toBe('completed')
    expect(target.controller.snapshot().segments[0].text).toBe('Last words')
  })

  it('ignores events from old sessions after a new consent flow starts', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    const oldEvents = target.events()
    const oldId = target.sessionId()
    await target.controller.stop()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    oldEvents.transcript({ id: 'stale', meetingId: oldId, source: 'mic', speakerId: null, text: 'Old words', startMs: 0, endMs: 10, isFinal: true })
    oldEvents.failure()
    expect(target.controller.snapshot()).toMatchObject({ state: 'recording', segments: [] })
    const copy = target.controller.snapshot()
    copy.config.title = 'Changed outside controller'
    expect(target.controller.snapshot().config.title).toBe('Test meeting')
  })

  it('accepts revised provisional timing and removes an empty cancellation final', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    const partial = { id: 'partial', meetingId: target.sessionId(), source: 'mic' as const, speakerId: null,
      text: 'Unconfirmed', startMs: 0, endMs: 100, isFinal: false }
    target.events().transcript(partial)
    target.events().transcript({ ...partial, startMs: 10, text: 'Revised' })
    expect(target.controller.snapshot().segments[0].startMs).toBe(10)
    target.events().transcript({ ...partial, text: '', isFinal: true })
    expect(target.controller.snapshot().segments).toEqual([])
  })

  it('preserves finals and removes provisional text if Stop cannot complete', async () => {
    const target = harness()
    target.controller.requestStart()
    await confirmWithConsent(target.controller, config)
    const segment = { id: 'final', meetingId: target.sessionId(), source: 'mic' as const, speakerId: null,
      text: 'Retained', startMs: 0, endMs: 100, isFinal: true }
    target.events().transcript(segment)
    target.events().transcript({ ...segment, id: 'partial', text: 'Unconfirmed', isFinal: false })
    target.backend.stop.mockRejectedValueOnce(new Error('Transport failed'))
    await expect(target.controller.stop()).rejects.toThrow('could not stop cleanly')
    expect(target.controller.snapshot().state).toBe('error')
    expect(target.controller.snapshot().segments.map((value) => value.id)).toEqual(['final'])
  })
})
