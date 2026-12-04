import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MeetingAudioPicker } from './MeetingAudioPicker'
import { AudioCard, StatusBadge } from './SessionWidgets'
import type { Phase2Snapshot } from '../../../shared/phase2'

describe('meeting capture UI', () => {
  it('defaults to all-system capture without requiring an app or meeting link', () => {
    const html = renderToStaticMarkup(createElement(MeetingAudioPicker, {
      config: { title: 'Meeting', microphoneEnabled: true, systemAudioEnabled: true, microphoneDeviceId: null },
      change: vi.fn(), busy: false, ready: vi.fn()
    }))
    expect(html).toContain('<option value="system" selected="">All system audio</option>')
    expect(html).toContain('No meeting or browser link is required.')
    expect(html).not.toContain('aria-label="Capture audio from"')
    expect(html).not.toContain('Meeting link')
  })
  it('requires an explicit app choice and discloses system fallback in selected-app mode', () => {
    const html = renderToStaticMarkup(createElement(MeetingAudioPicker, {
      config: { title: 'Fallback', microphoneEnabled: false, systemAudioEnabled: true, microphoneDeviceId: null, captureMode: 'meeting' },
      change: vi.fn(), busy: false, ready: vi.fn()
    }))
    expect(html).toContain('<option value="meeting" selected="">Selected app</option>')
    expect(html).toContain('Select an open app')
    expect(html).toContain('If app capture fails, Vinxa can fall back to all system audio and shows a warning.')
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
