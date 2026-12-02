import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MeetingAudioPicker } from './MeetingAudioPicker'
import { AudioCard, StatusBadge } from './SessionWidgets'
import type { Phase2Snapshot } from '../../../shared/phase2'

describe('meeting capture UI', () => {
  it('defaults to meeting-only capture with an explicit app choice and separate browser controls', () => {
    const html = renderToStaticMarkup(createElement(MeetingAudioPicker, {
      config: { title: 'Meeting', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null },
      change: vi.fn(), busy: false, ready: vi.fn()
    }))
    expect(html).toContain('Meeting app only')
    expect(html).toContain('Select a meeting app')
    expect(html).toContain('Open meeting in a separate Vinxa browser profile')
    expect(html).toContain('A second tab opened in the same profile is also part of its process tree.')
    expect(html).toContain('No audio is captured until you confirm recording.')
  })
  it('shows all-system scope and automatic fallback before consent', () => {
    const html = renderToStaticMarkup(createElement(MeetingAudioPicker, {
      config: { title: 'Fallback', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'system' },
      change: vi.fn(), busy: false, ready: vi.fn()
    }))
    expect(html).toContain('All system audio includes other apps, music, and browser tabs.')
    expect(html).toContain('automatic fallback')
  })
  it('keeps the active fallback warning visible independently of transient session notices', () => {
    const snapshot = { mode: 'local', state: 'recording', config: { systemAudioEnabled: true },
      meetingAudio: { state: 'fallback', label: 'All system audio', message: 'Capturing ALL system audio, including other apps.' },
      levels: { system: 0.3 } } as Phase2Snapshot
    expect(renderToStaticMarkup(createElement(StatusBadge, { snapshot }))).toContain('Capturing ALL system audio (fallback)')
    const card = renderToStaticMarkup(createElement(AudioCard, { source: 'system', snapshot }))
    expect(card).toContain('role="alert"'); expect(card).toContain('including other apps')
  })
})
