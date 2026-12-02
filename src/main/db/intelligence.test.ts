import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from './repository'
import { editIntelligence, reviewIntelligence, undoIntelligence } from './intelligence'
import { searchMeetings } from './search'
import { meetingMarkdown } from '../export/markdown'
import { meetingHtml } from '../export/pdf'
import { deleteMeeting } from '../delete-meeting'
import { notesText } from '../../shared/notes-format'

const stores:MeetingStore[] = [], folders:string[] = []
function fixture() {
  const folder=mkdtempSync(join(tmpdir(),'vinxa-intelligence-')); folders.push(folder)
  const store=new MeetingStore(folder); stores.push(store)
  const id=randomUUID()
  store.create(id,{title:'Planning',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null},1000)
  store.saveFinal({id:'first',meetingId:id,source:'mic',speakerId:'you',text:'Navya will send the Vinxa plan on Monday.',startMs:100,endMs:1100,isFinal:true})
  store.saveFinal({id:'second',meetingId:id,source:'system',speakerId:'remote',text:'We decided to ship Vinxa.',startMs:1200,endMs:2000,isFinal:true})
  store.recording(id,'completed',4000)
  const insights={summary:'Vinxa release planning.',notes:[{title:'Release',bullets:[{text:'Navya will send the plan.',sourceIds:['first','second']}]}],decisions:[{text:'Ship Vinxa',atMs:1200}],actionItems:[{task:'Send the plan',owner:'Navya',due:null,status:'pending' as const}]}
  const sources={summary:'first',decisions:['second'],actions:['first']}
  store.replaceInsights(id,insights,'mock','mock',sources)
  return {store,id,folder,insights,sources}
}
afterEach(()=>{for(const store of stores.splice(0)) if(store.db.open) store.close();for(const folder of folders.splice(0))rmSync(folder,{recursive:true,force:true})})

describe('meeting intelligence persistence',()=>{
  it('saves topic notes, multiple citations, provenance and search across restart',()=>{
    const {store,id,folder}=fixture()
    editIntelligence(store,id,{section:'notes',notes:[{title:'Next steps',bullets:[{text:'Edited roadmapneedle',sourceIds:['first','second']}]}]})
    store.rename(id,'Renamedtitleneedle')
    reviewIntelligence(store,id,true)
    expect(searchMeetings(store,'roadmapneedle')[0]).toMatchObject({category:'Notes',segmentId:'first'})
    expect(searchMeetings(store,'Renamedtitleneedle')[0].category).toBe('Title')
    store.close()
    const reopened=new MeetingStore(folder);stores.push(reopened)
    const detail=reopened.get(id)
    expect(detail.insights?.notes?.[0].bullets[0].sourceIds).toEqual(['first','second'])
    expect(detail.intelligence?.origins.notes).toBe('edited')
    expect(detail.meeting.reviewedAt).toBeTypeOf('number')
    expect(detail.meeting.titleOrigin).toBe('edited')
    expect(notesText(detail,true)).toContain('Edited roadmapneedle')
    expect(meetingMarkdown(detail)).toContain(notesText(detail,true))
    expect(meetingHtml(detail)).toContain('Edited roadmapneedle')
  })
  it('keeps edits by default, regenerates only the selected section, and undoes replacements after restart',()=>{
    const {store,id,folder,insights,sources}=fixture()
    editIntelligence(store,id,{section:'summary',text:'User reviewed summary'})
    reviewIntelligence(store,id,true)
    store.replaceInsights(id,{...insights,summary:'New generated summary',notes:[{title:'Updated',bullets:[{text:'Updated bullet',sourceIds:['second']}]}]},'mock','mock',sources)
    expect(store.get(id).insights?.summary).toBe('User reviewed summary')
    expect(store.get(id).insights?.notes?.[0].title).toBe('Updated')
    expect(store.meeting(id).reviewedAt).toBeNull()
    store.replaceInsights(id,{...insights,summary:'Explicit replacement'},'mock','mock',sources,{section:'summary',replaceEdits:true})
    expect(store.get(id).insights?.summary).toBe('Explicit replacement')
    expect(store.get(id).insights?.notes?.[0].title).toBe('Updated')
    store.close();const reopened=new MeetingStore(folder);stores.push(reopened)
    undoIntelligence(reopened,id)
    expect(reopened.get(id).insights?.summary).toBe('User reviewed summary')
    expect(reopened.get(id).intelligence?.origins.summary).toBe('edited')
    expect(reopened.get(id).intelligence?.sources.summary).toEqual(['first'])
  })
  it('edits decisions and action owners/dates without losing IDs, statuses or evidence',()=>{
    const {store,id}=fixture(), action=store.get(id).actions[0]
    editIntelligence(store,id,{section:'actions',actions:[{...action,task:'Editedtaskneedle',owner:'Aarav',due:'2026-12-04',status:'done',sourceIds:['first']}]})
    editIntelligence(store,id,{section:'decisions',decisions:[{text:'Editeddecisionneedle',atMs:1200,sourceIds:['second']}]})
    expect(store.get(id).actions[0]).toMatchObject({id:action.id,owner:'Aarav',due:'2026-12-04',status:'done'})
    expect(searchMeetings(store,'Editedtaskneedle')[0].segmentId).toBe('first')
    expect(searchMeetings(store,'Editeddecisionneedle')[0].segmentId).toBe('second')
    expect(store.list().stats.pendingActions).toBe(0)
  })
  it('rejects unknown and cross-meeting citations atomically including undo history',()=>{
    const {store,id,insights,sources}=fixture()
    const before=store.get(id), versions=store.db.prepare('SELECT COUNT(*) n FROM notes_versions').get()
    expect(()=>store.replaceInsights(id,{...insights,notes:[{title:'Unsafe',bullets:[{text:'Invented',sourceIds:['missing']}]}]},'mock','mock',sources)).toThrow('citation')
    expect(()=>editIntelligence(store,id,{section:'decisions',decisions:[{text:'Invalid',atMs:100,sourceIds:['second']}]})).toThrow('timestamp')
    expect(store.get(id)).toEqual(before)
    expect(store.db.prepare('SELECT COUNT(*) n FROM notes_versions').get()).toEqual(versions)
    expect(()=>store.replaceInsights(id,{...insights,notes:[{title:'Unsafe',bullets:[{text:'No source',sourceIds:[]}]}]},'mock','mock',sources)).toThrow('evidence')
  })
  it('removes all note versions, citations, topic text and FTS entries on deletion',async()=>{
    const {store,id}=fixture()
    editIntelligence(store,id,{section:'summary',text:'Secret edited summary'})
    await deleteMeeting(store,id)
    for(const table of ['notes_sections','note_evidence','notes_versions','insight_meta','notes_fts'])expect(store.db.prepare('SELECT * FROM '+table).all()).toEqual([])
  })
})
