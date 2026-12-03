# Vinxa workspace task — 3 December 2026

## M0 — audit

Repository: `D:/vinxa/Vinxa`, branch `navya`. The parent folder is not a Git repository. The second checkout is `Vinxa-conflict-resolution` on `resolve/navya-github-conflicts`; it was not edited. Initial status includes 72 modified tracked files and existing untracked settings/consent work. All are preserved. No branch switching, reset, stash, clean, commit or push. No dependencies added or paid provider calls made.

### Files affected by milestone

| Milestone | Existing implementation surfaces |
| --- | --- |
| M1 | `src/main/settings-manager.ts`, `live-speech-settings.ts`, `hotkeys.ts`, `phase2.ts`, `meetings.ts`, `sidecar-manager.ts`; `insights/ai-configuration.ts`, `ai-orchestrator.ts`; `sidecar/reconfiguration.py`; renderer settings forms and `SettingStatus.tsx`; shared runtime settings |
| M2 | Main `session-controller.ts`, `recording-consent.ts`, `phase2.ts`, diagnostic consent; preload/shared phase2; renderer `Setup.tsx` |
| M3 | `db/migrations.ts`, `repository.ts`, `search.ts`, new `participants.ts`; `meetings.ts`, shared meetings; renderer `MeetingIntelligence.tsx`, new `Participants.tsx`; existing export adapters |
| M4 | `insights/prompts.ts`, `service.ts`, `chunking.ts`, grounding, queue/service tests; shared schemas/notes formatting; meeting intelligence renderer |
| M5 | Main `phase5/data.ts`, `phase5/install.ts`, `insights/ask.ts`; shared phase5; renderer `Phase2.tsx`, `Phase5.tsx`, `AskVinxa.tsx` |
| M6 | Main folder service, meetings IPC, Settings Manager; storage path allocation around `audio/spool.ts`, `persistent-recording-backend.ts`, `managed-files.ts`, disk-space checks; renderer settings |
| M7 | Separate transcript version repository and job adapter, existing `refinement-worker.ts`/Python saved-audio worker; meetings IPC and shared schemas; meeting header and version selector |
| M8 | Renderer `styles.css`, `Phase2.tsx`; main `index.ts`; existing `smoke-consent-settings.cjs` |
| M9 | Existing Vitest, pytest, Electron smoke and Windows package scripts; this report |

### Settings flow

Renderer forms use validated preload IPC. Main owns `SettingsManager`, which serializes revisions and invokes service prepare/commit/release/persist adapters. Renderer change subscriptions are projections and unsaved drafts. SQLite settings, safeStorage encrypted credentials and existing phase2/phase5 JSON preferences are persistence adapters. Idle speech changes prepare a replacement service and require the authenticated Python sidecar revision/fingerprint acknowledgement (5-second default timeout); active-session speech changes queue until the boundary. AI jobs snapshot provider/model/credentials so current requests can finish. A separate legacy Ask provider path remains a gap for M5.

### Recording entry paths

Home button, overlay Start, configurable global start shortcut, tray Start, meeting-detection notification click, and opt-in `VINXA_CAPTURE_TEST` diagnostics. Detection offers recording rather than automatically capturing. Normal routes enter `SessionController` awaiting-consent; acknowledgement yields a random session-bound single-use token consumed before backend start. Diagnostics separately verify main-process consent before creating WAVs. Hidden/minimized windows are restored and consent is raised. Active consent state belongs to main; renderer reload does not create a new session.

### Speakers

Original `transcript_segments` stores `speakerId` plus `source` (`mic`/`system`), typically `you`/`remote`. `remote_speakers` supplies older derived remote labels. `speaker_assignments`, `speaker_turns`, and `voice_speakers` provide stable diarization IDs and display names, with manual corrections taking precedence. Source-wide legacy names live in `speakers`. `MeetingStore.transcript()` joins these without rewriting recognized text. The pre-task saved Transcript UI still displayed per-line correction dropdowns and source names on Summary. No configured personal-name preference was found; local fallback is You.

### Audio references and deletion

