# Recognized words before inference completion

The user reported that a sentence ending around ten seconds first appeared at
around thirty seconds, rather than merely becoming final later. This fails the
three-second live target. The current screenshot and available incomplete older
diagnostics do not establish the contribution of queue wait versus native decode
time for this particular run. The extra line at 00:29 is not proof of a
hallucination without checking whether it was spoken.

## Identified publication delay

`SpeechEngine.transcribe_samples` previously collected every yielded segment
before returning any words. The installed faster-whisper generator can yield
recognized segments and then continue decoding the tail of the same snapshot.
The application therefore withheld already-recognized text until that iteration
finished. This is a concrete delay mechanism, not a measured attribution of the
entire reported twenty-second delay.

## Implementation

- `sidecar/engine.py` supports an optional progress callback after each accepted
  segment. It supplies immutable cumulative word snapshots after existing quality
  and timestamp checks, with timing up to that yield. The callback does not
  trigger more inference. The completed result remains authoritative.
- `sidecar/streaming.py` transfers progress from the worker thread to a one-slot
  asyncio mailbox. New progress replaces waiting older progress. Only the event
  loop touches transcript state. Progress creates provisional rows without
  advancing agreement or final commitment. Completed results use existing final
  handling and IDs. Batched turns share the same timestamp-to-turn mapping for
  provisional and final words. Closed/paused/invalidated sessions reject updates.
- Engine and worker regression tests check publication before a deliberately
  blocked inference finishes, unchanged filtering, immutable snapshots,
  single/batched final identities and suppression after invalidation.

Small, Hinglish, hotwords and the frontend are unchanged. This does not reduce
time before the first native segment is decoded, remove FIFO backlog, speed up
the CPU, or establish the strict latency target. It exposes text sooner when the
native generator has already produced it. Native speech-quality evaluation and
actual screen-latency measurement remain necessary.

No tests, builds or native inference were run by the agent. Source inspection
and `git diff --check` were performed.

## User-run validation

Quit Vinxa from the tray, then run from the project folder:

```powershell
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-benchmark-' + [guid]::NewGuid())
pnpm dev
```

Stop on a test failure. Test the same short recording: note the first visible
appearance of each sentence separately from finalization and Stop completion.
Check the transcript for duplicate rows, repeat with both sources, and exercise
pause/resume. Confirm whether the extra 00:29 phrase exists in the input audio.
After Stop and Quit:

```powershell
node scripts/report-transcript-latency.cjs "$env:VINXA_DIAGNOSTICS_DIR"
```

Progress now contributes provisional receipt measurements. Those are still
model-aligned segment estimates, not individual word-to-screen deadlines. A
complete fresh report is needed to attribute any remaining delay. Do not label
the reported twenty-second delay fixed based only on source changes.
