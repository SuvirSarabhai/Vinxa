import { app } from 'electron'
import type { AudioSourceName, RecordingConfig } from '../shared/contracts'
import type { BackendEvents, RecordingBackend } from '../shared/phase2'
import { RecordingCapture } from './audio/recording-capture'
import { SpeechConnection } from './speech-connection'
import { speechTuning } from './phase5/speech'
import { DeepgramStream, deepgramUrl } from './deepgram-stream'
import { networkGuard } from './network-guard'
import { vinxaMicrophone } from './audio/microphone-state'

export function createDeepgramBackend(): RecordingBackend {
  const settings = new SpeechConnection(app.getPath('userData'))
  let capture: RecordingCapture | undefined
  let owner: Parameters<NonNullable<RecordingBackend['bindOwner']>>[0] | undefined
  let events: BackendEvents | undefined
  let config: RecordingConfig | undefined
  let id = '', active = false, paused = false
  const streams = new Map<AudioSourceName, DeepgramStream>()
  const levels: Record<AudioSourceName, number | null> = { mic: null, system: null }
  const ended = new Set<AudioSourceName>()
  const failure = (message: string) => { events?.failure(message) }
  async function connect(): Promise<void> {
    const key = settings.key(), tuning = speechTuning(app.getPath('userData'))
    const sources: AudioSourceName[] = [...(config!.microphoneEnabled ? ['mic' as const] : []), ...(config!.systemAudioEnabled ? ['system' as const] : [])]
    try {
      // Sequential connection setup permits complete cleanup on a partial failure.
      for (const source of sources) {
        networkGuard.authorizeDeepgram(settings.mode === 'online')
        const stream = new DeepgramStream({ source, meetingId: id, key,
          personalMic: source === 'mic' && config!.microphoneMode !== 'shared',
          ...(source === 'mic' ? { permitsMicrophoneEpoch: (epoch: number) => vinxaMicrophone.permitsEpoch(epoch) } : {}),
          url: deepgramUrl(tuning.language, tuning.hotwords), transcript: segment => events?.transcript(segment), failure })
        streams.set(source, stream)
        await stream.open()
      }
    } catch (error) { streams.forEach(stream => stream.abort()); streams.clear(); throw error }
  }
  async function finishSources(): Promise<void> {
    for (const [source, padding] of Object.entries(capture?.finalPadding ?? {})) {
      if (!ended.has(source as AudioSourceName)) {
        await events?.sourceEnded?.(source as AudioSourceName, padding!)
        ended.add(source as AudioSourceName)
      }
    }
  }
  async function closeStreams(): Promise<void> {
    const results = await Promise.allSettled([...streams.values()].map(stream => stream.close()))
    streams.clear()
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }
  return {
    mode: 'online',
    bindOwner(value) { owner = value },
    onEngine(listener) {
      listener({ ready: true, message: 'Online mode: Deepgram. Connection and API key are checked after recording consent.' })
      return () => undefined
    },
    async start(value, sessionId, callbacks, epoch) {
      if (active || capture) throw new Error('A recording is already present.')
      if (!owner?.hasConsent(sessionId)) throw new Error('Cloud recording requires consent.')
      config = value; id = sessionId; events = callbacks; ended.clear(); paused = false; active = true
      try {
        await connect()
        capture = new RecordingCapture(async (source, pcm, metadata) => {
          const saved = events?.audioFrame?.(source, pcm, metadata)
          try {
            const stream = streams.get(source)
            if (!stream) throw new Error('The cloud audio source is disconnected. Saved audio is retained.')
            stream.send(pcm, metadata)
          }
          finally { await saved }
        }, (source, level) => { levels[source] = level; events?.levels(levels.mic, levels.system) }, failure,
        { notice: message => events?.notice(message), sourceLost: async (source, padding) => {
          await events?.sourceEnded?.(source, padding); ended.add(source)
          const stream = streams.get(source); streams.delete(source); await stream?.close()
          levels[source] = null; events?.levels(levels.mic, levels.system)
        } })
        await capture.start(value, epoch)
        callbacks.captureStarted?.()
        callbacks.notice('Online transcription and speaker labeling by Deepgram. Selected audio is sent to the cloud and also saved on this laptop.')
      } catch (error) {
        streams.forEach(stream => stream.abort()); streams.clear()
        await capture?.abort().catch(() => undefined); capture = undefined; active = false
        throw error
      }
    },
    async pause() {
      if (!active || !capture || paused) throw new Error('No active recording to pause.')
      await capture.stop(); await finishSources(); await closeStreams()
      paused = true; levels.mic = levels.system = null; events?.levels(null, null)
      events?.notice('Paused. Cloud streams are closed. Resume starts fresh speaker IDs; review labels in Library.')
    },
    async resume() {
      if (!active || !capture || !paused) throw new Error('No paused recording to resume.')
      try { await connect(); ended.clear(); await capture.resume(); paused = false }
      catch (error) { streams.forEach(stream => stream.abort()); streams.clear(); throw error }
    },
    async selectMicrophone(deviceId) {
      if (!paused || !capture) throw new Error('Pause before changing microphone.')
      capture.selectMicrophone(deviceId)
    },
    async stop() {
      try {
        if (capture && !paused) { await capture.stop(); await finishSources() }
        await closeStreams()
      } finally {
        streams.forEach(stream => stream.abort()); streams.clear()
        await capture?.abort().catch(() => undefined)
        capture = undefined; active = false; paused = false
        events?.discardPartials?.(); events?.levels(null, null); events = undefined
      }
    },
    dispose() { streams.forEach(stream => stream.abort()); streams.clear(); void capture?.abort().catch(() => undefined) }
  }
}
