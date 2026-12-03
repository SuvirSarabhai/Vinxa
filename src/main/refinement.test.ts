import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from './db/repository'
import { DiarizationStore } from './diarization/store'
import { MeetingRefinement, RefinementError } from './refinement'
import type { RefinementRunner } from './refinement'
import { MeetingNotesService } from './insights/meeting-notes'
import { NotesSettingsStore } from './insights/settings'

const stores: MeetingStore[] = [], folders: string[] = [], services: MeetingNotesService[] = []
it('retains a manual voice correction by time when refined segment IDs replace live IDs',async()=>{
  const {store,id}=fixture(),data=new DiarizationStore(store,id)
  data.start('shared');const registry=data.registry()
  registry.speakers.push({id:'spk-reviewed',displayName:'Navya',source:'mic',status:'confirmed',centroid:[],observations:1,mergedInto:null});data.saveRegistry(registry)
  data.edit({action:'correct',segmentId:'live',speakerId:'spk-reviewed'})
  const refinement=new MeetingRefinement(store,async()=>({version:1,model:'small',processingSeconds:.1,sources:{mic:{status:'completed',sampleCount:16000,warnings:[],segments:[{text:'Reviewed refined text',start_ms:0,end_ms:900}]}}}),()=>{})
  refinement.register(id,{language:'en',hotwords:''});await refinement.ensure(id,new AbortController().signal)
  expect(store.get(id).diarization?.assignments['refined-mic-0']).toMatchObject({speakerId:'spk-reviewed',status:'manual'})
})
afterEach(async () => {
  for (const service of services.splice(0)) await service.close()
  for (const store of stores.splice(0)) if (store.db.open) store.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'vinxa-refinement-')); folders.push(folder)
  const store = new MeetingStore(folder); stores.push(store)
  const id = addMeeting(store)
  return { store, id, folder }
}
function addMeeting(store: MeetingStore) {
  const id = randomUUID()
  store.create(id, { title: 'Two stages', microphoneEnabled: true, systemAudioEnabled: false, microphoneDeviceId: null }, 1000)
  store.saveFinal({ id: 'live', meetingId: id, source: 'mic', speakerId: 'you', text: 'Live name', startMs: 0, endMs: 900, isFinal: true })
  const directory = join(store.userData, 'meetings', id); mkdirSync(directory, { recursive: true })
  const audio = join(directory, 'microphone.wav'); writeFileSync(audio, 'worker fixture')
  store.audio(id, { microphoneAudioPath: audio, systemAudioPath: null })
  store.recording(id, 'completed', 2000)
  return id
}
const config = { language: 'en-hi' as const, hotwords: 'Navya' }

it('offers a completed warning result for review and applies it without rerunning inference or requiring Ollama',async()=>{
  const {store,id}=fixture()
  const candidate=output()
  candidate.sources.mic.warnings=['Repeated words were detected; check whether they were actually spoken.']
  const runner=vi.fn<RefinementRunner>().mockResolvedValue(candidate)
  const refinement=new MeetingRefinement(store,runner,()=>{})
  refinement.request(id,config)
  await expect(refinement.ensure(id,new AbortController().signal)).rejects.toThrow('needs review')
  expect(store.transcript(id)[0].text).toBe('Live name')
  expect(store.get(id).refinement?.candidate?.mic?.segments[0].text).toBe('Navya approved the plan')
  await refinement.applyReviewed(id)
  expect(runner).toHaveBeenCalledOnce()
  expect(store.get(id).refinement?.status).toBe('completed')
  expect(store.get(id).refinement?.candidate).toBeUndefined()
  expect(store.transcript(id)[0].text).toBe('Navya approved the plan')
  expect(store.meeting(id).notesStatus).toBe('pending')
  expect(store.db.prepare('SELECT originalTranscript FROM meeting_refinements WHERE meetingId=?').get(id)).toEqual({originalTranscript:expect.stringContaining('Live name')})
})

