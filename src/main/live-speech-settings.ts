import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { speechTuningSchema } from '../shared/phase5'
import { speechConnectionUpdateSchema } from '../shared/speech-mode'
import { speechTuning, saveSpeechTuning } from './phase5/speech'
import { SpeechConnection } from './speech-connection'
import { getAppSpeech, SpeechService, swapAppSpeech } from './speech-service'
import { installedSpeechModel, resolveSidecarRuntime } from './sidecar-manager'
import { resolveSpeechLanguage } from './speech-language'
import { createSpeechBackend } from './speech-backend'
import { createDeepgramBackend } from './deepgram-backend'
import { DeepgramStream, deepgramUrl } from './deepgram-stream'
import { networkGuard } from './network-guard'
import { preparedSetting, type SettingsManager } from './settings-manager'
import type { SwitchableBackend } from './switchable-backend'
import type { z } from 'zod'

export function registerLiveSpeech(manager: SettingsManager, window: BrowserWindow, backend: SwitchableBackend, changed: () => void): void {
  const root = app.getPath('userData'), connection = new SpeechConnection(root)
  async function prepare(mode: 'offline' | 'online', value: z.infer<typeof speechTuningSchema>, revision: number) {
    const previous = backend.delegate, oldSpeech = getAppSpeech()
    let candidate: SpeechService | undefined
    try {
      if (mode === 'offline') {
        if (!value.twoStage && value.model.endsWith('.en') && value.language !== 'en') throw new Error('Choose a multilingual model for this language.')
        const model = value.twoStage ? 'base' : value.model
        for (const required of value.twoStage ? ['base', 'small'] : [model]) {
          if (!installedSpeechModel(process.resourcesPath, required)) throw new Error(`Install the ${required} model locally before applying speech settings.`)
        }
        const fingerprint = createHash('sha256').update(JSON.stringify(value)).digest('hex')
        const runtime = resolveSidecarRuntime({ appPath: process.env.VINXA_SIDECAR_SOURCE ?? app.getAppPath(),
          resourcesPath: process.resourcesPath, packaged: app.isPackaged && !process.env.VINXA_SIDECAR_SOURCE }, process.env.VINXA_SIDECAR_PYTHON, model)
        runtime.env = { ...runtime.env, VINXA_SPEECH_MODEL_PATH: installedSpeechModel(process.resourcesPath, model)!,
          VINXA_SPEECH_MODEL: model, VINXA_SPEECH_LANGUAGE: value.language, VINXA_SPEECH_HOTWORDS: value.hotwords,
          VINXA_VAD_THRESHOLD: String(value.vadThreshold), VINXA_VAD_RELEASE: String(value.vadRelease), VINXA_SETTINGS_FINGERPRINT: fingerprint }
        candidate = new SpeechService(runtime, window, model, resolveSpeechLanguage(model, value.language), value.twoStage, false)
        await candidate.initialize()
        await candidate.manager.reconfigure(revision, fingerprint)
      }
      const next = mode === 'online' ? createDeepgramBackend(window) : createSpeechBackend(window, candidate)
      return preparedSetting(() => { swapAppSpeech(candidate); backend.swap(next); changed() },
        async () => { await oldSpeech?.restore(); swapAppSpeech(oldSpeech); backend.swap(oldSpeech ? createSpeechBackend(window, oldSpeech) : previous.mode === 'online' ? createDeepgramBackend(window) : previous); changed() },
        async () => { await oldSpeech?.shutdown(); previous.dispose?.() },
        async () => { next.dispose?.(); await candidate?.shutdown() })
    } catch (error) { await candidate?.shutdown().catch(() => {}); throw error }
  }
  manager.register('speech', { schema: speechTuningSchema, mode: 'next-boundary', boundary: 'session', owners: ['SpeechService', 'sidecar', 'Deepgram', 'refinement'],
    read: () => speechTuning(root), prepare: (value, _previous, revision) => prepare(connection.mode, value, revision), persist: value => saveSpeechTuning(root, value) })
  manager.register<z.infer<typeof speechConnectionUpdateSchema>>('speech-connection', { schema: speechConnectionUpdateSchema, mode: 'next-boundary', boundary: 'session', owners: ['SpeechService', 'Deepgram', 'safeStorage'],
    read: () => ({ mode: connection.mode }), prepare: async (value, _previous, revision) => {
      const prepared = connection.prepare(value)
      if (value.mode === 'online') {
        if (!value.confirmCloud) throw new Error('Confirm the cloud connection check before applying Online speech.')
        networkGuard.authorizeDeepgram(true)
        const probe = new DeepgramStream({ source: 'mic', personalMic: true, meetingId: randomUUID(), key: prepared.key()!,
          url: deepgramUrl(speechTuning(root).language, ''), transcript: () => {}, failure: () => {} })
        let timeout: ReturnType<typeof setTimeout> | undefined
        try { await Promise.race([probe.open(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Deepgram validation timed out. Previous speech settings remain active.')), 5000) })]) }
        finally { clearTimeout(timeout); probe.abort() }
      }
      const service = await prepare(value.mode, speechTuning(root), revision)
      // Retain only encrypted prepared storage in the persistence closure.
      persistence = prepared.persist
      return service
    }, persist: () => { persistence!(); persistence = undefined } })
  let persistence: (() => void) | undefined
}
