# AUD-12: meeting-only capture

Implemented on branch `navya`, Windows x64. No commit or push was made.

## Audit and boundaries

The repository is `D:\vinxa\Vinxa` (the parent directory is not a Git repository). At the start, 14 files had existing edits: five sidecar files, speech settings/service/manager files and tests, Phase5/NotesSettings UI, and shared meetings/Phase5 contracts. Their combined diff was saved outside the repository at `D:\vinxa\aud12-preexisting.patch`. Its SHA-256 matched `D:\vinxa\aud12-protected-after.patch` after implementation: `B5A364E680460B96A4A169119F1CFA25AD9A0F2B19782B54D5BF9843BA590803`.

Existing path: hidden capture windows -> `capture:frame` -> `RecordingCapture` -> `speech-backend` frame callback -> existing audio spool and `RecordingSpeechBridge` -> `SidecarManager` -> Python sidecar. The live contract is 3,200 untagged bytes per packet: 16 kHz, mono, signed 16-bit little-endian PCM, 1,600 samples / 100 ms. Main's `performance.now()` supplies the common session epoch. `SidecarManager` has a bounded default of 20 frames per source, bounded socket flushing, and existing source-gap reporting; the Python WebSocket has `max_queue=4`. These downstream behaviors were not changed.

The microphone still loads the original capture page/worklet with its original device and gain. The original all-system `getDisplayMedia` / Windows loopback path is retained. No transcription, diarization, VAD, model, speech configuration, endpoint, or audio/transcript persistence implementation was edited. The local-only network guard is unchanged.

## Helper comparison and decision

Reviewed before implementation:

| Option | Source / license / maintenance | Compatibility and fit |
| --- | --- | --- |
| `application-loopback@1.2.7` | MIT; npm registry explicitly deprecates it in favor of `loopback-capture`. Published 2025-11-13. | Old binary-wrapper entry point; do not add a renamed package. |
| `loopback-capture@5.0.0` (tag `v5.0.0`) | MIT; actively maintained, published 2026-11-19; native source and lifecycle/queue code reviewed. | Correctly documents build 20348+. Produces 48 kHz stereo PCM16. Its Windows `Packet::read` does not request acquisition timestamps and its capture loop discards silent packets. Its bounded native mailbox can drop chunks without acquisition-position metadata. Preserving Vinxa's timeline would require a fork or upstream changes. |
| Own `vinxa-meeting-audio` version `1.0.0`, protocol `1` | Small C++ source in this repository; Microsoft sample attribution/license included. Reference pinned to Windows-classic-samples commit `434f6002bdf9cf9829406c3ff2b33387982d6168`. Vinxa owns maintenance and release testing. | Out-of-process isolation, native QPC timestamps and device positions, explicit silence, no Node ABI dependency. No network, driver, elevation, or microphone API. |

Chosen: the own helper, because timestamp/silence control is necessary for the existing acquisition timeline. The successor npm package is maintained; it was not rejected as abandoned. No npm capture dependency was installed.