Meeting rows contain `microphoneAudioPath` and `systemAudioPath`, never audio bytes. The unchanged writer creates exclusive `microphone.wav` and `system.wav` files inside `<userData>/meetings/<uuid>`, plus metadata. There is no selectable recording folder yet. `managedFiles()` rejects outside paths, links/junctions and hard links. Existing deletion overwrites and deletes managed WAV/metadata/derived files, removes consent receipts, then removes meeting data through cascades. Failed deletion retains a retryable record. Existing recordings must not be relocated. Any future external-folder support must preserve these path checks and deletion semantics.

### Ask Vinxa

Existing Tools embeds one Ask component. `answerMeetings()` uses lexical FTS5 retrieval through `askMeetings()`, at most eight transcript passages and last three conversation turns; it does not retrieve generated content. It validates citation IDs and rechecks evidence after inference. Missing provider returns labelled excerpts. Ask independently uses legacy Ollama/OpenAI notes settings instead of the global four-provider selection. Conversation state is React memory, up to ten turns; changing scope/unmounting clears it. No persisted conversation table was found. A move must keep mounted state or add persistence without deleting existing data.

### Insight prompts and triggers

`prompts.ts` requests grounded JSON, detailed topic notes, explicit decisions/actions and internal source IDs, but caps Summary at 100 words. Language settings permit English, Hindi and original. `chunking.ts` serializes all finalized segments into bounded character chunks without overlap; an oversized segment can exceed the limit. `service.ts` validates then pairwise merges outputs and deduplicates. `MeetingNotesService`, the persistent recording wrapper/queue, retry-pending, manual generate and per-section/all regenerate trigger jobs. Existing regeneration retains saved text until a candidate succeeds and protects manual edits. Saved-audio refinement is an existing separate flow that can replace transcript rows and auto-queue notes; it must not be reused unchanged for M7.

### Home measurements

The inherited report `docs/consent-home-live-settings.md` records the pre-existing cause: 1059 px document height at 1366×768/1280×720, about 841 px sidebar stack and a 580 px transcript minimum, plus padding/gaps. This task did not revert the existing fix to remeasure the old layout. The current real Electron smoke confirms no document overflow at the required viewport sizes, maximized and effective 125%/150% reduced CSS sizes. Actual Windows display scaling remains UNVERIFIED. Native minimum observed: 871×553 DIPs with an 18×73 frame, yielding 853×480 client area. Screenshots/measurements: `release/consent-home-settings/development/`.

### Settings classification

| Setting | Mode | Owner / boundary or justification |
| --- | --- | --- |
| Theme | Immediate | Main preference and renderer windows |
| Overlay opacity | Immediate | Overlay BrowserWindow |
| Start/pause/stop hotkeys | Immediate | ShortcutBindings; reserve new before releasing old; conflict retains old |
| Microphone mute | Immediate | Existing capture authority/epoch controls |
| Meeting detection | Immediate | MeetingDetector; only offers recording |
| Paused microphone device | Next-boundary | Next resume, existing capture control |
| AI provider/model/cloud consent | Next-boundary | Next generation job; immutable in-flight snapshot |
| API key replacement/removal | Next-boundary | Next request; existing safeStorage encrypted persistence |
| Notes language/chunk size/provider timeout | Next-boundary | Next notes request |
| Legacy Ask provider/model/cloud/key | Next-boundary | Next Ask request; M5 must unify with global selection |
| Speech online/offline, Deepgram credential | Next-boundary | After recording/consent ends; replacement prepares while idle |
| Existing offline model/language/hotwords/VAD/two-stage | Next-boundary | Idle prepares service; active recording finishes first. Protected tuning is not changed by this task |
| Recording sources/mode/target/microphone mode | Next-boundary | Next explicitly confirmed session |
| Recording folder (planned) | Next-boundary | Next session; current writer retains original directory |
| EFS | Restart | Windows must encrypt profile before SQLite/audio/model handles open |
| CPU/beam/window startup environment overrides | Launch configuration | Existing process launch values, outside live preference UI |

### Baseline checks run in this task

Commands executed from `D:/vinxa/Vinxa`:

- `git status --short`, `git branch --show-current`: existing work preserved, branch navya.
- `node node_modules/typescript/bin/tsc --noEmit`: PASS.
- `node node_modules/vitest/vitest.mjs run --maxWorkers=2`: 488 passed, 4 opt-in tests skipped; 73 files passed, 3 skipped (74.55 s).
- `.venv\Scripts\python.exe -m pytest sidecar harness -q`: 332 passed (53.13 s).
- `node node_modules/electron-vite/bin/electron-vite.js build`: PASS.
- Focused M1/M2 Vitest command (settings manager, live speech settings, recording consent, session controller, AI provider, sidecar manager): 65 passed.
- `node scripts/smoke-consent-settings.cjs`: PASS, real Electron settings/consent/layout with isolated profiles; no physical capture or paid cloud calls.

