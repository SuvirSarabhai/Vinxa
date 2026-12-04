import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AudioFrameMetadata, AudioSourceName, TranscriptSegment } from '../shared/contracts'
import type { CloudSpeakerDiagnostics } from '../shared/cloud-speaker-diagnostics'
import { CloudSpeakerObserver } from './cloud-speaker-diagnostics'

const wordSchema = z.object({ word: z.string().max(2000), punctuated_word: z.string().max(2000).optional(),
  start: z.number().finite().nonnegative(), end: z.number().finite().nonnegative(),
  speaker: z.number().int().nonnegative().max(1000).optional() }).refine(w => w.end >= w.start)
const resultSchema = z.object({ type: z.literal('Results'), start: z.number().finite().nonnegative(),
  duration: z.number().finite().nonnegative(), is_final: z.boolean(),
  channel: z.object({ alternatives: z.array(z.object({ transcript: z.string().max(100000),
    words: z.array(wordSchema).max(20000) })).min(1) }) })

export function deepgramUrl(language: string, hotwords: string): string {
  const url = new URL('wss://api.deepgram.com/v1/listen')
  const params = { model: 'nova-3', language: ['en', 'hi'].includes(language) ? language : 'multi',
    encoding: 'linear16', sample_rate: '16000', channels: '1', interim_results: 'true',
    smart_format: 'true', punctuate: 'true', diarize_model: 'v1', endpointing: '300', mip_opt_out: 'true' }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  if (language === 'hinglish') for (const value of ['en', 'hi']) url.searchParams.append('language_hint', value)
  for (const term of hotwords.split(/[,\n]/).map(v => v.trim()).filter(Boolean).slice(0, 30)) url.searchParams.append('keyterm', term)
  return url.toString()
}

/** One source per connection; cloud sample offsets are mapped back to the saved WAV timeline. */
export class DeepgramStream {
  private socket?: WebSocket
  private keepAlive?: ReturnType<typeof setInterval>
  private closing = false
  private aborted = false
  private sent = 0
  private discardBefore = 0
  private spans: { at: number; original: number; length: number; micEpoch?: number }[] = []
  private readonly generation = randomUUID()
  private partials = new Map<string, { segment: TranscriptSegment; micEpoch?: number }>()
  private finalized = new Set<string>()
  private warnedMissingSpeakers=false
  private closeResult?: { promise: Promise<void>; resolve(): void; reject(error: Error): void }
  private fault?: Error
  private rejectOpening?: (error: Error) => void
  private readonly observer: CloudSpeakerObserver
  constructor(private readonly options: { source: AudioSourceName; meetingId: string; personalMic: boolean;
    url: string; key: string; transcript(segment: TranscriptSegment): void; failure(message: string): void;
    notice?(message:string):void;
    diagnostics?(value: CloudSpeakerDiagnostics): void;
    permitsMicrophoneEpoch?: (epoch: number) => boolean;
    createSocket?: (url: string, protocols: string[]) => WebSocket }) {
    this.observer = new CloudSpeakerObserver(this.generation, options.source, options.personalMic, options.url)
  }
  diagnostics(): CloudSpeakerDiagnostics { return this.observer.snapshot() }
  private reportDiagnostics(): void {
    try { this.options.diagnostics?.(this.diagnostics()) } catch { /* Diagnostics cannot interrupt audio or captions. */ }
  }

