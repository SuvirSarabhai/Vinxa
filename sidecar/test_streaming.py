import asyncio
from dataclasses import dataclass
import threading
import time

import numpy as np
import pytest

from sidecar.audio_buffer import AudioBuffer
from sidecar.engine import WordInference
from sidecar.local_agreement import Word
from sidecar.protocol import AudioFrame, ProtocolError, validate
from sidecar.scheduling import FairQueue
from sidecar.streaming import StreamingPipeline, StreamingSettings, Utterance, Job, SourceState
from sidecar.local_agreement import LocalAgreement


class EnergyScore:
    def reset(self):
        pass

    def __call__(self, samples):
        return 0.9 if np.max(np.abs(samples)) > 0.01 else 0.0


class Engine:
    def __init__(self):
        self.loads = self.warmups = self.active = self.maximum = 0
        self.calls = []
        self.entered = threading.Event()
        self.release = None
        self.fail = False

    def load(self):
        self.loads += 1

    def warmup(self, **kwargs):
        self.warmups += 1

    def transcribe_samples(self, audio, *, offset, **kwargs):
        self.active += 1
        self.maximum = max(self.maximum, self.active)
        self.calls.append(float(np.mean(audio)))
        self.entered.set()
        try:
            if self.release:
                self.release.wait(2)
            if self.fail:
                raise RuntimeError("private-runtime-marker")
            time.sleep(0.001)
            return WordInference((Word("scripted", offset + 160, offset + 1600),), 0.001)
        finally:
            self.active -= 1


def configuration():
    return {"model": "base.en", "language": "en", "sessionId": "00000000-0000-4000-8000-000000000001",
            "generation": 0, "enabledSources": ["mic", "system"]}


def frame(source, value=3000):
    return AudioFrame(source, np.full(1600, value, dtype="<i2").tobytes())


def test_audio_buffer_window_bounds_and_trim():
    buffer = AudioBuffer(3200, 16000)
    assert buffer.append(np.arange(1600)) == 0
    assert buffer.append(np.arange(3200)) == 1600
    assert buffer.start == 17600 and buffer.end == 20800
    audio, start = buffer.snapshot(18000, 19000)
    assert len(audio) == 1000 and start == 18000
    buffer.trim(20800)
    assert not buffer.chunks and not len(buffer.snapshot()[0])


def test_buffer_snapshot_spans_chunks_and_does_not_alias_retained_audio():
    buffer = AudioBuffer(16000)
    buffer.append(np.arange(1000, dtype=np.float32))
    buffer.append(np.arange(1000, 2000, dtype=np.float32))
    audio, start = buffer.snapshot(950, 1050)
    assert start == 950
    np.testing.assert_array_equal(audio, np.arange(950, 1050, dtype=np.float32))
    audio[:] = -1
    np.testing.assert_array_equal(buffer.snapshot(950, 1050)[0], np.arange(950, 1050, dtype=np.float32))


def test_final_batch_keeps_utterance_ids_timestamps_and_sources_separate():
    async def run():
        events = []
        async def emit(event):
            validate('event', event)
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            first = Job(Utterance('mic', 1, 0, 0, LocalAgreement()), np.ones(16000), 0, 16000, True)
            second = Job(Utterance('mic', 2, 0, 16000, LocalAgreement(16000)), np.ones(16000), 16000, 32000, True)
            assert pipeline.queue.put(second)
            batch = await pipeline._batch_finals(first)
            assert len(batch.parts) == 2 and len(batch.samples) == 32000
            await pipeline._finish_final_batch(pipeline.sources['mic'], batch, [Word('first', 100, 8000), Word('second', 17000, 24000)])
            await pipeline._flush_events()
            finals = [e for e in events if e['type'] == 'final' and e['text']]
            assert [e['text'] for e in finals] == ['first', 'second']
            assert finals[0]['id'] != finals[1]['id']
            assert [e['startMs'] for e in finals] == [6, 1062]
            assert all(e['source'] == 'mic' for e in finals)
            remote = Job(Utterance('system', 1, 0, 0, LocalAgreement()), np.ones(16000), 0, 16000, True)
            assert pipeline.queue.put(remote)
            assert not (await pipeline._batch_finals(first)).parts
            assert pipeline.queue.peek('system') is remote
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_scheduling_preserves_oldest_uncommitted_audio_and_full_final_snapshot():
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        pipeline.sources['mic'] = state
        state.buffer.append(np.ones(160000))
        state.current = Utterance('mic', 1, 0, 0, LocalAgreement())
        try:
            await pipeline._schedule(state, False, 160000)
            assert pipeline.queue.peek('mic').start == 0
            assert pipeline.queue.peek('mic').end == 96000
            assert state.current.last_pass_sample == 160000
            await pipeline._schedule(state, True, 160000)
            assert pipeline.queue.pending['mic'][-1].start == 0
            assert pipeline.queue.pending['mic'][-1].end == 160000
            assert state.lost_through == 0
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_final_replaces_queued_preview_without_a_redundant_encoder_pass():
    async def run():
        queue = FairQueue(["mic"], 2)
        utterance = Utterance("mic", 1, 0, 0, LocalAgreement())
        live = Job(utterance, np.zeros(16000), 0, 16000, False)
        final = Job(utterance, np.zeros(32000), 0, 32000, True)
        assert queue.put(live) and queue.put(final)
        assert queue.depth == 1
        assert await queue.get() is final
        queue.close()
    asyncio.run(run())


