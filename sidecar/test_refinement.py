from types import SimpleNamespace

import numpy as np
import pytest

from sidecar.engine import WordInference
from sidecar.local_agreement import Word
from sidecar.refinement import prepare_audio, refine_prepared, windows


def test_original_offsets_survive_long_silence_between_speech_regions():
    audio = np.ones(192000, np.float32) * 0.1
    prepared = prepare_audio(audio, lambda _: [(16000, 32000), (160000, 176000)])
    offsets = []
    def transcribe(samples, *, offset, language, beam_size):
        offsets.append(offset)
        assert language == 'en-hi' and beam_size == 1 and len(samples) == 16000
        return WordInference((Word('Hello नमस्ते', offset + 160, offset + 1600),), 0.1)
    result = refine_prepared(SimpleNamespace(transcribe_samples=transcribe), prepared)
    assert offsets == [16000, 160000]
    assert [segment['start_ms'] for segment in result['segments']] == [1010, 10010]
    assert result['status'] == 'completed'
    assert prepared.stats['detectedSpeechSeconds'] == 2


def test_windows_are_bounded_and_overlap_words_have_one_core_owner():
    plan = list(windows([(0, 288000)]))
    assert len(plan) == 3 and max(right - left for _, _, left, right in plan) == 105600
    prepared = prepare_audio(np.ones(192000, np.float32) * 0.1, lambda _: [(0, 192000)])
    def transcribe(samples, **kwargs):
        # The same word is decoded in both overlapping inputs. Its midpoint is
        # the core boundary and belongs to the later window exactly once.
        return WordInference((Word('boundary', 95000, 97000),), 0.1)
    result = refine_prepared(SimpleNamespace(transcribe_samples=transcribe), prepared)
    assert [segment['text'] for segment in result['segments']] == ['boundary']
    assert all(0 <= segment['start_ms'] < segment['end_ms'] <= 12000 for segment in result['segments'])


def test_invalid_model_timestamps_are_reported_without_clamping_or_emitting_them():
    prepared = prepare_audio(np.ones(16000, np.float32) * 0.1, lambda _: [(0, 16000)])
    words = (Word('good', 160, 1600), Word('past recording', 17000, 19000),
             SimpleNamespace(text='negative', start=-160, end=160),
             SimpleNamespace(text='not finite', start=float('nan'), end=1000))
    result = refine_prepared(SimpleNamespace(transcribe_samples=lambda *a, **k: WordInference(words, 0.1)), prepared)
    assert result['timestampRejectedWords'] == 3 and result['status'] == 'needs_review'
    assert result['segments'] == [{'text': 'good', 'start_ms': 10, 'end_ms': 100, 'words': [{'text': 'good', 'start_ms': 10, 'end_ms': 100}]}]


def test_unexpected_scripts_and_repetition_are_flagged_without_silent_text_rewriting():
    prepared = prepare_audio(np.ones(16000, np.float32) * 0.1, lambda _: [(0, 16000)])
    text = 'आपनी आपनी आपनी 그래'
    engine = SimpleNamespace(transcribe_samples=lambda *a, **k: WordInference((Word(text, 160, 1600),), 0.1))
    result = refine_prepared(engine, prepared)
    assert result['status'] == 'needs_review' and result['repeatedWordRuns'] == 1
    assert result['unexpectedLetters'] and result['segments'][0]['text'] == text


def test_silence_skips_vad_and_inference_and_nonzero_no_speech_is_not_claimed_successful():
    def forbidden(*args, **kwargs):
        raise AssertionError('Unexpected model work')
    prepared = prepare_audio(np.zeros(16000, np.float32), forbidden)
    result = refine_prepared(SimpleNamespace(transcribe_samples=forbidden), prepared)
    assert result['status'] == 'silent_or_empty' and not result['segments']
    assert result['rmsDbFS'] is None and result['quiet20msFrameFraction'] == 1
    prepared = prepare_audio(np.ones(16000, np.float32) * 0.001, lambda _: [])
    result = refine_prepared(SimpleNamespace(transcribe_samples=forbidden), prepared)
    assert result['status'] == 'needs_review' and result['warnings']


@pytest.mark.parametrize('spans', [[(-1, 100)], [(0, 17000)], [(100, 99)], [(1000, 2000), (0, 500)]])
def test_invalid_vad_offsets_fail_before_inference(spans):
    with pytest.raises(ValueError, match='boundaries'):
        prepare_audio(np.ones(16000, np.float32), lambda _: spans)
