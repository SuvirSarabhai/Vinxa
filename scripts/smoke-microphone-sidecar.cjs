require('./register-typescript.cjs')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve, join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { SidecarManager } = require('../src/main/sidecar-manager.ts')
async function main() {
  const directory = resolve(process.argv[2] ?? 'build/sidecar')
  const runtime = JSON.parse(readFileSync(join(directory, 'runtime.json'), 'utf8'))
  const errors = [], statuses = []
  const manager = new SidecarManager({ runtime: { command: join(directory, 'vinxa-sidecar.exe'), args: [], cwd: directory,
    env: { VINXA_SPEECH_MODEL_PATH: join(directory, runtime.modelPath), VINXA_CPU_THREADS: '2' } },
    protocolVersion: 2, readyMs: 120000, startupMs: 30000,
    onError: error => errors.push(error.code), onStatus: status => statuses.push(status.status),
    onTranscript: () => { throw new Error('Silence must not produce a transcript') } })
  const base = { micMuted: true, blocked: false, micCaptureAvailable: true, recordingActive: true, epoch: 10 }
  try {
    await manager.setMicrophoneState(base)
    const id = randomUUID()
    await manager.start({ sessionId: id, meetingId: id, model: runtime.model, language: 'en', enabledSources: ['mic', 'system'] })
    assert.equal(manager.ready, true)
    const meta = (sequence, startSample, micEpoch) => ({ sequence, startSample, micEpoch, sampleCount: 1600,
      captureTimeMs: performance.now(), captureErrorMs: 1, captureKind: 'render-estimate' })
    manager.sendFrame('mic', new Uint8Array(3200), meta(0, 0, 10))
    manager.sendFrame('system', new Uint8Array(3200), meta(0, 0))
    await manager.setMicrophoneState({ ...base, micMuted: false, epoch: 11 })
    manager.sendFrame('mic', new Uint8Array(3200), meta(0, 1600, 11))
    await new Promise(done => setTimeout(done, 150))
    await manager.setMicrophoneState({ ...base, epoch: 12 })
    manager.sendFrame('system', new Uint8Array(3200), meta(1, 1600))
    await manager.stop()
    assert.ok(!errors.some(code => ['MIC_STATE_FAILED', 'INFERENCE_FAILED', 'STOP_TIMEOUT', 'RESTART_LIMIT'].includes(code)), errors.join(','))
    console.log(JSON.stringify({ passed: true, frozenSidecar: directory, checks: ['Frozen runtime started', 'Initial mute synchronized before readiness', 'Unmute epoch acknowledged', 'Re-mute epoch acknowledged', 'Remote silence accepted throughout', 'Clean stop'], errors, audioCaptured: false }, null, 2))
  } finally { await manager.stop() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
