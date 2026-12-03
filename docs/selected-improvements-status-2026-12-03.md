# Selected improvements: implementation status

**Historical audit:** subsequent implementation changed many statuses below.
Use [the current implementation and acceptance guide](roadmap-implementation-and-tests.md)
for the latest feature map, remaining gaps and user-run tests.

Reviewed on 3 December 2026 against the current working tree. This is a code and
document comparison, not a claim that hardware, packaging, security or long-run
acceptance checks have passed. No tests, builds, model downloads or inference
were run for this review. Existing uncommitted changes were preserved.

## Sources and scope

- `D:/DOCS/Escape Velocity/Vinxa_Improvement_Roadmap_and_Solution_Plan.docx`,
  improvement register 3.1 and 3.4–3.10, error catalogue 6.3.
- `D:/DOCS/Escape Velocity/Vinxa Desktop Project Plan - Parallel Build.docx`,
  Phase 5 and Appendix A: FR19 meeting detection, FR20 encryption, FR21 CRM are
  stretch features.
- User-selected scope: AUD-08/09/10/11/13; LIB-03; BKM-01/02;
  AI-02/03/04/06; all SEC and DAT; HLP-01/02; ONB-01; all ERR.

Implemented means the principal code path is present. Partial means part of the
document's requirement or acceptance criteria is missing. Pending means the
requested feature or its required evidence was not found. These labels do not
replace real-world acceptance tests.

## The three Phase 5 stretch features

| Feature | Current code | Remaining scope |
| --- | --- | --- |
| FR19: offer recording when a meeting starts | Tools opt-in. `phase5/detection.ts` polls Zoom/Teams window titles, and `phase5/install.ts` posts a notification opening the normal consent flow. It never starts capture automatically. | Heuristic only: browser/Google Meet detection and dependable call-state integration are absent. Real Zoom/Teams detection and notification delivery need acceptance testing. |
| FR20: encrypted local storage | Tools can request Windows EFS for the profile on the next launch; `phase5/encryption.ts` encrypts and verifies current files. | Requires supported Windows/NTFS and certificate backup. Not SQLCipher, per-meeting keys or AES-GCM; exported copies are not covered. It does not satisfy roadmap SEC-07's proposed architecture. |
| FR21: decisions attached to CRM record | `phase5/crm.ts` sends reviewed decisions/actions to a loopback mock API with record ID, idempotency key, receipt validation and delivery status. | External URLs are explicitly rejected. Real CRM authentication, provider-specific record mapping, delivery and acceptance are pending. No external CRM was contacted. |

These features already have UI under Tools; they are not three completely absent
modules. Their broader production versions remain incomplete.

## Selected audio, library, bookmarks and AI improvements

| ID | Status | Evidence and remaining work |
| --- | --- | --- |
| AUD-08 | Partial | Device-change monitoring, mic-loss notice with continued remote capture, manual mic reselect/Pause/Resume, native meeting reconnect and measured source gaps exist (`audio/recording-capture.ts`, `audio/meeting-process-capture.ts`). Uniform automatic recovery across source/device paths and the unplug/default-output acceptance matrix remain. |
| AUD-09 | Partial | Worklet level/peak/full-scale counters, level meters and a clipping console warning exist. Sustained RMS/low-volume and clipping warnings in both setup and overlay are not complete. |
| AUD-10 | Partial | Offline echo filtering exists in `sidecar/dedup.py` and `sidecar/streaming.py`. The speaker/mic acceptance corpus, measured duplicate rate, and equivalent coverage across online/local paths remain unverified. |
| AUD-11 | Pending validation | Bounded queues and numeric diagnostics exist. No verified 20-minute plus two-hour soak evidence satisfying the document's crash/memory/gap targets was found. |
| AUD-13 | Partial | Native meeting capture suspends and reconnects on resume. Session-wide finalization/interrupted marking, resume-as-new-segment offer and low-battery warning are not complete. |
| LIB-03 | Partial | Library totals meetings and pending actions from SQLite. Aggregate recorded time and actual storage-used totals are missing. |
| BKM-01 | Partial | Bookmarks store independent exact `atMs` timestamps. `open-passage` currently falls back to nearby/final transcript text when no passage covers that time; a silence-safe preview is missing. |
| BKM-02 | Pending | No pending bookmark state or later transcript attachment workflow exists. |
| AI-02 | Partial | Provider-specific cloud disclosure, consent gating and persisted selection exist; Deepgram has separate audio disclosure/recording consent. A dedicated notes-provider consent event log and its complete acceptance evidence remain. The plan's “never audio” wording concerns cloud notes, not Deepgram speech. |
| AI-03 | Pending | No bundled llama.cpp runtime, on-demand hash-verified notes model flow or measured three-runtime spike report was found. Ollama's internal llama.cpp runner is not that feature. |
| AI-04 | Partial | Notes run after Stop; serialized jobs, recording-priority abort/defer, chunk checkpoints and visible progress exist. A CPU/RAM admission guard and a direct user-facing cancel-notes action are missing. Slow CPU Ollama calls/timeouts remain an observed reliability issue. |
| AI-06 | Implemented core | Transcription, recording and Library work without Ollama; notes providers are behind an interface and can use configured cloud providers. Local notes still require Ollama, as disclosed. No bundled local replacement runtime is claimed. |

