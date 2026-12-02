import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { audioFrameMetadataSchema, sidecarConfigSchema, sidecarControlSchema,
  sidecarEventSchema, sidecarListeningSchema } from './schemas'

const fixtures = JSON.parse(readFileSync('sidecar/fixtures/protocol.json', 'utf8'))
const schemas = { config: sidecarConfigSchema, control: sidecarControlSchema,
  event: sidecarEventSchema, frameMetadata: audioFrameMetadataSchema, listening: sidecarListeningSchema }
const testToken = randomBytes(32).toString('hex')
const execFileAsync = promisify(execFile)

describe('approved sidecar wire contract', () => {
  for (const test of fixtures.cases) {
    it(test.name, () => {
      const payload = { ...fixtures.bases[test.base], ...test.patch }
      if (payload.token === '$TEST_TOKEN') payload.token = testToken
      if (payload.token === '$TEST_TOKEN_WITH_NEWLINE') payload.token = testToken + '\n'
      for (const key of test.omit ?? []) delete payload[key]
      expect(schemas[test.kind as keyof typeof schemas].safeParse(payload).success).toBe(test.valid)
    })
  }
  it('keeps the generated Python wire schema synchronized with Zod and PCM constants', async () => {
    // Node startup and TS transformation can exceed the default five seconds
    // during a parallel suite. Keep the worker responsive and bound the child
    // itself so a hung exporter cannot outlive this test. Nonzero exits still
    // reject with the exporter's stderr, including an actual schema mismatch.
    await execFileAsync(process.execPath, ['scripts/export-sidecar-schema.cjs', '--check'],
      { timeout: 20000, killSignal: 'SIGKILL', windowsHide: true })
  }, 25000)
  it('rejects non-finite metrics', () => {
    expect(sidecarEventSchema.safeParse({ ...fixtures.bases.status,
      metrics: { source: 'mic', queueDepth: 0, droppedSamples: 0, inferenceMs: Infinity } }).success).toBe(false)
  })
})