def test_other_source_final_does_not_suppress_live_preview():
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        pipeline.sources['mic'] = state
        state.buffer.append(np.ones(16000))
        state.current = Utterance('mic', 1, 0, 0, LocalAgreement())
        remote = Job(Utterance('system', 1, 0, 0, LocalAgreement()), np.ones(16000), 0, 16000, True)
        try:
            assert pipeline.queue.put(remote)
            pipeline.current_job = remote
            await pipeline._schedule(state, False, state.buffer.end)
            assert pipeline.queue.peek('mic') is not None
            assert not pipeline.queue.peek('mic').final
            assert (await pipeline.queue.get()).source == 'mic'
            assert await pipeline.queue.get() is remote
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_waiting_preview_refreshes_after_commit_without_skipping_audio_or_crossing_turns():
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        utterance = Utterance('mic', 1, 0, 0, LocalAgreement())
        state.current = utterance
        state.buffer.append(np.arange(48000, dtype=np.float32))
        job = Job(utterance, np.zeros(16000), 0, 16000, False)
        created = job.created
        try:
            utterance.agreement.committed_through = 16000
            pipeline._refresh_preview(state, job)
            assert job.start == 11200 and job.end == 48000
            np.testing.assert_array_equal(job.samples, np.arange(11200, 48000, dtype=np.float32))
            assert job.created == created
            assert utterance.last_pass_sample == 48000
            state.buffer.append(np.zeros(16000))
            job.final = True
            pipeline._refresh_preview(state, job)
            assert job.end == 48000  # Finals are immutable.
            job.final = False
            state.current = Utterance('mic', 2, 0, 48000, LocalAgreement(48000))
            pipeline._refresh_preview(state, job)
            assert job.end == 48000  # No extension into the next turn.
            state.current = utterance
            state.epoch += 1
            pipeline._refresh_preview(state, job)
            assert job.end == 48000  # No extension across pause/gap epochs.
            state.epoch -= 1
            state.buffer.trim(32000)
            retained = job.samples.copy()
            pipeline._refresh_preview(state, job)
            assert job.start == 11200  # Keep the saved copy of evicted audio.
            np.testing.assert_array_equal(job.samples, retained)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_empty_full_window_advances_live_scan_without_committing_or_discarding_final_audio():
    async def run():
        class EmptyThenWords(Engine):
            def __init__(self):
                super().__init__()
                self.offsets = []
            def transcribe_samples(self, audio, *, offset, **kwargs):
                self.offsets.append(offset)
                words = () if len(self.offsets) == 1 else (Word(' later', offset + 160, offset + 1600),)
                return WordInference(words, 0.001)
        engine, events = EmptyThenWords(), []
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            state = pipeline.sources['mic']
            state.current = Utterance('mic', 1, state.epoch, 0, LocalAgreement())
            original = np.ones(192000, dtype=np.float32) * 0.1
            state.buffer.append(original)
            await pipeline._schedule(state, False, 96000)
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert state.current.preview_scanned_through == 96000
            assert state.final_through == state.current.agreement.committed_through == 0
            np.testing.assert_array_equal(state.buffer.snapshot()[0], original)
            await pipeline._schedule(state, False, 192000)
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert engine.offsets == [0, 91200]  # Retain the 0.3s overlap.
            assert any(event.get('text') == 'later' for event in events)
            # Finalization can retry the initially unrecognized prefix.
            await pipeline._schedule(state, True, 192000)
            final = pipeline.queue.peek('mic')
            assert final.final and final.start == 0 and final.end == 192000
            np.testing.assert_array_equal(final.samples, original)
        finally:
            await pipeline.close()
    asyncio.run(run())


