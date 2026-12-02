# Live pipeline implementation and acceptance checks

Implementation date: 2 December 2026. Tests, builds, downloads and native/model
inference have not been run by Codex, following the user's preference. No measured
performance result is claimed. `git diff --check` was the only command-level check.

## Inspection findings

| Area | Finding and source |
| --- | --- |
| Capture | `src/renderer/capture/capture.ts` and the worklet produce 16 kHz PCM. `src/main/audio/recording-capture.ts:121` validates frame sequence/sample metadata. |
| Startup failure | `recording-capture.ts:183` previously awaited the PowerShell default-output observer before loading capture windows. The helper compiles its Core Audio wrapper using Add-Type; a timeout was fatal even though this observer does not capture audio. Compilation/load contention is a hypothesis; native startup has not been profiled. |
| Durable audio | `src/main/speech-backend.ts:139` begins the durable write independently of speech. `src/main/audio/spool.ts:57` writes each packet to its original sample position; metadata records both timeline samples and actually captured samples. |
| Inference | `sidecar/engine.py` previously used word timestamps for every repeated rolling-window decode. `sidecar/streaming.py` has one shared inference executor for both sources, with separate VAD consumers. |
| Configuration | `src/main/phase5/speech.ts:22` fills absent environment variables from saved preferences. Explicit environment values win. Two-model mode fixes the live model to multilingual base and beam 1. `speech-runtime-config.ts` now resolves the same tuning for both paths. |
| Hinglish | `en-hi` is an application policy: seed English and restrict per-segment language selection to English/Hindi, with task=transcribe. It is not a native Whisper language code, pure Hindi, or translation. This policy is preserved. |
| Background work | MeetingRefinement runs before notes in an abortable serialized queue. Previously cancellation repeated native small decoding from the beginning; this change adds SQLite checkpoints. |

## Stage results and deliberate adjustments

1. **Instrumentation:** bounded rotating JSONL files under
   `%LOCALAPPDATA%\Vinxa\diagnostics\live-performance.jsonl` (1 MiB plus three
   backups), or `VINXA_PERFORMANCE_DIR`. Logs contain configuration, model-load/
   warm-up timing, source, chunk bounds, queue wait, inference wall time, RTF,
   backlog, filtering and deferred spans. No recognized text, glossary strings,
   audio or private paths. Per-segment language probabilities are unavailable in
   the existing Hinglish wrapper, so the log reports null rather than the English
   seed probability. Temperature fallback count is zero: one temperature only.
2. **Preparation/capture:** model preparation stays in the background. Consent
   permits capture while it prepares; early PCM is durable and up to two seconds
   per source are retained for live attachment. Earlier speech is explicitly
   deferred to small. Pause/Stop cancel pending attachment without waiting for a
   cold model load. No immediate caption guarantee is made while preparing.
3. **Shared live decoder:** explicit num_workers=1, CPU INT8, default four threads;
   one oldest-waiting-source queue. Two-model mode uses text-only disjoint chunks,
   greedy decoding, temperature 0, no previous-text conditioning, no word alignment.
   Silero VAD remains upstream; faster-whisper VAD stays off to avoid duplicate
   work/remapping. Existing single-model aligned mode remains available.
4. **Backlog policy:** normal approximately one-second chunks, two seconds at
   soft backlog (3s), stale work deferred at hard backlog (8s). Adjacent waiting
   chunks can coalesce to four seconds before queue capacity drops work; neither
   source lane is suspended wholesale. Original audio is unaffected.
   `VINXA_LIVE_SOFT_BACKLOG_SECONDS` and `VINXA_LIVE_HARD_BACKLOG_SECONDS` tune
   these thresholds. There is no silent model switch or automatic download.
5. **Language:** keep the current constrained English/Hindi behavior and glossary
   hints in both base and small. Benchmark `en`, `hi`, and `en-hi` before changing
   this policy. Automatic name substitution is intentionally avoided: hints do
   not authorize replacing uncertain words with a person's name.
6. **Post-meeting pipeline:** small → speaker analysis → notes. Small decoder
   outputs, speaker evidence and validated notes requests have content-addressed
   SQLite checkpoints. Source/configuration changes invalidate reuse. Small's
   native process runs below normal priority on Windows and is reaped on cancel.
   Personal microphone remains You; explicitly selected shared-microphone mode
   retains its existing speaker behavior. Missing optional speaker runtime is
   reported without blocking notes. Notes still require the configured local LLM
   service (for example Ollama). Meeting deletion removes checkpoints too.

The proposed 8–10s live segmentation was shortened because waiting that long
cannot deliver first captions within three seconds. Live timestamps now describe
the chunk's captured interval, not measured word locations. Small supplies aligned
timestamps later. Short disjoint chunks can lose context or split words; accuracy
must be compared against the saved audio. Post-meeting quality checks still apply.

## Commands to run

