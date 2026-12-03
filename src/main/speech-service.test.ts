import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ipcChannels } from '../shared/ipc-channels'

const fake = vi.hoisted(() => ({ managers: [] as any[], failRuntime: false, twoStage: false,
  handlers: new Map<string, any>() }))
vi.mock('./phase5/speech', () => ({ speechTuning: () => ({ twoStage: fake.twoStage }) }))
vi.mock('electron', () => ({ app: { getAppPath: () => 'D:/test', getPath: () => 'D:/test', isPackaged: false },
  ipcMain: { handle: (name: string, fn: any) => fake.handlers.set(name, fn) } }))
vi.mock('./sidecar-manager', () => ({
  installedSpeechModel: (_root: string, model: string) => 'D:/models/' + model,
  SidecarOperationError: class extends Error {},
  resolveSidecarRuntime: () => { if (fake.failRuntime) throw new Error('private-init-string'); return { command: 'test' } },
  SidecarManager: class {
    ready = true
    prewarm = vi.fn().mockResolvedValue(undefined)
    start = vi.fn().mockResolvedValue(undefined)
    stop = vi.fn().mockResolvedValue(undefined)
    endSession = vi.fn().mockResolvedValue(undefined)
    sourceEnd = vi.fn().mockResolvedValue(undefined)
    pause = vi.fn().mockResolvedValue(undefined)
    resume = vi.fn().mockResolvedValue(undefined)
    sendFrame = vi.fn().mockReturnValue(true)
    constructor(readonly options: any) { fake.managers.push(this) }
  }
}))
beforeEach(() => { vi.resetModules(); fake.managers.length = 0; fake.failRuntime = false; fake.twoStage = false; fake.handlers.clear() })
afterEach(() => vi.unstubAllEnvs())

it('ignores a retired service status after a live settings swap', async () => {
  const service = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  await service.initializeAppSpeech(window)
  const next = new service.SpeechService({command:'test',args:[]}, window)
  service.swapAppSpeech(next)
  window.webContents.send.mockClear()
  fake.managers[0].options.onStatus({type:'status',sessionId:randomUUID(),generation:0,status:'stopped'})
  expect(window.webContents.send).not.toHaveBeenCalled()
  fake.managers[1].options.onStatus({type:'status',sessionId:randomUUID(),generation:0,status:'ready'})
  expect(window.webContents.send).toHaveBeenCalledOnce()
})

