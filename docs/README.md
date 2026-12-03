# Project Documentation

[Release policy](release-policy.md) documents unsigned/manual updates and explicit
uninstall data removal. [Privacy review checklist](privacy-review-checklist.md)
records the external review gate without claiming that review has occurred.

[Selected improvement status](selected-improvements-status-2026-12-03.md) maps
the chosen roadmap IDs to current code, missing work and acceptance limits,
including Help, Phase 5 stretch features and fallback behaviour.

[Transcription fallback and processing progress](transcription-fallback-and-progress.md)
covers the new sidebar pages, automatic local Base fallback, progress indicators,
and user-run acceptance checks.

[Local integration after the latest pull](local-integration-2026-12-03.md) covers
meeting-app capture, microphone mute in Deepgram mode, AI-provider setup, and
user-run validation commands.

[Online Deepgram / Offline speech setup and acceptance checks](deepgram-online-mode.md)

[Live pipeline implementation and user-run acceptance checks](live-pipeline-implementation-2026-12-02.md)
documents text-only base captions, cold-start capture, the output-monitor fix,
resumable post-processing, and the aligned/text-only replay benchmark.

[Latest local integration and Ollama setup](local-integration-2026-12-02.md)
records the pulled intelligence/diarization features and remaining user-run checks.

[Section 3.4 meeting intelligence and Ask Vinxa](meeting-intelligence.md)
describes editable notes, citations, review, regeneration, safe answers and
the annotated quality evaluator.

[Phase 5 setup and acceptance](phase5.md), [architecture](architecture.md), and
[privacy and consent](privacy-and-consent.md) describe the optional tools and
their prerequisites. Sidebar navigation opens Tools inside the main workspace;
the existing colour palette and fonts are preserved.

[Stitch frontend assessment, integration and verification](stitch-frontend-integration.md)
describes the new React UI, imported design reference, automated desktop checks,
real speech test with synthetic input, and remaining hardware checks.

Keep project evidence here, without committing recordings, downloaded models, API keys, or personally identifiable transcript data.

[Current selected-roadmap implementation and feature-by-feature testing](roadmap-implementation-and-tests.md)
includes Salesforce setup, Ollama-only notes, local/Deepgram diarization checks,
retention/reset acceptance and the explicit remaining encryption/review gaps.

[4 December fixes and executed test/build results](validation-fixes-2026-12-04.md)
records the follow-up verification of the reported failures.

[Main integration and dependency remediation](main-integration-and-security-2026-12-04.md)
records the combined-branch migration, patched build dependencies and executed
integration checks.

Planned documents:

- `PRD.md` - target user, moment, non-goals, success measures, and mentor sign-off.
- `architecture.md` - capture-to-storage flow, process boundaries, ports, and trust boundaries.
- `privacy-and-consent.md` - capture disclosure, recording indicators, deletion limits, and cloud-note opt-in wording.
- `latency-and-accuracy.md` - model selection, harness figures, known failures, and fixes.
- `demo-script.md` - three-minute product story plus offline and failure fallbacks.

Every factual performance claim in the README or demo should link to a dated harness result in this directory.

For the current connection between Developer A's UI and Developer B's speech
service, see [local Phase 2 integration and user-run checks](phase2-local-integration.md).

[Phase 2 completion checklist](phase2-completion-checklist.md) separates finished
code from the remaining user-run build, packaged-runtime, and real-call checks.

