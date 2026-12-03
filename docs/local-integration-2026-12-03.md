# Local integration after pull — 3 December 2026

Reviewed `suvir` at `1a2a927`, fast-forwarded from `9729851` by the user's pull.
There were no local modifications or merge conflicts at the start. The pull adds
meeting-process capture, independent microphone mute, and a global provider for
meeting insights. Existing Deepgram, refinement review, and numbered speakers
remain present. Node/Python dependency specifications and the lockfile have not
changed; no dependency installation or database migration command is needed.

## Local fixes

- The native build scripts assumed VS 2022 at a fixed path. This machine has
  C++ Build Tools under `Microsoft Visual Studio/18/BuildTools` and SDK
  `10.0.26100.0`. Both scripts now share discovery of Visual Studio's x64 tools
  through vswhere and an installed Windows SDK with process-loopback headers.
- The shared capture layer rejects muted microphone PCM, but Deepgram could
  deliver late microphone results after mute cleared the overlay. Online mode
  now rejects obsolete microphone epochs before saving/uploading frames and
  invalidates submitted, unfinalized words on a microphone epoch change. Remote
  audio remains connected. Normal Stop still drains cloud final results.
- Added mocked coverage for muted/stale PCM admission and late cloud captions.
  These tests have not been run during this integration.

## Existing profile and scope

The current saved speech mode is Offline, with multilingual base/Hinglish,
hotword Suvir, and automatic two-stage refinement disabled. The legacy notes
selection is Ollama `llama3:latest` with a 300-second timeout. No preferences,
keys, or recordings were changed. The database is already at schema version 9.

Settings → AI Provider configures summary, discussion notes, decisions and action
generation. Cloud providers require their own API key, sharing consent, a model,
Test Connection and Save Configuration. Existing legacy settings are read until
a global selection is saved. Ask Vinxa retains the separate legacy provider
configuration by design in the pulled implementation. Deepgram speech selection
and keys are independent of the meeting-insights provider.

Meeting-app audio capture needs the native helper built locally before its
discovery UI is available. The helper was absent at integration time. The
installed Windows build is new enough for process loopback. Process-tree capture
includes all tabs in the selected browser process tree; a dedicated browser
profile keeps ordinary browsing outside that tree but does not isolate its tabs.

## Commands for the user

Quit existing Vinxa instances from the tray, then run in the project directory:

```powershell
pnpm audio:build
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm dev
```

No installs, compilations, tests, model downloads, native audio capture, or cloud
inference requests were run during this integration. Whitespace and UTF-8 source
checks were performed. Hardware and real-provider acceptance remains required.

## Acceptance checks

1. In Setup, select meeting-app capture and confirm the selected process. Play
   meeting audio and unrelated audio from a different app; check the selected
   capture source and any fallback notice. Test Pause/Resume and target exit.
2. Mute the Vinxa microphone using the overlay, tray and Ctrl+Alt+M. Remote
   captions should continue; new microphone speech should not be saved or
   captioned. Verify reopening the microphone and the final sentence on Stop.
3. Repeat mute checks in Online/Deepgram and Offline modes. Switch modes with
   Save, tray Quit and restart. Preserve final captions already committed before
   mute; pending pre-mute microphone results must not reappear afterward.
4. In AI Provider, select an installed Ollama model or explicitly
   configure a cloud provider, Test Connection, then Save Configuration. Generate
   notes for a completed meeting and check every section and its citations.
5. Verify Library/export, manual refinement review, and numbered speaker labels
   still work. Confirm no claim of reliable remote voice separation solely from
   these integration checks; diarization quality requires real multi-person audio.