@pytest.mark.parametrize('case', ['short', 'final', 'words', 'old_epoch', 'different_turn'])
def test_empty_window_progress_does_not_skip_short_or_unrelated_work(case):
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        utterance = Utterance('mic', 1, 0, 0, LocalAgreement())
        state.current = utterance
        end = 16000 if case == 'short' else 96000
        job = Job(utterance, np.zeros(end, dtype=np.float32), 0, end, case == 'final')
        words = [Word('known', 160, 1600)] if case == 'words' else []
        if case == 'old_epoch':
            state.epoch += 1
        if case == 'different_turn':
            state.current = Utterance('mic', 2, 0, 96000, LocalAgreement(96000))
        try:
            pipeline._advance_empty_preview(state, job, words)
            assert utterance.preview_scanned_through == 0
            assert utterance.agreement.committed_through == 0
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_backlog_preview_shows_current_audio_without_skipping_older_finals():
    async def run():
        class OrderedEngine(Engine):
            def __init__(self):
                super().__init__()
                self.offsets = []
                self.finish_history = threading.Event()
            def transcribe_samples(self, audio, *, offset, **kwargs):
                self.offsets.append(offset)
                if len(self.offsets) == 2 and not self.finish_history.wait(5):
                    raise RuntimeError('Test history gate was not released')
                words = [Word(' word', offset + 160, offset + 1600)]
                if offset == 0 and len(audio) >= 32000:
                    words.append(Word(' second', 16160, 17600))
                return WordInference(tuple(words), 0.001)
        events, engine = [], OrderedEngine()
        shown = asyncio.Event()
        async def emit(event):
            events.append(event)
            if event['type'] == 'partial' and event.get('text'):
                shown.set()
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore,
                                     settings=StreamingSettings(queue_per_source=1))
        try:
            await pipeline.start()
            pipeline.worker.cancel()
            await asyncio.gather(pipeline.worker, return_exceptions=True)
            state = pipeline.sources['mic']
            state.buffer.append(np.ones(224000, dtype=np.float32) * 0.1)
            for number, start in [(1, 0), (2, 16000)]:
                utterance = Utterance('mic', number, state.epoch, start, LocalAgreement(start))
                final = Job(utterance, np.ones(16000, dtype=np.float32) * 0.1, start, start + 16000, True)
                if not pipeline.queue.put(final):
                    assert await pipeline.queue.defer_final(final)
            state.current = Utterance('mic', 3, state.epoch, 32000, LocalAgreement(32000))
            await pipeline._schedule(state, False, state.buffer.end)
            assert pipeline.queue.previews['mic'] is not None
            pipeline.worker = asyncio.create_task(pipeline._run())
            await asyncio.wait_for(shown.wait(), 3)
            assert engine.offsets[0] == 128000  # Freshest six seconds, not the old prefix.
            assert state.final_through == 0 and state.buffer.start == 0
            assert state.current.agreement.committed_through == 32000
            assert not any(event['type'] == 'final' for event in events)
            engine.finish_history.set()
            await asyncio.wait_for(pipeline.idle.wait(), 3)
            finals = [event for event in events if event['type'] == 'final' and event.get('text')]
            assert [event['id'].rsplit(':', 2)[-2] for event in finals] == ['1', '2']
            assert state.final_through == 17600  # New preview did not commit past old history.
            preview_id = next(event['id'] for event in events if event['type'] == 'partial')
            await pipeline._schedule(state, True, state.buffer.end)
            await asyncio.wait_for(pipeline.idle.wait(), 3)
            assert any(event['type'] == 'final' and event['id'] == preview_id for event in events)
        finally:
            engine.finish_history.set()
            await pipeline.close()
    asyncio.run(run())


