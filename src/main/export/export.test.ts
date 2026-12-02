import {describe,it,expect} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {MeetingStore} from '../db/repository'
import {meetingMarkdown} from './markdown'
import {meetingHtml} from './pdf'
import {notesText} from '../../shared/notes-format'
describe('persisted exports',()=>{it('escapes markup, preserves Hindi, timestamps, missing data and completed tasks',()=>{
 const dir=mkdtempSync(join(tmpdir(),'vinxa-export-'));const store=new MeetingStore(dir);const id=randomUUID()
 try {
 store.create(id,{title:'Hindi <script> & *meeting*',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},1000)
 store.saveFinal({id:randomUUID(),meetingId:id,source:'mic',speakerId:'you',text:'नमस्ते <img src=x> & plan',startMs:5000,endMs:6000,isFinal:true})
 store.recording(id,'completed',8000)
 const detail=store.get(id),md=meetingMarkdown(detail),html=meetingHtml(detail)
 expect(md).toContain('नमस्ते');expect(md).toContain('[00:00:05]');expect(md).toContain('Notes are not available')
 expect(html).toContain('&lt;script&gt;');expect(html).toContain('&lt;img src=x&gt;');expect(html).not.toContain('<img src=x>')
 store.replaceInsights(id,{summary:'सारांश',decisions:[{text:'Ship',atMs:5000}],actionItems:[{task:'Send plan',owner:null,due:null,status:'done'}]},'ollama','test')
 expect(meetingMarkdown(store.get(id))).toContain('- [x] Send plan')
 expect(meetingMarkdown(store.get(id))).not.toContain('Unassigned')
 }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})
it('renders previously saved notes without transcript artifacts while retaining the transcript',()=>{
 const dir=mkdtempSync(join(tmpdir(),'vinxa-saved-record-'));let store=new MeetingStore(dir);const id=randomUUID()
 try {
  store.create(id,{title:'Backend review',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},1000)
  const transcript={id:randomUUID(),meetingId:id,source:'mic' as const,speakerId:'you',text:'We discussed a PostgreSQL 17 migration risk. We approved PostgreSQL 17 for the backend. Rahul will migrate it by Friday.',startMs:5000,endMs:6000,isFinal:true}
  store.saveFinal(transcript);store.recording(id,'completed',8000)
  store.replaceInsights(id,{summary:'Backend review.',notes:[{title:'[00:00:05] Backend',bullets:[
    {text:'Speaker 1 said the PostgreSQL 17 migration risk was discussed. View in transcript.',sourceIds:[transcript.id]},
    {text:'PostgreSQL 17 was selected for the backend.',sourceIds:[transcript.id]},
    {text:'Migrate PostgreSQL 17 by Friday.',sourceIds:[transcript.id]}
   ]}],decisions:[{text:'[00:00:05] Use PostgreSQL 17 for the backend.',atMs:5000}],actionItems:[{task:'Migrate PostgreSQL 17',owner:'Rahul',due:'Friday',status:'pending'}]},'ollama','test')
  store.close();store=new MeetingStore(dir)
  const detail=store.get(id),copied=notesText(detail),md=meetingMarkdown(detail),html=meetingHtml(detail)
  for(const section of [copied,md.slice(0,md.indexOf('## Transcript')),html.slice(html.indexOf('<section><h2>Notes'),html.indexOf('<section class="transcript">'))]){
   expect(section).not.toContain('Speaker 1');expect(section).not.toContain('View in transcript');expect(section).not.toContain('[00:00:05]')
   expect(section).toContain('PostgreSQL 17');expect(section).toContain('Rahul');expect(section).toContain('Friday')
  }
  for(const noteSection of [copied.slice(copied.indexOf('Notes\n'),copied.indexOf('Decisions\n')),md.slice(md.indexOf('## Notes'),md.indexOf('## Decisions')),html.slice(html.indexOf('<section><h2>Notes'),html.indexOf('<section><h2>Decisions'))]){
   expect(noteSection).toContain('migration risk')
   expect(noteSection).not.toContain('selected for the backend')
   expect(noteSection).not.toContain('Migrate PostgreSQL 17 by Friday')
  }
  expect(html).toContain('<time>[00:00:05]</time>')
  expect(store.get(id).transcript).toEqual([transcript])
 }finally{store.close();rmSync(dir,{recursive:true,force:true})}
})})
