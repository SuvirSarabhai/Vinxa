import { afterEach,expect,it,vi } from 'vitest'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { MeetingStore } from '../db/repository'
import { SalesforceConnector } from './salesforce'
import { salesforceConfigSchema } from '../../shared/salesforce'
const stores:MeetingStore[]=[],folders:string[]=[]
afterEach(()=>{for(const store of stores)store.close();for(const folder of folders)rmSync(folder,{recursive:true,force:true});stores.length=folders.length=0})
const config={origin:'https://demo.my.salesforce.com',apiVersion:'v61.0',objectName:'Vinxa_Meeting__c',externalIdField:'Vinxa_Key__c',parentField:'Account__c',contentField:'Notes__c'}
const described={createable:true,updateable:true,fields:[
 {name:'Vinxa_Key__c',type:'string',externalId:true,unique:true,length:64,createable:true,updateable:true},
 {name:'Account__c',type:'reference',createable:true,updateable:true},
 {name:'Notes__c',type:'textarea',length:32000,createable:true,updateable:true}
]}
function fixture(){
 const folder=mkdtempSync(join(tmpdir(),'vinxa-salesforce-'));folders.push(folder);const store=new MeetingStore(folder);stores.push(store)
 const fetcher=vi.fn<typeof fetch>().mockImplementation(async(_url,init)=>init?.method==='PATCH'?Response.json({id:'a00'+'b'.repeat(15),success:true},{status:201}):Response.json(described))
 const secure={isEncryptionAvailable:()=>true,encryptString:(value:string)=>Buffer.from(value.split('').reverse().join('')),decryptString:(value:Buffer)=>value.toString().split('').reverse().join('')}
 return {store,fetcher,connector:new SalesforceConnector(store,secure,fetcher)}
}
it('rejects destinations outside the configured HTTPS Salesforce instance',()=>{
 for(const origin of ['http://demo.my.salesforce.com','https://demo.my.salesforce.com.evil.test','https://127.0.0.1','https://token@demo.my.salesforce.com','https://demo.my.salesforce.com/path'])expect(salesforceConfigSchema.safeParse({...config,origin}).success).toBe(false)
})
it('stores no plaintext token and retries the same meeting/parent through one external-ID URL',async()=>{
 const {store,fetcher,connector}=fixture(),id=randomUUID()
 await connector.configure(config,'test-salesforce-secret')
 expect(JSON.stringify(connector.view())).not.toContain('test-salesforce-secret')
 expect(store.setting('salesforce-configuration')).not.toContain('test-salesforce-secret')
 store.create(id,{title:'Review',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},100)
 store.saveFinal({id:'private',meetingId:id,source:'mic',speakerId:'you',text:'TRANSCRIPT_CANARY_NOT_FOR_CRM',startMs:0,endMs:100,isFinal:true})
 store.recording(id,'completed',1000);store.replaceInsights(id,{summary:'Review',decisions:[{text:'Review on Friday',atMs:0}],actionItems:[]},'test','test')
 await connector.send(id,'001'+'a'.repeat(15));await connector.send(id,'001'+'a'.repeat(15))
 const requests=fetcher.mock.calls.filter(([,init])=>init?.method==='PATCH')
 expect(String(requests[0][0])).toBe(String(requests[1][0]))
 expect(JSON.stringify(requests.map(([,init])=>init?.body))).not.toContain('TRANSCRIPT_CANARY_NOT_FOR_CRM')
 expect(requests[0][1]?.redirect).toBe('error')
 expect(store.db.prepare('SELECT status FROM crm_deliveries').get()).toEqual({status:'sent'})
})
it('requires a unique external-ID field before accepting a connection',async()=>{
 const {store,fetcher,connector}=fixture()
 fetcher.mockResolvedValueOnce(Response.json({...described,fields:described.fields.map(field=>({...field,unique:false}))}))
 await expect(connector.configure(config,'test-token')).rejects.toThrow('mapping is not ready')
 expect(store.setting('salesforce-configuration')).toBeUndefined()
})
