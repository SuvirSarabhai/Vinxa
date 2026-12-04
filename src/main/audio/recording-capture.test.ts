import { afterEach, describe, expect, it, vi } from 'vitest'
import { ipcChannels } from '../../shared/ipc-channels'

const fake = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), windows: [] as any[],
  permission: null as any, changed: undefined as (() => void) | undefined, monitorStop: vi.fn().mockResolvedValue(undefined),
  discover: vi.fn(), native: undefined as any, nativeTarget: undefined as any, nativeStart: vi.fn(), nativeStop: vi.fn() }))
vi.mock('./meeting-targets', async importOriginal => ({ ...await importOriginal<typeof import('./meeting-targets')>(),
  discoverMeetingAudio: (...args: any[]) => fake.discover(...args) }))
vi.mock('./meeting-process-capture', () => ({ MeetingProcessCapture: class {
  constructor(target: unknown, _epoch: unknown, callbacks: unknown) { fake.native = callbacks; fake.nativeTarget = target }
  start = fake.nativeStart
  stop = fake.nativeStop
} }))
vi.mock('./windows-output-monitor', () => ({ watchWindowsDefaultOutput: vi.fn(async (_path: string, changed: () => void) => {
  fake.changed = changed
  return { stop: fake.monitorStop }
}) }))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: { handle: (name: string, handler: any) => fake.handlers.set(name, handler), removeHandler: (name: string) => fake.handlers.delete(name) },
  desktopCapturer: { getSources: vi.fn().mockResolvedValue([{ id: 'screen' }]) },
  session: { defaultSession: { setPermissionCheckHandler: (handler: any) => { fake.permission = handler },
    setPermissionRequestHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn() } },
  BrowserWindow: class {
    destroyed = false
    frame = {}
    webContents = { mainFrame: this.frame, on: vi.fn(), setWindowOpenHandler: vi.fn(),
      send: vi.fn((channel: string, payload: any) => queueMicrotask(() => {
        if (channel === ipcChannels.captureMicState) fake.handlers.get(ipcChannels.captureMicAck)?.({ senderFrame: this.frame }, payload.epoch, payload.blocked)
        else if (channel === ipcChannels.captureMicCheck) fake.handlers.get(ipcChannels.captureMicCheck)?.({ senderFrame: this.frame }, true)
        else if (channel === ipcChannels.captureStop) fake.handlers.get(ipcChannels.captureFinished)?.({ senderFrame: this.frame }, { error: null, paddedSamples: 12 })
      })) }
    loadFile = vi.fn(async () => { await fake.handlers.get(ipcChannels.captureReady)!({ senderFrame: this.frame }) })
    loadURL = this.loadFile
    isDestroyed = () => this.destroyed
    destroy = () => { this.destroyed = true }
    constructor() { fake.windows.push(this) }
  }
}))

import { RecordingCapture } from './recording-capture'
import { browserTab } from './browser-tab'
import { vinxaMicrophone } from './microphone-state'
import { watchWindowsDefaultOutput } from './windows-output-monitor'
let capture: RecordingCapture | undefined
afterEach(async () => {
  await capture?.abort()
  browserTab.close()
  await vinxaMicrophone.setMicMuted(false)
  capture = undefined
  fake.handlers.clear(); fake.windows.length = 0; fake.changed = undefined
  vi.clearAllMocks(); vi.unstubAllEnvs()
})

