import { afterEach, expect, it, vi } from 'vitest'
import { DeepgramStream, deepgramUrl } from './deepgram-stream'
import type { AudioFrameMetadata, TranscriptSegment } from '../shared/contracts'
import { VinxaMicrophone } from './audio/microphone-state'
import { cloudSpeakerDiagnosticsSchema } from '../shared/cloud-speaker-diagnostics'

class Socket extends EventTarget {
  readyState = 0
  bufferedAmount = 0
  sent: unknown[] = []
  send(value: unknown) { this.sent.push(value) }
  close() { this.readyState = 3 }
  opened() { this.readyState = 1; this.dispatchEvent(new Event('open')) }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })) }
  closed(code = 1000) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event('close'), { code })) }
}
afterEach(() => vi.useRealTimers())
function fixture(overrides: Partial<ConstructorParameters<typeof DeepgramStream>[0]> = {}) {
  const socket = new Socket(), transcript: TranscriptSegment[] = [], failure = vi.fn(), createSocket = vi.fn((_url: string, _protocols: string[]) => socket as unknown as WebSocket)
  const stream = new DeepgramStream({ source: 'system', meetingId: 'meeting', personalMic: false,
    url: deepgramUrl('hinglish', 'Navya'), key: 'private-key', createSocket, failure, transcript: value => transcript.push(value), ...overrides })
  return { stream, socket, transcript, failure, createSocket }
}
const frame = (startSample: number): AudioFrameMetadata => ({ sequence: 0, startSample, sampleCount: 1600,
  captureTimeMs: 0, captureErrorMs: 0, captureKind: 'render-estimate' as const })
