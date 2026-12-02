import { spawn } from 'node:child_process'
import { app } from 'electron'
import { installedSpeechModel, resolveSidecarRuntime } from './sidecar-manager'
import type { RefinementRunner } from './refinement'

export const runRefinementWorker: RefinementRunner = async (request, signal) => {
  signal.throwIfAborted()
  const modelPath = installedSpeechModel(process.resourcesPath, 'small')
  if (!modelPath) throw new Error('The local small model is missing. Install it before retrying.')
  const runtime = resolveSidecarRuntime({ appPath: process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),
    resourcesPath: process.resourcesPath, packaged: app.isPackaged && !process.env.VINXA_SIDECAR_SOURCE },
  process.env.VINXA_SIDECAR_PYTHON, 'small')
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.command, runtime.args.map(a => a === 'sidecar.server' ? 'sidecar.entrypoint' : a).concat('--refine'), {
      cwd: runtime.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...runtime.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
        VINXA_ENCODER_CONTEXT_SECONDS: '6', PYTHONIOENCODING: 'utf-8' }
    })
    const chunks: Buffer[] = []
    let bytes = 0, failure: Error | undefined
    const stop = (error: Error) => { failure ??= error; child.kill('SIGKILL') }
    const abort = () => stop(new Error('Refinement cancelled.'))
    const timer = setTimeout(() => stop(new Error('Refinement exceeded 30 minutes.')), 30 * 60 * 1000)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.stdout.on('data', (data: Buffer) => {
      bytes += data.length
      if (bytes > 8 * 1024 * 1024) stop(new Error('Refinement output exceeded its limit.'))
      else chunks.push(data)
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
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch { reject(new Error('Small returned incomplete refinement output.')) }
      }
    })
    // Keep this pipe open as a parent-lifetime signal to the offline worker.
    child.stdin.write(JSON.stringify({ ...request, modelPath }) + '\n')
  })
}