def test_previous_slow_inference_does_not_add_three_second_scheduling_delay():
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        pipeline.sources['mic'] = state
        state.buffer.append(np.ones(16000, dtype=np.float32) * 0.1)
        state.current = Utterance('mic', 1, 0, 0, LocalAgreement(), last_pass_sample=16000)
        # Keep VAD in an existing turn; test cadence, not attack detection.
        state.vad.feed = lambda samples: []
        state.vad.last_stats = {}
        pipeline.inference_seconds = 8
        try:
            await pipeline._process(state, np.ones(16000, dtype=np.float32) * 0.1)
            assert pipeline.queue.peek('mic').end == 32000
        finally:
            await pipeline.close()
    asyncio.run(run())


@pytest.mark.parametrize('invalidate', [False, True])
@pytest.mark.parametrize('batched', [False, True])
def test_words_appear_while_native_final_decode_is_still_running(invalidate, batched):
    async def run():
        class ProgressiveEngine(Engine):
            def __init__(self):
                super().__init__()
                self.continue_decode = threading.Event()
            def transcribe_samples(self, audio, *, offset, on_progress, **kwargs):
                words = (Word(' early words', offset + 160, offset + 1600),)
                result = WordInference(words, 0.1, started_monotonic_seconds=1, completed_monotonic_seconds=1.1)
                on_progress(result)
                self.entered.set()
                if not self.continue_decode.wait(3):
                    raise RuntimeError('Test decoder was not released')
                if batched:
                    result = WordInference(words + (Word(' later turn', 16160, 17600),), 0.2,
                                           started_monotonic_seconds=1, completed_monotonic_seconds=1.2)
                on_progress(result)
                return result
        events, engine = [], ProgressiveEngine()
        preview_seen = asyncio.Event()
        async def emit(event):
            events.append(event)
            if event['type'] == 'partial' and event.get('text'):
                preview_seen.set()
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            state = pipeline.sources['mic']
            utterance = Utterance('mic', 1, state.epoch, 0, LocalAgreement())
            final = Job(utterance, np.ones(16000, dtype=np.float32) * 0.1, 0, 16000, True)
            pipeline.idle.clear()
            assert pipeline.queue.put(final)
            if batched:
                following = Utterance('mic', 2, state.epoch, 16000, LocalAgreement(16000))
                assert pipeline.queue.put(Job(following, final.samples.copy(), 16000, 32000, True))
            await asyncio.wait_for(preview_seen.wait(), 2)
            assert pipeline.busy and not engine.continue_decode.is_set()
            assert not any(event['type'] == 'final' for event in events)
            assert state.final_through == utterance.agreement.committed_through == 0
            if invalidate:
                state.epoch += 1
                pipeline.paused = True
            before = len([event for event in events if event['type'] in ('partial', 'final')])
            engine.continue_decode.set()
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            finals = [event for event in events if event['type'] == 'final']
            if invalidate:
                assert not finals
                assert len([event for event in events if event['type'] in ('partial', 'final')]) == before
            else:
                assert len(finals) == (2 if batched else 1)
                preview = next(event for event in events if event['type'] == 'partial')
                assert finals[0]['id'] == preview['id']
                assert finals[0]['text'] == 'early words'
                if batched:
                    assert finals[1]['text'] == 'later turn' and finals[1]['id'] != finals[0]['id']
        finally:
            engine.continue_decode.set()
            await pipeline.close()
    asyncio.run(run())


