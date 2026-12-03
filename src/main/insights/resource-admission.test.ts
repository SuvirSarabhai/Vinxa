import { afterEach,expect,it,vi } from 'vitest'
const mocks=vi.hoisted(()=>({free:vi.fn(),cpu:vi.fn()}))
vi.mock('node:os',()=>({freemem:mocks.free,cpus:mocks.cpu}))
import { localResourceAdmission } from './resource-admission'
afterEach(()=>{vi.useRealTimers();vi.clearAllMocks()})
it('defers local notes before admission when memory is low',async()=>{
  mocks.free.mockReturnValue(100*1024**2)
  expect(await localResourceAdmission(new AbortController().signal)).toContain('free RAM')
  expect(mocks.cpu).not.toHaveBeenCalled()
})
it('defers saturated CPUs but admits low-load work and respects cancellation',async()=>{
  vi.useFakeTimers();mocks.free.mockReturnValue(2*1024**3)
  const cpu=(idle:number,user:number)=>[{times:{idle,user,nice:0,sys:0,irq:0}}]
  mocks.cpu.mockReturnValueOnce(cpu(100,0)).mockReturnValueOnce(cpu(101,100))
  const busy=localResourceAdmission(new AbortController().signal);await vi.advanceTimersByTimeAsync(300);expect(await busy).toContain('CPU usage')
  mocks.cpu.mockReturnValueOnce(cpu(100,0)).mockReturnValueOnce(cpu(200,10))
  const idle=localResourceAdmission(new AbortController().signal);await vi.advanceTimersByTimeAsync(300);expect(await idle).toBeNull()
  const controller=new AbortController();controller.abort();await expect(localResourceAdmission(controller.signal)).rejects.toThrow()
})