Baseline `git diff --stat`: 72 tracked files, 1064 insertions, 296 deletions, all inherited. Untracked files are not included by Git's diff statistics. Logs use `tmp/workspace-milestones-20261203-2116/tmp-task-*.log`.

## M1 — settings foundation

Existing uncommitted implementation retained and exercised rather than recreated. Manager unit tests cover validation, ordered transactions, preparation failure, rollback, stale revisions and deferred latest-value handling. Sidecar tests cover ack revision and timeout; speech tests exercise preserved frame ordering. Focused 65-test run and full 488-test baseline passed. Electron smoke covers theme, opacity, hotkey conflict/retry and persistence. No new M1 application changes were needed. Existing separate Ask selection is tracked under M5. Physical mid-recording audio and real paid credential validation are UNVERIFIED.

## M2 — recording consent

Existing main-owned single-use session token, modal and routed entry paths retained. Focused consent/session tests and Electron Cancel/close/Esc/backdrop, next-session and reload checks passed. No new M2 application changes were needed. No receipt or consent token persistence was added. The user's checkbox acknowledges their responsibility; it is not participant consent evidence. No physical capture test was performed.

## M3 — completed workspace foundation

Additive version 10 introduces only participant presentation records, stable action-owner links and a derived participant search index. Existing database upgrades use SQLite VACUUM INTO before migration to include WAL data; backup paths are never overwritten. Existing rows remain unchanged. Participant records derive lazily from actual joined transcript IDs, and unknown is excluded as an identity. No existing configured personal-name preference was found, so local defaults to You. Participants is separate from generated content, meeting rename moved to the header, Transcript renders joined names without per-line controls, and bookmark context resolves names dynamically. Original Summary/Notes free text is retained.

M3 validation: typecheck PASS; production build PASS; repository/participant/search focused tests 9 passed; final full suite 490 passed, 4 skipped (76.19 s). An initial full run failed two legacy label assertions; preserving existing numbered cloud display labels and updating the old Remote-to-Speaker presentation expectation resolved them. Stored diarization IDs and algorithms are unchanged. Diff statistics saved to `tmp/workspace-milestones-20261203-2116/tmp-task-m3-diff-stat.txt` (includes inherited work; new untracked files are separate). Enhance Transcript is deferred to its dedicated M7 job rather than exposing an inert header control.

## M4 — implemented pipeline changes; model quality unverified

New generations use English, duration-based Summary targets and detailed chronological Notes guidance. Settings no longer offers language choices that conflict with this requirement; historical saved text and language preferences are retained. Realistic prompt budgets are conservatively bounded to 6000 characters locally / 24000 on cloud, with overlapping chunks and splitting for oversized utterances. Dynamic discovery of every active model's context is not implemented; this conservative budget is a limitation. No transcript is truncated. Decision/action response schemas request verbatim evidence quotes; supplied quotes are validated against the exact cited segment. Older responses that only contain source IDs derive the full verbatim supporting utterance for compatibility. Hidden quote metadata is stored additively in migration 11 and included in new undo snapshots. Existing edits and insight rows remain readable. Action rendering, Markdown and PDF now use Owner: Action with Unassigned when appropriate.

Focused intelligence/database/export tests: 108 passed. Full Vitest suite: 492 passed, 4 opt-in skips (99.66 s). Typecheck and sidecar wire-schema check passed. Fixtures cover ~3 minutes, 65+ minutes, unresolved proposals, and synthetic Hindi-English. The long fixture checks complete source coverage, overlap/bounds, and exact evidence; it does not establish live model quality. `git diff --stat` recorded in `tmp/workspace-milestones-20261203-2116/tmp-task-m4-diff-stat.txt`. Local Ollama lists llama3:latest and mistral:latest; no cloud credential environment variable was present. Live model evaluations and local Notes quality remain UNVERIFIED until explicitly recorded below. No paid cloud call was made, respecting the credit constraint.