@pytest.mark.parametrize('case', ['covered', 'new_audio', 'different_audio', 'next_turn', 'old_epoch', 'no_words', 'word_past_end'])
def test_completed_preview_reuse_requires_full_final_coverage(case):
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        state = SourceState('mic', pipeline.settings, EnergyScore())
        pipeline.sources['mic'] = state
        utterance = Utterance('mic', 1, 0, 0, LocalAgreement())
        job = Job(utterance, np.ones(16000, dtype=np.float32), 0, 16000, False)
        final = Job(utterance, np.ones(12800, dtype=np.float32), 0, 12800, True)
        words = [Word('spoken', 1600, 8000)]
        if case == 'new_audio':
            final.end, final.samples = 32000, np.ones(32000, dtype=np.float32)
        elif case == 'different_audio':
            final.samples[0] = 0
        elif case == 'next_turn':
            final.utterance = Utterance('mic', 2, 0, 0, LocalAgreement())
        elif case == 'old_epoch':
            state.epoch = 1
        elif case == 'no_words':
            words = []
        elif case == 'word_past_end':
            words = [Word('trailing', 10000, 15000)]
        try:
            assert pipeline.queue.put(final)
            reused = await pipeline._promote_completed_preview(job, words)
            assert reused is (case == 'covered')
            assert job.final is reused
            assert pipeline.queue.depth == (0 if reused else 1)
            if not reused:
                assert pipeline.queue.peek('mic') is final
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_covered_final_is_published_with_one_inference_when_preview_finishes():
    async def run():
        events, engine = [], Engine()
        engine.release = threading.Event()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            utterance = Utterance('mic', 1, 0, 0, LocalAgreement())
            preview = Job(utterance, np.ones(16000, dtype=np.float32) * 0.1, 0, 16000, False)
            pipeline.idle.clear()
            assert pipeline.queue.put(preview)
            async with asyncio.timeout(2):
                while not engine.entered.is_set():
                    await asyncio.sleep(0.001)
            final = Job(utterance, preview.samples[:12800].copy(), 0, 12800, True)
            assert pipeline.queue.put(final)
            engine.release.set()
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert len(engine.calls) == 1
            finals = [event for event in events if event['type'] == 'final' and event['text']]
            assert len(finals) == 1 and finals[0]['text'] == 'scripted'
            assert finals[0]['id'].endswith(':mic:1:0')
        finally:
            engine.release.set()
            await pipeline.close()
    asyncio.run(run())


