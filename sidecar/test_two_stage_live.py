"""Two-stage caption scheduling stays bounded; complete audio is refined later."""
import asyncio
import threading

import numpy as np
import pytest

from sidecar.local_agreement import LocalAgreement
from sidecar.protocol import ProtocolError
from sidecar.scheduling import FairQueue
from sidecar.streaming import Job, StreamingPipeline, Utterance
from sidecar.test_streaming import Engine, EnergyScore, configuration


def job(source, number, final=True):
    start = number * 1600
    turn = Utterance(source, number, 0, start, LocalAgreement(start))
    return Job(turn, np.ones(1600, np.float32), start, start + 1600, final)


def test_two_stage_queue_keeps_only_latest_per_source_without_disk_io():
    async def run():
        class ForbiddenSpool:
            async def save(self, samples):
                raise AssertionError('Two-stage captions must not spill historical finals')
        queue = FairQueue(['mic', 'system'], spool=ForbiddenSpool(), latest_only=True)
        for index in range(100):
            assert queue.put(job('mic', index))
            assert queue.put(job('system', index, final=False))
            assert queue.depth == 2
        assert not await queue.defer_final(job('mic', 101))
        first, second = await queue.get(), await queue.get()
        assert (first.source, second.source) == ('mic', 'system')
        assert first.utterance.number == second.utterance.number == 99
        assert queue.depth == 0
        queue.close()
    asyncio.run(run())


def test_single_model_still_preserves_historical_final_fifo():
    async def run():
        queue = FairQueue(['mic'], 2)
        first, second, third = job('mic', 1), job('mic', 2), job('mic', 3)
        assert queue.put(first) and queue.put(second) and not queue.put(third)
        assert await queue.get() is first
        assert await queue.get() is second
        queue.close()
    asyncio.run(run())


def test_long_two_stage_final_is_cropped_to_recent_window_and_reports_deferred_coverage(monkeypatch):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '1')
    async def run():
        events = []
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            pipeline.worker.cancel()
            await asyncio.gather(pipeline.worker, return_exceptions=True)
            state = pipeline.sources['mic']
            state.buffer.append(np.ones(320000, np.float32))
            state.current = Utterance('mic', 1, state.epoch, 0, LocalAgreement())
            state.current.inferred_through = 16000
            await pipeline._schedule(state, True, 320000)
            queued = pipeline.queue.peek('mic')
            assert queued.end == 320000 and queued.start == 224000
            assert len(queued.samples) == 96000
            assert not pipeline.final_spool.records
            await pipeline._flush_events()
            assert any(e.get('code') == 'LIVE_COVERAGE_DEFERRED' for e in events)
            assert not any(e.get('code') == 'TRANSCRIPTION_BACKLOG' for e in events)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_first_utterance_onset_is_preserved_until_its_first_inference(monkeypatch):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '1')
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            pipeline.worker.cancel()
            await asyncio.gather(pipeline.worker, return_exceptions=True)
            state = pipeline.sources['mic']
            state.buffer.append(np.ones(160000, np.float32))
            state.current = Utterance('mic', 1, state.epoch, 0, LocalAgreement())
            await pipeline._schedule(state, False, 160000)
            queued = pipeline.queue.peek('mic')
            assert (queued.start, queued.end) == (0, 96000)
            pipeline._refresh_preview(state, queued)
            assert queued.start == 0
            state.current.inferred_through = 96000
            pipeline._refresh_preview(state, queued)
            assert queued.start == 64000 and queued.end == 160000
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_stop_timeout_in_two_stage_mode_defers_captions_and_closes_cleanly(monkeypatch):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '1')
    async def run():
        events = []
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            pipeline.worker.cancel()
            await asyncio.gather(pipeline.worker, return_exceptions=True)
            for state in pipeline.sources.values():
                state.ended = True
            pipeline.queue.put(job('mic', 1))
            async def deadline_reached():
                raise TimeoutError
            monkeypatch.setattr(pipeline.idle, 'wait', deadline_reached)
            await pipeline.stop()
            assert pipeline.closed and pipeline.queue.depth == 0
            assert any(e.get('code') == 'LIVE_FINALIZATION_DEFERRED' and e['recoverable'] for e in events)
            assert not any(e.get('code') == 'SERVER_ERROR' for e in events)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_single_model_timeout_has_specific_error_instead_of_generic_transport_failure(monkeypatch):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '0')
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            async def deadline_reached():
                raise TimeoutError
            monkeypatch.setattr(pipeline.idle, 'wait', deadline_reached)
            with pytest.raises(ProtocolError) as error:
                await pipeline._wait_for_finalization()
            assert error.value.code == 'FINALIZATION_TIMEOUT'
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_deferred_stop_waits_for_running_native_call_before_refinement_can_start(monkeypatch):
    monkeypatch.setenv('VINXA_POST_RECORDING_REFINEMENT', '1')
    async def run():
        entered, release = threading.Event(), threading.Event()
        class BlockedEngine(Engine):
            def transcribe_samples(self, samples, **options):
                entered.set()
                if not release.wait(5):
                    raise RuntimeError('Test engine release missing')
                return super().transcribe_samples(samples, **options)
        events = []
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=BlockedEngine(), scorer_factory=EnergyScore)
        stopping = None
        try:
            await pipeline.start()
            pipeline.queue.put(job('mic', 0))
            for _ in range(200):
                if entered.is_set():
                    break
                await asyncio.sleep(0.005)
            assert entered.is_set()
            for state in pipeline.sources.values():
                state.ended = True
            async def deadline_reached():
                raise TimeoutError
            monkeypatch.setattr(pipeline.idle, 'wait', deadline_reached)
            stopping = asyncio.create_task(pipeline.stop())
            for _ in range(200):
                if pipeline.closed:
                    break
                await asyncio.sleep(0.005)
            assert pipeline.closed and not stopping.done()
            release.set()
            await asyncio.wait_for(stopping, 2)
            assert any(e.get('code') == 'LIVE_FINALIZATION_DEFERRED' for e in events)
        finally:
            release.set()
            if stopping:
                await stopping
            await pipeline.close()
    asyncio.run(run())


def test_prepared_vad_sessions_are_reset_and_reused_before_first_recording():
    async def run():
        class PreparedScore(EnergyScore):
            def __init__(self):
                self.warmups = 0
            def warmup(self):
                self.warmups += 1
        scores = {}
        def factory():
            scorer = PreparedScore()
            scores[len(scores)] = scorer
            return scorer
        async def emit(event):
            pass
        first = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=factory)
        second = None
        try:
            await first.start()
            prepared = {name: state.vad.scorer for name, state in first.sources.items()}
            assert len(scores) == 2 and all(s.warmups == 1 for s in scores.values())
            await first.close()
            def forbidden():
                raise AssertionError('VAD initialized again during session startup')
            second = StreamingPipeline(configuration(), emit, engine=first.engine, prewarmed=True,
                                       scorers=prepared, scorer_factory=forbidden)
            await second.start()
            assert all(second.sources[name].vad.scorer is scorer for name, scorer in prepared.items())
            assert all(not state.vad.active and state.vad.cursor == 0 for state in second.sources.values())
        finally:
            await first.close()
            if second:
                await second.close()
    asyncio.run(run())