Final M4 full suite after language-control cleanup: 492 passed, 4 skipped (58.08 s). Local evaluation actually run: `node scripts/evaluate-workspace-model.cjs llama3:latest`. This is an installed reference model, not a claim about the user's selected default. Hindi-English fixture completed in 41.7 s; short, no-decisions and long fixtures hit the explicit 60-second fixture budget. The pipeline currently labels AbortSignal timeouts as paused-for-recording; these were evaluation timeouts, not real recordings. Thus detailed local Notes quality and long-meeting model completion are UNVERIFIED, not passes. Raw synthetic results/metrics: `tmp/workspace-milestones-20261203-2116/tmp-task-local-model-evaluation.json`. No cloud evaluation was run because credit minimization was requested and no environment credentials were present. Existing encrypted keys were not accessed for evaluation.

## M5 — dedicated Ask Vinxa page

The original component moved from Tools to a sidebar page and remains mounted across navigation. It uses the same retrieval and answer pipeline; its provider now comes from the global AIProcessingOrchestrator (Ollama/Groq/Claude/OpenAI). Retrieval interleaves transcript and Summary/Notes/Decision/Action item FTS matches, revalidates source text after generation, and supplies title/date/type citations. Generated-source clicks open the appropriate meeting tab. The page indicates local/cloud processing. Additive migration 12 persists conversations and scope-specific history; there was no pre-existing durable conversation store to migrate. No existing conversation data was deleted. Four fixture questions verify generated source types and history survives reopening.

M5 final typecheck PASS; full suite 493 passed, 4 skips (80.11 s). `tmp/workspace-milestones-20261203-2116/tmp-task-m5-diff-stat.txt` records tracked diff statistics including inherited work. Live-model sourced answer quality remains UNVERIFIED; tests use a deterministic provider. Active enhanced-transcript retrieval depends on M7. The legacy Remote display-name assertion was updated to the requested Speaker presentation.

## M6 — recording storage

Native Choose Folder validates an existing writable directory with an exclusive create/delete probe, rejects Windows/Program Files and overlong paths, warns for UNC/network/removable drives, and submits through Settings Manager at the session boundary. Open Folder obtains its path exclusively from main-owned persisted settings, checks shell.openPath errors, and offers native recreation/selection for a missing folder. The unchanged audio writer still writes its existing WAV format; a storage adapter allocates each new session in the chosen root and assigns sanitized, collision-safe local/remote filenames only after finalization. An active spool retains its original root. References remain path strings on meeting rows; no audio database/index/blob was added. File finalization uses an exclusive same-volume link then unlinks the temporary writer name; older recordings are never renamed. Managed deletion accepts only the referenced UUID meeting folder, retains link/junction/hard-link checks, and keeps the prior overwrite/delete behavior there. This broadens the old profile-only path check to support user-selected roots.

Mid-recording write errors now report a notice and allow capture/transcript callbacks to continue; partial files and error status remain at Stop. Disk-space checks follow the selected root. Tests verify boundary application, WAV headers, name collisions, persisted references, native open errors, rejection of renderer-supplied paths, and continued transcription after disk failure. Focused checks 12 passed before the added disk-continuation test; final full suite 496 passed, 4 skipped (45.23 s), typecheck PASS. Diff statistics: `tmp/workspace-milestones-20261203-2116/tmp-task-m6-diff-stat.txt`. Physical unplugging/remounting removable or UNC drives is UNVERIFIED.

## M7 — Enhance Transcript

Migration 13 adds separate transcript versions, selection, enhanced-source evidence and a derived active-transcript FTS table. Existing transcript/insight/audio rows are not rewritten by the new enhancement job. Opening an old completed meeting lazily derives an Original record without regenerating it. The header has Enhance Transcript, disabled reasons, audio-seconds progress, Cancel, Retry and a persisted Original/Enhanced selector with actual enhancement model names. The original live model label defaults to base.en because old rows did not persist their recording-model identity; historical online/refined model attribution is a limitation.

Main asks the language when unknown, selects only small.en for English / small for multilingual, resolves only existing cached/bundled models, and never downloads/substitutes models. The new Python entrypoint runs source files separately on CPU int8 with two threads, low priority, offline model loading, word timestamps and parent-lifetime cleanup. The existing shared background queue prevents it from running during capture and aborts/drains it before a new recording. Cancellation/failure never completes or selects a candidate. Existing diarization intervals are reused, with manual corrections taking precedence; overlap is computed as the union per identity within a source. Best overlap below 50% or ties produce Unknown. Words split across speaker changes where available. Mixed/unrecognized single-file provenance is marked unknown; no new named speaker IDs are created. Names come from the existing participant join.

