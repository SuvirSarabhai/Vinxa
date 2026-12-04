# Install transcription models in Settings

Open Settings → Transcription → Local model library. Download Tiny English, Base English, Base multilingual, Small multilingual or Medium multilingual. The installer shows its current stage, supports Cancel and Retry, and refreshes installed-model availability automatically. Downloading does not activate a model: select it under Recognition preferences and save. Two-stage mode requires Base multilingual and Small.

Each model has an information button with guidance on language support, speed, relative accuracy and processing needs. Hover, focus or click to read it; Escape dismisses it. Guidance is based on the [Whisper model comparison](https://github.com/openai/whisper#available-models-and-languages), not a measured accuracy guarantee. Medium's approximate 1.53 GB download follows the [converted model repository](https://huggingface.co/Systran/faster-whisper-medium/tree/main). To use Medium for live transcription, turn off Base + Small mode, install Medium, select it and save. The automatic post-recording refinement model remains Small. Medium has not been downloaded or benchmarked as part of this change.

Only supported, fixed Systran repositories and model data filenames are requested. The isolated acquisition worker uses the existing Vinxa model cache and an explicit online environment; recording workers remain offline. No audio, transcripts or API keys are sent by the installer. Acquisition uses Hugging Face's [snapshot download API](https://huggingface.co/docs/huggingface_hub/package_reference/file_download). Internet and sufficient disk space are required. Progress is a stage/spinner, not an invented percentage. Cancelled downloads retain reusable cache files.

Settings → AI & Notes has a provider dropdown grouped into Local (Ollama) and Cloud (Groq, Claude, OpenAI). Choose the provider, enter a cloud key securely if needed, Load available models, select a model, Test Connection and Save Configuration. Ollama model installation continues to use Ollama; this transcription installer does not install LLMs or add unsupported providers.

## Verification

Implementation validation passed: typecheck, production build, 554 JavaScript tests (4 skipped), seven targeted Python installer/packaging tests, and the Settings UI smoke. The optional real-download UI test also passed Tiny download/cancel/retry and installed-cache refresh using an isolated test cache. No real cloud LLM requests were made for this change.

Run `pnpm typecheck`, `pnpm test`, `pnpm build` and `node scripts/smoke-settings.cjs`.

To additionally test a real Tiny download, cancellation and retry against an isolated cache:

```powershell
$env:VINXA_SMOKE_DOWNLOAD_MODEL = '1'
node scripts/smoke-settings.cjs
Remove-Item Env:VINXA_SMOKE_DOWNLOAD_MODEL
```

Python installer allowlist/incomplete-cache checks: `.\.venv\Scripts\python.exe -m pytest sidecar/test_install_model.py -q`.
