import type { MeetingAudioStatus } from '../../shared/meeting-audio'

let current: MeetingAudioStatus = { state: 'stopped', label: '', message: 'No meeting audio capture' }
const listeners = new Set<() => void>()
export function meetingAudioStatus(): MeetingAudioStatus { return { ...current } }
export function publishMeetingAudio(value: MeetingAudioStatus): void {
  current = value; listeners.forEach(listener => listener())
}
export function subscribeMeetingAudio(listener: () => void): () => void {
  listeners.add(listener); return () => listeners.delete(listener)
}
