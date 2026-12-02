from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from sidecar.engine import SpeechEngine, SpeechEngineError
from sidecar.language_policy import RestrictedLanguageBackend, restrict_languages


@pytest.mark.parametrize("candidates,expected", [
    ([("<|ur|>", 0.9), ("<|hi|>", 0.08), ("<|en|>", 0.02)], "<|hi|>"),
    ([("<|ar|>", 0.8), ("<|en|>", 0.15), ("<|hi|>", 0.05)], "<|en|>"),
])
def test_restricts_existing_probabilities_without_another_encoding(candidates, expected):
    native = SimpleNamespace(detect_language=Mock(return_value=[candidates]), encode=Mock(), generate=Mock(), align=Mock(), is_multilingual=True)
    model = RestrictedLanguageBackend(native, ("en", "hi"))
    encoded = object()
    result = model.detect_language(encoded)
    assert result[0][0][0] == expected
    assert all(token in ("<|en|>", "<|hi|>") for token, _ in result[0])
    assert result[0][0] in candidates  # Never inflate the original confidence.
    native.detect_language.assert_called_once_with(encoded)
    native.encode.assert_not_called()
    assert model.generate is native.generate
    assert model.align is native.align
    assert model.is_multilingual is True


def test_policy_restores_native_backend_on_failure_and_refuses_missing_candidates():
    native = SimpleNamespace(detect_language=Mock(return_value=[[("<|ur|>", 1.0)]]))
    whisper = SimpleNamespace(model=native)
    with pytest.raises(ValueError, match="no permitted"):
        with restrict_languages(whisper, ("en", "hi")):
            whisper.model.detect_language(object())
    assert whisper.model is native


def test_live_hinglish_policy_covers_lazy_decoding_and_does_not_leak_to_auto(tmp_path):
    native = SimpleNamespace(detect_language=Mock(return_value=[[("<|ur|>", 0.9), ("<|hi|>", 0.08), ("<|en|>", 0.02)]]))
    whisper = SimpleNamespace(model=native, encode=Mock(), generate_with_fallback=Mock(), find_alignment=Mock())
    def transcribe(audio, **options):
        assert options["language"] == "en" and options["multilingual"] is True
        assert options["task"] == "transcribe"
        def segments():
            chosen = whisper.model.detect_language(object())[0][0][0]
            text = "हिंदी" if chosen == "<|hi|>" else "اردو"
            yield SimpleNamespace(text=text, words=[SimpleNamespace(word=text, start=0.1, end=0.3)])
        return segments(), SimpleNamespace()
    whisper.transcribe = transcribe
    engine = SpeechEngine(model="base", cache_dir=tmp_path / "cache")
    engine._model = whisper
    audio = np.ones(16000, dtype=np.float32) * 0.1
    assert engine.transcribe_samples(audio, language="en-hi").words[0].text == "हिंदी"
    assert whisper.model is native
    assert engine.transcribe_samples(audio, language=None).words[0].text == "اردو"
    assert whisper.model is native


def test_engine_restores_backend_if_lazy_decode_raises(tmp_path):
    native = object()
    def transcribe(*args, **kwargs):
        def segments():
            raise RuntimeError("private-native-detail")
            yield
        return segments(), SimpleNamespace()
    whisper = SimpleNamespace(model=native, transcribe=transcribe,
                              encode=Mock(), generate_with_fallback=Mock(), find_alignment=Mock())
    engine = SpeechEngine(model="small", cache_dir=tmp_path / "cache")
    engine._model = whisper
    with pytest.raises(SpeechEngineError, match="Local word inference failed"):
        engine.transcribe_samples(np.ones(16000, dtype=np.float32) * 0.1, language="en-hi")
    assert whisper.model is native
