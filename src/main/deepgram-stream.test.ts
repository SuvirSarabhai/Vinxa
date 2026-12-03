import { afterEach, expect, it, vi } from 'vitest'
import { DeepgramStream, deepgramUrl } from './deepgram-stream'
import type { AudioFrameMetadata, TranscriptSegment } from '../shared/contracts'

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
function fixture() {
  const socket = new Socket(), transcript: TranscriptSegment[] = [], failure = vi.fn(), createSocket = vi.fn((_url: string, _protocols: string[]) => socket as unknown as WebSocket)
  const stream = new DeepgramStream({ source: 'system', meetingId: 'meeting', personalMic: false,
    url: deepgramUrl('hinglish', 'Navya'), key: 'private-key', createSocket, failure, transcript: value => transcript.push(value) })
  return { stream, socket, transcript, failure, createSocket }
}
const frame = (startSample: number): AudioFrameMetadata => ({ sequence: 0, startSample, sampleCount: 1600,
  captureTimeMs: 0, captureErrorMs: 0, captureKind: 'render-estimate' as const })
function result(final: boolean) {
  return { type: 'Results', start: 0, duration: .2, is_final: final, channel: { alternatives: [{ transcript: 'Hello Navya', words: [
    { word: 'Hello', start: 0, end: .1, speaker: 0 }, { word: 'Navya', start: .1, end: .2, speaker: 1 }
  ] }] } }
}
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
