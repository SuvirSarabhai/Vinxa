import type { BrowserWindow } from 'electron'
import type { AudioFrameMetadata, AudioSourceName, RecordingConfig } from '../shared/contracts'
import type { BackendEvents, RecordingEngine } from '../shared/phase2'
import type { RecordingOwner, RecordingSpeechBridge } from './recording-speech-bridge'
import { getAppSpeech, initializeAppSpeech, type SpeechService } from './speech-service'
import { installedSpeechModel } from './sidecar-manager'
import { vinxaMicrophone } from './audio/microphone-state'

/** Transcription only. The existing capture and durable audio spool stay in charge. */
export class BaseFallback {
  private speech?: SpeechService
  private bridge?: RecordingSpeechBridge
  private attaching?: Promise<void>
  private acceptingFrames = false
  private paused = false
  private stopping = false
  private closed = false
  private queue: { source: AudioSourceName; pcm: Uint8Array; metadata: AudioFrameMetadata }[] = []
  private off?: () => void
  private offMic?: () => void
  private owner?: RecordingOwner
  private events?: BackendEvents
  private config?: RecordingConfig
  private id = ''
  constructor(private readonly window: BrowserWindow, private readonly engine: (value: RecordingEngine) => void) {
    if (!installedSpeechModel(process.resourcesPath, 'base')) throw new Error('Deepgram is unavailable and local Base is not installed. Install multilingual base in Offline mode before using automatic fallback.')
  }
  async prepare(owner: RecordingOwner, id: string, config: RecordingConfig, events: BackendEvents): Promise<void> {
    this.owner = owner; this.events = events; this.config = config; this.id = id
    const work = initializeAppSpeech(this.window, 'base', true)
    this.speech = getAppSpeech()
    if (this.speech) {
      const speech = this.speech
      if (speech.selectedModel !== 'base') throw new Error('Restart Vinxa to activate the Base fallback model.')
      events.localFallback?.({language:speech.selectedLanguage as 'en'|'hi'|'en-hi'|null,hotwords:speech.configuration.hotwords})
      this.offMic = vinxaMicrophone.bind(state => {
        this.queue = this.queue.filter(frame => frame.source !== 'mic' || frame.metadata.micEpoch === state.epoch)
        return speech.manager.setMicrophoneState(state)
      })
      await speech.manager.setMicrophoneState(vinxaMicrophone.snapshot())
      if (this.stopping || this.closed) { await work; return }
      this.off = speech.subscribe(event => {
        if (this.closed) return
        if (event.type === 'transcript' && event.segment.meetingId === id) {
          events.transcript({ ...event.segment, speakerId: event.segment.source === 'mic' && config.microphoneMode !== 'shared' ? 'you' : 'unknown' })
        } else if (event.type === 'error') {
          if (event.recoverable) events.notice(event.message)
          else events.failure('Local Base fallback failed. Saved audio remains available. ' + event.message)
        }
      })
    }
    await work
    if (this.stopping || this.closed) return
    if (!this.speech?.manager.ready) throw new Error('Local Base could not warm up. Check its cached model and Python runtime, then restart Vinxa.')
    if (!this.paused) await this.attach()
  }
  private attach(): Promise<void> {
    if (this.attaching) return this.attaching
    this.attaching = (async () => {
      if (this.stopping || this.closed || this.paused || !this.speech?.manager.ready || this.bridge?.active) return
      const speech = this.speech
      this.bridge = speech.createBridge(this.owner!, this.window)
      await this.bridge.start({ sessionId: this.id, meetingId: this.id, model: 'base', language: speech.selectedLanguage,
        enabledSources: [...(this.config!.microphoneEnabled ? ['mic' as const] : []), ...(this.config!.systemAudioEnabled ? ['system' as const] : [])] })
      if (this.stopping || this.closed) { await this.bridge.stop(); return }
      this.acceptingFrames = true
      if (!this.paused) for (const frame of this.queue.splice(0)) this.send(frame.source, frame.pcm, frame.metadata)
      this.engine({ ready: true, provider: 'local', phase: 'ready', fallback: true,
        message: 'Offline fallback active · multilingual Base. Deepgram is unavailable; captions are processed on this laptop.' })
      this.events?.notice('Deepgram unavailable: using local Base. Warm-up audio was saved; Small refinement is queued only if Small is already installed. Remote voice identities are unavailable in fallback captions.')
    })().finally(() => { this.attaching = undefined })
    return this.attaching
  }
  frame(source: AudioSourceName, pcm: Uint8Array, metadata: AudioFrameMetadata): void {
    if (this.closed) return
    if (this.acceptingFrames && this.bridge?.active) { this.send(source, pcm, metadata); return }
    // Keep fresh live context only; the original WAV retains the full warm-up interval.
    this.queue.push({ source, pcm: pcm.slice(), metadata: { ...metadata } })
    let samples = 0
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i].source === source) {
      samples += this.queue[i].pcm.length / 2
      if (samples > 32000) this.queue.splice(i, 1)
    }
  }
  private send(source: AudioSourceName, pcm: Uint8Array, metadata: AudioFrameMetadata): void {
    if (!this.bridge?.frame(this.id, source, pcm, metadata)) throw new Error('Local Base rejected an audio frame. Saved audio is retained.')
  }
  sourceEnd(source: AudioSourceName, padding: number): Promise<void> {
    return this.acceptingFrames && this.bridge?.active ? this.bridge.sourceEnd(this.id, source, padding) : Promise.resolve()
  }
  beginDrain(): void { this.stopping = true; if (this.acceptingFrames && this.bridge?.active) this.bridge.beginDrain(this.id) }
  async pause(): Promise<void> {
    this.paused = true; this.queue.length = 0
    await this.attaching
    if (this.bridge?.active) await this.bridge.pause(this.id)
  }
  async resume(): Promise<void> {
    this.paused = false
    if (this.bridge?.active) await this.bridge.resume(this.id)
    else if (this.speech?.manager.ready) await this.attach()
  }
  async stop(): Promise<void> {
    this.stopping = true
    try { await this.attaching?.catch(() => undefined); await this.bridge?.stop() }
    finally { this.closed = true; this.acceptingFrames = false; this.queue.length = 0; this.off?.(); this.offMic?.() }
  }
}
