# Local transcription and speaker analysis

Settings → Local model library now includes:

- **Whisper large-v3**: multilingual saved-audio transcription, with word timestamps and beam size 5. Approximately 3 GB download; CPU processing can be much slower than recording duration.
- **Speaker diarization**: pyannote segmentation 3.0 ONNX plus CAMPPlus speaker embeddings, run through sherpa-onnx on CPU. Full-recording clustering detects speaker changes within the system channel and within a shared room microphone.

Downloads are explicit and fetch model files from Hugging Face or GitHub. Inference blocks network access and sends no audio or transcript to a service. Speaker assets use pinned SHA-256 hashes, and the archive installer extracts only the model and license. Packaged apps include the separate speaker runtime. Development environments provision it with `.venv/Scripts/python.exe scripts/setup-diarization.py`.

## Using it

1. Install both models from the library. Choose shared microphone mode when multiple people use the room microphone; personal microphone mode assumes one person.
2. With the normal two-stage workflow, Base captures live speech and Small refines it after Stop. Full-recording speaker analysis then runs before notes. Saved Small word timestamps are reused to produce a speaker-aligned transcript version without another inference pass.
3. For higher transcription accuracy on a saved meeting, choose **Whisper large-v3** beside **Enhance Transcript**, then run enhancement. It analyzes speakers before assigning recognized words. Original transcript versions remain available.
4. Review speaker names and corrections. Labels are anonymous voices, not identification of a person's real-world identity.

Live labels remain provisional; full-recording segmentation happens after recording. Mixed, tied, or uncovered words remain Unknown. Separate audio sources are clustered independently, so a voice appearing on both sources is not automatically merged. Overlapping speech is not audio separation, and no model guarantees 100% accuracy. Source quality, language, short responses, and similar voices affect results. Saved speaker analysis currently supports mono 16 kHz PCM and up to one hour per source.

## Implementation and validation

The saved-speaker path formerly assigned one embedding to each two-second window. It now detects turns across the recording, clusters them, and matches clean cluster embeddings against existing speaker names. It keeps cloud evidence and manual corrections, commits assignments transactionally, supports cancellation and undo, and caches completed source analysis for retry.

On December 4, 2026, the CPU worker detected **two speakers in four alternating turns** in a 12-second fixture assembled from the repository's pinned public SpeechBrain example clips. Both real-process integration tests passed, including stable returning speakers and correction/undo handling. Whisper large-v3 also transcribed that fixture offline into four segments and 30 timestamped words in about 73 seconds on this computer using two CPU threads. This is an integration check, not an accuracy benchmark on real meetings. Regression tests cover speaker changes inside a transcript segment, word alignment, large-v3 selection, failed analysis preserving prior labels, and fixed-file model installation.

Model references: [sherpa-onnx diarization](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/index.html), [segmentation assets](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models), [faster-whisper large-v3](https://huggingface.co/Systran/faster-whisper-large-v3).
