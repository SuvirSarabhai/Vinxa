import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { withRecordingPriority } from './recording-priority'
import { MeetingNotesService } from './meeting-notes'
import { NotesSettingsStore } from './settings'
import { OllamaNotesProvider } from './ollama'
import { MeetingStore } from '../db/repository'
import type { RecordingBackend, BackendEvents } from '../../shared/phase2'

const config = { title: 'Call', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }
const events: BackendEvents = { transcript: () => {}, levels: () => {}, notice: () => {}, failure: () => {} }
const services: MeetingNotesService[] = [], stores: MeetingStore[] = [], folders: string[] = []
afterEach(async () => {
  for (const notes of services.splice(0)) { const release = await notes.reserveRecording(); release() }
  for (const store of stores.splice(0)) if (store.db.open) store.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
function backend() {
  return { mode: 'local' as const, start: vi.fn<RecordingBackend['start']>().mockResolvedValue(undefined),
    stop: vi.fn(async () => {}), pause: async () => {}, resume: async () => {} } satisfies RecordingBackend
}

it('reserves notes priority before capture starts and releases it after Stop', async () => {
  const capture = backend(), release = vi.fn(), retry = vi.fn()
  let allow!: (value: () => void) => void
  const notes = { reserveRecording: vi.fn(() => new Promise<() => void>(resolve => { allow = resolve })) }
  const priority = withRecordingPriority(capture, notes, () => false, retry)
  const start = priority.backend.start(config, randomUUID(), events)
  expect(priority.reserved).toBe(true)
  expect(capture.start).not.toHaveBeenCalled()
  allow(release)
  await start
  expect(capture.start).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled()
  await priority.backend.stop()
  expect(release).toHaveBeenCalledOnce()
  expect(retry).toHaveBeenCalledOnce()
  expect(priority.reserved).toBe(false)
})

it('releases notes after capture startup failure and retains the destructive-operation guard', async () => {
  const capture = backend(), release = vi.fn(), retry = vi.fn()
  const notes = { reserveRecording: vi.fn(async () => release) }
  const priority = withRecordingPriority(capture, notes, () => false, retry)
  capture.start.mockRejectedValueOnce(new Error('Microphone unavailable'))
  await expect(priority.backend.start(config, randomUUID(), events)).rejects.toThrow('Microphone unavailable')
  expect(release).toHaveBeenCalledOnce()
  expect(priority.reserved).toBe(false)
  notes.reserveRecording.mockClear()
  const blocked = withRecordingPriority(capture, notes, () => true, retry)
  await expect(blocked.backend.start(config, randomUUID(), events)).rejects.toThrow('Finish the current export')
  expect(notes.reserveRecording).not.toHaveBeenCalled()
})

it('aborts the real provider HTTP boundary, preserves saved notes and retries with a fresh signal', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'vinxa-notes-priority-')); folders.push(folder)
  const store = new MeetingStore(folder); stores.push(store)
  const id = randomUUID()
  store.create(id, config, 1000)
  store.saveFinal({ id: 'evidence', meetingId: id, source: 'mic', speakerId: 'you', text: 'Review the plan.', startMs: 0, endMs: 1000, isFinal: true })
  store.recording(id, 'completed', 2000)
  store.replaceInsights(id, { summary: 'Previous notes', decisions: [], actionItems: [] }, 'mock', 'mock')
  const settings = new NotesSettingsStore(store, { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' })
  let entered!: () => void
  const receiving = new Promise<void>(resolve => { entered = resolve })
  let hold = true
  let activeSignal: AbortSignal | undefined
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'local:latest' }] })
    if (!hold) return Response.json({ done: true, message: { content: JSON.stringify({ summary: 'New notes', summarySourceId: '1', decisions: [], actionItems: [] }) } })
    activeSignal = init!.signal as AbortSignal
    return new Promise<Response>((_resolve, reject) => {
      activeSignal!.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true })
      entered()
    })
  })
  const notes = new MeetingNotesService(store, settings, () => {}, () => new OllamaNotesProvider('local', 60000, fetcher))
  services.push(notes)
  const generation = notes.generate(id)
  await receiving
  const release = await notes.reserveRecording()
  await generation
  expect(activeSignal!.aborted).toBe(true)
  expect(notes.isRunning()).toBe(false)
  expect(store.get(id).insights?.summary).toBe('Previous notes')
  expect(store.meeting(id).notesStatus).toBe('pending')
  const calls = fetcher.mock.calls.length
  await notes.generate(id)
  expect(fetcher).toHaveBeenCalledTimes(calls)
  hold = false
  release()
  await notes.generate(id)
  expect(store.meeting(id).notesStatus).toBe('completed')
  expect(store.get(id).insights?.summary).toBe('New notes')
})
