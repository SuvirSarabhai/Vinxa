import { randomUUID } from 'node:crypto'
import { resolveSpeechLanguage } from './speech-language'
import { speechTuning } from './phase5/speech'
import { effectiveSpeechTuning } from './speech-runtime-config'
import { app, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import { ipcChannels } from '../shared/ipc-channels'
import type { SidecarStatus, SidecarError, TranscriptSegment } from '../shared/contracts'
import type { RecordingOwner } from './recording-speech-bridge'
import { RecordingSpeechBridge, setWarmBridgeFactory } from './recording-speech-bridge'
import { SidecarManager, SidecarOperationError, resolveSidecarRuntime, installedSpeechModel } from './sidecar-manager'
import type { SidecarRuntime } from './sidecar-manager'

let cachedStatus: SidecarStatus | undefined
let statusHandlerRegistered = false

type SpeechWindow = Pick<BrowserWindow, 'isDestroyed' | 'webContents'>
export type SpeechServiceEvent = SidecarStatus | SidecarError | { type: 'transcript'; segment: TranscriptSegment }

export class SpeechService {
  readonly manager: SidecarManager
  private bridge?: RecordingSpeechBridge
  private target: SpeechWindow
  private initialization?: Promise<void>
  private initializationFailed = false
  private shuttingDown = false
  private listeners = new Set<(event: SpeechServiceEvent) => void>()
  private latestStatus?: SidecarStatus
  private readonly startupTuning: { hotwords: string; cpuThreads: string; beamSize: string;
    intervalSeconds: string; windowSeconds: string; encoderContextSeconds: string; vadThreshold: string; vadRelease: string }

  constructor(runtime: SidecarRuntime, window: SpeechWindow,
    private readonly model = 'base.en', private readonly language: string | null = 'en', private readonly twoStage = false, private publishStatus = true) {
    this.target = window
    const environment = { ...process.env, ...runtime.env }
    this.startupTuning = effectiveSpeechTuning(environment, twoStage)
    const send = (channel: string, payload: unknown): void => {
      if (this.publishStatus && !this.target.isDestroyed()) this.target.webContents.send(channel, payload)
    }
    const speechRuntime: SidecarRuntime = { ...runtime, env: { ...runtime.env,
      VINXA_POST_RECORDING_REFINEMENT: twoStage ? '1' : '0',
      // One canonical live policy for UI and environment-selected language.
      VINXA_LIVE_TEXT_ONLY: twoStage ? '1' : '0',
      VINXA_SPEECH_HOTWORDS: this.startupTuning.hotwords,
      VINXA_CPU_THREADS: this.startupTuning.cpuThreads, VINXA_BEAM_SIZE: this.startupTuning.beamSize,
      VINXA_STREAM_INTERVAL_SECONDS: this.startupTuning.intervalSeconds,
      VINXA_STREAM_WINDOW_SECONDS: this.startupTuning.windowSeconds,
      VINXA_ENCODER_CONTEXT_SECONDS: this.startupTuning.encoderContextSeconds,
      VINXA_VAD_THRESHOLD: this.startupTuning.vadThreshold, VINXA_VAD_RELEASE: this.startupTuning.vadRelease
    } }
    // Keep the displayed configuration and restarted child processes aligned.
    this.manager = new SidecarManager({ runtime: speechRuntime, keepWarm: true, protocolVersion: 2,
      readyMs: 180000, healthMs:1000,
      ...(twoStage ? { finalizationMs: 60000 } : {}),
      onTranscript: (segment) => {
        if (this.bridge?.permitsTranscript(segment)) {
          send(ipcChannels.transcriptSegment, segment)
          this.emit({ type: 'transcript', segment })
        }
      },
      onStatus: (status) => {
        this.latestStatus = status
        if (this.publishStatus) cachedStatus = status
        send(ipcChannels.engineStatus, status)
        this.emit(status)
      },
      onError: (error) => { send(ipcChannels.errorRaised, error); this.emit(error) }
    })
  }

  get selectedModel(): string { return this.model }
  activate(): void { this.publishStatus = true; cachedStatus = this.latestStatus }
  deactivate(): void { this.publishStatus = false }
  async restore(): Promise<void> {
    this.shuttingDown = false
    if (!this.manager.ready) { this.initialization = undefined; this.initializationFailed = false; await this.initialize() }
  }
  get backgroundWorkAllowed(): boolean { return this.manager.ready || this.initializationFailed }
  get selectedLanguage(): string | null { return this.language }
  get configuration() {
    return { ...this.startupTuning, model: this.model, twoStage: this.twoStage,
      language: this.language === 'en-hi' ? 'hinglish' : this.language ?? 'auto', ready: this.manager.ready }
  }

  subscribe(listener: (event: SpeechServiceEvent) => void): () => void {
    this.listeners.add(listener)
    if (this.latestStatus) listener(this.latestStatus)
    return () => this.listeners.delete(listener)
  }

  private emit(event: SpeechServiceEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  initialize(): Promise<void> {
    if (this.shuttingDown) return Promise.reject(new Error('Speech service is closing'))
    this.initialization ??= this.manager.prewarm(this.model, this.language).catch(error => {
      this.initializationFailed = true
      throw error
    })
    return this.initialization
  }
  async restart():Promise<void>{
    if(this.shuttingDown||this.bridge?.active)throw new Error('Finish the current recording before restarting speech.')
    await this.manager.stop()
    this.initialization=undefined;this.initializationFailed=false
    await this.initialize()
  }

  createBridge(owner: RecordingOwner, window: SpeechWindow = this.target): RecordingSpeechBridge {
    if (this.bridge?.active || this.shuttingDown) throw new Error('Speech service is already owned or closing')
    const bridge = new RecordingSpeechBridge({
      start: async (session) => {
        if (this.bridge?.active && this.bridge !== bridge) throw new Error('Speech service has an active recording owner')
        await this.initialize()
        this.bridge = bridge
        this.target = window
        await this.manager.start(session)
      },
      sendFrame: (source, pcm, metadata) => this.manager.sendFrame(source, pcm, metadata),
      sourceEnd: (source, padding) => this.manager.sourceEnd(source, padding),
      pause: () => this.manager.pause(), resume: () => this.manager.resume(),
      stop: () => this.endRecording()
    }, owner)
    return bridge
  }

  private async endRecording(): Promise<void> {
    try { await this.manager.endSession() }
    catch {
      await this.manager.stop()
      this.initialization = undefined
      this.initializationFailed = false
      if (!this.shuttingDown) void this.initialize().catch(() => undefined)
      throw new SidecarOperationError('The session could not finish completely. Unfinalized words may be missing. Wait for local speech to become ready before starting another session.')
    }
  }

  beginShutdown(): void {
    this.shuttingDown = true
  }

  async shutdown(): Promise<void> {
    this.beginShutdown()
    await this.manager.stop()
  }
}

let appSpeech: SpeechService | undefined
export function getAppSpeech(): SpeechService | undefined { return appSpeech }
export function swapAppSpeech(value: SpeechService | undefined): void {
  if (appSpeech !== value) appSpeech?.deactivate()
  appSpeech = value
  value?.activate()
  setWarmBridgeFactory(value ? (owner, target) => value.createBridge(owner, target) : undefined)
}

export async function initializeAppSpeech(window: BrowserWindow, preference = 'default', fallbackBase = false): Promise<void> {
  let initializing: SpeechService | undefined
  try {
    if (!statusHandlerRegistered) {
      ipcMain.handle(ipcChannels.engineStatusGet, (event) => {
        if (window.isDestroyed() || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted engine status sender')
        return cachedStatus
      })
      statusHandlerRegistered = true
    }
    if (appSpeech) { initializing = appSpeech; await initializing.initialize(); return }
    const sourceRoot = process.env.VINXA_SIDECAR_SOURCE ?? app.getAppPath()
    const twoStage = fallbackBase || speechTuning(app.getPath('userData')).twoStage
    // applySpeechTuning has already resolved UI settings into absent environment
    // values. A legacy model stored with notes must not override this choice.
    const model = fallbackBase ? 'base' : twoStage ? 'base' : process.env.VINXA_SPEECH_MODEL || (preference === 'default' ? 'base.en' : preference)
    const runtime = resolveSidecarRuntime({ appPath: sourceRoot,
      resourcesPath: process.resourcesPath, packaged: app.isPackaged && !process.env.VINXA_SIDECAR_SOURCE },
      process.env.VINXA_SIDECAR_PYTHON, model)
    if (twoStage || preference !== 'default') {
      const path = installedSpeechModel(process.resourcesPath, model)
      if (!path) throw new Error('Selected speech model is no longer installed.')
      runtime.env = { ...runtime.env, VINXA_SPEECH_MODEL_PATH: path }
    }
    appSpeech = new SpeechService(runtime, window, model,
      resolveSpeechLanguage(model, process.env.VINXA_SPEECH_LANGUAGE ?? 'en'), twoStage)
    initializing = appSpeech
    setWarmBridgeFactory((owner, target) => appSpeech!.createBridge(owner, target))
    await appSpeech.initialize()
  } catch {
    if (initializing && appSpeech !== initializing) return
    if (!window.isDestroyed()) {
      const sessionId = randomUUID()
      cachedStatus = { type: 'status', sessionId, generation: 0, status: 'error' }
      window.webContents.send(ipcChannels.engineStatus, cachedStatus)
      window.webContents.send(ipcChannels.errorRaised, { type: 'error', sessionId, generation: 0,
        code: 'SPEECH_INITIALIZATION_FAILED', message: 'Local speech initialization failed. Check the runtime and cached model.', recoverable: false })
    }
  }
}
