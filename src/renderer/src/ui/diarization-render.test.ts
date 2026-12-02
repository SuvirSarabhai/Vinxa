import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect,it } from 'vitest'
import { SpeakerManagement,SpeakerCorrection } from './SpeakerManagement'
import type { MeetingDetail } from '../../../shared/meetings'
import { transcriptSpeaker } from '../../../shared/speaker-label'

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
