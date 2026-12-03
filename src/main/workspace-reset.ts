import { lstat, readdir, rm, rmdir, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inside, managedFiles } from './managed-files'
import { z } from 'zod'
const marker='workspace-reset-request.json'
const resetSchema=z.object({requested:z.literal(true),recordings:z.array(z.object({id:z.string().uuid(),paths:z.array(z.string().nullable()).max(2)}).strict()).default([])}).strict()
export async function requestProfileReset(root:string,recordings:z.infer<typeof resetSchema>['recordings']=[]):Promise<void>{
  const request=resetSchema.parse({requested:true,recordings})
  for(const recording of request.recordings)await managedFiles(root,recording.id,recording.paths)
  await writeFile(join(root,marker),JSON.stringify(request),{mode:0o600})
}
/** Explicit allowlist: Chromium-owned locked files are cleared through Electron. */
export async function applyProfileReset(root:string):Promise<boolean>{
  let request:z.infer<typeof resetSchema>
  try{request=resetSchema.parse(JSON.parse(await readFile(join(root,marker),'utf8')))}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error}
  const absolute=resolve(root),info=await lstat(absolute)
  if(info.isSymbolicLink())throw new Error('Linked profile reset refused.')
  // Validate every known custom/profile meeting path before removing any file.
  const recordings=await Promise.all(request.recordings.map(recording=>managedFiles(root,recording.id,recording.paths)))
  for(const recording of recordings){for(const file of recording.files)await rm(file,{force:true});for(const directory of recording.directories)await rmdir(directory)}
  for(const name of await readdir(absolute)){
    if(!['meetings','backups','logs'].includes(name)&&!name.startsWith('meetings.sqlite3')&&!['phase2-hotkeys.json','phase5-speech.json','speech-connection.json','consent-events.jsonl','phase5-encryption-request.json'].includes(name))continue
    const target=join(absolute,name)
    if(!inside(absolute,target)||target===absolute)throw new Error('Unsafe reset path.')
    if((await lstat(target)).isSymbolicLink())throw new Error('Linked data reset refused.')
    await rm(target,{recursive:true,force:true})
  }
  return true
}
export async function completeProfileReset(root:string):Promise<void>{await rm(join(root,marker),{force:true})}