## Whole security section

| ID | Status | Evidence and remaining work |
| --- | --- | --- |
| SEC-01 | Partial | Sandboxed isolated renderers, Node integration off, CSP, navigation/new-window blocking and capture permission checks exist. Package fuses/ASAR integrity configuration and a complete packaged hardening gate are missing. |
| SEC-02 | Implemented core | Named preload functions, Zod payload schemas and sender-frame checks exist in main/preload handlers with regression tests. This is not a certification that every handler has had an independent security audit. |
| SEC-03 | Implemented core | Local sidecar uses loopback WebSocket, random port and rotated random token; the token is not placed in argv/URL. Protocol/authentication tests exist. This is the document's permitted TCP alternative. |
| SEC-04 | Implemented core | Parameterized value queries and ID-derived managed file paths, traversal/deletion checks and tests exist. Dynamic internal table names are not user-supplied SQL. |
| SEC-05 | Partial | Optional speech diagnostics are numeric and bounded. A general rotated/capped application logging system and a demonstrated post-session sensitive-log scan are missing. |
| SEC-06 | Implemented core; scan pending | Deepgram/cloud keys use Windows safeStorage with guarded key access. The requested release secret scan and sample-log/export acceptance still need to be performed. |
| SEC-07 | Pending document design | EFS is a platform-level alternative. The proposed safeStorage master key, per-meeting keys, SQLCipher, AES-256-GCM audio and key-based deletion are not implemented. |
| SEC-08 | Partial | Managed meeting audio/spools are included in deletion and live spool roots are under the profile. The document's single temp directory plus comprehensive startup/stop residue proof is not complete. |
| SEC-09 | Partial | Lockfiles and some bundled font/native licenses exist. Complete model/dependency license inventory, SBOM and reviewed dependency-audit results are missing. |
| SEC-10 | Partial | README documents unsigned packaging; no updater is configured. A complete version/About surface and explicit manual-update policy/release gate remain. |
| SEC-11 | Implemented core | Allowlisted cloud origins/endpoints, HTTPS, timeouts, redirect rejection and provider consent policies exist (`network-guard.ts`, provider HTTP adapters). Loopback Ollama/mock CRM intentionally use local HTTP. |
| SEC-12 | Pending review | Recording disclosures and privacy text exist. No evidence of the requested external consent/data-protection review was found. No legal-compliance claim is made. |

## Whole data lifecycle section

