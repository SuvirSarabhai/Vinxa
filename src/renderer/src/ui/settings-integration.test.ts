import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Settings } from './Settings'
import { AISettings } from './AISettings'
import { SpeechSettings } from './SpeechSettings'
import { defaultHotkeys, type Phase2Snapshot } from '../../../shared/phase2'

it.each(['local', 'online'] as const)('separates transcription and AI provider pages from general microphone settings in %s mode', mode => {
  const snapshot: Phase2Snapshot = {
    mode, state: 'idle', busy: false, consentRequest: 0,
    config: { title: 'Integration', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null },
    segments: [], sessionId: null, error: null, notice: '', pauses: [], levels: { mic: null, system: null },
    revision: 1, ready: true, hotkeys: defaultHotkeys, activeHotkeys: [], hotkeyErrors: [], collapsed: false,
    opacity: .95, engine: { ready: true, message: 'Speech is ready' }
  }
  const html = renderToStaticMarkup(createElement(Settings, { snapshot, busy: false, command: async () => true }))
  expect(html).not.toContain('aria-label="AI provider"')
  expect(html).not.toContain('aria-label="Notes provider"')
  expect(html).not.toContain('<h2>Speech configuration</h2>')
  expect(html).toContain('Vinxa Microphone')
  const ai=renderToStaticMarkup(createElement(AISettings))
  expect(ai.match(/aria-label="AI provider"/g)).toHaveLength(1)
  for (const provider of ['Ollama (Local)', 'Groq (Cloud)', 'Claude (Cloud)', 'OpenAI (Cloud)']) expect(ai).toContain(provider)
  const speech=renderToStaticMarkup(createElement(SpeechSettings))
  expect(speech).toContain('Speech configuration');expect(speech).toContain('Online / Offline speech')
})
