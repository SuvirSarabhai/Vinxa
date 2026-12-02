# Live previews during a final-transcription backlog

The user confirmed the warning was “Overlapping speech is queued on disk…”.
That warning is raised when final inference work spills from the in-memory
queue to bounded disk storage. It is not an overlapping-audio-frame error and
does not itself prove multiple people were speaking simultaneously. One source
can also produce final jobs faster than the shared worker finishes them.

## Confirmed scheduling behavior

Before this change, `FairQueue.put` accepted a new preview by returning true
without retaining it whenever that source had deferred finals, or all memory
slots held finals. Older final work remained FIFO, but new live captions could
be starved for the entire backlog. Earlier encoder and incremental-publication
changes did not remove this queue behavior.

## Implemented change

- Each source gets one additional replaceable preview slot when finals saturate
  the queue. It does not replace or discard final jobs.
- The shared worker alternates a source's expedited previews and historical
  work. Source selection remains round-robin, so neither source nor historical
  final work is intentionally starved. This is job fairness, not a time bound.
- For an active utterance, the expedited preview reads the newest bounded audio
  window. A queued preview is refreshed to the bounded final tail when its turn
  ends. Original final snapshots retain their full coverage.
- Expedited results remain provisional. They do not update LocalAgreement,
  advance the source final cursor, trim its audio ring or promote themselves to
  finals. Those constraints prevent newer text from making older finals appear
  obsolete. Finalization later replaces provisional rows through existing IDs.
- Once history catches up, newly scheduled work returns to normal agreement and
  commitment. Selecting a final removes its stale queued preview. Source clear
  and shutdown remove queued previews too.
- The warning now accurately describes final backlog and shared processing
  time. Diagnostics add `backlogPreviewsProcessed` per source.

No model, language, hotwords, capture source or frontend layout was changed.
Disk quotas and the existing bounded audio ring remain in force. This does not
guarantee transcript completeness under unlimited overload or survive abrupt
shutdown as a durable transcription recovery system; original meeting audio is
saved separately by the existing capture path.

## Verification and remaining limits

Regression tests cover newest-preview coalescing, disk-backed final FIFO,
alternating source service, historical progress under continuous new previews,
stale preview removal, return to normal commitment and source clearing. A gated
worker test checks that fresh provisional words appear while old finals remain
pending, without advancing their final cursor or trimming their audio, and that
older final IDs/text are still emitted before finalizing the newer turn.

The agent reviewed source and ran `git diff --check`; tests and builds were left
for the user. The newly found benchmark directory had no published diagnostics
at inspection time. No current-run latency result is claimed.

This addresses preview starvation, not the model's processing capacity. A slow
native pass cannot be preempted, and alternating work still consumes CPU. Small
on two sources may still exceed the three-second maximum. Expedited previews
also use time that could otherwise drain historical work, so final catch-up may
take longer. A faster live model or faster inference hardware remains a separate
option if measured provisional delay still fails the target.

## User-run checks

Quit Vinxa from the tray and run these separately, stopping on failure:

```powershell
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm test
```

Then start the current saved small/Hinglish setup with fresh diagnostics:

```powershell
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-benchmark-' + [guid]::NewGuid())
pnpm dev
```

Use normal-paced continuous speech and several short turns, first system-only,
then both sources. Check first visible words separately from final corrections.
If the final-backlog warning appears, check whether new provisional captions
continue. Exercise pause/resume and Stop; check older sentences remain in the
saved final transcript and newer provisional rows are replaced correctly.
After Stop and Quit, run:

```powershell
node scripts/report-transcript-latency.cjs "$env:VINXA_DIAGNOSTICS_DIR"
```

`backlogPreviewsProcessed > 0` shows the new scheduling path ran; it does not
prove a latency target. Check queue/inference timings and screen appearance.
