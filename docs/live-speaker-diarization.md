# Live CPU speaker attribution

Vinxa now runs a separate local speaker worker during recording. Its input is a copy of the existing 16 kHz microphone or system PCM callback. The audio capture, transcription model, sidecar protocol, recognized text, and final transcript write path remain unchanged. The worker has one outstanding two-second window and at most two queued windows. If it falls behind or exits, speaker evidence is dropped and the original audio and transcription continue. A separate Silero VAD instance gates speech. 3D-Speaker CAM++ produces embeddings, which a meeting-level cosine registry associates with stable `spk-<uuid>` IDs. Short, ambiguous, mixed, or silent windows stay `Unknown`. Two overlapping voices are not separated; a dominant voice may be chosen when the model cannot resolve overlap.

Setup asks whether the microphone is personal or shared. A personal microphone is labelled `You` without speaker inference. A shared room microphone and the separate system stream use the same CPU worker, regardless of network state or transcription provider. The worker never reads Deepgram speaker IDs. This checkout has no Deepgram implementation, so online Deepgram behavior could not be tested here.

Evidence is stored as timestamped turns and aligned to existing transcript segments by temporal overlap. The segment text, ID, source, and timestamps are never changed. Assignments, confidence, and tentative or confirmed state are separate records. The Transcript tab supports speaker rename, merge, segment correction, and undo. Manual corrections survive later inference. Speaker names and assignments persist when reopening a meeting. The saved-audio refinement button replays the same local worker and can be undone. It is optional and limited to one hour per source. The older optional clustering path remains for older meetings; newly recorded diarized meetings use the same worker for refinement.

## Install and run

From the repository root, run `.venv\Scripts\python.exe scripts\setup-diarization.py` once on Windows. It places a pinned 3D-Speaker model, dedicated VAD copy, and Python packages under `%LOCALAPPDATA%\Vinxa\diarization`. The existing speech environment is only used to launch setup; its packages are not upgraded. The model download is verified by SHA-256. Runtime inference is CPU-only and network disabled. If setup is missing, the app reports speaker attribution unavailable while recording and transcription continue.

For a packaged distribution, run setup on the Windows build machine before `pnpm package:win`. Packaging freezes a separate speaker executable and includes its pinned model and dedicated VAD under the app's `diarization` resources. The installed app launches this bundled worker without Python, a model download, or setup on the target machine. The speech runtime is built separately and is unaffected. A source checkout still uses the `%LOCALAPPDATA%\Vinxa\diarization` installation.

## Benchmarks and limits

Machine: Intel Core i7-13620H, 16 logical CPUs, 15.64 GiB RAM, Windows build 26300. We compared WeSpeaker ResNet34, 3D-Speaker CAM++, and an ONNX export of SpeechBrain ECAPA with two short [SpeechBrain public examples](https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb). The source models are linked in the [machine-readable report](benchmarks/diarization-2026-12-02.json). All three separated the two example voices, but this is **not** a diarization error rate or a multilingual meeting accuracy test.

| Candidate | Mean inference for 2 s window beside ASR | Peak RSS | Result on public pair |
| --- | ---: | ---: | --- |
| WeSpeaker ResNet34 | 225.6 ms | 97.3 MiB | Separated |
| 3D-Speaker CAM++ | 84.4 ms | 108.4 MiB | Separated |
| SpeechBrain ECAPA | 783.2 ms | 194.0 MiB | Separated |

The production worker replay with continuous existing ASR achieved maximum attribution age 2.20 s over eight windows, zero dropped windows, peak worker RSS 119.2 MiB, and about 3% of one CPU core over the paced run. The idle replay maximum was 2.16 s. An earlier, unoptimized run under contention reached 4.78 s; the 2–4 s goal is workload dependent, not guaranteed. The replay used a returning-speaker sequence plus a synthetic mixed window and noise. It did not include annotated Indian English or Hindi-English meetings, real echo or interruptions, hardware Wi-Fi switching, long capture sessions, or a minimum-spec Windows device. No ground-truth diarization error rate can be claimed from these samples.

The existing `base.en` engine produced identical recognized words and timestamps in 68 repeated runs while the final speaker worker was active. The diarization tests cover worker restart, queue bounds, saved-audio refinement, and undo. Hashes of 66 pre-existing transcription, capture, and sidecar files match the pre-task working-tree snapshot. Reproduce candidate measurements with `scripts\prepare-diarization-benchmarks.py` and `python -m harness.benchmark_diarization --speech-load`; replay the production worker beside ASR with `python -m harness.validate_live_diarization --mode speech`. The benchmark JSON retains raw metrics and sample hashes.
