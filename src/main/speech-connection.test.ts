import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('encrypted:' + value.split('').reverse().join('')),
  decryptString: (value: Buffer) => value.toString().slice('encrypted:'.length).split('').reverse().join('')
} }))
import { SpeechConnection } from './speech-connection'
const folders: string[] = []
afterEach(() => folders.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))
it('defaults offline, encrypts the key, returns only configuration status, and retains it when switching offline', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinxa-connection-')); folders.push(root)
  const settings = new SpeechConnection(root)
  expect(settings.mode).toBe('offline')
  expect(() => settings.save({ mode: 'online' }, 'offline')).toThrow('required')
  const view = settings.save({ mode: 'online', apiKey: 'private-secret' }, 'offline')
  expect(view).toEqual({ mode: 'online', activeMode: 'offline', apiKeyConfigured: true })
  expect(readFileSync(join(root, 'speech-connection.json'), 'utf8')).not.toContain('private-secret')
  expect(settings.key()).toBe('private-secret')
  settings.save({ mode: 'offline' }, 'online')
  expect(settings.key()).toBe('private-secret')
  settings.save({ mode: 'offline', clearApiKey: true }, 'offline')
  expect(() => settings.key()).toThrow('Enter')
})
