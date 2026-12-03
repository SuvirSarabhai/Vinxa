# Consent, Home layout and live settings — 2026-12-03

## Scope and preservation

Checkout: `D:/vinxa/Vinxa`, branch `navya`. The Phase 0 audit was reported in chat before application edits. Existing changes were saved for comparison at `D:/vinxa/consent-home-settings-preexisting.patch`; the existing untracked audio-supervisor script was retained. No reset, checkout, stash, clean, branch switch, commit or push was performed. No dependency was added. Existing model choices, recognition policy, speaker algorithms and audio frame processing were preserved.

## Part 1: consent

The existing `SessionController` awaiting-consent state is the gate. A trusted consent-window IPC acknowledgement mints a random single-use token bound to a pending session ID and the validated recording configuration. Confirmation consumes it before asynchronous work, recording files or capture. Missing, revoked, reused and configuration-mismatched tokens fail. A new session gets a new ID and acknowledgement. Active sessions survive renderer reload without another modal.

Start paths: Home and overlay commands, recording global shortcut, tray Start, meeting-detection notification clicks, and the opt-in `VINXA_CAPTURE_TEST` diagnostic. Detection only offers recording; it never starts capture automatically. All use the same gate. Starting from a hidden/minimized main window opens/restores it and raises the native child modal. The diagnostic also uses this modal before creating test WAVs; its separate native status/Stop dialog remains.

The modal uses the requested verbatim title, paragraph, checkbox and button labels, a current non-secret audio/provider description when available, dialog semantics, trapped Tab focus and initial focus on Cancel. Cancel/close/Esc/backdrop cancel. Its scrollable content and separate action footer keep Cancel accessible. The checkbox starts unchecked. Existing recording indicators, meeting-app isolation warnings and independent Vinxa microphone disclosure remain. A confirmation is the user's acknowledgement, not evidence of another participant's consent.

New acknowledgements and tokens are not persisted. Production no longer appends consent receipts to the legacy global JSONL file. Existing legacy receipts remain subject to existing meeting deletion. The optional meeting-row timestamp was not added. Existing app-start model prewarming is separate from recording: it receives no meeting audio. Opening/cancelling the modal does not start a recording session, spool or capture.

## Part 2: Home

Measured before editing: at 1366×768 and 1280×720, Home's document was 1059 px tall. The sidebar card stack was approximately 841 px: session controls about 327 px, microphone about 165 px, system card about 97–113 px, plus shortcuts and repeated gaps. Transcript had a 580 px minimum; workspace/heading padding added height. At the smallest effective sizes the document reached 1071 px.

Home now has a viewport root, a flexible grid with shrinking children, and a compact four-column arrangement at short heights. All static sections remain. The static empty transcript also fits, while growing transcript entries retain their own scrolling. No new `overflow:hidden` concealment or smaller body font was introduced. Other routes retain document/content scrolling.

Supported minimum client area verified: 853×480 CSS pixels. Main BrowserWindow minimum: **871×553** DIPs on this host, calculated from the actual **18×73** native border/menu allowance after the window is shown. Resize events recalculate this allowance for Windows scaling, preserving at least 853×480 of client area. Electron uses DIPs; actual Windows display scaling was not changed.

Electron screenshots/assertions cover 1366×768, 1280×720, 1920×1080, maximized (1920×965 on this host), and effective scaled sizes 1092×614, 1024×576, 910×512 and 853×480. Both document dimensions are bounded; static cards and empty-transcript contents also fit. Real saved content verifies continued scrolling in Library, Transcript, Notes, Decisions, Actions and Settings.

## Part 3: coordinator and classification

`SettingsManager` in main coordinates validated, serialized revisions over the existing settings/phase2/phase5 IPC and existing change events. Existing SQLite, encrypted-key and JSON stores remain persistence adapters, rather than introducing a second settings database. Renderer state is a read-only projection plus unsaved form drafts. Service-affecting changes validate → prepare alongside the current service → commit → release → persist → acknowledge. Preparation failure cleans up the candidate, retains the old configuration and persists nothing. Commit/persistence failures invoke rollback and discard. Changed components only are rebuilt.

