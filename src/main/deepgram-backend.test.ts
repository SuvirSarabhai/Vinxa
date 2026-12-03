import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TranscriptSegment } from '../shared/contracts'
const mocks = vi.hoisted(() => ({
  capture: { start: vi.fn(), stop: vi.fn(), resume: vi.fn(), abort: vi.fn(), selectMicrophone: vi.fn(), finalPadding: {} },
  streams: [] as { open: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; discardPending: ReturnType<typeof vi.fn>; fail(message:string):void; transcript(segment:TranscriptSegment):void }[],
  authorize: vi.fn(), key: vi.fn(),
  micEpoch: 0, micAllowed: true, micListener: undefined as undefined | (() => void),
  options: [] as { source: string; failure(message:string):void;transcript(segment:TranscriptSegment):void; permitsMicrophoneEpoch?: (epoch: number) => boolean }[],
  frame: undefined as undefined | ((source: 'mic'|'system', pcm: Uint8Array, metadata: never) => Promise<void>)
}))
vi.mock('electron', () => ({ app: { getPath: () => 'profile' } }))
vi.mock('./speech-connection', () => ({ SpeechConnection: class {
  mode = 'online'; key() { return mocks.key() }
} }))
vi.mock('./phase5/speech', () => ({ speechTuning: () => ({ language: 'hinglish', hotwords: 'Navya' }) }))
vi.mock('./network-guard', () => ({ networkGuard: { authorizeDeepgram: mocks.authorize } }))
vi.mock('./audio/microphone-state', () => ({ vinxaMicrophone: {
  snapshot: () => ({ epoch: mocks.micEpoch }),
  permitsEpoch: (epoch: number) => mocks.micAllowed && epoch === mocks.micEpoch,
  setMicMuted: async (muted:boolean) => { if(mocks.micAllowed===!muted)return; mocks.micEpoch++;mocks.micAllowed=!muted;mocks.micListener?.() },
  subscribe: (listener: () => void) => { mocks.micListener = listener; return () => { mocks.micListener = undefined } }
} }))
vi.mock('./audio/recording-capture', () => ({ RecordingCapture: class {
  constructor(frame: typeof mocks.frame) { mocks.frame = frame; return mocks.capture }
} }))
vi.mock('./deepgram-stream', () => ({ deepgramUrl: () => 'wss://api.deepgram.com/v1/listen', DeepgramStream: class {
  constructor(options: typeof mocks.options[number]) {
    mocks.options.push(options)
    const stream = { open: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn(), send: vi.fn(), discardPending: vi.fn(), fail:options.failure,transcript:options.transcript }
    mocks.streams.push(stream); return stream
  }
} }))
import { createDeepgramBackend } from './deepgram-backend'
import { vinxaMicrophone } from './audio/microphone-state'
const config = { title: 'Cloud', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null }
beforeEach(() => {
  vi.clearAllMocks(); mocks.streams.length = 0
  mocks.micEpoch = 0; mocks.micAllowed = true; mocks.micListener = undefined
  mocks.options.length = 0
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
  await mocks.frame!('mic', new Uint8Array(3200), { micEpoch: 0 } as never)
  expect(callbacks.audioFrame).toHaveBeenCalledOnce()
  expect(mocks.streams[0].send).toHaveBeenCalledOnce()
  await backend.pause()
  expect(mocks.streams.every(stream => stream.close.mock.calls.length === 1)).toBe(true)
  await backend.resume()
  expect(mocks.streams).toHaveLength(4)
  await backend.stop()
  expect(mocks.capture.abort).toHaveBeenCalled()
})
it('starts local Base instead of opening cloud streams when a credential is unavailable', async () => {
  mocks.key.mockImplementation(() => { throw new Error('API key missing') })
  const local={prepare:vi.fn().mockResolvedValue(undefined),frame:vi.fn(),sourceEnd:vi.fn().mockResolvedValue(undefined),beginDrain:vi.fn(),pause:vi.fn().mockResolvedValue(undefined),resume:vi.fn().mockResolvedValue(undefined),stop:vi.fn().mockResolvedValue(undefined)}
  const backend = createDeepgramBackend(undefined,()=>local)
  backend.bindOwner!({ getState: () => 'recording', hasConsent: () => true })
  await backend.start(config, 'meeting', events())
  expect(local.prepare).toHaveBeenCalledOnce()
  expect(mocks.capture.start).toHaveBeenCalledOnce()
  expect(mocks.streams).toHaveLength(0)
  await backend.stop();expect(local.stop).toHaveBeenCalledOnce()
})

