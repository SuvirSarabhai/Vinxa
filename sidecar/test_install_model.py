from pathlib import Path
import pytest
from sidecar.install_model import install


@pytest.mark.parametrize('model', ['small', 'medium'])
def test_only_allowlisted_models_and_files_are_acquired(tmp_path, model):
    calls = []
    def download(**kwargs):
        calls.append(kwargs)
        for file in ('model.bin', 'config.json', 'tokenizer.json'):
            (tmp_path / file).write_text('fixture')
        return str(tmp_path)
    install(model, tmp_path, download)
    assert calls[0]['repo_id'] == f'Systran/faster-whisper-{model}'
    assert calls[0]['token'] is False
    assert calls[0]['endpoint'] == 'https://huggingface.co'
    assert '*.py' not in calls[0]['allow_patterns']
    with pytest.raises(ValueError, match='Unsupported'):
        install('../../evil', tmp_path, download)
    assert len(calls) == 1


def test_incomplete_snapshot_is_not_success(tmp_path):
    with pytest.raises(ValueError, match='Incomplete'):
        install('base', tmp_path, lambda **_: str(tmp_path))
