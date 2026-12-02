import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { speechTuningSchema } from '../../shared/phase5'
import type { z } from 'zod'
import { resolveSpeechLanguage } from '../speech-language'
import type { RefinementConfig } from '../refinement'
const filename = 'phase5-speech.json'
export function refinementSettings(root: string, active?: { selectedLanguage: string | null; configuration: { hotwords: string } }): RefinementConfig {
  const saved = speechTuning(root)
  return { language: (active ? active.selectedLanguage : resolveSpeechLanguage('small', saved.language)) as RefinementConfig['language'],
    hotwords: active?.configuration.hotwords ?? saved.hotwords }
}
export function speechTuning(root: string) {
  const path = join(root, filename)
  const defaults = {
    language: 'en', model: 'base.en', vadThreshold: 0.5, vadRelease: 0.35
  }
  if (!existsSync(path)) return speechTuningSchema.parse(defaults)
  try { return speechTuningSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) }
  catch { return speechTuningSchema.parse(defaults) }
}
export function saveSpeechTuning(root: string, input: z.input<typeof speechTuningSchema>): void {
  const value = speechTuningSchema.parse(input)
  if (!value.twoStage && value.language !== 'en' && value.model.endsWith('.en')) throw new Error('Hinglish, Auto and Hindi modes require a multilingual model: base or small.')
  const path = join(root, filename), temporary = path + '.tmp'
  writeFileSync(temporary, JSON.stringify(value))
  renameSync(temporary, path)
}
export function applySpeechTuning(root: string): void {
  if (!existsSync(join(root, filename))) return
  const v = speechTuning(root)
  const defaults = { VINXA_SPEECH_MODEL: v.model, VINXA_SPEECH_LANGUAGE: v.language,
    VINXA_SPEECH_HOTWORDS: v.hotwords,
    VINXA_VAD_THRESHOLD: String(v.vadThreshold), VINXA_VAD_RELEASE: String(v.vadRelease) }
  for (const [key, value] of Object.entries(defaults)) process.env[key] ??= value
}
