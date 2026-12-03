"""Per-source streaming, bounded windows and a single shared model worker."""

import asyncio
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from functools import partial
import os
from time import perf_counter as monotonic

import numpy as np

from .audio_buffer import AudioBuffer
from .diagnostics import Diagnostics
from .dedup import EchoDeduplicator
from .engine import SpeechEngine
from .local_agreement import LocalAgreement
from .protocol import ProtocolError
from .sample_accounting import SampleAccounting
from .scheduling import FairQueue
from .final_spool import FinalSpool
from .vad import SileroScorer, VadGate, VadSettings
from .live_chunks import BacklogPolicy, LiveChunkQueue, quiet_cut
from .performance_log import PerformanceLog


@dataclass(frozen=True)
class StreamingSettings:
    interval: float = 1.0
    window_seconds: float = 6.0
    buffer_seconds: float = 20.0
    overlap_seconds: float = 0.3
    queue_per_source: int = 2
    input_frames_per_source: int = 32
    event_queue_size: int = 256
    beam_size: int = 1
    cpu_threads: int = 4
    vad: VadSettings = field(default_factory=VadSettings)

    def __post_init__(self):
        if not 0.25 <= self.interval <= 3 or not 2 <= self.window_seconds <= 20:
            raise ValueError("Invalid streaming interval/window")
        if not self.window_seconds <= self.buffer_seconds <= 30 or not 0 <= self.overlap_seconds <= 1:
            raise ValueError("Invalid streaming buffer/overlap")
        if not all(isinstance(value, int) and not isinstance(value, bool) for value in
                   (self.queue_per_source, self.input_frames_per_source, self.event_queue_size, self.beam_size, self.cpu_threads)) or not 1 <= self.queue_per_source <= 8 or not 1 <= self.beam_size <= 5 or not 1 <= self.cpu_threads <= 16:
            raise ValueError("Invalid streaming worker settings")
        if not 1 <= self.input_frames_per_source <= 64 or not 4 <= self.event_queue_size <= 512:
            raise ValueError("Invalid handoff queue bounds")

    @classmethod
    def environment(cls):
        return cls(interval=float(os.environ.get("VINXA_STREAM_INTERVAL_SECONDS", "1")),
                   window_seconds=float(os.environ.get("VINXA_STREAM_WINDOW_SECONDS", "6")),
                   buffer_seconds=float(os.environ.get("VINXA_MAX_BUFFER_SECONDS", "20")),
                   overlap_seconds=float(os.environ.get("VINXA_STREAM_OVERLAP_SECONDS", "0.3")),
                   queue_per_source=int(os.environ.get("VINXA_MAX_QUEUE_PER_SOURCE", "2")),
                   beam_size=int(os.environ.get("VINXA_BEAM_SIZE", "1")),
                   cpu_threads=int(os.environ.get("VINXA_CPU_THREADS", "4")),
                   vad=VadSettings(threshold=float(os.environ.get("VINXA_VAD_THRESHOLD", "0.5")),
                                   release=float(os.environ.get("VINXA_VAD_RELEASE", "0.35"))))


@dataclass
class Utterance:
    source: str
    number: int
    epoch: int
    start: int
    agreement: LocalAgreement
    chunk: int = 0
    provisional: bool = False
    provisional_start: int = 0
    provisional_end: int = 0
    last_pass_sample: int = 0
    ended_at_ms: float | None = None
    # Progress through a fully decoded but empty live window is independent of
    # committed text. Finals may still revisit its audio; this is not a commit.
    preview_scanned_through: int = 0
    inferred_through: int = 0


@dataclass
class Job:
    utterance: Utterance
    samples: np.ndarray
    start: int
    end: int
    final: bool
    created: float = field(default_factory=monotonic)
    timing: dict = field(default_factory=dict)
    frames: tuple = ()
    running_at: float | None = None
    parts: tuple = ()
    preview_only: bool = False

    @property
    def source(self):
        return self.utterance.source

    @property
    def key(self):
        return self.source, self.utterance.number


class SourceState:
    def __init__(self, source, settings, scorer):
        self.source = source
        self.buffer = AudioBuffer(round(settings.buffer_seconds * 16000))
        self.vad = VadGate(scorer, settings.vad)
        self.epoch = self.number = self.expected = 0
        self.final_through = 0
        self.lost_through = 0
        self.anchored = self.ended = self.ending = False
        self.cursor = 0
        self.inbox = asyncio.Queue(maxsize=settings.input_frames_per_source)
        self.consumer = None
        self.working = False
        self.active_input_samples = self.processing_samples = self.queued_samples = 0
        self.accounting = SampleAccounting()
        self.unreported_drops = 0
        self.held = self.current = None
        self.frame_history = deque(maxlen=400)
        self.next_sequence = None


