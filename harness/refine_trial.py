"""Offline small-model trial on a completed Vinxa meeting; never updates the app."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from time import perf_counter
from uuid import uuid4
import wave

import numpy as np

from sidecar.engine import SpeechEngine, SpeechEngineError
from sidecar.audio_utils import AudioValidationError
from sidecar.refinement import prepare_audio, refine_prepared, speech_spans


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


def run_trial(profile, selector, output, *, threads=4, beam=1, compare_beams=False,
              engine_factory=SpeechEngine, detector=speech_spans):
    profile, output = Path(profile).resolve(), Path(output).resolve()
    if output.is_relative_to(profile):
        raise ValueError('Choose an output directory outside the Vinxa profile.')
    if output.exists():
        raise ValueError('Output directory already exists; choose a new one.')
    if not 1 <= threads <= 16 or not 1 <= beam <= 5:
        raise ValueError('Use 1–16 CPU threads and beam size 1–5.')
    meeting, baseline, inputs, hints = load_meeting(profile, selector)
    for path in inputs.values():
        wav_info(path)
    # Explicit offline loading: this trial never downloads a model.
    engine = engine_factory('small', device='cpu', compute_type='int8',
                            cpu_threads=threads, local_files_only=True, hotwords=hints)
    output.mkdir(parents=True, exist_ok=False)
    write_transcript(output / 'saved-live-transcript.txt', baseline)
    print(f"Meeting: {meeting['id']} | {meeting['title']}", flush=True)
    print(f"Trial output: {output}", flush=True)
    started = perf_counter()
    beams = [1, 5] if compare_beams else [beam]
    report = {'meetingId': meeting['id'], 'model': 'small', 'language': 'en-hi',
              'device': 'cpu', 'computeType': 'int8', 'threads': threads,
              'hotwords': hints, 'speechGate': 'Silero with original audio offsets',
              'coreWindowSeconds': 6, 'overlapContextSeconds': 0.3,
              'encoderContextMinimumSeconds': getattr(engine, 'encoder_context_seconds', None),
              'beamOrder': beams, 'runs': [],
              'baselineModel': 'Not recorded per meeting; verify base in Active speech settings before recording.',
              'appUpdated': False, 'accuracy': 'Not scored; compare with the actual spoken reference.',
              'status': 'running'}
    try:
        prepared = {}
        preparation_started = perf_counter()
        for source, path in inputs.items():
            with wave.open(str(path), 'rb') as audio:
                samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2').astype(np.float32) / 32768
            prepared[source] = prepare_audio(samples, detector)
        report['audioPreparationSeconds'] = perf_counter() - preparation_started
        if any(audio.spans for audio in prepared.values()):
            setup_started = perf_counter()
            engine.load()
            engine.warmup(language='en-hi')
            report['modelSetupSeconds'] = perf_counter() - setup_started
            report['modelLoadSeconds'] = engine.model_load_seconds
        else:
            report['modelSetupSeconds'] = report['modelLoadSeconds'] = 0
        for selected_beam in beams:
            run_started = perf_counter()
            refined, sources = [], {}
            run = {'beamSize': selected_beam, 'sources': sources, 'status': 'running'}
            report['runs'].append(run)
            for source, audio in prepared.items():
                print(f"Refining {source}, beam {selected_beam}: {audio.stats['detectedSpeechSeconds']:.1f}s detected speech…", flush=True)
                result = refine_prepared(engine, audio, beam_size=selected_beam)
                sources[source] = result
                refined.extend({'source': source, 'text': segment['text'], 'startMs': segment['start_ms'],
                                'endMs': segment['end_ms']} for segment in result['segments'])
            filename = f'small-beam-{selected_beam}-transcript.txt' if compare_beams else 'small-refined-transcript.txt'
            write_transcript(output / filename, refined)
            run['transcriptFile'] = filename
            run['processingWallSeconds'] = perf_counter() - run_started
            run['status'] = 'needs_review' if any(source['warnings'] for source in sources.values()) else 'completed'
        if not compare_beams:
            report['beamSize'] = beam
            report['sources'] = report['runs'][0]['sources']
        report['status'] = 'needs_review' if any(run['status'] == 'needs_review' for run in report['runs']) else 'completed'
    except KeyboardInterrupt:
        report['status'] = 'cancelled'
        for run in report['runs']:
            if run['status'] == 'running':
                run['status'] = 'cancelled'
        raise
    except Exception:
        report['status'] = 'failed'
        for run in report['runs']:
            if run['status'] == 'running':
                run['status'] = 'failed'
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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--beam', type=int, default=1, choices=range(1, 6))
    mode.add_argument('--compare-beams', action='store_true', help='Compare beam 1 then 5 on identical windows with one warmed model')
    args = parser.parse_args()
    try:
        report = run_trial(args.profile, args.meeting, args.output, threads=args.threads,
                           beam=args.beam, compare_beams=args.compare_beams)
        print(f"Trial {report['status']} in {report['totalRefinementWallSeconds']:.1f}s. Meeting and notes were not changed.")
        return 0
    except KeyboardInterrupt:
        print('Trial cancelled; check the new output folder for partial results.')
        return 130
    except (ValueError, OSError, sqlite3.Error, wave.Error, EOFError, SpeechEngineError, AudioValidationError) as error:
        print(f'Trial failed: {error}')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
