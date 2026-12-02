from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from sidecar.engine import SpeechEngine, SpeechEngineError
from sidecar.live_encoder import context_frames, live_encoder_context


@pytest.mark.parametrize('samples,frames', [(1, 600), (9600, 600), (80000, 600),
    (96000, 800), (320000, 2200), (464000, 3000), (480000, 3000)])
def test_context_keeps_all_audio_and_right_padding(samples, frames):
    assert context_frames(samples) == frames
    assert frames * 160 >= samples
    assert context_frames(samples, 30) == 3000


@pytest.mark.parametrize('minimum', [0, 5, 31, float('nan'), float('inf')])
def test_invalid_context_rejected(minimum):
    with pytest.raises(ValueError):
        context_frames(16000, minimum)


@pytest.mark.parametrize('batched', [False, True])
def test_only_trailing_padding_is_removed_and_methods_are_restored(batched):
    features = np.arange(80 * 3000, dtype=np.float32).reshape(80, 3000)
    if batched:
        features = features[None, :, :]
    original = features.copy()
    encoded = object()
    model = SimpleNamespace(encode=Mock(return_value=encoded),
                            generate_with_fallback=Mock(), find_alignment=Mock())
    methods = dict(vars(model))
    with live_encoder_context(model, 9600) as metrics:
        assert model.encode(features) is encoded
        actual = methods['encode'].call_args.args[0]
        assert actual.flags.c_contiguous
        assert np.array_equal(actual, features[..., :600])
        model.generate_with_fallback(encoded, 'prompt')
        model.find_alignment('tokenizer', ['tokens'], encoded, 60)
    assert metrics.encoder_calls == 1 and metrics.encoder_frames == 600
    assert methods['find_alignment'].call_args.args == ('tokenizer', ['tokens'], encoded, 60)
    assert vars(model) == methods
    assert np.array_equal(features, original)


def test_descriptor_restoration_on_failure():
    class Backend:
        def encode(self, features):
            raise RuntimeError('native failure')
        def generate_with_fallback(self):
            pass
        def find_alignment(self):
            pass
    model = Backend()
    with pytest.raises(RuntimeError, match='native failure'):
        with live_encoder_context(model, 16000):
            model.encode(np.zeros((80, 3000), np.float32))
    assert not vars(model)  # Do not leave a per-inference wrapper on the model.


def test_engine_shortens_live_lazy_encoding_and_keeps_wav_path_unmodified(tmp_path, monkeypatch):
    monkeypatch.delenv('VINXA_ENCODER_CONTEXT_SECONDS', raising=False)
    native = object()
    model = SimpleNamespace(model=native, encode=Mock(return_value=object()),
                            generate_with_fallback=Mock(), find_alignment=Mock())
    original_encode = model.encode
    def transcribe(audio, **options):
        def segments():
            encoded = model.encode(np.zeros((80, 3000), np.float32))
            model.generate_with_fallback(encoded)
            if options.get('word_timestamps'):
                model.find_alignment(encoded)
            yield SimpleNamespace(text='Hello नमस्ते', start=0.1, end=0.5,
                words=[SimpleNamespace(word='Hello नमस्ते', start=0.1, end=0.5)])
        return segments(), SimpleNamespace(language='en')
    model.transcribe = transcribe
    engine = SpeechEngine(model='small', cache_dir=tmp_path / 'cache')
    engine._model = model
    audio = np.ones(16000, np.float32) * 0.1
    result = engine.transcribe_samples(audio, language='en-hi')
    assert result.words[0].text == 'Hello नमस्ते'
    assert result.encoder_calls == 1 and result.encoder_frames == 600
    assert result.encoder_seconds >= 0 and result.alignment_seconds >= 0
    assert model.model is native and model.encode is original_encode
    # A comparison switch changes padding only; it must not change language,
    # hotwords, model, or mutate the previously returned hypothesis.
    engine.encoder_context_seconds = 30
    full = engine.transcribe_samples(audio, language='en-hi')
    assert full.encoder_frames == 3000 and full.words == result.words
    monkeypatch.setattr('sidecar.engine.read_wav', lambda _: SimpleNamespace(samples=audio, duration_seconds=1))
    engine.transcribe('unused.wav', language='en-hi')
    assert original_encode.call_args.args[0].shape == (80, 3000)


def test_failed_lazy_inference_restores_both_language_and_encoder_policies(tmp_path):
    native = object()
    model = SimpleNamespace(model=native, encode=Mock(side_effect=RuntimeError('private')),
                            generate_with_fallback=Mock(), find_alignment=Mock())
    original = dict(vars(model))
    def transcribe(*args, **kwargs):
        def segments():
            model.encode(np.zeros((80, 3000), np.float32))
            yield
        return segments(), SimpleNamespace()
    model.transcribe = transcribe
    engine = SpeechEngine(model='small', cache_dir=tmp_path / 'cache')
    engine._model = model
    with pytest.raises(SpeechEngineError, match='Local word inference failed'):
        engine.transcribe_samples(np.zeros(16000, np.float32), language='en-hi')
    assert all(getattr(model, name) is value for name, value in original.items())
