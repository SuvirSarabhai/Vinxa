import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Phase5Tools } from '../Phase5'
import { canBookmark } from './ToolsShared'
import { SalesforceSettings, salesforceDeliveries } from './SalesforceSettings'

it('defaults to Audio import with three accessible tabs and no redundant or removed tools',()=>{
  const html=renderToStaticMarkup(createElement(Phase5Tools,{embedded:true}))
  expect(html.match(/role="tab"/g)).toHaveLength(3)
  expect(html).toContain('aria-labelledby="tool-tab-audio"')
  expect(html).toContain('id="tool-tab-audio" role="tab" aria-selected="true"')
  expect(html).not.toContain('Mock CRM')
  expect(html).not.toContain('Remote speaker clustering')
  expect(html).not.toContain('Saved session tools')
  expect(html).not.toContain('Choose a meeting')
  expect(html).not.toContain('Drag and drop')
  expect(html).toContain('Loading transcription settings')
})

it('allows bookmarks only for an active, unpaused and nonbusy recording',()=>{
  expect(canBookmark({state:'recording',sessionId:'active',busy:false})).toBe(true)
  expect(canBookmark({state:'recording',sessionId:null,busy:false})).toBe(false)
  expect(canBookmark({state:'recording',sessionId:'active',busy:true})).toBe(false)
  expect(canBookmark()).toBe(false)
  for(const state of ['idle','awaiting-consent','paused','stopping','completed','error','interrupted'] as const)expect(canBookmark({state,sessionId:'active',busy:false})).toBe(false)
})

it('keeps required Salesforce fields, v61.0 and secure actions instead of mockup-only controls',()=>{
  const html=renderToStaticMarkup(createElement(SalesforceSettings,{meetingId:''}))
  expect(html).toContain('value="v61.0"')
  expect(html.match(/required=""/g)).toHaveLength(7)
  expect(html).toContain('Enter token securely and verify mapping')
  expect(html).toContain('Audio and transcript are excluded')
  expect(html).not.toContain('local mock connector')
  expect(html).not.toContain('Test connection')
  expect(html).not.toContain('Save integration')
  expect(html).toContain('disabled="">Review and send to Salesforce')
})

it('shows Salesforce deliveries without exposing removed local CRM history',()=>{
  const rows=['https://org.my.salesforce.com/services/data/v61.0/sobjects/Meeting__c','http://127.0.0.1:4319/vinxa/decisions','https://org.my.salesforce.com.evil.test/services/data/v61.0','invalid'].map(endpoint=>({endpoint,recordId:'record',status:'sent',sentAt:1}))
  expect(salesforceDeliveries(rows)).toEqual([rows[0]])
})