class StreamingPipeline:
    def __init__(self, config, emit, *, settings=None, engine=None, scorer_factory=SileroScorer, prewarmed=False, scorers=None):
        self.config, self.emit = config, emit
        self.prewarmed = prewarmed
        self.settings = settings or StreamingSettings.environment()
        self.engine = engine or SpeechEngine(config["model"], cpu_threads=self.settings.cpu_threads, local_files_only=True,
                                            model_path=os.environ.get("VINXA_SPEECH_MODEL_PATH") or None)
        self.scorer_factory = scorer_factory
        self.prepared_scorers = scorers or {}
        self.diagnostics = Diagnostics()
        self.dedup = EchoDeduplicator()
        self.last_dequeued = {}
        self.sources = {}
        self.final_spool = FinalSpool(config['sessionId'], root=os.environ.get('VINXA_INFERENCE_SPOOL_ROOT'))
        self.post_refinement = os.environ.get('VINXA_POST_RECORDING_REFINEMENT') == '1'
        self.text_only = self.post_refinement and os.environ.get('VINXA_LIVE_TEXT_ONLY') == '1'
        self.backlog = BacklogPolicy(float(os.environ.get('VINXA_LIVE_SOFT_BACKLOG_SECONDS', '3')),
                                     float(os.environ.get('VINXA_LIVE_HARD_BACKLOG_SECONDS', '8')))
        self.live_gaps = {}
        self.performance = PerformanceLog() if self.text_only else None
        self.queue = (LiveChunkQueue(config['enabledSources'], self.settings.queue_per_source, coalesce_samples=64000) if self.text_only else
                      FairQueue(config["enabledSources"], self.settings.queue_per_source,
                                spool=self.final_spool, latest_only=self.post_refinement))
        self.queue.observe = self._observe_queue
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="vinxa-inference")
        self.worker = None
        self.lag_monitor = None
        self.current_job = None
        self.inference_seconds = 0.0
        self.last_slow_warning = float('-inf')
        self.last_backlog_warning = float('-inf')
        self.live_jobs_deferred = 0
        self.vad_executor = ThreadPoolExecutor(max_workers=len(config["enabledSources"]), thread_name_prefix="vinxa-vad")
        self.outbox = asyncio.Queue(maxsize=self.settings.event_queue_size)
        self.sender = None
        self.close_task = None
        self.sending = self.emission_failed = False
        self.ready = self.paused = self.closed = self.failed = self.busy = False
        self.idle = asyncio.Event()
        self.idle.set()

    def _observe_queue(self, stage, job):
        if stage == 'queue_deferred_to_refinement':
            self.live_jobs_deferred += 1
            if self.text_only:
                self._live_gap(job.source, job.start, job.end, 'queue_capacity')
        self.diagnostics.record(stage, job.source, job.end - job.start, start=job.start, end=job.end,
                                utterance=job.utterance.number, final=job.final,
                                age_ms=(monotonic() - job.created) * 1000, queue_depth=self.queue.depth)

    def _discard_events(self, reason):
        while not self.outbox.empty():
            event, _ = self.outbox.get_nowait()
            if "source" in event:
                self.diagnostics.record(reason, event["source"])
            self.outbox.task_done()

    def _refresh_idle(self):
        if (not self.busy and not self.queue.depth and not self.sending and self.outbox.empty()
                and all(not state.working and state.inbox.empty() for state in self.sources.values())):
            self.idle.set()
        else:
            self.idle.clear()

    async def _send_events(self):
        while True:
            event, trace = await self.outbox.get()
            self.sending = True
            try:
                if event.get("source") == "mic" and hasattr(self, "mic_epoch") and (
                        self.mic_muted or event.get("micEpoch") != self.mic_epoch):
                    continue
                if (event["type"] == "partial" and trace and
                        trace["epoch"] != self.sources[event["source"]].epoch):
                    self.diagnostics.record("event_discarded_invalidated", event["source"])
                    continue
                if "timing" in event:
                    event["timing"]["emittedMs"] = monotonic() * 1000
                await self.emit(event)
                if trace:
                    self.diagnostics.record("text_emitted", event["source"], **trace)
            except asyncio.CancelledError:
                if "source" in event:
                    self.diagnostics.record("event_delivery_interrupted", event["source"])
                raise
            except Exception:
                self.failed = self.emission_failed = True
                self.ready = False
                if "source" in event:
                    self.diagnostics.record("event_delivery_failed", event["source"])
                return
            finally:
                self.outbox.task_done()
                if self.emission_failed:
                    self._discard_events('event_discarded_transport_failure')
                self.sending = False
                self._refresh_idle()

    async def _emit(self, event, trace=None):
        if self.emission_failed:
            raise ProtocolError("EMISSION_FAILED", "Local event delivery failed", False)
        payload = {**event, "sessionId": self.config["sessionId"], "generation": self.config["generation"]}
        if event.get("source") == "mic" and hasattr(self, "mic_epoch"):
            payload["micEpoch"] = self.mic_epoch
        await self.outbox.put((payload, trace))
        if self.emission_failed:
            self._discard_events("event_discarded_transport_failure")
            raise ProtocolError("EMISSION_FAILED", "Local event delivery failed", False)
        self.idle.clear()
        await asyncio.sleep(0)

    async def _flush_events(self):
        if not self.emission_failed:
            try:
                await asyncio.wait_for(self.outbox.join(), 5)
            except TimeoutError:
                raise ProtocolError('EVENT_DRAIN_TIMEOUT', 'Transcript delivery did not finish. Saved audio is retained; check the meeting in Library.') from None

    async def status(self, status, **extra):
        await self._emit({"type": "status", "status": status, **extra})

    async def error(self, code, message, recoverable=True):
        await self._emit({"type": "error", "code": code, "message": message, "recoverable": recoverable})

    async def start(self):
        loop = asyncio.get_running_loop()
        self.sender = asyncio.create_task(self._send_events())
        failure_code = "MODEL_LOAD_FAILED"
        prepared_at = monotonic()
        if self.performance:
            self.performance.record('configuration', model=self.config['model'], language=self.config['language'],
                compute_type='int8', device='cpu', cpu_threads=self.settings.cpu_threads, num_workers=1,
                beam_size=1, temperature=0, condition_on_previous_text=False, without_timestamps=True,
                word_timestamps=False, vad_filter=False, upstream_vad=True, initial_prompt=False,
                hotwords_count=sum(bool(word.strip()) for word in (getattr(self.engine, 'hotwords', '') or '').split(',')),
                soft_backlog=self.backlog.soft, hard_backlog=self.backlog.hard, prewarmed=self.prewarmed)
        try:
            if not self.prewarmed:
                await self.status("loading")
                await loop.run_in_executor(self.executor, self.engine.load)
                if self.performance:
                    self.performance.record('model_loaded', seconds=monotonic() - prepared_at)
            if self.closed:
                return
            failure_code = "WARMUP_FAILED"
            if not self.prewarmed:
                await self.status("warming-up")
                await loop.run_in_executor(self.executor, partial(self.engine.warmup, language=self.config["language"]))
                if self.performance:
                    self.performance.record('model_warmed', since_start_seconds=monotonic() - prepared_at)
            def prepare_scorers():
                result = {}
                for source in self.config['enabledSources']:
                    scorer = self.prepared_scorers.get(source)
                    if scorer is None:
                        scorer = self.scorer_factory()
                        # Exercise ONNX once before any real source frames.
                        warmup = getattr(scorer, 'warmup', None)
                        if warmup:
                            warmup()
                    scorer.reset()
                    result[source] = scorer
                return result
            scorers = await loop.run_in_executor(self.executor, prepare_scorers)
            if self.closed:
                return
            self.sources = {s: SourceState(s, self.settings, scorer) for s, scorer in scorers.items()}
            for state in self.sources.values():
                state.consumer = asyncio.create_task(self._consume(state))
            self.ready = True
            if self.performance:
                self.performance.record('ready', since_start_seconds=monotonic() - prepared_at)
            self.worker = asyncio.create_task(self._run())
            self.lag_monitor = asyncio.create_task(self._monitor_lag())
            await self.status("ready")
            await self._flush_events()
        except asyncio.CancelledError:
            raise
        except Exception:
            self.failed = True
            await self.error(failure_code, "Local model or VAD initialization failed", False)
            await self.status("error")
            await self._flush_events()

    async def _require(self, source=None):
        if not self.ready or self.failed or self.closed:
            raise ProtocolError("NOT_READY", "Transcription engine is unavailable", True)
        if source is not None and source not in self.sources:
            raise ProtocolError("SOURCE_DISABLED", "Audio source is disabled")

    def _job_delay(self, job, now=None):
        """Audio-window age when capture timing exists; job age otherwise.

        Capture timestamps have already been mapped to the sidecar clock.
        Never add inference duration to this age: elapsed inference is already
        included. Neither value measures first visible words in the renderer.
        """
        now = monotonic() if now is None else now
        last = next((frame for frame in reversed(job.frames)
                     if frame['startSample'] < job.end <= frame['startSample'] + frame['sampleCount']
                     and 'captureTimeMs' in frame), None)
        if last is not None:
            captured_end = last['captureTimeMs'] + (job.end - last['startSample']) / 16
            return max(0, now - captured_end / 1000), True
        return max(0, now - job.created), False

    async def _warn_if_slow(self, seconds, *, audio_age=False):
        if (not self.closed and not self.failed and not self.paused and seconds > 3 and
                monotonic() - self.last_slow_warning >= 15):
            self.last_slow_warning = monotonic()
            measurement = (f"Latest audio in a {self.config['model']} processing window is about {seconds:.1f} seconds old. "
                           if audio_age else f"A {self.config['model']} speech job has spent about {seconds:.1f} seconds queued or processing. ")
            await self.error("INFERENCE_SLOW", measurement +
                             "This is a processing estimate, not measured word-to-screen delay. Compare microphone-only with both audio sources to check load. Original audio is saved separately by the desktop app.")

    async def _monitor_lag(self):
        try:
            while not self.closed:
                await asyncio.sleep(1)
                job = self.current_job
                if job is not None and job.utterance.epoch == self.sources[job.source].epoch:
                    seconds, audio_age = self._job_delay(job)
                    await self._warn_if_slow(seconds, audio_age=audio_age)
        except asyncio.CancelledError:
            raise
        except Exception:
            # Transport failure is handled by the sender/owner; a monitor never
            # tears down the capture path or starts another inference worker.
            return

    async def anchor(self, source, sample, dropped=0, *, discontinuity=False):
        await self._require(source)
        state = self.sources[source]
        if self.paused:
            raise ProtocolError("NOT_READY", "Resume before anchoring a source", True)
        if state.anchored and not state.ended and not discontinuity:
            raise ProtocolError("INVALID_CONTROL", "Active source requires an explicit gap control")
        if sample < state.expected:
            raise ProtocolError("INVALID_CONTROL", "Source timeline cannot move backward")
        try:
            await asyncio.wait_for(state.inbox.join(), 15)
        except TimeoutError:
            raise ProtocolError('SOURCE_DRAIN_TIMEOUT', 'Captured audio could not finish entering transcription. Saved audio is retained; check the meeting in Library.') from None
        await self._clear_source(state, sample)
        state.anchored, state.ended, state.ending = True, False, False
        state.accounting.upstream_dropped += dropped
        if dropped or discontinuity:
            await self.error("AUDIO_DROPPED", "Audio discontinuity reported by capture")
            await self.status("listening", metrics={"source": source, "queueDepth": self.queue.depth, "droppedSamples": dropped})

    async def _clear_source(self, state, sample, *, reset_expected=True):
        state.epoch += 1
        if state.current and state.current.provisional:
            await self._text(state.current, [], True)
        state.current = None
        if state.held is not None:
            self._drop_input(state, len(state.held), "context_reset")
            state.held = None
        state.buffer.reset(sample)
        state.vad.reset(sample)
        if reset_expected:
            state.expected = sample
        state.cursor = sample
        state.next_sequence = None
        state.frame_history.clear()
        state.final_through = max(state.final_through, sample)
        state.lost_through = sample
        state.anchored = False
        self.queue.clear(state.source)
        self._refresh_idle()

    async def microphone_state(self, epoch, muted):
        """Local capture-policy barrier, reusing the existing source reset.

        Discard acquisition and queued Local work without flushing it to inference.
        Remote sources and recognition/model policies are left untouched.
        """
        await self._require("mic")
        if epoch < getattr(self, "mic_epoch", 0):
            raise ProtocolError("STALE_MIC_EPOCH", "Stale microphone capture policy", True)
        self.mic_epoch, self.mic_muted = epoch, muted
        state = self.sources["mic"]
        state.epoch += 1
        self.queue.clear("mic")
        self._discard_inbox(state, "context_reset")
        for _ in range(self.outbox.qsize()):
            pending = self.outbox.get_nowait()
            if pending[0].get("source") != "mic":
                self.outbox.put_nowait(pending)
            self.outbox.task_done()
        await asyncio.wait_for(state.inbox.join(), 15)
        await self._clear_source(state, state.expected)
        state.unreported_drops = 0  # Intentional mute discard is not an overload warning.

    def _drop_input(self, state, samples, reason):
        if not samples:
            return
        state.accounting.dropped[reason] += samples
        state.unreported_drops += samples
        reason_code = {"overflow": 1, "pause": 2, "shutdown": 3, "processing_failure": 4, "context_reset": 5}[reason]
        self.diagnostics.record("input_dropped", state.source, samples, reason=reason_code)

    def _discard_inbox(self, state, reason):
        while not state.inbox.empty():
            _, pcm = state.inbox.get_nowait()
            state.queued_samples -= len(pcm) // 2
            self._drop_input(state, len(pcm) // 2, reason)
            state.inbox.task_done()

    async def _report_input_drops(self, state):
        dropped, state.unreported_drops = state.unreported_drops, 0
        if dropped:
            await self.error("AUDIO_DROPPED", "Bounded input handoff discarded audio; numeric diagnostics contain the cause")
            await self.status("processing", metrics={"source": state.source,
                "queueDepth": self.queue.depth, "droppedSamples": dropped})

    async def ingest(self, frame):
        await self._require(frame.source)
        if frame.source == "mic" and getattr(self, "mic_muted", False):
            return
        state = self.sources[frame.source]
        if self.paused or not state.anchored or state.ended or state.ending:
            raise ProtocolError("NOT_READY", "Source must be active and anchored before audio", True)
        if frame.metadata is not None:
            meta = frame.metadata
            if meta["startSample"] != state.expected:
                raise ProtocolError("INVALID_FRAME", "Frame sample clock does not match the source anchor")
            if state.next_sequence is not None and meta["sequence"] < state.next_sequence:
                raise ProtocolError("INVALID_FRAME", "Frame sequence moved backward")
            if state.next_sequence is not None and meta["sequence"] > state.next_sequence:
                self.diagnostics.record("sequence_gap", frame.source,
                    (meta["sequence"] - state.next_sequence) * 1600)
            state.next_sequence = meta["sequence"] + 1
            state.frame_history.append(dict(meta))
        start = state.expected
        state.expected += len(frame.pcm) // 2
        state.accounting.received += len(frame.pcm) // 2
        self.diagnostics.record("ingest_accepted", frame.source, len(frame.pcm) // 2)
        if state.inbox.full():
            _, old = state.inbox.get_nowait()
            state.queued_samples -= len(old) // 2
            self._drop_input(state, len(old) // 2, "overflow")
            state.inbox.task_done()
        state.inbox.put_nowait((start, frame.pcm))
        state.queued_samples += len(frame.pcm) // 2
        self.diagnostics.record("input_enqueued", frame.source, len(frame.pcm) // 2, depth=state.inbox.qsize())
        self.idle.clear()
        await asyncio.sleep(0)

    async def _consume(self, state):
        while not self.closed:
            start, pcm = await state.inbox.get()
            state.queued_samples -= len(pcm) // 2
            state.working = True
            state.active_input_samples = len(pcm) // 2
            try:
                self.diagnostics.record("input_dequeued", state.source, len(pcm) // 2, depth=state.inbox.qsize())
                await self._report_input_drops(state)
                held, state.held = state.held, None
                if held is not None:
                    await self._process(state, held)
                if start != state.cursor:
                    history = list(state.frame_history)
                    await self._clear_source(state, start, reset_expected=False)
                    state.frame_history.extend(f for f in history if f['startSample'] >= start)
                    state.anchored = True
                if self.paused or self.closed:
                    self._drop_input(state, state.active_input_samples, "pause" if self.paused else "shutdown")
                else:
                    state.held = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
                state.cursor = start + len(pcm) // 2
            except asyncio.CancelledError:
                self._drop_input(state, state.active_input_samples, "shutdown")
                raise
            except Exception:
                self._drop_input(state, state.active_input_samples, "processing_failure")
                state.active_input_samples = 0
                self.failed, self.ready = True, False
                self._discard_inbox(state, "processing_failure")
                if not self.emission_failed:
                    await self.error("AUDIO_PROCESSING_FAILED", "Local audio processing failed", False)
                    await self.status("error")
                return
            finally:
                state.active_input_samples = 0
                state.working = False
                state.inbox.task_done()
                self._refresh_idle()

    async def _process(self, state, samples):
        started = monotonic()
        capture_epoch = state.epoch
        state.processing_samples = len(samples)
        try:
            vad_started = monotonic()
            events = await asyncio.get_running_loop().run_in_executor(self.vad_executor, state.vad.feed, samples)
            if state.source == "mic" and capture_epoch != state.epoch:
                self._drop_input(state, len(samples), "context_reset")
                return
            self.diagnostics.record("vad_feed", state.source, len(samples),
                                    duration_ms=(monotonic() - vad_started) * 1000, **state.vad.last_stats)
            state.accounting.processed += len(samples)
            state.processing_samples = 0
            self.diagnostics.record("processed", state.source, len(samples), start=state.buffer.end)
            dropped = state.buffer.append(samples)
            self.diagnostics.record("buffered", state.source, len(samples), buffer_start=state.buffer.start,
                                    buffer_end=state.buffer.end, evicted_samples=dropped)
            if dropped:
                self.diagnostics.record("buffer_evicted", state.source, dropped)
            if dropped and state.current and not self.text_only and state.current.agreement.committed_through < state.buffer.start:
                await self._loss(state, max(state.current.start, state.current.agreement.committed_through),
                                 state.buffer.start, "Uncommitted audio exceeded the bounded buffer")
            if not self.paused and not self.closed:
                await self._vad_events(state, events)
            if not self.paused and state.current:
                # Offer an early provisional hypothesis without increasing the
                # sustained inference rate on CPU. Later passes keep the normal
                # cadence and the queue still coalesces stale live snapshots.
                first_pass = state.current.last_pass_sample == state.current.start
                # Keep capture cadence independent of the preceding inference.
                # The single worker and coalescing queue already bound compute;
                # adding up to three seconds here delays otherwise-idle work.
                interval = (self.backlog.chunk_seconds(self._live_age()) if self.text_only else
                            min(self.settings.interval, 0.6) if first_pass else self.settings.interval)
                if state.buffer.end - state.current.last_pass_sample >= interval * 16000:
                    await self._schedule(state, False, state.buffer.end)
            self.diagnostics.record("ingest_processing", state.source, duration_ms=(monotonic() - started) * 1000)
        except asyncio.CancelledError:
            self._drop_input(state, state.processing_samples, "shutdown")
            raise
        except Exception:
            self._drop_input(state, state.processing_samples, "processing_failure")
            raise
        finally:
            state.processing_samples = 0

    async def _vad_events(self, state, events):
        for event in events:
            self.diagnostics.record("vad_" + event.kind, state.source, sample=event.sample)
            if event.kind == "start":
                state.number += 1
                start = max(event.sample, state.buffer.start, state.final_through)
                state.current = Utterance(state.source, state.number, state.epoch, start,
                                          LocalAgreement(start), last_pass_sample=start)
            elif state.current:
                state.current.ended_at_ms = monotonic() * 1000
                await self._schedule(state, True, min(event.sample, state.buffer.end))
                state.current = None

    async def _schedule(self, state, final, end):
        if self.text_only:
            await self._schedule_live(state, final, end)
            return
        utterance = state.current
        if utterance is None:
            return
        observed_end = end
        # Finals retain per-source FIFO. Under saturation a separate bounded
        # preview may run ahead, but must never advance final commitment.
        start = max(utterance.start, utterance.agreement.committed_through - round(self.settings.overlap_seconds * 16000), state.buffer.start)
        if not final:
            start = max(start, utterance.preview_scanned_through - round(self.settings.overlap_seconds * 16000))
            # Keep unprocessed audio in order; only move beyond a prefix once
            # it was decoded as a full empty window or its text was committed.
            end = min(end, start + round(self.settings.window_seconds * 16000))
        if self.post_refinement:
            # Caption freshness takes priority. The complete original WAV, not
            # this ring buffer or caption queue, is the small model's input.
            window = round(self.settings.window_seconds * 16000)
            if utterance.inferred_through <= utterance.start:
                # Protect a new turn's onset until it has actually been decoded.
                # A queued snapshot is not evidence that those words were seen.
                end = min(observed_end, start + window)
            else:
                end = observed_end
                start = max(start, end - window)
        samples, start = state.buffer.snapshot(start, end)
        if not len(samples):
            return
        await self._loss(state, max(utterance.start, utterance.agreement.committed_through),
                         start, "Uncommitted audio exceeded the bounded buffer")
        if self.paused or self.closed or utterance.epoch != state.epoch:
            self.diagnostics.record("snapshot_invalidated", state.source, len(samples))
            return
        provenance = tuple(dict(frame) for frame in state.frame_history
                           if frame["startSample"] < end and frame["startSample"] + frame["sampleCount"] > start)
        job = Job(utterance, samples, start, end, final, frames=provenance)
        if final:
            self.queue.refresh_final_preview(job, round(self.settings.window_seconds * 16000))
        accepted = self.queue.put(job)
        if self.post_refinement and self.live_jobs_deferred:
            self.live_jobs_deferred = 0
            if monotonic() - self.last_backlog_warning >= 15:
                self.last_backlog_warning = monotonic()
                await self.error('LIVE_COVERAGE_DEFERRED',
                    'Older live caption work was deferred to small. Original audio is saved separately; review refinement in Library after Stop.')
        if not accepted and final:
            self.idle.clear()
            try:
                accepted = await self.queue.defer_final(job)
            except (OSError, RuntimeError):
                if not self.paused and not self.closed:
                    await self.error('TRANSCRIPTION_BACKLOG_FULL', 'Transcription backlog storage is full or unavailable. Saved meeting audio is separate. Stop and use a lighter model; some text may be missing.')
            if accepted and monotonic() - self.last_backlog_warning >= 15:
                self.last_backlog_warning = monotonic()
                await self.error('TRANSCRIPTION_BACKLOG', 'Final transcription is behind and queued on disk. New provisional captions share processing time with that backlog; final corrections may arrive later. Original audio is saved separately.')
        if accepted:
            utterance.last_pass_sample = observed_end
            self.idle.clear()
        elif not self.paused and not self.closed and utterance.epoch == state.epoch:
            await self._loss(state, max(start, utterance.agreement.committed_through), end,
                             "Final transcription snapshot could not be retained")

    async def _loss(self, state, start, end, message):
        # Window cropping and later ring eviction can describe the same samples.
        # Count each lost source interval once, rather than summing both reports.
        lost = max(0, end - max(start, state.lost_through))
        state.lost_through = max(state.lost_through, end)
        if lost:
            if self.post_refinement:
                self.diagnostics.record('live_coverage_deferred', state.source, lost, start=start, end=end)
                if monotonic() - self.last_backlog_warning >= 15:
                    self.last_backlog_warning = monotonic()
                    await self.error('LIVE_COVERAGE_DEFERRED',
                        'Live captions could not cover all speech. Small will process the separately saved audio after Stop; review refinement in Library.')
                return
            reason = {"Uncommitted audio exceeded the bounded buffer": 1,
                      "Uncommitted audio moved outside the rolling window": 2,
                      "Finalization audio could not be queued": 3,
                      "Final transcription snapshot could not be retained": 3}.get(message, 0)
            self.diagnostics.record("context_lost", state.source, lost, reason=reason, start=start, end=end)
            await self.error("AUDIO_DROPPED", message)
            await self.status("processing", metrics={"source": state.source,
                "queueDepth": self.queue.depth, "droppedSamples": lost})

    def _event_timing(self, job, start, end):
        if job is None or not job.frames:
            return None
        first = next((f for f in job.frames if f["startSample"] <= start < f["startSample"] + f["sampleCount"]), None)
        last = next((f for f in job.frames if f["startSample"] < end <= f["startSample"] + f["sampleCount"]), None)
        if first is None or last is None:
            return None
        return {"clock": "sidecar-monotonic", "captureKind": last.get("captureKind", "replay"), "firstSequence": first["sequence"], "lastSequence": last["sequence"],
                "captureStartMs": first["captureTimeMs"] + (start - first["startSample"]) / 16,
                "captureEndMs": last["captureTimeMs"] + (end - last["startSample"]) / 16,
                "sentMs": last["sentMs"], "receivedMs": last["serverReceiveMs"],
                "inferenceStartMs": job.timing["worker_start"] * 1000,
                "inferenceEndMs": job.timing["worker_complete"] * 1000,
                "emittedMs": 0,
                **({"finalizationStartMs": job.utterance.ended_at_ms} if job.final and job.utterance.ended_at_ms is not None else {}),
                "uncertaintyMs": max(first["captureErrorMs"], last["captureErrorMs"])}

    async def _text(self, utterance, words, final, *, job=None):
        if not words and not utterance.provisional:
            return
        text = "".join(word.text if word.text.startswith(" ") else " " + word.text for word in words).strip()
        start = words[0].start if words else utterance.provisional_start
        end = words[-1].end if words else utterance.provisional_end
        chunk = utterance.chunk
        trace = {"utterance": utterance.number, "chunk": chunk, "generation": self.config["generation"],
                 "final": final, "words": len(words), "start": start, "end": end, "epoch": utterance.epoch,
                 "inference_origin": job is not None, "window_start": job.start if job else 0,
                 "window_end": job.end if job else 0, **(job.timing if job else {})}
        # Advance identity before yielding to the event sender or recording controls.
        if not final:
            utterance.provisional_start, utterance.provisional_end = start, end
        utterance.provisional = not final
        if final:
            utterance.chunk += 1
        self.diagnostics.record("text_emitting", utterance.source, **trace)
        timing = self._event_timing(job, start, end)
        event = {"type": "final" if final else "partial", "source": utterance.source,
                          "id": f"{self.config['sessionId']}:{self.config['generation']}:{utterance.source}:{utterance.number}:{chunk}",
                          "text": text, "startMs": round(start / 16), "endMs": round(end / 16),
                          **({"timing": timing} if timing else {})}
        keep, reason = self.dedup.inspect(event)
        self.diagnostics.record("dedup_" + reason, utterance.source)
        if not keep:
            # An empty final cancels any provisional row using the existing protocol.
            event["text"] = ""
        await self._emit(event, trace=trace)

    async def _batch_finals(self, first):
        """Amortize one encoder pass across nearby finished turns of ONE source.

        Never mix mic and system audio or decode beyond the configured window.
        Each original utterance retains its identity and provisional cancellation.
        """
        if not first.final:
            return first
        parts = [first]
        left, right = first.start, first.end
        while len(parts) < 8:
            following = self.queue.peek(first.source)
            if (following is None or not following.final or following.key == parts[-1].key or
                    following.utterance.epoch != first.utterance.epoch or
                    following.utterance.start - right > 16000 or
                    max(right, following.end) - min(left, following.start) > round(self.settings.window_seconds * 16000)):
                break
            following = await self.queue.take(first.source)
            parts.append(following)
            left, right = min(left, following.start), max(right, following.end)
        if len(parts) == 1:
            return first
        samples = np.zeros(right - left, dtype=np.float32)
        for part in parts:
            samples[part.start - left:part.end - left] = part.samples
        self.diagnostics.record('final_batch', first.source, len(samples), jobs=len(parts), start=left, end=right)
        return replace(first, samples=samples, start=left, end=right, parts=tuple(parts),
                       created=min(part.created for part in parts),
                       frames=tuple(frame for part in parts for frame in part.frames))

    @staticmethod
    def _group_words(job, words):
        parts = job.parts or (job,)
        groups = [[] for _ in parts]
        for word in words:
            overlaps = [max(0, min(word.end, part.end) - max(word.start, part.start, part.utterance.start)) for part in parts]
            best = max(range(len(parts)), key=lambda index: overlaps[index])
            if overlaps[best]:
                groups[best].append(word)
        return tuple(zip(parts, groups))

    async def _finish_final_batch(self, state, job, words):
        for part, group in self._group_words(job, words):
            final = part.utterance.agreement.finish(group)
            timing_job = replace(job, utterance=part.utterance) if job.parts else job
            await self._text(part.utterance, final, True, job=timing_job)
            state.final_through = max(state.final_through, part.utterance.agreement.committed_through)

    async def _promote_completed_preview(self, job, words):
        """Reuse a completed pass when it already covers the queued final.

        No reuse across utterances/epochs, with newly captured speech, or when
        the model produced no words. Keep the original inference timestamps.
        """
        if job.final or job.preview_only or not words:
            return False
        final = self.queue.peek(job.source)
        if (final is None or not final.final or final.utterance is not job.utterance or
                final.utterance.epoch != self.sources[job.source].epoch or
                final.start < job.start or final.end > job.end or final.samples is None):
            return False
        # Alignment extending beyond the final boundary needs its own pass.
        if any(word.end > final.end for word in words):
            return False
        covered = job.samples[final.start - job.start:final.end - job.start]
        if not np.array_equal(covered, final.samples):
            return False
        # peek/take have no intervening yield for an in-memory queue entry.
        await self.queue.take(job.source)
        job.final = True
        self.diagnostics.record('final_reused_completed_preview', job.source, final.end - final.start)
        return True

    def _refresh_preview(self, state, job):
        """Refresh live work using the selected live/history retention policy.

        Closed utterances/finals own immutable snapshots. Never extend those
        into a later speaker turn, or change the job's original queue age.
        """
        if job.final or state.current is not job.utterance or job.utterance.epoch != state.epoch:
            return
        start = max(job.start, job.utterance.agreement.committed_through -
                    round(self.settings.overlap_seconds * 16000),
                    job.utterance.preview_scanned_through - round(self.settings.overlap_seconds * 16000))
        if job.preview_only or (self.post_refinement and job.utterance.inferred_through > job.utterance.start):
            # Speculative previews and two-stage captions prefer current speech.
            # Only two-stage mode delegates missed history to the saved WAV.
            start = max(start, state.buffer.start,
                        state.buffer.end - round(self.settings.window_seconds * 16000))
        if start < state.buffer.start:
            # The queued copy may be the last owner of an evicted prefix.
            # Freshness must not discard those not-yet-decoded words.
            return
        end = min(state.buffer.end, start + round(self.settings.window_seconds * 16000))
        if end <= start:
            return
        job.samples, job.start = state.buffer.snapshot(start, end)
        job.end = end
        job.frames = tuple(dict(frame) for frame in state.frame_history
                           if frame['startSample'] < end and frame['startSample'] + frame['sampleCount'] > job.start)
        job.utterance.last_pass_sample = max(job.utterance.last_pass_sample, state.buffer.end)
        self.diagnostics.record('preview_refreshed', job.source, len(job.samples), start=job.start, end=end)

    def _advance_empty_preview(self, state, job, words):
        """Do not pin live scanning forever to a full window without new words.

        Keep the original PCM and finalization cursor intact. Short first passes
        still get more context, and a finished turn still gets its final decode.
        No text is fabricated or marked stable by this scanning decision.
        """
        if (job.final or job.preview_only or words or state.current is not job.utterance or
                job.utterance.epoch != state.epoch or
                job.end - job.start < round(self.settings.window_seconds * 16000)):
            return
        job.utterance.preview_scanned_through = max(job.utterance.preview_scanned_through, job.end)
        self.diagnostics.record('empty_preview_advanced', job.source, job.end - job.start,
                                start=job.start, end=job.end)

    async def _infer_with_previews(self, job, wait_ms):
        """Deliver recognized segments while a lazy native inference continues.

        One bounded mailbox, one native worker, no extra decoding. Progress is
        provisional only and never advances the agreement/commitment cursor.
        """
        loop = asyncio.get_running_loop()
        updates = asyncio.Queue(maxsize=1)
        accepting = True

        def enqueue(result):
            if not accepting:
                return
            if updates.full():
                updates.get_nowait()
            updates.put_nowait(result)

        def progress(result):
            try:
                loop.call_soon_threadsafe(enqueue, result)
            except RuntimeError:
                pass  # Event loop already closed during application shutdown.

        async def deliver():
            while True:
                result = await updates.get()
                state = self.sources[job.source]
                if self.closed or self.paused or job.utterance.epoch != state.epoch:
                    continue
                words = [word for word in result.words if word.end > state.final_through]
                if not words:
                    continue
                preview = replace(job, final=False, timing={
                    "worker_start": result.started_monotonic_seconds,
                    "worker_complete": result.completed_monotonic_seconds,
                    "duration_ms": result.inference_seconds * 1000, "queue_wait_ms": wait_ms})
                self.diagnostics.record('inference_progress', job.source, job.end - job.start,
                    words=len(words), elapsed_ms=result.inference_seconds * 1000)
                # Reuse finalization's timestamp mapping so a batched decode
                # can expose early words without merging speaker-turn identities.
                for part, group in self._group_words(job, words):
                    if self.closed or self.paused or part.utterance.epoch != state.epoch:
                        break
                    if group:
                        await self._text(part.utterance, group, False,
                                         job=replace(preview, utterance=part.utterance))

        sender = asyncio.create_task(deliver())
        try:
            result = await loop.run_in_executor(self.executor, partial(
                self.engine.transcribe_samples, job.samples, language=self.config["language"],
                beam_size=self.settings.beam_size, offset=job.start, on_progress=progress))
            if sender.done():
                sender.result()  # Do not hide a failed progress publisher.
            return result
        finally:
            accepting = False
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)

    async def _run(self):
        if self.text_only:
            await self._run_live()
            return
        try:
            while not self.closed:
                job = await self.queue.get()
                if job is None:
                    break
                job = await self._batch_finals(job)
                state, utterance = self.sources[job.source], job.utterance
                if utterance.epoch != state.epoch:
                    self.diagnostics.record("inference_skipped_invalidated", job.source, len(job.samples))
                    self._refresh_idle()
                    continue
                self._refresh_preview(state, job)
                # A queued snapshot was taken before earlier work committed.
                # Strip that already-finalized prefix instead of re-encoding it.
                if job.end <= state.final_through and not any(part.utterance.provisional for part in (job.parts or (job,))):
                    self.diagnostics.record("inference_skipped_committed", job.source, len(job.samples))
                    self._refresh_idle()
                    continue
                trim = min(job.end, max(job.start, state.final_through - round(self.settings.overlap_seconds * 16000)))
                if trim > job.start:
                    job.samples = job.samples[trim - job.start:].copy()
                    job.start = trim
                if not len(job.samples):
                    self._refresh_idle()
                    continue
                self.busy = True
                self.current_job = job
                dequeued = monotonic()
                job.running_at = dequeued
                wait_ms = (dequeued - job.created) * 1000
                last = self.last_dequeued.get(job.source, dequeued)
                self.last_dequeued[job.source] = dequeued
                self.diagnostics.record("inference_start", job.source, len(job.samples), start=job.start,
                    end=job.end, final=job.final, utterance=job.utterance.number, queue_wait_ms=wait_ms,
                    scheduling_interval_ms=(dequeued - last) * 1000, window_ms=len(job.samples) / 16)
                await self.status("processing")
                result = await self._infer_with_previews(job, wait_ms)
                self.inference_seconds = max(result.inference_seconds, monotonic() - dequeued)
                self.diagnostics.record("inference_complete", job.source, len(job.samples),
                    start=job.start, end=job.end, utterance=job.utterance.number, final=job.final,
                    duration_ms=result.inference_seconds * 1000, wall_ms=(monotonic() - dequeued) * 1000,
                    words=len(result.words), worker_start=getattr(result, "started_monotonic_seconds", 0),
                    worker_complete=getattr(result, "completed_monotonic_seconds", 0), segments_seen=getattr(result, "segments_seen", 0),
                    encoder_ms=getattr(result, "encoder_seconds", 0) * 1000,
                    decoder_ms=getattr(result, "decoder_seconds", 0) * 1000,
                    alignment_ms=getattr(result, "alignment_seconds", 0) * 1000,
                    encoder_calls=getattr(result, "encoder_calls", 0),
                    encoder_frames=getattr(result, "encoder_frames", 0),
                    segments_filtered=getattr(result, "segments_filtered", 0),
                    words_outside_window=getattr(result, "words_outside_window", 0))
                state, utterance = self.sources[job.source], job.utterance
                lag_seconds, audio_age = self._job_delay(job)
                self.diagnostics.record('job_delay', job.source, len(job.samples),
                                        delay_ms=lag_seconds * 1000, capture_timed=audio_age,
                                        job_turnaround_ms=(monotonic() - job.created) * 1000)
                if utterance.epoch == state.epoch:
                    await self._warn_if_slow(lag_seconds, audio_age=audio_age)
                state.accounting.infer(job.start, job.end)
                job.timing = {"worker_start": getattr(result, "started_monotonic_seconds", 0),
                              "worker_complete": getattr(result, "completed_monotonic_seconds", 0),
                              "duration_ms": result.inference_seconds * 1000, "queue_wait_ms": wait_ms}
                if not self.closed and not self.paused and utterance.epoch == state.epoch:
                    for part in job.parts or (job,):
                        part.utterance.inferred_through = max(part.utterance.inferred_through, part.end)
                    await self._promote_completed_preview(job, result.words)
                    words = [word for word in result.words if word.end > state.final_through]
                    if job.preview_only:
                        await self._text(utterance, words, False, job=job)
                    elif job.final:
                        await self._finish_final_batch(state, job, words)
                    else:
                        stable, pending = utterance.agreement.update(words)
                        if stable:
                            await self._text(utterance, stable, True, job=job)
                        await self._text(utterance, pending, False, job=job)
                        if not self.paused and not self.closed:
                            self._advance_empty_preview(state, job, words)
                    if not job.preview_only:
                        state.final_through = max(state.final_through, utterance.agreement.committed_through)
                        trim = max(state.buffer.start, state.final_through - round(self.settings.overlap_seconds * 16000))
                        trimmed = max(0, min(trim, state.buffer.end) - state.buffer.start)
                        state.buffer.trim(trim)
                        self.diagnostics.record("buffer_committed_trim", job.source, trimmed)
                    await self.status("listening", metrics={"source": job.source,
                        "inferenceMs": result.inference_seconds * 1000, "queueWaitMs": wait_ms,
                        "queueDepth": self.queue.depth, "droppedSamples": 0})
                self.busy = False
                self.current_job = None
                self._retire_coverage(state)
                self._refresh_idle()
        except asyncio.CancelledError:
            raise
        except Exception:
            self.failed = True
            self.ready = False
            self.queue.clear()
            self.busy = False
            self.current_job = None
            self._refresh_idle()
            if not self.emission_failed:
                await self.error("INFERENCE_FAILED", "Local inference worker failed", False)
                await self.status("error")

    def _live_age(self):
        return self._job_delay(self.current_job)[0] if self.current_job is not None else 0.0

    def _live_gap(self, source, start, end, reason):
        if end <= start:
            return
        # Coalesce only adjacent intervals; bounded queue events are drained at
        # each capture scheduling step. Each exact interval also reaches disk.
        spans = self.live_gaps.setdefault(source, [])
        if spans and spans[-1][1] == start:
            spans[-1] = (spans[-1][0], end)
        else:
            spans.append((start, end))
        if self.performance:
            self.performance.record('live_gap', source=source, start_sample=start, end_sample=end, reason=reason)
        self.diagnostics.record('live_coverage_deferred', source, end - start, start=start, end=end)

    async def _flush_live_gaps(self):
        gaps, self.live_gaps = self.live_gaps, {}
        for source, spans in gaps.items():
            for start, end in spans:
                await self.error('LIVE_COVERAGE_DEFERRED',
                    f'{source} live captions skipped {start / 16000:.1f}–{end / 16000:.1f}s. '
                    'Original audio is saved separately; small refinement will process it after Stop.')

    async def _schedule_live(self, state, final, end):
        turn = state.current
        if turn is None:
            return
        start = max(turn.start, turn.last_pass_sample)
        if start < state.buffer.start:
            self._live_gap(state.source, start, min(end, state.buffer.start), 'buffer_eviction')
            start = state.buffer.start
        maximum = round(self.backlog.chunk_seconds(self._live_age()) * 16000)
        while end > start:
            available = end - start
            if not final and available < maximum:
                break
            right = min(end, start + maximum)
            samples, actual_start = state.buffer.snapshot(start, right)
            if not len(samples):
                break
            if available >= maximum:
                cut = quiet_cut(samples, max(1, maximum - 3200), maximum)
                right = actual_start + cut
                samples = samples[:cut]
            provenance = tuple(dict(frame) for frame in state.frame_history
                if frame['startSample'] < right and frame['startSample'] + frame['sampleCount'] > actual_start)
            # Immutable disjoint chunks: neither queueing nor inference may
            # extend this snapshot or revisit its preceding audio.
            job = Job(turn, samples.copy(), actual_start, right, True, frames=provenance)
            if not self.queue.put(job):
                self._live_gap(state.source, actual_start, right, 'closed_queue')
            turn.last_pass_sample = right
            start = right
            self.idle.clear()
        await self._flush_live_gaps()

    async def _run_live(self):
        try:
            while not self.closed:
                job = await self.queue.get()
                if job is None:
                    break
                state = self.sources[job.source]
                if job.utterance.epoch != state.epoch:
                    continue
                age, _ = self._job_delay(job)
                if self.backlog.stale(age):
                    self._live_gap(job.source, job.start, job.end, 'hard_backlog')
                    await self._flush_live_gaps()
                    self._refresh_idle()
                    continue
                self.busy, self.current_job = True, job
                started = monotonic()
                wait = started - job.created
                result = await asyncio.get_running_loop().run_in_executor(self.executor,
                    partial(self.engine.transcribe_live, job.samples, language=self.config['language']))
                elapsed = monotonic() - started
                self.inference_seconds = elapsed
                age, timed = self._job_delay(job)
                job.timing = {'worker_start': result.started_monotonic_seconds,
                    'worker_complete': result.completed_monotonic_seconds,
                    'duration_ms': elapsed * 1000, 'queue_wait_ms': wait * 1000}
                state.accounting.infer(job.start, job.end)
                self.performance.record('inference', source=job.source, start_sample=job.start,
                    end_sample=job.end, audio_seconds=len(job.samples) / 16000, queue_wait_seconds=wait,
                    inference_seconds=elapsed, rtf=elapsed / (len(job.samples) / 16000),
                    backlog_seconds=age, capture_timed=timed, language=result.language,
                    language_probability=result.language_probability, temperature_fallbacks=0,
                    filtered_segments=result.segments_filtered, has_text=bool(result.text))
                self.diagnostics.record('inference_complete', job.source, len(job.samples),
                    start=job.start, end=job.end, wall_ms=elapsed * 1000, duration_ms=elapsed * 1000,
                    queue_wait_ms=wait * 1000, alignment_ms=0, segments_filtered=result.segments_filtered)
                if not self.closed and not self.paused and job.utterance.epoch == state.epoch:
                    if result.text:
                        identity = f"{self.config['sessionId']}:{self.config['generation']}:{job.source}:chunk:{job.start}"
                        timing = self._event_timing(job, job.start, job.end)
                        event = {'source': job.source, 'id': identity, 'text': result.text,
                                 'startMs': round(job.start / 16), 'endMs': round(job.end / 16),
                                 **({'timing': timing} if timing else {})}
                        keep, reason = self.dedup.inspect({'type': 'final', **event})
                        self.diagnostics.record('dedup_' + reason, job.source)
                        if not keep:
                            event['text'] = ''
                        # Final here means persisted live hypothesis, not small's
                        # accurate final pass. No fabricated word timestamps.
                        await self._emit({'type': 'partial', **event})
                        await self._emit({'type': 'final', **event})
                    else:
                        self._live_gap(job.source, job.start, job.end, 'no_accepted_text')
                    state.final_through = max(state.final_through, job.end)
                    await self._warn_if_slow(age, audio_age=timed)
                    await self._flush_live_gaps()
                    await self.status('listening', metrics={'source': job.source,
                        'inferenceMs': elapsed * 1000, 'queueWaitMs': wait * 1000,
                        'queueDepth': self.queue.depth, 'droppedSamples': 0})
                self.busy, self.current_job = False, None
                self._retire_coverage(state)
                self._refresh_idle()
        except asyncio.CancelledError:
            raise
        except Exception:
            self.failed, self.ready = True, False
            self.queue.clear()
            self.busy, self.current_job = False, None
            self._refresh_idle()
            if not self.emission_failed:
                await self._flush_live_gaps()
                await self.error('INFERENCE_FAILED', 'Live text inference failed. Saved audio is retained for refinement.', False)
                await self.status('error')

    def _retire_coverage(self, state):
        starts = [state.buffer.start]
        starts.extend(self.queue.retained_starts(state.source))
        if self.current_job is not None and self.current_job.source == state.source:
            starts.append(self.current_job.start)
        state.accounting.retire(min(starts))

    def accounting_snapshot(self, state):
        queued = state.queued_samples
        held = len(state.held) if state.held is not None else 0
        return state.accounting.snapshot(queued + held + state.active_input_samples + state.processing_samples)

    async def source_end(self, source, padding=0):
        await self._require(source)
        state = self.sources[source]
        if state.ended or state.ending:
            raise ProtocolError("INVALID_CONTROL", "Source already ended")
        if isinstance(padding, bool) or not isinstance(padding, int) or not 0 <= padding < 1600:
            raise ProtocolError("INVALID_CONTROL", "Invalid final frame padding")
        state.ending = True
        try:
            await asyncio.wait_for(state.inbox.join(), 15)
        except TimeoutError:
            raise ProtocolError('SOURCE_DRAIN_TIMEOUT', 'Captured audio could not finish entering transcription. Saved audio is retained; check the meeting in Library.') from None
        await self._require(source)
        if state.held is None and padding:
            raise ProtocolError("INVALID_CONTROL", "Padding requires a final audio frame")
        if state.held is not None:
            held, state.held = state.held, None
            state.accounting.padding += padding
            await self._process(state, held[:1600 - padding])
            state.expected -= padding
        flush_events = await asyncio.get_running_loop().run_in_executor(self.vad_executor, state.vad.flush)
        self.diagnostics.record("source_end", source, padding, expected=state.expected)
        await self._vad_events(state, flush_events)
        if state.current:
            state.current.ended_at_ms = monotonic() * 1000
            await self._schedule(state, True, state.buffer.end)
            state.current = None
        state.ended = True
        await self._report_input_drops(state)

    async def pause(self):
        await self._require()
        if all(state.ended for state in self.sources.values()):
            await self._wait_for_finalization()
            await self._flush_events()
        self.paused = True
        for state in self.sources.values():
            state.epoch += 1
            self._discard_inbox(state, "pause")
            await asyncio.wait_for(state.inbox.join(), 15)
            if state.held is not None:
                self._drop_input(state, len(state.held), "pause")
                state.held = None
            await self._clear_source(state, state.expected)
            await self._report_input_drops(state)
        await self._flush_events()

    async def resume(self):
        await self._require()
        self.paused = False  # sources require new measured anchors

    async def stop(self):
        try:
            await self._finish()
        finally:
            await self.close()

    async def _finish(self):
        if self.ready and not self.failed and not self.paused:
            for source, state in self.sources.items():
                if not state.ended:
                    await self.source_end(source)
            await self._wait_for_finalization()
        await self._flush_events()

    async def _wait_for_finalization(self):
        try:
            await asyncio.wait_for(self.idle.wait(), 5 if self.post_refinement else 30)
        except TimeoutError:
            if not self.post_refinement:
                raise ProtocolError('FINALIZATION_TIMEOUT',
                    'Live transcription could not finish within 30 seconds. Saved audio is retained; recover the meeting in Library.') from None
            # Do not drain historical caption jobs before the full-WAV pass.
            # Any native call already running is awaited by close(); cancelling
            # an asyncio future alone cannot stop that native thread.
            self.queue.clear()
            for state in self.sources.values():
                state.epoch += 1
            if self.text_only:
                if self.current_job:
                    self._live_gap(self.current_job.source, self.current_job.start, self.current_job.end, 'stop_deadline')
                await self._flush_live_gaps()
            await self.error('LIVE_FINALIZATION_DEFERRED',
                'Some live captions were unfinished at Stop or Pause. Saved audio is retained for small refinement after Stop.')

    async def close(self):
        if self.close_task is None:
            self.close_task = asyncio.create_task(self._close())
        await asyncio.shield(self.close_task)

    async def _close(self):
        if self.closed:
            return
        self.closed = True
        self.ready = False
        if self.lag_monitor:
            self.lag_monitor.cancel()
            await asyncio.gather(self.lag_monitor, return_exceptions=True)
        for state in self.sources.values():
            self._discard_inbox(state, "shutdown")
            if state.consumer:
                state.consumer.cancel()
        await asyncio.gather(*(state.consumer for state in self.sources.values() if state.consumer), return_exceptions=True)
        self.queue.close()
        if self.current_job is not None:
            self.diagnostics.record("inference_abandoned_shutdown", self.current_job.source,
                len(self.current_job.samples), start=self.current_job.start, end=self.current_job.end)
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        await asyncio.to_thread(self.executor.shutdown, wait=True, cancel_futures=True)
        await asyncio.to_thread(self.vad_executor.shutdown, wait=True, cancel_futures=True)
        await self.final_spool.close()
        self.current_job = None
        self.busy = False
        for state in self.sources.values():
            if state.held is not None:
                self._drop_input(state, len(state.held), "shutdown")
                state.held = None
            self.diagnostics.sample_accounting[state.source] = self.accounting_snapshot(state)
            state.buffer.reset(state.expected)
            state.current = None
        try:
            for state in self.sources.values():
                if not self.emission_failed:
                    await self._report_input_drops(state)
            if self.text_only and not self.emission_failed:
                await self._flush_live_gaps()
            if not self.emission_failed:
                await self._flush_events()
        except ProtocolError:
            if not self.emission_failed:
                raise
        finally:
            if self.sender:
                self.sender.cancel()
                await asyncio.gather(self.sender, return_exceptions=True)
            self._discard_events("event_discarded_shutdown")