it('never accepts invalid timestamps or empty speech sources even through reviewed acceptance',async()=>{
  const {store,id}=fixture()
  const candidate=output()
  candidate.sources.mic.warnings=['Review required']
  const refinement=new MeetingRefinement(store,async()=>candidate,()=>{})
  refinement.register(id,config)
  await expect(refinement.ensure(id,new AbortController().signal)).rejects.toThrow('needs review')
  candidate.sources.mic.segments[0].end_ms=2000
  store.db.prepare('UPDATE meeting_refinements SET result=? WHERE meetingId=?').run(JSON.stringify(candidate),id)
  await expect(refinement.applyReviewed(id)).rejects.toThrow()
  expect(store.transcript(id)[0].text).toBe('Live name')
  candidate.sources.mic.segments=[]
  store.db.prepare('UPDATE meeting_refinements SET result=? WHERE meetingId=?').run(JSON.stringify(candidate),id)
  await expect(refinement.applyReviewed(id)).rejects.toThrow('omitted a source')
  expect(store.transcript(id)[0].text).toBe('Live name')
})

it('requires a fresh review candidate if the saved transcript changed',async()=>{
  const {store,id}=fixture(),candidate=output()
  candidate.sources.mic.warnings=['Review required']
  const refinement=new MeetingRefinement(store,async()=>candidate,()=>{})
  refinement.register(id,config)
  await expect(refinement.ensure(id,new AbortController().signal)).rejects.toThrow('needs review')
  store.db.prepare("UPDATE transcript_segments SET text='Edited live text' WHERE meetingId=?").run(id)
  await expect(refinement.applyReviewed(id)).rejects.toThrow('changed')
  refinement.retry(id)
  await expect(refinement.ensure(id,new AbortController().signal)).rejects.toThrow('needs review')
  await refinement.applyReviewed(id)
  expect(store.transcript(id)[0].text).toBe('Navya approved the plan')
})

