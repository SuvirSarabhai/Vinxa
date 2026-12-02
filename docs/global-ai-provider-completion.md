# Global AI Provider Selection

Implemented on `navya`, December 3, 2026. Prepared for publishing following the user's subsequent push request.

## Behavior

Settings has one **AI Provider** selector: Ollama (Local), Groq (Cloud), Claude (Cloud), and OpenAI (Cloud). The selected provider, model and credential are shared by Summary, Notes, Decisions and Actions, including individual section regeneration. The generation interface shows the provider/model that future requests will use.

`AIProcessingOrchestrator` resolves one immutable configuration for a generation job. Existing prompts, evidence references, grounding, chunk consolidation, output validation, editing rules and save behavior remain in the shared insights pipeline. Existing Ollama and OpenAI adapters are reused; Groq uses JSON chat completions and Claude uses a forced structured tool response. Requests never fall back to a different provider. Changing configuration during a job stops that job before another request or save can use the stale configuration; previously saved insights remain available.

Saving a provider configuration does not queue regeneration of completed meetings. Future generation and explicitly requested regeneration read the new selection. The model and separate encrypted credential for each provider survive restarts. Legacy Ollama/OpenAI insight settings are read when no global configuration has been saved yet. The legacy Ask Vinxa configuration remains separate.

## Credentials and onboarding

Cloud onboarding offers the requested Yes/No API-key question and fixed official key-creation links. Keys are entered/pasted into a native Windows Forms masked text box, outside React, and returned over a private pipe to Electron main. The renderer sends commands, provider/model selection and consent; it receives only configuration/status flags.

Draft credentials expire after five minutes; draft references are cleared on expiry and shutdown. Test Connection exercises a small structured-generation request with synthetic content and no meeting transcript. Save Configuration requires a recent successful test of the exact provider, model, consent and key. Keys are encrypted using Electron `safeStorage` before database storage. Replacement, removal, secure-storage failure, decryption failure and rejected authentication are handled without returning or logging raw keys. Removing a meeting-insights OpenAI key does not delete an existing credential used separately by Ask Vinxa.

Cloud model catalogs are fetched with the selected provider's credentials; Claude catalogs support bounded pagination. Ollama checks its fixed loopback endpoint, lists downloaded local models, excludes remote aliases, and reports missing models or an unavailable service with installation/startup guidance. Connection testing confirms structured generation support before a configuration is saved.

The UI identifies local/cloud processing, requests transcript-sharing consent for cloud insights, explains separate API access/billing versus consumer subscriptions, and states the limited scope of this setting. The main network guard permits only fixed provider origins and generation/catalog paths, selected-provider consent for generation, and explicitly requested configuration probes. Renderer cloud requests remain blocked; redirects are rejected.

## Verification

| Acceptance criterion | Evidence |
| --- | --- |
| One global selector; no section selectors | Packaged React UI has exactly one provider selector with four options; old Notes provider controls removed. |
| Ollama, Groq, Claude and OpenAI generate all four sections | HTTP-mocked integration tests run each real adapter through the existing validated pipeline for all sections together and each section separately, checking populated results, destination, model and authentication headers. |
| Correct credentials/model | Separate vault profiles; exact tested-selection fingerprint required to save; adapter HTTP assertions and packaged configuration flow. |
| Persistence across restart | Real SQLite reopen tests and packaged application restart with saved provider/model and non-secret credential status. |
| Secure keys | Packaged Windows test enters synthetic keys through each real masked native dialog, saves using real Windows `safeStorage`, verifies no plaintext in settings rows or renderer views, and removes a stored key. Unit tests cover atomic encryption failure and unreadable credentials. |
| Invalid keys and connection failures | Tests cover HTTP 401, rate limiting, server failure, network failure, timeout, malformed output, expired tests/drafts, missing Ollama models and unavailable service. |
| Changes affect future generation | Configuration changes leave saved meeting data unchanged; stale orchestrator requests fail; a subsequent request uses the new provider. Packaged configuration switching does not regenerate the seeded meeting. |
| Failed regeneration preserves saved insights | Unit tests and packaged rejected-auth regeneration preserve summary, notes, decisions, action IDs/status and transcript. No provider fallback. |
| Existing recording/transcription/diarization/export | Existing regression suite passes. Real Electron phase-3 smoke passes Library edits, persisted transcript/speaker/action data, separate WAVs, restart and failed-regeneration retention. No production changes to those subsystems. |

Commands/results:

- `pnpm typecheck` — passed.
- `pnpm test` with default parallelism was interrupted after unrelated tests timed out under resource contention. `pnpm exec vitest run --maxWorkers=2 --reporter=dot` — **418 passed, four existing skips**. Log: `tmp/ai-provider-tests.log`.
- After the final catalog pagination and guard changes, `pnpm exec vitest run src/main/insights/ai-provider.test.ts src/main/network-guard.test.ts --maxWorkers=2` — **22 passed**, including the additional pagination test.
- `pnpm build` — passed.
- `pnpm exec electron-builder --win --x64 --dir --config.directories.output=release/ai-provider` — passed; unsigned Windows x64 unpacked application at `release/ai-provider/win-unpacked/Vinxa Desktop.exe`.
- `node scripts/smoke-ai-provider.cjs "release/ai-provider/win-unpacked/Vinxa Desktop.exe"` — passed with real packaged main/preload/React, native masked dialogs, Windows encryption, SQLite, application restart and synthetic provider transports. Report/screenshot: `tmp/ai-provider-smoke/packaged/`.
- `node scripts/smoke-phase3.cjs` — passed. Report: `release/phase3-ui/report.json`.
- `git diff --check` — passed.

Twelve pre-existing file diffs were compared with the initial snapshot and preserved exactly. The existing large-v3 speech option remains in the two files also touched by this task (`NotesSettings.tsx` and shared meeting types). Validation used `navya` atop `91bd0cf`. These earlier speech changes are preserved in the working tree and excluded from the AI provider commit.

## Validation limits

No real cloud API key was supplied, and Ollama was not responding before the test. Generation and provider catalogs were validated with synthetic HTTP responses, including a temporary loopback Ollama fixture. The packaged checks validate integration behavior, credential isolation and Windows behavior; they do **not** establish live model quality, real cloud account entitlement, provider uptime or billing behavior. Physical audio capture and model transcription performance were not re-benchmarked for this task.

## API references

- [Groq API reference](https://console.groq.com/docs/api-reference): model catalog and JSON chat completions.
- [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create), [tool definitions](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools), [model catalog](https://platform.claude.com/docs/en/api/models/list), and [versioning](https://platform.claude.com/docs/en/api/versioning): structured tool output, catalog pagination, and explicit stable API version.
- [OpenAI model catalog](https://developers.openai.com/api/reference/resources/models/methods/list): authenticated model discovery. The existing Responses integration is reused.