function result(final: boolean) {
  return { type: 'Results', start: 0, duration: .2, is_final: final, channel: { alternatives: [{ transcript: 'Hello Navya', words: [
    { word: 'Hello', start: 0, end: .1, speaker: 0 }, { word: 'Navya', start: .1, end: .2, speaker: 1 }
  ] }] } }
}
it('compares raw cloud speaker IDs with emitted IDs and retains only allowed metadata', async () => {
  const diagnostics = vi.fn(), target = fixture({ source: 'mic', diagnostics })
  const opening = target.stream.open(); target.socket.opened(); await opening
  target.stream.send(new Uint8Array(6400), frame(0))
  const response = { ...result(true), metadata: {
    diarize_info: { arch: 'v1', model_uuid: '00000000-0000-4000-8000-000000000001', private: 'metadata-private-marker' },
    model_info: { ignored: { name: 'nova-3', extra: 'metadata-private-marker' } },
    private: 'metadata-private-marker'
  } }
  target.socket.message(response)
  const report = target.stream.diagnostics()
  expect(cloudSpeakerDiagnosticsSchema.safeParse(report).success).toBe(true)
  expect(report).toMatchObject({ source: 'mic', personalMic: false, language: 'multi', requestedDiarizer: 'v1',
    providerFinalSpeakerIds: [0, 1], emittedFinalSpeakerIds: ['0', '1'], emittedFinalSegments: 2,
    diarizer: { arch: 'v1', modelUuid: '00000000-0000-4000-8000-000000000001' }, modelNames: ['nova-3'] })
  expect(report.recentResults[0]).toMatchObject({ words: 2, speakers: [0, 1], final: true })
  expect(JSON.stringify(report)).not.toMatch(/Hello|Navya|private-key|metadata-private-marker|keyterm|api\.deepgram/)
  expect(diagnostics).toHaveBeenCalled()
  target.stream.abort()
})
it('records a changed final speaker response even when the client ignores that duplicate result', async () => {
  const target = fixture()
  const opening = target.stream.open(); target.socket.opened(); await opening
  target.stream.send(new Uint8Array(6400), frame(0))
  const first = result(true)
  first.channel.alternatives[0].words.forEach(word => { word.speaker = 0 })
  target.socket.message(first); target.socket.message(result(true))
  expect(target.transcript.filter(segment => segment.isFinal && segment.text)).toHaveLength(1)
  expect(target.stream.diagnostics()).toMatchObject({ providerFinalSpeakerIds: [0, 1], emittedFinalSpeakerIds: ['0'],
    duplicateFinalResults: 1, revisedFinalSpeakerResults: 1, finalWords: 2 })
  target.stream.abort()
})
it('distinguishes the intentional personal-microphone override and survives a broken diagnostics sink', async () => {
  const target = fixture({ source: 'mic', personalMic: true, diagnostics: () => { throw Error('sink unavailable') } })
  const opening = target.stream.open(); target.socket.opened(); await opening
  target.stream.send(new Uint8Array(6400), frame(0)); target.socket.message(result(true))
  expect(target.stream.diagnostics()).toMatchObject({ personalMic: true, providerFinalSpeakerIds: [0, 1], emittedFinalSpeakerIds: ['you'] })
  expect(target.transcript.at(-1)).toMatchObject({ text: 'Hello Navya', speakerId: 'you' })
  expect(target.failure).not.toHaveBeenCalled(); target.stream.abort()
})
it('captures final stream metadata and bounds the content-free result history', async () => {
  const target = fixture()
  const opening = target.stream.open(); target.socket.opened(); await opening
  target.stream.send(new Uint8Array(6400), frame(0))
  for (let index = 0; index < 100; index++) target.socket.message(result(false))
  const closing = target.stream.close()
  target.socket.message({ type: 'Metadata', diarize_info: { arch: 'v1' }, model_info: { model: { name: 'nova-3' } } })
  target.socket.closed(); await closing
  expect(target.stream.diagnostics()).toMatchObject({ state: 'closed', diarizer: { arch: 'v1' }, providerInterimResults: 100 })
  expect(target.stream.diagnostics().recentResults).toHaveLength(32)
})
it('keeps absent cloud speaker labels unknown and reports missing diarization once',async()=>{
  const socket=new Socket(),notice=vi.fn(),segments:TranscriptSegment[]=[]
  const stream=new DeepgramStream({source:'system',meetingId:'meeting',personalMic:false,url:deepgramUrl('en',''),key:'fixture',createSocket:()=>socket as unknown as WebSocket,transcript:segment=>segments.push(segment),failure:vi.fn(),notice})
  const opening=stream.open();socket.opened();await opening;stream.send(new Uint8Array(3200),frame(0))
  const response=result(true);response.channel.alternatives[0].words=response.channel.alternatives[0].words.map(({speaker:_speaker,...word})=>word) as typeof response.channel.alternatives[0]['words']
  socket.message(response)
  expect(segments.every(segment=>segment.speakerId==='unknown')).toBe(true);expect(notice).toHaveBeenCalledOnce();stream.abort()
})
it('configures multilingual English/Hindi hints without putting the key in the URL', () => {
  const url = new URL(deepgramUrl('hinglish', 'Navya, Devansh'))
  expect(url.searchParams.getAll('language_hint')).toEqual(['en', 'hi'])
  expect(url.searchParams.getAll('keyterm')).toEqual(['Navya', 'Devansh'])
  expect(url.searchParams.get('diarize_model')).toBe('v1')
  expect(url.searchParams.has('token')).toBe(false)
})
it('maps capture gaps, replaces provisional text, splits speakers and drains final results before close', async () => {
  const { stream, socket, transcript, createSocket } = fixture()
  const opening = stream.open(); socket.opened(); await opening
  expect(createSocket.mock.calls[0][1]).toEqual(['token', 'private-key'])
  stream.send(new Uint8Array(3200), frame(16000))
  stream.send(new Uint8Array(3200), frame(32000)) // intentional capture-clock gap
  socket.message(result(false))
  expect(transcript.filter(t=>!t.isFinal).map(t=>t.text)).toEqual(['Hello','Navya'])
  expect(transcript[0].speakerId).not.toBe(transcript[1].speakerId)
  socket.message(result(false)) // provider revisions replace the previous provisional turns
  const visible = new Map<string, TranscriptSegment>()
  for(const segment of transcript) {
    if(segment.isFinal && !segment.text)visible.delete(segment.id)
    else visible.set(segment.id,segment)
  }
  expect([...visible.values()].map(t=>t.text)).toEqual(['Hello','Navya'])
  const partial = transcript[0]
  expect(partial.startMs).toBe(1000)
  const closing = stream.close()
  socket.message(result(true)) // results arriving during CloseStream must be retained
  expect(transcript.find(t => t.id === partial.id && t.isFinal)?.text).toBe('')
  const final = transcript.filter(t => t.isFinal && t.text)
  expect(final.map(t => [t.startMs, t.endMs])).toEqual([[1000, 1100], [2000, 2100]])
  expect(final[0].speakerId).not.toBe(final[1].speakerId)
  socket.message(result(true)); expect(transcript.filter(t => t.isFinal && t.text)).toHaveLength(2)
  socket.closed(); await closing
})
it('bounds upload backlog and rejects an abnormal final close without hiding lost coverage', async () => {
  const { stream, socket, failure } = fixture()
  const opening = stream.open(); socket.opened(); await opening
  socket.bufferedAmount = 160001
  expect(() => stream.send(new Uint8Array(3200), frame(0))).toThrow('behind')
  socket.bufferedAmount = 0
  const closing = stream.close()
  const rejected = expect(closing).rejects.toThrow('disconnected')
  socket.closed(1006); await rejected
  expect(failure).toHaveBeenCalledOnce()
})
it('sends keepalive during silence and bounds startup when the server never opens', async () => {
  vi.useFakeTimers()
  const { stream, socket } = fixture()
  const opening = stream.open(); socket.opened(); await opening
  await vi.advanceTimersByTimeAsync(4000)
  expect(socket.sent).toContain(JSON.stringify({ type: 'KeepAlive' }))
  stream.abort()
  const stalled = fixture()
  const work = stalled.stream.open()
  const rejected = expect(work).rejects.toThrow('timed out')
  await vi.advanceTimersByTimeAsync(15000); await rejected
})

