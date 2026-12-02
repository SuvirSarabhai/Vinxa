"""Bounded round-robin inference queue; callers own one inference worker."""

import asyncio
from collections import deque
from dataclasses import replace


class FairQueue:
    def __init__(self, sources, per_source=2, *, spool=None, latest_only=False):
        if not 1 <= per_source <= 8:
            raise ValueError("Invalid inference queue bound")
        self.sources = tuple(sources)
        self.pending = {source: deque() for source in sources}
        self.deferred = {source: deque() for source in sources}
        # One replaceable live snapshot per source, separate from final FIFO.
        self.previews = {source: None for source in sources}
        self.prefer_preview = {source: True for source in sources}
        self.versions = {source: 0 for source in sources}
        self.spool = spool
        self.latest_only = latest_only
        self.loading = 0
        self.saving = 0
        self.limit = per_source
        self.cursor = 0
        self.wake = asyncio.Event()
        self.closed = False
        self.observe = lambda stage, job: None

    @property
    def depth(self):
        return (self.loading + self.saving + sum(len(queue) for queue in self.pending.values()) +
                sum(len(queue) for queue in self.deferred.values()) + sum(job is not None for job in self.previews.values()))

    @property
    def has_finals(self):
        return any(self.deferred.values()) or any(job.final for queue in self.pending.values() for job in queue)

    def retained_starts(self, source):
        preview = self.previews[source]
        return ([job.start for job in self.pending[source]] + [job.start for job, _ in self.deferred[source]] +
                ([preview.start] if preview is not None else []))

    def _retain_preview(self, job):
        previous = self.previews[job.source]
        if previous is not None:
            self.observe('queue_preview_replaced', previous)
        self.previews[job.source] = replace(job, preview_only=True)
        self.observe('queue_preview_retained', job)
        self.wake.set()
        return True

    def refresh_final_preview(self, job, max_samples):
        """If a waiting live turn just ended, keep its newest bounded tail."""
        preview = self.previews[job.source]
        if not job.final or preview is None or preview.key != job.key:
            return
        start = max(job.start, job.end - max_samples)
        self.previews[job.source] = replace(job, final=False, preview_only=True,
            start=start, samples=job.samples[start - job.start:].copy())
        self.observe('queue_preview_refreshed_final', self.previews[job.source])

    def put(self, job):
        if self.closed:
            return False
        if self.latest_only:
            # Full audio belongs to post-recording refinement. Keeping every
            # historical final here makes the caption model repeat that work.
            queue = self.pending[job.source]
            for previous in queue:
                self.observe('queue_deferred_to_refinement' if previous.key != job.key else 'queue_replaced', previous)
            queue.clear()
            self.previews[job.source] = None
            queue.append(job)
            self.observe('queue_enqueued', job)
            self.wake.set()
            return True
        if not job.final and self.previews[job.source] is not None:
            if self.deferred[job.source] or any(old.final for old in self.pending[job.source]):
                return self._retain_preview(job)
            # History caught up: return to normal agreement/commitment instead
            # of leaving this turn permanently in provisional-only mode.
            self.observe('queue_preview_replaced', self.previews[job.source])
            self.previews[job.source] = None
        if self.deferred[job.source]:
            if not job.final:
                return self._retain_preview(job)
            return False  # Append finals behind the older disk FIFO.
        queue = self.pending[job.source]
        for index, old in enumerate(queue):
            if old.key == job.key and not old.final:
                # A final covers the queued preview's audio. Decoding both
                # spends two encoder passes before the next speaker gets a turn.
                self.observe("queue_replaced", old)
                queue[index] = job
                self.observe("queue_enqueued", job)
                self.wake.set()
                return True
        if len(queue) >= self.limit:
            for index, old in enumerate(queue):
                if not old.final:
                    self.observe("queue_evicted", old)
                    del queue[index]
                    break
            else:
                if not job.final:
                    return self._retain_preview(job)
                self.observe("queue_rejected", job)
                return False
        queue.append(job)
        self.observe("queue_enqueued", job)
        self.wake.set()
        return True

    async def defer_final(self, job):
        if self.closed or self.latest_only or not job.final or self.spool is None:
            return False
        version = self.versions[job.source]
        self.saving += 1
        try:
            record = await self.spool.save(job.samples)
        finally:
            self.saving -= 1
        if self.closed or version != self.versions[job.source]:
            self.spool.release(record)
            return False
        # Retain utterance identity/agreement by reference, but free the PCM.
        # Earlier in-flight passes can still advance its chunk number safely.
        job.samples = None
        self.deferred[job.source].append((job, record))
        self.observe('queue_spilled', job)
        self.wake.set()
        return True

    def peek(self, source):
        if self.pending[source]:
            return self.pending[source][0]
        return self.deferred[source][0][0] if self.deferred[source] else None

    async def take(self, source):
        if self.pending[source]:
            job = self.pending[source].popleft()
        else:
            job, record = self.deferred[source].popleft()
            self.loading += 1
            try:
                job.samples = await self.spool.load(record)
            finally:
                self.loading -= 1
        # A final now owns this identity. Do not replay an older provisional
        # snapshot after its final result has been committed.
        preview = self.previews[source]
        if job.final and preview is not None and preview.key == job.key:
            self.previews[source] = None
            self.observe('queue_preview_superseded', preview)
        self.observe('queue_dequeued', job)
        return job

    async def get(self):
        while not self.closed:
            for offset in range(len(self.sources)):
                index = (self.cursor + offset) % len(self.sources)
                source = self.sources[index]
                history = bool(self.pending[source] or self.deferred[source])
                preview = self.previews[source]
                if preview is not None and (self.prefer_preview[source] or not history):
                    self.cursor = (index + 1) % len(self.sources)
                    self.previews[source] = None
                    self.prefer_preview[source] = False
                    self.observe('queue_preview_dequeued', preview)
                    return preview
                if history:
                    self.cursor = (index + 1) % len(self.sources)
                    self.prefer_preview[source] = True
                    return await self.take(source)
            self.wake.clear()
            await self.wake.wait()
        return None

    def clear(self, source=None):
        for name, queue in self.pending.items():
            if source is None or source == name:
                self.versions[name] += 1
                if self.previews[name] is not None:
                    self.observe('queue_cleared', self.previews[name])
                    self.previews[name] = None
                self.prefer_preview[name] = True
                for job in queue:
                    self.observe("queue_cleared", job)
                queue.clear()
                while self.deferred[name]:
                    job, record = self.deferred[name].popleft()
                    self.observe('queue_cleared', job)
                    self.spool.release(record)

    def close(self):
        self.closed = True
        self.clear()
        self.wake.set()
