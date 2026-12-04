import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { prepareCryptoProfile, cleanupCryptoProfile } = createRequire(import.meta.url)('../../scripts/cloud-replay-profile.cjs')
const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

it('copies only encrypted Windows key state before startup without changing the original profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinxa-replay-profile-')); folders.push(root)
  const original = join(root, 'original'), replay = join(root, 'replay')
  mkdirSync(original)
  const state = { os_crypt: { encrypted_key: 'encrypted-fixture', unrelated: 'PRIVATE_CANARY' }, private: 'PRIVATE_CANARY' }
  const content = JSON.stringify(state)
  writeFileSync(join(original, 'Local State'), content)
  const temporary = prepareCryptoProfile(replay, original)
  const copied = readFileSync(join(temporary, 'Local State'), 'utf8')
  expect(JSON.parse(copied)).toEqual({ os_crypt: { encrypted_key: 'encrypted-fixture' } })
  expect(copied).not.toContain('PRIVATE_CANARY')
  expect(readFileSync(join(original, 'Local State'), 'utf8')).toBe(content)
  cleanupCryptoProfile(replay, temporary)
  expect(existsSync(temporary)).toBe(false)
  expect(existsSync(join(original, 'Local State'))).toBe(true)
})

it('refuses to invent a replacement encryption key or clean a directory outside replay ownership', () => {
  const root = mkdtempSync(join(tmpdir(), 'vinxa-replay-profile-')); folders.push(root)
  const original = join(root, 'original'), replay = join(root, 'replay')
  mkdirSync(original); writeFileSync(join(original, 'Local State'), '{}')
  expect(() => prepareCryptoProfile(replay, original)).toThrow('no Windows encryption state')
  expect(() => cleanupCryptoProfile(replay, original)).toThrow('inside the replay directory')
  expect(existsSync(original)).toBe(true)
})