Fully Quit Vinxa from the tray before these commands. In the repository:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm dev
```

Stop if a command fails and retain its output. No dependency installation or new
model download is required by this change. Keep **Use base live and small after
Stop** enabled, language **Hinglish**, and your existing name hints. Active tuning
now shows interval 1s and maximum coalesced decode window 4s, not the former 6s rolling
window. The encoder's minimum context remains separate (default 6s padding).

## Manual regression checks

1. Fully Quit, relaunch, consent and start while speech is preparing. Speak only
   after capture says Recording. Confirm the audio file includes those first
   words even if live captions are unavailable initially. Confirm Pause/Resume
   and Stop during preparation work and an old session never attaches afterward.
2. Record mic + system. Confirm a slow/unavailable output-change monitor shows a
   warning but does not abort capture. Actual capture-device failures remain
   errors. If output monitoring is unavailable, manually Pause/Resume when
   switching Windows output devices.
3. Speak continuously, alternate lanes, then overlap them. Check name accuracy
   and that timestamps increase without duplicated overlapping windows. Record
   missing/incorrect words separately; a low-latency count is not an accuracy score.
4. Stop. Open Library: small progress, then speaker processing (if installed),
   then notes. Exports remain available while processing. Run Ollama separately
   if it is not already serving the configured model.
5. Interrupt refinement by starting a new recording, then stop it. Return to the
   prior meeting. Completed decoder windows should be reused. To test crash
   recovery, terminate only your Vinxa process during a disposable refinement,
   then reopen. Preparation/VAD may repeat; completed native decode windows should
   not. Do not terminate unrelated Python processes.
6. Delete that disposable meeting. Check that its audio and checkpoint rows are
   removed. Checkpoint data is private meeting content and is not a performance log.

## Reproducible replay benchmark

Close Vinxa and other inference workloads. Plug the laptop into power. Replace
the WAV path with an existing saved Vinxa 16 kHz mono recording containing speech.
The benchmark uses cached models only and runs one lane followed by two lanes.

```powershell
$clip = 'C:\path\to\microphone.wav'
.\.venv\Scripts\python.exe -m harness.benchmark_live $clip --mode aligned --model base --language en-hi --threads 4 --hotwords 'Navya, Suvir, Aniket' --output docs/benchmarks/base-aligned.json
.\.venv\Scripts\python.exe -m harness.benchmark_live $clip --mode text-only --model base --language en-hi --threads 4 --hotwords 'Navya, Suvir, Aniket' --output docs/benchmarks/base-text-only.json
```

Each command writes JSON and a Markdown report beside it. `--system-wav` selects
a distinct remote recording; otherwise both lanes intentionally use the same
clip as a compute stress test. Repeat with `--threads 3` and `--threads 6` and
unique output names. Compare language policies using the same clip/settings.
Only compare runs on the same power/thermal/background-work conditions.

For a five-minute clip, this runs a one-hour two-lane acceptance replay:

```powershell
.\.venv\Scripts\python.exe -m harness.benchmark_live $clip --mode text-only --lanes dual --model base --language en-hi --threads 4 --repeat 12 --hotwords 'Navya, Suvir, Aniket' --output docs/benchmarks/base-hour.json
```

Reports include p50, p95, maximum, over-three-second counts, decode RTF, queue
wait, explicit deferred intervals and input accounting. They measure Python event
receipt, not Electron paint or the appearance of every word. No accepted text or
unmeasured/omitted words must never be interpreted as a fast successful result.
`strictThreeSecondReplayTarget` is not the final product acceptance verdict.
Validate visible latency with a screen/audio recording as well.

Audio completeness requires inspecting `metadata.json` capturedSamples versus
timeline samples and known pause/start/device-gap intervals, plus listening to
the WAV. Equal WAV duration alone cannot establish zero missing audio because
the recorder preserves timeline gaps with zeros.

## Current measurements

| Check | Result |
| --- | --- |
| Whitespace/diff check | Passed before delivery |
| Typecheck, unit tests, build, native startup | Not run; user commands above |
| 60-minute dual-source p95 and strict maximum | Not measured |
| Hindi names / code-switching accuracy | Not measured after this change |
| Capture coverage / first-launch audio | Requires native manual verification |

The change is implemented for review and local testing. It is not evidence that
this four-core CPU can meet a strict three-second maximum under every workload.

## Follow-up: missing controls and refinement

Read-only inspection found saved `twoStage: false` with `small` and `hinglish`.
The latest completed meetings had no refinement rows; notes were pending with
an Ollama-unavailable message. These recordings were using single-model mode,
not the new two-model live path. No existing meeting/profile data was modified.

Speech configuration now uses one shared form at the top of Settings and Tools.
The separate legacy speech-model selector was removed from Meeting notes, and
legacy notes preferences cannot override the resolved speech model at startup.
Choose Hinglish, enable Use base live and small after Stop, Save speech
configuration, then Quit from the tray and relaunch for future recordings.

For a completed meeting without refinement or generated notes, Library now offers
Refine saved audio with small. It captures the currently active speech language
and hotwords for that job. Existing generated notes are not silently invalidated.
Pending jobs have a Start queued refinement control; failed jobs retain Retry.
Small transcription runs before provider availability checks and does not need
Ollama. Ollama is required only for local note generation.

Regression coverage was added for manual registration, refinement without an
available LLM, retaining captured settings on retry, model precedence, and
coalescing adjacent audio without losing samples. Tests/builds remain user-run.
