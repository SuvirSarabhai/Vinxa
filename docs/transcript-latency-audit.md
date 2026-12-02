# Transcript latency audit — 2 December 2026

Target agreed with the user: provisional words visible within three seconds of
being spoken; final corrections may arrive later. This is a maximum, not an
average or p95 target. **Not yet demonstrated on the target laptop.** Tests,
builds, downloads and live inference are left for the user to run.

Latest follow-up: [live encoder latency investigation](live-encoder-latency-fix.md)
documents the newly readable worker trace, short-context implementation and
saved-settings validation steps. Earlier observations below are historical.

## Follow-up: base loses Hindi accuracy and delay grows

The user subsequently reported that base was initially faster but later lagged,
with poorer Hindi/name recognition than small. The run used both audio sources
on charger power; example names were Navya, Devansh and Aniket. The current
saved settings were verified as base + Hinglish. No diagnostic directories
matching `vinxa-latency-*` were found in the standard temporary location.

A warning calculation bug was found: audio accumulated during inference was
converted to an age and inference duration was added again. That can count the
same elapsed time twice. The warning now uses the last captured sample's mapped
clock timestamp, or explicitly labels job turnaround when capture timing is
unavailable. It no longer declares a measured word-to-screen deadline failure
or repeatedly recommends base when base is already in use. This fixes the
estimate; it does not establish that perceived delay is solved.

