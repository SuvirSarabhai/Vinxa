from types import SimpleNamespace
import wave

import pytest

from sidecar.engine import WordInference
from sidecar.local_agreement import Word
from sidecar.refine_recording import refine_recording


def test_refinement_resumes_completed_windows_and_invalidates_changed_configuration(tmp_path):
    calls, checkpoints = [], []
    def transcribe(samples, **settings):
        calls.append(settings['offset'])
        if len(calls) == 2:
            raise RuntimeError('simulated interruption')
        return WordInference((Word('Navya', settings['offset'] + 160, settings['offset'] + 1600),), .1)
    engine = SimpleNamespace(transcribe_samples=transcribe)
    request = {'language': 'en', 'hotwords': 'Navya', 'modelPath': 'cached-small',
               'inputs': {'mic': wav(tmp_path / 'resume.wav', frames=16000 * 8)}}
    with pytest.raises(RuntimeError, match='interruption'):
        refine_recording(request, lambda *a, **k: engine, detector=lambda a: [(0, len(a))],
                         on_checkpoint=checkpoints.append)
    assert len(checkpoints) == 1
    request['checkpoints'] = checkpoints.copy()
    refine_recording(request, lambda *a, **k: engine, detector=lambda a: [(0, len(a))])
    assert calls == [0, 91200, 91200]  # Completed first window was not decoded twice.
    request['hotwords'] = 'Aniket'
    refine_recording(request, lambda *a, **k: engine, detector=lambda a: [(0, len(a))])
    assert calls[-2:] == [0, 91200]


def wav(path, sample=b'\xe8\x03', frames=16000):
    with wave.open(str(path), 'wb') as output:
        output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        output.writeframes(sample * frames)
    return str(path)


def test_saved_language_hotwords_small_and_separate_original_source_offsets(tmp_path):
    calls = []
    def factory(model, **options):
        assert model == 'small' and options['local_files_only']
        assert options['hotwords'] == 'Navya' and options['cpu_threads'] == 4
        assert options['model_path'] == 'cached-small'
        def transcribe(samples, **settings):
            calls.append(settings)
            return WordInference((Word('Navya', settings['offset'] + 160, settings['offset'] + 1600),), 0.1)
        return SimpleNamespace(transcribe_samples=transcribe)
    result = refine_recording({'language': 'hi', 'hotwords': 'Navya', 'modelPath': 'cached-small',
        'inputs': {'mic': wav(tmp_path / 'mic.wav'), 'system': wav(tmp_path / 'system.wav', b'\0\0')}},
        factory, detector=lambda _: [(3200, 8000)])
    assert calls == [{'language': 'hi', 'beam_size': 1, 'offset': 3200}]
    assert result['sources']['mic']['segments'][0]['start_ms'] == 210
    assert result['sources']['system']['status'] == 'silent_or_empty'
    assert result['version'] == 1 and result['model'] == 'small'


def test_worker_rejects_truncated_pcm_before_inference(tmp_path):
    path = tmp_path / 'broken.wav'
    wav(path)
    path.write_bytes(path.read_bytes()[:-4])
    with pytest.raises(ValueError, match='Truncated'):
        refine_recording({'language': 'en-hi', 'hotwords': '', 'modelPath': 'small', 'inputs': {'mic': str(path)}},
                         lambda *a, **k: SimpleNamespace())


def test_worker_reports_source_progress_without_publishing_transcript_text(tmp_path):
    progress = []
    engine = SimpleNamespace(transcribe_samples=lambda *a, **kw:
        WordInference((Word('recognized', kw['offset'] + 160, kw['offset'] + 1600),), 0.1))
    result = refine_recording({'language': 'en', 'hotwords': '', 'modelPath': 'small',
        'inputs': {'mic': wav(tmp_path / 'mic.wav')}}, lambda *a, **k: engine,
        detector=lambda samples: [(0, len(samples))], on_progress=lambda *args: progress.append(args))
    assert progress == [('mic', 'preparing', 0, 0), ('mic', 'transcribing', 0, 1), ('mic', 'transcribing', 1, 1)]
    assert result['sources']['mic']['segments'][0]['text'] == 'recognized'


def test_packaging_includes_both_cached_models_without_downloading(monkeypatch):
    from sidecar.package_runtime import bundled_models
    seen = []
    def selected(name, path=None):
        seen.append((name, path))
        return path or name
    monkeypatch.setattr('sidecar.package_runtime.selected_model', selected)
    assert bundled_models('base', 'explicit-base') == {'base': 'explicit-base', 'small': 'small'}
    assert seen == [('base', 'explicit-base'), ('small', None)]
