"""Offline small-model trial on a completed Vinxa meeting; never updates the app."""
import argparse
from contextlib import closing
from dataclasses import asdict
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from time import perf_counter
from uuid import uuid4
import wave

from sidecar.engine import SpeechEngine, SpeechEngineError
from sidecar.audio_utils import AudioValidationError


def load_meeting(profile, selector):
    profile = Path(profile).resolve()
    database = profile / 'meetings.sqlite3'
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA query_only=ON')
        if selector == 'latest':
            row = db.execute('SELECT * FROM meetings ORDER BY startedAt DESC, id DESC LIMIT 1').fetchone()
        else:
            row = db.execute('SELECT * FROM meetings WHERE id=?', (selector,)).fetchone()
        if row is None:
            raise ValueError('Meeting was not found.')
        meeting = dict(row)
        if meeting['recordingStatus'] != 'completed':
            raise ValueError('Select a completed meeting. Stop recording and let saving finish first.')
        transcript = [dict(item) for item in db.execute(
            'SELECT source,text,startMs,endMs FROM transcript_segments WHERE meetingId=? AND isFinal=1 '
            'ORDER BY startMs,endMs,id', (meeting['id'],))]
    inputs = {}
    for source, key in [('mic', 'microphoneAudioPath'), ('system', 'systemAudioPath')]:
        if meeting.get(key):
            path = Path(meeting[key]).resolve()
            if not path.is_relative_to(profile / 'meetings') or not path.is_file():
                raise ValueError('Saved meeting audio is missing or outside the managed meetings directory.')
            inputs[source] = path
    if not inputs:
        raise ValueError('This meeting has no saved audio to refine.')
    settings_path = profile / 'phase5-speech.json'
    settings = json.loads(settings_path.read_text(encoding='utf-8-sig')) if settings_path.exists() else {}
    hints = settings.get('hotwords', '')
    if not isinstance(hints, str) or len(hints) > 200 or '\x00' in hints:
        raise ValueError('Saved hotwords are invalid.')
    return meeting, transcript, inputs, hints


def wav_info(path):
    """Validate and identify exact digital silence without loading a model."""
    with wave.open(str(path), 'rb') as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getcomptype()) != (16000, 1, 2, 'NONE'):
            raise ValueError('Expected Vinxa 16 kHz mono PCM WAV files.')
        frames = audio.getnframes()
        total = 0
        nonzero = False
        while block := audio.readframes(65536):
            total += len(block)
            nonzero = nonzero or any(block)
        if total != frames * 2:
            raise ValueError('Saved WAV is truncated.')
        return frames / 16000, nonzero


def write_transcript(path, rows):
    with path.open('x', encoding='utf-8') as output:
        for row in sorted(rows, key=lambda row: (row['startMs'], row['source'])):
            output.write(f"[{row['startMs'] / 1000:.2f}s–{row['endMs'] / 1000:.2f}s] "
                         f"{row['source']}: {row['text']}\n")


def run_trial(profile, selector, output, *, threads=4, beam=5, engine_factory=SpeechEngine):
    profile, output = Path(profile).resolve(), Path(output).resolve()
    if output.is_relative_to(profile):
        raise ValueError('Choose an output directory outside the Vinxa profile.')
    if output.exists():
        raise ValueError('Output directory already exists; choose a new one.')
    if not 1 <= threads <= 16 or not 1 <= beam <= 5:
        raise ValueError('Use 1–16 CPU threads and beam size 1–5.')
    meeting, baseline, inputs, hints = load_meeting(profile, selector)
    info = {source: wav_info(path) for source, path in inputs.items()}
    # Explicit offline loading: this trial never downloads a model.
    engine = engine_factory('small', device='cpu', compute_type='int8',
                            cpu_threads=threads, local_files_only=True, hotwords=hints)
    output.mkdir(parents=True, exist_ok=False)
    write_transcript(output / 'saved-live-transcript.txt', baseline)
    print(f"Meeting: {meeting['id']} | {meeting['title']}", flush=True)
    print(f"Trial output: {output}", flush=True)
    started = perf_counter()
    refined, sources = [], {}
    report = {'meetingId': meeting['id'], 'model': 'small', 'language': 'en-hi',
              'device': 'cpu', 'computeType': 'int8', 'threads': threads, 'beamSize': beam,
              'hotwords': hints, 'vadFilter': True, 'sources': sources,
              'baselineModel': 'Not recorded per meeting; verify base in Active speech settings before recording.',
              'appUpdated': False, 'accuracy': 'Not scored; compare with the actual spoken reference.',
              'status': 'running'}
    try:
        for source, path in inputs.items():
            duration, nonzero = info[source]
            if not nonzero:
                sources[source] = {'status': 'silent_or_empty', 'audioSeconds': duration}
                continue
            print(f"Refining {source}: {duration:.1f}s of saved audio…", flush=True)
            result = engine.transcribe(path, language='en-hi', beam_size=beam, use_hotwords=True, vad_filter=True)
            sources[source] = {'status': 'completed', 'audioSeconds': duration,
                'modelLoadSeconds': result.model_load_seconds, 'inferenceSeconds': result.inference_seconds,
                'realTimeFactor': result.rtf, 'segments': [asdict(segment) for segment in result.segments]}
            refined.extend({'source': source, 'text': segment.text, 'startMs': segment.start_ms,
                            'endMs': segment.end_ms} for segment in result.segments)
        write_transcript(output / 'small-refined-transcript.txt', refined)
        report['status'] = 'completed'
    except Exception:
        report['status'] = 'failed'
        raise
    finally:
        report['totalRefinementWallSeconds'] = perf_counter() - started
        with (output / 'report.json').open('x', encoding='utf-8') as target:
            json.dump(report, target, indent=2, ensure_ascii=False, allow_nan=False)
            target.write('\n')
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--meeting', required=True, help='Meeting ID, or latest for the most recent meeting')
    parser.add_argument('--profile', type=Path, default=Path(os.environ.get('APPDATA', Path.home())) / 'vinxa-desktop')
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir()) / f'vinxa-base-small-trial-{uuid4().hex}')
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--beam', type=int, default=5)
    args = parser.parse_args()
    try:
        report = run_trial(args.profile, args.meeting, args.output, threads=args.threads, beam=args.beam)
        print(f"Completed in {report['totalRefinementWallSeconds']:.1f}s. Meeting and notes were not changed.")
        return 0
    except (ValueError, OSError, sqlite3.Error, wave.Error, EOFError, SpeechEngineError, AudioValidationError) as error:
        print(f'Trial failed: {error}')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
