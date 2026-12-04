import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { MeetingDetail } from '../../../shared/meetings'
import { MeetingDetailView } from './MeetingIntelligence'
import { SavedTranscript, continuesPassage } from './SavedTranscript'

const fixture: MeetingDetail = {
  meeting: { id:'meeting', title:'Saved meeting', startedAt:0, endedAt:3000, duration:3000,
    recordingStatus:'completed', notesStatus:'completed', microphoneAudioPath:null, systemAudioPath:null,
    createdAt:0, updatedAt:0, error:null, notesMessage:null, actionItemCount:0, pendingActionCount:0,
    reviewedAt:null, titleOrigin:'generated' },
  speakers:{mic:'You',system:'Remote'}, insights:{summary:'Keep my saved summary', notes:[], decisions:[],actionItems:[]}, actions:[],
  transcript:[{id:'original-id',meetingId:'meeting',source:'mic',speakerId:'you',text:'Original words',startMs:1000,endMs:2000,isFinal:true}]
}

it('shows paused regeneration failure even when previous notes keep completed status',()=>{
  const message='Ollama is unavailable.'
  const detail={...fixture,meeting:{...fixture.meeting,notesMessage:message},progress:{stage:'paused' as const,completed:0,total:null,message}}
  const html=renderToStaticMarkup(createElement(MeetingDetailView,{detail,command:async()=>true,busy:false}))
  expect(html).toContain('Keep my saved summary')
  expect(html).toContain('Retry summary')
  expect(html.split(message)).toHaveLength(2)
  expect(html).not.toContain('100%')
  expect(html).not.toContain('loading-spinner')
})

it('does not label an empty failed section as generated or render a second empty-state prompt',()=>{
  const detail={...fixture,insights:null,meeting:{...fixture.meeting,notesStatus:'failed' as const,notesMessage:'Generation failed'}}
  const html=renderToStaticMarkup(createElement(MeetingDetailView,{detail,command:async()=>true,busy:false}))
  expect(html).not.toContain('class="provenance"')
  expect(html).not.toContain('class="document-empty"')
  expect(html).toContain('Generation failed')
})

it('preserves transcript IDs, words, seeking and missing-audio states',()=>{
  const html=renderToStaticMarkup(createElement(SavedTranscript,{detail:fixture,jump:'original-id',seek:null,onSeek:()=>{}}))
  expect(html).toContain('id="passage-original-id"')
  expect(html).toContain('Original words')
  expect(html).toContain('aria-label="Seek to 00:01"')
  expect(html).toContain('search-match')
  expect(html).toContain('No saved audio is available.')
  expect(html).not.toContain('vinxa-audio://')
})

it('locks generation and edits while a saved meeting is preparing its next generation',()=>{
  const detail={...fixture,progress:{stage:'refinement' as const,completed:0,total:null,message:'Preparing the saved transcript'}}
  const html=renderToStaticMarkup(createElement(MeetingDetailView,{detail,command:async()=>true,busy:false}))
  expect(html).toContain('aria-busy="true"')
  expect(html).toContain('<button disabled="">Edit summary</button>')
  expect(html).toContain('Cancel generation')
  expect(html).toContain('Keep my saved summary')
})

it('only visually groups touching passages with the same known voice and source',()=>{
  const previous=fixture.transcript[0], current={...previous,id:'next',startMs:previous.endMs,endMs:3000}
  expect(continuesPassage(previous,current)).toBe(true)
  expect(continuesPassage(previous,{...current,startMs:2500})).toBe(false)
  expect(continuesPassage(previous,{...current,speakerId:'another'})).toBe(false)
  expect(continuesPassage(previous,{...current,source:'system'})).toBe(false)
  expect(continuesPassage({...previous,speakerId:null},{...current,speakerId:null})).toBe(false)
})
