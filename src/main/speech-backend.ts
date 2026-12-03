import type { BrowserWindow } from 'electron'
import type { RecordingConfig, AudioSourceName, AudioFrameMetadata } from '../shared/contracts'
import type { BackendEvents, RecordingBackend, RecordingEngine } from '../shared/phase2'
import type { RecordingOwner, RecordingSpeechBridge } from './recording-speech-bridge'
import { getAppSpeech } from './speech-service'
import type { SpeechServiceEvent } from './speech-service'
import { RecordingCapture } from './audio/recording-capture'
import { speechDiagnostics } from './speech-diagnostics'
import { vinxaMicrophone } from './audio/microphone-state'

export function createSpeechBackend(window: BrowserWindow): RecordingBackend {
  const speech = getAppSpeech()
  const unsubscribeMic = vinxaMicrophone.bind(state => speech?.manager.setMicrophoneState(state))
  void speech?.manager.setMicrophoneState(vinxaMicrophone.snapshot())
  let owner: RecordingOwner | undefined
  let bridge: RecordingSpeechBridge | undefined
  let capture: RecordingCapture | undefined
  let callbacks: BackendEvents | undefined
  let sessionId: string | undefined
  let sessionEpochMs = 0
  let active = false
  let paused = false
  let connecting: Promise<void> | undefined
  let attachPrepared: ((generation?: number) => Promise<void>) | undefined
  let connected = false
  let attachmentGeneration = 0
  let stopping = false
  const preparingFrames: { source: AudioSourceName; pcm: Uint8Array; metadata: AudioFrameMetadata }[] = []
  const saveWhilePreparing = speech?.configuration?.twoStage ?? false
  const endedSources=new Set<AudioSourceName>()
  let lastGeneration: number | undefined
  const listeners = new Set<(engine: RecordingEngine) => void>()
  let engine: RecordingEngine = { ready: speech?.manager.ready ?? false, captureWhilePreparing: saveWhilePreparing,
    message: speech ? 'Loading and warming the cached local speech model…' : 'Local speech is unavailable. Check the Python runtime and cached model, then restart Vinxa.' }

  const setEngine = (next: RecordingEngine): void => {
    if (next.ready === engine.ready && next.message === engine.message && next.captureWhilePreparing === engine.captureWhilePreparing) return
    engine = next
    listeners.forEach((listener) => listener({ ...engine }))
  }
  const fail = (message: string): void => {
    if (!active) return
    active = false
    void capture?.abort().catch(() => undefined)
    callbacks?.discardPartials?.()
    callbacks?.failure(message)
  }
  const receive = (event: SpeechServiceEvent): void => {
    if (event.type === 'status') {
      const ready = speech?.manager.ready ?? false
      setEngine({ ready, captureWhilePreparing: saveWhilePreparing && event.status !== 'error', message: ready ? 'Local speech is ready. Audio is processed on this laptop.'
        : event.status === 'error' ? 'Local speech failed. Check the runtime/model and restart Vinxa.'
          : event.status === 'restarting' ? 'Restarting local speech. Some unfinalized words may be missing.'
            : 'Loading and warming the cached local speech model…' })
      if (active && (event.status === 'restarting' || (lastGeneration !== undefined && lastGeneration !== event.generation))) {
        callbacks?.discardPartials?.()
        callbacks?.notice('Local speech restarted. Final text is retained; interrupted provisional words may be missing.')
      }
      lastGeneration = event.generation
      if (event.metrics?.droppedSamples) callbacks?.notice(`Live transcription reported ${event.metrics.droppedSamples} samples of missing coverage. The separately saved audio may still contain them. Check system load and use a lighter multilingual model if needed.`)
      if (event.status === 'error') {
        if (saveWhilePreparing && active && !connected) callbacks?.notice('Speech preparation failed. Audio is still being saved for small refinement after Stop.')
        else fail('Local speech is unavailable. Capture has stopped; restart Vinxa after checking the runtime.')
      }
    } else if (event.type === 'error') {
      if (event.code === 'DIAGNOSTICS_FAILED') callbacks?.notice(event.message)
      else if (!event.recoverable && !(saveWhilePreparing && active && !connected)) fail(event.message)
      else { callbacks?.notice(event.message); if (event.code === 'SIDECAR_DISCONNECTED') callbacks?.discardPartials?.() }
    } else if (active && event.segment.meetingId === sessionId) {
      const receivedAt = performance.now()
      const timing = event.segment.timing
      speechDiagnostics.record('transcript_received', event.segment.source, 0, {
        startMs: event.segment.startMs, endMs: event.segment.endMs,
        final: event.segment.isFinal ? 1 : 0,
        wordAgeMs: Math.max(0, receivedAt - sessionEpochMs - event.segment.endMs),
        segmentStartAgeMs: Math.max(0, receivedAt - sessionEpochMs - event.segment.startMs),
        ...(timing?.clock === 'sender-monotonic' ? {
          inferenceMs: timing.inferenceEndMs - timing.inferenceStartMs,
          captureEndToReceiptMs: receivedAt - timing.captureEndMs,
          captureToInferenceMs: timing.inferenceStartMs - timing.captureEndMs,
          inferenceToReceiptMs: receivedAt - timing.inferenceEndMs,
          captureUncertaintyMs: timing.uncertaintyMs
        } : {})
      })
      callbacks?.transcript({ ...event.segment, speakerId: event.segment.source === 'mic' ? 'you' : 'remote' })
    }
  }
  const unsubscribe = speech?.subscribe(receive)

  // The bridge is assigned by the asynchronous attachment callback. Read it in
  // a separate function so startup's control-flow narrowing cannot treat it as
  // permanently undefined when attachment fails after creating the bridge.
  async function stopAttachedBridge(): Promise<void> {
    await bridge?.stop()
  }

  async function finishSources(): Promise<void> {
    if (!capture || !sessionId) return
    for (const [source, padding] of Object.entries(capture.finalPadding)) {
      if(endedSources.has(source as AudioSourceName))continue
      if (connected) await bridge?.sourceEnd(sessionId, source as AudioSourceName, padding!)
      await callbacks?.sourceEnded?.(source as AudioSourceName, padding!)
      endedSources.add(source as AudioSourceName)
    }
  }

  return {
    mode: 'local',
    bindOwner: (value) => { owner = value },
    onEngine(listener) { listeners.add(listener); listener({ ...engine }); return () => listeners.delete(listener) },
    async start(config: RecordingConfig, id: string, events: BackendEvents, sessionStartMs = performance.now()) {
      if (capture || bridge || active) throw new Error('A live session is already present.')
      if (!speech || !owner || !owner.hasConsent(id) || (!speech.manager.ready && !engine.captureWhilePreparing)) throw new Error(engine.message)
      callbacks = events
      sessionId = id
      sessionEpochMs = sessionStartMs
      active = true
      paused = false
      stopping = false
      connected = false
      preparingFrames.length = 0
      const generation = ++attachmentGeneration
      endedSources.clear()
      const attach = async (expectedGeneration = generation) => {
        if (!speech.manager.ready) await speech.initialize()
        if (!active || paused || stopping || expectedGeneration !== attachmentGeneration) return
        const candidate = speech.createBridge(owner!, window)
        bridge = candidate
        await candidate.start({ sessionId: id, meetingId: id, model: speech.selectedModel,
          language: speech.selectedLanguage, enabledSources: [
            ...(config.microphoneEnabled ? ['mic' as const] : []), ...(config.systemAudioEnabled ? ['system' as const] : [])
          ] })
        if (!active || paused || stopping || expectedGeneration !== attachmentGeneration) {
          await candidate.stop()
          if (bridge === candidate) bridge = undefined
          return
        }
        connected = true
        for (const frame of preparingFrames.splice(0)) {
          if (!candidate.frame(id, frame.source, frame.pcm, frame.metadata)) throw new Error('Speech rejected prepared audio.')
        }
      }
      attachPrepared = attach
      const levels: Record<AudioSourceName, number | null> = { mic: null, system: null }
      capture = new RecordingCapture(async (source, pcm, metadata) => {
        // Start persistence and speech together. Disk latency must not delay
        // delivery of this packet to inference, but capture still awaits the
        // write before acknowledging it (bounded backpressure and errors).
        const saved = events.audioFrame?.(source, pcm, metadata)
        try {
          if (!active) throw new Error('Recording is inactive.')
          if (connected) {
            if (!bridge?.frame(id, source, pcm, metadata)) throw new Error('Speech rejected an audio frame.')
          } else if (saveWhilePreparing) {
            // Durable PCM is independent of warm-up. Keep only two seconds per
            // source for fresh live captions; older audio is refined after Stop.
            preparingFrames.push({ source, pcm: pcm.slice(), metadata: { ...metadata } })
            const oldest = metadata.startSample - 32000
            for (let i = preparingFrames.length - 1; i >= 0; i--) {
              if (preparingFrames[i].source === source && preparingFrames[i].metadata.startSample <= oldest) {
                speechDiagnostics.record('warmup_deferred_to_refinement', source, preparingFrames[i].pcm.length / 2,
                  { startSample: preparingFrames[i].metadata.startSample })
                preparingFrames.splice(i, 1)
              }
            }
          } else throw new Error('Speech is not connected.')
        } finally {
          await saved
        }
      }, (source, value) => {
        levels[source] = value
        events.levels(levels.mic, levels.system)
      }, fail,{notice:message=>events.notice(message),sourceLost:async(source,padding)=>{
        if(endedSources.has(source))return
        endedSources.add(source)
        if(connected)await bridge?.sourceEnd(id,source,padding)
        await events.sourceEnded?.(source,padding)
        levels[source]=null;events.levels(levels.mic,levels.system)
      }})
      try {
        const cold = saveWhilePreparing && !speech.manager.ready
        if (!cold) await attach()
        await capture.start(config, sessionStartMs)
        events.captureStarted?.()
        if (cold) {
          events.notice('Recording audio while speech prepares. Early live captions may be unavailable; small will transcribe the saved audio after Stop.')
          connecting = attach().then(() => {
            if (active && connected && generation === attachmentGeneration) events.notice('Live speech is ready. Audio from preparation was saved; any missing early captions will be refined after Stop.')
          }).catch(() => {
            if (active && !stopping && generation === attachmentGeneration) events.notice('Live speech could not start. Recording continues; saved audio will be refined after Stop.')
          })
        } else events.notice('Live local transcription. Meeting-app mute does not mute Vinxa. Enabled audio sources are saved with this meeting.')
      } catch (error) {
        active = false
        await capture.abort().catch(() => undefined)
        await stopAttachedBridge().catch(() => undefined)
        capture = undefined; bridge = undefined; callbacks = undefined; sessionId = undefined
        throw error
      }
    },
    async pause() {
      if (!active || !capture || !sessionId) throw new Error('No live recording is active.')
      // If preparation is in progress, pausing still stops and saves devices.
      const wasConnected = connected
      if (!wasConnected) attachmentGeneration++
      paused = true
      await capture.stop()
      if (bridge && !wasConnected) await connecting
      await finishSources()
      if (wasConnected) await bridge?.pause(sessionId)
      preparingFrames.length = 0
      callbacks?.levels(null, null)
    },
    async resume() {
      if (!active || !paused || !capture || !sessionId) throw new Error('No paused recording is active.')
      if (!connected) {
        paused = false
        const generation = attachmentGeneration
        connecting = attachPrepared?.(generation).catch(() => {
          if (active && !stopping && generation === attachmentGeneration) callbacks?.notice('Speech is unavailable. Audio is still saved for small refinement after Stop.')
        })
        if (speech?.manager.ready) await connecting
        if (!connected) callbacks?.notice('Recording audio while speech prepares. Small will refine early audio after Stop.')
      } else await bridge!.resume(sessionId)
      endedSources.clear()
      await capture.resume()
      paused = false
    },
    async selectMicrophone(deviceId){
      if(!paused||!capture)throw new Error('Pause before selecting another microphone.')
      capture.selectMicrophone(deviceId)
    },
    async stop() {
      stopping = true
      attachmentGeneration++
      try {
        if (active && capture && sessionId && !paused) {
          if (connected) bridge?.beginDrain(sessionId)
          await capture.stop()
          if (bridge && !connected) await connecting
          await finishSources()
        }
      } finally {
        try { await bridge?.stop() }
        finally {
          active = false
          connected = false
          attachPrepared = undefined
          preparingFrames.length = 0
          callbacks?.discardPartials?.()
          await capture?.abort().catch(() => undefined)
          callbacks?.levels(null, null)
          capture = undefined; bridge = undefined; callbacks = undefined; sessionId = undefined; paused = false
        }
      }
    },
    dispose() { unsubscribe?.(); unsubscribeMic(); listeners.clear() }
  }
}
