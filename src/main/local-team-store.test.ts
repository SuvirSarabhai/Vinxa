import { afterEach, expect, it } from 'vitest'
import { LocalTeamStore, extractLocalActions } from './local-team-store'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const stores:LocalTeamStore[]=[],folders:string[]=[]
afterEach(()=>{stores.forEach(store=>{if(store.db.open)store.close()});folders.forEach(folder=>rmSync(folder,{recursive:true,force:true}));stores.length=0;folders.length=0})
it('extracts the spoken deadline without inventing a calendar date',()=>{
  expect(extractLocalActions('Navra will have to complete the integration by September.')).toEqual([{title:'complete the integration',ownerName:'Navra',due:'September',quote:'Navra will have to complete the integration by September.'}])
  expect(extractLocalActions('Navra will not complete the integration.')).toEqual([])
  expect(extractLocalActions('Could Navra complete the integration?')).toEqual([])
})
it('persists accounts, assignments and notifications; rejects member assignment and other members’ task updates',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-team-test-'));folders.push(folder)
  const path=join(folder,'team.sqlite3'),store=new LocalTeamStore(path);stores.push(store)
  await store.signup('Manager','manager@example.com','manager-pass')
  const manager=store.user()!;expect(manager.role).toBe('manager')
  await store.signup('Navra','navra@example.com','navra-pass')
  const navra=store.user()!;expect(navra.role).toBe('member')
  expect(()=>store.assign('Complete integration',navra.id,'September')).toThrow('manager')
  await store.signin('manager@example.com','manager-pass')
  store.suggest('source-1','Meeting',{title:'Complete integration',ownerName:'Navra',due:'September',quote:'Navra will have to complete the integration by September.'})
  store.assign('Complete integration',navra.id,'September','source-1')
  expect(()=>store.assign('Duplicate',navra.id,'September','source-1')).toThrow('reviewed')
  const task=store.view().tasks[0]
  expect(task).toMatchObject({assignedBy:manager.id,owner:navra.id,due:'September'})
  await store.signup('Other','other@example.com','other-pass')
  expect(store.view().tasks).toHaveLength(0)
  expect(()=>store.status(task.id,'done')).toThrow('not assigned')
  store.close()
  const reopened=new LocalTeamStore(path);stores.push(reopened)
  expect(reopened.view().user).toBeNull()
  expect(reopened.view().tasks).toEqual([])
  await expect(reopened.signin('navra@example.com','wrong')).rejects.toThrow('Incorrect')
  await reopened.signin('navra@example.com','navra-pass')
  expect(reopened.view().tasks).toHaveLength(1)
  expect(reopened.view().notices[0].message).toContain('Manager assigned you')
  reopened.status(task.id,'done')
  await reopened.signin('manager@example.com','manager-pass')
  expect(reopened.view().tasks[0].status).toBe('done')
  expect(reopened.view().notices[0].message).toContain('Navra marked')
  const credentials=reopened.db.prepare('SELECT salt,hash FROM users').all() as {salt:string;hash:string}[]
  expect(new Set(credentials.map(value=>value.salt)).size).toBe(3)
  expect(credentials.every(value=>value.hash.length===128)).toBe(true)
})
