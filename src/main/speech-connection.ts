import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { z } from 'zod'
import { speechConnectionUpdateSchema } from '../shared/speech-mode'

const storedSchema = z.object({ mode: z.enum(['offline', 'online']), encryptedKey: z.string().optional() }).strict()
export class SpeechConnection {
  constructor(private readonly root: string) {}
  private read(): z.infer<typeof storedSchema> {
    const path = join(this.root, 'speech-connection.json')
    if (!existsSync(path)) return { mode: 'offline' as const }
    // Fail closed if an existing configuration is corrupt; never silently switch providers.
    return storedSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
  }
  get mode() { return this.read().mode }
  view(activeMode = this.mode) {
    return { mode: this.mode, activeMode, apiKeyConfigured: Boolean(this.read().encryptedKey) }
  }
  key(): string {
    const stored = this.read().encryptedKey
    if (!stored) throw new Error('Enter and apply your Deepgram API key in Settings.')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure key storage is unavailable.')
    try { return safeStorage.decryptString(Buffer.from(stored, 'base64')) }
    catch { throw new Error('Re-enter your Deepgram API key in Settings; it could not be decrypted.') }
  }
  save(input: unknown, activeMode: 'offline' | 'online') {
    this.prepare(input).persist()
    return this.view(activeMode)
  }
  prepare(input: unknown) {
    const update = speechConnectionUpdateSchema.parse(input)
    let encryptedKey = this.read().encryptedKey
    if (update.clearApiKey) encryptedKey = undefined
    if (update.apiKey) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure key storage is unavailable.')
      encryptedKey = safeStorage.encryptString(update.apiKey).toString('base64')
    }
    if (update.mode === 'online' && !encryptedKey) throw new Error('An API key is required for Online mode.')
    return { mode: update.mode, key: () => encryptedKey ? safeStorage.decryptString(Buffer.from(encryptedKey, 'base64')) : undefined,
      persist: () => {
        const path = join(this.root, 'speech-connection.json')
        writeFileSync(path + '.tmp', JSON.stringify({ mode: update.mode, encryptedKey }), { flush: true })
        renameSync(path + '.tmp', path)
      } }
  }
}
