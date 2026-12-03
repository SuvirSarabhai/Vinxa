"""Real-time CPU replay through production VAD, scheduler and inference.

No downloads, microphone access, LLM or automatic configuration changes.
"""
import argparse
import asyncio
import json
import math
import os
from pathlib import Path
from time import perf_counter
from uuid import uuid4
import wave

import numpy as np


def distribution(values):
    if not values:
        return None
    ordered = sorted(values)
    return {'count': len(values), 'p50': ordered[math.ceil(len(ordered) * .5) - 1],
            'p95': ordered[math.ceil(len(ordered) * .95) - 1], 'maximum': ordered[-1],
            'over3Seconds': sum(v > 3 for v in values)}


def read_pcm(path):
    with wave.open(str(path), 'rb') as file:
        if (file.getframerate(), file.getnchannels(), file.getsampwidth(), file.getcomptype()) != (16000, 1, 2, 'NONE'):
            raise ValueError('Use a saved Vinxa 16 kHz mono PCM WAV')
        pcm = file.readframes(file.getnframes())
        if len(pcm) != file.getnframes() * 2 or not pcm:
            raise ValueError('Empty or truncated WAV')
        return pcm


async def replay(args, lanes, engine, inputs):
    from sidecar.protocol import AudioFrame, validate
    from sidecar.streaming import StreamingPipeline, StreamingSettings
    receipt_start, receipt_end, warnings, performance_rows, input_age = [], [], [], [], []
    first_ids = set()
    t0 = 0
    async def emit(event):
        validate('event', event)
        if event['type'] in ('partial', 'final') and event.get('text') and event['id'] not in first_ids:
            first_ids.add(event['id'])
            now = perf_counter() - t0
            receipt_start.append(now - event['startMs'] / 1000)
            receipt_end.append(now - event['endMs'] / 1000)
        elif event['type'] == 'error':
            warnings.append(event['code'])
    config = {'model': args.model, 'language': args.language, 'sessionId': str(uuid4()),
              'generation': 0, 'enabledSources': lanes}
    pipeline = StreamingPipeline(config, emit, engine=engine,
        settings=StreamingSettings(cpu_threads=args.threads), prewarmed=False)
    if args.mode == 'aligned':
        record_diagnostic = pipeline.diagnostics.record
        waits = {}
        def diagnostic(stage, source, samples=0, **values):
            record_diagnostic(stage, source, samples, **values)
            if stage == 'inference_start':
                waits[source] = values['queue_wait_ms'] / 1000
            elif stage == 'inference_complete':
                performance_rows.append({'kind': 'inference', 'source': source,
                    'queue_wait_seconds': waits.get(source, 0),
                    'inference_seconds': values['wall_ms'] / 1000, 'audio_seconds': samples / 16000})
        pipeline.diagnostics.record = diagnostic
    if pipeline.performance:
        original = pipeline.performance.record
        def record(kind, **values):
            performance_rows.append({'kind': kind, **values})
            original(kind, **values)
        pipeline.performance.record = record
    warm_start = perf_counter()
    try:
        await pipeline.start()
        if not pipeline.ready:
            raise RuntimeError('Model preparation failed; check cached model and runtime')
        preparation = perf_counter() - warm_start
        for source in lanes:
            await pipeline.anchor(source, 0)
        t0 = perf_counter()
        frame_count = math.ceil(max(len(inputs[source]) for source in lanes) * args.repeat / 3200)
        sent = {source: 0 for source in lanes}
        for index in range(frame_count):
            await asyncio.sleep(max(0, t0 + (index + 1) * .1 - perf_counter()))
            for source in lanes:
                pcm = inputs[source]
                # Repeat exact bytes without inserting padding between copies.
                start_byte = index * 3200
                total = len(pcm) * args.repeat
                if start_byte >= total:
                    continue
                count = min(3200, total - start_byte)
                part = bytes(pcm[(start_byte + offset) % len(pcm)] for offset in range(count))
                now = perf_counter() * 1000
                capture = (t0 + index * .1) * 1000
                input_age.append(max(0, now / 1000 - t0 - (index + 1) * .1))
                await pipeline.ingest(AudioFrame(source, part.ljust(3200, b'\0'), {
                    'sequence': index, 'startSample': index * 1600, 'sampleCount': 1600,
                    'captureTimeMs': capture, 'captureKind': 'replay', 'captureErrorMs': 0,
                    'sentMs': now, 'serverReceiveMs': now}))
                sent[source] += count // 2
        for source in lanes:
            await pipeline.source_end(source, (-sent[source]) % 1600)
        await pipeline.stop()
        rows = [row for row in performance_rows if row['kind'] == 'inference']
        gaps = [row for row in performance_rows if row['kind'] == 'live_gap']
        wall = perf_counter() - t0
        source_stats = {source: pipeline.accounting_snapshot(state) for source, state in pipeline.sources.items()}
        passed = bool(receipt_start) and max(receipt_start) <= 3 and not gaps and not warnings
        return {'lanes': lanes, 'preparationSeconds': preparation, 'replaySeconds': frame_count / 10,
            'wallSecondsIncludingDrain': wall, 'captionCount': len(first_ids),
            'chunkStartToReceiptSeconds': distribution(receipt_start), 'chunkEndToReceiptSeconds': distribution(receipt_end),
            'queueWaitSeconds': distribution([r['queue_wait_seconds'] for r in rows]),
            'inferenceSeconds': distribution([r['inference_seconds'] for r in rows]),
            'decodeRTF': sum(r['inference_seconds'] for r in rows) / max(.001, sum(r['audio_seconds'] for r in rows)) if rows else None,
            'decoderUtilization': sum(r['inference_seconds'] for r in rows) / max(.001, frame_count / 10) if rows else None,
            'inputSchedulingLatenessSeconds': distribution(input_age), 'explicitGapIntervals': gaps,
            'sourceAccounting': source_stats, 'warnings': warnings,
            'strictThreeSecondReplayTarget': 'PASS' if passed else 'FAIL_OR_UNVERIFIED',
            'screenPaintAndWordAccuracy': 'NOT MEASURED',
            'lostSpeechSegments': 'Requires a reference transcript; VAD omissions are not inferred from silence or event counts.'}
    finally:
        await pipeline.close()