Speech changes wait until the current recording (including pause/finalization) or open consent request ends. Only the latest queued value for a setting applies. Pending values are intentionally not persisted before they successfully apply. While idle, the replacement speech service is prepared without restarting the app, using existing model/language/hotword/VAD values. Its authenticated sidecar revision/fingerprint acknowledgement must match before swapping. Reconfigure defaults to a 5 s timeout and accepts a configured timeout. Repeated revisions are idempotent; stale revisions/acks do not apply. Existing streaming/recognition and diarization algorithms are unchanged.

AI selections reuse the existing expiring Test Connection validation, including key/model validation, secure key entry and `safeStorage`. Cloud catalog/test operations require explicit cloud confirmation and pass the network guard/counter. Deepgram switching checks an explicitly approved connection without sending meeting audio. Provider/model/key changes affect new insight jobs; an existing job keeps its provider, credential and endpoint-restricted authorization until completion. An older authentication failure cannot invalidate a newly changed credential. There is no provider fallback or automatic regeneration of saved meetings.

| Setting / existing control | Validator | Owner(s) | Final apply mode and boundary |
| --- | --- | --- | --- |
| Appearance: light/dark/system | Shared appearance enum | Main preferences; all renderer windows | Immediate; persists after application |
| Overlay opacity | Number 0.5–1 | Overlay window | Immediate |
| Start/pause/stop shortcuts | Existing accelerator/uniqueness schema and native registration | ShortcutBindings/globalShortcut | Immediate; reserve new bindings before releasing old; conflicts retain old bindings |
| Vinxa microphone mute | Existing microphone command/epoch authority | VinxaMicrophone, capture/ASR replicas | Immediate recording control; existing fail-closed policy retained |
| Paused microphone device selection | Existing non-empty device ID and paused-state checks | SessionController/RecordingCapture | Next resume; existing control |
| Meeting detection | Boolean | MeetingDetector | Immediate; only offers consent flow |
| Global AI provider, model, cloud sharing | AI selection schema plus expiring connection validation | AIProcessingOrchestrator/NetworkGuard | Next-boundary: next generation job; in-flight jobs finish with their original snapshot |
| Insight API key replacement/removal | Existing secure-store/key validation | AIProviderSettingsStore/safeStorage | Next-boundary: subsequent job; encrypted persistence and masked UI |
| Notes language, transcript chunk size, provider timeout | Existing notes update schema | MeetingNotesService/NotesQueue | Next-boundary: subsequent generation job |
| Legacy Ask provider/model/key/cloud settings | Existing notes schema/secure store | Existing Ask providers | Subsequent Ask request; global insights provider remains separate, as before |
| Speech online/offline and Deepgram key | Speech mode/key schema, explicit cloud check and secure storage | SpeechService/Deepgram/safeStorage | Next-boundary: after recording/consent cancellation; idle applies now after preparation |
| Existing offline model, language, hotwords, VAD onset/release, two-model choice | Existing speech tuning schema; locally installed model check | SpeechService, sidecar; existing refinement/Deepgram consumers | Next-boundary: after recording; idle prepares and swaps now |
| Microphone/system source enablement, capture mode, meeting target, microphone mode | Existing recording config schema and consent-bound configuration | SessionController/RecordingCapture and existing speaker adapter | Per-session controls: apply to the next explicitly confirmed session; no new diarization setting or algorithm |
| Developer CPU/beam/window/context environment overrides | Existing startup/runtime validation | Existing speech runtime | Launch configuration outside the settings UI; not a live preference |
| Windows EFS | Explicit existing native confirmation, Windows/NTFS checks | Windows EFS/profile startup | Restart: existing profile files must be encrypted before SQLite, model workers and audio writers open them |

Immediate is the coordinator default. Settings forms show Applying, Applied, Pending ("Applies after this recording") or Failed with Retry. Applied events refresh active service/provider readouts. Credentials are absent from public coordinator snapshots and plaintext preference files.

## Files changed for this task

