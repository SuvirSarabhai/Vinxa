import { app, type BrowserWindow } from 'electron'
import type { AudioSourceName, RecordingConfig } from '../shared/contracts'
import type { BackendEvents, RecordingBackend, RecordingEngine } from '../shared/phase2'
import { RecordingCapture } from './audio/recording-capture'
import { SpeechConnection } from './speech-connection'
import { speechTuning } from './phase5/speech'
import { DeepgramStream, deepgramUrl } from './deepgram-stream'
import { networkGuard } from './network-guard'
import { vinxaMicrophone } from './audio/microphone-state'
import { BaseFallback } from './base-fallback'

type FallbackPort = Pick<BaseFallback, 'prepare'|'frame'|'sourceEnd'|'beginDrain'|'pause'|'resume'|'stop'>

export function createDeepgramBackend(window?: BrowserWindow,
  makeFallback: (engine: (value: RecordingEngine) => void) => FallbackPort = engine => {
    if (!window) throw new Error('Local Base fallback needs the main window. Restart Vinxa.')
    return new BaseFallback(window, engine)
  }): RecordingBackend {
  const settings = new SpeechConnection(app.getPath('userData'))
  let capture: RecordingCapture | undefined
  let owner: Parameters<NonNullable<RecordingBackend['bindOwner']>>[0] | undefined
  let events: BackendEvents | undefined
  let config: RecordingConfig | undefined
  let id = '', active = false, paused = false
  let stopping = false, cloudGeneration = 0
  let fallback: FallbackPort | undefined
  let engine: RecordingEngine = {ready:true,provider:'deepgram',phase:'ready',message:'Online mode: Deepgram. The connection is checked after consent; local Base is used if cloud speech fails.'}
  const engineListeners = new Set<(value: RecordingEngine) => void>()
  const setEngine = (value: RecordingEngine) => { engine = value; engineListeners.forEach(listener => listener({...value})) }
  const streams = new Map<AudioSourceName, DeepgramStream>()
  let microphoneEpoch = vinxaMicrophone.snapshot().epoch
  const unsubscribeMicrophone = vinxaMicrophone.subscribe(() => {
    const state = vinxaMicrophone.snapshot()
    if (state.epoch !== microphoneEpoch) {
      microphoneEpoch = state.epoch
      streams.get('mic')?.discardPending()
    }
  })
  const levels: Record<AudioSourceName, number | null> = { mic: null, system: null }
  const ended = new Set<AudioSourceName>()
  const failure = (message: string) => { events?.failure(message) }
  function beginFallback(reason: string): void {
    if (fallback || stopping) return
    cloudGeneration++
    streams.forEach(stream=>stream.abort()); streams.clear()
    events?.discardPartials?.()
    setEngine({ready:false,captureWhilePreparing:true,provider:'local',phase:'warming',fallback:true,
      message:'Deepgram unavailable. Warming local multilingual Base… Audio continues to be saved.'})
    events?.notice('Cloud speech failed. Switching to local Base. ' + reason)
    const local = makeFallback(setEngine)
    fallback = local
    const sessionId=id
    void local.prepare(owner!,id,config!,events!).catch(error=>{
      if(fallback!==local || id!==sessionId || !active || stopping)return
      const message=error instanceof Error?error.message:'Local Base could not start.'
      setEngine({ready:false,provider:'local',phase:'error',fallback:true,message})
      failure(message)
    })
  }
  function sendToFallback(source: AudioSourceName, pcm: Uint8Array, metadata: import('../shared/contracts').AudioFrameMetadata): void {
    if(!fallback)throw new Error('Local Base fallback is unavailable.')
    fallback.frame(source,pcm,metadata)
  }
  async function pauseFallback(): Promise<void> { await fallback?.pause() }
  const cloudFailure = (message:string):void => {
    if(!active || stopping || fallback)return
    try { beginFallback(message) } catch(error) {
      const text=error instanceof Error?error.message:'Cloud and local speech are unavailable.'
      setEngine({ready:false,provider:'local',phase:'error',fallback:true,message:text});failure(text)
    }
  }
  async function connect(): Promise<void> {
    const generation=++cloudGeneration
    const key = settings.key(), tuning = speechTuning(app.getPath('userData'))
    const sources: AudioSourceName[] = [...(config!.microphoneEnabled ? ['mic' as const] : []), ...(config!.systemAudioEnabled ? ['system' as const] : [])]
    try {
      // Sequential connection setup permits complete cleanup on a partial failure.
      for (const source of sources) {
        networkGuard.authorizeDeepgram(settings.mode === 'online')
        const stream = new DeepgramStream({ source, meetingId: id, key,
          personalMic: source === 'mic' && config!.microphoneMode !== 'shared',
          ...(source === 'mic' ? { permitsMicrophoneEpoch: (epoch: number) => vinxaMicrophone.permitsEpoch(epoch) } : {}),
              url: deepgramUrl(tuning.language, tuning.hotwords),
          transcript: segment => { if(generation===cloudGeneration)events?.transcript(segment) },
          diagnostics: value => { if(generation===cloudGeneration)events?.cloudSpeakerDiagnostics?.(value) },
          notice:message=>{if(generation===cloudGeneration)events?.notice(message)},
          failure: message => {if(generation===cloudGeneration)cloudFailure(message)} })
        streams.set(source, stream)
        await stream.open()
        if(generation!==cloudGeneration)throw new Error('Cloud stream replaced by local fallback.')
      }
    } catch (error) { streams.forEach(stream => stream.abort()); streams.clear(); throw error }
  }
  async function finishSources(): Promise<void> {
    for (const [source, padding] of Object.entries(capture?.finalPadding ?? {})) {
      if (!ended.has(source as AudioSourceName)) {
        await events?.sourceEnded?.(source as AudioSourceName, padding!)
        await fallback?.sourceEnd(source as AudioSourceName,padding!)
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
      engineListeners.add(listener); listener({...engine})
      return () => {engineListeners.delete(listener)}
    },
    async start(value, sessionId, callbacks, epoch) {
      if (active || capture) throw new Error('A recording is already present.')
      if (!owner?.hasConsent(sessionId)) throw new Error('Cloud recording requires consent.')
      config = value; id = sessionId; events = callbacks; ended.clear(); paused = false; active = true; stopping = false
      try {
        setEngine({ready:false,provider:'deepgram',phase:'connecting',message:'Connecting to Deepgram…'})
        try { await connect() }
        catch(error) { beginFallback(error instanceof Error?error.message:'Deepgram could not connect.') }
        if(!owner?.hasConsent(sessionId) || owner.getState()!=='recording')throw new Error('Recording startup was cancelled.')
        capture = new RecordingCapture(async (source, pcm, metadata) => {
          if (source === 'mic' && !vinxaMicrophone.permitsEpoch(metadata.micEpoch!)) return
          const saved = events?.audioFrame?.(source, pcm, metadata)
          try {
            if(fallback)fallback.frame(source,pcm,metadata)
            else {
              try {
                const stream = streams.get(source)
                if (!stream) throw new Error('The cloud audio source is disconnected.')
                stream.send(pcm, metadata)
              } catch(error) {
                beginFallback(error instanceof Error?error.message:'Deepgram upload failed.')
                sendToFallback(source,pcm,metadata)
              }
            }
          }
          finally { await saved }
        }, (source, level) => { levels[source] = level; events?.levels(levels.mic, levels.system) }, failure,
        { notice: message => events?.notice(message), sourceLost: async (source, padding) => {
          await events?.sourceEnded?.(source, padding); ended.add(source)
          await fallback?.sourceEnd(source,padding)
          const stream = streams.get(source); streams.delete(source); await stream?.close()
          levels[source] = null; events?.levels(levels.mic, levels.system)
        } })
        await capture.start(value, epoch)
        callbacks.captureStarted?.()
        if(!fallback) {
          setEngine({ready:true,provider:'deepgram',phase:'ready',message:'Deepgram connected. Local Base fallback is available if cloud speech fails.'})
          callbacks.notice('Online transcription and speaker labeling by Deepgram. Selected audio is sent to the cloud and also saved on this laptop.')
        }
      } catch (error) {
        setEngine({ready:false,provider:fallback?'local':'deepgram',phase:'error',fallback:!!fallback,
          message:error instanceof Error?error.message:'Recording could not start.'})
        streams.forEach(stream => stream.abort()); streams.clear()
        await fallback?.stop().catch(()=>undefined); fallback=undefined
        await capture?.abort().catch(() => undefined); capture = undefined; active = false
        throw error
      }
    },
    async pause() {
      if (!active || !capture || paused) throw new Error('No active recording to pause.')
      await capture.stop(); await finishSources()
      if(!fallback) try { await closeStreams() } catch(error) {
        beginFallback(error instanceof Error?error.message:'Deepgram disconnected while pausing.')
      }
      await pauseFallback()
      paused = true; levels.mic = levels.system = null; events?.levels(null, null)
      events?.notice(fallback?'Paused · local Base fallback. Resume to continue offline captions.':'Paused. Cloud streams are closed. Resume starts fresh speaker IDs; review labels in Library.')
    },
    async resume() {
      if (!active || !capture || !paused) throw new Error('No paused recording to resume.')
      try {
        if(fallback)await fallback.resume()
        else {try {await connect()} catch(error) {beginFallback(error instanceof Error?error.message:'Deepgram could not reconnect.')} }
        ended.clear(); await capture.resume(); paused = false
      }
      catch (error) { streams.forEach(stream => stream.abort()); streams.clear(); throw error }
    },
    async selectMicrophone(deviceId) {
      if (!paused || !capture) throw new Error('Pause before changing microphone.')
      capture.selectMicrophone(deviceId)
    },
    async stop() {
      stopping=true
      fallback?.beginDrain()
      try {
        if (capture && !paused) { await capture.stop(); await finishSources() }
        if(fallback)await fallback.stop(); else await closeStreams()
      } finally {
        streams.forEach(stream => stream.abort()); streams.clear()
        await capture?.abort().catch(() => undefined)
        capture = undefined; active = false; paused = false
        fallback=undefined
        events?.discardPartials?.(); events?.levels(null, null); events = undefined
        if(!engine.ready) setEngine({ready:true,provider:'deepgram',phase:'ready',message:'Online mode ready to retry. Deepgram is checked after consent; local fallback requires installed multilingual Base.'})
      }
    },
    dispose() { active=false;stopping=true;cloudGeneration++;unsubscribeMicrophone(); engineListeners.clear(); streams.forEach(stream => stream.abort()); streams.clear(); void fallback?.stop().catch(()=>undefined); void capture?.abort().catch(() => undefined) }
  }
}
