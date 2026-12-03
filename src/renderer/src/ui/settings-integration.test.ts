import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Settings } from './Settings'
import { defaultHotkeys, type Phase2Snapshot } from '../../../shared/phase2'

it.each(['local', 'online'] as const)('keeps one global AI selector alongside speech and microphone settings in %s mode', mode => {
  const snapshot: Phase2Snapshot = {
    mode, state: 'idle', busy: false, consentRequest: 0,
    config: { title: 'Integration', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null },
    segments: [], sessionId: null, error: null, notice: '', pauses: [], levels: { mic: null, system: null },
    revision: 1, ready: true, hotkeys: defaultHotkeys, activeHotkeys: [], hotkeyErrors: [], collapsed: false,
    opacity: .95, engine: { ready: true, message: 'Speech is ready' }
  }
  const html = renderToStaticMarkup(createElement(Settings, { snapshot, busy: false, command: async () => true }))
  expect(html.match(/aria-label="AI provider"/g)).toHaveLength(1)
  expect(html).not.toContain('aria-label="Notes provider"')
  expect(html).toContain('Speech configuration')
  expect(html).toContain('Vinxa Microphone')
  for (const provider of ['Ollama (Local)', 'Groq (Cloud)', 'Claude (Cloud)', 'OpenAI (Cloud)']) expect(html).toContain(provider)
})
