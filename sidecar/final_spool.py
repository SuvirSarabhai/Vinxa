"""Bounded private spill storage for finalized inference snapshots, never pickle."""
import asyncio
from dataclasses import dataclass
import os
from pathlib import Path
import tempfile
import uuid

import numpy as np


@dataclass(frozen=True)
class StoredSamples:
    path: Path
    size: int


class FinalSpool:
    def __init__(self, session_id, *, root=None, max_bytes=512 * 1024 * 1024, max_jobs=256):
        self.session_id = str(uuid.UUID(session_id))
        self.root = Path(root) / self.session_id if root else None
        self.directory = None
        self.max_bytes, self.max_jobs = max_bytes, max_jobs
        self.records = {}
        self.used = 0
        self.tasks = set()
        self.closed = False

    async def _io(self, operation, *args):
        task = asyncio.create_task(asyncio.to_thread(operation, *args))
        self.tasks.add(task)
        def completed(done):
            self.tasks.discard(done)
            if not done.cancelled():
                done.exception()  # Observe I/O errors even after owner cancellation.
        task.add_done_callback(completed)
        # Cancelling a consumer must not orphan a still-writing native I/O task.
        return await asyncio.shield(task)

    def _write(self, record, samples):
        if self.directory is None:
            # At most one write per source; directory creation is handled before
            # concurrent writes are launched by save().
            raise RuntimeError('Missing private spool directory')
        with record.path.open('xb') as output:
            output.write(samples.tobytes())
            output.flush()
            os.fsync(output.fileno())

    def _make_directory(self):
        if self.root:
            self.root.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix='inference-queue-', dir=self.root))

    async def save(self, samples):
        if self.closed:
            raise RuntimeError('Inference spool is closed')
        data = np.asarray(samples, dtype=np.float32)
        if data.ndim != 1 or not 0 < data.size <= 480000:
            raise ValueError('Invalid final snapshot')
        if len(self.records) >= self.max_jobs or self.used + data.nbytes > self.max_bytes:
            raise RuntimeError('Inference spill quota reached')
        # Directory allocation is tiny and occurs once, before any await, so two
        # sources cannot race to create an untracked private directory.
        if self.directory is None:
            self.directory = self._make_directory()
        record = StoredSamples(self.directory / (uuid.uuid4().hex + '.f32'), data.nbytes)
        self.records[record.path] = record
        self.used += record.size
        try:
            await self._io(self._write, record, data)
            return record
        except asyncio.CancelledError:
            # close() joins the tracked write before cleanup.
            raise
        except Exception:
            self.release(record)
            raise

    async def load(self, record):
        def read():
            data = record.path.read_bytes()
            if len(data) != record.size:
                raise ValueError('Incomplete final snapshot')
            return np.frombuffer(data, dtype=np.float32).copy()
        try:
            return await self._io(read)
        finally:
            # A cancelled read may still hold a Windows file handle; close()
            # performs the final cleanup after joining I/O.
            if not asyncio.current_task().cancelling():
                self.release(record)

    def release(self, record):
        if record.path not in self.records:
            return
        try:
            record.path.unlink(missing_ok=True)
        except OSError:
            return  # Retain ownership for cleanup after pending I/O finishes.
        self.records.pop(record.path)
        self.used -= record.size

    async def close(self):
        self.closed = True
        if self.tasks:
            await asyncio.gather(*tuple(self.tasks), return_exceptions=True)
        for record in tuple(self.records.values()):
            self.release(record)
        if self.directory:
            # Remove only our own now-empty directory; never recurse over data.
            try:
                self.directory.rmdir()
            except OSError:
                pass  # Managed meeting deletion can remove a retained residue.