Optional `VINXA_SPEECH_HOTWORDS` now supplies at most 200 characters of vocabulary
to [faster-whisper's documented hotwords option](https://github.com/SYSTRAN/faster-whisper/blob/master/faster_whisper/transcribe.py).
It is a decoder hint, not a transcript replacement or a guarantee of names,
script, or general Hindi accuracy. Names are not hardcoded or included in numeric
diagnostics. Hints are omitted for quiet windows and synthetic warmup; prompt
overhead is bounded. Ordinary speech can still be incorrectly biased by hints,
so compare hinted names and unrelated phrases. This does not accelerate small.
The file-based WAV API is unchanged; hints apply to live word inference.

The report now includes sidecar queue wait, inference wall time, window duration,
spilled final counts and filtered segment counts, separately for mic/system.
These help distinguish CPU overload from buffering or filtered hypotheses.
No inference, tests or builds were executed for this follow-up.

After the validation commands below, Quit Vinxa and start this temporary
configuration from the project directory (settings saved in Tools are unchanged):

```powershell
$env:VINXA_SPEECH_MODEL = 'small'
$env:VINXA_SPEECH_LANGUAGE = 'hinglish'
$env:VINXA_SPEECH_HOTWORDS = 'Navya, Devansh, Aniket'
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-latency-' + [guid]::NewGuid())
pnpm dev
```

Record two minutes microphone-only and two minutes with both sources actively
speaking, including overlap. Use headphones to limit duplicate speaker playback
in the microphone. Repeat the same names in complete sentences, with unrelated
Hindi/English sentences as well. Note the recording order. Stop and Quit, then
run the report command below and share its numeric output. For clean per-run
comparison, restart with a new diagnostic directory for each source configuration.

After testing, remove temporary overrides or close that PowerShell window:

```powershell
Remove-Item Env:VINXA_SPEECH_MODEL, Env:VINXA_SPEECH_LANGUAGE, Env:VINXA_SPEECH_HOTWORDS, Env:VINXA_DIAGNOSTICS_DIR -ErrorAction SilentlyContinue
```

The original initial-audit findings follow. Their base recommendation was a
candidate experiment; the user's later result rules it out as an established
solution for their quality/latency requirement.

## Findings and changes

Later follow-up: the user confirmed matching active CPU threads/beam/interval/
window values (4/1/1s/6s), but reported roughly 15 seconds of delay with saved
small + Hinglish settings. The profile also contains hotwords. A different
speed mode selected by the origin of those settings has not been established.

An additional redundant inference path was found and addressed: if speech ends
while a preview is in flight, a queued final can repeat audio already decoded
by that preview. On completion, the worker can now finalize that result directly
only when source/utterance/epoch match, the queued final is wholly covered by
identical PCM, words stay inside its boundary, and the result is nonempty.
New speech, other turns, gaps, empty results and changed PCM still require their
own pass. Original inference timestamps and final identity are preserved. This
reduces eligible duplicate passes; it does not establish a three-second bound
or prove the cause of the launch-dependent observation. Regression tests were
written but not run by the agent. The report includes `finalsReusingPreview`
when sidecar diagnostics are available; missing worker counts now show null.

| Location | Finding | Change / remaining limitation |
| --- | --- | --- |
| `sidecar/streaming.py` capture cadence | Previous inference duration multiplied by active sources could increase the scheduling interval to three seconds, before the next inference starts. | Removed that adaptive wait. Default sustained cadence remains one second, first preview at 0.6 seconds of available context; the single worker and bounded coalescing queue limit concurrency. Environment overrides still apply. |
| `sidecar/streaming.py` preview admission | Any queued/running final globally suppressed previews, including the other audio source. | Other-source live previews enter the fair queue. Same-source FIFO and disk backlog order remain intact. No finalized audio is discarded to make latency look better. |
| `sidecar/scheduling.py` | The first queued preview could be retained alongside a newer final of the same utterance, causing two encoder passes. | The final replaces the queued preview; its text is displayed directly when ready. An inference already running cannot be preempted. |
| `sidecar/streaming.py` dequeue | A live snapshot could be stale when the shared worker became available. | Refresh an active utterance's pending preview from retained audio immediately before inference, trim only committed context, preserve its original queue age and timestamp provenance. Never refresh a final, another utterance, a different epoch, or a snapshot containing an otherwise-evicted prefix. |
| `src/main/speech-backend.ts` | Every packet waited for WAV persistence before being sent to recognition. | Start the write and speech delivery together; acknowledgement still waits for the write and disk failures still propagate. Sustained disk stalls can therefore still exert backpressure. |
| Diagnostics | Warning began above five seconds; receipt logs did not split inference from transport. | Warning threshold now three seconds. Added numeric timing breakdown and a read-only report script. These are diagnostic proxies, not proof of word-to-screen latency. |

Regression cases cover the removed cadence wait, cross-source previews, final
replacement, snapshot refresh/identity/epoch/eviction protection, and a delayed
or failed disk write while speech receives the packet. No tests were executed by
the agent. No frontend styling, model weights or user settings were changed.

## What still prevents a strict guarantee

- Inspected profile: `small` + `auto`. The standard cache contains `base.en` and
  `small`, not multilingual `base`. The live engine uses CPU INT8 with one shared
  worker (four native threads by default). Reducing scheduler delay cannot force
  a slow native inference call to finish in time.
- During sustained overload, preserved finals spill to disk. This protects
  bounded amounts of audio for finalization; it is not a three-second live mode.
  New work cannot bypass older same-source finals safely with the current
  monotonic finalization contract. Per-source queues and round-robin fairness
  help bursts, not a model permanently slower than its incoming workload.
- Live hypotheses are re-decoded with word alignment. Final windows can span
  the retained uncommitted buffer. Such calls can occupy the worker for multiple
  seconds. Whisper decoding/recognition can also fail to produce a word on the
  first short window; scheduling alone does not ensure recognition coverage.
- Capture emits 100 ms packets. The sidecar holds one trailing packet so Stop
  can remove padding correctly. VAD also needs speech evidence. These small
  delays consume part of the three-second budget but do not explain 30 seconds.
- Final SQLite writes and whole-session IPC snapshots still run through the
  Electron main process; renderer reconciliation grows with transcript length.
  Existing transcript memoization avoids meter-only row rebuilds. Measure long
  meetings before deciding whether incremental IPC/virtualization is needed.
- Battery throttling, competing CPU work and operating-system stalls are not
  bounded by application code. No model/hardware combination is certified here.

For comparison, the [upstream faster-whisper benchmark](https://github.com/SYSTRAN/faster-whisper#benchmark)
uses specified hardware/thread counts and measures file throughput. It is not a
live caption deadline guarantee. Multilingual `base` is the next model to test
for this CPU setup; its Hindi accuracy and actual latency still need evaluation.

## User-run validation

Quit Vinxa from its tray first. From `D:\Python Workspace\Vinxa`:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
```

Stop at the first failure and share its output. For the lighter multilingual
candidate, download once (this does not select it automatically):

```powershell
.\.venv\Scripts\python.exe -c "from faster_whisper.utils import download_model; from sidecar.engine import model_cache; print(download_model('base', cache_dir=str(model_cache())))"
```

Select **multilingual base** and **Hinglish (English + Hindi only)** in Tools,
save, then Quit and restart. Check for `VINXA_SPEECH_MODEL`,
`VINXA_SPEECH_LANGUAGE` or `VINXA_STREAM_INTERVAL_SECONDS` environment overrides
if behavior differs from the saved settings. Do not use `base.en` for Hindi.

For each measured run, launch with a new numeric diagnostic directory:

```powershell
$env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-latency-' + [guid]::NewGuid())
pnpm dev
```

Test mic only, system only, and both sources/crosstalk separately. Include
continuous speech, short alternating turns, Hindi/English switches, five
pause/resume cycles and at least a ten-minute run. Repeat on charger and battery
as separate results. Verify source labels, final text, saved audio and Stop.

After Stop, Quit from the tray so diagnostics flush, then:

```powershell
node scripts/report-transcript-latency.cjs "$env:VINXA_DIAGNOSTICS_DIR"
Remove-Item Env:VINXA_DIAGNOSTICS_DIR
```

The report prints counts, median, p95, maximum and the number above 3000 ms for
each source. Segment-end ages can hide older words in the same segment, and
updates can revise previously visible text. It explicitly reports the strict
target as NOT VERIFIED; missing words and screen paint are not measured.

For acceptance, record the screen and test audio together with consent. Compare
each spoken word's end with its first visible provisional/final appearance;
include words that never appear as failures rather than omitting them. A single
delay above three seconds fails that run, even if average/p95 is good. Passing
finite runs demonstrates those conditions, not an unconditional hard deadline.
If `base` still fails, a different measured inference backend/hardware or a
tradeoff in recognition accuracy is required; increasing buffers cannot solve it.
