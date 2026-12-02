import { spawn } from 'node:child_process'
import { app } from 'electron'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import { installedSpeechModel, resolveSidecarRuntime } from './sidecar-manager'
import type { RefinementRunner } from './refinement'
import { refinementCheckpointSchema } from './refinement'

const progressSchema = z.object({ type: z.literal('progress'), source: z.enum(['mic', 'system']),
  phase: z.enum(['preparing', 'transcribing']), completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().max(20000) }).refine(v => v.completed <= v.total)
export const runRefinementWorker: RefinementRunner = async (request, signal, progress, checkpoint) => {
  signal.throwIfAborted()
  const modelPath = installedSpeechModel(process.resourcesPath, 'small')
  if (!modelPath) throw new Error('The local small model is missing. Install it before retrying.')
  const input = JSON.stringify({ ...request, modelPath }) + '\n'
  if (Buffer.byteLength(input) > 32 * 1024 * 1024) throw new Error('Refinement checkpoints exceeded the request limit.')
  const runtime = resolveSidecarRuntime({ appPath: process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),
    resourcesPath: process.resourcesPath, packaged: app.isPackaged && !process.env.VINXA_SIDECAR_SOURCE },
  process.env.VINXA_SIDECAR_PYTHON, 'small')
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.command, runtime.args.map(a => a === 'sidecar.server' ? 'sidecar.entrypoint' : a).concat('--refine'), {
      cwd: runtime.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...runtime.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
        VINXA_ENCODER_CONTEXT_SECONDS: '6', PYTHONIOENCODING: 'utf-8' }
    })
    const decoder = new StringDecoder('utf8')
    let buffer = '', result: unknown, gotResult = false
    let bytes = 0, failure: Error | undefined
    const stop = (error: Error) => { failure ??= error; child.kill('SIGKILL') }
    const abort = () => stop(new Error('Refinement cancelled.'))
    const timer = setTimeout(() => stop(new Error('Refinement exceeded 30 minutes.')), 30 * 60 * 1000)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.stdout.on('data', (data: Buffer) => {
      bytes += data.length
      if (bytes > 32 * 1024 * 1024 || buffer.length + data.length > 8 * 1024 * 1024) stop(new Error('Refinement output exceeded its limit.'))
      else {
        buffer += decoder.write(data)
        let boundary: number
        while ((boundary = buffer.indexOf('\n')) >= 0 && !failure) {
          const line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1)
          try {
            const event = JSON.parse(line)
            if (gotResult) throw new Error('Output after result')
            if (event.type === 'progress') {
              const validated = progressSchema.parse(event)
              progress?.(validated)
            }
            else if (event.type === 'checkpoint') {
              const validated = refinementCheckpointSchema.parse(event)
              checkpoint?.(validated)
            }
            else if (event.type === 'result') { gotResult = true; result = event.result }
            else throw new Error('Invalid worker event')
          } catch { stop(new Error('Invalid refinement progress or result.')) }
        }
      }
    })
    child.stderr.resume() // Do not persist private transcript/model diagnostics in logs.
    child.stdin.on('error', () => stop(new Error('Could not send refinement configuration.')))
    child.on('error', error => { failure ??= error })
    // Wait for close, including on cancellation: a new recording must not race a surviving worker.
    child.on('close', code => {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (failure || code !== 0 || signal.aborted) {
        reject(failure ?? new Error('Small refinement failed. Check the cached model and saved audio.'))
      } else {
        try {
          buffer += decoder.end()
          if (gotResult && buffer.trim()) throw new Error('Unexpected trailing output')
          // Older packaged workers return a single JSON object without a newline.
          resolve(gotResult ? result : JSON.parse(buffer))
        }
        catch { reject(new Error('Small returned incomplete refinement output.')) }
      }
    })
    // Keep this pipe open as a parent-lifetime signal to the offline worker.
    child.stdin.write(input)
  })
}
