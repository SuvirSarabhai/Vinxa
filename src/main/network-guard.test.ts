import {it,expect,vi} from 'vitest'
import {NetworkGuard} from './network-guard'
import {aiProviderSchema} from '../shared/ai-provider'
it('authorizes cloud speech separately without opening renderer or offline network access',()=>{
 const guard=new NetworkGuard()
 expect(()=>guard.authorizeDeepgram(false)).toThrow('Offline')
 guard.authorizeDeepgram(true)
 expect(guard.status().allowedCloud).toBe(1)
 expect(guard.allow('wss://api.deepgram.com/v1/listen')).toBe(false)
 expect(guard.allow('https://api.deepgram.com/v1/listen',true)).toBe(false)
})
it('blocks external HTTP/HTTPS/WebSockets; allows loopback; counts without storing URLs',()=>{
 const guard=new NetworkGuard()
 for(const url of ['http://example.test','https://api.openai.com/v1/responses','wss://example.test'])expect(guard.allow(url,true)).toBe(false)
 for(const url of ['http://localhost:5173','http://127.0.0.1:11434/api/chat','ws://127.0.0.1:22345','http://[::1]:11434'])expect(guard.allow(url)).toBe(true)
 expect(guard.status()).toEqual({blocked:3,allowedCloud:0})
 guard.configure(()=>true)
 expect(guard.allow('https://api.openai.com/v1/responses',true)).toBe(true)
 expect(guard.allow('https://api.openai.com/v1/responses')).toBe(false)
 expect(guard.allow('https://api.openai.com.evil.test/v1/responses',true)).toBe(false)
 expect(guard.status()).toEqual({blocked:5,allowedCloud:1})
})
it('permits only the selected consented AI endpoint; probes are explicit and renderer cloud access remains blocked',async()=>{
 const guard=new NetworkGuard(),fetcher=vi.fn().mockImplementation(async()=>Response.json({}))
 vi.stubGlobal('fetch',fetcher)
 const endpoints={groq:'https://api.groq.com/openai/v1/chat/completions',claude:'https://api.anthropic.com/v1/messages',openai:'https://api.openai.com/v1/responses'}
 try{
  for(const provider of ['groq','claude','openai'] as const){
   await expect(guard.aiFetcher(provider)(endpoints[provider],{method:'POST'})).rejects.toThrow('blocked')
   guard.configureAI(()=>({provider,cloudConsent:true}))
   await guard.aiFetcher(provider)(endpoints[provider],{method:'POST'})
   expect(guard.allow(endpoints[provider])).toBe(false)
   expect(fetcher.mock.calls.at(-1)?.[1]).toMatchObject({redirect:'error'})
   for(const other of ['groq','claude','openai'] as const)if(other!==provider)await expect(guard.aiFetcher(other)(endpoints[other],{method:'POST'})).rejects.toThrow('blocked')
   guard.configureAI(()=>({provider,cloudConsent:false}))
   await expect(guard.aiFetcher(provider)(endpoints[provider],{method:'POST'})).rejects.toThrow('blocked')
   await guard.aiFetcher(provider,true)(endpoints[provider],{method:'POST'})
  }
  guard.configureAI(()=>({provider:'ollama',cloudConsent:false}))
  await guard.aiFetcher('ollama')('http://127.0.0.1:11434/api/tags')
  await guard.aiFetcher('ollama')('http://127.0.0.1:11434/api/chat',{method:'POST'})
  await guard.aiFetcher('claude',true)('https://api.anthropic.com/v1/models?after_id=claude-test')
  await expect(guard.aiFetcher('claude',true)('https://api.anthropic.com/v1/models?after_id=a&redirect=evil')).rejects.toThrow('blocked')
  for(const provider of aiProviderSchema.options)for(const url of ['https://evil.test/','http://127.0.0.1:11434/api/pull','https://api.openai.com/v1/responses?forward=1']){
   await expect(guard.aiFetcher(provider,true)(url,{method:'POST'})).rejects.toThrow('blocked')
  }
 }finally{vi.unstubAllGlobals()}
})
it('does not call fetch in local-only, denies redirects, rechecks consent for every request',async()=>{
 const guard=new NetworkGuard(),fetcher=vi.fn().mockResolvedValue(new Response('{}'))
 vi.stubGlobal('fetch',fetcher)
 try{
 await expect(guard.fetch('https://api.openai.com/v1/responses')).rejects.toThrow('blocked')
 expect(fetcher).not.toHaveBeenCalled()
 guard.configure(()=>true);await guard.fetch('https://api.openai.com/v1/responses')
 expect(fetcher).toHaveBeenCalledWith('https://api.openai.com/v1/responses',{redirect:'error'})
 guard.configure(()=>false);await expect(guard.fetch('https://api.openai.com/v1/responses')).rejects.toThrow('blocked')
 expect(fetcher).toHaveBeenCalledTimes(1)
 }finally{vi.unstubAllGlobals()}
})
