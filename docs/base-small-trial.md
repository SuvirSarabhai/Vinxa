# Trial: multilingual base live, small after Stop

The proposed flow is base for provisional/live transcription, then small
retranscribes saved audio after recording, and notes are eventually generated
from the refined transcript. Do not run both speech models concurrently for
this CPU trial. This is a manual two-stage experiment, not an integrated app
feature. Small is a candidate for better accuracy, not guaranteed ground truth.

## What was added

`python -m harness.refine_trial` reads a selected completed meeting through a
read-only SQLite connection. It copies the persisted final live transcript into
a fresh comparison folder, then processes each saved WAV separately with small,
CPU INT8, four threads, beam 5, English/Hindi restriction, saved hotwords and VAD.
The file transcription path keeps full encoder context; it does not use the
shortened live-encoder policy. Exact digitally silent/empty sources are marked
without inference. Native VAD handles other silence; noise may still produce
errors, so manually review the results.

The command uses only cached models and never downloads one. The local base and
small cache references and model/config/tokenizer file presence were inspected;
actual loading/inference has not been verified by the agent.

The new optional WAV flags in `SpeechEngine.transcribe` default off, preserving
existing callers. Regression tests use fake engines and cover offline settings,
source separation, silent input, profile preservation, output collisions and
failed-trial reporting. No tests, model inference or builds were run by the agent.

## Run the trial

1. Quit Vinxa and run:

   ```powershell
   .\.venv\Scripts\python.exe -m pytest harness/test_refine_trial.py sidecar/test_engine.py -q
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
  wall time. Total time includes model loading and processing both sources
  sequentially. Do not add repeated model-load fields as if each source loaded
  a separate model. These are offline processing metrics, not live latency.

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
is available for a separate speed/accuracy comparison on the same meeting; each
run creates fresh output.

## Integration boundary

The trial does not overwrite the app transcript, regenerate notes, change audio
or update the database. The app's current automatic notes still use its live
transcript. If this trial succeeds, a later integration must gate notes on
refinement, preserve edits/source IDs/timing, expose refinement status, support
cancel/retry, and yield CPU priority to any new recording. None of that handoff
is claimed complete by this experiment.
