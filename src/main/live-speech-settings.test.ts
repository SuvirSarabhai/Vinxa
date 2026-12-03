import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SettingsManager } from './settings-manager'
import { SwitchableBackend } from './switchable-backend'
import { registerLiveSpeech } from './live-speech-settings'
import { saveSpeechTuning, speechTuning } from './phase5/speech'
import { SpeechConnection } from './speech-connection'
import type { RecordingBackend } from '../shared/phase2'

const fake = vi.hoisted(() => ({ root: '', current: undefined as any, services: [] as any[], reject: false, onlineReject: false,
  authorize: vi.fn(), dispose: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => fake.root, getAppPath: () => '.', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from('sealed:' + Buffer.from(value).toString('base64')),
    decryptString: (value: Buffer) => Buffer.from(value.toString().slice(7), 'base64').toString() } }))
vi.mock('./sidecar-manager', () => ({ installedSpeechModel: (_root: string, model: string) => '/models/' + model,
  resolveSidecarRuntime: () => ({ command: 'python', args: [] }) }))
vi.mock('./speech-service', () => ({ getAppSpeech: () => fake.current, swapAppSpeech: (value: unknown) => { fake.current = value }, SpeechService: class {
  manager = { reconfigure: vi.fn(async () => { if (fake.reject) throw new Error('Revision ack timed out') }) }
  initialize = vi.fn(async () => {}); shutdown = vi.fn(async () => {}); restore = vi.fn(async () => {})
  constructor(readonly runtime: any, _window: any, readonly model: string, readonly language: string, readonly twoStage: boolean) { fake.services.push(this) }
} }))
const backend = (mode: 'local' | 'online'): RecordingBackend => ({ mode, start: async () => {}, pause: async () => {}, resume: async () => {}, stop: async () => {}, dispose: fake.dispose })
vi.mock('./speech-backend', () => ({ createSpeechBackend: () => backend('local') }))
vi.mock('./deepgram-backend', () => ({ createDeepgramBackend: () => backend('online') }))
vi.mock('./network-guard', () => ({ networkGuard: { authorizeDeepgram: fake.authorize } }))
vi.mock('./deepgram-stream', () => ({ deepgramUrl: () => 'wss://api.deepgram.com/v1/listen', DeepgramStream: class {
  open = async () => { if (fake.onlineReject) throw new Error('Credential validation failed') }; abort = vi.fn()
} }))
beforeEach(() => { fake.root = mkdtempSync(join(tmpdir(), 'vinxa-live-settings-')); fake.services = []; fake.reject = fake.onlineReject = false; fake.current = { shutdown: vi.fn(async () => {}), restore: vi.fn(async () => {}) }; vi.clearAllMocks() })
afterEach(() => { rmSync(fake.root, { recursive: true, force: true }) })
function fixture() {
  let active = false
  const manager = new SettingsManager(() => active, () => {}), routing = new SwitchableBackend(backend('local'))
  registerLiveSpeech(manager, {} as any, routing, () => {})
  return { manager, routing, active: (value: boolean) => { active = value } }
}
it('prepares an existing model choice and sidecar revision before swapping, releasing and persisting', async () => {
  const f = fixture(), old = fake.current
  const value = { ...speechTuning(fake.root), twoStage: false, model: 'small' as const, language: 'hi' as const, hotwords: 'Test name', vadThreshold: .6 }
  await f.manager.change('speech', value)
  const candidate = fake.services[0]
  expect(candidate.model).toBe('small'); expect(candidate.language).toBe('hi')
  expect(candidate.runtime.env).toMatchObject({ VINXA_SPEECH_HOTWORDS: 'Test name', VINXA_VAD_THRESHOLD: '.6'.replace(/^\./, '0.') })
  expect(candidate.manager.reconfigure).toHaveBeenCalledWith(1, expect.stringMatching(/^[a-f0-9]{64}$/))
  expect(fake.current).toBe(candidate); expect(old.shutdown).toHaveBeenCalledOnce(); expect(speechTuning(fake.root)).toEqual(value)
})
it('defers model preparation throughout an active recording and discards failed candidates without saving', async () => {
  const f = fixture(), old = fake.current, previous = speechTuning(fake.root)
  saveSpeechTuning(fake.root, previous); f.active(true)
  await f.manager.change('speech', { ...previous, twoStage: false, model: 'base' })
  expect(fake.services).toHaveLength(0); expect(speechTuning(fake.root)).toEqual(previous)
  fake.reject = true; f.active(false); await f.manager.flush()
  expect(fake.services[0].shutdown).toHaveBeenCalledOnce(); expect(old.shutdown).not.toHaveBeenCalled()
  expect(fake.current).toBe(old); expect(speechTuning(fake.root)).toEqual(previous)
  expect(f.manager.snapshot().states.speech.status).toBe('Failed')
  fake.reject = false; await f.manager.retry('speech'); expect(speechTuning(fake.root).model).toBe('base')
})
it('requires explicit cloud validation and preserves the old encrypted key on replacement failure', async () => {
  const f = fixture(), store = new SpeechConnection(fake.root)
  store.save({ mode: 'offline', apiKey: 'old_test_key' }, 'offline')
  const before = readFileSync(join(fake.root, 'speech-connection.json'), 'utf8')
  await expect(f.manager.change('speech-connection', { mode: 'online', apiKey: 'new_test_key' })).rejects.toThrow('Confirm')
  expect(fake.authorize).not.toHaveBeenCalled()
  fake.onlineReject = true
  await expect(f.manager.change('speech-connection', { mode: 'online', apiKey: 'new_test_key', confirmCloud: true })).rejects.toThrow('Credential')
  expect(store.key()).toBe('old_test_key'); expect(readFileSync(join(fake.root, 'speech-connection.json'), 'utf8')).toBe(before)
  fake.onlineReject = false; await f.manager.retry('speech-connection')
  expect(store.key()).toBe('new_test_key'); expect(f.routing.mode).toBe('online')
  const persisted = readFileSync(join(fake.root, 'speech-connection.json'), 'utf8')
  expect(persisted).not.toContain('new_test_key'); expect(persisted).not.toContain('confirmCloud')
  expect(JSON.stringify(f.manager.snapshot())).not.toContain('test_key')
})
