import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect,it } from 'vitest'
import { SpeakerManagement,SpeakerCorrection } from './SpeakerManagement'
import type { MeetingDetail } from '../../../shared/meetings'
import { transcriptSpeaker } from '../../../shared/speaker-label'
import { Transcript } from './Transcript'
import { defaultHotkeys, type Phase2Snapshot } from '../../../shared/phase2'

it('shows three numbered cloud speakers in live captions and preserves renamed names in exports',()=>{
  const ids=['you','dg-system-stream-0','dg-system-stream-1']
  const segments=ids.map((speakerId,i)=>({id:'line-'+i,meetingId:'meeting',source:i===0?'mic' as const:'system' as const,
    speakerId,text:'Line '+i,startMs:i*1000,endMs:(i+1)*1000,isFinal:i!==2}))
  const voiceSpeakers=ids.map((id,i)=>({id,source:i===0?'mic' as const:'system' as const,displayName:'Speaker '+(i+1),status:'confirmed' as const,mergedInto:null}))
  const snapshot:Phase2Snapshot={mode:'online',state:'recording',busy:false,consentRequest:1,
    config:{title:'Cloud',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null},segments,voiceSpeakers,
    // No assignments yet: provider IDs in segments must still be rendered.
    sessionId:'meeting',error:null,notice:'',pauses:[],levels:{mic:null,system:null},revision:1,ready:true,
    hotkeys:defaultHotkeys,activeHotkeys:[],hotkeyErrors:[],collapsed:false,opacity:.95,engine:{ready:true,message:'Cloud'}}
  const html=renderToStaticMarkup(createElement(Transcript,{snapshot}))
  for(const label of ['Speaker 1','Speaker 2','Speaker 3'])expect(html).toContain(label)
  expect(html).not.toContain('>Remote<')
  expect(html).not.toContain('>You<')
  const names={mic:'You',system:'Remote',[ids[1]]:'Navya'}
  expect(transcriptSpeaker(segments[1],names)).toBe('Navya')
  expect(transcriptSpeaker({...segments[1],speakerId:'dg-missing'},names)).toBe('Unknown')
})

it('renders separate names and source-safe correction controls for a shared microphone',()=>{
  const detail:MeetingDetail={meeting:{id:'meeting',title:'Test',recordingStatus:'completed',startedAt:0,endedAt:2000,duration:2000,
    notesStatus:'pending',microphoneAudioPath:null,systemAudioPath:null,createdAt:0,updatedAt:0,error:null,notesMessage:null,
    actionItemCount:0,pendingActionCount:0,reviewedAt:null,titleOrigin:'generated'},insights:null,actions:[],speakers:{mic:'You',system:'Remote','spk-a':'Navya'},
    transcript:[{id:'s',meetingId:'meeting',source:'mic',speakerId:'spk-a',text:'Original text',startMs:100,endMs:2000,isFinal:true}],
    diarization:{microphoneMode:'shared',message:'Active',canUndo:true,assignments:{s:{speakerId:'spk-a',status:'tentative',confidence:0.5}},
      speakers:[{id:'spk-a',source:'mic',displayName:'Navya',status:'tentative',mergedInto:null}]}}
  const command=async()=>{}
  const management=renderToStaticMarkup(createElement(SpeakerManagement,{detail,command,busy:false}))
  expect(management).toContain('Save speaker name');expect(management).toContain('Undo last speaker change');expect(management).toContain('Refine saved speaker labels')
  const correction=renderToStaticMarkup(createElement(SpeakerCorrection,{detail,segmentId:'s',command,busy:false}))
  expect(correction).toContain('tentative');expect(correction).toContain('Unknown');expect(correction).not.toContain('value="you"')
  expect(transcriptSpeaker(detail.transcript[0],detail.speakers)).toBe('Navya')
})
