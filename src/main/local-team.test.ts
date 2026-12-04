import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { SessionController } from './session-controller'
import { installLocalTeam } from './local-team'

const ipc=vi.hoisted(()=>({handle:vi.fn(),removeHandler:vi.fn()}))
vi.mock('electron',()=>({ipcMain:ipc}))
it('extracts finalized live captions once and pins the reviewer to the recording account',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-team-live-')),frame={}
  let listener=()=>{}
  const snapshot={sessionId:null as string|null,config:{title:'Live test'},segments:[] as {id:string;isFinal:boolean;text:string}[]}
  let state='idle'
  const controller={subscribe:(callback:()=>void)=>{listener=callback;return()=>{}},snapshot:()=>snapshot,getState:()=>state} as unknown as SessionController
  const dispose=installLocalTeam({webContents:{mainFrame:frame}} as unknown as BrowserWindow,folder,controller)
  const command=ipc.handle.mock.calls.at(-1)![1]
  const request=(input:unknown)=>command({senderFrame:frame},input)
  try {
    expect(()=>command({senderFrame:{}},{type:'view'})).toThrow('Untrusted')
    await request({type:'signup',name:'Manager',email:'manager@example.com',password:'test-password'})
    snapshot.sessionId='live-session';state='recording'
    snapshot.segments=[{id:'one',isFinal:false,text:'Navra will have to complete the integration by September.'}]
    listener();expect((await request({type:'view'})).suggestions).toHaveLength(0)
    snapshot.segments[0].isFinal=true
    listener();listener()
    const view=await request({type:'view'})
    expect(view.suggestions).toHaveLength(1)
    expect(view.suggestions[0]).toMatchObject({ownerName:'Navra',due:'September',meeting:'Live test'})
    await expect(request({type:'signout'})).rejects.toThrow('Stop recording')
    state='completed'
    await request({type:'signout'})
    expect((await request({type:'view'})).suggestions).toHaveLength(0)
  }finally{dispose();await new Promise(resolve=>setImmediate(resolve));rmSync(folder,{recursive:true,force:true})}
})
