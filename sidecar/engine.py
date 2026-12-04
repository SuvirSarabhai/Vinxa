"""Reusable faster-whisper WAV engine. This module does not capture audio."""

from dataclasses import dataclass
from contextlib import ExitStack
import importlib
import os
from pathlib import Path
import shutil
from threading import Lock
from time import perf_counter

monotonic = perf_counter

from .audio_utils import read_wav, real_time_factor
from .local_agreement import Word, normalized
from .language_policy import restrict_languages
from .live_encoder import live_encoder_context, context_frames


class SpeechEngineError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Segment:
    text: str
    start_ms: int
    end_ms: int


@dataclass(frozen=True)
class Transcription:
    text: str
    segments: list[Segment]
    language: str
    language_probability: float | None
    audio_duration_seconds: float
    model_load_seconds: float
    inference_seconds: float
    rtf: float


@dataclass(frozen=True)
class WordInference:
    words: tuple[Word, ...]
    inference_seconds: float
    segments_seen: int = 0
    segments_filtered: int = 0
    words_outside_window: int = 0
    started_monotonic_seconds: float = 0
    completed_monotonic_seconds: float = 0
    encoder_seconds: float = 0
    decoder_seconds: float = 0
    alignment_seconds: float = 0
    encoder_calls: int = 0
    encoder_frames: int = 0


@dataclass(frozen=True)
class TextInference:
    text: str
    inference_seconds: float
    started_monotonic_seconds: float
    completed_monotonic_seconds: float
    language: str | None
    language_probability: float | None
    segments_filtered: int = 0


def model_cache(path: str | Path | None = None) -> Path:
    configured = path or os.environ.get("VINXA_MODEL_DIR")
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".cache"))
    target = Path(configured) if configured else base / "Vinxa" / "models"
    target = target.expanduser().resolve()
    repository = Path(__file__).resolve().parents[1]
    if target == repository or repository in target.parents:
        raise SpeechEngineError("INVALID_CACHE", "Model cache must be outside the repository")
    return target


