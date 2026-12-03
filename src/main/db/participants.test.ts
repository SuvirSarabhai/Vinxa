import { it, expect } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { MeetingStore } from './repository'
import { migrations } from './migrations'
import { searchMeetings } from './search'
import { meetingMarkdown } from '../export/markdown'
import { meetingHtml } from '../export/pdf'

it('renames stable participants across transcript, action owners, search, bookmarks and exports without rewriting original rows', () => {
  const folder = mkdtempSync(join(tmpdir(),'vinxa-people-')), id = randomUUID()
  let store = new MeetingStore(folder)
  try {
    store.create(id,{title:'Planning',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null},100)
    store.saveFinal({id:'one',meetingId:id,source:'mic',speakerId:'you',text:'You will send the concrete plan.',startMs:0,endMs:1000,isFinal:true})
    store.saveFinal({id:'two',meetingId:id,source:'system',speakerId:'remote',text:'We agreed.',startMs:1000,endMs:2000,isFinal:true})
    store.db.prepare('INSERT INTO bookmarks VALUES (?,?,?,?)').run(randomUUID(),id,500,'Plan')
    store.recording(id,'completed',2100)
    store.replaceInsights(id,{summary:'You will send the concrete plan.',decisions:[],actionItems:[{task:'Send concrete plan',owner:'You',due:null,status:'pending'}]},'fixture','fixture')
    const originals = store.db.prepare('SELECT * FROM transcript_segments').all()
    const originalActions = store.db.prepare('SELECT * FROM action_items').all()
    expect(store.get(id).participants).toHaveLength(2)
    expect(() => store.renameParticipant(id,'you','  ')).toThrow()
    store.renameParticipant(id,'you','  Navya  ')
    expect(() => store.renameParticipant(id,'remote','NAVYA')).toThrow('already')
    store.close(); store = new MeetingStore(folder)
    const detail = store.get(id)
    expect(detail.speakers.you).toBe('Navya')
    expect(detail.actions[0].owner).toBe('Navya')
    expect(detail.insights?.summary).toBe('You will send the concrete plan.')
    expect(detail.bookmarks?.[0].atMs).toBe(500)
    expect(searchMeetings(store,'Navya').find(result=>result.category==='Transcript')).toMatchObject({speaker:'Navya',segmentId:'one'})
    expect(searchMeetings(store,'Navya concrete').some(result=>result.category==='Action item')).toBe(true)
    expect(meetingMarkdown(detail)).toContain('Navya')
    expect(meetingHtml(detail)).toContain('Navya')
    expect(store.db.prepare('SELECT * FROM transcript_segments').all()).toEqual(originals)
    expect(store.db.prepare('SELECT * FROM action_items').all()).toEqual(originalActions)
  } finally {store.close();rmSync(folder,{recursive:true,force:true})}
})

it('backs up an existing database including its WAL before an additive migration', () => {
  const folder=mkdtempSync(join(tmpdir(),'vinxa-backup-')), file=join(folder,'meetings.sqlite3')
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,appliedAt INTEGER NOT NULL)')
  for (const migration of migrations.slice(0,-1)) {db.exec(migration.sql);db.prepare('INSERT INTO schema_migrations VALUES (?,0)').run(migration.version)}
  const id=randomUUID()
  db.prepare("INSERT INTO meetings(id,title,startedAt,recordingStatus,createdAt,updatedAt) VALUES (?,'Preserved',0,'completed',0,0)").run(id)
  let store:MeetingStore|undefined
  try {
    store=new MeetingStore(folder)
    const path=join(folder,'backups',readdirSync(join(folder,'backups')).find(name=>name.startsWith('before-schema-'))!)
    expect(existsSync(path)).toBe(true)
    const backup=new Database(path,{readonly:true})
    try {
      expect(backup.prepare('SELECT title FROM meetings WHERE id=?').get(id)).toEqual({title:'Preserved'})
      expect(backup.prepare('SELECT MAX(version) version FROM schema_migrations').get()).toEqual({version:migrations.at(-2)!.version})
    } finally {backup.close()}
    expect(store.get(id).meeting.title).toBe('Preserved')
  } finally {store?.close();db.close();rmSync(folder,{recursive:true,force:true})}
})
