# Online and Offline speech modes

Settings → Online / Offline speech selects the next launch's speech backend.
Save, Quit from the tray, then reopen. The form distinguishes saved and active mode.
Offline is the default for existing profiles and retains local tiny.en, base.en,
base, small, Hinglish, hotwords, VAD tuning and optional base→small refinement.

Online uses Deepgram Nova-3 through the main process's native WebSocket client.
No SDK or new package is required. The local live model is not initialized in
Online mode, and automatic local small/speaker refinement is not scheduled for
new cloud meetings. Language and hotwords come from Speech configuration;
model, local VAD and two-stage choices affect Offline mode only.

## Required setup

1. Create a Deepgram account and an API key with speech-transcription access.
   Ensure the project has credit and permits two simultaneous streams when
   microphone and system audio are both selected.
2. Enter the key in Settings, select Online, save and restart from the tray.
   The key is encrypted by Electron safeStorage (Windows DPAPI), stored in
   `speech-connection.json` under the app profile, and never returned over IPC.
   Do not commit or share this file. Blank input preserves the saved key.
3. Select Hinglish for English/Hindi hints, English or Hindi for fixed language,
   or Auto for multilingual detection; save speech configuration.
4. Review the cloud disclosure and obtain participant consent before recording.

Deepgram processes selected audio remotely. WAVs and final transcripts are also
saved locally. `mip_opt_out=true` opts out of Deepgram's model-improvement program;
this is not a promise of zero retention. Notes are configured independently:
Ollama must be running with an installed model for local notes; cloud speech
alone does not provide summaries. OpenAI notes retain their separate opt-in.

## Lifecycle and limitations

- Connections open only after consent and before audio devices start. The
  consent receipt records `mode: online` and `deepgram-cloud-v1`.
- Each source has a separate mono 16 kHz PCM connection. This preserves the
  original source channels; two selected sources mean two cloud streams and
  associated usage, including any silence sent on those streams.
- Online speakers are displayed as Speaker 1, Speaker 2, Speaker 3, etc. A
  personal microphone reserves Speaker 1; remote voices receive subsequent
  numbers. Shared-microphone voices are numbered individually by detected voice.
  Provisional and final words use Deepgram speaker IDs when present, with
  Unknown retained when the service has not supplied an identity. Labels are
  integrated with Library rename/merge/correction and transcript exports.
  Speaker IDs identify voices within a stream, not real names. No confidence
  score is invented: streaming attribution is provisional.
- Pause saves device tails, drains final results and closes both streams.
  Resume opens fresh streams and restores the recording timeline. Voices are
  intentionally not assumed to have the same identity across separate streams
  or sources; merge them manually if needed.
- KeepAlive is sent every four seconds. Stop sends CloseStream and waits up to
  20 seconds for final results and normal closure. Startup is bounded at 15s.
- A failed stream or excessive upload backlog stops recording with an explicit
  error. There is no silent model switch or unbounded reconnect queue. Saved
  audio/text remain available; interrupted recordings may need recovery.
- A cloud connection is limited to one hour of submitted source audio.
- Deepgram is narrowly authorized by the main-process adapter. Renderer external
  requests remain blocked. The privacy counter counts connection attempts.
- This implementation has not established a three-second latency guarantee.

## Validation to run locally

The implementation's tests mock cloud responses; no real API call was made
during development. Run these commands yourself:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm dev
```

Manually check:

1. Switch Online, restart: badge and consent explicitly say Deepgram/cloud.
   Cancel consent: no capture or Deepgram connection counter increment.
2. Record microphone only, system only, then both. Check provisional replacement,
   final text, speaker labels, saved WAVs, Library persistence and exports.
3. Test English/Hindi and names against the same reference script. Measure
   word-to-screen delay; note omissions and overlapping speech errors separately.
4. Pause/resume several times, stop directly after speech, and verify the last
   sentence is retained. Review/merge fresh speaker IDs after pauses.
5. Rename a remote speaker, reopen Library, generate notes with Ollama, and
   verify attribution and notes persist after restart.
6. With a test recording, disconnect internet; expect a clear error and retained
   local audio. Recover the interrupted meeting if offered. Verify an invalid
   key fails before microphone capture, without logging the secret.
7. Switch Offline, restart, disconnect internet and record with each installed
   model. Confirm the cloud counter does not increase from speech and the local
   refinement workflow still runs when enabled. Notes must also use Ollama for
   a fully offline workflow.

Reference: https://developers.deepgram.com/reference/speech-to-text/listen-streaming
