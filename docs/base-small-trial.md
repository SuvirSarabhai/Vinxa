# Trial: multilingual base live, small after Stop

The app now has an automatic base-live → small-after-Stop → notes workflow,
described in [two-model-workflow.md](two-model-workflow.md). This page describes
the separate manual comparison harness. Its output never modifies the app.
Quit Vinxa before a manual trial to avoid competing inference. Small is a
candidate for better accuracy, not guaranteed ground truth.

## What was added

`python -m harness.refine_trial` reads a selected completed meeting through a
read-only SQLite connection. It copies the persisted final live transcript into
a fresh comparison folder, then processes each source separately with small,
CPU INT8, four threads, beam 1 by default, English/Hindi restriction and saved
hotwords. `sidecar/refinement.py` runs Vinxa's Silero endpoint gate on the original
audio, without concatenating speech regions or remapping silence-stripped times.
Each region is divided into six-second cores with up to 0.3 seconds of neighboring
context per side (maximum 6.6 seconds of input). The existing bounded live word
engine decodes each window, preserving absolute original-file offsets. Its
encoder minimum is recorded in the report. Exact digital silence skips inference.
VAD can miss quiet speech and noise can still produce text; review against audio.

Every emitted word must lie within its actual input window and recording. Invalid
timestamps are rejected and counted, not clamped into convincing-looking results.
Midpoint ownership assigns overlap words to one core. Overlap alignment may still
vary between decodes, so inspect boundary omissions/repeats in real recordings.
Confidence-filtered segments, unrecognized speech windows, unexpected scripts
and repeated words are reported for review. Flags do not prove a hallucination;
they do not silently rewrite text. `needs_review` must not be treated as verified
accuracy. No automatic accuracy score is computed without a spoken reference.

The command uses only cached models and never downloads one. The local base and
small cache references and model/config/tokenizer file presence were inspected;
actual loading/inference has not been verified by the agent.

The original WAV API remains available; the trial now uses bounded word inference.
Regression tests use fake engines and cover absolute offsets across long silence,
overlap ownership, invalid timestamps, script/repetition flags, offline settings,
source separation, silent input, profile preservation, output collisions,
failed-trial reporting and shared-model beam comparison. No tests, model inference
or builds were run by the agent.

## Run the trial

1. Quit Vinxa and run:

   ```powershell
   .\.venv\Scripts\python.exe -m pytest sidecar harness -q
   ```

2. Open Vinxa. In Tools select **base** (multilingual, not base.en), **Hinglish**,
   and the same hotwords used in your small runs. Save and fully Quit. Note your
   old selection so you can restore it after the trial. This manual selection is
   the only intended app-settings change; the trial command never selects models
   in the app.

3. Clear model/language/hotword overrides in this PowerShell process and launch:

   ```powershell
   Remove-Item Env:VINXA_SPEECH_MODEL, Env:VINXA_SPEECH_LANGUAGE, Env:VINXA_SPEECH_HOTWORDS -ErrorAction SilentlyContinue
   $env:VINXA_DIAGNOSTICS_DIR = Join-Path $env:TEMP ('vinxa-base-trial-' + [guid]::NewGuid())
   pnpm dev
   ```

4. Confirm Active speech settings actually shows base + hinglish. Record a
   two-minute scripted meeting with names, Hindi/English switches, dates, numbers
   and negations. Include the audio sources/crosstalk you normally use. Measure
   when words first appear; export the live transcript if useful. Stop, let
   saving finish, and Quit from the tray. Avoid simultaneous Ollama generation
   or another recording during the refinement benchmark.

5. Run small on that same saved recording:

   ```powershell
   .\.venv\Scripts\python.exe -m harness.refine_trial --meeting latest
   ```

   `latest` selects the most recently started meeting and refuses it if it is not
   completed; it does not silently fall back to an older completed meeting. The
   command prints its meeting ID/title and output directory. Use `--meeting ID`
   for subsequent comparisons of that exact meeting. An optional `--profile PATH`
   selects a non-default profile; default is `%APPDATA%\vinxa-desktop`.

## Inspect results

The newly created `%TEMP%\vinxa-base-small-trial-...` folder contains:

- `saved-live-transcript.txt`: persisted final transcript from the live run.
- `small-refined-transcript.txt`: small's separate source-labelled output.
- `report.json`: per-source inference time/RTF, load time and total refinement
  wall time. It also contains original signal RMS/peak/clipping/quiet-frame
  measurements, VAD speech duration, window timings and review warnings.
  VAD preparation and one model load/warmup are reported separately from timed
  beam runs. Total time includes those stages and both sequential sources.
  These are offline processing metrics, not live latency or word accuracy.

To compare beams 1 and 5 on identical prepared windows using one warmed model:

```powershell
.\.venv\Scripts\python.exe -m harness.refine_trial --meeting 2e14252e-10dc-4762-99dc-063ed20e2284 --compare-beams
```

This ID selects the recording from the first submitted trial, instead of whatever
meeting happens to be latest. The comparison writes `small-beam-1-transcript.txt`,
`small-beam-5-transcript.txt`, `saved-live-transcript.txt` and `report.json` in a new
folder. The report's `runs` array contains each beam's per-source metrics and
processing wall time. It records fixed order `[1,5]`; thermal/load/order effects
can bias a single comparison. Repeat before drawing fine timing conclusions.
No download, model switch, saved-transcript replacement or notes generation occurs.

Compare both transcripts with what was actually spoken. Count omitted/incorrect
names, numbers, deadlines and negations; check hallucinations and duplicate echo
across sources. Source labels are mic/system, not speaker diarization. Differences
between transcripts are not automatically corrections. Same speaker/script can
be written in Latin or Devanagari; decide your preferred convention separately.

For live performance after quitting:

```powershell
node scripts/report-transcript-latency.cjs "$env:VINXA_DIAGNOSTICS_DIR"
```

The saved meeting does not persist its model identity, so verify base in Active
speech settings before recording. The trial report explicitly does not certify
the baseline model. Live diagnostics are segment estimates; timed screen/audio
inspection is still needed for the strict three-second word-appearance target.

Keep the two-stage design only if base sustains acceptable provisional latency,
small improves reference-based accuracy, and the measured post-Stop processing
time is acceptable. Repeat with a longer recording to check scaling. `--beam 1`
and `--beam 5` are available individually; each run creates fresh output. The new
bounded decoder and speech gate differ from the earlier full-file trial, so do
not attribute any before/after improvement solely to beam size.

## Integration boundary

The manual trial does not overwrite the app transcript, regenerate notes, change
audio or update the database. The app's automatic workflow is implemented
separately in `src/main/refinement.ts`, `src/main/refinement-worker.ts` and
`sidecar/refine_recording.py`. It gates notes on refinement, retains the original
live transcript, supports cancel/retry and yields to new recordings. The trial
remains useful for inspecting model quality without replacing saved content.
