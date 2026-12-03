import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  capture: { start: vi.fn(), stop: vi.fn(), resume: vi.fn(), abort: vi.fn(), selectMicrophone: vi.fn(), finalPadding: {} },
  streams: [] as { open: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> }[],
  authorize: vi.fn(), key: vi.fn(),
  options: [] as { source: string; permitsMicrophoneEpoch?: (epoch: number) => boolean }[],
  frame: undefined as undefined | ((source: 'mic'|'system', pcm: Uint8Array, metadata: never) => Promise<void>)
}))
vi.mock('electron', () => ({ app: { getPath: () => 'profile' } }))
vi.mock('./speech-connection', () => ({ SpeechConnection: class {
  mode = 'online'; key() { return mocks.key() }
} }))
vi.mock('./phase5/speech', () => ({ speechTuning: () => ({ language: 'hinglish', hotwords: 'Navya' }) }))
vi.mock('./network-guard', () => ({ networkGuard: { authorizeDeepgram: mocks.authorize } }))
vi.mock('./audio/recording-capture', () => ({ RecordingCapture: class {
  constructor(frame: typeof mocks.frame) { mocks.frame = frame; return mocks.capture }
} }))
vi.mock('./deepgram-stream', () => ({ deepgramUrl: () => 'wss://api.deepgram.com/v1/listen', DeepgramStream: class {
  constructor(options: typeof mocks.options[number]) {
    mocks.options.push(options)
    const stream = { open: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn(), send: vi.fn() }
    mocks.streams.push(stream); return stream
  }
} }))
import { createDeepgramBackend } from './deepgram-backend'
import { vinxaMicrophone } from './audio/microphone-state'
const config = { title: 'Cloud', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null }
beforeEach(() => {
  vi.clearAllMocks(); mocks.streams.length = 0; mocks.options.length = 0
  mocks.key.mockReturnValue('private-key')
  for (const method of ['start','stop','resume','abort'] as const) mocks.capture[method].mockResolvedValue(undefined)
})
afterEach(async () => { await vinxaMicrophone.setMicMuted(false) })
function events() { return { transcript: vi.fn(), failure: vi.fn(), notice: vi.fn(), levels: vi.fn(), audioFrame: vi.fn().mockResolvedValue(undefined) } }
it('does not open a socket or device before consent', async () => {
  const backend = createDeepgramBackend()
  await expect(backend.start(config, 'meeting', events())).rejects.toThrow('consent')
  expect(mocks.authorize).not.toHaveBeenCalled()
  expect(mocks.capture.start).not.toHaveBeenCalled()
})
it('persists each frame, closes both streams on pause, and starts fresh connections on resume', async () => {
  const backend = createDeepgramBackend(), callbacks = events()
  backend.bindOwner!({ getState: () => 'recording', hasConsent: () => true })
  await backend.start(config, 'meeting', callbacks)
  expect(mocks.streams).toHaveLength(2)
  await mocks.frame!('mic', new Uint8Array(3200), {} as never)
  expect(callbacks.audioFrame).toHaveBeenCalledOnce()
  expect(mocks.streams[0].send).toHaveBeenCalledOnce()
  await backend.pause()
  expect(mocks.streams.every(stream => stream.close.mock.calls.length === 1)).toBe(true)
  await backend.resume()
  expect(mocks.streams).toHaveLength(4)
  await backend.stop()
  expect(mocks.capture.abort).toHaveBeenCalled()
})
it('cleans up connections and reports failure when a credential is unavailable', async () => {
  mocks.key.mockImplementation(() => { throw new Error('API key missing') })
  const backend = createDeepgramBackend()
  backend.bindOwner!({ getState: () => 'recording', hasConsent: () => true })
  await expect(backend.start(config, 'meeting', events())).rejects.toThrow('API key missing')
  expect(mocks.capture.start).not.toHaveBeenCalled()
  expect(mocks.streams).toHaveLength(0)
})
it('binds only the microphone cloud stream to the shared mute authority', async () => {
  const backend = createDeepgramBackend()
  backend.bindOwner!({ getState: () => 'recording', hasConsent: () => true })
  await backend.start(config, 'meeting', events())
  try {
    const local = mocks.options.find(options => options.source === 'mic')!, remote = mocks.options.find(options => options.source === 'system')!
    const old = vinxaMicrophone.snapshot().epoch
    expect(local.permitsMicrophoneEpoch?.(old)).toBe(true)
    expect(remote.permitsMicrophoneEpoch).toBeUndefined()
    await vinxaMicrophone.setMicMuted(true)
    expect(local.permitsMicrophoneEpoch?.(old)).toBe(false)
    await vinxaMicrophone.setMicMuted(false)
    expect(local.permitsMicrophoneEpoch?.(old)).toBe(false)
    expect(local.permitsMicrophoneEpoch?.(vinxaMicrophone.snapshot().epoch)).toBe(true)
  } finally { await backend.stop() }
})