it('does not resurrect pre-mute words from delayed cloud results after the microphone reopens',async()=>{
  const {stream,socket,transcript}=fixture()
  const opening=stream.open();socket.opened();await opening
  stream.send(new Uint8Array(3200),frame(0)); stream.send(new Uint8Array(3200),frame(1600))
  socket.message(result(false))
  stream.discardPending()
  const cutoff=transcript.length
  socket.message(result(true))
  expect(transcript.slice(cutoff).some(segment=>segment.text)).toBe(false)
  stream.send(new Uint8Array(3200),frame(16000))
  socket.message({type:'Results',start:.2,duration:.1,is_final:true,channel:{alternatives:[{
    transcript:'Resumed',words:[{word:'Resumed',start:.2,end:.3,speaker:0}]
  }]}})
  expect(transcript.at(-1)).toMatchObject({text:'Resumed',startMs:1000,endMs:1100,isFinal:true})
  stream.abort()
})
async function microphone() {
  const policy = new VinxaMicrophone()
  policy.recording(true); policy.available(true)
  await policy.synchronize()
  const target = fixture({ source: 'mic', personalMic: true, permitsMicrophoneEpoch: epoch => policy.permitsEpoch(epoch) })
  const opening = target.stream.open(); target.socket.opened(); await opening
  const send = (sample: number, epoch = policy.snapshot().epoch): void => target.stream.send(new Uint8Array(3200), { ...frame(sample), micEpoch: epoch })
  return { ...target, policy, send }
}
function words(start: number, final: boolean, items: { word: string; start: number; end: number }[]) {
  return { type: 'Results', start, duration: Math.max(0, ...items.map(item => item.end - start)), is_final: final,
    channel: { alternatives: [{ transcript: items.map(item => item.word).join(' '), words: items }] } }
}
it('drops muted or stale microphone uploads and delayed captions while retaining committed text and Remote', async () => {
  const local = await microphone(), remote = fixture()
  const opening = remote.stream.open(); remote.socket.opened(); await opening
  try {
    local.send(0); local.send(1600)
    local.socket.message(result(true))
    const committed = local.transcript.find(segment => segment.isFinal && segment.text)!
    local.send(3200); local.send(4800)
    const oldPreview = [{ word: 'Private', start: .2, end: .3 }, { word: 'preview', start: .3, end: .4 }]
    local.socket.message(words(.2, false, oldPreview))
    const previousEpoch = local.policy.snapshot().epoch, uploaded = local.socket.sent.length
    await local.policy.setMicMuted(true)
    local.send(6400, previousEpoch); local.send(6400)
    local.stream.send(new Uint8Array(3200), frame(6400)) // no epoch is also rejected
    expect(local.socket.sent).toHaveLength(uploaded)
    local.socket.message(words(.2, true, oldPreview))
    expect(local.transcript.filter(segment => segment.isFinal && segment.text)).toEqual([committed])
    expect(local.transcript.some(segment => segment.isFinal && !segment.text)).toBe(true)
    remote.stream.send(new Uint8Array(3200), frame(0)); remote.stream.send(new Uint8Array(3200), frame(1600))
    remote.socket.message(result(true))
    expect(remote.transcript.filter(segment => segment.isFinal && segment.text).map(segment => segment.text)).toEqual(['Hello', 'Navya'])
    await local.policy.setMicMuted(false)
    local.send(16000, previousEpoch)
    expect(local.socket.sent).toHaveLength(uploaded)
    local.send(16000); local.send(17600)
    local.socket.message(words(.4, true, [{ word: 'After', start: .4, end: .5 }, { word: 'unmute', start: .5, end: .6 }]))
    expect(local.transcript.filter(segment => segment.isFinal && segment.text)).toMatchObject([
      committed, { text: 'After unmute', startMs: 1000, endMs: 1200 }
    ])
    expect(local.failure).not.toHaveBeenCalled(); expect(remote.failure).not.toHaveBeenCalled()
  } finally { local.stream.abort(); remote.stream.abort() }
})
it('filters mixed-epoch provider words and does not resurrect them from the unfiltered transcript', async () => {
  const target = await microphone()
  try {
    target.send(0); target.send(1600)
    await target.policy.setMicMuted(true); await target.policy.setMicMuted(false)
    target.send(80000); target.send(81600)
    target.socket.message(words(0, true, [
      { word: 'Old', start: 0, end: .1 }, { word: 'boundary', start: .15, end: .25 },
      { word: 'New', start: .2, end: .3 }, { word: 'speech', start: .3, end: .4 }
    ]))
    expect(target.transcript).toMatchObject([{ text: 'New speech', startMs: 5000, endMs: 5200, isFinal: true }])
    expect(target.transcript).toHaveLength(1)
  } finally { target.stream.abort() }
})
it('suppresses transcript-only results from an expired microphone epoch', async () => {
  const target = await microphone()
  try {
    target.send(0); target.send(1600)
    await target.policy.setMicMuted(true); await target.policy.setMicMuted(false)
    target.socket.message({ type: 'Results', start: 0, duration: .2, is_final: true,
      channel: { alternatives: [{ transcript: 'Old microphone result', words: [] }] } })
    expect(target.transcript).toEqual([])
  } finally { target.stream.abort() }
})
it('drains permitted final microphone words after device capture stops', async () => {
  const target = await microphone()
  target.send(16000); target.send(17600)
  target.policy.available(false, false); target.policy.recording(false)
  const closing = target.stream.close()
  target.socket.message(result(true)); target.socket.closed(); await closing
  expect(target.transcript).toMatchObject([{ text: 'Hello Navya', isFinal: true, startMs: 1000, endMs: 1200 }])
  expect(target.failure).not.toHaveBeenCalled()
})
it('ignores late results, errors and abnormal close notifications after an intentional abort', async () => {
  const target = fixture()
  const opening = target.stream.open(); target.socket.opened(); await opening
  target.stream.send(new Uint8Array(3200), frame(0))
  target.stream.abort()
  target.socket.message(result(true)); target.socket.message({ type: 'Error' }); target.socket.closed(1006)
  expect(target.transcript).toEqual([]); expect(target.failure).not.toHaveBeenCalled()
})
it('settles an aborted startup and ignores a late socket open without leaking timers', async () => {
  vi.useFakeTimers()
  const target = fixture(), opening = target.stream.open()
  const rejected = expect(opening).rejects.toThrow('cancelled')
  target.stream.abort(); target.socket.closed(); await rejected
  target.socket.opened(); await vi.advanceTimersByTimeAsync(16000)
  expect(target.failure).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
