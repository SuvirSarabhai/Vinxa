import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { app } from 'electron'
/** Raw keys travel only from the native masked dialog to main's private pipe. */
export function enterAPIKey(signal: AbortSignal): Promise<string | undefined> {
  if (process.platform !== 'win32') return Promise.reject(new Error('Secure API key entry requires Windows.'))
  const resource = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  return new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', join(resource, 'ai', 'api-key.ps1')],
      { windowsHide: false, stdio: ['ignore', 'pipe', 'ignore'] })
    let output = '', settled = false
    const finish = (key?: string, failed = false): void => {
      if (settled) return
      settled = true; output = ''; signal.removeEventListener('abort', abort)
      if (failed) reject(new Error('Secure key entry could not be opened. Try again.'))
      else resolve(key)
    }
    const abort = (): void => { child.kill(); finish() }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); if (output.length > 8192) { child.kill(); finish(undefined, true) } })
    child.once('error', () => finish(undefined, true))
    child.once('close', code => {
      if (settled) return
      if (code !== 0) { finish(undefined, true); return }
      try {
        const value = JSON.parse(output.replace(/^\uFEFF/, '')) as { key?: unknown }
        if (value.key !== undefined && (typeof value.key !== 'string' || !value.key.trim() || value.key.length > 512)) throw new Error()
        finish(typeof value.key === 'string' ? value.key.trim() : undefined)
      } catch { finish(undefined, true) }
    })
  })
}
