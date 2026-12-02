import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({ spawn: vi.fn(), model: 'D:/models/small' as string | undefined }))
vi.mock('node:child_process', () => ({ spawn: fake.spawn }))
vi.mock('electron', () => ({ app: { getAppPath: () => 'D:/Vinxa', isPackaged: false } }))
vi.mock('./sidecar-manager', () => ({ installedSpeechModel: () => fake.model,
  resolveSidecarRuntime: () => ({ command: 'python', args: ['-m', 'sidecar.server'], cwd: 'D:/Vinxa' }) }))
import { runRefinementWorker } from './refinement-worker'

class Child extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn(() => true)
}
const request = { language: 'en-hi' as const, hotwords: 'Navya', inputs: { mic: 'D:/saved/microphone.wav' } }
afterEach(() => { vi.clearAllMocks(); fake.model = 'D:/models/small' })

it('sends private configuration via a lifetime pipe and waits for complete UTF-8 output', async () => {
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const work = runRefinementWorker(request, new AbortController().signal)
  const [command, args, options] = fake.spawn.mock.calls[0]
  expect(command).toBe('python')
  expect(args).toEqual(['-m', 'sidecar.entrypoint', '--refine'])
  expect(options.env).toMatchObject({ HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', VINXA_ENCODER_CONTEXT_SECONDS: '6' })
  expect(JSON.parse(child.stdin.read().toString())).toEqual({ ...request, modelPath: 'D:/models/small' })
  expect(child.stdin.writableEnded).toBe(false)
  const bytes = Buffer.from(JSON.stringify({ text: 'नव्या' }))
  child.stdout.emit('data', bytes.subarray(0, 12)); child.stdout.emit('data', bytes.subarray(12))
  child.emit('close', 0)
  await expect(work).resolves.toEqual({ text: 'नव्या' })
})

it('cancels native work and only releases recording priority after child close', async () => {
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const controller = new AbortController()
  let settled = false
  const work = runRefinementWorker(request, controller.signal)
  void work.then(() => { settled = true }, () => { settled = true })
  controller.abort(); await Promise.resolve()
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  expect(settled).toBe(false)
  child.emit('close', null)
  await expect(work).rejects.toThrow('cancelled')
})

it('refuses missing small and bounds worker output', async () => {
  fake.model = undefined
  await expect(runRefinementWorker(request, new AbortController().signal)).rejects.toThrow('missing')
  expect(fake.spawn).not.toHaveBeenCalled()
  fake.model = 'D:/models/small'
  const child = new Child(); fake.spawn.mockReturnValue(child)
  const work = runRefinementWorker(request, new AbortController().signal)
  child.stdout.emit('data', Buffer.alloc(8 * 1024 * 1024 + 1))
  expect(child.kill).toHaveBeenCalledOnce()
  child.emit('close', null)
  await expect(work).rejects.toThrow('limit')
})
