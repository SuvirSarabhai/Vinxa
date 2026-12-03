import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { BackendEvents } from '../shared/phase2'
const mocks=vi.hoisted(()=>({
  cached:true,ready:false,active:false,
  initialize:vi.fn(),start:vi.fn(),stop:vi.fn(),frame:vi.fn(),pause:vi.fn(),resume:vi.fn(),sourceEnd:vi.fn(),
  createBridge:vi.fn(),setMic:vi.fn(),subscribe:vi.fn(),off:vi.fn(),offMic:vi.fn()
}))
vi.mock('electron',()=>({app:{}}))
vi.mock('./sidecar-manager',()=>({installedSpeechModel:()=>mocks.cached?'cached-base':undefined}))
vi.mock('./audio/microphone-state',()=>({vinxaMicrophone:{snapshot:()=>({epoch:0}),bind:()=>mocks.offMic}}))
vi.mock('./speech-service',()=>({initializeAppSpeech:mocks.initialize,getAppSpeech:()=>({
  selectedModel:'base',selectedLanguage:'en-hi',configuration:{hotwords:'Navya'},
  manager:{get ready(){return mocks.ready},setMicrophoneState:mocks.setMic},
  subscribe:()=>{mocks.subscribe();return mocks.off},createBridge:()=>{mocks.createBridge();return {
    get active(){return mocks.active},start:mocks.start,stop:mocks.stop,frame:mocks.frame,
    pause:mocks.pause,resume:mocks.resume,sourceEnd:mocks.sourceEnd,beginDrain:vi.fn()
  }}
})}))
import { BaseFallback } from './base-fallback'
const owner={getState:()=> 'recording' as const,hasConsent:()=>true}
const config={title:'Fallback',microphoneEnabled:false,systemAudioEnabled:true,microphoneDeviceId:null}
function events():BackendEvents{return {transcript:vi.fn(),notice:vi.fn(),failure:vi.fn(),levels:vi.fn(),localFallback:vi.fn()}}
beforeEach(()=>{
  vi.clearAllMocks();mocks.cached=true;mocks.ready=false;mocks.active=false
  mocks.setMic.mockResolvedValue(undefined)
  mocks.start.mockImplementation(async()=>{mocks.active=true})
  mocks.stop.mockImplementation(async()=>{mocks.active=false})
  mocks.frame.mockReturnValue(true)
  mocks.pause.mockResolvedValue(undefined);mocks.resume.mockResolvedValue(undefined)
})
it('warms multilingual base, bounds live context to two seconds and keeps original source offsets',async()=>{
  let warmed!:()=>void
  mocks.initialize.mockImplementation(()=>new Promise<void>(resolve=>{warmed=()=>{mocks.ready=true;resolve()}}))
  const engine=vi.fn(),local=new BaseFallback({} as BrowserWindow,engine),callbacks=events()
  const preparing=local.prepare(owner,'meeting',config,callbacks)
  for(let i=0;i<30;i++)local.frame('system',new Uint8Array(3200),{startSample:i*1600})
  warmed();await preparing
  expect(mocks.initialize).toHaveBeenCalledWith(expect.anything(),'base',true)
  expect(mocks.frame).toHaveBeenCalledTimes(20)
  expect(mocks.frame.mock.calls[0][3]).toMatchObject({startSample:16000})
  expect(engine).toHaveBeenLastCalledWith(expect.objectContaining({provider:'local',phase:'ready',fallback:true}))
  expect(callbacks.localFallback).toHaveBeenCalledWith({language:'en-hi',hotwords:'Navya'})
  await local.stop()
})
it('never attaches a recording bridge if Stop happens during model warm-up',async()=>{
  let warmed!:()=>void
  mocks.initialize.mockImplementation(()=>new Promise<void>(resolve=>{warmed=()=>{mocks.ready=true;resolve()}}))
  const local=new BaseFallback({} as BrowserWindow,vi.fn())
  const preparing=local.prepare(owner,'meeting',config,events())
  await local.stop();warmed();await preparing
  expect(mocks.createBridge).not.toHaveBeenCalled()
  expect(mocks.subscribe).not.toHaveBeenCalled()
  expect(mocks.offMic).toHaveBeenCalled()
})
it('buffers frames until the local session-start acknowledgement arrives',async()=>{
  mocks.ready=true;mocks.initialize.mockResolvedValue(undefined)
  let acknowledge!:()=>void
  mocks.start.mockImplementation(()=>{mocks.active=true;return new Promise<void>(resolve=>{acknowledge=resolve})})
  const local=new BaseFallback({} as BrowserWindow,vi.fn())
  const preparing=local.prepare(owner,'meeting',config,events())
  await vi.waitFor(()=>expect(mocks.start).toHaveBeenCalledOnce())
  local.frame('system',new Uint8Array(3200),{startSample:1600})
  expect(mocks.frame).not.toHaveBeenCalled()
  acknowledge();await preparing
  expect(mocks.frame).toHaveBeenCalledOnce()
  await local.stop()
})
it('does not download a model or claim local readiness when Base is missing',()=>{
  mocks.cached=false
  expect(()=>new BaseFallback({} as BrowserWindow,vi.fn())).toThrow('not installed')
  expect(mocks.initialize).not.toHaveBeenCalled()
})