Successful completion selects Enhanced and asks the exact regeneration question with a manual-edits replacement warning. Refusal keeps current insights. Explicit acceptance uses the global provider and existing success-only replacement. Enhanced transcript evidence uses an additive table because legacy note-source foreign keys reference original transcript rows; originals remain intact. Search and Ask use the selected version, while saved generated text remains available.

Focused new job checks: 3 passed. New Python checks: 2 passed. Full Python suite: 334 passed (12.82 s). Full Vitest suite before final shutdown/interval safety refinements: 499 passed, 4 skipped (79.96 s); final run recorded below. Typecheck, build and wire-schema check passed. Initial regressions exposed indexing that excluded active meetings; the index now preserves existing live-search behavior. Cancel test initially exposed preflight-abort handling, now checked before launching inference.

UNVERIFIED: representative CPU real-time factors for small.en/small. Reference host is a 13th Gen Intel Core i7-13620H, 10 cores/16 logical processors. Small is installed, small.en is missing, and no consented reference speech audio fixture was supplied. The confirmation estimate is explicitly labelled an unbenchmarked CPU estimate; no measured speed is claimed. The original legacy refinement service remains for compatibility and is separate from the new versioned enhancement job; its old source-replacement behavior was not redesigned. Its old controls were removed from the meeting workspace, and enhanced-based generation skips legacy refinement. Existing live transcription, models/configuration, audio writer and speaker algorithms were not changed.

To install the missing English enhancement model manually from this checkout, the existing Python environment already includes huggingface_hub. The following user-initiated command downloads to the same cache the app reads; it was **not executed** during this task:

```powershell
.venv\Scripts\python.exe -c "import os; from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-small.en', cache_dir=os.environ.get('VINXA_MODEL_DIR') or os.path.join(os.environ['LOCALAPPDATA'],'Vinxa','models'))"
```

Use `Systran/faster-whisper-small` instead for a missing multilingual model. Restarting recognition or changing the live model is unnecessary; the next enhancement availability check reads the installed cache.

## M8 — Home verification

The inherited viewport-root/grid/shrinking-child fix was retained. No additional layout workaround was needed. Final `node scripts/smoke-consent-settings.cjs` passed after the new sidebar page was added: 1366×768, 1280×720, 1920×1080, maximized, 1092×614, 1024×576, 910×512 and 853×480. Every Home document satisfies both scrollHeight <= clientHeight and scrollWidth <= clientWidth; static cards/empty transcript fit, and saved routes continue scrolling. Screenshots and the final passing measurement JSON are in `release/consent-home-settings/development/`. The smallest screenshot was visually inspected in this task. Minimum remains 871×553 DIPs on this host, yielding 853×480 client area. Physical Windows scaling at 125%/150% is UNVERIFIED; the smoke exercises effective CSS sizes. The immediately preceding final M7 suite passed 499 tests, 4 opt-in skips (17.45 s), production build and typecheck passed. M8 made no application code changes; diff statistics are in `tmp/workspace-milestones-20261203-2116/tmp-task-m8-diff-stat.txt`.

## M9 — final regression and packaging

The new real Electron workspace smoke passed duplicate participant validation, joined transcript/action/bookmark names, no per-line dropdowns, missing-audio disablement, active version selection/search, source navigation to Summary, and persistence of names/selection/conversations across restart. Existing Phase 3/4 and intelligence smokes were updated for the requested numbered headings, participant panel, Owner: Action format, English-only new generation and dedicated Ask route. The intelligence fixture now contains actual discussion context instead of an outcome-only note. Its optional isolated HTTP mode redirects only the synthetic fixture traffic to an ephemeral loopback server; the user's running Ollama service was not stopped.