def test_queued_pass_trims_audio_already_committed_by_the_previous_job():
    async def run():
        class OffsetEngine(Engine):
            def __init__(self):
                super().__init__()
                self.offsets = []
            def transcribe_samples(self, audio, *, offset, **kwargs):
                self.offsets.append(offset)
                return WordInference((Word("word" + str(len(self.offsets)), offset + 160, offset + len(audio)),), 0.001)
        engine = OffsetEngine()
        async def emit(event):
            validate("event", event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            state = pipeline.sources["mic"]
            state.buffer.append(np.zeros(48000))
            utterance = Utterance("mic", 1, 0, 0, LocalAgreement())
            pipeline.idle.clear()
            assert pipeline.queue.put(Job(utterance, np.zeros(16000), 0, 16000, True))
            assert pipeline.queue.put(Job(utterance, np.zeros(48000), 0, 48000, True))
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert engine.offsets == [0, 16000 - round(pipeline.settings.overlap_seconds * 16000)]
            assert state.final_through == 48000
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_audio_age_does_not_count_inference_twice_and_fallback_is_labelled_separately():
    async def run():
        async def emit(event):
            pass
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        job = Job(Utterance('mic', 1, 0, 0, LocalAgreement()), np.zeros(16000), 0, 16000, False,
                  created=9.0, frames=({'startSample': 14400, 'sampleCount': 1600, 'captureTimeMs': 9900},))
        try:
            # Window ends at t=10; result at t=12. A two-second inference is
            # already included in that age, so this must be two, not four.
            pipeline.inference_seconds = 2
            assert pipeline._job_delay(job, now=12) == (2, True)
            # No more packets arrive after speech stops: age still advances.
            assert pipeline._job_delay(job, now=14) == (4, True)
            job.frames = ()
            assert pipeline._job_delay(job, now=12) == (3, False)
            # A refreshed window's capture time takes precedence over old job age.
            job.frames = ({'startSample': 14400, 'sampleCount': 1600, 'captureTimeMs': 11400},)
            assert pipeline._job_delay(job, now=12) == (0.5, True)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_slow_inference_warning_is_rate_limited_and_not_reported_during_pause():
    async def run():
        events = []
        async def emit(event):
            validate("event", event)
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            await pipeline._warn_if_slow(3)
            await pipeline._flush_events()
            assert not any(e.get('code') == 'INFERENCE_SLOW' for e in events)
            await pipeline._warn_if_slow(3.1)
            await pipeline._warn_if_slow(12)
            await pipeline._flush_events()
            assert sum(e.get("code") == "INFERENCE_SLOW" for e in events) == 1
            message = next(e['message'] for e in events if e.get('code') == 'INFERENCE_SLOW')
            assert 'queued or processing' in message
            assert 'not measured word-to-screen' in message
            assert '3-second live target is not being met' not in message
            pipeline.paused = True
            pipeline.last_slow_warning = float('-inf')
            await pipeline._warn_if_slow(30)
            await pipeline._flush_events()
            assert sum(e.get("code") == "INFERENCE_SLOW" for e in events) == 1
        finally:
            await pipeline.close()
    asyncio.run(run())


@dataclass
class StubJob:
    source: str
    key: str
    final: bool = False


def test_fair_queue_coalesces_bounded_backpressure_and_round_robin():
    async def run():
        queue = FairQueue(["mic", "system"], 2)
        assert queue.put(StubJob("mic", "one"))
        assert queue.put(StubJob("mic", "one"))
        assert queue.depth == 1
        assert queue.put(StubJob("mic", "two", True))
        assert queue.put(StubJob("mic", "three", True))  # evicts stale partial
        assert not queue.put(StubJob("mic", "four", True))
        assert queue.put(StubJob("system", "remote", True))
        assert [(await queue.get()).source for _ in range(3)] == ["mic", "system", "mic"]
        queue.close()
        assert await queue.get() is None
    asyncio.run(run())


def test_one_model_two_independent_sources_partial_final_and_padding():
    async def run():
        events, engine = [], Engine()
        async def emit(event):
            validate("event", event)
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            assert engine.loads == engine.warmups == 1 and pipeline.ready
            await pipeline.anchor("mic", 0)
            await pipeline.anchor("system", 32000)
            for _ in range(12):
                await pipeline.ingest(frame("mic", 3000))
                await pipeline.ingest(frame("system", 6000))
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            for _ in range(12):
                await pipeline.ingest(frame("mic", 3000))
                await pipeline.ingest(frame("system", 6000))
            await pipeline.source_end("mic", 123)
            await pipeline.source_end("system", 321)
            await pipeline.stop()
            assert engine.maximum == 1 and engine.loads == 1
            texts = [e for e in events if e["type"] in ("partial", "final") and e["text"]]
            assert {e["source"] for e in texts} == {"mic", "system"}
            finals = [e for e in texts if e["type"] == "final"]
            assert len({e["id"] for e in finals}) == len(finals)
            assert all(e["startMs"] >= 2000 for e in texts if e["source"] == "system")
            assert pipeline.sources["mic"].expected == 24 * 1600 - 123
            assert pipeline.sources["system"].expected == 32000 + 24 * 1600 - 321
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_echo_cancels_only_provisional_mic_row_through_real_event_pipeline():
    async def run():
        events = []
        async def emit(event):
            validate("event", event)
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            remote = Utterance("system", 1, 0, 0, LocalAgreement())
            mic = Utterance("mic", 1, 0, 0, LocalAgreement())
            words = [Word("We will review the project tomorrow.", 0, 16000)]
            await pipeline._text(remote, words, True)
            await pipeline._text(mic, words, False)
            await pipeline._text(mic, words, True)
            await pipeline._flush_events()
            text = [event for event in events if event["type"] in ("partial", "final")]
            assert [event["source"] for event in text] == ["system", "mic", "mic"]
            assert text[0]["text"] == words[0].text
            assert text[1]["id"] == text[2]["id"]
            assert text[1]["text"] and text[2]["text"] == ""
            assert text[2]["type"] == "final"
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_silence_does_not_run_inference_or_emit_transcripts():
    async def run():
        events, engine = [], Engine()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        await pipeline.start()
        for source in ("mic", "system"):
            await pipeline.anchor(source, 0)
            for _ in range(30):
                await pipeline.ingest(frame(source, 0))
        await pipeline.stop()
        assert not engine.calls
        assert not [e for e in events if e["type"] in ("partial", "final")]
    asyncio.run(run())


def test_first_partial_is_scheduled_early_without_increasing_sustained_cadence():
    async def run():
        events, engine = [], Engine()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            await pipeline.anchor("mic", 0)
            for _ in range(8):
                await pipeline.ingest(frame("mic"))
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert len(engine.calls) == 1
            assert any(event["type"] == "partial" and event["text"] for event in events)
            for _ in range(4):
                await pipeline.ingest(frame("mic"))
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert len(engine.calls) == 1
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_forward_capture_gap_reports_loss_and_transcribes_from_the_new_anchor():
    async def run():
        events, engine = [], Engine()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            await pipeline.anchor("mic", 0)
            for _ in range(8):
                await pipeline.ingest(frame("mic"))
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            await pipeline.anchor("mic", 32000, dropped=19200, discontinuity=True)
            after_gap = len(events)
            for _ in range(8):
                await pipeline.ingest(frame("mic"))
            await pipeline.source_end("mic")
            await pipeline.stop()
            resumed = [event for event in events[after_gap:] if event["type"] in ("partial", "final") and event["text"]]
            assert resumed and all(event["startMs"] >= 2000 for event in resumed)
            assert any(event["type"] == "final" for event in resumed)
            assert any(event.get("code") == "AUDIO_DROPPED" and event["recoverable"] for event in events)
            assert not pipeline.failed
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_pause_invalidates_inflight_results_and_resume_requires_anchor():
    async def run():
        events, engine = [], Engine()
        engine.release = threading.Event()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        await pipeline.start()
        try:
            await pipeline.anchor("mic", 0)
            for _ in range(12):
                await pipeline.ingest(frame("mic"))
            assert await asyncio.to_thread(engine.entered.wait, 1)
            await pipeline.pause()
            engine.release.set()
            await asyncio.wait_for(pipeline.idle.wait(), 2)
            assert not [e for e in events if e["type"] in ("partial", "final")]
            await pipeline.resume()
            with pytest.raises(ProtocolError):
                await pipeline.ingest(frame("mic"))
            await pipeline.anchor("mic", 64000)
            await pipeline.ingest(frame("mic"))
            await pipeline.source_end("mic")
            await pipeline.stop()
        finally:
            engine.release.set()
            await pipeline.close()
    asyncio.run(run())


def test_pause_preserves_final_words_when_capture_explicitly_ended_all_sources():
    async def run():
        events, engine = [], Engine()
        engine.release = threading.Event()
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        await pipeline.start()
        try:
            for source in ("mic", "system"):
                await pipeline.anchor(source, 0)
                for _ in range(12):
                    await pipeline.ingest(frame(source))
                await pipeline.source_end(source)
            assert await asyncio.to_thread(engine.entered.wait, 1)
            paused = asyncio.create_task(pipeline.pause())
            await asyncio.sleep(0)
            assert not paused.done()
            engine.release.set()
            await asyncio.wait_for(paused, 2)
            assert {event["source"] for event in events if event["type"] == "final" and event["text"]} == {"mic", "system"}
            assert pipeline.paused
        finally:
            engine.release.set()
            await pipeline.close()
    asyncio.run(run())


def test_model_errors_and_warmup_failures_are_safe_and_never_ready():
    async def run():
        events, engine = [], Engine()
        async def emit(event):
            events.append(event)
        def fail():
            raise RuntimeError("private-marker")
        engine.load = fail
        pipeline = StreamingPipeline(configuration(), emit, engine=engine, scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            assert not pipeline.ready and pipeline.failed
            assert events[-2]["code"] == "MODEL_LOAD_FAILED"
            assert "private-marker" not in str(events)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_lost_audio_intervals_are_not_counted_twice():
    async def run():
        events = []
        async def emit(event):
            events.append(event)
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            state = pipeline.sources["mic"]
            await pipeline._loss(state, 0, 1600, "scripted crop")
            await pipeline._loss(state, 0, 1600, "same samples evicted later")
            await pipeline._loss(state, 0, 3200, "next lost interval")
            assert sum(e.get("metrics", {}).get("droppedSamples", 0) for e in events) == 3200
        finally:
            await pipeline.close()
    asyncio.run(run())


@pytest.mark.parametrize("kwargs", [dict(window_seconds=0), dict(buffer_seconds=100), dict(queue_per_source=0)])
def test_settings_bounds(kwargs):
    with pytest.raises(ValueError):
        StreamingSettings(**kwargs)
