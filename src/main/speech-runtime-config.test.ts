import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSpeechTuning, applySpeechTuning } from './phase5/speech'
import { effectiveSpeechTuning } from './speech-runtime-config'
import { resolveSpeechLanguage } from './speech-language'

afterEach(() => vi.unstubAllEnvs())
it('resolves saved Hinglish and environment Hinglish to the same live decoder policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinxa-config-'))
  const keys = ['VINXA_SPEECH_MODEL', 'VINXA_SPEECH_LANGUAGE', 'VINXA_SPEECH_HOTWORDS', 'VINXA_VAD_THRESHOLD',
    'VINXA_VAD_RELEASE', 'VINXA_CPU_THREADS', 'VINXA_BEAM_SIZE', 'VINXA_STREAM_INTERVAL_SECONDS',
    'VINXA_STREAM_WINDOW_SECONDS', 'VINXA_ENCODER_CONTEXT_SECONDS']
  try {
    keys.forEach(key => vi.stubEnv(key, undefined))
    saveSpeechTuning(root, { twoStage: true, model: 'small', language: 'hinglish', hotwords: 'Navya, Aniket', vadThreshold: .5, vadRelease: .35 })
    applySpeechTuning(root)
    const fromUI = effectiveSpeechTuning(process.env, true)
    expect(resolveSpeechLanguage('base', process.env.VINXA_SPEECH_LANGUAGE!)).toBe('en-hi')
    const fromShell = effectiveSpeechTuning({ VINXA_SPEECH_MODEL: 'small', VINXA_SPEECH_LANGUAGE: 'hinglish',
      VINXA_SPEECH_HOTWORDS: 'Navya, Aniket', VINXA_VAD_THRESHOLD: '0.5', VINXA_VAD_RELEASE: '0.35' }, true)
    expect(fromUI).toEqual(fromShell)
    expect(fromUI).toMatchObject({ cpuThreads: '4', beamSize: '1', intervalSeconds: '1', windowSeconds: '4' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
