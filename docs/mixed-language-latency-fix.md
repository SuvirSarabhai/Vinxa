# Mixed-language CPU latency investigation

Update, 2 December: the [latency audit](transcript-latency-audit.md) supersedes
the adaptive scheduling policy described below. The extra inference-dependent
wait was removed; live cadence uses the configured interval and coalescing queue.

Follow-up: use the new **Hinglish (English + Hindi only)** option for this user's
English/Hindi recordings. Unrestricted Auto can choose Urdu for similar-sounding
speech. Hinglish filters the probabilities from the existing encoded segment to
English/Hindi; it does not add a detection/encoder pass, enlarge the model, alter
beam size, transliterate output or synthesize corrections. Selection is restricted,
but exact script and word accuracy still require real audio evaluation. The
per-call policy is restored after lazy decoding, including failure paths, under
the engine lock. Regression tests are in sidecar/test_language_policy.py and have
not been run by the agent. The Auto-mode observations below describe the earlier
latency investigation.

1 December 2026. Code review and fixes only: the agent did not run builds,
tests or inference, following the user's instruction.

The user reported roughly thirty seconds of lag with small + Auto on battery.
The screenshot reports 1600 dropped samples, which alone cannot distinguish
capture loss from missing transcription context. The saved profile selected
small + Auto. Windows reported Intel integrated graphics. Battery throttling is
a possible contributor; no controlled comparison was run.

## Findings and changes

- Auto previously passed language=None and multilingual=True. The installed
  faster-whisper implementation performs a preliminary detection/encoder pass,
  then encodes for generation and detects again. Streaming now supplies an en
  tokenizer seed with multilingual=True: segment detection replaces the seed
  before decoding. This is not fixed English recognition or translation. Encoder
  context, timestamps and confidence filtering remain intact. File transcription
  retains ordinary one-time automatic detection.
- Scheduling accounts for previous measured inference duration and active
  sources. Under observed overload, final jobs replace redundant queued live
  passes. Queued jobs skip committed material and trim committed prefixes while
  retaining overlap. Final jobs are not discarded to fake a current transcript.
- Audio snapshots copy only the requested range, rather than concatenating the
  full ring. Unchanged engine statuses no longer republish state. Transcript
  rendering is memoized across audio-meter updates.
- A monitor reports long-running inference before a slow pass completes, with
  fifteen-second warning cooldown. Missing coverage remains visible; separately
  saved audio may preserve words absent from the live transcript.
- Manual notes for older meetings and speaker clustering cannot compete with an
  active recording. Automatic notes retries already guarded against this.
- Multilingual base is supported in engine/server admission, cache resolution,
  settings and packaging. It is lighter than small, with an accuracy tradeoff
  needing measurement. It differs from English-only base.en. No model was
  downloaded or silently selected.

Review covered capture/worklet/IPC, PCM persistence, speech transport, inference,
VAD/scheduling, publication/display and background AI contention. It is not an
exhaustive repository/security audit or proof every latency issue is eliminated.
Bounded buffers can still lose transcription coverage if processing cannot keep
up. Changing software cannot guarantee small runs in real time on battery.

## User-run verification

Quit Vinxa from the tray, then run:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm smoke:ui
pnpm dev
```

Start with small + Auto on charger power. Make a sixty-second microphone-only
recording with English, Hindi and mixed sentences; then test both sources during
a real call. Check partial/final delay, growing lag, pause/resume, warnings, saved
WAV continuity and Stop. Repeat on battery separately. No fresh speed/accuracy
result is claimed for this checkout.

If small still falls behind, download multilingual base yourself:

```powershell
.\.venv\Scripts\python.exe -c "from faster_whisper.utils import download_model; from sidecar.engine import model_cache; print(download_model('base', cache_dir=str(model_cache())))"
```

Select Tools → Speech configuration → base (multilingual, lighter), Auto / mixed
languages, save, quit from the tray and reopen. Do not select base.en for Hinglish.

For numeric timing diagnostics, set this before starting the app:

```powershell
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-latency-' + [guid]::NewGuid())
pnpm dev
```

Stop and quit to flush logs. These traces redact transcript content and separate
capture age, buffering, queue wait and inference cost. Remove the override with
`Remove-Item Env:VINXA_DIAGNOSTICS_DIR` in that terminal when finished.

Regression tests were added for Auto arguments, multilingual models, snapshot
copy/range correctness, final-job coalescing, committed-prefix trimming, warning
cooldown and background-work exclusion. They have not been run by the agent.
