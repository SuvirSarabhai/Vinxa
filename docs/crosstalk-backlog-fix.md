# Crosstalk finalization backlog

Update, 2 December: the [latency audit](transcript-latency-audit.md) supersedes
the global preview-deferral policy below. Other-source finals no longer block
preview admission; bounded same-source backlog ordering is still preserved.

1 December 2026. Code changes and regression tests written; the agent has not
run tests, build, inference or real-call acceptance, as requested by the user.

## Cause found in code

The in-memory queue admitted two jobs per source. Short alternating speech turns
can fill it with finals while the shared CPU worker is busy. The next final was
rejected; the same error was also emitted when only a replaceable preview was
refused. Increasing that queue alone would increase latency and memory pressure.

## Changes

- Final overflow uses a bounded private disk spool. It retains FIFO order per
  source, round-robin selection between sources and utterance objects by
  reference, so chunk IDs advanced by an in-flight pass are not reset.
- Large snapshot writes and reads run off the asyncio event loop. The original
  arrays are released after write completion and restored only for decoding.
  Admission is capped at 256 spill snapshots and 512 MiB per pipeline. Disk or
  quota failures are explicit; this is not an unlimited transcription promise.
- The desktop sets the spool root to its managed meetings directory. Spill
  snapshots are raw private float audio, not logs, and are removed as they drain
  and on normal close. Abandoned files after a crash remain inside the meeting's
  managed directory, covered by meeting deletion and optional EFS inheritance.
  The spool is not a restart-replay feature; source WAVs remain the original
  recording, and interruption warnings still apply.
- Replaceable previews are deferred while finals are pending or being decoded.
  This no longer produces an audio-loss error. A backlog notice makes the delay
  visible instead of claiming that the text is current.
- Nearby finished utterances from ONE source are batched into at most the
  configured inference window and eight turns. Mic and system audio are never
  mixed. Decoded words are assigned back by timestamp overlap to their original
  utterances; final IDs, source labels and finalization timing remain distinct.
- Live windows begin at the oldest retained uncommitted words. Final snapshots
  include the full retained uncommitted utterance, up to the existing ring bound,
  rather than throwing away its prefix at the six-second rolling edge. True
  ring eviction and unavailable final storage still report missing coverage.

Existing bounded final-drain deadlines remain. A model that is persistently
slower than incoming speech can still accumulate delay, hit storage limits or
fail to finish within that deadline. This change handles bursts and reduces
repeated encoder work; it does not establish real-time small-model performance
on battery. Stop errors must not be described as a complete transcript; preserve
and review the saved audio and warnings.

## User-run checks

Quit the running app from the tray first:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm smoke:ui
pnpm dev
```

On charger power, record mic + system audio using headphones and two speakers.
Use Hinglish mode with a downloaded multilingual model. Alternate short turns,
then overlap for 30–60 seconds, then stop speaking so pending finals can drain.
Check that burst overlap does not trigger the former two-job queue-limit error,
final text catches up in source order, labels/timestamps stay correct, and Stop
preserves text/audio. Test pause/resume during a burst and deletion afterward.

If backlog keeps growing, use multilingual base + Hinglish instead of small and
repeat on the target laptop. A low-latency claim needs a timed real call. Repeat
on battery separately; charger/battery tests are different workload conditions.

New tests cover FIFO disk overflow, source fairness, PCM round-trip, metadata
identity, explicit quota failure, cleanup/cancellation, same-source batching,
source separation and old-prefix retention. They are written but unexecuted.
