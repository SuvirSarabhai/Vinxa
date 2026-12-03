// Audible synthetic-process test of the real Electron supervisor, native helper and resampler.
// No microphone, real meeting, transcription, credentials or network calls are used.
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { join, resolve } = require('node:path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs')
const root = resolve(__dirname, '..')

if (!process.versions.electron) {
  const Database = require('better-sqlite3')
  const db = new Database(join(process.env.APPDATA, 'vinxa-desktop', 'meetings.sqlite3'), { readonly: true, fileMustExist: true })
  const active = db.prepare("SELECT COUNT(*) AS count FROM meetings WHERE recordingStatus IN ('recording','paused','stopping','processing')").get().count
  db.close()
  if (active) throw new Error('Stop the active Vinxa recording before running the synthetic audio test.')
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('VINXA_') || ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL'].includes(key)) delete env[key]
  const child = spawn(require('electron'), [__filename], { env, windowsHide: true, stdio: 'inherit' })
  child.once('error', error => { console.error(error); process.exitCode = 1 })
  child.once('exit', code => { process.exitCode = code ?? 1 })
} else {
  require('./register-typescript.cjs')
  const { app } = require('electron')
  const directory = join(root, 'tmp/aud12-supervisor')
  mkdirSync(directory, { recursive: true })
  app.setPath('userData', mkdtempSync(join(directory, 'profile-')))
  app.getAppPath = () => root
  app.whenReady().then(async () => {
    const { MeetingProcessCapture } = require('../src/main/audio/meeting-process-capture.ts')
    const sources = [440, 880].map(frequency => spawn(join(root, 'build/meeting-audio/test-tone.exe'), [String(frequency)], { windowsHide: true, stdio: 'ignore' }))
    let capture, result = { passed: false }
    try {
      const created = (await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${sources[0].pid}).StartTime.ToUniversalTime().ToFileTimeUtc().ToString()`], { windowsHide: true, timeout: 10000 })).stdout.trim()
      if (!/^\d+$/.test(created)) throw new Error('The synthetic process identity could not be read.')
      const frames = [], metadata = [], statuses = [], failures = [], fallbacks = []
      capture = new MeetingProcessCapture({ id: `test-tone.exe:${sources[0].pid}:${created}`, pid: sources[0].pid,
        // Test-only family prevents any reconnection from selecting a real meeting app.
        name: 'test-tone.exe', title: 'Synthetic tone', label: 'Synthetic tone', active: true, dedicated: true }, performance.now(), {
        frame: (pcm, timing) => { frames.push(Buffer.from(pcm)); metadata.push(timing) },
        status: value => statuses.push(value.state), fallback: async value => { fallbacks.push(value) },
        failure: value => failures.push(value), level: () => undefined
      })
      await capture.start()
      await new Promise(resolve => setTimeout(resolve, 5000))
      await capture.stop()
      const pcm = Buffer.concat(frames), skip = 8000, count = Math.max(0, pcm.length / 2 - skip)
      let c440 = 0, s440 = 0, c880 = 0, s880 = 0
      for (let i = 0; i < count; i++) {
        const sample = pcm.readInt16LE((i + skip) * 2) / 32768
        c440 += sample * Math.cos(2 * Math.PI * 440 * i / 16000); s440 += sample * Math.sin(2 * Math.PI * 440 * i / 16000)
        c880 += sample * Math.cos(2 * Math.PI * 880 * i / 16000); s880 += sample * Math.sin(2 * Math.PI * 880 * i / 16000)
      }
      const selected = 2 * Math.hypot(c440, s440) / count, unrelated = 2 * Math.hypot(c880, s880) / count
      const otherToTargetDb = 20 * Math.log10(Math.max(unrelated, 1e-12) / Math.max(selected, 1e-12))
      const monotonic = metadata.every((value, index) => !index || value.sequence === metadata[index - 1].sequence + 1 && value.startSample >= metadata[index - 1].startSample + 1600)
      result = { passed: frames.length >= 30 && !failures.length && !fallbacks.length && statuses.includes('capturing') && monotonic && selected > .005 && otherToTargetDb < -40,
        frames: frames.length, sampleRate: 16000, monotonic, statuses: [...new Set(statuses)], failures, fallbacks,
        selectedAmplitude: selected, unrelatedAmplitude: unrelated, otherToTargetDb, realMeetingAudioCaptured: false }
    } catch (error) { result.failure = String(error) }
    finally {
      await capture?.stop(); sources.forEach(source => source.kill())
      writeFileSync(join(directory, 'result.json'), JSON.stringify(result, null, 2))
      console.log(JSON.stringify(result, null, 2)); app.exit(result.passed ? 0 : 1)
    }
  }).catch(error => { console.error(error); app.exit(1) })
}
