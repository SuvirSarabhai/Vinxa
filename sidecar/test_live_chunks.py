import asyncio
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from sidecar.engine import SpeechEngine, TextInference
from sidecar.live_chunks import BacklogPolicy, LiveChunkQueue, quiet_cut
from sidecar.streaming import Job, Utterance, StreamingPipeline
from sidecar.local_agreement import LocalAgreement
from sidecar.test_streaming import EnergyScore, configuration, frame
from sidecar.protocol import validate


def test_oldest_lane_wins_and_overflow_reports_exact_removed_chunk():
    async def run():
        queue = LiveChunkQueue(['mic', 'system'], 2)
        removed = []
        queue.observe = lambda stage, job: removed.append((stage, job.start))
        def job(source, start, created):
            return Job(Utterance(source, 1, 0, start, LocalAgreement(start)),
                       np.zeros(1600), start, start + 1600, True, created=created)
        queue.put(job('system', 0, 1))
        for index in range(3):
            queue.put(job('mic', index * 1600, index + 2))
        assert queue.depth == 3
        assert ('queue_deferred_to_refinement', 0) in removed
        assert (await queue.get()).source == 'system'
        assert (await queue.get()).start == 1600
        assert (await queue.get()).start == 3200
        queue.close()
    asyncio.run(run())


def test_backlog_bounds_and_energy_cut():
    policy = BacklogPolicy()
    assert policy.chunk_seconds(0) == 1
    assert policy.chunk_seconds(3) == 2
    assert not policy.stale(7.9) and policy.stale(8)
    with pytest.raises(ValueError):
        BacklogPolicy(8, 3)
    samples = np.ones(16000, np.float32)
    samples[14400:14720] = 0
    assert quiet_cut(samples, 12800, 16000) == 14720


def test_waiting_adjacent_chunks_coalesce_without_omitting_samples():
    async def run():
        queue = LiveChunkQueue(['mic'], 2, coalesce_samples=64000)
        observed = []
        queue.observe = lambda stage, job: observed.append(stage)
        for index in range(3):
            start = index * 16000
            turn = Utterance('mic', index, 0, start, LocalAgreement(start))
            queue.put(Job(turn, np.full(16000, index, np.float32), start, start + 16000, True))
        assert queue.depth == 2
        assert 'queue_deferred_to_refinement' not in observed
        first, second = await queue.get(), await queue.get()
        assert (first.start, first.end, second.start, second.end) == (0, 32000, 32000, 48000)
        np.testing.assert_array_equal(first.samples, np.concatenate([np.zeros(16000), np.ones(16000)]))
        queue.close()
    asyncio.run(run())


def test_live_decoder_disables_alignment_and_uses_single_temperature(tmp_path):
    engine = SpeechEngine('base', cache_dir=tmp_path / 'cache', hotwords='Navya')
    backend = Mock()
    backend.transcribe.return_value = (iter([SimpleNamespace(text='Hello Navya', avg_logprob=0,
        no_speech_prob=0, compression_ratio=1)]), SimpleNamespace(language='en', language_probability=.9))
    engine._model = backend
    result = engine.transcribe_live(np.ones(16000, np.float32) * .1, language='en')
    assert result.text == 'Hello Navya'
    options = backend.transcribe.call_args.kwargs
    assert options['without_timestamps'] is True and options['word_timestamps'] is False
    assert options['temperature'] == 0 and options['beam_size'] == 1
    assert options['condition_on_previous_text'] is False
    assert options['hotwords'] == 'Navya'
    backend.find_alignment.assert_not_called()


def test_production_text_path_decodes_disjoint_audio_and_preserves_source_ids(monkeypatch, tmp_path):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '1')
    monkeypatch.setenv('VINXA_LIVE_TEXT_ONLY', '1')
    monkeypatch.setenv('VINXA_PERFORMANCE_DIR', str(tmp_path))
    async def run():
        events, windows = [], []
        class Engine:
            hotwords = ''
            def load(self): pass
            def warmup(self, **kwargs): pass
            def transcribe_live(self, samples, **kwargs):
                windows.append(len(samples))
                return TextInference('Hello Navya', .001, 1, 1.001, 'en', .9)
        async def emit(event):
            validate('event', event)
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            for name in ('mic', 'system'):
                await pipeline.anchor(name, 0)
            # Wait for each input to enter VAD; this is an invariant test, not a latency benchmark.
            for _ in range(30):
                for name in ('mic', 'system'):
                    await pipeline.ingest(frame(name))
                await asyncio.gather(*(state.inbox.join() for state in pipeline.sources.values()))
                await asyncio.sleep(.001)
            for name in ('mic', 'system'):
                await pipeline.source_end(name)
            await pipeline._wait_for_finalization()
            await pipeline._flush_events()
            assert not pipeline.failed
            assert windows and max(windows) <= 64000
            finals = [event for event in events if event['type'] == 'final']
            assert {event['source'] for event in finals} == {'mic', 'system'}
            for name in ('mic', 'system'):
                rows = [event for event in finals if event['source'] == name]
                assert all(a['endMs'] <= b['startMs'] for a, b in zip(rows, rows[1:]))
        finally:
            await pipeline.close()
    asyncio.run(run())
