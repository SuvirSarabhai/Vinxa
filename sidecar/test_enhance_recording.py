from types import SimpleNamespace
import wave
import subprocess
import sys
import pytest
from sidecar.enhance_recording import enhance


@pytest.mark.parametrize('model_name', ['small.en', 'large-v3'])
def test_cpu_offline_sources_words_and_audio_seconds(tmp_path, model_name):
    inputs = {}
    for source in ('mic', 'system'):
        path = tmp_path / (source + '.wav')
        with wave.open(str(path), 'wb') as audio:
            audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            audio.writeframes(b'\0\0' * 16000)
        inputs[source] = str(path)
    calls, events = [], []
    class Model:
        def __init__(self, path, **options):
            assert path == 'installed-model'
            assert options == dict(device='cpu', compute_type='int8', cpu_threads=2,
                                   num_workers=1, local_files_only=True)
        def transcribe(self, path, **options):
            calls.append((path, options))
            return iter([SimpleNamespace(start=.1, end=.8, text=' Saved words', words=[
                SimpleNamespace(word=' Saved', start=.1, end=.4),
                SimpleNamespace(word=' words', start=.4, end=.8)])]), None
    result = enhance(dict(model=model_name, modelPath='installed-model', inputs=inputs), Model,
                     lambda processed, total: events.append((processed, total)))
    assert result['model'] == model_name
    assert {s['source'] for s in result['segments']} == {'mic', 'system'}
    assert all(call[1]['language'] == ('en' if model_name.endswith('.en') else None) and call[1]['word_timestamps'] for call in calls)
    assert result['segments'][0]['words'][0]['startMs'] == 100
    assert events[-1] == (2, 2)
    assert events == sorted(events)


def test_no_model_substitution_or_download():
    with pytest.raises(ValueError, match='small.en, small or large-v3'):
        enhance(dict(model='base.en', inputs={}))


def test_uploaded_audio_uses_selected_model_and_preserves_text_and_global_times(tmp_path):
    path = tmp_path / 'upload.wav'
    with wave.open(str(path), 'wb') as audio:
        audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        audio.writeframes(b'\1\0' * 16000 * 65)
    calls, events = [], []
    class Model:
        def __init__(self, model_path, **options):
            assert model_path == 'selected-base'
            assert options['local_files_only'] is True
        def transcribe(self, filename, **options):
            calls.append(options)
            return iter([SimpleNamespace(start=i, end=i+.8, text=f' Original {i}.  ', words=[])
                         for i in (0, 30, 64)]), None
    result = enhance(dict(model='base', modelPath='selected-base', importAudio=True,
                          inputs={'system': str(path)}, language='hi', hotwords='Vinxa'), Model,
                     lambda done, total: events.append((done, total)))
    assert calls[0]['language'] == 'hi' and calls[0]['hotwords'] == 'Vinxa'
    assert [s['startMs'] for s in result['segments']] == [0, 30000, 64000]
    assert result['segments'][-1]['text'] == ' Original 64.  '
    assert events[-1] == (65, 65)


def test_parent_pipe_closure_reaps_offline_worker():
    child = subprocess.Popen([sys.executable, '-c',
        'from sidecar.enhance_recording import parent_closed; parent_closed()'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    child.stdin.close()
    try:
        assert child.wait(timeout=5) == 2
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)
