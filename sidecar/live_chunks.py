"""Disjoint live chunks and bounded oldest-first scheduling (no native dependencies)."""
import asyncio
from collections import deque
from dataclasses import replace
import math

import numpy as np


def quiet_cut(samples, minimum, maximum):
    """Pick a 20 ms energy minimum in the final 200 ms, within hard bounds."""
    maximum = min(len(samples), maximum)
    left = max(minimum, maximum - 3200)
    if left >= maximum:
        return maximum
    candidates = range(left, maximum + 1, 320)
    return min(candidates, key=lambda end: (float(np.mean(samples[max(0, end - 320):end] ** 2)), -end))


class BacklogPolicy:
    def __init__(self, soft=3.0, hard=8.0):
        if not all(math.isfinite(x) for x in (soft, hard)) or not 0 < soft < hard <= 60:
            raise ValueError('Invalid live backlog thresholds')
        self.soft, self.hard = soft, hard

    def chunk_seconds(self, age):
        # Never wait 8–10 seconds for the first live words. Longer chunks only
        # amortize encoder cost when the target is already being missed.
        return 2.0 if age >= self.soft else 1.0

    def stale(self, age):
        return age >= self.hard


class LiveChunkQueue:
    """One in-flight decoder, at most two immutable chunks per source.

    Overflow explicitly reports every removed interval. Saved PCM remains the
    small model's input; the queue does not pretend removal is transcription.
    """
    def __init__(self, sources, per_source=2, *, coalesce_samples=0):
        self.pending = {source: deque() for source in sources}
        self.limit = per_source
        self.coalesce_samples = coalesce_samples
        self.closed = False
        self.wake = asyncio.Event()
        self.observe = lambda stage, job: None

    @property
    def depth(self):
        return sum(map(len, self.pending.values()))

    def put(self, job):
        if self.closed:
            return False
        queue = self.pending[job.source]
        if len(queue) >= self.limit:
            # Preserve waiting speech before dropping it: adjacent captured
            # intervals can share one encoder pass without replaying any audio.
            if len(queue) >= 2:
                first, second = queue[0], queue[1]
                if (first.end == second.start and first.utterance.epoch == second.utterance.epoch and
                        second.end - first.start <= self.coalesce_samples):
                    queue.popleft(); queue.popleft()
                    queue.appendleft(replace(first, end=second.end,
                        samples=np.concatenate((first.samples, second.samples)), frames=first.frames + second.frames))
                    self.observe('queue_chunks_coalesced', queue[0])
            if len(queue) >= self.limit:
                self.observe('queue_deferred_to_refinement', queue.popleft())
        queue.append(job)
        self.observe('queue_enqueued', job)
        self.wake.set()
        return True

    async def get(self):
        while not self.closed:
            heads = [queue[0] for queue in self.pending.values() if queue]
            if heads:
                job = min(heads, key=lambda item: item.created)
                self.pending[job.source].popleft()
                return job
            self.wake.clear()
            await self.wake.wait()
        return None

    def retained_starts(self, source):
        return [job.start for job in self.pending[source]]

    def clear(self, source=None):
        for name, queue in self.pending.items():
            if source is None or name == source:
                while queue:
                    self.observe('queue_deferred_to_refinement', queue.popleft())

    def close(self):
        self.closed = True
        self.clear()
        self.wake.set()
