import type {Session} from 'electron'
import type {MeetingStore} from './db/repository'
import type {AIProviderId} from '../shared/ai-provider'
import type {Fetcher} from './insights/http'
type Counters={blocked:number;allowedCloud:number}
export function loopback(url:URL):boolean {
 return ['localhost','127.0.0.1','[::1]'].includes(url.hostname.toLowerCase())
}
export class NetworkGuard {
 private counters:Counters={blocked:0,allowedCloud:0}
 private policy=()=>false
 private aiPolicy:()=>{provider:AIProviderId;cloudConsent:boolean}=()=>({provider:'ollama',cloudConsent:false})
 configureAI(policy:typeof this.aiPolicy):void{this.aiPolicy=policy}
 recordSalesforceRequest(url:URL):void{
  if(url.protocol!=='https:'||!/^[-a-z0-9.]+\.my\.salesforce\.com$/i.test(url.hostname)||url.username||url.password||url.port||url.hash||url.search)throw new Error('Salesforce request refused by network policy.')
  this.counters.allowedCloud++
  this.persist?.(this.status())
 }
 aiFetcher(provider:AIProviderId,probe=false,authorizedJob=false):Fetcher{
  return async(input,init)=>{
   const value=typeof input==='string'?input:input instanceof URL?input.toString():input.url
   const url=new URL(value),method=(init?.method??'GET').toUpperCase()
   const endpoints={groq:['https://api.groq.com','/openai/v1/models','/openai/v1/chat/completions'],claude:['https://api.anthropic.com','/v1/models','/v1/messages'],openai:['https://api.openai.com','/v1/models','/v1/responses']} as const
   const target=provider==='ollama'?undefined:endpoints[provider]
   const selected=this.aiPolicy()
   const allowed=provider==='ollama'
    ? url.origin==='http://127.0.0.1:11434'&&((method==='GET'&&url.pathname==='/api/tags')||(method==='POST'&&url.pathname==='/api/chat'))
    : !!target&&(probe||authorizedJob||selected.provider===provider&&selected.cloudConsent)&&url.origin===target[0]&&
      ((method==='GET'&&url.pathname===target[1])||(method==='POST'&&url.pathname===target[2]))
   const catalogCursor=provider==='claude'&&method==='GET'&&url.pathname==='/v1/models'&&
    [...url.searchParams.keys()].length===1&&url.searchParams.has('after_id')&&/^[a-zA-Z0-9_.:-]{1,160}$/.test(url.searchParams.get('after_id')??'')
   if(!allowed||url.username||url.password||(url.search&&!catalogCursor)||url.hash){
    this.counters.blocked++;try{this.persist?.(this.status())}catch{/* Request remains blocked. */}
    throw new Error('AI provider request blocked by Vinxa privacy settings.')
   }
   if(provider!=='ollama'){
    this.counters.allowedCloud++
    try{this.persist?.(this.status())}catch{throw new Error('The cloud privacy audit could not be saved.')}
   }
   return fetch(input,{...init,redirect:'error'})
  }
 }
 private persist?:(counts:Counters)=>void
 configure(cloudEnabled:()=>boolean,store?:MeetingStore):void{
  this.policy=cloudEnabled
  if(store){
   try{const counts=JSON.parse(store.setting('network-counts')??'{}');if(Number.isSafeInteger(counts.blocked)&&counts.blocked>=0&&Number.isSafeInteger(counts.allowedCloud)&&counts.allowedCloud>=0)this.counters=counts}catch{/* Invalid counters start at zero. */}
   this.persist=counts=>store.setSetting('network-counts',JSON.stringify(counts))
  }
 }
 detach():void{this.policy=()=>false;this.aiPolicy=()=>({provider:'ollama',cloudConsent:false});this.persist=undefined}
 status():Counters{return {...this.counters}}
 allow(input:string,notes=false):boolean{
  let url:URL;try{url=new URL(input)}catch{return false}
  if(!['http:','https:','ws:','wss:'].includes(url.protocol))return true
  if(loopback(url)&&!url.username&&!url.password)return true
  const allowed=notes&&this.policy()&&url.origin==='https://api.openai.com'&&url.pathname==='/v1/responses'&&!url.username&&!url.password
  this.counters[allowed?'allowedCloud':'blocked']++
  // Never permit a request if its privacy audit cannot be persisted.
  try{this.persist?.(this.status())}catch{return false}
  return allowed
 }
 /** Main-process speech transport only. Renderer requests remain blocked. */
 authorizeDeepgram(enabled:boolean):void {
  if(!enabled)throw new Error('Deepgram is disabled in Offline mode.')
  this.counters.allowedCloud++
  this.persist?.(this.status())
 }
 install(session:Session):void{
  session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(details,callback)=>{
   callback({cancel:!this.allow(details.url)})
  })
 }
 async fetch(input:Parameters<typeof fetch>[0],init?:RequestInit):Promise<Response>{
  const url=typeof input==='string'?input:input instanceof URL?input.toString():input.url
  if(!this.allow(url,true))throw new Error('External request blocked by Vinxa privacy settings.')
  return fetch(input,{...init,redirect:'error'})
 }
}
export const networkGuard=new NetworkGuard()
export const guardedFetch:typeof fetch=(input,init)=>networkGuard.fetch(input,init)
