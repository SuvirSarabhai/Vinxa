/** null = unrestricted detection; en-hi = the engine's bilingual policy. */
export function resolveSpeechLanguage(model: string, configured = 'en'): string | null {
  const language = configured.trim().toLowerCase()
  if (model.endsWith('.en') && language !== 'en') throw new Error('Choose a multilingual speech model for automatic or non-English recognition.')
  return language === 'hinglish' ? 'en-hi' : language === 'auto' ? null : language
}
