// Offline inspection by default. --send-audio explicitly replays one saved source to Deepgram.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const args = process.argv.slice(2).filter(value => value !== '--electron-worker')
let step = 'startup'
function option(name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw Error('Missing value for ' + name)
  return value
}

async function run() {
  const { app, safeStorage } = require('electron')
  const profile = path.resolve(option('--profile', path.join(app.getPath('appData'), 'vinxa-desktop')))
  // This must precede ready: safeStorage reads the key from Electron's Local State.
  if (process.env.VINXA_CLOUD_REPLAY_CRYPTO_PROFILE) app.setPath('userData', process.env.VINXA_CLOUD_REPLAY_CRYPTO_PROFILE)
  await app.whenReady()
  step = 'read-saved-recording'
  const Database = require('better-sqlite3')
  const db = new Database(path.join(profile, 'meetings.sqlite3'), { readonly: true, fileMustExist: true })
  const requested = option('--meeting', 'latest')
  if (requested !== 'latest' && !/^[0-9a-f-]{36}$/i.test(requested)) throw Error('Use a meeting UUID or latest.')
  const source = option('--source', 'mic')
  if (!['mic', 'system'].includes(source)) throw Error('Source must be mic or system.')
  let meeting, session, saved, active
  try {
    meeting = requested === 'latest'
      ? db.prepare("SELECT * FROM meetings WHERE recordingStatus='completed' ORDER BY startedAt DESC LIMIT 1").get()
      : db.prepare('SELECT * FROM meetings WHERE id=?').get(requested)
    if (!meeting || meeting.recordingStatus !== 'completed') throw Error('Choose a completed saved meeting.')
    session = db.prepare('SELECT microphoneMode FROM diarization_sessions WHERE meetingId=?').get(meeting.id)
    saved = db.prepare('SELECT DISTINCT a.speakerId FROM speaker_assignments a JOIN transcript_segments t ON t.meetingId=a.meetingId AND t.id=a.segmentId WHERE a.meetingId=? AND t.source=?').all(meeting.id, source)
    active = !!db.prepare("SELECT 1 FROM meetings WHERE recordingStatus IN ('recording','paused','stopping')").get()
  } finally { db.close() }
  const audioPath = source === 'mic' ? meeting.microphoneAudioPath : meeting.systemAudioPath
  if (!audioPath) throw Error('This meeting has no saved audio for the selected source.')
  const audio = fs.readFileSync(audioPath)
  if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE' ||
      audio.toString('ascii', 12, 16) !== 'fmt ' || audio.readUInt32LE(16) !== 16 || audio.readUInt16LE(20) !== 1 ||
      audio.readUInt16LE(22) !== 1 || audio.readUInt32LE(24) !== 16000 || audio.readUInt16LE(34) !== 16 ||
      audio.toString('ascii', 36, 40) !== 'data') throw Error('Expected a saved Vinxa mono 16 kHz PCM WAV.')
  const bytes = audio.readUInt32LE(40)
  if (!bytes || bytes % 2 || bytes > 32000 * 3600 || audio.length !== bytes + 44) throw Error('Saved WAV is empty, incomplete or exceeds one hour.')
  const tuning = JSON.parse(fs.readFileSync(path.join(profile, 'phase5-speech.json'), 'utf8'))
  const language = option('--language', tuning.language)
  if (!['en', 'hi', 'hinglish', 'auto'].includes(language)) throw Error('Unsupported language.')
  const report = { version: 1, meetingId: meeting.id, recordedAt: new Date(meeting.startedAt).toISOString(),
    source, audioSeconds: bytes / 32000, language, personalMic: source === 'mic' && session?.microphoneMode !== 'shared',
    savedSpeakerCount: saved.length, uploaded: false,
    scope: 'Saved PCM paced in 100ms frames through production DeepgramStream. Compares provider IDs with emitted IDs, not screen painting. Saved WAV gaps can differ from original upload timing.' }
  if (!args.includes('--send-audio') && !args.includes('--check-key')) {
    console.log(JSON.stringify({ ...report, status: 'inspection-only',
      nextStep: 'Add --send-audio to send this saved audio to Deepgram using the configured Online account. This consumes API credit. The meeting is not modified.' }, null, 2))
    return
  }
  const output = path.resolve(option('--output', path.join(root, 'tmp/cloud-speaker-replay/report.json')))
  if (!args.includes('--check-key') && fs.existsSync(output)) throw Error('Report already exists; choose a new --output path.')
  if (path.resolve(output) === path.resolve(audioPath) || !output.endsWith('.json')) throw Error('Output must be a new JSON report.')
  if (active) throw Error('Stop the active recording before replaying saved audio.')
  const connection = JSON.parse(fs.readFileSync(path.join(profile, 'speech-connection.json'), 'utf8'))
  if (connection.mode !== 'online' || !connection.encryptedKey) throw Error('Configure Online mode with a Deepgram key before replaying.')
  step = 'decrypt-configured-key'
  if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error('Windows secure key storage is unavailable.')
  // The key stays in this process; never put it in arguments, environment, URLs or reports.
  const { result: key } = await safeStorage.decryptStringAsync(Buffer.from(connection.encryptedKey, 'base64'))
  if (!key) throw Error('The configured key is empty.')
  if (args.includes('--check-key')) {
    console.log(JSON.stringify({ ...report, status: 'key-check-only', keyReadable: true }, null, 2))
    return
  }
  step = 'load-replay-parser'
  const { DeepgramStream, deepgramUrl } = await import(pathToFileURL(path.join(root, 'tmp/cloud-speaker-replay/deepgram-stream.mjs')).href)
  let failure
  const stream = new DeepgramStream({ source, meetingId: meeting.id, personalMic: report.personalMic,
    url: deepgramUrl(language, typeof tuning.hotwords === 'string' ? tuning.hotwords : ''), key,
    transcript() {}, failure(message) { failure = new Error(message) } })
  console.log('Replaying ' + report.audioSeconds.toFixed(1) + ' seconds to Deepgram. The saved meeting will not change.')
  try {
    step = 'connect-to-deepgram'
    await stream.open()
    step = 'upload-paced-audio'
    const started = performance.now()
    for (let offset = 0; offset < bytes; offset += 3200) {
      if (failure) throw failure
      const count = Math.min(3200, bytes - offset)
      await new Promise(resolve => setTimeout(resolve, Math.max(0, started + (offset + count) / 32 - performance.now())))
      stream.send(new Uint8Array(audio.buffer, audio.byteOffset + 44 + offset, count), {
        sequence: offset / 3200, startSample: offset / 2, sampleCount: count / 2,
        captureKind: 'render-estimate', captureTimeMs: started + offset / 32, captureErrorMs: 0 })
    }
    step = 'drain-final-results'
    await stream.close()
    if (failure) throw failure
    const diagnostic = stream.diagnostics()
    const expected = diagnostic.providerFinalSpeakerIds.map(String)
    const lost = expected.filter(id => !diagnostic.emittedFinalSpeakerIds.includes(id))
    const verdict = report.personalMic ? 'personal-microphone-override' : !diagnostic.providerFinalResults ? 'no-final-results' : !diagnostic.finalWords ? 'no-final-words' :
      diagnostic.finalWordsWithoutSpeaker === diagnostic.finalWords ? 'provider-speaker-labels-missing' :
      lost.length ? 'provider-speaker-ids-not-emitted-review-client' :
      expected.length > 1 ? 'provider-separated-speakers-and-client-preserved-them' : 'provider-produced-one-speaker'
    Object.assign(report, { uploaded: true, status: 'completed', verdict, diagnostics: diagnostic })
    step = 'write-diagnostic-report'
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify(report, null, 2))
    console.log('Report: ' + output)
  } finally { stream.abort() }
}