it('keeps one capture and durable spool when the cloud fails mid-recording; stale cloud results are not reused',async()=>{
  const local={prepare:vi.fn().mockResolvedValue(undefined),frame:vi.fn(),sourceEnd:vi.fn().mockResolvedValue(undefined),beginDrain:vi.fn(),pause:vi.fn().mockResolvedValue(undefined),resume:vi.fn().mockResolvedValue(undefined),stop:vi.fn().mockResolvedValue(undefined)}
  const backend=createDeepgramBackend(undefined,()=>local),callbacks=events(),engine=vi.fn()
  backend.onEngine!(engine)
  backend.bindOwner!({getState:()=> 'recording',hasConsent:()=>true})
  await backend.start(config,'meeting',callbacks)
  mocks.streams[1].fail('Internet disconnected')
  mocks.streams[1].transcript({id:'late',meetingId:'meeting',source:'system',speakerId:null,text:'Stale result',startMs:0,endMs:100,isFinal:true})
  expect(callbacks.transcript).not.toHaveBeenCalled()
  expect(engine).toHaveBeenLastCalledWith(expect.objectContaining({provider:'local',phase:'warming',fallback:true}))
  await mocks.frame!('system',new Uint8Array(3200),{} as never)
  expect(callbacks.audioFrame).toHaveBeenCalledOnce()
  expect(local.frame).toHaveBeenCalledOnce()
  expect(mocks.capture.start).toHaveBeenCalledOnce()
  await backend.pause();await backend.resume();await backend.stop()
  expect(local.pause).toHaveBeenCalledOnce();expect(local.resume).toHaveBeenCalledOnce()
  expect(local.beginDrain).toHaveBeenCalledOnce();expect(local.stop).toHaveBeenCalledOnce()
  expect(callbacks.failure).not.toHaveBeenCalled()
})

it('reports missing local fallback without starting capture and permits a fresh session after cleanup',async()=>{
  mocks.key.mockImplementation(()=>{throw new Error('API key missing')})
  const backend=createDeepgramBackend(undefined,()=>{throw new Error('Local Base is not installed')})
  const engine=vi.fn();backend.onEngine!(engine)
  backend.bindOwner!({getState:()=> 'recording',hasConsent:()=>true})
  await expect(backend.start(config,'meeting',events())).rejects.toThrow('Base is not installed')
  expect(mocks.capture.start).not.toHaveBeenCalled()
  expect(engine).toHaveBeenLastCalledWith(expect.objectContaining({ready:false,phase:'error'}))
  await backend.stop()
  expect(engine).toHaveBeenLastCalledWith(expect.objectContaining({ready:true,provider:'deepgram'}))
})

it('invalidates pending cloud mic captions on mute and rejects stale PCM without affecting remote audio', async () => {
  const backend=createDeepgramBackend(), callbacks=events()
  backend.bindOwner!({getState:()=> 'recording',hasConsent:()=>true})
  await backend.start(config,'meeting',callbacks)
  mocks.micEpoch=1; mocks.micAllowed=false; mocks.micListener!()
  expect(mocks.streams[0].discardPending).toHaveBeenCalledOnce()
  expect(mocks.streams[1].discardPending).not.toHaveBeenCalled()
  await mocks.frame!('mic',new Uint8Array(3200),{micEpoch:0} as never)
  expect(callbacks.audioFrame).not.toHaveBeenCalled()
  expect(mocks.streams[0].send).not.toHaveBeenCalled()
  await mocks.frame!('system',new Uint8Array(3200),{} as never)
  expect(mocks.streams[1].send).toHaveBeenCalledOnce()
  mocks.micAllowed=true; mocks.micListener!()
  await mocks.frame!('mic',new Uint8Array(3200),{micEpoch:1} as never)
  expect(mocks.streams[0].send).toHaveBeenCalledOnce()
  await backend.stop(); backend.dispose!()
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
