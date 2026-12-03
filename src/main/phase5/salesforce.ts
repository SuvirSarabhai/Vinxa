import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { MeetingStore } from '../db/repository'
import type { KeyEncryption } from '../insights/settings'
import { assertMeetingIdle, deletionPending } from '../delete-meeting'
import { salesforceConfigSchema, salesforceRecordId, type SalesforceConfig } from '../../shared/salesforce'
import { networkGuard } from '../network-guard'

const storedSchema=z.object({config:salesforceConfigSchema,encryptedToken:z.string(),verifiedAt:z.number()}).strict()
const description=z.object({createable:z.boolean(),updateable:z.boolean(),fields:z.array(z.object({name:z.string(),type:z.string(),length:z.number().optional(),externalId:z.boolean().optional(),unique:z.boolean().optional(),createable:z.boolean().optional(),updateable:z.boolean().optional(),autoNumber:z.boolean().optional()}))})
export class SalesforceConnector {
  constructor(private store:MeetingStore,private encryption:KeyEncryption,private fetcher:typeof fetch=fetch){}
  private stored(){const raw=this.store.setting('salesforce-configuration');return raw?storedSchema.parse(JSON.parse(raw)):undefined}
  view(){const value=this.stored();return value?{configured:true,config:value.config,verifiedAt:value.verifiedAt}:{configured:false}}
  disconnect(){this.store.setSetting('salesforce-configuration','')}
  private async call(config:SalesforceConfig,token:string,path:string,init:RequestInit={}){
    const url=new URL(path,config.origin)
    if(url.origin!==new URL(config.origin).origin||!url.pathname.startsWith(`/services/data/${config.apiVersion}/sobjects/`))throw new Error('Salesforce endpoint refused.')
    networkGuard.recordSalesforceRequest(url)
    let response:Response
    try{response=await this.fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}})}
    catch{throw new Error('Salesforce could not be reached. Check your connection and instance; saved meeting data was retained.')}
    if(response.status===401)throw new Error('Salesforce access token expired or was rejected. Reconnect securely; saved notes are unchanged.')
    if(!response.ok)throw new Error(`Salesforce returned HTTP ${response.status}. Check API permissions, field mapping, parent record and external ID uniqueness; saved notes are unchanged.`)
    return response
  }
  private async describe(config:SalesforceConfig,token:string){
    const response=await this.call(config,token,`/services/data/${config.apiVersion}/sobjects/${config.objectName}/describe`)
    const value=description.parse(await response.json()),external=value.fields.find(field=>field.name===config.externalIdField),parent=value.fields.find(field=>field.name===config.parentField),content=value.fields.find(field=>field.name===config.contentField)
    if(!value.createable||!value.updateable||!external?.externalId||!external.unique||!external.createable||!external.updateable||external.type!=='string'||(external.length??0)<64||parent?.type!=='reference'||!parent.createable||!parent.updateable||!content?.createable||!content.updateable||!['textarea','string'].includes(content.type))throw new Error('Salesforce mapping is not ready. Use a writable object, a writable unique Text External ID (at least 64 characters), a writable parent lookup, and a writable text/long-text content field.')
    return {value,contentLimit:content.length??0}
  }
  async configure(input:SalesforceConfig,token:string){
    const config=salesforceConfigSchema.parse(input)
    if(!this.encryption.isEncryptionAvailable())throw new Error('Windows secure key storage is unavailable.')
    if(!token.trim()||token.length>4096||/[\r\n\0]/.test(token))throw new Error('Invalid Salesforce access token.')
    await this.describe(config,token)
    const encryptedToken=this.encryption.encryptString(token).toString('base64')
    this.store.setSetting('salesforce-configuration',JSON.stringify({config,encryptedToken,verifiedAt:Date.now()}))
    return this.view()
  }
  async send(id:string,parentRecord:string,reviewedConfig?:SalesforceConfig){
    assertMeetingIdle(this.store,id)
    if(deletionPending(this.store,id))throw new Error('Finish deleting this meeting first.')
    const recordId=salesforceRecordId.parse(parentRecord),saved=this.stored()
    if(!saved||!this.encryption.isEncryptionAvailable())throw new Error('Connect Salesforce securely before sending.')
    if(reviewedConfig&&JSON.stringify(saved.config)!==JSON.stringify(reviewedConfig))throw new Error('Salesforce configuration changed after review. Review the destination again before sending.')
    let token:string
    try{token=this.encryption.decryptString(Buffer.from(saved.encryptedToken,'base64'))}catch{throw new Error('Reconnect Salesforce: the saved token could not be decrypted.')}
    const detail=this.store.get(id)
    if(!detail.insights||detail.meeting.notesStatus!=='completed')throw new Error('Generate and review completed notes before sending decisions.')
    const {config}=saved,checked=await this.describe(config,token)
    const content=['Decisions',...detail.insights.decisions.map(item=>'- '+item.text),'','Actions',...detail.actions.map(item=>`- ${item.task}; owner: ${item.owner??'Unassigned'}; due: ${item.due??'Unspecified'}; status: ${item.status}`)].join('\n')
    if(content.length>checked.contentLimit)throw new Error('The Salesforce content field is too short. Configure a longer text field; nothing was truncated or sent.')
    const origin=new URL(config.origin).origin,endpoint=`${origin}/services/data/${config.apiVersion}/sobjects/${config.objectName}`
    const external=createHash('sha256').update(JSON.stringify([origin,config.objectName,id,recordId])).digest('hex')
    const body:Record<string,string>={[config.parentField]:recordId,[config.contentField]:content}
    const name=checked.value.fields.find(field=>field.name==='Name')
    if(name?.createable&&!name.autoNumber)body.Name=('Vinxa meeting '+detail.meeting.title).slice(0,name.length??80)
    this.store.db.prepare("INSERT INTO crm_deliveries VALUES (?,?,?,'sending',NULL) ON CONFLICT(meetingId,recordId,endpoint) DO UPDATE SET status='sending',sentAt=NULL").run(id,recordId,endpoint)
    try{
      const response=await this.call(config,token,`/services/data/${config.apiVersion}/sobjects/${config.objectName}/${config.externalIdField}/${external}`,{method:'PATCH',body:JSON.stringify(body)})
      if(response.status!==204){const receipt=z.object({id:salesforceRecordId,success:z.literal(true)}).parse(await response.json());if(!receipt.id)throw new Error('Salesforce did not confirm the upsert.')}
      this.store.db.prepare("UPDATE crm_deliveries SET status='sent',sentAt=? WHERE meetingId=? AND recordId=? AND endpoint=?").run(Date.now(),id,recordId,endpoint)
    }catch(error){this.store.db.prepare("UPDATE crm_deliveries SET status='failed',sentAt=NULL WHERE meetingId=? AND recordId=? AND endpoint=?").run(id,recordId,endpoint);throw error}
  }
}