  async open(): Promise<void> {
    const socket = (this.options.createSocket ?? ((url, protocols) => new WebSocket(url, protocols)))(this.options.url, ['token', this.options.key])
    this.socket = socket
    await new Promise<void>((resolve, reject) => {
      let opened = false
      const timer = setTimeout(() => {
        this.rejectOpening?.(new Error('Deepgram connection timed out. Check internet access and your API key.'))
        this.abort()
      }, 15000)
      this.rejectOpening = error => { clearTimeout(timer); this.rejectOpening = undefined; reject(error) }
      socket.addEventListener('open', () => {
        if (this.aborted) return
        this.rejectOpening = undefined
        opened = true; clearTimeout(timer)
        this.observer.state('open'); this.reportDiagnostics()
        this.keepAlive = setInterval(() => { if (socket.readyState === 1 && !this.closing) socket.send(JSON.stringify({ type: 'KeepAlive' })) }, 4000)
        resolve()
      })
      socket.addEventListener('message', event => {
        if (this.aborted) return
        try {
          if (typeof event.data !== 'string' || event.data.length > 2_000_000) throw new Error('Invalid Deepgram response.')
          const value = JSON.parse(event.data)
          if (value.type === 'Error') throw new Error('Deepgram rejected the stream. Check API credit and speech settings.')
          if (value.type === 'Results') {
            const result = resultSchema.parse(value)
            this.observer.metadata(value); this.observer.result(result)
            this.receive(result); this.reportDiagnostics()
          } else if (value.type === 'Metadata') { this.observer.metadata(value); this.reportDiagnostics() }
        } catch { this.fail('Deepgram returned an invalid or failed response. Audio already captured remains saved locally.') }
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        if (this.aborted) return
        const error = new Error('Deepgram connection failed. Check internet, API key, and account credit.')
        if (!opened) { this.rejectOpening?.(error); this.abort() } else this.fail(error.message)
      })
      socket.addEventListener('close', event => {
        clearTimeout(timer); this.clearTimer()
        if (this.aborted) return
        if (!opened) this.rejectOpening?.(new Error('Deepgram could not authenticate or connect. Check your API key and account credit.'))
        if (this.closing && event.code === 1000 && !this.fault) {
          this.observer.state('closed'); this.reportDiagnostics(); this.closeResult?.resolve()
        }
        else if (opened) this.fail('Deepgram disconnected before the stream finished. Saved audio remains available; captions may be incomplete.')
      })
    })
  }
  send(pcm: Uint8Array, metadata: AudioFrameMetadata): void {
    if (this.gatedMicrophone && !this.options.permitsMicrophoneEpoch!(metadata.micEpoch ?? -1)) return
    if (this.fault) throw this.fault
    const socket = this.socket
    if (!socket || socket.readyState !== 1 || this.closing) throw new Error('Deepgram is not connected.')
    // Never accumulate an unbounded upload backlog or hide a cloud outage.
    if (socket.bufferedAmount > 160000) throw new Error('Deepgram upload is over five seconds behind. Recording stopped; check your connection.')
    if (pcm.byteLength % 2 || pcm.byteLength === 0 || metadata.startSample < 0) throw new Error('Invalid cloud audio frame.')
    if (this.sent + pcm.byteLength / 2 > 16000 * 3600) throw new Error('Cloud recording reached the one-hour session limit. Stop and start another meeting.')
    const length = pcm.byteLength / 2
    const last = this.spans.at(-1)
    if (last && last.original + last.length === metadata.startSample && last.micEpoch === metadata.micEpoch) last.length += length
    else this.spans.push({ at: this.sent, original: metadata.startSample, length, micEpoch: metadata.micEpoch })
    this.sent += length
    socket.send(pcm.slice())
  }
  private at(seconds: number, end = false): number {
    const sample = Math.min(this.sent, Math.max(0, Math.round(seconds * 16000)))
    const span = [...this.spans].reverse().find(s => end ? s.at < sample : s.at <= sample) ?? this.spans[0]
    return span ? Math.round((span.original + Math.min(span.length, Math.max(0, sample - span.at))) / 16) : 0
  }
  private get gatedMicrophone(): boolean { return this.options.source === 'mic' && !!this.options.permitsMicrophoneEpoch }
  /** Results refer to submitted cloud samples, so retain the mute epoch alongside each timeline span. */
  private microphoneEpoch(start: number, end: number): number | undefined {
    if (!this.gatedMicrophone) return undefined
    const first = Math.max(0, Math.round(start * 16000)), last = Math.min(this.sent, Math.round(end * 16000))
    if (last <= first) return undefined
    const spans = this.spans.filter(span => span.at < last && span.at + span.length > first)
    const epoch = spans[0]?.micEpoch
    if (epoch === undefined || !this.options.permitsMicrophoneEpoch!(epoch) || spans.some(span => span.micEpoch !== epoch)) return undefined
    return epoch
  }
  private receive(value: z.infer<typeof resultSchema>): void {
    if (!this.sent) return
    const alternative = value.channel.alternatives[0]
    if(value.is_final&&!this.options.personalMic&&alternative.words.length&&!alternative.words.some(word=>word.speaker!==undefined)&&!this.warnedMissingSpeakers){
      this.warnedMissingSpeakers=true
      this.options.notice?.('Deepgram returned speech without speaker labels. These passages remain Unknown; review the diarization setting and test distinct remote speakers.')
    }
    const base = `dg-${this.options.source}-${this.generation}-${Math.round(value.start * 16000)}`
    if (this.finalized.has(base)) return
    if (value.is_final) this.finalized.add(base)
    // Replace this result's provisional speaker turns only; the other source
    // and other pending result windows must remain visible.
    for (const [id, partial] of this.partials) {
      const stale = this.gatedMicrophone && !this.options.permitsMicrophoneEpoch!(partial.micEpoch ?? -1)
      if (!stale && !id.startsWith(base + '-partial-')) continue
      this.options.transcript({ ...partial.segment, text: '', isFinal: true })
      this.partials.delete(id)
    }
    const groups: { speaker: string; text: string[]; start: number; end: number; micEpoch?: number }[] = []
    for (const word of alternative.words) {
      if (word.start < this.discardBefore) continue
      const micEpoch = this.microphoneEpoch(word.start, word.end)
      if (this.gatedMicrophone && micEpoch === undefined) continue
      const speaker = this.options.personalMic ? 'you' : word.speaker === undefined ? 'unknown'
        : `dg-${this.options.source}-${this.generation}-${word.speaker}`
      const text = word.punctuated_word ?? word.word
      const last = groups.at(-1)
      if (last?.speaker === speaker && last.micEpoch === micEpoch) { last.text.push(text); last.end = word.end }
      else groups.push({ speaker, text: [text], start: word.start, end: word.end, micEpoch })
    }
    // Never reconstruct suppressed words from the provider's unfiltered full transcript.
    if (!alternative.words.length && value.start >= this.discardBefore && alternative.transcript.trim()) {
      const micEpoch = this.microphoneEpoch(value.start, value.start + value.duration)
      if (!this.gatedMicrophone || micEpoch !== undefined) groups.push({ speaker: this.options.personalMic ? 'you' : 'unknown',
        text: [alternative.transcript], start: value.start, end: value.start + value.duration, micEpoch })
    }
    groups.forEach((group, index) => {
      const segment: TranscriptSegment = { id: base + (value.is_final ? '-final-' : '-partial-') + index,
        meetingId: this.options.meetingId, source: this.options.source, speakerId: group.speaker,
        text: group.text.join(' '), startMs: this.at(group.start), endMs: this.at(group.end, true), isFinal: value.is_final }
      if (!value.is_final) {
        if (this.partials.size >= 128) throw new Error('Too many pending cloud speaker turns.')
        this.partials.set(segment.id, { segment, micEpoch: group.micEpoch })
      }
      this.options.transcript(segment)
      if (segment.isFinal && segment.text) this.observer.emitted(segment.speakerId)
    })
  }
  /** Invalidate submitted microphone text at a mute/device epoch boundary. */
  discardPending(): void {
    this.discardBefore = this.sent / 16000
    for (const partial of this.partials.values()) this.options.transcript({ ...partial.segment, text: '', isFinal: true })
    this.partials.clear()
  }
  async close(): Promise<void> {
    if (this.fault) { this.abort(); throw this.fault }
    if (this.closing) return this.closeResult?.promise
    this.closing = true; this.clearTimer()
    if (!this.socket || this.socket.readyState === 3) return
    let resolve!: () => void, reject!: (error: Error) => void
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    this.closeResult = { promise, resolve, reject }
    const timer = setTimeout(() => { this.abort(); reject(new Error('Deepgram final transcription timed out. Saved audio is retained; final words may be missing.')) }, 20000)
    try { this.socket.send(JSON.stringify({ type: 'CloseStream' })); await promise }
    finally { clearTimeout(timer); this.abort() }
  }
  private fail(message: string): void {
    if (this.fault) return
    this.fault = new Error(message)
    this.observer.state('failed'); this.reportDiagnostics()
    this.closeResult?.reject(this.fault)
    this.abort()
    this.options.failure(message)
  }
  private clearTimer() { if (this.keepAlive) clearInterval(this.keepAlive); this.keepAlive = undefined }
  abort(): void {
    if (!['closed', 'failed'].includes(this.diagnostics().state)) this.observer.state('aborted')
    this.reportDiagnostics()
    this.aborted = true; this.clearTimer(); this.closing = true; this.partials.clear()
    this.rejectOpening?.(new Error('Deepgram connection was cancelled.'))
    if (this.socket && this.socket.readyState < 2) this.socket.close()
  }
}
