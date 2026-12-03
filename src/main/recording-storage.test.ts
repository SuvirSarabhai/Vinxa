import {it,expect,vi} from 'vitest'
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {MeetingStore} from './db/repository'
import {RecordingStorage,recordingName,validateRecordingFolder} from './recording-storage'
import {managedFiles} from './managed-files'
import {SettingsManager,useSettingsManager} from './settings-manager'
import {phase5RequestSchema} from '../shared/phase5'
const native=vi.hoisted(()=>({openPath:vi.fn(async(_path:string)=>''),showMessageBox:vi.fn(async()=>({response:0}))}))
vi.mock('electron',()=>({shell:{openPath:native.openPath},dialog:{showMessageBox:native.showMessageBox}}))

it('keeps an active spool in its original folder and finalizes readable exclusive WAV names with trusted path references',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-storage-')),second=mkdtempSync(join(tmpdir(),'vinxa-storage-next-')),store=new MeetingStore(folder),id=randomUUID()
  let active=true
  const manager=new SettingsManager(()=>active,()=>{});useSettingsManager(manager)
  const storage=new RecordingStorage(store,()=>{}),config={title:'CON',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null}
  try {
    store.create(id,config,1)
    const spool=await storage.spool(folder,id,config),original=spool.paths.microphoneAudioPath!
    await spool.append('mic',new Uint8Array(3200),{startSample:0})
    const collision=join(folder,'meetings',id,'_CON_local.wav');writeFileSync(collision,'Existing recording')
    await manager.change('recording-folder',second)
    expect(storage.root).toBe(folder);expect(manager.snapshot().states['recording-folder'].status).toBe('Pending')
    const paths=await spool.finalize()
    expect(paths.microphoneAudioPath).toContain('_CON_local_1.wav')
    expect(paths.microphoneAudioPath!.length).toBeLessThan(260)
    expect(readFileSync(collision,'utf8')).toBe('Existing recording')
    expect(existsSync(original)).toBe(false)
    expect(readFileSync(paths.microphoneAudioPath!).subarray(0,4).toString()).toBe('RIFF')
    active=false;await manager.flush();expect(storage.root).toBe(second)
    const files=await managedFiles(second,id,Object.values(paths))
    expect(files.files).toContain(paths.microphoneAudioPath)
    expect(store.get(id).meeting.microphoneAudioPath).toBe(paths.microphoneAudioPath)
  }finally{store.close();rmSync(folder,{recursive:true,force:true});rmSync(second,{recursive:true,force:true})}
})
it('validates directories, sanitizes Windows names, and opens only the persisted path with native errors checked',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'vinxa-open-folder-')),store=new MeetingStore(folder)
  useSettingsManager(new SettingsManager(()=>false,()=>{}));const storage=new RecordingStorage(store,()=>{})
  try {
    await expect(validateRecordingFolder(join(folder,'missing'))).rejects.toThrow()
    await expect(validateRecordingFolder('relative')).rejects.toThrow('absolute')
    expect(recordingName('NUL.txt. ')).toBe('_NUL.txt')
    expect(recordingName('A<>:/\\|?* . ')).toBe('A')
    expect(phase5RequestSchema.safeParse({type:'recording-folder',action:'open',path:'C:\\Windows'}).success).toBe(false)
    await storage.open({} as Electron.BrowserWindow);expect(native.openPath).toHaveBeenLastCalledWith(folder)
    native.openPath.mockResolvedValueOnce('Access denied')
    await expect(storage.open({} as Electron.BrowserWindow)).rejects.toThrow('Access denied')
  }finally{store.close();rmSync(folder,{recursive:true,force:true})}
})