Primary sources: [npm package metadata](https://registry.npmjs.org/application-loopback/1.2.7), [successor metadata](https://registry.npmjs.org/loopback-capture/5.0.0), [successor Windows source](https://github.com/WerdoxDev/loopback-capture/blob/v5.0.0/src/windows.rs), [successor bounded queue](https://github.com/WerdoxDev/loopback-capture/blob/v5.0.0/src/capture.rs), [Microsoft API requirements](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-audioclient_activation_type), [pinned Microsoft sample](https://github.com/microsoft/Windows-classic-samples/tree/434f6002bdf9cf9829406c3ff2b33387982d6168/Samples/ApplicationLoopback/cpp).

## Capture and lifecycle

`native/meeting-audio/main.cpp` activates `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` with `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`. It requests and announces 48,000 Hz / two channels / PCM16 through WASAPI auto conversion. Native buffers flagged silent are explicitly zero-filled. The capture worker copies packets to a bounded queue (64 packets and 384,000 PCM bytes maximum) without waiting on stdout, Electron, disk, or inference. A separate writer drains stdout. Dropped packet positions remain observable.

Stdout protocol: 32-byte little-endian header followed by interleaved raw PCM. Header fields: magic `VXA1`, payload byte count, uint64 drained-frame position, uint64 WASAPI QPC timestamp in 100 ns units, uint32 WASAPI flags, reserved zero. The helper counts actual frames before bounded queue drops because the process-loopback virtual client's device-position output can stay zero. QPC remains the actual WASAPI acquisition timestamp; driver discontinuities reanchor the resampler to that timestamp. Stderr carries bounded JSON messages: ready/format, clock response, heartbeat, target-exited, error. Stdin accepts `clock` and `stop`; closing stdin stops capture. `--list` only enumerates processes, visible titles, and Core Audio sessions; it never activates capture. `--pid PID --created FILETIME` checks process creation identity to prevent PID-reuse capture.

`MeetingProcessCapture` is owned by the main recording service, so a library/overlay reload cannot kill it. A round trip maps QPC into main's `performance.now()`; timestamps then use the unchanged microphone session epoch. `MeetingPcmBridge` uses the existing `PcmEncoder` to downmix/resample to the existing Remote packets. Short gaps up to 250 ms become bounded silence; long interruptions retain their actual timeline. Pending main writes are bounded at 12 frames. Overload drops audio with a visible notice and measurable gaps rather than allowing unbounded queues.

Capture starts only through the consented recording start. Pause/stop terminate the helper, stop microphone/loopback capture immediately, drain bounded pending audio, and preserve final padding. Stop/abort remove timers and power listeners. Silence shows Waiting, then the requested check-call message after 30 seconds. Heartbeats distinguish silence from an unresponsive helper. Target exit, helper failure, and resume trigger re-detection. Exactly one matching replacement app can reconnect; ambiguous replacements are never silently selected. There are three retries; 30 seconds of healthy operation resets the consecutive-failure budget. Failure activates the original all-system path with a persistent warning in recording status and the audio card. Output changes reconnect fallback loopback without replacing the mic.

## Selection and browser scope

Recording Setup defaults to **Meeting app only**, offers **Capture audio from**, and preselects only when exactly one candidate has an active audio session. Users review and confirm that selection. Core Audio activity is a hint, not proof of a meeting. Supported names: `ms-teams.exe`, `Teams.exe`, `Zoom.exe`, Chrome and Edge with a Meet/Teams/Zoom-like title. Same-name ancestors are grouped to the root and child-session activity is included. Process creation times protect against reused parent PIDs.

The new settings travel in recording configuration. Older callers/configurations that omit `captureMode` retain the original all-system behavior for compatibility; the current Setup UI supplies its explicit meeting-only default. Unsupported Windows builds (below 20348) and missing helpers disable meeting mode and expose the fallback reason.

An HTTPS Meet, Teams, or Zoom link can open in installed Chrome/Edge with a new UUID user-data directory beneath Vinxa's `meeting-browser` directory. Each launch uses a fresh directory, preventing singleton forwarding to an existing profile. Discovery verifies the spawned root PID before returning it for selection. Meetings are not hosted in Electron. No network guard exemption was added: browser network activity belongs to the external browser; the helper uses no network.

**Every tab in a browser process tree is included.** A separate profile excludes normal-browser tabs, but a second tab in the dedicated profile is also captured. This is an API limitation, confirmed on installed Chrome and Edge. The requested test that a second dedicated-profile tab be excluded cannot pass with process-tree loopback; it would need a tab-level capture mechanism or an enforceable single-tab browser restriction. The extension was explicitly out of scope, so this implementation does not claim tab isolation. Both normal and dedicated browser selections have scope warnings and all-tabs labels. Keep only the meeting open in the dedicated profile. Closing a dedicated browser requires an explicit new launch; it is never replaced by a normal browser tree.

App-shared videos, notification sounds, and other audio from the selected app/tree are part of capture. Microphone capture may still hear nearby playback through speakers, exactly as before; use headphones for exclusion checks. Dedicated browser profile directories retain browser account data until explicitly removed. The browser is not killed when recording stops; its audio capture is stopped.

## Build, packaging, signing

Build helper: `pnpm audio:build`. The script requires Visual Studio 2022 C++ Build Tools and pins Windows SDK `10.0.26100.0`; validation used MSVC `14.44.35207`. It builds a static-runtime x64 executable with CFG, ASLR and NX. Build output stays in ignored `build/meeting-audio`.

`pnpm package:win` builds the helper before sidecar/app packaging. `electron-builder.yml` ships only the helper executable and Microsoft license under `resources/meeting-audio`, outside `app.asar`. Synthetic test-tone executables are excluded. Development resolves from the project build directory; packaged builds resolve from `process.resourcesPath`.

Release signing plan: supply the organization's Authenticode certificate through the existing electron-builder signing environment/provider in CI, sign the helper and app binaries before installer generation, timestamp signatures, then sign NSIS/portable artifacts. Verify `Get-AuthenticodeSignature` on both helper and installer and test a clean Windows account/VM with Defender/SmartScreen. Electron-builder already discovers this helper for signing (observed in its log). No certificate or signing credential is available here; generated validation builds are unsigned. Signing/reputation and a clean-machine install remain release gates.

See [test-results.md](test-results.md) for exact results and remaining live-call validation.
