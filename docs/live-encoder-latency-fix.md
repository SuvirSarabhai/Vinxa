# Live encoder latency investigation — 2 December 2026

## Evidence and limits

Read the existing numeric trace in `vinxa-latency-8a3f9410-c114-4595-8b85-941ecf0d33c2`
without running a model. Its first microphone snapshot contained 656 ms of audio.
It waited 1.03 ms in the queue and spent 4470.82 ms in inference. A final snapshot
of 684 ms then spent 4789.68 ms in inference. The next turn waited 5582.53 ms.
The first partial was emitted about 3 ms after inference completed.

That trace establishes model processing and repeated inference as bottlenecks in
that run. It does not identify which internal model stage dominated, certify the
latest 8–10 second observation, or measure renderer paint. Saved model selection
was `small` in both settings locations; saved language was `hinglish`. No evidence
establishes that persisting settings causes a slower model execution mode.

The installed faster-whisper 1.2.1 `generate_segments` calls `pad_or_trim(segment)`
with its default 3000 mel frames even for short live windows. Reducing the
application's six-second snapshot window does not remove that padding.
CTranslate2 supports shorter encoder inputs; the installed version is 4.9.1.
See [the native encoder shape check](https://github.com/OpenNMT/CTranslate2/blob/v4.9.1/src/layers/whisper.cc).

## Change

- `sidecar/live_encoder.py` scopes a shorter encoder input to live word inference,
  under the existing model lock and across lazy generator consumption. It retains
  all audio, a minimum six-second context, and one second of trailing context up
  to Whisper's 30-second limit. Context rounds upward to two-second boundaries.
  A six-second audio snapshot therefore uses eight seconds of encoder context.
- `sidecar/engine.py` applies that policy to warmup and live samples. The WAV API
  keeps the original context. Hinglish restriction, hotwords, word alignment,
  model weights, INT8, beam size and CPU thread count are unchanged. Wrappers are
  restored on success and on exceptions. No extra decode is introduced.
- Numeric worker traces/reporting separate encoder, decoder and alignment cost
  and report the actual maximum encoder context per inference. Old traces show
  unavailable stage measurements as null.
- Active speech settings show the encoder minimum. Both environment-selected
  and app-selected models use the same policy. `VINXA_ENCODER_CONTEXT_SECONDS=30`
  restores full padding for an optional controlled comparison; default is 6.
- Python regression coverage checks retained feature values, long-window growth,
  lazy execution, restoration, language policy and unchanged WAV behavior.

This is an inference optimization, not a certified three-second deadline.
Shorter silence context changes model attention and may affect recognition;
Hinglish words, names, silence hallucinations and crosstalk require real testing.
Queueing, sustained CPU load and decoder cost can still exceed the target.
Do not interpret the configured six-second context as six seconds of waiting:
the application still offers the first snapshot around 0.6 seconds.

## User-run validation

No tests, builds, dependency installs or model inference were run by the agent.
Quit Vinxa from its tray, then run these commands from the project directory,
stopping at any failure:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
```

Select small + Hinglish + your hotwords in Tools, save, and fully quit. To test
the saved settings without per-launch overrides:

```powershell
Remove-Item Env:VINXA_SPEECH_MODEL, Env:VINXA_SPEECH_LANGUAGE, Env:VINXA_SPEECH_HOTWORDS, Env:VINXA_ENCODER_CONTEXT_SECONDS -ErrorAction SilentlyContinue
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-latency-' + [guid]::NewGuid())
pnpm dev
```

Check Active speech settings: small, hinglish, your saved hotwords, encoder
minimum 6. After Ready, test a short greeting, English/Hindi sentences and names.
Repeat with both sources speaking, then ten minutes of continuous conversation,
pause/resume and Stop. Confirm text accuracy, saved audio and absence of queue
overflow. The first visible words, including short turns emitted directly as
finals, must appear within three seconds to pass the requested live test.

Stop, Quit from the tray, then run:

```powershell
node scripts/report-transcript-latency.cjs "$env:VINXA_DIAGNOSTICS_DIR"
```

`workerEncoderContext` should be 6000 ms for short snapshots and grow with audio
length. It is context size, not elapsed processing. `workerEncoder` measures
encoder time. Check encoder, decoder, alignment, queue wait and actual on-screen
delay together. The report still cannot certify individual word-to-screen times.
Do not claim the target passed from average latency or incomplete diagnostics.
