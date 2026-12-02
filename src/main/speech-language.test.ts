import { expect, it } from 'vitest'
import { resolveSpeechLanguage } from './speech-language'
it('translates automatic recognition to nullable wire language and preserves fixed modes', () => {
  expect(resolveSpeechLanguage('small', 'auto')).toBeNull()
  expect(resolveSpeechLanguage('base', 'auto')).toBeNull()
  expect(resolveSpeechLanguage('base', 'hinglish')).toBe('en-hi')
  expect(resolveSpeechLanguage('small', 'hinglish')).toBe('en-hi')
  expect(resolveSpeechLanguage('small', 'hi')).toBe('hi')
  expect(resolveSpeechLanguage('small', 'en')).toBe('en')
  expect(resolveSpeechLanguage('base.en')).toBe('en')
})
it('rejects automatic or Hindi selection with an English-only model', () => {
  expect(() => resolveSpeechLanguage('base.en', 'auto')).toThrow('multilingual')
  expect(() => resolveSpeechLanguage('tiny.en', 'hi')).toThrow('multilingual')
  expect(() => resolveSpeechLanguage('base.en', 'hinglish')).toThrow('multilingual')
})
