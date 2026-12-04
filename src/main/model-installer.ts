import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { offlineRuntime } from './diarization/offline'
import { app } from 'electron'
import { installableSpeechModelSchema, type SpeechModelInstallation } from '../shared/phase5'
import { installedSpeechModel, resolveSidecarRuntime } from './sidecar-manager'

export function installedLibraryModel(model: string): boolean {
  if(model!=='speaker-diarization')return !!installedSpeechModel(process.resourcesPath, model)
  try{offlineRuntime(process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),process.resourcesPath);return true}catch{return false}
}

/** Owns one explicit acquisition worker; recording workers remain offline. */
export class ModelInstaller {
  private child?: ChildProcess
  private finished: Promise<void> = Promise.resolve()
  private state?: SpeechModelInstallation
  view(): SpeechModelInstallation | undefined { return this.state && { ...this.state } }
  start(input: unknown): void {
    const model = installableSpeechModelSchema.parse(input)
    if (this.child) throw new Error('Wait for the current model download to finish or cancel it.')
    if (installedLibraryModel(model)) {
      this.state = { model, status: 'installed', message: 'Model is already installed.' }; return
    }
    const runtime = resolveSidecarRuntime({ appPath: process.env.VINXA_SIDECAR_SOURCE || app.getAppPath(),
      resourcesPath: process.resourcesPath, packaged: app.isPackaged && !process.env.VINXA_SIDECAR_SOURCE }, process.env.VINXA_SIDECAR_PYTHON, model === 'speaker-diarization' ? 'base' : model)
    const child = spawn(runtime.command, runtime.args.map(arg => arg === 'sidecar.server' ? 'sidecar.entrypoint' : arg).concat('--install-model', model), {
      cwd: runtime.cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, ...runtime.env, HF_HUB_OFFLINE: '0', TRANSFORMERS_OFFLINE: '0', HF_HUB_DISABLE_TELEMETRY: '1',
        HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_HUB_DISABLE_PROGRESS_BARS: '1', HF_ENDPOINT: 'https://huggingface.co',
        HF_HUB_DOWNLOAD_TIMEOUT: '30', HF_HUB_ETAG_TIMEOUT: '15',
        VINXA_MODEL_DIR: process.env.VINXA_MODEL_DIR || join(process.env.LOCALAPPDATA || join(homedir(), '.cache'), 'Vinxa', 'models') }
    })
    this.child = child
    this.state = { model, status: 'downloading', message: 'Connecting to the model repository…' }
    this.finished = new Promise(resolve => {
      let buffer = '', bytes = 0
      const fail = (message: string) => {
        this.state = { model, status: 'failed', message }; child.kill('SIGKILL')
      }
      const timer = setTimeout(() => fail('Download exceeded 30 minutes. Check your connection and retry.'), 30 * 60_000)
      child.stdout!.on('data', (data: Buffer) => {
        bytes += data.length
        if (bytes > 8192) return fail('The model download returned invalid output. Retry installation.')
        buffer += data.toString('utf8')
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
          try {
            const file = JSON.parse(line).file
            if (!['config.json', 'tokenizer.json', 'preprocessor_config.json', 'model.bin'].includes(file)) throw new Error()
            if (this.state?.status === 'downloading') this.state.message = file === 'model.bin' ? 'Downloading model files…' : 'Downloading model configuration…'
          } catch { fail('The model download returned invalid output. Retry installation.') }
        }
      })
      child.once('error', () => { this.state = { model, status: 'failed', message: 'The model installer could not start. Check the local speech runtime.' } })
      child.once('close', code => {
        clearTimeout(timer); this.child = undefined
        if (this.state?.status === 'downloading') this.state = code === 0 && installedLibraryModel(model)
          ? { model, status: 'installed', message: 'Model installed. Select it and save your speech configuration.' }
          : { model, status: 'failed', message: 'Download failed. Check internet access and available storage, then retry.' }
        resolve()
      })
    })
  }
  async cancel(): Promise<void> {
    if (this.child && this.state) {
      this.state = { ...this.state, status: 'cancelled', message: 'Download cancelled. Retry to reuse cached files.' }
      this.child.kill('SIGKILL'); await this.finished
    }
  }
}