async def main(args):
    os.environ['VINXA_POST_RECORDING_REFINEMENT'] = '1'
    os.environ['VINXA_LIVE_TEXT_ONLY'] = '1' if args.mode == 'text-only' else '0'
    os.environ['VINXA_CPU_THREADS'] = str(args.threads)
    os.environ['VINXA_PERFORMANCE_DIR'] = str(args.output.parent / 'performance')
    os.environ['VINXA_INFERENCE_SPOOL_ROOT'] = str(args.output.parent / 'spool')
    from sidecar.engine import SpeechEngine
    from sidecar.network_policy import install
    install()
    engine = SpeechEngine(args.model, cpu_threads=args.threads, local_files_only=True, hotwords=args.hotwords)
    inputs = {'mic': read_pcm(args.wav), 'system': read_pcm(args.system_wav or args.wav)}
    results = []
    cases = (['mic'], ['mic', 'system']) if args.lanes == 'both' else (['mic'] if args.lanes == 'mic' else ['mic', 'system'],)
    for lanes in cases:
        print('Replaying ' + ', '.join(lanes), flush=True)
        results.append(await replay(args, lanes, engine, inputs))
    report = {'model': args.model, 'mode': args.mode, 'language': args.language, 'cpuThreads': args.threads,
              'numWorkers': 1, 'computeType': 'int8', 'results': results,
              'measurement': 'Real-time WAV replay, Python receipt, capture chunk bounds in text-only mode. No word alignment or screen-paint claim. Audio capture/device coverage requires a separate native recording test.'}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, allow_nan=False), encoding='utf-8')
    args.output.with_suffix('.md').write_text('# Live replay benchmark\n\nMeasured locally by the user; do not extrapolate to other hardware.\n\n```json\n' +
        json.dumps(report, indent=2, allow_nan=False) + '\n```\n', encoding='utf-8')
    print(str(args.output))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('wav', type=Path)
    parser.add_argument('--system-wav', type=Path)
    parser.add_argument('--model', choices=['base', 'base.en', 'small', 'tiny.en'], default='base')
    parser.add_argument('--language', choices=['en', 'hi', 'en-hi'], default='en-hi')
    parser.add_argument('--mode', choices=['text-only', 'aligned'], default='text-only')
    parser.add_argument('--lanes', choices=['both', 'mic', 'dual'], default='both')
    parser.add_argument('--threads', type=int, choices=[3, 4, 6], default=4)
    parser.add_argument('--repeat', type=int, default=1)
    parser.add_argument('--hotwords', default='')
    parser.add_argument('--output', type=Path, required=True)
    arguments = parser.parse_args()
    if arguments.repeat < 1 or arguments.repeat > 3600:
        parser.error('repeat must be between 1 and 3600')
    if arguments.model.endswith('.en') and arguments.language != 'en':
        parser.error('English-only models require --language en; use base for Hinglish')
    asyncio.run(main(arguments))
