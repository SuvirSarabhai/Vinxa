# Recurring backlog — 2 December 2026

The user reported another slowdown after the shorter encoder context improved
initial responsiveness. The screenshot reports a processing window about 24.1
seconds old, not a measured word-to-screen latency.

The latest diagnostics directory contained only a truncated temporary worker
report. Read-only inspection of complete individual rows found early system
inferences of 2.23 and 1.96 seconds, with 600-frame encoder inputs. This shows
the shorter context was active in those rows. The incomplete trace does not
establish the cause or duration of the later backlog, or a successful deadline.
The original file was not repaired, overwritten or treated as a complete report.

## Specific code correction

Live window start previously followed only committed text. If a full window
produced no usable uncommitted words, that cursor could remain stationary:
subsequent passes decoded the same prefix while newer audio waited outside the
window. `Utterance.preview_scanned_through` now advances live scanning after such
a completed full window, retaining the configured overlap. Short first passes
continue waiting for more context. Epochs, sources and utterance identities
remain separate. The change does not mark words final or alter recorded audio.

Final snapshot construction still uses the text commitment cursor, so it can
retry earlier unrecognized audio while that audio remains in the bounded ring
and has not been superseded by later text commitments. This is not durable
offline retranscription and does not guarantee recovery of unrecognized words.
Original audio is saved separately by the existing desktop capture path.

Tests added in `sidecar/test_streaming.py` exercise the worker with an empty
result followed by new words, original final-snapshot coverage, and exclusions
for short windows, final jobs, nonempty hypotheses, old epochs and other turns.
The agent performed source review and `git diff --check`, not test/model runs.

## Remaining architectural constraint

One shared CPU worker handles both sources and their finalization jobs. An
individual inference taking around two seconds leaves little headroom for a
three-second maximum under overlapping speech. FIFO final backlog can also hold
up live previews. This correction addresses one stall path; it does not prove
that path caused this particular screenshot or eliminate throughput overload.

Recommended product priority: reliable original capture, accurate final
transcripts and evidence-backed decisions/actions, followed by responsive
provisional captions and robust lifecycle/recovery. A faster multilingual live
model plus small-model refinement after Stop is a separate proposed design.
It has not been selected, implemented or benchmarked in this change. The user's
small/Hinglish/hotword settings remain unchanged.

## User-run checks

```powershell
.\.venv\Scripts\python.exe -m pytest sidecar/test_streaming.py sidecar/test_phase2_lifecycle.py sidecar/test_final_spool.py -q
pnpm dev
```

Run the tests first and stop on failure. Quit any existing Vinxa process from
its tray before restarting. Recheck short turns, continuous speech, silence then
new speech, crosstalk, pause/resume and Stop. Real device performance and text
accuracy remain unverified by the agent.
