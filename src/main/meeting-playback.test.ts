import { expect,it } from 'vitest'
import { mkdtemp,writeFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { audioResponse } from './meeting-playback'

it('streams seekable saved audio with exact lengths and bounded byte ranges',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'vinxa-playback-')),path=join(folder,'audio.wav')
  try {
    await writeFile(path,'0123456789')
    const request=(range?:string)=>new Request('https://fixture/audio',{headers:range?{range}:{}})
    const full=await audioResponse(path,request())
    expect(full.headers.get('content-length')).toBe('10')
    expect(await full.text()).toBe('0123456789')
    for(const [range,expected] of [['bytes=3-5','345'],['bytes=8-','89'],['bytes=-2','89']]) {
      const result=await audioResponse(path,request(range))
      expect(result.status).toBe(206);expect(await result.text()).toBe(expected)
    }
    for(const range of ['bytes=12-','bytes=8-3','bytes=1-2,4-5','invalid']) expect((await audioResponse(path,request(range))).status).toBe(416)
  } finally {await rm(folder,{recursive:true,force:true})}
})
