import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

it.each(['', '{"events":[', 'null'])('reports usable diagnostics while identifying unreadable files (%j)', async broken => {
  const directory = await mkdtemp(join(tmpdir(), 'vinxa-report-test-'))
  try {
    await writeFile(join(directory, 'electron-valid.json'), JSON.stringify({ events: [
      { stage: 'transcript_received', source: 'mic', final: 0, wordAgeMs: 1200 }
    ] }))
    await writeFile(join(directory, 'sidecar-broken.json'), broken)
    await writeFile(join(directory, 'sidecar-writing.json.tmp'), '{')
    const result = spawnSync(process.execPath, [resolve('scripts/report-transcript-latency.cjs'), directory], { encoding: 'utf8' })
    expect(result.status).toBe(2)
    const report = JSON.parse(result.stdout)
    expect(report.dataStatus).toBe('INCOMPLETE')
    expect(report.files).toBe(1)
    expect(report.workerFiles).toBe(0)
    expect(report.skippedFiles[0].file).toBe('sidecar-broken.json')
    expect(report.pendingFiles).toEqual(['sidecar-writing.json.tmp'])
    expect(report.sources.mic.provisionalSegmentEndToMainReceipt.maximumMs).toBe(1200)
    expect(report.strictThreeSecondTarget).toBe('NOT VERIFIED')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('reports measured encoder cost and context without inventing metrics for old traces', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vinxa-report-test-'))
  try {
    await writeFile(join(directory, 'electron-valid.json'), JSON.stringify({ events: [
      { stage: 'transcript_received', source: 'mic', final: 0, wordAgeMs: 1500 }
    ] }))
    await writeFile(join(directory, 'sidecar-valid.json'), JSON.stringify({ counters: {
      mic: { queue_preview_dequeued_count: 3 }
    }, events: [
      { stage: 'inference_complete', source: 'mic', encoder_ms: 800, decoder_ms: 250,
        alignment_ms: 70, encoder_frames: 600, wall_ms: 1200 },
      { stage: 'inference_complete', source: 'system', wall_ms: 4000 }
    ] }))
    const result = spawnSync(process.execPath, [resolve('scripts/report-transcript-latency.cjs'), directory], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.sources.mic.workerEncoder.maximumMs).toBe(800)
    expect(report.sources.mic.workerDecoder.maximumMs).toBe(250)
    expect(report.sources.mic.workerAlignment.maximumMs).toBe(70)
    expect(report.sources.mic.workerEncoderContext.maximumMs).toBe(6000)
    expect(report.sources.mic.backlogPreviewsProcessed).toBe(3)
    expect(report.sources.system.workerEncoder).toBeNull()
    expect(report.sources.system.workerEncoderContext).toBeNull()
    expect(report.strictThreeSecondTarget).toBe('NOT VERIFIED')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
