# Local integration after the main pull

Inspected checkout: `5c524ed` (main PR #10), following `54f4d80` (two-model
transcription). The pull includes editable summary/discussion notes, grounded
decisions/actions, section regeneration and undo, review status, safe Markdown,
provider-backed Ask Vinxa, and live local speaker attribution. The existing
base-live/small-after-Stop workflow and bounded live caption queue remain.

The integration follow-up places Ask Vinxa in the notes/refinement CPU queue.
Questions are serialized with background generation and cancelled before a new
recording. Cancellation reaches provider availability and generation requests;
late answers are rejected. Shutdown cancels background work before waiting for
tools to close and keeps SQLite open until they settle. Regression tests were
added for serialization, cancellation, shutdown and late answers.

## Local setup findings

- Existing profile is at schema version 6 from the two-model branch. The pulled
  migration includes the version-6 collision repair and later migrations for
  intelligence and diarization. It is applied on app launch; no live profile
  migration or recording edits were performed during inspection.
- Saved speech: Hinglish, multilingual base, hotwords `Navya, Suvir, Aniket`, VAD
  0.5/0.35. Two-model mode defaults to enabled for this older settings file.
- Saved notes: Ollama, `llama3:latest`, cloud disabled, 6000 characters per chunk,
  300-second timeout. The new notes-language field defaults to English.
- Ollama executable and local Llama manifest exist, but GET `/api/tags` on
  `http://127.0.0.1:11434` was unreachable. Actual model readiness is unverified.
- New `react-markdown` and `remark-gfm` dependencies are absent in node_modules.
- Optional live diarization runtime is absent. Setup uses dedicated packages and
  a model under `%LOCALAPPDATA%\Vinxa\diarization`; it does not upgrade the speech
  environment. Without setup, recording continues with unavailable/Unknown
  speaker attribution as appropriate.

## User-run setup and checks

Quit Vinxa from the tray. Install the pulled JavaScript dependencies:

```powershell
pnpm install --frozen-lockfile
```

For live speaker attribution, run the setup once. It installs dedicated packages,
downloads the speaker model and probes the speaker runtime:

```powershell
.\.venv\Scripts\python.exe scripts\setup-diarization.py
```

Open the installed Ollama application, or run this in a separate PowerShell
window and leave it running:

```powershell
ollama serve
```

In the Vinxa terminal, confirm the local service and model:

```powershell
ollama list
```

If `llama3:latest` is missing, obtain it with `ollama pull llama3:latest`. The
interactive `ollama run` command is not required: Vinxa uses Ollama's HTTP API.
If the port is already occupied by Ollama, use that running instance.

Run these individually and stop on failure:

```powershell
pnpm typecheck
pnpm test
.\.venv\Scripts\python.exe -m pytest sidecar harness -q
pnpm build
pnpm dev
```

In Settings → Meeting notes, confirm Ollama and `llama3:latest`; save settings.
Stop a recording and let small refinement finish, then notes generate
automatically. For previously pending notes use Retry pending notes, or open a
completed meeting and choose Generate/Regenerate. Failed refinement requires
Retry refinement or an explicit Use live transcript choice before notes.

Verify summary/discussion edits and undo, section regeneration, citations,
speaker labels/rename/correction, search/export and a question scoped to the
meeting. Start another recording during a question to check cancellation and
recording priority. Quit with queued work to check prompt cleanup and restart.

Only source inspection, read-only local setup checks and `git diff --check` were
performed by the agent. Dependencies, model setup, tests, builds, migrations and
real inference remain for the user to run. No hardware accuracy/latency claim.
