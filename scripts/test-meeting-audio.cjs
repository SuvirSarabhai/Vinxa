// Live, audible opt-in spike. Captures only our synthetic source, never a microphone.
require('./register-typescript.cjs')
const { spawn } = require('node:child_process')
const { writeFile, mkdir } = require('node:fs/promises')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const { MeetingPcmBridge, NativePacketDecoder } = require('../src/main/audio/meeting-pcm.ts')
async function main() {
  const helper = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'build/meeting-audio/vinxa-meeting-audio.exe')
  const target = spawn(path.join(root, 'build/meeting-audio/test-tone.exe'), ['440'], { windowsHide: true, stdio: 'ignore' })
  const other = spawn(path.join(root, 'build/meeting-audio/test-tone.exe'), ['880'], { windowsHide: true, stdio: 'ignore' })
  const child = spawn(helper, ['--pid', String(target.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let diagnostics = '', frames = [], status = '', failed = '', clockSent = 0, offset
  const converted = [], metadata = []
  const bridge = new MeetingPcmBridge(performance.now(), (pcm, timing) => { converted.push(Buffer.from(pcm)); metadata.push(timing) })
  const decoder = new NativePacketDecoder(packet => {
    frames.push(Buffer.from(packet.pcm))
    if (offset !== undefined) bridge.packet(packet, offset, 1)
  })
  child.stdout.on('data', chunk => {
    try { decoder.push(chunk) }
    catch (error) { failed = error.message; child.kill() }
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    diagnostics += chunk; status += chunk
    while (diagnostics.includes('\n')) {
      const at = diagnostics.indexOf('\n'), line = diagnostics.slice(0, at); diagnostics = diagnostics.slice(at + 1)
      const message = JSON.parse(line)
      if (message.type === 'ready') { clockSent = performance.now(); child.stdin.write('clock\n') }
      if (message.type === 'clock') offset = (clockSent + performance.now()) / 2 - message.qpc / 10000
    }
  })
  child.stdin.on('error', () => {})
  child.on('error', error => { failed = error.message })
  const timeout = setTimeout(() => child.stdin.end('stop\n'), 5000)
  const force = setTimeout(() => child.kill(), 8000)
  try {
    const code = await new Promise(resolve => child.once('close', resolve))
    try { decoder.finish(); bridge.finish() } catch (error) { failed ||= error.message }
    const pcm = Buffer.concat(frames)
    let energy = 0, c440 = 0, s440 = 0, c880 = 0, s880 = 0
    // A single channel, after the first 0.5 seconds; compare spectral projections.
    const n = Math.max(0, pcm.length / 4 - 24000)
    for (let i = 0; i < n; i++) {
      const x = pcm.readInt16LE((i + 24000) * 4) / 32768
      energy += x * x
      c440 += x * Math.cos(2 * Math.PI * 440 * i / 48000); s440 += x * Math.sin(2 * Math.PI * 440 * i / 48000)
      c880 += x * Math.cos(2 * Math.PI * 880 * i / 48000); s880 += x * Math.sin(2 * Math.PI * 880 * i / 48000)
    }
    const targetAmplitude = 2 * Math.hypot(c440, s440) / n, otherAmplitude = 2 * Math.hypot(c880, s880) / n
    const ratioDb = 20 * Math.log10(Math.max(otherAmplitude, 1e-12) / Math.max(targetAmplitude, 1e-12))
    const monotonic = metadata.every((frame, index) => !index || frame.sequence === metadata[index - 1].sequence + 1 && frame.startSample >= metadata[index - 1].startSample + 1600)
    const result = { helper, exitCode: code, pcmBytes: pcm.length, seconds: pcm.length / 192000,
      pipelineFrames: converted.length, pipelineSampleRate: 16000, pipelineMonotonic: monotonic,
      rms: Math.sqrt(energy / n), targetAmplitude, otherAmplitude, otherToTargetDb: ratioDb,
      passed: !failed && code === 0 && pcm.length > 192000 && converted.length > 10 && monotonic && targetAmplitude > 0.005 && ratioDb < -40, failed, status }
    const directory = path.join(root, 'tmp/aud12-spike'); await mkdir(directory, { recursive: true })
    const header = Buffer.alloc(44); header.write('RIFF'); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22); header.writeUInt32LE(48000, 24)
    header.writeUInt32LE(192000, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
    await writeFile(path.join(directory, 'synthetic-isolation.wav'), Buffer.concat([header, pcm]))
    await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } finally { clearTimeout(timeout); clearTimeout(force); target.kill(); other.kill(); child.kill() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
