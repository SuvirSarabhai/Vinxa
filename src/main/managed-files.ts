import {lstat,realpath,readdir} from 'node:fs/promises'
import {resolve,join,relative,isAbsolute,dirname,basename} from 'node:path'
import {meetingIdSchema} from '../shared/meetings'
export function inside(root:string,path:string):boolean {
 const rel=relative(resolve(root),resolve(path))
 return rel===''||(!rel.startsWith('..')&&!isAbsolute(rel))
}
export async function managedFiles(userData:string,id:string,storedPaths:(string|null)[]=[]) {
 meetingIdSchema.parse(id)
 let root=resolve(userData)
 const external=storedPaths.find(path=>path&&!inside(join(root,'meetings',id),path))
 if(external){
  const candidate=dirname(resolve(external))
  if(basename(candidate)!==id || basename(dirname(candidate))!=='meetings' || storedPaths.some(path=>path&&dirname(resolve(path))!==candidate))throw new Error('Unsafe meeting file path. No files were removed.')
  root=dirname(dirname(candidate))
 }
 const base=join(root,'meetings'),directory=join(base,id)
 const canonicalRoot=await realpath(root)
 for(const path of storedPaths)if(path&&!inside(directory,path))throw new Error('Unsafe meeting file path. No files were removed.')
 // Reject links/junctions at every existing component; never follow a redirected parent.
 for(const path of [root,base,directory]){
  try{const stat=await lstat(path);if(stat.isSymbolicLink()||!stat.isDirectory()||resolve(await realpath(path)).toLowerCase()!==resolve(canonicalRoot,relative(root,path)).toLowerCase())throw new Error('Unsafe managed directory.')}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}
 }
 const files:string[]=[],directories:string[]=[]
 async function walk(path:string):Promise<void>{
  let entries;try{entries=await readdir(path,{withFileTypes:true})}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error}
  for(const entry of entries){
   const child=join(path,entry.name);const stat=await lstat(child)
   if(!inside(directory,child)||stat.isSymbolicLink()||stat.nlink>1||(!stat.isFile()&&!stat.isDirectory()))throw new Error('Unsafe meeting file. No external files were touched.')
   if(stat.isDirectory())await walk(child);else files.push(child)
  }
  directories.push(path)
 }
 await walk(directory)
 if(root!==resolve(userData)){
  // A custom recording folder holds WAVs while the sidecar's private queue can
  // remain in the profile. Both locations belong to this meeting's lifecycle.
  const profile=await managedFiles(userData,id)
  return {directory,files:[...files,...profile.files],directories:[...directories,...profile.directories]}
 }
 return {directory,files,directories}
}
