from types import SimpleNamespace
from unittest.mock import Mock
import sys

import numpy as np
import pytest

from sidecar.engine import SpeechEngine, SpeechEngineError


def prepare_warmup_backend(backend, monkeypatch):
    backend.feature_extractor.return_value = np.zeros((80, 3000), np.float32)
    backend.model.is_multilingual = True
    class Tokenizer:
        def __init__(self, *args, **kwargs):
            self.sot_sequence = [1, 2, 3]
        def encode(self, text):
            return [4]
    monkeypatch.setitem(sys.modules, 'faster_whisper.tokenizer', SimpleNamespace(Tokenizer=Tokenizer))


def test_word_inference_model_reuse_quality_filters_and_warmup(tmp_path, monkeypatch):
    backend = Mock()
    word = SimpleNamespace(word=" scripted", start=0.1, end=0.2)
    segment = SimpleNamespace(text="scripted", words=[word], no_speech_prob=0.1, avg_logprob=-0.1, compression_ratio=1)
    backend.transcribe.side_effect = lambda *a, **kw: (iter([segment]), SimpleNamespace())
    constructor = Mock(return_value=backend)
    monkeypatch.setattr("sidecar.engine.importlib.import_module", lambda _: SimpleNamespace(WhisperModel=constructor))
    engine = SpeechEngine(cache_dir=tmp_path / "model")
    result = engine.transcribe_samples(np.ones(16000, np.float32) * 0.1, offset=16000)
    assert result.words[0].start == 17600 and result.words[0].end == 19200
    segment.no_speech_prob = 0.99
    segment.avg_logprob = -1.1
    assert not engine.transcribe_samples(np.zeros(16000)).words
    prepare_warmup_backend(backend, monkeypatch)
    engine.warmup()
    assert constructor.call_count == 1
    assert backend.transcribe.call_args.kwargs["condition_on_previous_text"] is False
    assert backend.transcribe.call_args.kwargs["word_timestamps"] is True


def test_streaming_restores_encoder_method_and_sanitizes_errors(tmp_path):
    engine = SpeechEngine(cache_dir=tmp_path / "cache")
    model = Mock()
    original = model.encode
    model.transcribe.return_value = (iter([]), SimpleNamespace())
    engine._model = model
    engine.transcribe_samples(np.zeros(16000))
    assert model.encode is original
    assert "chunk_length" not in model.transcribe.call_args.kwargs
    assert "without_timestamps" not in model.transcribe.call_args.kwargs
    model.transcribe.side_effect = RuntimeError("private-native-marker")
    with pytest.raises(SpeechEngineError, match="Local word inference failed"):
        engine.transcribe_samples(np.zeros(16000))
    assert model.encode is original


def test_live_progress_reaches_caller_before_generator_finishes_and_keeps_filters(tmp_path):
    engine = SpeechEngine(cache_dir=tmp_path / 'cache')
    model = Mock()
    engine._model = model
    progress = []
    def segment(text, start, end, **extra):
        return SimpleNamespace(text=text, words=[SimpleNamespace(word=text, start=start, end=end)], **extra)
    def segments():
        yield segment('first', 0.1, 0.3)
        assert len(progress) == 1 and progress[0].words[0].text == 'first'
        yield segment('filtered', 0.3, 0.4, avg_logprob=-2)
        assert len(progress) == 1
        yield segment('second', 0.4, 0.6)
    model.transcribe.return_value = (segments(), SimpleNamespace())
    result = engine.transcribe_samples(np.ones(16000, np.float32) * 0.1, on_progress=progress.append)
    assert len(progress) == 2
    assert [word.text for word in progress[0].words] == ['first']
    assert [word.text for word in progress[1].words] == ['first', 'second']
    assert result.words == progress[1].words and result.segments_filtered == 1
    assert progress[0].completed_monotonic_seconds <= result.completed_monotonic_seconds


@pytest.mark.parametrize("name", ["base", "small"])
@pytest.mark.parametrize("language,detect", [(None, True), ("en", False), ("hi", False)])
def test_multilingual_transcribes_without_translation_and_detects_only_in_auto(tmp_path, name, language, detect):
    engine = SpeechEngine(model=name, cache_dir=tmp_path / "cache")
    model = Mock()
    model.transcribe.return_value = (iter([]), SimpleNamespace())
    engine._model = model
    engine.transcribe_samples(np.ones(16000, dtype=np.float32) * 0.1, language=language)
    options = model.transcribe.call_args.kwargs
    # The initial auto-detection pass is bypassed, but segment detection remains
    # enabled and replaces the seed before generating words (upstream contract).
    assert options["language"] == ("en" if language is None else language)
    assert options["task"] == "transcribe"
    assert options["multilingual"] is detect


@pytest.mark.parametrize("audio", [np.empty(0), np.ones((2, 100)), np.array([np.nan]), np.array([2.0])])
def test_invalid_samples_rejected_without_loading(audio):
    with pytest.raises(SpeechEngineError):
        SpeechEngine().transcribe_samples(audio)


def test_live_right_edge_rounding_retains_observed_word_but_rejects_far_future(tmp_path):
    engine = SpeechEngine(cache_dir=tmp_path / "cache")
    model = Mock()
    words = [SimpleNamespace(word=" edge", start=0.4, end=0.65),
             SimpleNamespace(word=" future", start=0.5, end=1.2)]
    segment = SimpleNamespace(text="edge future", words=words)
    model.transcribe.return_value = (iter([segment]), SimpleNamespace())
    engine._model = model
    result = engine.transcribe_samples(np.ones(9600, dtype=np.float32) * 0.1, offset=32000)
    assert [(word.text, word.start, word.end) for word in result.words] == [(" edge", 38400, 41600)]
    assert result.words_outside_window == 1


def test_optional_vocabulary_reaches_decoder_without_rewriting_output_and_not_silence(tmp_path, monkeypatch):
    monkeypatch.setenv('VINXA_SPEECH_HOTWORDS', 'Navya, Devansh, Aniket')
    engine = SpeechEngine(model='small', cache_dir=tmp_path / 'cache')
    model = Mock()
    # Hints are not text replacements or guaranteed insertions.
    word = SimpleNamespace(word=' actual', start=0.1, end=0.2)
    model.transcribe.side_effect = lambda *a, **kw: (iter([SimpleNamespace(text='actual', words=[word])]), SimpleNamespace())
    engine._model = model
    result = engine.transcribe_samples(np.ones(16000, dtype=np.float32) * 0.1, language='en-hi')
    assert model.transcribe.call_args.kwargs['hotwords'] == 'Navya, Devansh, Aniket'
    assert [word.text for word in result.words] == [' actual']
    assert model.transcribe.call_args.kwargs['task'] == 'transcribe'
    prepare_warmup_backend(model, monkeypatch)
    calls = model.transcribe.call_count
    engine.warmup(language='en-hi')
    assert model.transcribe.call_count == calls  # No synthetic hypothesis or hotword echo.
    assert model.model.detect_language.call_count == 1
    assert model.model.generate.call_count == model.find_alignment.call_count == 2
    # An explicit empty setting disables inherited hints.
    assert SpeechEngine(cache_dir=tmp_path / 'cache', hotwords='').hotwords is None


@pytest.mark.parametrize('hints', ['x' * 201, 'name\x00name', 12])
def test_vocabulary_hints_are_bounded_without_echoing_names(tmp_path, hints):
    with pytest.raises(ValueError, match='at most 200 characters'):
        SpeechEngine(cache_dir=tmp_path / 'cache', hotwords=hints)