| Command actually run | Final observed result |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit` | PASS |
| `node node_modules/vitest/vitest.mjs run --maxWorkers=2` | Final source: 500 passed; 4 opt-in skipped; 78 files passed / 3 skipped, 52.76 s |
| `.venv\Scripts\python.exe -m pytest sidecar harness -q` | Final source: 335 passed, 11.75 s, including parent-pipe closure coverage |
| `node scripts/export-sidecar-schema.cjs --check` | PASS |
| `node node_modules/electron-vite/bin/electron-vite.js build` | PASS |
| `git -c core.safecrlf=false diff --check` | PASS |
| `node scripts/smoke-consent-settings.cjs` | PASS; current Home/consent/settings/scrolling matrix |
| `node scripts/smoke-workspace.cjs` | PASS; new workspace behavior and restart persistence |
| `node scripts/smoke-phase3.cjs` | PASS; real SQLite/files/Electron, separate WAVs, title/speaker/action edits and failed-generation retention |
| `node scripts/smoke-phase4.cjs` | PASS; search, navigation, actual Markdown/PDF, delete/recovery and settings persistence |
| `$env:VINXA_SMOKE_IN_PROCESS_HTTP='1'; node scripts/smoke-ai-provider.cjs` | PASS; synthetic transports, native secure entry/masking, real safeStorage/SQLite and provider changes |
| `$env:VINXA_SMOKE_IN_PROCESS_HTTP='1'; node scripts/smoke-intelligence.cjs` | PASS; six tabs, editing, review, preserve/confirm/undo, clipboard/PDF, Ask scope/follow-up/citations and restart |
| `$env:VINXA_RUN_SIDECAR_SMOKE='1'; $env:RUN_DIARIZATION_SMOKE='1'; $env:HF_HUB_OFFLINE='1'; $env:TRANSFORMERS_OFFLINE='1'; node node_modules/vitest/vitest.mjs run src/main/sidecar-manager.real.test.ts src/main/speech-service.real.test.ts src/main/diarization/worker.integration.test.ts --maxWorkers=1` | All 4 opt-in real-runtime tests passed, 56.42 s |
| `node scripts/evaluate-workspace-model.cjs llama3:latest` | Actual local evaluation: Hindi-English completed; other three fixtures timed out at the 60-second budget. Not counted as quality passes |
| `.venv\Scripts\python.exe -m pytest sidecar/test_enhance_recording.py -q` | 3 passed after priority and nonblocking parent-monitor corrections |
| Windows native priority probe using the corrected ctypes signatures | PASS: SetPriorityClass returned true and GetPriorityClass returned 16384 (BELOW_NORMAL_PRIORITY_CLASS). The freshly frozen enhancement executable also reported priority class 16384 while waiting for input. Untyped call had failed; the worker now fails safely if priority cannot be set |
| `pnpm run package:win` | PASS, exit 0, native helper + both frozen runtimes + app + NSIS/portable; first attempt was intentionally stopped for the priority correction. A later direct-worker test exposed a separate stdin-monitor issue, fixed below |
| `pnpm run package:win --config.compression=store` | PASS, exit 0; rebuilt the corrected worker through the repository's full build script using its supported compression override |
| `pnpm run build` | PASS after the final first-person owner attribution / participant-draft scope refinements |
| `pnpm exec electron-builder --win nsis portable --config.compression=store` | PASS, exit 0; final app-only assembly reuses the unchanged, fully rebuilt native/Python resources |
| `.venv\Scripts\python.exe tmp/workspace-milestones-20261203-2116/verify-offline-enhancement.py` | PASS on the fixed frozen executable: one second of synthetic silence, processed/total progress reaches 1/1, exit 0, 10.563 s including loading. Functional offline check, not a representative benchmark |
| `node scripts/smoke-workspace.cjs 'release/win-unpacked/Vinxa Desktop.exe'` | PASS on final packaged source; workspace, source navigation and restart persistence |
| `node scripts/smoke-consent-settings.cjs 'release/win-unpacked/Vinxa Desktop.exe'` | PASS on final packaged source; consent, settings and complete Home viewport/scroll matrix |
| `node tmp/workspace-milestones-20261203-2116/verify-packaged-enhancement.cjs` | PASS: real packaged main/preload IPC → frozen small worker → completed/selected version; Original and previous insights retained. Synthetic silence only, no capture/cloud request |

Initial smoke failures were old UI/fixture assumptions, not counted as passes: unnumbered topic heading, source-wide speaker controls, exact text without the required Name: prefix, and saving an unchanged default language (which correctly persists nothing). They were corrected and rerun. The final settings smoke changes chunk size to verify actual persistence. The final owner-search check exposed that legacy FTS retained the stored owner string after a presentation rename; additive migration 14 now indexes resolved action text separately. Original action rows remain unchanged. Both Library search and Ask use the derived owner text, and the rename regression checks the Action item category explicitly.

The first direct frozen-worker functional checks timed out before progress, despite the build/UI checks passing. A development stack trace showed native NumPy import blocked while the daemon watcher held a blocking Windows CRT stdin read. The new worker now uses nonblocking PeekNamedPipe for parent lifetime on Windows (the original live/legacy runtimes were not changed). Parent closure exits the worker, and the source offline job completed on a synthetic one-second WAV in 11.641 s; the fixed frozen executable then passed in 10.563 s. These include startup/loading and silence, so neither is a representative speech real-time factor. A final owner regression also verifies that an explicit first-person commitment is attributed to the joined participant, while unknown speakers do not acquire an invented name. Participant form drafts are scoped by meeting ID.

The first packaged-job harness inspected the processing state too early; explicit host-side IPC polling then verified completion through the real application flow. The final UI and packaged-worker checks passed after the app-only assembly. Model inference was exercised on synthetic silence, not historical user audio. No real meeting was regenerated or captured for these checks.

Final outputs: `release/Vinxa Desktop-0.1.0-setup.exe`, `release/Vinxa Desktop-0.1.0-portable.exe`, and `release/win-unpacked/Vinxa Desktop.exe`. Both final targets are unsigned, matching the existing configuration; no installer was installed. The full repository build script passed before the final main/renderer-only adjustment, and its same app build/packaging stages were rerun using supported store compression without changing repository build configuration. The frozen native/Python resources were unchanged in that last stage and were replayed successfully.

Evidence logs, status snapshots and per-milestone diff statistics are archived under `tmp/workspace-milestones-20261203-2116/`. Final UI screenshots/reports are under `release/workspace-ui/`, `release/intelligence-ui/`, `release/phase3-ui/`, `release/phase4-ui/`, and `release/consent-home-settings/packaged/`. The final tracked diff includes inherited work; the initial baseline was 72 files / 1064 insertions / 296 deletions. New untracked source/report files are listed below because `git diff --stat` does not count them.

### Files changed by this task

The initial 72-file tracked diff is inherited and preserved. The following paths identify this task's additions/edits; overlapping files also contain the user's pre-existing work.

- Report: `docs/workspace-milestones.md`.
- Scripts: `scripts/evaluate-workspace-model.cjs`, `scripts/smoke-workspace.cjs`, `scripts/smoke-phase3.cjs`, `scripts/smoke-phase4.cjs`, `scripts/smoke-intelligence.cjs`.
- New offline Python workflow: `sidecar/entrypoint.py`, `sidecar/enhance_recording.py`, `sidecar/test_enhance_recording.py`.
- Database: `src/main/db/migrations.ts`, `repository.ts`, `repository.test.ts`, `participants.ts`, `participants.test.ts`, `transcript-versions.ts`, `intelligence.ts`, `search.ts`.
- Main services: `src/main/delete-meeting.ts`, `disk-space.ts`, `enhancement-worker.ts`, `meeting-enhancement.ts`, `meeting-enhancement.test.ts`, `meetings.ts`, `persistent-recording-backend.ts`, `persistent-recording-backend.test.ts`, `phase2.ts`, `recording-storage.ts`, `recording-storage.test.ts`, `sidecar-manager.ts` (model lookup only).
- Export: `src/main/export/pdf.ts`, `export.test.ts`; existing Markdown export uses the shared notes formatter.
- Intelligence: `src/main/insights/ask.ts`, `ask-workspace.test.ts`, `chunking.ts`, `grounding.ts`, `meeting-notes.ts`, `prompts.ts`, `service.ts`, `workspace-fixtures.ts`, `workspace-intelligence.test.ts`.
- Tools/retrieval: `src/main/phase5/data.ts`, `install.ts`, `phase5.test.ts`.
- Preload: `src/preload/meetings.ts`.
- Renderer: `src/renderer/src/Phase2.tsx`, `Phase5.tsx`, `ui/AskVinxa.tsx`, `EnhanceTranscript.tsx`, `MeetingIntelligence.tsx`, `NotesSettings.tsx`, `Participants.tsx`, `RecordingFolder.tsx`, `Settings.tsx`.
- Shared: `src/shared/ipc-channels.ts`, `meetings.ts`, `notes-format.ts`, `phase5.ts`.

No dependency was added. No commit/push/reset/stash/clean/checkout/branch switch was performed. Live transcription/recognition configuration, streaming/frame algorithms, diarization algorithms and the audio writer/format were not edited by this task. New audio paths are ordinary existing meeting references; no audio bytes are stored in SQLite.

### Final settings classification

| Setting | Apply mode | Owner / technical boundary |
| --- | --- | --- |
| Theme, overlay opacity | Immediate | Main preferences / BrowserWindows / renderer projection |
| Start/pause/stop hotkeys | Immediate | ShortcutBindings; native conflict retains prior binding |
| Microphone mute | Immediate | Existing capture/epoch authority |
| Meeting detection | Immediate | MeetingDetector; offers consent, never auto-captures |
| Paused microphone device | Next-boundary | Next resume, existing behavior |
| Global provider/model/cloud permission | Next-boundary | Next notes or Ask job; immutable in-flight provider snapshot |
| Provider API key replacement/removal | Next-boundary | Next request; existing encrypted secure store |
| Notes chunk characters / provider timeout | Next-boundary | Next generation request |
| Legacy notes language | Retained historical preference | New generation is English; old content is not regenerated |
| Legacy Ask provider/model/key | Retained for compatibility | Dedicated Ask now uses the global provider; no additional selector |
| Speech connection / credential / model / language / hotwords / VAD / two-stage | Next-boundary | Idle replacement; active recording/consent ends first. Existing recognition settings/algorithms retained |
| Recording sources / target / microphone mode | Next-boundary | Next explicitly confirmed session |
| Recording folder | Next-boundary | Next session; active writer stays in its original directory |
| EFS | Restart | Encrypt profile before SQLite/audio/model handles open; files in an external recording folder are outside the profile's EFS operation |
| CPU/beam/window startup environment | Launch configuration | Existing process environment, outside live preference UI |

### Decisions on ambiguity and remaining implementation limits

- Reused the current dirty `navya` checkout and inherited tested M1/M2/M8 work; no duplicate implementation or new dependencies.
- No configured personal-name preference exists, so local participants default to You. Existing numbered cloud labels are retained. Internal sources remain mic/system, rendered as Local/Remote.
- Existing meetings derive new presentation/version records when read; no historical AI regeneration is triggered by those reads. Original free-text Summary/Notes and source rows are not rewritten by participant renames or the new enhancement job.
- Folder finalization names only new session files. Managed deletion keeps its prior destructive behavior, restricted to the referenced meeting UUID folder, including when that folder is in a user-selected root. Existing recordings are not moved.
- Historical transcript-model identity was not persisted, so Original defaults to the requested base.en label. Legacy-refined meetings keep their existing stored transcript view; automatic reconstruction of an older base transcript from legacy backups was not added. The old legacy refinement service remains for compatibility; only the new enhancement job guarantees separate candidate versions.
- M4 still uses conservative character budgets rather than dynamically discovering each model's actual context. Large merged outputs/custom low-context models may exceed their context; response validation preserves previous notes on failed generation. Detailed Summary/Notes length and relative detail are prompt targets, not quality guarantees. This requirement is not fully implemented.
- English small.en is missing on this host; small is present. No automatic model download was added. The confirmation duration uses an explicitly unbenchmarked estimate. Representative small.en/small CPU real-time factors remain unmeasured.
- The local Hindi-English fixture yielded 5 summary words and 12 Notes words. Three other fixture evaluations timed out. This does not establish detailed English/Hinglish or long-meeting Notes quality. No paid cloud call was made.


## Limitations / UNVERIFIED

Actual Windows 125%/150% display scaling, new physical microphone/meeting capture, acoustics/accuracy, real cloud credentials/quality, a representative enhancement benchmark, real small.en inference, arbitrary UNC/removable-drive failure scenarios, clean-machine installer installation/uninstallation and deployment signing remain UNVERIFIED. Real local runtime tests and synthetic audio/frame/UI checks are recorded above and are not substitutes for these. The existing unsigned build configuration was retained. Full local-model generation quality is not inferred from deterministic fixtures. Historical reports are context, not freshly executed evidence.
