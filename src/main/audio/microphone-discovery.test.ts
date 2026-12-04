import { describe, expect, it, vi } from 'vitest'
import { enableMicrophoneDiscovery } from './microphone-discovery'
describe('setup microphone discovery', () => {
  it('exposes audio device names only to active setup and never permits opening a device', () => {
    let check: any, request: any, active = true, destroyed = false
    const contents = { session: {setPermissionCheckHandler:(fn:any)=>{check=fn},setPermissionRequestHandler:(fn:any)=>{request=fn}} }
    enableMicrophoneDiscovery({webContents:contents,isDestroyed:()=>destroyed} as any,()=>active)
    expect(check(contents,'media','',{mediaType:'audio'})).toBe(true)
    expect(check(contents,'media','',{mediaType:'video'})).toBe(false)
    expect(check({},'media','',{mediaType:'audio'})).toBe(false)
    expect(check(contents,'display-capture','',{mediaType:'audio'})).toBe(false)
    const callback=vi.fn();request(contents,'media',callback);expect(callback).toHaveBeenCalledWith(false)
    active=false;expect(check(contents,'media','',{mediaType:'audio'})).toBe(false)
    active=true;destroyed=true;expect(check(contents,'media','',{mediaType:'audio'})).toBe(false)
  })
})
