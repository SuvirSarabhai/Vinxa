import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it} from 'vitest'
import {ProcessingProgress} from './ProcessingProgress'
import type {MeetingDetail} from '../../../shared/meetings'
function detail(progress:MeetingDetail['progress'],status='processing') {
  return {meeting:{notesStatus:status,notesMessage:null},progress} as MeetingDetail
}
it('shows measured chunk counts and an indeterminate bar for provider work',()=>{
  const counted=renderToStaticMarkup(createElement(ProcessingProgress,{detail:detail({stage:'chunks',completed:2,total:5,message:'Analyzing chunks'})}))
  expect(counted).toContain('2/5');expect(counted).toContain('value="2"');expect(counted).not.toContain('40%')
  const waiting=renderToStaticMarkup(createElement(ProcessingProgress,{detail:detail({stage:'provider',completed:0,total:null,message:'Checking provider'})}))
  expect(waiting).toContain('<progress');expect(waiting).not.toContain('value=')
  expect(waiting).toContain('loading-spinner')
})
it('never animates a provider failure and only shows 100 percent after notes are saved',()=>{
  const failed=renderToStaticMarkup(createElement(ProcessingProgress,{detail:detail({stage:'failed',completed:0,total:null,message:'Provider unavailable'},'failed')}))
  expect(failed).not.toContain('loading-spinner');expect(failed).toContain('Provider unavailable')
  const done=renderToStaticMarkup(createElement(ProcessingProgress,{detail:detail({stage:'completed',completed:1,total:1,message:'Saved'},'completed')}))
  expect(done).toContain('100%')
})