it('does not let the legacy notes model override resolved speech preferences', async () => {
  vi.stubEnv('VINXA_SPEECH_MODEL', 'base')
  vi.stubEnv('VINXA_SPEECH_LANGUAGE', 'hinglish')
  const service = await import('./speech-service')
  await service.initializeAppSpeech({ isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any, 'small')
  expect(service.getAppSpeech()?.configuration).toMatchObject({ model: 'base', language: 'hinglish', twoStage: false })
})

it('uses multilingual base and beam one in two-stage mode despite a saved or environment small preference', async () => {
  fake.twoStage = true
  vi.stubEnv('VINXA_SPEECH_MODEL', 'small')
  vi.stubEnv('VINXA_SPEECH_MODEL_PATH', 'D:/models/small')
  vi.stubEnv('VINXA_BEAM_SIZE', '5')
  vi.stubEnv('VINXA_SPEECH_LANGUAGE', 'hinglish')
  const service = await import('./speech-service')
  await service.initializeAppSpeech({ isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any, 'small')
  expect(service.getAppSpeech()?.configuration).toMatchObject({ model: 'base', twoStage: true, beamSize: '1', language: 'hinglish' })
  expect(fake.managers[0].prewarm).toHaveBeenCalledWith('base', 'en-hi')
  expect(fake.managers[0].options.runtime.env.VINXA_SPEECH_MODEL_PATH).toBe('D:/models/base')
  expect(fake.managers[0].options.runtime.env.VINXA_POST_RECORDING_REFINEMENT).toBe('1')
  expect(fake.managers[0].options.runtime.env.VINXA_LIVE_TEXT_ONLY).toBe('1')
  expect(fake.managers[0].options.finalizationMs).toBe(60000)
})

it('warms large-v3 for Hinglish with enough time for its first CPU load', async () => {
  vi.stubEnv('VINXA_SPEECH_MODEL', 'large-v3')
  vi.stubEnv('VINXA_SPEECH_LANGUAGE', 'hinglish')
  const service = await import('./speech-service')
  await service.initializeAppSpeech({ isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any, 'large-v3')
  expect(service.getAppSpeech()?.configuration).toMatchObject({ model: 'large-v3', language: 'hinglish', twoStage: false })
  expect(fake.managers[0].prewarm).toHaveBeenCalledWith('large-v3', 'en-hi')
  expect(fake.managers[0].options.readyMs).toBe(180000)
  expect(fake.managers[0].options.runtime.env.VINXA_SPEECH_MODEL_PATH).toBe('D:/models/large-v3')
})

it('shows the active startup settings independently of later environment changes', async () => {
  vi.stubEnv('VINXA_SPEECH_HOTWORDS', 'Navya, Devansh, Aniket')
  vi.stubEnv('VINXA_CPU_THREADS', '6')
  const { SpeechService } = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  const service = new SpeechService({ command: 'test', args: [], env: { VINXA_BEAM_SIZE: '2' } }, window, 'small', 'en-hi')
  expect(service.configuration).toMatchObject({ model: 'small', language: 'hinglish', ready: true,
    hotwords: 'Navya, Devansh, Aniket', cpuThreads: '6', beamSize: '2', intervalSeconds: '1', windowSeconds: '6', encoderContextSeconds: '6' })
  vi.stubEnv('VINXA_SPEECH_HOTWORDS', 'Changed after startup')
  expect(service.configuration.hotwords).toBe('Navya, Devansh, Aniket')
  expect(fake.managers[0].options.runtime.env).toMatchObject({
    VINXA_SPEECH_HOTWORDS: 'Navya, Devansh, Aniket', VINXA_CPU_THREADS: '6', VINXA_BEAM_SIZE: '2',
    VINXA_ENCODER_CONTEXT_SECONDS: '6'
  })
  expect(fake.managers[0].options.runtime.env.VINXA_POST_RECORDING_REFINEMENT).toBe('0')
})

it('warms the multilingual model with nullable language for automatic mixed speech', async () => {
  vi.stubEnv('VINXA_SPEECH_MODEL', 'small')
  vi.stubEnv('VINXA_SPEECH_LANGUAGE', 'auto')
  const service = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  await service.initializeAppSpeech(window)
  expect(service.getAppSpeech()?.selectedLanguage).toBeNull()
  expect(fake.managers[0].prewarm).toHaveBeenCalledExactlyOnceWith('small', null)
})

it('initializes once and reuses the warmed manager through the normal recording bridge factory', async () => {
  const service = await import('./speech-service')
  const bridgeModule = await import('./recording-speech-bridge')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  await service.initializeAppSpeech(window)
  await service.initializeAppSpeech(window)
  expect(fake.managers).toHaveLength(1)
  const manager = fake.managers[0]
  expect(manager.prewarm).toHaveBeenCalledExactlyOnceWith('base.en', 'en')
  const owner = { getState: () => 'recording' as const, hasConsent: () => true }
  for (let index = 0; index < 2; index++) {
    const bridge = bridgeModule.createRecordingSpeechBridge(owner, { command: 'ignored', args: [] }, window)
    await bridge.start({ sessionId: randomUUID(), meetingId: 'meeting-' + index, model: 'base.en',
      language: 'en', enabledSources: ['mic'] })
    await bridge.stop()
  }
  expect(manager.start).toHaveBeenCalledTimes(2)
  expect(manager.endSession).toHaveBeenCalledTimes(2)
  expect(manager.stop).not.toHaveBeenCalled()
  await service.getAppSpeech()!.shutdown()
  expect(manager.stop).toHaveBeenCalledOnce()
})

it('reports initialization failure safely and makes status available to late subscribers', async () => {
  fake.failRuntime = true
  const { initializeAppSpeech } = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  await initializeAppSpeech(window)
  expect(window.webContents.send).toHaveBeenCalledWith(ipcChannels.engineStatus, expect.objectContaining({ status: 'error' }))
  expect(JSON.stringify(window.webContents.send.mock.calls)).not.toContain('private-init-string')
  const status = fake.handlers.get(ipcChannels.engineStatusGet)({ senderFrame: window.webContents.mainFrame })
  expect(status.status).toBe('error')
  expect(() => fake.handlers.get(ipcChannels.engineStatusGet)({ senderFrame: {} })).toThrow()
})

it('replays engine status to main-process subscribers and removes their subscriptions', async () => {
  const { SpeechService } = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  const service = new SpeechService({ command: 'test', args: [] }, window)
  const manager = fake.managers[0]
  const status = { type: 'status', sessionId: randomUUID(), generation: 0, status: 'ready' }
  manager.options.onStatus(status)
  const listener = vi.fn()
  const unsubscribe = service.subscribe(listener)
  expect(listener).toHaveBeenCalledExactlyOnceWith(status)
  manager.options.onError({ type: 'error', sessionId: status.sessionId, generation: 0,
    code: 'AUDIO_DROPPED', message: 'Dropped samples', recoverable: true })
  expect(listener).toHaveBeenCalledTimes(2)
  unsubscribe()
  manager.options.onStatus(status)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('reaps a failed session, reloads the engine, and allows the next recording owner', async () => {
  const { SpeechService } = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  const service = new SpeechService({ command: 'test', args: [] }, window)
  await service.initialize()
  const manager = fake.managers[0]
  const owner = { getState: () => 'recording' as const, hasConsent: () => true }
  const session = { sessionId: randomUUID(), meetingId: 'failed', model: 'base.en', language: 'en', enabledSources: ['mic'] as 'mic'[] }
  const bridge = service.createBridge(owner)
  await bridge.start(session)
  manager.endSession.mockRejectedValueOnce(new Error('Session transport failed'))
  let releaseChild!: () => void
  manager.stop.mockReturnValueOnce(new Promise<void>((resolve) => { releaseChild = resolve }))
  const ending = expect(bridge.stop()).rejects.toThrow('could not finish completely')
  await vi.waitFor(() => expect(manager.stop).toHaveBeenCalledOnce())
  expect(manager.prewarm).toHaveBeenCalledOnce()
  releaseChild()
  await ending
  expect(bridge.active).toBe(false)
  expect(manager.prewarm).toHaveBeenCalledTimes(2)
  const next = service.createBridge(owner)
  await next.start({ ...session, sessionId: randomUUID(), meetingId: 'next' })
  await next.stop()
  expect(manager.start).toHaveBeenCalledTimes(2)
})

it('does not reload the model when an ending session fails during app exit', async () => {
  const { SpeechService } = await import('./speech-service')
  const window = { isDestroyed: () => false, webContents: { send: vi.fn(), mainFrame: {} } } as any
  const service = new SpeechService({ command: 'test', args: [] }, window)
  await service.initialize()
  const manager = fake.managers[0]
  const bridge = service.createBridge({ getState: () => 'recording', hasConsent: () => true })
  await bridge.start({ sessionId: randomUUID(), meetingId: 'quit', model: 'base.en', language: 'en', enabledSources: ['mic'] })
  manager.endSession.mockRejectedValueOnce(new Error('Interrupted'))
  service.beginShutdown()
  await expect(bridge.stop()).rejects.toThrow('could not finish completely')
  expect(manager.prewarm).toHaveBeenCalledOnce()
  expect(bridge.active).toBe(false)
})