- Consent/main routing: `src/main/session-controller.ts`, `phase2.ts`, `index.ts`, `audio/capture-test.ts`; `src/preload/phase2.ts`; `src/shared/phase2.ts`; renderer `ui/Setup.tsx`, `CaptureDiagnostic.tsx`.
- Home/theme/settings UI: renderer `Phase2.tsx`, `Phase5.tsx`, `styles.css`, `ui/Transcript.tsx`, `Settings.tsx`, `SpeechSettings.tsx`, `SpeechConnectionSettings.tsx`, `AIProviderSettings.tsx`, `NotesSettings.tsx`, new `SettingStatus.tsx`.
- Coordination/adapters: new main `settings-manager.ts`, `live-speech-settings.ts`, `switchable-backend.ts`; `hotkeys.ts`, `meetings.ts`, `phase5/install.ts`, `speech-service.ts`, `speech-backend.ts`, `speech-connection.ts`, `network-guard.ts`, `insights/ai-configuration.ts`, `insights/ai-orchestrator.ts`.
- Between-session mode forwarding only: `persistent-recording-backend.ts`, `diarization/backend.ts`, `insights/recording-priority.ts`, `disk-space.ts`.
- Sidecar handshake/contracts: `src/main/sidecar-manager.ts`, `src/shared/schemas.ts`, `speech-mode.ts`, `ai-provider.ts`, new `runtime-settings.ts`; `sidecar/server.py`, new `reconfiguration.py`, generated `wire-schema.json`.
- Tests: new `settings-manager.test.ts`, `live-speech-settings.test.ts`, `consent-test-helper.ts`, `sidecar/test_reconfiguration.py`, `scripts/smoke-consent-settings.cjs`. Existing consent, speech-startup, sidecar, persistence, AI-provider, boundary and SSR tests updated for the new contract. Existing `smoke.cjs`, `smoke-ui.cjs`, `smoke-meeting-ui.cjs` use the new modal labels/token flow; the meeting UI fixture limits Vite discovery to its entry point. `smoke-ai-provider.cjs` can use an in-process HTTP fixture when an existing Ollama service occupies port 11434, without taking over that service, and scopes the insights native-key assertion to its own section.

Pre-existing audio-helper/PCM/Deepgram/large-model edits listed in the preserved baseline patch are not attributed to this task. Overlapping Setup, speech UI, sidecar-manager and server changes were extended in place.

## Verification commands and evidence

Commands ran from `D:/vinxa/Vinxa` unless stated otherwise. Final results are recorded below; earlier failed assertions were corrected and rerun, rather than counted as passes.

| Exact command | Result |
| --- | --- |
| `git status --short` and `git branch --show-current` | Working changes preserved; branch navya |
| `node node_modules/typescript/bin/tsc --noEmit` | PASS |
| `node node_modules/vitest/vitest.mjs run --maxWorkers=2` | PASS: 484 tests, 4 opt-in tests skipped; 72 passed test files, 3 skipped |
| `.venv\Scripts\python.exe -m pytest sidecar harness -q` | PASS: 332 tests |
| `node scripts/export-sidecar-schema.cjs --check` | PASS |
| `node scripts/smoke-consent-settings.cjs` | PASS: real Electron consent paths, size matrix/static-content bounds, theme/opacity/hotkey conflict and Retry, persistence across restart, long saved-page scrolling |
| `node scripts/smoke-meeting-ui.cjs` | PASS: meeting targets, normal/dedicated-browser warnings, offline/online source confirmation, fallback and 440 px overlay; no physical audio |
| `node scripts/smoke-phase3.cjs` | PASS: real SQLite and separate WAVs, Library edits, restart, pending notes and local settings |
| `git diff --check` | PASS; existing Windows line-ending notices only |
| `pnpm run package:win` | PASS on retry: native helper, both frozen Python runtimes, Electron application, NSIS and portable targets; exit 0 |
| `pnpm exec electron-builder --win nsis portable --config.compression=store` | PASS, exit 0: final app-only rebuild after measured native frame sizing and retired-service status fix; reused unchanged verified native/Python resources |
| `node scripts/smoke-consent-settings.cjs "release/win-unpacked/Vinxa Desktop.exe"` | PASS on final source: packaged consent, layout, settings and real bundled small-model preparation/revision acknowledgement without restart or capture |
| `$env:VINXA_SMOKE_IN_PROCESS_HTTP='1'; node scripts/smoke-ai-provider.cjs` | PASS: native masked entry, real Windows safeStorage/SQLite, provider/model changes, app restart and key removal; synthetic HTTP through the real network guard |
| `node scripts/smoke-phase4.cjs` | PASS: accent/prefix search, passage navigation, real Markdown/PDF export, persistent network counter, cancellation/deletion and recovery |

