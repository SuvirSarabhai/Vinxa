import json
import sqlite3
from types import SimpleNamespace
import wave

import pytest

from harness.refine_trial import run_trial
from sidecar.engine import Segment


def profile_fixture(tmp_path, status='completed'):
    profile = tmp_path / 'profile'
    meeting = profile / 'meetings' / 'test-meeting'
    meeting.mkdir(parents=True)
    paths = {}
    for source, sample in [('mic', b'\xe8\x03'), ('system', b'\0\0')]:
        paths[source] = meeting / f'{source}.wav'
        with wave.open(str(paths[source]), 'wb') as target:
            target.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            target.writeframes(sample * 16000)
    database = profile / 'meetings.sqlite3'
    db = sqlite3.connect(database)
    db.executescript('''
        CREATE TABLE meetings(id TEXT, title TEXT, startedAt INTEGER, recordingStatus TEXT,
            microphoneAudioPath TEXT, systemAudioPath TEXT);
        CREATE TABLE transcript_segments(id TEXT,meetingId TEXT,source TEXT,text TEXT,
            startMs INTEGER,endMs INTEGER,isFinal INTEGER);
    ''')
    db.execute('INSERT INTO meetings VALUES(?,?,?,?,?,?)',
               ('test-meeting', 'Trial', 1, status, str(paths['mic']), str(paths['system'])))
    db.execute('INSERT INTO transcript_segments VALUES(?,?,?,?,?,?,?)',
               ('first', 'test-meeting', 'mic', 'Saved live words', 100, 500, 1))
    db.commit()
    db.close()
    (profile / 'phase5-speech.json').write_text(json.dumps({'hotwords': 'Navya, Aniket'}), encoding='utf-8')
    return profile


def test_trial_uses_offline_small_separate_sources_and_preserves_profile(tmp_path):
    profile = profile_fixture(tmp_path)
    before = {path.relative_to(profile): path.read_bytes() for path in profile.rglob('*') if path.is_file()}
    calls = []
    def factory(model, **options):
        assert model == 'small' and options['local_files_only'] is True
        assert options['hotwords'] == 'Navya, Aniket'
        def transcribe(path, **settings):
            calls.append(path.name)
            assert settings == dict(language='en-hi', beam_size=5, use_hotwords=True, vad_filter=True)
            return SimpleNamespace(model_load_seconds=0.2, inference_seconds=0.5, rtf=0.5,
                segments=[Segment('Refined हिंदी words', 100, 500)])
        return SimpleNamespace(transcribe=transcribe)
    output = tmp_path / 'comparison'
    result = run_trial(profile, 'latest', output, engine_factory=factory)
    assert calls == ['mic.wav']  # Exact digital silence never enters inference.
    assert result['status'] == 'completed' and result['appUpdated'] is False
    assert result['sources']['system']['status'] == 'silent_or_empty'
    assert 'Saved live words' in (output / 'saved-live-transcript.txt').read_text(encoding='utf-8')
    assert 'Refined हिंदी words' in (output / 'small-refined-transcript.txt').read_text(encoding='utf-8')
    assert json.loads((output / 'report.json').read_text(encoding='utf-8'))['model'] == 'small'
    assert before == {path.relative_to(profile): path.read_bytes() for path in profile.rglob('*') if path.is_file()}


def test_refuses_incomplete_meeting_or_existing_output_before_inference(tmp_path):
    profile = profile_fixture(tmp_path, 'recording')
    def forbidden(*args, **kwargs):
        raise AssertionError('Must not load a model')
    output = tmp_path / 'comparison'
    with pytest.raises(ValueError, match='completed meeting'):
        run_trial(profile, 'latest', output, engine_factory=forbidden)
    assert not output.exists()
    output.mkdir()
    (output / 'keep.txt').write_text('keep')
    with pytest.raises(ValueError, match='already exists'):
        run_trial(profile, 'latest', output, engine_factory=forbidden)
    assert (output / 'keep.txt').read_text() == 'keep'
    with pytest.raises(ValueError, match='outside'):
        run_trial(profile, 'latest', profile / 'new-output', engine_factory=forbidden)


def test_failed_refinement_retains_baseline_and_marks_report_failed(tmp_path):
    profile = profile_fixture(tmp_path)
    def transcribe(*args, **kwargs):
        raise RuntimeError('fake failure')
    output = tmp_path / 'failed-trial'
    with pytest.raises(RuntimeError, match='fake failure'):
        run_trial(profile, 'test-meeting', output,
                  engine_factory=lambda *args, **kwargs: SimpleNamespace(transcribe=transcribe))
    assert (output / 'saved-live-transcript.txt').exists()
    assert not (output / 'small-refined-transcript.txt').exists()
    assert json.loads((output / 'report.json').read_text())['status'] == 'failed'
