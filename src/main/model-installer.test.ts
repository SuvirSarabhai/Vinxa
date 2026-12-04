import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ spawn: vi.fn(), installed: false }))
vi.mock('node:child_process', () => ({ spawn: fake.spawn }))
vi.mock('electron', () => ({ app: { getAppPath: () => 'D:/Vinxa', isPackaged: false } }))
vi.mock('./sidecar-manager', () => ({ installedSpeechModel: () => fake.installed ? '/models/base' : undefined,
  resolveSidecarRuntime: () => ({ command: 'python', args: ['-m', 'sidecar.server'], cwd: 'D:/Vinxa' }) }))
import { ModelInstaller } from './model-installer'
class Child extends EventEmitter { stdout = new PassThrough(); kill = vi.fn(() => true) }
afterEach(() => { vi.clearAllMocks(); fake.installed = false })
it('allowlists models, owns one worker and verifies disk state after exit', () => {
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const installer = new ModelInstaller()
  expect(() => installer.start('../../other')).toThrow()
  installer.start('base')
  expect(fake.spawn.mock.calls[0][1]).toEqual(['-m', 'sidecar.entrypoint', '--install-model', 'base'])
  expect(fake.spawn.mock.calls[0][2]).toMatchObject({ shell: false, windowsHide: true, env: { HF_HUB_OFFLINE: '0', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1' } })
  expect(() => installer.start('small')).toThrow(/current model download/)
  child.stdout.emit('data', Buffer.from('{"file":"model.bin"}\n'))
  fake.installed = true; child.emit('close', 0)
  expect(installer.view()?.status).toBe('installed')
})
it('waits for child close on cancellation and permits retry', async () => {
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const installer = new ModelInstaller(); installer.start('small')
  const stopped = installer.cancel()
  expect(child.kill).toHaveBeenCalledOnce()
  expect(() => installer.start('base')).toThrow()
  child.emit('close', null); await stopped
  expect(installer.view()?.status).toBe('cancelled')
})
it('does not report successful installation for a missing snapshot', () => {
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const installer = new ModelInstaller(); installer.start('tiny.en'); child.emit('close', 0)
  expect(installer.view()?.status).toBe('failed')
})
