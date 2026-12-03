import { randomUUID } from 'node:crypto'
import type { MeetingStore } from './repository'
import type { MeetingInsights } from '../../shared/contracts'
import type { NoteSources } from '../../shared/meetings'
import { intelligenceEditSchema, intelligenceMetaSchema, topicNoteSchema } from '../../shared/intelligence'
import type { IntelligenceEdit, IntelligenceSection, RegenerationOptions } from '../../shared/intelligence'

const sections: IntelligenceSection[] = ['summary', 'notes', 'decisions', 'actions']
const tables = ['meeting_notes', 'decisions', 'action_items', 'notes_sections', 'note_sources', 'note_evidence', 'insight_meta', 'claim_evidence', 'version_note_evidence'] as const
type Row = Record<string, string | number | null>

export function topicNotes(store: MeetingStore, id: string) {
  return (store.db.prepare('SELECT title,body FROM notes_sections WHERE meetingId=? ORDER BY position,id').all(id) as {title:string;body:string}[])
    .map(row => topicNoteSchema.parse({ title: row.title, bullets: JSON.parse(row.body) }))
}
function evidence(store: MeetingStore, id: string, target: string): string[] {
  return (store.db.prepare('SELECT segmentId FROM note_evidence WHERE meetingId=? AND targetId=? UNION SELECT segmentId FROM version_note_evidence WHERE meetingId=? AND targetId=?').all(id, target,id,target) as {segmentId:string}[]).map(row => row.segmentId)
}
export function intelligenceMeta(store: MeetingStore, id: string) {
  const rows = store.db.prepare('SELECT section,origin,language FROM insight_meta WHERE meetingId=?').all(id) as {section:IntelligenceSection;origin:'generated'|'edited';language:string}[]
  const targets = (table: 'decisions' | 'action_items', order: string) =>
    (store.db.prepare(`SELECT id FROM ${table} WHERE meetingId=? ORDER BY ${order}`).all(id) as {id:string}[]).map(row => evidence(store, id, row.id))
  return intelligenceMetaSchema.parse({
    origins: Object.fromEntries(sections.map(section => [section, rows.find(row => row.section === section)?.origin ?? 'generated'])),
    sources: { summary: evidence(store, id, id), decisions: targets('decisions', 'atMs,id'), actions: targets('action_items', 'rowid') },
    language: rows[0]?.language ?? 'en', canUndo: Boolean(store.db.prepare('SELECT 1 FROM notes_versions WHERE meetingId=?').get(id))
  })
}
function snapshot(store: MeetingStore, id: string): void {
  const data = Object.fromEntries(tables.map(table => [table, store.db.prepare(`SELECT * FROM ${table} WHERE meetingId=? ORDER BY rowid`).all(id)]))
  store.db.prepare('INSERT INTO notes_versions(meetingId,snapshot,createdAt) VALUES (?,?,?)').run(id, JSON.stringify(data), Date.now())
  // Bounded undo history, persisted across restarts.
  store.db.prepare('DELETE FROM notes_versions WHERE meetingId=? AND id NOT IN (SELECT id FROM notes_versions WHERE meetingId=? ORDER BY id DESC LIMIT 10)').run(id, id)
}
function assertEditable(store: MeetingStore, id: string): void {
  const meeting = store.meeting(id)
  if (!['completed', 'processing', 'interrupted', 'error'].includes(meeting.recordingStatus)) throw new Error('Finish saving the recording before editing notes.')
}
function validateSources(store: MeetingStore, id: string, sourceIds: string[]): void {
  if(!sourceIds.length)return
  const existing=new Set([...store.transcript(id),...store.originalTranscript(id)].map(s=>s.id))
  for(const row of store.db.prepare("SELECT segments FROM transcript_versions WHERE meetingId=? AND status='completed'").all(id) as {segments:string}[])
    for(const segment of JSON.parse(row.segments) as {id:string}[])existing.add(segment.id)
  if (new Set(sourceIds).size !== sourceIds.length || sourceIds.some(source => !existing.has(source))) {
    throw new Error('A note citation does not exist in this meeting.')
  }
}
function link(store: MeetingStore, id: string, target: string, ids: string[]): void {
  validateSources(store, id, ids)
  store.db.prepare('DELETE FROM note_evidence WHERE meetingId=? AND targetId=?').run(id, target)
  store.db.prepare('DELETE FROM note_sources WHERE meetingId=? AND targetId=?').run(id, target)
  store.db.prepare('DELETE FROM version_note_evidence WHERE meetingId=? AND targetId=?').run(id,target)
  const original=ids.filter(segment=>store.db.prepare('SELECT 1 FROM transcript_segments WHERE meetingId=? AND id=?').get(id,segment))
  for (const segment of ids) store.db.prepare(original.includes(segment)?'INSERT INTO note_evidence VALUES (?,?,?)':'INSERT INTO version_note_evidence VALUES (?,?,?)').run(id, target, segment)
  if (original.length) store.db.prepare('INSERT INTO note_sources VALUES (?,?,?)').run(id, target, original[0])
}
function clearTargets(store: MeetingStore, id: string, table: 'decisions' | 'action_items' | 'notes_sections'): void {
  const targets = store.db.prepare(`SELECT id FROM ${table} WHERE meetingId=?`).all(id) as {id:string}[]
  for (const target of targets) {
    link(store, id, target.id, [])
    store.db.prepare('DELETE FROM claim_evidence WHERE meetingId=? AND targetId=?').run(id,target.id)
  }
  store.db.prepare(`DELETE FROM ${table} WHERE meetingId=?`).run(id)
}
function changed(store: MeetingStore, id: string): void {
  store.db.prepare('UPDATE meetings SET reviewedAt=NULL,updatedAt=? WHERE id=?').run(Date.now(), id)
  store.db.prepare("UPDATE crm_deliveries SET status='stale' WHERE meetingId=? AND status='sent'").run(id)
}
function meta(store: MeetingStore, id: string, section: IntelligenceSection, origin: 'generated' | 'edited', language: string): void {
  store.db.prepare('INSERT INTO insight_meta VALUES (?,?,?,?) ON CONFLICT(meetingId,section) DO UPDATE SET origin=excluded.origin,language=excluded.language').run(id, section, origin, language)
}
function writeTopics(store: MeetingStore, id: string, notes: NonNullable<MeetingInsights['notes']>, origin: 'generated'|'edited'): void {
  clearTargets(store, id, 'notes_sections')
  notes.forEach((note, position) => {
    for (const bullet of note.bullets) {
      validateSources(store, id, bullet.sourceIds)
      if (origin === 'generated' && !bullet.sourceIds.length) throw new Error('Generated notes require transcript evidence.')
    }
    const target = randomUUID()
    store.db.prepare('INSERT INTO notes_sections VALUES (?,?,?,?,?,?)').run(target, id, position, note.title, JSON.stringify(note.bullets), origin)
    link(store, id, target, [...new Set(note.bullets.flatMap(bullet => bullet.sourceIds))])
  })
}
export function saveGenerated(store: MeetingStore, id: string, input: MeetingInsights, provider: string, model: string,
  sources?: NoteSources, options: RegenerationOptions = {}, language = 'en'): void {
  assertEditable(store, id)
  store.db.transaction(() => {
    const previous = store.get(id)
    const selected = sections.filter(section => (!options.section || options.section === 'all' || options.section === section) &&
      (options.replaceEdits || previous.intelligence?.origins[section] !== 'edited'))
    if (!selected.length) { store.notesStatus(id, 'completed', 'Edited sections kept. Choose Replace edited text to regenerate them.'); return }
    snapshot(store, id)
    if (!previous.insights) store.db.prepare('INSERT INTO meeting_notes VALUES (?,?,?,?,?)').run(id, '', provider, model, Date.now())
    if (selected.includes('summary')) {
      store.db.prepare(`INSERT INTO meeting_notes(meetingId,summary,provider,model,generatedAt) VALUES (?,?,?,?,?) ON CONFLICT(meetingId)
        DO UPDATE SET summary=excluded.summary,provider=excluded.provider,model=excluded.model,generatedAt=excluded.generatedAt`).run(id, input.summary, provider, model, Date.now())
      if (sources && input.summary.trim() && !sources.summary) throw new Error('A generated summary requires transcript evidence.')
      link(store, id, id, sources?.summary ? [sources.summary] : [])
    }
    if (selected.includes('notes')) writeTopics(store, id, input.notes ?? [], 'generated')
    if (selected.includes('decisions')) {
      clearTargets(store, id, 'decisions')
      for (const [index, item] of input.decisions.entries()) {
        const target = randomUUID(), source = sources?.decisions[index]
        if (sources && !source) throw new Error('A generated decision requires transcript evidence.')
        if (source) {
          validateSources(store, id, [source])
          const segment = store.transcript(id).find(s => s.id === source)!
          if (item.atMs < segment.startMs || item.atMs > segment.endMs) throw new Error('Decision timestamp is outside its cited segment.')
        }
        store.db.prepare('INSERT INTO decisions VALUES (?,?,?,?)').run(target, id, item.text, item.atMs)
        link(store, id, target, source ? [source] : [])
        if (sources?.decisionQuotes?.[index]) store.db.prepare('INSERT OR REPLACE INTO claim_evidence VALUES (?,?,?)').run(id,target,sources.decisionQuotes[index])
      }
    }
    if (selected.includes('actions')) {
      clearTargets(store, id, 'action_items')
      for (const [index, item] of input.actionItems.entries()) {
        const old = previous.actions.find(a => a.task === item.task && a.owner === item.owner && a.due === item.due)
        const target = old?.id ?? randomUUID(), source = sources?.actions[index]
        if (sources && !source) throw new Error('A generated action requires transcript evidence.')
        store.db.prepare('INSERT INTO action_items VALUES (?,?,?,?,?,?)').run(target, id, item.task, item.owner, item.due, old?.status ?? item.status)
        link(store, id, target, source ? [source] : [])
        if (sources?.actionQuotes?.[index]) store.db.prepare('INSERT OR REPLACE INTO claim_evidence VALUES (?,?,?)').run(id,target,sources.actionQuotes[index])
      }
    }
    for (const section of selected) meta(store, id, section, 'generated', language)
    changed(store, id)
    store.notesStatus(id, 'completed', 'Notes saved. Edited sections were kept unless replacement was confirmed. Undo is available.')
  })()
}
export function editIntelligence(store: MeetingStore, id: string, input: IntelligenceEdit): void {
  const patch = intelligenceEditSchema.parse(input)
  assertEditable(store, id)
  if (store.meeting(id).notesStatus === 'processing') throw new Error('Wait for note generation to finish before editing.')
  store.db.transaction(() => {
    snapshot(store, id)
    const previous = store.get(id)
    if (!previous.insights) store.db.prepare('INSERT INTO meeting_notes VALUES (?,?,?,?,?)').run(id, '', 'manual', '', Date.now())
    if (patch.section === 'summary') store.db.prepare('UPDATE meeting_notes SET summary=? WHERE meetingId=?').run(patch.text, id)
    else if (patch.section === 'notes') writeTopics(store, id, patch.notes, 'edited')
    else if (patch.section === 'decisions') {
      clearTargets(store, id, 'decisions')
      for (const item of patch.decisions) {
        const target = randomUUID()
        validateSources(store, id, item.sourceIds)
        if (item.sourceIds.length && !store.transcript(id).some(s => item.sourceIds.includes(s.id) && item.atMs >= s.startMs && item.atMs <= s.endMs)) throw new Error('Decision timestamp is outside its cited segments.')
        store.db.prepare('INSERT INTO decisions VALUES (?,?,?,?)').run(target, id, item.text, item.atMs)
        link(store, id, target, item.sourceIds)
      }
    } else {
      const knownIds = new Set(previous.actions.map(item => item.id))
      if (patch.actions.some(a => a.id && !knownIds.has(a.id))) throw new Error('Action item does not belong to this meeting.')
      clearTargets(store, id, 'action_items')
      for (const item of patch.actions) {
        const target = item.id ?? randomUUID()
        store.db.prepare('INSERT INTO action_items VALUES (?,?,?,?,?,?)').run(target, id, item.task, item.owner, item.due, item.status)
        link(store, id, target, item.sourceIds)
      }
    }
    meta(store, id, patch.section, 'edited', previous.intelligence?.language ?? 'en')
    changed(store, id)
    store.notesStatus(id, 'completed', 'Edits saved.')
  })()
}
export function undoIntelligence(store: MeetingStore, id: string): void {
  assertEditable(store, id)
  if (store.meeting(id).notesStatus === 'processing') throw new Error('Wait for note generation to finish before undoing.')
  store.db.transaction(() => {
    const version = store.db.prepare('SELECT id,snapshot FROM notes_versions WHERE meetingId=? ORDER BY id DESC LIMIT 1').get(id) as {id:number;snapshot:string}|undefined
    if (!version) throw new Error('No previous notes version is available.')
    const saved = JSON.parse(version.snapshot) as Record<string, Row[]>
    for (const table of tables) store.db.prepare(`DELETE FROM ${table} WHERE meetingId=?`).run(id)
    for (const table of tables) for (const row of saved[table] ?? []) {
      const columns = Object.keys(row)
      store.db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row))
    }
    store.db.prepare('DELETE FROM notes_versions WHERE id=?').run(version.id)
    changed(store, id)
    store.notesStatus(id, saved.meeting_notes.length ? 'completed' : 'pending', 'Previous notes restored.')
  })()
}
export function reviewIntelligence(store: MeetingStore, id: string, reviewed: boolean): void {
  assertEditable(store, id)
  if (reviewed && (!store.get(id).insights || store.meeting(id).notesStatus !== 'completed')) throw new Error('Complete and review the notes before marking them reviewed.')
  store.db.prepare('UPDATE meetings SET reviewedAt=?,updatedAt=? WHERE id=?').run(reviewed ? Date.now() : null, Date.now(), id)
}