it('can queue a single-model recording for refinement and completes it without Ollama', async () => {
  const { store, id } = fixture()
  const runner = vi.fn<RefinementRunner>().mockResolvedValue(output())
  const refinement = new MeetingRefinement(store, runner, () => {})
  expect(store.get(id).refinement).toBeUndefined()
  refinement.request(id, config)
  const settings = new NotesSettingsStore(store, { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' })
  const service = new MeetingNotesService(store, settings, () => {}, () => ({ name: 'test', model: 'offline',
    available: async () => ({ available: false, message: 'Ollama unavailable' }), generate: vi.fn() }), refinement)
  services.push(service)
  await service.generate(id)
  expect(runner).toHaveBeenCalledOnce()
  expect(store.get(id).refinement?.status).toBe('completed')
  expect(store.transcript(id)[0].text).toContain('Navya')
  expect(store.meeting(id).notesStatus).toBe('pending')
})

it('requeues pending refinement without replacing its captured language or hints', () => {
  const { store, id } = fixture()
  const refinement = new MeetingRefinement(store, async () => output(), () => {})
  refinement.register(id, config)
  refinement.request(id, { language: 'en', hotwords: 'Changed' })
  expect(store.db.prepare('SELECT config FROM meeting_refinements WHERE meetingId=?').get(id))
    .toEqual({ config: JSON.stringify(config) })
})

it('persists completed chunks across cancellation and reuses them after recovery', async () => {
  const { store, id } = fixture()
  const controller = new AbortController()
  const saved = { source: 'mic' as const, key: 'a'.repeat(64), value: { words: [{text:'Navya',start:0,end:1600}],
    inference_seconds: .1, segments_filtered: 0, words_outside_window: 0 } }
  const runner = vi.fn<RefinementRunner>().mockImplementationOnce(async (_request, _signal, _progress, checkpoint) => {
    checkpoint!(saved)
    controller.abort()
    throw new Error('Interrupted')
  }).mockImplementationOnce(async request => {
    expect(request.checkpoints).toEqual([saved])
    return output()
  })
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config)
  await expect(refinement.ensure(id, controller.signal)).rejects.toThrow('Interrupted')
  refinement.recover()
  await refinement.ensure(id, new AbortController().signal)
  expect(store.db.prepare('SELECT * FROM refinement_chunks WHERE meetingId=?').all(id)).toEqual([])
  expect(store.get(id).refinement?.status).toBe('completed')
})
function output(text = 'Navya approved the plan') {
  return { version: 1, model: 'small', processingSeconds: 0.2, sources: { mic: {
    status: 'completed', sampleCount: 16000, warnings: [] as string[], segments: [{ text, start_ms: 0, end_ms: 900 }]
  } } }
}
function notesFor(store: MeetingStore, refinement: MeetingRefinement, checked = () => {}) {
  const settings = new NotesSettingsStore(store, { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' })
  const service = new MeetingNotesService(store, settings, () => {}, () => {
    checked()
    return { name: 'test', model: 'test', available: async () => ({ available: true }),
      generate: async () => ({ content: JSON.stringify({ summary: 'Approved', summarySourceId: '1', decisions: [], actionItems: [] }), metrics: { durationMs: 1 } }) }
  }, refinement)
  services.push(service)
  return service
}

it('atomically saves small output before notes, preserves original text and names, and updates search', async () => {
  const { store, id } = fixture()
  const diarization = new DiarizationStore(store, id)
  diarization.start('isolated')
  diarization.assign(store.transcript(id)[0])
  store.renameSpeaker(id, 'mic', 'Suvir')
  const runner = vi.fn<RefinementRunner>().mockResolvedValue(output())
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config)
  let sawRefined = false
  const notes = notesFor(store, refinement, () => {
    expect(store.transcript(id)[0].text).toBe('Navya approved the plan'); sawRefined = true
  })
  await notes.generate(id)
  expect(sawRefined).toBe(true)
  expect(store.get(id).refinement?.status).toBe('completed')
  expect(store.get(id).speakers.mic).toBe('Suvir')
  expect(store.get(id).diarization?.assignments['refined-mic-0']).toMatchObject({ speakerId: 'you', status: 'confirmed' })
  expect(store.get(id).insights?.summary).toBe('Approved')
  expect(store.db.prepare('SELECT originalTranscript FROM meeting_refinements WHERE meetingId=?').get(id)).toEqual({ originalTranscript: expect.stringContaining('Live name') })
  expect(store.db.prepare("SELECT text FROM transcript_fts WHERE transcript_fts MATCH 'Navya'").get()).toEqual({ text: 'Navya approved the plan' })
  expect(store.db.prepare("SELECT text FROM transcript_fts WHERE transcript_fts MATCH 'Live'").get()).toBeUndefined()
  await notes.generate(id)
  expect(runner).toHaveBeenCalledOnce() // Retrying notes does not redo successful refinement.
})

it('flags suspicious output, retains live text, blocks notes until retry or explicit fallback', async () => {
  const { store, id } = fixture()
  const bad = output(); bad.sources.mic.warnings = ['Repeated words require review.']
  const runner = vi.fn<RefinementRunner>().mockResolvedValueOnce(bad).mockResolvedValue(output())
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config)
  const checked = vi.fn(), notes = notesFor(store, refinement, checked)
  await notes.generate(id)
  expect(checked).not.toHaveBeenCalled()
  expect(store.transcript(id)[0].text).toBe('Live name')
  expect(store.get(id).refinement?.status).toBe('failed')
  expect(store.meeting(id).notesStatus).toBe('failed')
  refinement.retry(id)
  await notes.generate(id)
  expect(store.get(id).refinement?.status).toBe('completed')
  expect(checked).toHaveBeenCalledOnce()
})

it('explicit fallback generates notes from live text without rerunning small', async () => {
  const { store, id } = fixture()
  const runner = vi.fn<RefinementRunner>().mockRejectedValue(new Error('Small missing'))
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config)
  const notes = notesFor(store, refinement, () => expect(store.transcript(id)[0].text).toBe('Live name'))
  await notes.generate(id)
  refinement.useLive(id)
  await notes.generate(id)
  expect(runner).toHaveBeenCalledOnce()
  expect(store.get(id).refinement?.status).toBe('skipped')
  expect(store.meeting(id).notesStatus).toBe('completed')
})

