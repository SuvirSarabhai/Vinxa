import json
import sqlite3
from types import SimpleNamespace
import wave

import pytest

from harness.refine_trial import run_trial
from sidecar.engine import WordInference
from sidecar.local_agreement import Word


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
        def transcribe(samples, **settings):
            calls.append(settings['beam_size'])
            assert settings == dict(language='en-hi', beam_size=1, offset=0)
            return WordInference((Word('Refined हिंदी words', 1600, 8000),), 0.5)
        return SimpleNamespace(transcribe_samples=transcribe, load=lambda: None,
                               warmup=lambda **kw: None, model_load_seconds=0.2)
    output = tmp_path / 'comparison'
    result = run_trial(profile, 'latest', output, engine_factory=factory, detector=lambda audio: [(0, len(audio))])
    assert calls == [1]  # Exact digital silence never enters inference.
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
                  engine_factory=lambda *args, **kwargs: SimpleNamespace(transcribe_samples=transcribe,
                      load=lambda: None, warmup=lambda **kw: None, model_load_seconds=0),
                  detector=lambda audio: [(0, len(audio))])
    assert (output / 'saved-live-transcript.txt').exists()
    assert not (output / 'small-refined-transcript.txt').exists()
    assert json.loads((output / 'report.json').read_text())['status'] == 'failed'


def test_beam_comparison_reuses_model_and_identical_windows_without_updating_meeting(tmp_path):
    profile = profile_fixture(tmp_path)
    instances, loads, warms, calls = [], [], [], []
    before = (profile / 'meetings.sqlite3').read_bytes()
    def factory(*args, **kwargs):
        instances.append(1)
        def transcribe(samples, **settings):
            calls.append((settings['beam_size'], settings['offset'], samples.tobytes()))
            return WordInference((Word('result', 160, 1600),), 0.1)
        return SimpleNamespace(transcribe_samples=transcribe, load=lambda: loads.append(1),
                               warmup=lambda **kw: warms.append(kw), model_load_seconds=0.2)
    output = tmp_path / 'comparison'
    report = run_trial(profile, 'latest', output, compare_beams=True, engine_factory=factory,
                       detector=lambda audio: [(0, len(audio))])
    assert len(instances) == len(loads) == len(warms) == 1
    assert [call[0] for call in calls] == [1, 5] and calls[0][1:] == calls[1][1:]
    assert report['beamOrder'] == [1, 5] and report['status'] == 'completed'
    assert len(report['runs']) == 2
    assert (output / 'small-beam-1-transcript.txt').exists()
    assert (output / 'small-beam-5-transcript.txt').exists()
    assert (profile / 'meetings.sqlite3').read_bytes() == before


def test_bad_timestamps_make_the_report_needs_review_without_emitting_out_of_bounds_text(tmp_path):
    profile = profile_fixture(tmp_path)
    engine = SimpleNamespace(load=lambda: None, warmup=lambda **kw: None, model_load_seconds=0,
        transcribe_samples=lambda *a, **kw: WordInference((Word('past end', 17000, 19000),), 0.1))
    output = tmp_path / 'invalid-time'
    result = run_trial(profile, 'latest', output, engine_factory=lambda *a, **kw: engine,
                       detector=lambda audio: [(0, len(audio))])
    assert result['status'] == 'needs_review'
    assert result['sources']['mic']['timestampRejectedWords'] == 1
    assert (output / 'small-refined-transcript.txt').read_text() == ''
    assert 'Saved live words' in (output / 'saved-live-transcript.txt').read_text()