if (!process.versions.electron) {
  if (args.includes('--help')) {
    console.log('pnpm diagnose:cloud --meeting latest --source mic [--language hinglish] [--check-key | --send-audio] [--output new-report.json]\nDefault: local inspection only. --check-key tests secure key access without uploading audio. --send-audio explicitly uploads the selected saved source to Deepgram and consumes API credit. Reports exclude text, audio and keys.')
  } else {
    const { stripTypeScriptTypes } = require('node:module')
    const directory = path.join(root, 'tmp/cloud-speaker-replay')
    fs.mkdirSync(directory, { recursive: true })
    for (const [input, output] of [['cloud-speaker-diagnostics.ts', 'observer.mjs'], ['deepgram-stream.ts', 'deepgram-stream.mjs']]) {
      const source = fs.readFileSync(path.join(root, 'src/main', input), 'utf8')
      const code = stripTypeScriptTypes(source, { mode: 'transform' }).replace("'./cloud-speaker-diagnostics'", "'./observer.mjs'")
      fs.writeFileSync(path.join(directory, output), code)
    }
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    let cryptoProfile
    const profiles = require('./cloud-replay-profile.cjs')
    if (args.includes('--send-audio') || args.includes('--check-key')) {
      try {
        const profile = path.resolve(option('--profile', path.join(process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData/Roaming'), 'vinxa-desktop')))
        cryptoProfile = profiles.prepareCryptoProfile(directory, profile)
        env.VINXA_CLOUD_REPLAY_CRYPTO_PROFILE = cryptoProfile
      } catch {
        console.error('Replay failed at prepare-encryption-profile. The selected Vinxa profile needs its Local State encryption file; do not re-enter or expose the key.')
        process.exitCode = 1
        return
      }
    }
    const child = require('node:child_process').spawn(require('electron'), [__filename, '--electron-worker', ...args], { cwd: root, env, stdio: 'inherit', windowsHide: true })
    const cleanup = () => { if (cryptoProfile) { try { profiles.cleanupCryptoProfile(directory, cryptoProfile) } catch { console.error('Temporary encryption profile cleanup needs attention.') } cryptoProfile = undefined } }
    child.on('error', () => { cleanup(); console.error('The local Electron runtime could not start.'); process.exitCode = 1 })
    child.on('exit', code => { cleanup(); process.exitCode = code ?? 1 })
  }
} else {
  run().then(() => require('electron').app.quit()).catch(error => {
    const help = {
      'read-saved-recording': 'Check the completed meeting ID and its saved WAV.',
      'decrypt-configured-key': 'The existing key could not be decrypted with the selected profile encryption state.',
      'load-replay-parser': 'The generated replay parser could not be loaded.',
      'connect-to-deepgram': 'Deepgram could not connect or authenticate. Check internet access and account credit.',
      'upload-paced-audio': 'The audio stream failed or could not keep up.',
      'drain-final-results': 'Deepgram did not finish returning results.',
      'write-diagnostic-report': 'Choose a new writable JSON output path.'
    }
    console.error('Replay failed at ' + step + '. ' + (help[step] || 'Check the local replay runtime.') + ' No meeting data was modified.')
    require('electron').app.exit(1)
  })
}