it('recording reservation waits for refinement exit, retains live text, and retries afterward', async () => {
  const { store, id } = fixture()
  let entered!: () => void, finish!: () => void, signal: AbortSignal | undefined
  const running = new Promise<void>(resolve => { entered = resolve })
  const runner = vi.fn<RefinementRunner>().mockImplementationOnce(async (_request, activeSignal) => {
    signal = activeSignal; entered()
    return new Promise((_resolve, reject) => { finish = () => reject(new Error('Worker exited')) })
  }).mockResolvedValue(output())
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config)
  const notes = notesFor(store, refinement)
  const generation = notes.generate(id); await running
  let released = false
  const reserved = notes.reserveRecording().then(release => { released = true; return release })
  await Promise.resolve()
  expect(signal?.aborted).toBe(true)
  expect(released).toBe(false)
  finish(); const release = await reserved; await generation
  expect(store.get(id).refinement?.status).toBe('pending')
  expect(store.transcript(id)[0].text).toBe('Live name')
  await notes.generate(id); expect(runner).toHaveBeenCalledOnce()
  release(); await notes.generate(id)
  expect(store.get(id).refinement?.status).toBe('completed')
})

it('rejects invalid timestamp output without deleting original segments', async () => {
  const { store, id } = fixture()
  const bad = output(); bad.sources.mic.segments[0].end_ms = 1100
  const refinement = new MeetingRefinement(store, async () => bad, () => {})
  refinement.register(id, config)
  await expect(refinement.ensure(id, new AbortController().signal)).rejects.toBeInstanceOf(RefinementError)
  expect(store.transcript(id).map(s => s.id)).toEqual(['live'])
})

it('rolls back transcript and search replacement if any database insert fails', async () => {
  const { store, id } = fixture()
  store.db.exec(`CREATE TRIGGER fail_refinement BEFORE INSERT ON transcript_segments
    WHEN new.id LIKE 'refined-%' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END;`)
  const refinement = new MeetingRefinement(store, async () => output(), () => {})
  refinement.register(id, config)
  await expect(refinement.ensure(id, new AbortController().signal)).rejects.toThrow('did not replace')
  expect(store.transcript(id)[0].text).toBe('Live name')
  expect(store.db.prepare("SELECT text FROM transcript_fts WHERE transcript_fts MATCH 'Live'").get()).toEqual({ text: 'Live name' })
  expect(store.get(id).refinement?.status).toBe('failed')
})

it('does not overwrite transcript changes made while the worker was running', async () => {
  const { store, id } = fixture()
  const refinement = new MeetingRefinement(store, async () => {
    store.db.prepare("UPDATE transcript_segments SET text='Updated text' WHERE meetingId=?").run(id)
    return output()
  }, () => {})
  refinement.register(id, config)
  await expect(refinement.ensure(id, new AbortController().signal)).rejects.toThrow('changed during refinement')
  expect(store.transcript(id)[0].text).toBe('Updated text')
})

it('recovers interrupted refinement and cascades both original and candidate data on deletion', () => {
  const { store, id } = fixture()
  const refinement = new MeetingRefinement(store, async () => output(), () => {})
  refinement.register(id, config)
  store.db.prepare("UPDATE meeting_refinements SET status='running',originalTranscript='private',result='private' WHERE meetingId=?").run(id)
  refinement.recover()
  expect(store.get(id).refinement?.status).toBe('pending')
  store.db.prepare('DELETE FROM meetings WHERE id=?').run(id)
  expect(store.db.prepare('SELECT * FROM meeting_refinements').all()).toEqual([])
})

it('serializes two meetings so small and notes never run concurrently', async () => {
  const { store, id } = fixture(), second = addMeeting(store)
  let entered!: () => void, finish!: () => void
  const running = new Promise<void>(resolve => { entered = resolve })
  const runner = vi.fn<RefinementRunner>().mockImplementationOnce(async () => {
    entered(); await new Promise<void>(resolve => { finish = resolve }); return output()
  }).mockResolvedValue(output())
  const refinement = new MeetingRefinement(store, runner, () => {})
  refinement.register(id, config); refinement.register(second, config)
  const notes = notesFor(store, refinement)
  const firstJob = notes.generate(id); await running
  const secondJob = notes.generate(second)
  await Promise.resolve(); expect(runner).toHaveBeenCalledOnce()
  finish(); await Promise.all([firstJob, secondJob])
  expect(runner).toHaveBeenCalledTimes(2)
  expect(store.get(second).refinement?.status).toBe('completed')
})
