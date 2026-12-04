import { browserTab } from './browser-tab'
import { app, BrowserWindow, desktopCapturer, ipcMain, session } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type { AudioFrameMetadata, AudioSourceName, RecordingConfig } from '../../shared/contracts'
import { sourceIds } from '../../shared/contracts'
import { ipcChannels } from '../../shared/ipc-channels'
import { audioFrameMetadataSchema, captureFinishedSchema, captureFrameDiagnosticsSchema } from '../../shared/schemas'
import { parseMicrophoneGain, validatePcmFrame } from '../../shared/pcm'
import { watchWindowsDefaultOutput } from './windows-output-monitor'
import type { WindowsOutputMonitor } from './windows-output-monitor'
import { speechDiagnostics } from '../speech-diagnostics'
import { discoverMeetingAudio, reconnectMeetingTarget } from './meeting-targets'
import { MeetingProcessCapture } from './meeting-process-capture'
import { publishMeetingAudio } from './meeting-audio-state'
import type { MeetingTarget } from '../../shared/meeting-audio'
import { vinxaMicrophone } from './microphone-state'
import { AudioQuality } from './quality'
import type { MicrophoneState } from '../../shared/microphone'

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  void promise.catch(() => undefined)
  return { promise, resolve, reject }
}

interface Source {
  name: AudioSourceName; window: BrowserWindow; ready: boolean; finished: boolean
  padding: number; sequence: number; nextSample?: number
  restarting?: boolean; ended?: ReturnType<typeof deferred>; started?: ReturnType<typeof deferred>
  micPolicyKey?: string
}
interface Run {
  sources: Source[]; partition: Electron.Session; ready: ReturnType<typeof deferred>
  done: ReturnType<typeof deferred>; monitor?: WindowsOutputMonitor
  monitorAbort?: AbortController
  stopping: boolean; cleaned: boolean; error?: string
  startupTimer?: ReturnType<typeof setTimeout>; stopTimer?: ReturnType<typeof setTimeout>
  stoppingPromise?: Promise<void>
  meeting?: MeetingProcessCapture; nativeSystem?: boolean; nativePadding?: number
  fallbackReady?: ReturnType<typeof deferred>
  outputRecovering?: boolean
  watchdog?:ReturnType<typeof setInterval>;nativeActive?:boolean; stopTab?: () => void
  micOff?: () => void; micCheckOff?: () => void
  micAcks?: Map<string, ReturnType<typeof deferred>>; micCheck?: (available: boolean) => void
}

export class RecordingCapture {
  private run?: Run
  private epoch = 0
  private generation = 0
  private config?: RecordingConfig
  private selectedMeeting?: MeetingTarget
  private gain = 0.75
  private padding: Partial<Record<AudioSourceName, number>> = {}
  private quality=new AudioQuality()
  private received=new Map<AudioSourceName,number>()

  constructor(
    private readonly deliverFrame: (source: AudioSourceName, pcm: Uint8Array, metadata: AudioFrameMetadata) => void | Promise<void>,
    private readonly level: (source: AudioSourceName, value: number) => void,
    private readonly failure: (message: string) => void,
    private readonly recovery?: {notice:(message:string)=>void;sourceLost:(source:AudioSourceName,padding:number)=>Promise<void>}
  ) {}
  private frame(source:AudioSourceName,pcm:Uint8Array,metadata:AudioFrameMetadata):void|Promise<void>{
    speechDiagnostics.record('capture_acquired',source,pcm.byteLength/2)
    this.received.set(source,performance.now())
    const notice=this.quality.inspect(source,pcm,source==='mic'?this.gain:1)
    if(notice)this.recovery?.notice(notice)
    return this.deliverFrame(source,pcm,metadata)
  }

  get finalPadding(): Partial<Record<AudioSourceName, number>> { return { ...this.padding } }
  selectMicrophone(deviceId:string):void{
    if(!this.config||this.run||!this.config.microphoneEnabled)throw new Error('Pause before selecting another microphone.')
    this.config={...this.config,microphoneDeviceId:deviceId}
  }