describe('production capture coordinator', () => {
  it('starts tab mode without opening system loopback and rejects frames after pause/stop', async () => {
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    await capture.start({title:'One tab',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null,captureMode:'tab'})
    expect(fake.windows[0].loadFile).not.toHaveBeenCalled()
    expect(fake.nativeStart).not.toHaveBeenCalled()
    const url = new URL(await browserTab.connection()), headers = {Authorization:'Bearer '+url.hash.slice(1)}
    const state = await (await fetch(url.origin+'/status',{headers})).json()
    const post = () => fetch(url.origin+'/audio',{method:'POST',headers:{...headers,'X-Session':state.session,'X-Sequence':'0'},body:Buffer.alloc(3200)})
    expect((await post()).status).toBe(204)
    expect(frame).toHaveBeenCalledWith('system',expect.any(Uint8Array),expect.objectContaining({sampleCount:1600}))
    await capture.stop()
    expect((await post()).status).toBe(409)
  })
  it('starts all-system audio with no meeting or active application discovery', async () => {
    fake.discover.mockRejectedValue(new Error('No meeting apps'))
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    await capture.start({title:'Any audio',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null,captureMode:'system'})
    expect(fake.discover).not.toHaveBeenCalled()
    expect(fake.nativeStart).not.toHaveBeenCalled()
    expect(fake.windows[0].loadFile).toHaveBeenCalledOnce()
    await capture.stop()
  })

  it('keeps meeting fallback capture running while the output watcher prepares and aborts that watcher on stop', async () => {
    const target = { id: 'zoom.exe:123:10', pid: 123, name: 'zoom.exe', label: 'Zoom', title: 'Zoom', active: true, dedicated: false }
    fake.discover.mockResolvedValue({ supported: true, candidates: [target] })
    fake.nativeStart.mockResolvedValue(undefined); fake.nativeStop.mockResolvedValue(0)
    let signal: AbortSignal | undefined
    vi.mocked(watchWindowsDefaultOutput).mockImplementationOnce((_path, _changed, _failed, abort) => {
      signal = abort
      return new Promise(() => {})
    })
    capture = new RecordingCapture(vi.fn(), vi.fn(), vi.fn(), { notice: vi.fn(), sourceLost: vi.fn() })
    await capture.start({ title: 'Fallback startup', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'meeting', meetingTargetId: target.id })
    await fake.native.fallback('Capturing ALL system audio')
    expect(fake.windows[0].loadFile).toHaveBeenCalledOnce()
    expect(signal?.aborted).toBe(false)
    await capture.stop()
    expect(signal?.aborted).toBe(true)
  })
  it('marks any microphone failure unavailable without changing mute choice or ending Remote', async () => {
    await vinxaMicrophone.setMicMuted(true)
    const frame = vi.fn(), failure = vi.fn(), notice = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), failure, { notice, sourceLost: vi.fn() })
    await capture.start({ title: 'Device failure', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null })
    await fake.handlers.get(ipcChannels.captureFinished)!({ senderFrame: fake.windows[0].frame }, { error: 'Microphone startup failed', paddedSamples: 0 })
    expect(vinxaMicrophone.snapshot()).toMatchObject({ micMuted: true, micCaptureAvailable: false, recordingActive: true })
    const remote = new ArrayBuffer(3201); new Uint8Array(remote)[0] = 1
    fake.handlers.get(ipcChannels.captureFrame)!({ senderFrame: fake.windows[1].frame }, remote,
      { sequence: 0, startSample: 1600, sampleCount: 1600, captureTimeMs: 100, captureErrorMs: 1, captureKind: 'render-estimate' })
    expect(frame).toHaveBeenCalledWith('system', expect.any(Uint8Array), expect.any(Object))
    expect(failure).not.toHaveBeenCalled(); expect(notice).toHaveBeenCalledWith(expect.stringContaining('Remote audio continues'))
  })
  it('rejects muted and stale Local epochs before the frame sink while Remote continues, and resumes without duplicate packets', async () => {
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    await capture.start({ title: 'Mute', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null })
    const old = vinxaMicrophone.snapshot().epoch
    const deliver = (source: number, sequence: number, startSample: number, epoch = vinxaMicrophone.snapshot().epoch) => {
      const pcm = new ArrayBuffer(3201); new Uint8Array(pcm)[0] = source
      return fake.handlers.get(ipcChannels.captureFrame)!({ senderFrame: fake.windows[source].frame }, pcm,
        { micEpoch: epoch, sequence, startSample, sampleCount: 1600, captureTimeMs: startSample / 16, captureErrorMs: 1, captureKind: 'render-estimate' })
    }
    deliver(0, 0, 0)
    await vinxaMicrophone.setMicMuted(true)
    deliver(0, 1, 1600, old); deliver(0, 0, 3200)
    deliver(1, 0, 0)
    expect(frame.mock.calls.map(call => call[0])).toEqual(['mic', 'system'])
    await vinxaMicrophone.setMicMuted(false)
    deliver(0, 1, 4800, old); deliver(0, 0, 6400)
    expect(frame.mock.calls.map(call => [call[0], call[2].startSample])).toEqual([['mic', 0], ['system', 0], ['mic', 6400]])
    await capture.stop()
  })
  it('keeps the exact mic path and the original Remote frame sink when meeting capture is selected', async () => {
    const target = { id: 'ms-teams.exe:123:10', pid: 123, name: 'ms-teams.exe', label: 'Teams', title: 'Teams', active: true, dedicated: false }
    fake.discover.mockResolvedValue({ supported: true, candidates: [target] })
    fake.nativeStart.mockResolvedValue(undefined); fake.nativeStop.mockResolvedValue(800)
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    expect(fake.nativeStart).not.toHaveBeenCalled()
    await capture.start({ title: 'Meeting only', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: 'original', captureMode: 'meeting', meetingTargetId: target.id }, 100)
    expect(fake.windows[0].loadFile.mock.calls[0][1].query.microphoneDeviceId).toBe('original')
    expect(fake.windows[1].loadFile).not.toHaveBeenCalled()
    const metadata = { sequence: 0, startSample: 1600, sampleCount: 1600, captureKind: 'render-estimate', captureTimeMs: 200, captureErrorMs: 1 }
    const pcm = new Uint8Array(3200)
    fake.native.frame(pcm, metadata)
    expect(frame).toHaveBeenCalledExactlyOnceWith('system', pcm, metadata)
    await capture.stop()
    expect(capture.finalPadding).toEqual({ mic: 12, system: 800 })
    expect(fake.nativeStop).toHaveBeenCalled()
    const restarted = { ...target, id: 'ms-teams.exe:456:20', pid: 456 }
    fake.discover.mockResolvedValue({ supported: true, candidates: [restarted] })
    await capture.resume()
    expect(fake.nativeTarget).toEqual(restarted)
    await capture.stop()
  })
  it('loads all-system fallback on helper failure and reports its active method', async () => {
    const target = { id: 'zoom.exe:123:10', pid: 123, name: 'zoom.exe', label: 'Zoom', title: 'Zoom', active: true, dedicated: false }
    fake.discover.mockResolvedValue({ supported: true, candidates: [target] })
    fake.nativeStart.mockResolvedValue(undefined); fake.nativeStop.mockResolvedValue(0)
    const notice = vi.fn()
    capture = new RecordingCapture(vi.fn(), vi.fn(), vi.fn(), { notice, sourceLost: vi.fn() })
    await capture.start({ title: 'Fallback', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'meeting', meetingTargetId: target.id })
    expect(fake.windows[0].loadFile).not.toHaveBeenCalled()
    await fake.native.fallback('Capturing ALL system audio')
    expect(fake.windows[0].loadFile).toHaveBeenCalledOnce(); expect(notice).toHaveBeenCalledWith('Capturing ALL system audio')
    await capture.stop()
  })
  it('safely uses all-system fallback on unsupported Windows and requires an explicit meeting target otherwise', async () => {
    fake.discover.mockResolvedValue({ supported: false, reason: 'Requires Windows build 20348', candidates: [] })
    capture = new RecordingCapture(vi.fn(), vi.fn(), vi.fn())
    await capture.start({ title: 'Old Windows', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'meeting' })
    expect(fake.windows[0].loadFile).toHaveBeenCalledOnce(); expect(fake.nativeStart).not.toHaveBeenCalled()
    await capture.stop(); capture = new RecordingCapture(vi.fn(), vi.fn(), vi.fn())
    fake.discover.mockResolvedValue({ supported: true, candidates: [] })
    await expect(capture.start({ title: 'Ambiguous', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'meeting' })).rejects.toThrow('Select the meeting app')
    expect(fake.nativeStart).not.toHaveBeenCalled()
  })
  it('starts capture while the optional output watcher is preparing and cancels it on abort', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    let signal: AbortSignal | undefined
    vi.mocked(watchWindowsDefaultOutput).mockImplementationOnce((_path, _changed, _failed, abort) => {
      signal = abort
      return new Promise(() => {})
    })
    const failure = vi.fn(), notice = vi.fn()
    capture = new RecordingCapture(vi.fn(), vi.fn(), failure, { notice, sourceLost: vi.fn() })
    await capture.start({ title: 'Cold startup', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null })
    expect(fake.windows.every(window => window.loadFile.mock.calls.length === 1)).toBe(true)
    expect(failure).not.toHaveBeenCalled()
    await capture.abort()
    expect(signal?.aborted).toBe(true)
  })
  it('warns without aborting capture when output monitoring times out', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    vi.mocked(watchWindowsDefaultOutput).mockRejectedValueOnce(new Error('Windows output monitor startup timed out'))
    const failure = vi.fn(), notice = vi.fn()
    capture = new RecordingCapture(vi.fn(), vi.fn(), failure, { notice, sourceLost: vi.fn() })
    await capture.start({ title: 'Cold startup', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null })
    expect(failure).not.toHaveBeenCalled()
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('Capture continues'))
    await capture.stop()
  })
  it('keeps system audio after mic loss, finalizes the lost source, and supports an explicit replacement on the same timeline',async()=>{
    vi.stubEnv('ELECTRON_RENDERER_URL','')
    const frame=vi.fn(),failure=vi.fn(),notice=vi.fn(),sourceLost=vi.fn().mockResolvedValue(undefined)
    capture=new RecordingCapture(frame,vi.fn(),failure,{notice,sourceLost})
    await capture.start({title:'Devices',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:'original'},100)
    await fake.handlers.get(ipcChannels.captureFinished)!({senderFrame:fake.windows[0].frame},{error:'mic audio track ended',paddedSamples:0})
    expect(sourceLost).toHaveBeenCalledExactlyOnceWith('mic',0)
    const system=new ArrayBuffer(3201);new Uint8Array(system)[0]=1
    fake.handlers.get(ipcChannels.captureFrame)!({senderFrame:fake.windows[1].frame},system,{sequence:0,startSample:16000,captureTimeMs:1100,captureErrorMs:1,sampleCount:1600,captureKind:'render-estimate'})
    expect(frame).toHaveBeenCalled();expect(failure).not.toHaveBeenCalled();expect(notice).toHaveBeenCalledWith(expect.stringContaining('System audio continues'))
    fake.changed!();expect(notice).toHaveBeenCalledWith(expect.stringContaining('default output changed'));expect(failure).not.toHaveBeenCalled()
    expect(()=>capture!.selectMicrophone('replacement')).toThrow('Pause')
    await capture.stop();capture.selectMicrophone('replacement');await capture.resume()
    expect(fake.windows[2].loadFile.mock.calls[0][1].query.microphoneDeviceId).toBe('replacement')
    expect(fake.handlers.get(ipcChannels.captureClock)!({senderFrame:fake.windows[2].frame},0).sessionStartMs).toBe(100)
    expect(fake.windows.slice(0,2).every(window=>window.destroyed)).toBe(true)
    await capture.stop()
  })
  it('passes forward acquisition gaps to speech but rejects overlapping or skipped-sequence packets', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    await capture.start({ title: 'Meeting', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, 100)
    const sender = { senderFrame: fake.windows[0].frame }
    const deliver = (sequence: number, startSample: number) => fake.handlers.get(ipcChannels.captureFrame)!(
      sender, new ArrayBuffer(3201), { micEpoch: vinxaMicrophone.snapshot().epoch, sequence, startSample, captureTimeMs: 100 + startSample / 16,
        captureErrorMs: 1, sampleCount: 1600, captureKind: 'render-estimate' })
    deliver(0, 0)
    deliver(1, 16000)
    deliver(2, 17600)
    expect(frame.mock.calls.map((call) => call[2].startSample)).toEqual([0, 16000, 17600])
    expect(() => deliver(3, 17600)).toThrow('continuity')
    expect(() => deliver(5, 20000)).toThrow('continuity')
    await capture.stop()
  })
  it('recreates microphone capture over repeated pauses with fresh sequences and the original session clock', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    const delivered = vi.fn()
    const failed = vi.fn()
    capture = new RecordingCapture(delivered, vi.fn(), failed)
    await capture.start({ title: 'Meeting', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, 100)
    for (let cycle = 0; cycle < 5; cycle++) {
      const sender = { senderFrame: fake.windows[cycle].frame }
      expect(fake.handlers.get(ipcChannels.captureClock)!(sender, 10).sessionStartMs).toBe(100)
      fake.handlers.get(ipcChannels.captureFrame)!(sender, new ArrayBuffer(3201), {
        micEpoch: vinxaMicrophone.snapshot().epoch, sequence: 0, startSample: cycle * 32000, captureTimeMs: 100 + cycle * 2000,
        captureErrorMs: 1, sampleCount: 1600, captureKind: 'render-estimate'
      })
      await capture.stop()
      expect(fake.handlers.size).toBe(0)
      if (cycle < 4) {
        await capture.resume()
        expect(() => fake.handlers.get(ipcChannels.captureFrame)!(sender, new ArrayBuffer(3201))).toThrow('Untrusted')
      }
    }
    expect(delivered).toHaveBeenCalledTimes(5)
    expect(failed).not.toHaveBeenCalled()
    expect(fake.windows.every((window) => window.destroyed)).toBe(true)
  })
  it('binds measured PCM to its source, preserves the epoch across resume, and rejects old senders', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    vi.stubEnv('VINXA_MIC_GAIN', '0.75')
    const frame = vi.fn()
    capture = new RecordingCapture(frame, vi.fn(), vi.fn())
    expect(fake.windows).toHaveLength(0)
    await capture.start({ title: 'Meeting', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: 'selected' })
    const sender = { senderFrame: fake.windows[0].frame }
    const epoch = fake.handlers.get(ipcChannels.captureClock)!(sender, 10).sessionStartMs
    expect(fake.windows[0].loadFile.mock.calls[0][1].query.microphoneDeviceId).toBe('selected')
    const mic = new ArrayBuffer(3201)
    const metadata = { micEpoch: vinxaMicrophone.snapshot().epoch, sequence: 0, startSample: 0, captureTimeMs: 10, captureErrorMs: 1, sampleCount: 1600, captureKind: 'render-estimate' }
    fake.handlers.get(ipcChannels.captureFrame)!(sender, mic, metadata)
    expect(frame.mock.calls[0][1]).toHaveLength(3200)
    expect(() => fake.handlers.get(ipcChannels.captureFrame)!(sender, mic, metadata)).toThrow('continuity')
    const wrong = new ArrayBuffer(3201)
    new Uint8Array(wrong)[0] = 1
    expect(() => fake.handlers.get(ipcChannels.captureFrame)!(sender, wrong, { ...metadata, sequence: 1, startSample: 1600 })).toThrow('source')
    await capture.stop()
    expect(capture.finalPadding).toEqual({ mic: 12 })
    await capture.resume()
    const newSender = { senderFrame: fake.windows[1].frame }
    expect(fake.handlers.get(ipcChannels.captureClock)!(newSender, 10).sessionStartMs).toBe(epoch)
    expect(() => fake.handlers.get(ipcChannels.captureClock)!(sender, 10)).toThrow('Untrusted')
    await capture.stop()
    expect(fake.handlers.size).toBe(0)
    expect(fake.windows.every((window) => window.destroyed)).toBe(true)
  })

  it('denies unrelated renderers and surfaces Windows output changes', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', '')
    const failure = vi.fn()
    capture = new RecordingCapture(vi.fn(), vi.fn(), failure)
    await capture.start({ title: 'Meeting', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null })
    expect(fake.permission({}, 'display-capture', '', {})).toBe(false)
    expect(fake.permission(fake.windows[0].webContents, 'media', '', { mediaType: 'audio' })).toBe(false)
    fake.changed!()
    expect(failure).toHaveBeenCalledWith(expect.stringContaining('default output changed'))
    await capture.abort()
    expect(fake.monitorStop).toHaveBeenCalled()
  })
})
