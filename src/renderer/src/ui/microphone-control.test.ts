import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MicrophoneControl, MicrophoneDisclosure } from './MicrophoneControl'
import type { Phase2Snapshot } from '../../../shared/phase2'
import { microphoneMuteDisclosure } from '../../../shared/microphone'

describe('Vinxa Microphone controls', () => {
  it('renders only authoritative broadcast state, with distinct mute indicators and disclosure available to reread', () => {
    const snapshot = { microphone: { micMuted: false, blocked: false, recordingActive: true, micCaptureAvailable: true, epoch: 0 } } as Phase2Snapshot
    const html = renderToStaticMarkup(createElement(MicrophoneControl, { snapshot, command: vi.fn() }))
    expect(html).toContain('Mute Vinxa Microphone'); expect(html).toContain('Vinxa Microphone live')
    const muted = renderToStaticMarkup(createElement(MicrophoneControl, { snapshot: { ...snapshot, microphone: { ...snapshot.microphone!, micMuted: true, epoch: 1 } }, command: vi.fn() }))
    expect(muted).toContain('Unmute Vinxa Microphone'); expect(muted).toContain('aria-pressed="true"'); expect(muted).toContain('mic-is-muted')
    expect(renderToStaticMarkup(createElement(MicrophoneDisclosure))).toContain(microphoneMuteDisclosure.replaceAll("'", '&#x27;'))
  })
})