class SpeechEngine:
    def __init__(self, model: str = "base.en", *, device: str = "cpu", compute_type: str = "int8",
                 cache_dir: str | Path | None = None, cpu_threads: int = 4,
                 local_files_only: bool = False, model_path: str | Path | None = None,
                 hotwords: str | None = None):
        if model not in ("base.en", "base", "small", "tiny.en", "medium", "large-v3"):
            raise ValueError("Supported models are base.en, base, small, medium, large-v3 and optional tiny.en")
        if cpu_threads < 1:
            raise ValueError("CPU thread count must be positive")
        self.model_name = model
        self.device = device
        self.compute_type = compute_type
        self.cache_dir = model_cache(cache_dir)
        self.cpu_threads = cpu_threads
        self.encoder_context_seconds = float(os.environ.get('VINXA_ENCODER_CONTEXT_SECONDS', '6'))
        context_frames(1, self.encoder_context_seconds)  # Validate before loading native code.
        # Short, optional vocabulary hints, never transcript substitutions.
        # Keep personal names out of logs and bound decoder prompt overhead.
        hints = os.environ.get('VINXA_SPEECH_HOTWORDS', '') if hotwords is None else hotwords
        if not isinstance(hints, str) or len(hints) > 200 or '\x00' in hints:
            raise ValueError('Speech vocabulary hints must contain at most 200 characters')
        self.hotwords = ' '.join(hints.split()) or None
        self.local_files_only = local_files_only
        self.model_path = Path(model_path).expanduser() if model_path else None
        self.model_load_seconds = 0.0
        self._model = None
        self._lock = Lock()

    def load(self) -> None:
        with self._lock:
            self._load()

    def _load(self) -> None:
        if self._model is not None:
            return
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise SpeechEngineError("CACHE_UNAVAILABLE", "Cannot create or access the model cache") from error
        if self.model_path is not None:
            if not self.model_path.is_dir() or not (self.model_path / "model.bin").is_file():
                raise SpeechEngineError("MODEL_MISSING", "Local model directory or model.bin is missing")
            identifier = str(self.model_path)
        else:
            identifier = self.model_name
            cached = self.cache_dir / f"models--Systran--faster-whisper-{self.model_name}" / "snapshots"
            if not self.local_files_only and not cached.exists():
                estimated_bytes = {"tiny.en": 100, "base.en": 200, "base": 200, "small": 600,
                                   "medium": 2000, "large-v3": 4000}[self.model_name] * 1024 * 1024
                try:
                    free_space = shutil.disk_usage(self.cache_dir).free
                except OSError as error:
                    raise SpeechEngineError("CACHE_UNAVAILABLE", "Cannot check free space on model cache disk") from error
                if free_space < estimated_bytes:
                    raise SpeechEngineError("DISK_SPACE", "Insufficient free space for the first model download")
        started = perf_counter()
        try:
            whisper = importlib.import_module("faster_whisper")
            self._model = whisper.WhisperModel(identifier, device=self.device, compute_type=self.compute_type,
                                             cpu_threads=self.cpu_threads, download_root=str(self.cache_dir),
                                             local_files_only=self.local_files_only, num_workers=1)
        except ImportError as error:
            raise SpeechEngineError("DEPENDENCY_MISSING", "Install the Phase 1 Python dependencies") from error
        except Exception as error:
            code = "MODEL_UNAVAILABLE" if self.local_files_only else "MODEL_LOAD_FAILED"
            raise SpeechEngineError(code, "Model could not load; check cache integrity, connectivity, disk space and runtime libraries") from error
        self.model_load_seconds = perf_counter() - started

    def transcribe(self, wav_path: str | Path, *, language: str | None = None, beam_size: int = 5,
                   use_hotwords: bool = False, vad_filter: bool = False) -> Transcription:
        audio = read_wav(wav_path)
        if beam_size < 1:
            raise ValueError("Beam size must be positive")
        with self._lock, ExitStack() as policies:
            self._load()
            started = perf_counter()
            try:
                hinglish = language == 'en-hi'
                if hinglish:
                    if self.model_name.endswith('.en'):
                        raise ValueError('Hinglish requires a multilingual model')
                    policies.enter_context(restrict_languages(self._model, ('en', 'hi')))
                iterator, info = self._model.transcribe(audio.samples, language='en' if hinglish else language, beam_size=beam_size,
                                                       task="transcribe", multilingual=hinglish,
                                                       vad_filter=vad_filter, condition_on_previous_text=False,
                                                       **({'hotwords': self.hotwords} if use_hotwords and self.hotwords else {}))
                segments = [Segment(segment.text.strip(), round(segment.start * 1000), round(segment.end * 1000))
                            for segment in iterator]
            except Exception as error:
                raise SpeechEngineError("INFERENCE_FAILED", "Local transcription failed") from error
            elapsed = perf_counter() - started
        lang_prob = float(info.language_probability) if not hinglish and getattr(info, "language_probability", None) is not None else None
        return Transcription(" ".join(segment.text for segment in segments), segments, 'en-hi' if hinglish else getattr(info, "language", language or "en"),
                             lang_prob, audio.duration_seconds, self.model_load_seconds,
                             elapsed, real_time_factor(elapsed, audio.duration_seconds))

    def transcribe_samples(self, samples, *, language="en", beam_size=1, offset=0, on_progress=None) -> WordInference:
        """Bounded in-memory inference; the existing WAV API remains unchanged."""
        import logging
        import numpy as np
        audio = np.asarray(samples, dtype=np.float32)
        if audio.ndim != 1 or not 0 < len(audio) <= 480000 or not np.isfinite(audio).all() or np.max(np.abs(audio)) > 1:
            raise SpeechEngineError("INVALID_AUDIO", "Expected bounded finite 16 kHz mono samples")
        if not isinstance(offset, int) or offset < 0 or not 1 <= beam_size <= 5:
            raise SpeechEngineError("INVALID_AUDIO", "Invalid inference options")
        quiet = float(np.sqrt(np.mean(audio.astype(np.float64) ** 2))) < 0.003
        library_logger = logging.getLogger("faster_whisper")
        library_logger.setLevel(logging.ERROR)
        library_logger.propagate = False
        with self._lock, ExitStack() as policies:
            self._load()
            started = perf_counter()
            started_monotonic = monotonic()
            try:
                metrics = policies.enter_context(live_encoder_context(
                    self._model, len(audio), self.encoder_context_seconds))
                hinglish = language == 'en-hi'
                if hinglish:
                    if self.model_name.endswith('.en'):
                        raise ValueError('Hinglish requires a multilingual model')
                    policies.enter_context(restrict_languages(self._model, ('en', 'hi')))
                automatic = (language is None or hinglish) and not self.model_name.endswith(".en")
                segments, _ = self._model.transcribe(
                    # A seed language skips faster-whisper's separate initial
                    # detect_language encoder pass. multilingual=True replaces
                    # the seed from this segment's encoder output BEFORE decode.
                    # It is not a fixed English hint and does not translate.
                    audio, language="en" if automatic else language, beam_size=beam_size, word_timestamps=True,
                    task="transcribe", multilingual=automatic,
                    **({'hotwords': self.hotwords} if self.hotwords and not quiet else {}),
                    condition_on_previous_text=False, vad_filter=False, temperature=0.0,
                    no_speech_threshold=0.6, log_prob_threshold=-1.0, compression_ratio_threshold=2.4,
                    hallucination_silence_threshold=1.0)
                words = []
                segments_seen = segments_filtered = words_outside_window = 0
                for segment in segments:
                    segments_seen += 1
                    if (getattr(segment, "avg_logprob", 0) < -1.0 or
                            (getattr(segment, "no_speech_prob", 0) >= 0.6 and getattr(segment, "avg_logprob", 0) < -0.5) or
                            getattr(segment, "compression_ratio", 1) > 2.4):
                        segments_filtered += 1
                        continue
                    if quiet and normalized(segment.text) in {"thankyouforwatching", "thanksforwatching", "subscribe"}:
                        segments_filtered += 1
                        continue
                    previous_count = len(words)
                    for word in segment.words or []:
                        start, end = round(word.start * 16000), round(word.end * 16000)
                        # Word timestamps are quantized and can slightly exceed
                        # a live window's right edge. Retain the observed portion
                        # rather than losing the first hypothesis entirely.
                        if 0 <= start < len(audio) < end <= len(audio) + 1280:
                            end = len(audio)
                        if 0 <= start < end <= len(audio) and word.word.strip():
                            words.append(Word(word.word, offset + start, offset + end))
                        else:
                            words_outside_window += 1
                    # A lazy generator can yield useful text and then spend
                    # seconds decoding another tail. Publish a copy now; the
                    # caller alone decides when the completed result is final.
                    if on_progress is not None and len(words) > previous_count:
                        on_progress(WordInference(tuple(words), perf_counter() - started,
                            segments_seen, segments_filtered, words_outside_window,
                            started_monotonic, monotonic(), metrics.encoder_seconds,
                            metrics.decoder_seconds, metrics.alignment_seconds,
                            metrics.encoder_calls, metrics.encoder_frames))
            except Exception as error:
                raise SpeechEngineError("INFERENCE_FAILED", "Local word inference failed") from error
            return WordInference(tuple(words), perf_counter() - started, segments_seen, segments_filtered, words_outside_window,
                                 started_monotonic, monotonic(), metrics.encoder_seconds, metrics.decoder_seconds,
                                 metrics.alignment_seconds, metrics.encoder_calls, metrics.encoder_frames)

    def transcribe_live(self, samples, *, language='en') -> TextInference:
        """Decode one disjoint live chunk. Bounds are capture bounds, not word alignment.

        Small refinement still uses transcribe_samples and aligned word times.
        The upstream Silero gate supplies VAD; running a second VAD here would
        change the timeline and charge the CPU for the same filtering twice.
        """
        import numpy as np
        audio = np.asarray(samples, dtype=np.float32)
        if audio.ndim != 1 or not 0 < len(audio) <= 160000 or not np.isfinite(audio).all() or np.max(np.abs(audio)) > 1:
            raise SpeechEngineError('INVALID_AUDIO', 'Expected bounded 16 kHz mono live audio')
        quiet = float(np.sqrt(np.mean(audio.astype(np.float64) ** 2))) < .003
        with self._lock, ExitStack() as policies:
            self._load()
            started = monotonic()
            try:
                policies.enter_context(live_encoder_context(self._model, len(audio), self.encoder_context_seconds))
                hinglish = language == 'en-hi'
                if hinglish:
                    if self.model_name.endswith('.en'):
                        raise ValueError('Hinglish requires a multilingual model')
                    policies.enter_context(restrict_languages(self._model, ('en', 'hi')))
                automatic = (hinglish or language is None) and not self.model_name.endswith('.en')
                iterator, info = self._model.transcribe(audio, language='en' if automatic else language,
                    task='transcribe', multilingual=automatic, beam_size=1, temperature=0.0,
                    condition_on_previous_text=False, without_timestamps=True, word_timestamps=False,
                    vad_filter=False, hotwords=None if quiet else self.hotwords,
                    no_speech_threshold=0.6, log_prob_threshold=-1.0, compression_ratio_threshold=2.4)
                text, filtered = [], 0
                for segment in iterator:
                    if (getattr(segment, 'avg_logprob', 0) < -1.0 or
                        (getattr(segment, 'no_speech_prob', 0) >= .6 and getattr(segment, 'avg_logprob', 0) < -.5) or
                        getattr(segment, 'compression_ratio', 1) > 2.4):
                        filtered += 1
                    elif quiet and normalized(segment.text) in {'thankyouforwatching', 'thanksforwatching', 'subscribe'}:
                        filtered += 1
                    elif segment.text.strip():
                        text.append(segment.text.strip())
                completed = monotonic()
                # Hinglish detection is per segment; the seed's probability is
                # not evidence of the language actually used by every segment.
                return TextInference(' '.join(text), completed - started, started, completed,
                    'en-hi' if hinglish else getattr(info, 'language', language),
                    None if automatic else getattr(info, 'language_probability', None), filtered)
            except Exception as error:
                raise SpeechEngineError('INFERENCE_FAILED', 'Local live text inference failed') from error

    def warmup(self, *, language="en"):
        import numpy as np
        from faster_whisper.tokenizer import Tokenizer
        self.load()
        # Silence transcription may skip alignment entirely. Explicitly warm
        # the encoder, language head, decoder and alignment before readiness.
        # Synthetic tokens are discarded; no microphone or reference audio.
        with self._lock, live_encoder_context(self._model, 96000, self.encoder_context_seconds):
            try:
                features = self._model.feature_extractor(np.zeros(96000, dtype=np.float32))
                encoded = self._model.encode(features)
                multilingual = self._model.model.is_multilingual
                if multilingual and language in (None, 'en-hi'):
                    self._model.model.detect_language(encoded)
                languages = ('en', 'hi') if multilingual and language == 'en-hi' else (language or 'en',)
                for selected in languages:
                    tokenizer = Tokenizer(self._model.hf_tokenizer, multilingual=multilingual,
                                          task='transcribe', language=selected)
                    prompt = list(tokenizer.sot_sequence)
                    self._model.model.generate(encoded, [prompt], beam_size=1,
                                               max_length=len(prompt) + 2, suppress_blank=True)
                    # Known synthetic token forces the same word alignment path
                    # even if native generation on silence returns no words.
                    if os.environ.get('VINXA_LIVE_TEXT_ONLY') != '1':
                        self._model.find_alignment(tokenizer, [tokenizer.encode(' hello')], encoded, num_frames=600)
            except Exception as error:
                raise SpeechEngineError('WARMUP_FAILED', 'Speech encoder, decoder or alignment warmup failed') from error