| ID | Status | Evidence and remaining work |
| --- | --- | --- |
| DAT-01 | Pending | No off-by-default N-day retention setting, preview, startup and daily sweeps. |
| DAT-02 | Partial | Storage location/free-space warnings exist. Actual disk-used breakdown for audio, database and models in Settings and Library is missing. |
| DAT-03 | Pending | No delete-audio-only workflow retaining transcript/notes with an unavailable-audio state. |
| DAT-04 | Implemented core | `delete-meeting.ts` handles rows/search, managed files, consent, derived data, retries, checkpoint/VACUUM and residue checks. Your reported Phase 4 smoke run passed its fixture deletion/residue checks; arbitrary SSD forensic erasure is not promised. |
| DAT-05 | Pending | No typed-confirmation full-profile reset. Resetting hotkeys is not this feature. |
| DAT-06 | Pending | No user-data removal option configured for uninstall. |
| DAT-07 | Implemented | Delete confirmation states that exported/cloud copies remain and overwriting cannot guarantee erasure on SSD/synced storage. Help now repeats this limitation. |
| DAT-08 | Partial | Numbered schema migrations and per-meeting Markdown/PDF exports exist. Automatic pre-migration backup and export-all as Markdown plus JSON are missing. Notes edit-history snapshots are not database backups. |

## Errors, onboarding and Help

| ID | Status | Evidence and remaining work |
| --- | --- | --- |
| ERR-01 | Partial | Plain errors/recovery paths exist for permissions/devices, missing models, crashes, storage, shortcut conflicts, provider failures, backlog, recovery and export. A complete twelve-case forced-failure catalogue with verified recovery buttons is not complete. Low-space warning alone does not prove safe disk-full handling. |
| ERR-02 | Partial | Sidecar supervision/heartbeats, protocol deadlines, capture error callbacks and engine errors exist. A uniform capture-and-engine watchdog proving every indicator/tray changes within three seconds is not demonstrated. |
| ERR-03 | Implemented core | Interrupted-session marking/recovery, saved text preservation and notes requeue exist (`recovery.ts`, Library). Your Phase 4 fixture recovery check passed; sudden hardware/power-loss checks remain manual. |
| ONB-01 | Partial | Existing first-run welcome dialog and consent/setup flow; this change adds a reusable six-step manual onboarding guide. It does not add the requested real-check wizard, automated mic/system tests, storage/model checks or tracked step completion. |
| HLP-01 | Implemented in this change | Help sidebar page, searchable onboarding guide/FAQ, audio/mute/language/model, shortcuts, privacy, feature-limit and troubleshooting topics; internal links to relevant pages. User-run UI verification remains. |
| HLP-02 | Partial | Service/storage/shortcut readouts and opt-in diagnostic tools exist in separate places. A unified version/device/model/storage/registered-shortcut screen with a redacted Copy diagnostics action is missing. |

## Fallbacks: what changed last time

The new fallback added in the last long implementation is Deepgram → installed
multilingual Base. It covers failed connection/upload and mid-session cloud
failure. It shows a warning and warm-up state, keeps the capture and durable WAVs,
ignores late cloud events, buffers only the latest two seconds per source for
live inference, and stays local for the rest of that recording. Base must already
be installed. Warm-up captions can have gaps. Small refinement is registered
after Stop only when Small is installed; uncertain candidates still need review.

Other existing fallback/preservation paths are distinct:

- Native meeting-audio capture retries can fall back to all-system audio with a
  warning; unrelated application audio can then be captured.
- Failed refinement keeps live text and offers review/retry/use-live choices.
- Failed notes generation preserves saved transcript/notes. Missing providers
  can leave jobs pending; notes do not automatically switch providers.
- Ask Vinxa can show exact retrieved evidence when its answer provider is
  unavailable; it must not invent an answer without supporting evidence.
- The tray controls remain available when hotkey registration conflicts.

## What this change implements

Only Help and its sidebar/navigation styling and smoke assertions were added
here. Detection, EFS and mock CRM were inspected, not replaced or enabled on the
user's machine. No encryption conversion, external delivery or provider switch
was performed. The selected remaining roadmap items were not silently bundled
into this change.

## User-run validation

Quit the app, then run `pnpm typecheck`, `pnpm test` and `pnpm build`. After a
successful build run `pnpm smoke:ui`, then `pnpm dev`.

Open Help, search for mute/Deepgram/notes/encryption, test a no-results query,
expand FAQs, follow guide links and return to Help. Check the sidebar at minimum
window sizes and verify existing recording controls and Library navigation.
The updated smoke script expects seven sidebar entries and checks Help search.