  async start(config: RecordingConfig, sessionStartMs = performance.now()): Promise<void> {
    if (this.run || this.config) throw new Error('Audio capture is already initialized.')
    this.config = config
    vinxaMicrophone.recording(true)
    this.epoch = sessionStartMs
    this.gain = config.microphoneEnabled ? parseMicrophoneGain(process.env.VINXA_MIC_GAIN) : 1
    await this.open()
  }

  async resume(): Promise<void> {
    if (!this.config || this.run) throw new Error('Audio capture cannot resume in this state.')
    vinxaMicrophone.recording(true)
    await this.open()
  }

  private async open(): Promise<void> {
    this.quality.reset();this.received.clear()
    const generation = this.generation
    const config = this.config!
    const tab = config.systemAudioEnabled && config.captureMode === 'tab'
    let target: MeetingTarget | undefined
    let fallbackReason = ''
    if (config.systemAudioEnabled && config.captureMode === 'meeting') {
      const discovery = await discoverMeetingAudio()
      if (generation !== this.generation) throw new Error('Capture startup was cancelled.')
      if (!discovery.supported) fallbackReason = discovery.reason
      else {
        target = discovery.candidates.find(candidate => candidate.id === config.meetingTargetId) ??
          (this.selectedMeeting ? reconnectMeetingTarget(this.selectedMeeting, discovery.candidates) : undefined)
        if (!target) throw new Error('Select the meeting app in Recording Setup. The previous app may have closed; refresh the list.')
        this.selectedMeeting = target
      }
    }
    this.padding = {}
    const names: AudioSourceName[] = []
    if (config.microphoneEnabled) names.push('mic')
    if (config.systemAudioEnabled) names.push('system')
    const run: Run = { sources: [], partition: session.defaultSession,
      ready: deferred(), done: deferred(), stopping: false, cleaned: false, nativeSystem: !!target || tab }
    this.run = run
    try {
      for (const name of names) run.sources.push(this.createSource(run, name))
      // The existing loopback window stays unloaded until fallback is needed. No device is opened.
      const dormant = target || tab ? run.sources.find(source => source.name === 'system') : undefined
      if (dormant) { dormant.ready = true; dormant.finished = true }
      run.partition.setPermissionCheckHandler((contents, permission, _origin, details) => {
        const source = run.sources.find((item) => !item.window.isDestroyed() && item.window.webContents === contents)
        return !!source && !run.stopping && !run.cleaned && (source.name === 'system'
          ? permission === 'display-capture' : permission === 'media' && details.mediaType === 'audio')
      })
      run.partition.setPermissionRequestHandler((contents, permission, callback, details) => {
        const source = run.sources.find((item) => !item.window.isDestroyed() && item.window.webContents === contents)
        callback(!!source && !run.stopping && !run.cleaned && (source.name === 'system'
          ? permission === 'display-capture' : permission === 'media' && 'mediaTypes' in details &&
            !!details.mediaTypes?.length && details.mediaTypes.every((type) => type === 'audio')))
      })
      run.partition.setDisplayMediaRequestHandler((request, callback) => {
        const source = run.sources.find((item) => item.name === 'system' && !item.window.isDestroyed() &&
          item.window.webContents.mainFrame === request.frame)
        if (!source || run.stopping || run.cleaned || !request.audioRequested || !request.videoRequested) { callback(null); return }
        void desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).then((screens) => {
          if (!run.stopping && !run.cleaned && screens[0]) callback({ video: screens[0], audio: 'loopback' })
          else callback(null)
        }).catch(() => callback(null))
      })

      ipcMain.handle(ipcChannels.captureClock, (event, clientSendMs: unknown) => {
        const mainReceiveMs = performance.now()
        this.authorize(run, event)
        if (typeof clientSendMs !== 'number' || !Number.isFinite(clientSendMs)) throw new Error('Invalid capture clock request.')
        return { mainReceiveMs, mainSendMs: performance.now(), sessionStartMs: this.epoch }
      })
      ipcMain.handle(ipcChannels.captureMicState, event => {
        if (this.authorize(run, event).name !== 'mic') throw new Error('Only microphone capture may request its gate.')
        return vinxaMicrophone.snapshot()
      })
      ipcMain.handle(ipcChannels.captureMicAck, (event, epoch: unknown, blocked: unknown) => {
        if (this.authorize(run, event).name !== 'mic' || !Number.isSafeInteger(epoch) || typeof blocked !== 'boolean') throw new Error('Invalid microphone gate acknowledgement.')
        run.micAcks?.get(`${epoch}:${blocked}`)?.resolve()
      })
      ipcMain.handle(ipcChannels.captureMicCheck, (event, available: unknown) => {
        if (this.authorize(run, event).name !== 'mic' || typeof available !== 'boolean') throw new Error('Invalid microphone availability response.')
        run.micCheck?.(available)
      })
      run.micAcks = new Map()
      run.micOff = vinxaMicrophone.bind(state => this.applyMicPolicy(run, state))
      run.micCheckOff = vinxaMicrophone.availabilityCheck(async () => {
        const source = run.sources.find(item => item.name === 'mic' && item.ready && !item.finished && !item.window.isDestroyed())
        if (!source || run.cleaned || run.stopping) return false
        return new Promise<boolean>(resolve => {
          const timer = setTimeout(() => { run.micCheck = undefined; resolve(false) }, 2000)
          run.micCheck = available => { clearTimeout(timer); run.micCheck = undefined; resolve(available) }
          source.window.webContents.send(ipcChannels.captureMicCheck)
        })
      })
      ipcMain.handle(ipcChannels.captureReady, async (event, deviceId?:unknown) => {
        const source = this.authorize(run, event)
        if (run.stopping || source.finished) return
        if(source.name==='mic'&&this.config&&typeof deviceId==='string'&&deviceId.length>0&&deviceId.length<=512)this.config={...this.config,microphoneDeviceId:deviceId}
        source.ready = true
        this.received.set(source.name,performance.now())
        if (source.name === 'mic') {
          vinxaMicrophone.available(true)
          await vinxaMicrophone.synchronize()
        }
        source.started?.resolve()
        if (source.name === 'system') run.fallbackReady?.resolve()
        if (run.sources.every((item) => item.ready || item.finished)) { clearTimeout(run.startupTimer); run.ready.resolve() }
      })
      ipcMain.handle(ipcChannels.captureFrame, (event, value: unknown, timing: unknown, diagnostics?: unknown) => {
        const receivedAt = performance.now()
        const source = this.authorize(run, event)
        if (source.name === 'mic' && (!timing || !vinxaMicrophone.accepts((timing as AudioFrameMetadata).micEpoch!))) return
        if (source.finished || run.error) throw new Error('Audio source has ended.')
        validatePcmFrame(value, sourceIds[source.name])
        const metadata = audioFrameMetadataSchema.parse(timing)
        if (metadata.sequence !== source.sequence || metadata.captureKind !== 'render-estimate' ||
          metadata.captureTimeMs === undefined || metadata.captureErrorMs === undefined || metadata.sampleCount !== 1600 ||
          (source.nextSample !== undefined && metadata.startSample < source.nextSample)) {
          throw new Error('Measured audio continuity was lost.')
        }
        // A forward acquisition-clock gap is recoverable. SidecarManager sends
        // its existing source-gap control before the new PCM; never renumber
        // these samples to hide missing time. Duplicates/overlaps remain fatal.
        if (source.nextSample !== undefined && metadata.startSample > source.nextSample) {
          speechDiagnostics.record('capture_clock_gap', source.name, metadata.startSample - source.nextSample)
        }
        const counters = diagnostics === undefined ? {} : captureFrameDiagnosticsSchema.parse(diagnostics)
        speechDiagnostics.record('capture_ipc_received', source.name, 1600, { ...counters,
          sequence: metadata.sequence!, startSample: metadata.startSample,
          frameAgeMs: Math.max(0, receivedAt - metadata.captureTimeMs) })
        source.sequence++
        source.nextSample = metadata.startSample + 1600
        const bytes = new Uint8Array(value)
        const samples = new DataView(value, 1)
        let energy = 0
        for (let index = 0; index < 1600; index++) energy += (samples.getInt16(index * 2, true) / 32768) ** 2
        this.level(source.name, Math.min(1, Math.sqrt(energy / 1600) * 4))
        const written = this.frame(source.name, bytes.subarray(1), metadata)
        speechDiagnostics.record('capture_ipc_handled', source.name, 1600, {
          sequence: metadata.sequence!, durationMs: performance.now() - receivedAt
        })
        return written
      })
      ipcMain.handle(ipcChannels.captureFinished, async (event, payload: unknown) => {
        const source = this.authorize(run, event)
        const result = captureFinishedSchema.parse(payload)
        source.finished = true
        source.ended?.resolve()
        source.padding = result.error ? 0 : result.paddedSamples
        if(this.recovery&&!run.stopping&&source.name==='mic'&&source.ready&&(run.nativeSystem||run.sources.some(other=>other.name==='system'&&other.ready&&!other.finished))&&
          result.error&&/mic audio track ended|Microphone was disconnected/i.test(result.error)){
          vinxaMicrophone.available(false)
          this.recovery.notice('Microphone disconnected. System audio continues. Reconnect the microphone, then Pause and Resume; or select another microphone in Settings while paused.')
          try{await this.recovery.sourceLost('mic',source.padding)}catch{this.recovery.notice('Vinxa Microphone could not be finalized. Remote audio continues.')}
        }
        else if (result.error && !source.restarting) this.failSource(run, source, result.error)
        else if (!run.stopping && !source.restarting) this.fail(run, 'An audio source ended unexpectedly. Start a new session.')
        if (run.stopping && run.sources.every((item) => item.finished)) run.done.resolve()
      })

      if (names.includes('system') && !target && !tab) {
        const script = app.isPackaged ? join(process.resourcesPath, 'audio/default-output.ps1')
          : join(__dirname, '../../resources/audio/default-output.ps1')
        run.monitorAbort = new AbortController()
        // Endpoint-change observation is advisory. PowerShell cold compilation
        // must not gate WASAPI acquisition or discard the meeting's first words.
        void watchWindowsDefaultOutput(script,
          () => this.recovery ? void recoverOutput('Windows default output changed. Reconnecting all-system audio.') : this.fail(run, 'Windows default output changed. Start a new session on the new output.'),
          () => { if (!run.cleaned) this.recovery?.notice('Output-device change monitoring stopped. Capture continues; Pause and Resume if you change output devices.') },
          run.monitorAbort.signal).then(async monitor => {
            if (run.cleaned) await monitor.stop()
            else run.monitor = monitor
          }).catch(() => {
            if (!run.cleaned) this.recovery?.notice('Output-device change monitoring is unavailable. Capture continues; Pause and Resume if you change output devices.')
          })
      }
      run.startupTimer = setTimeout(() => {
        const mic = run.sources.find(source => source.name === 'mic' && !source.ready && !source.finished)
        if (mic && run.sources.filter(source => source !== mic).every(source => source.ready || source.finished))
          this.failSource(run, mic, 'Vinxa Microphone startup timed out.')
        else this.fail(run, 'Audio startup timed out. Check audio permissions and devices.')
      }, 20000)
      const loadSource = (source: Source): Promise<void> => {
        const query: Record<string, string> = { source: source.name, micGain: String(source.name === 'mic' ? this.gain : 1) }
        if (source.name === 'mic') query.micPolicy = '1'
        if(this.recovery)query.liveDeviceRecovery='1'
        if (source.name === 'mic' && config.microphoneDeviceId) query.microphoneDeviceId = config.microphoneDeviceId
        if (process.env.VINXA_DIAGNOSTICS_DIR) query.diagnostics = '1'
        return process.env.ELECTRON_RENDERER_URL
          ? source.window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/capture/index.html?${new URLSearchParams(query)}`)
          : source.window.loadFile(join(__dirname, '../renderer/capture/index.html'), { query })
      }
      const watchFallbackOutput = (): void => {
        const script = app.isPackaged ? join(process.resourcesPath, 'audio/default-output.ps1') : join(__dirname, '../../resources/audio/default-output.ps1')
        run.monitorAbort?.abort()
        const controller = new AbortController()
        run.monitorAbort = controller
        void watchWindowsDefaultOutput(script, () => { void recoverOutput('Windows default output changed. Reconnecting all-system audio.') },
          () => { if (!run.cleaned) this.recovery?.notice('Windows output monitoring stopped. Pause and Resume to reconnect.') }, controller.signal)
          .then(async monitor => {
            if (run.stopping || run.cleaned || controller.signal.aborted) await monitor.stop()
            else run.monitor = monitor
          }).catch(() => {
            if (!run.cleaned && !controller.signal.aborted) this.recovery?.notice('Output-device change monitoring is unavailable. Capture continues; Pause and Resume if you change output devices.')
          })
      }
      const recoverOutput = async (message: string): Promise<void> => {
        if (run.stopping || run.cleaned || run.outputRecovering || run.nativeSystem) return
        run.outputRecovering = true
        this.recovery?.notice(message)
        try {
          await run.monitor?.stop()
          const previous = run.sources.find(source => source.name === 'system')!
          previous.restarting = true
          if (!previous.finished) {
            previous.window.webContents.send(ipcChannels.captureStop)
            await this.withTimeout(previous.ended!.promise, 4000)
          }
          if (!previous.window.isDestroyed()) previous.window.destroy()
          if (run.stopping || run.cleaned) return
          const replacement = this.createSource(run, 'system')
          run.sources[run.sources.indexOf(previous)] = replacement
          await loadSource(replacement)
          await this.withTimeout(replacement.started!.promise, 20000)
          if (run.stopping || run.cleaned) return
          await watchFallbackOutput()
        } catch { if (!run.stopping && !run.cleaned) this.fail(run, 'All-system audio could not reconnect after an output-device change.') }
        finally { run.outputRecovering = false }
      }
      await Promise.all(run.sources.filter(source => source !== dormant).map(loadSource))
      if (run.sources.every(source => source.ready)) { clearTimeout(run.startupTimer); run.ready.resolve() }
      if (tab) {
        await browserTab.connection()
        run.stopTab = browserTab.start(this.epoch, (pcm, metadata) => {
          if (run.stopping || run.cleaned) return
          let sum = 0; const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
          for (let i = 0; i < 1600; i++) sum += (data.getInt16(i * 2, true) / 32768) ** 2
          this.level('system', Math.sqrt(sum))
          publishMeetingAudio({state:'capturing', label:'Browser tab', message:'Recording only your selected browser tab.'})
          return this.frame('system', pcm, metadata)
        }, message => { publishMeetingAudio({state:'waiting', label:'Browser tab', message}); this.recovery?.notice(message) })
      }
      if (target) {
        run.meeting = new MeetingProcessCapture(target, this.epoch, {
          frame: (pcm, metadata) => this.frame('system', pcm, metadata),
          level: value => this.level('system', value),
          status: value=>{if(value.state==='capturing'&&!run.nativeActive)this.received.set('system',performance.now());run.nativeActive=value.state==='capturing';publishMeetingAudio(value)},
          failure: message => this.fail(run, message),
          selected: selected => { this.selectedMeeting = selected },
          fallback: async message => {
            if (run.stopping || run.cleaned || !dormant) return
            run.nativeSystem = false
            publishMeetingAudio({ state: 'fallback', label: 'All system audio', message })
            this.recovery?.notice(message)
            dormant.finished = false; dormant.ready = false
            run.fallbackReady = deferred()
            const timeout = setTimeout(() => run.fallbackReady?.reject(new Error('All-system fallback startup timed out.')), 20000)
            try { await loadSource(dormant); await run.fallbackReady.promise; await watchFallbackOutput() }
            finally { clearTimeout(timeout) }
          }
        })
        await run.meeting.start()
      } else if (config.systemAudioEnabled) {
        publishMeetingAudio({ state: fallbackReason ? 'fallback' : 'capturing', label: 'All system audio',
          message: fallbackReason ? `${fallbackReason} Capturing ALL system audio, including other apps.` : 'Capturing: All system audio' })
      }
      await run.ready.promise
      const started=performance.now()
      run.watchdog=setInterval(()=>{
        if(run.stopping||run.cleaned||run.error)return
        const now=performance.now()
        for(const source of run.sources){
          if(!source.ready||source.finished||source.restarting)continue
          if(source.name==='mic'){
            const mic=vinxaMicrophone.snapshot()
            if(mic.micMuted||mic.blocked||!mic.micCaptureAvailable)continue
          }
          if(now-(this.received.get(source.name)??started)>2500)this.failSource(run,source,`${source.name==='mic'?'Microphone':'System audio'} capture stopped delivering frames. Reconnect or Pause/Resume; no healthy capture is claimed.`)
        }
        if(run.nativeSystem&&run.nativeActive&&now-(this.received.get('system')??started)>2500)this.fail(run,'Meeting capture stopped delivering audio frames. Saved audio is retained; restart capture.')
      },250)
      run.watchdog.unref()
    } catch (error) {
      await this.cleanup(run)
      if (this.run === run) this.run = undefined
      throw error
    }
  }

  async stop(): Promise<void> {
    this.generation++
    const run = this.run
    if (!run) return
    run.stoppingPromise ??= (async () => {
      run.stopping = true
      run.stopTab?.()
      clearTimeout(run.startupTimer)
      try {
        for (const source of run.sources) {
          if (!source.finished && !source.window.isDestroyed()) source.window.webContents.send(ipcChannels.captureStop)
        }
        if (run.sources.every((source) => source.finished)) run.done.resolve()
        run.stopTimer = setTimeout(() => run.done.reject(new Error('Audio capture did not stop cleanly.')), 4000)
        run.nativePadding = await run.meeting?.stop()
        await run.done.promise
        this.padding = Object.fromEntries(run.sources.map((source) => [source.name, source.padding]))
        if (run.nativeSystem) this.padding.system = run.nativePadding ?? 0
        if (run.error) throw new Error(run.error)
      } finally {
        await this.cleanup(run)
        if (this.run === run) this.run = undefined
      }
    })()
    return run.stoppingPromise
  }

  async abort(): Promise<void> {
    this.generation++
    const run = this.run
    if (!run) { vinxaMicrophone.recording(false); return }
    run.error ??= 'Audio capture was interrupted.'
    run.ready.reject(new Error(run.error))
    run.done.resolve()
    const closed = this.cleanup(run)
    this.run = undefined
    await closed
  }

  private authorize(run: Run, event: IpcMainInvokeEvent): Source {
    const source = run.sources.find((item) => !item.window.isDestroyed() && item.window.webContents.mainFrame === event.senderFrame)
    if (run.cleaned || this.run !== run || !source) throw new Error('Untrusted audio capture sender.')
    return source
  }

  private createSource(run: Run, name: AudioSourceName): Source {
    const source: Source = { name, ready: false, finished: false, padding: 0, sequence: 0, ended: deferred(), started: deferred(),
      window: new BrowserWindow({ show: false, webPreferences: {
        session: run.partition, contextIsolation: true, sandbox: true, nodeIntegration: false,
        backgroundThrottling: false, preload: join(__dirname, '../preload/index.js')
      } }) }
    source.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    source.window.webContents.on('will-navigate', event => event.preventDefault())
    source.window.webContents.on('render-process-gone', () => this.failSource(run, source, `${name} capture process stopped. Start a new session.`))
    source.window.webContents.on('preload-error', () => this.failSource(run, source, 'The capture bridge could not load. Rebuild and restart Vinxa.'))
    let navigated = false
    source.window.webContents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
      if (!mainFrame) return
      if (navigated) this.failSource(run, source, 'An audio capture page reloaded. Start a new session.')
      navigated = true
    })
    return source
  }

  private async applyMicPolicy(run: Run, state: MicrophoneState): Promise<void> {
    this.received.set('mic',performance.now())
    const source = run.sources.find(item => item.name === 'mic')
    if (!source || !source.ready || source.finished || run.cleaned || source.window.isDestroyed()) return
    const key = `${state.epoch}:${state.blocked}`
    if (source.micPolicyKey !== `${key}:${state.micCaptureAvailable}`) {
      source.sequence = 0; source.micPolicyKey = `${key}:${state.micCaptureAvailable}`
    }
    const pending = run.micAcks!.get(key) ?? deferred()
    run.micAcks!.set(key, pending)
    source.window.webContents.send(ipcChannels.captureMicState, state)
    try { await this.withTimeout(pending.promise, 2000) }
    catch { this.failSource(run, source, 'Vinxa Microphone gate did not acknowledge. Remote audio continues.'); throw new Error('Vinxa Microphone capture is unavailable.') }
    finally { if (run.micAcks?.get(key) === pending) run.micAcks.delete(key) }
  }

  private failSource(run: Run, source: Source, message: string): void {
    if (run.cleaned || run.stopping) return
    if (source.name !== 'mic') { this.fail(run, message); return }
    source.ready = false
    vinxaMicrophone.available(false)
    run.micAcks?.forEach(ack => ack.resolve())
    source.finished = true; source.padding = 0; source.ended?.resolve()
    if (!source.window.isDestroyed()) source.window.destroy()
    this.level('mic', 0)
    this.recovery?.notice(`${message} Vinxa Microphone is unavailable. Remote audio continues; reconnect, then Pause and Resume.`)
    if (run.sources.every(item => item.ready || item.finished)) { clearTimeout(run.startupTimer); run.ready.resolve() }
  }

  private async withTimeout(operation: Promise<void>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try { await Promise.race([operation, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Audio recovery timed out.')), ms) })]) }
    finally { clearTimeout(timer) }
  }

  private fail(run: Run, message: string): void {
    if (run.cleaned || run.error) return
    run.error = message
    run.ready.reject(new Error(message))
    this.failure(message)
  }

  private async cleanup(run: Run): Promise<void> {
    clearInterval(run.watchdog)
    if (run.cleaned) return
    run.cleaned = true
    run.stopTab?.()
    run.micOff?.(); run.micCheckOff?.(); run.micCheck?.(false)
    run.micAcks?.forEach(ack => ack.resolve())
    run.fallbackReady?.reject(new Error('Capture stopped.'))
    run.monitorAbort?.abort()
    clearTimeout(run.startupTimer); clearTimeout(run.stopTimer)
    for (const source of run.sources) if (!source.window.isDestroyed()) source.window.destroy()
    for (const channel of [ipcChannels.captureClock, ipcChannels.captureReady, ipcChannels.captureFrame, ipcChannels.captureFinished,
      ipcChannels.captureMicState, ipcChannels.captureMicAck, ipcChannels.captureMicCheck]) ipcMain.removeHandler(channel)
    run.partition.setPermissionCheckHandler(()=>false)
    run.partition.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
    run.partition.setDisplayMediaRequestHandler(null)
    await run.meeting?.stop()
    await run.monitor?.stop()
    vinxaMicrophone.available(false, false); vinxaMicrophone.recording(false)
    publishMeetingAudio({ state: 'stopped', label: '', message: 'No meeting audio capture' })
  }
}
