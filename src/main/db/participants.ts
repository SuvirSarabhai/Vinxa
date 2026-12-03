import type { MeetingStore } from './repository'
import type { TranscriptSegment } from '../../shared/contracts'
import type { MeetingDetail } from '../../shared/meetings'

type Participant = NonNullable<MeetingDetail['participants']>[number]
/** A presentation registry derived lazily from actual transcript identities. */
export function participants(store: MeetingStore, id: string, transcript: TranscriptSegment[], names: Record<string,string>): Participant[] {
  const identities = new Map(transcript.filter(s => s.speakerId && s.speakerId !== 'unknown').map(s => [s.speakerId!, s.source]))
  const insert = store.db.prepare('INSERT OR IGNORE INTO meeting_participants VALUES (?,?,?,NULL)')
  for (const [speakerId, source] of identities) insert.run(id, speakerId, source)
  const rows = store.db.prepare('SELECT speakerId,source,displayName FROM meeting_participants WHERE meetingId=? ORDER BY rowid').all(id) as Omit<Participant,'name'>[]
  let number = 0
  return rows.filter(row => identities.has(row.speakerId)).map(row => {
    const existing = names[row.speakerId] ?? names[row.source]
    const local = row.speakerId === 'you'
    const meaningful = existing && !/^(?:Remote(?: \d+)?|Unknown)$/i.test(existing)
    const name = row.displayName ?? (local ? names.mic || 'You' : meaningful ? existing : 'Speaker ' + (++number))
    return {...row, name}
  })
}
export function resolveActionOwners(store: MeetingStore, id: string, people: Participant[], actions: {id:string;owner:string|null}[]): void {
  const insert = store.db.prepare('INSERT OR IGNORE INTO action_owners VALUES (?,?,?)')
  const lookup = store.db.prepare('SELECT speakerId FROM action_owners WHERE actionId=?')
  for (const action of actions) {
    const matches = people.filter(p => action.owner && p.name.toLocaleLowerCase() === action.owner.trim().toLocaleLowerCase())
    if (matches.length === 1) insert.run(action.id,id,matches[0].speakerId)
    const saved = lookup.get(action.id) as {speakerId:string}|undefined
    const person = people.find(p => p.speakerId === saved?.speakerId)
    if (person) action.owner = person.name
    else if(saved){
      const remembered=store.db.prepare('SELECT displayName FROM meeting_participants WHERE meetingId=? AND speakerId=?').get(id,saved.speakerId) as {displayName:string|null}|undefined
      if(remembered?.displayName)action.owner=remembered.displayName
    }
  }
}
export function renameParticipant(store: MeetingStore, id:string, speakerId:string, input:string): void {
  const name = input.trim()
  if (!name || name.length > 160) throw new Error('Enter a participant name of 1–160 characters.')
  const detail = store.get(id), people = detail.participants ?? []
  if (!people.some(p => p.speakerId === speakerId)) throw new Error('Participant was not found in this meeting.')
  if (people.some(p => p.speakerId !== speakerId && p.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('Another participant in this meeting already has that name.')
  store.db.prepare('UPDATE meeting_participants SET displayName=? WHERE meetingId=? AND speakerId=?').run(name,id,speakerId)
}