The first packaging attempt failed with WinError 5 while swapping the generated `build/diarization` directory. Once other test processes closed, a verified workspace-only move preserved that directory at `build/diarization-backup-verified-99631bbc88494c81b247bcc72c2aa276`, and the unmodified repository packaging script was retried successfully. The final main-only sizing/status adjustment was rebuilt using the same electron-vite and electron-builder stages, reusing the already verified unchanged native/Python resources. No generated backup or user recording was deleted.

Final Windows outputs: `release/Vinxa Desktop-0.1.0-setup.exe` (861,145,707 bytes), `release/Vinxa Desktop-0.1.0-portable.exe` (1,570,075,500 bytes), and the verified packaged app `release/win-unpacked/Vinxa Desktop.exe`. The final packaging override uses the builder’s supported store compression option; no repository build configuration was changed. Installer installation was not performed.

Detailed logs: `tmp/consent-settings-audit/`; Final UI screenshots/JSON: `release/consent-home-settings/development/` and `release/consent-home-settings/packaged/`, `tmp/aud12-ui/`; existing persistence smoke: `release/phase3-ui/`.

Additional opt-in runtime command (PowerShell): `$env:VINXA_RUN_SIDECAR_SMOKE='1'; $env:RUN_DIARIZATION_SMOKE='1'; $env:HF_HUB_OFFLINE='1'; $env:TRANSFORMERS_OFFLINE='1'; node node_modules/vitest/vitest.mjs run src/main/sidecar-manager.real.test.ts src/main/speech-service.real.test.ts src/main/diarization/worker.integration.test.ts --maxWorkers=1`. Real Python/WebSocket warm-up, crash recovery, persistent sessions and saved-speaker refinement passed. The live-speaker replay failed while installer compression was running (worker restart, no evidence results); the same two diarization integration cases were rerun after compression and both passed. The replay processed eight windows, dropped zero, used a maximum queue of one and reported 2.625 s maximum latency. This is a fixture/load observation, not a general accuracy/performance guarantee. Post-compression command: `$env:RUN_DIARIZATION_SMOKE='1'; $env:HF_HUB_OFFLINE='1'; $env:TRANSFORMERS_OFFLINE='1'; node node_modules/vitest/vitest.mjs run src/main/diarization/worker.integration.test.ts --maxWorkers=1`. All four distinct opt-in cases therefore have passing evidence across the recorded runs; the initial contention failure remains documented.

## Limitations and UNVERIFIED items

- UNVERIFIED: physically changing Windows display scaling to 125%/150%. Effective CSS viewport reductions were verified, not actual OS display-setting changes.
- UNVERIFIED: new physical microphone/meeting recordings and real cloud-provider credentials/billing during this task. Capture/transcription/pause/resume/stop and provider routing have automated coverage; simulated PCM tests verify 120 consecutive frame sequences and sample positions across deferred settings changes with one transport process.
- UNVERIFIED: arbitrary room acoustics, Hindi/English speaker accuracy, echo/overlap accuracy and transcription quality. No algorithms or models were changed for this task.
- UNVERIFIED: enabling EFS and installing/uninstalling the generated installer on a clean Windows machine. Neither operation was performed on the user's profile.
- Pending changes are memory-only until successful application; quitting before the boundary drops them. Existing saved settings remain active.
- The standalone AI-provider HTTP-server smoke initially could not bind port 11434 because an existing service owns it. Its explicit in-process fixture mode passed without stopping that service. Test responses/keys are synthetic; no paid provider call was made.
- Deployment signing depends on an existing certificate; this environment has none. Packaged artifacts use the repository's existing unsigned configuration.
