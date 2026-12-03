# Transcription settings, fallback and processing progress

The sidebar now has Transcription and AI Provider pages. General Settings keeps
microphone controls, shortcuts, overlay preferences and privacy status. The
existing theme is retained.

## Configure

- Transcription: choose Online/Deepgram or Offline. Online exposes the encrypted
  API-key form and a button opening the official Deepgram console. Offline exposes
  the existing model, VAD and two-stage choices. Language and hotwords are shared.
- Save the mode and speech configuration, then Quit from the tray and reopen.
- AI Provider: select, test and save a provider/model independently of speech.
  Ollama must be running for local notes. Cloud notes require their own key and
  transcript-sharing consent. Notes language and limits are below this selector.

## Automatic fallback

If Deepgram cannot connect, disconnects, or fails to upload during a session,
Vinxa attempts cached multilingual Base on this laptop. It shows a warning,
warm-up indicator and the actual local provider. It keeps the same capture and
local audio files. It ignores late results from the replaced cloud connection.

Base must already be installed with the Python runtime available. Recording does
not download a model. A missing model or failed warm-up produces an error rather
than an indefinite loading state. Stop cleans up and enables another attempt.

Warm-up can leave gaps in live captions. Only the newest two seconds per source
are buffered for live inference; the full captured interval remains in the saved
audio. If Small is already installed, fallback queues its refinement after Stop,
before notes. Refinement warnings still require review. No automatic return to
Deepgram happens during the same session. Remote speaker identities are not
inferred by Base; existing cloud labels are retained for earlier passages.

## Progress

Initial workspace and module loads use one full-screen overlay with a rotating
ring. It stays until that module's initial requests finish and releases on errors.
Initial Library/meeting loads, Transcription, AI Provider and Tools use this
overlay. Section actions keep smaller ring indicators beside the affected work.
Background notes/refinement progress does not block the screen or repeatedly
trigger Library refresh spinners; its ring stays beside the processing progress.

Library meeting details display processing progress above the Summary/Notes tabs.
Refinement counts completed windows; notes count validated transcript chunks and
consolidation work. Counts refer to the current stage, not a predicted overall
completion percentage. Calls with unknown remaining work use an indeterminate
bar. Only durable completion of the requested notes sections shows 100%.
Failures and pauses stop the spinner. Progress survives app restart and is removed
with the meeting. Interrupted work is marked queued on restart.

## Checks to run locally

No dependency was added. Quit the running app, then run:

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm smoke:ui
pnpm smoke:phase3
pnpm smoke:phase4
pnpm dev
```

Manual acceptance:

1. Configure both sidebar pages; save, tray Quit and restart. Check the selected
   mode, language, model and provider are retained. Confirm cloud disclosure.
2. With Base installed, begin Online recording with no network, then repeat with
   a network disconnect during recording. Expect a warning, local warm-up,
   continued saved audio, and Base captions once ready. Reconnecting must not
   create a second cloud stream during that session.
3. Repeat Pause/Resume, microphone mute/unmute, and Stop during warm-up. Confirm
   no late capture starts after Stop, remote audio continues when mic is muted,
   and Library audio/transcript can be exported. Inspect warm-up gaps against WAVs.
4. With Small installed, inspect queued refinement after Stop and its review UI.
   Generate notes and watch the stage counts in both Summary and Notes.
5. Stop the notes provider or use an invalid configuration. Check the visible
   failure, stopped animation, retained transcript/export, and retry after fixing
   the configuration. Delete a test meeting and confirm it disappears.

Hardware, real network failure, recognition quality and model throughput require
these manual checks. Unit tests use mocks for cloud/model inference.
