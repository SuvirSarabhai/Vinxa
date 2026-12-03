import { expect,it } from 'vitest'
import { AudioQuality } from './quality'
const pcm=(value:number)=>{const bytes=new Uint8Array(3200),view=new DataView(bytes.buffer);for(let i=0;i<1600;i++)view.setInt16(i*2,value,true);return bytes}
it('warns on sustained clipping and silence without warning on normal level frames',()=>{
  const quality=new AudioQuality()
  for(let i=0;i<150;i++)expect(quality.inspect('mic',pcm(2000))).toBeNull()
  let clipped:string|null=null
  for(let i=0;i<22;i++)clipped=quality.inspect('system',pcm(32767))??clipped
  expect(clipped).toContain('clipping')
  quality.reset();let quiet:string|null=null
  for(let i=0;i<102;i++)quiet=quality.inspect('mic',pcm(0))??quiet
  expect(quiet).toContain('quiet or silent')
  expect(quality.inspect('mic',pcm(0))).toBeNull()
})
