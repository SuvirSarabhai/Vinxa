import asyncio
import threading

import numpy as np
import pytest

from sidecar.final_spool import FinalSpool
from sidecar.scheduling import FairQueue
from sidecar.streaming import Job, Utterance
from sidecar.local_agreement import LocalAgreement

SESSION = '00000000-0000-4000-8000-000000000001'


def job(source, number):
    start = number * 1600
    utterance = Utterance(source, number, 0, start, LocalAgreement(start))
    return Job(utterance, np.full(1600, number, dtype=np.float32), start, start + 1600, True)


def test_final_overflow_spills_and_drains_in_source_order_with_round_robin(tmp_path):
    async def run():
        spool = FinalSpool(SESSION, root=tmp_path)
        queue = FairQueue(['mic', 'system'], 1, spool=spool)
        try:
            assert queue.put(job('mic', 1)) and queue.put(job('system', 1))
            pending = job('mic', 2)
            utterance = pending.utterance
            assert not queue.put(pending)
            assert await queue.defer_final(pending)
            assert pending.samples is None and pending.utterance is utterance
            # Chunk identities can advance while an earlier live pass finishes.
            utterance.chunk = 3
            assert await queue.defer_final(job('mic', 3))
            assert await queue.defer_final(job('system', 2))
            assert len(queue.pending['mic']) == 1 and len(queue.deferred['mic']) == 2
            assert spool.used > 0
            delivered = [await queue.get() for _ in range(5)]
            assert [(j.source, j.utterance.number) for j in delivered] == [('mic', 1), ('system', 1), ('mic', 2), ('system', 2), ('mic', 3)]
            assert delivered[2].utterance.chunk == 3
            for j in delivered:
                np.testing.assert_array_equal(j.samples, np.full(1600, j.utterance.number, dtype=np.float32))
            assert queue.depth == 0 and spool.used == 0
        finally:
            queue.close()
            directory = spool.directory
            await spool.close()
            assert directory is None or not directory.exists()
    asyncio.run(run())


def test_saturated_finals_keep_latest_preview_without_discarding_final_audio():
    async def run():
        queue = FairQueue(['mic'], 1)
        assert queue.put(job('mic', 1))
        preview = job('mic', 2)
        preview.final = False
        assert queue.put(preview)
        newest = job('mic', 3)
        newest.final = False
        assert queue.put(newest)
        assert queue.depth == 2
        delivered = await queue.get()
        assert delivered.preview_only and delivered.utterance.number == 3
        assert not newest.preview_only  # Queue owns a separate job descriptor.
        assert (await queue.get()).utterance.number == 1
        queue.close()
    asyncio.run(run())


def test_live_previews_cross_disk_backlog_without_starving_either_source_or_finals(tmp_path):
    async def run():
        spool = FinalSpool(SESSION, root=tmp_path)
        queue = FairQueue(['mic', 'system'], 1, spool=spool)
        try:
            for source in queue.sources:
                assert queue.put(job(source, 1))
                assert await queue.defer_final(job(source, 2))
                preview = job(source, 3)
                preview.final = False
                assert queue.put(preview)
            first = [await queue.get(), await queue.get()]
            assert [(j.source, j.preview_only) for j in first] == [('mic', True), ('system', True)]
            # Continuous arrivals must not prevent older finals from advancing.
            for source in queue.sources:
                newer = job(source, 4)
                newer.final = False
                assert queue.put(newer)
            second = [await queue.get(), await queue.get()]
            assert [(j.source, j.utterance.number, j.final) for j in second] == [('mic', 1, True), ('system', 1, True)]
            third = [await queue.get(), await queue.get()]
            assert all(j.preview_only and j.utterance.number == 4 for j in third)
            last = [await queue.get(), await queue.get()]
            assert [(j.source, j.utterance.number) for j in last] == [('mic', 2), ('system', 2)]
            for final in second + last:
                np.testing.assert_array_equal(final.samples, np.full(1600, final.utterance.number, dtype=np.float32))
            assert queue.depth == 0 and spool.used == 0
        finally:
            queue.close()
            await spool.close()
    asyncio.run(run())


def test_final_selection_and_source_clear_remove_stale_live_previews():
    async def run():
        queue = FairQueue(['mic', 'system'], 1)
        assert queue.put(job('mic', 1))
        final = job('mic', 2)
        live = job('mic', 2)
        live.final = False
        assert queue.put(live)
        queue.refresh_final_preview(final, 800)
        assert queue.previews['mic'].start == final.end - 800
        np.testing.assert_array_equal(queue.previews['mic'].samples, final.samples[-800:])
        assert (await queue.take('mic')).utterance.number == 1
        assert queue.put(final)
        assert (await queue.take('mic')) is final
        assert queue.previews['mic'] is None and queue.depth == 0
        assert queue.put(job('system', 1))
        other = job('system', 2)
        other.final = False
        assert queue.put(other)
        queue.clear('system')
        assert queue.depth == 0 and queue.previews['system'] is None
        queue.close()
    asyncio.run(run())


def test_preview_returns_to_normal_commitment_when_history_has_caught_up():
    async def run():
        queue = FairQueue(['mic'], 1)
        assert queue.put(job('mic', 1))
        live = job('mic', 2)
        live.final = False
        assert queue.put(live)
        assert (await queue.take('mic')).final
        assert queue.put(live)
        assert queue.previews['mic'] is None
        assert await queue.get() is live
        assert not live.preview_only
        queue.close()
    asyncio.run(run())


def test_quota_failure_is_explicit_and_clear_removes_private_snapshots(tmp_path):
    async def run():
        spool = FinalSpool(SESSION, root=tmp_path, max_bytes=6400, max_jobs=1)
        queue = FairQueue(['mic'], 1, spool=spool)
        try:
            assert await queue.defer_final(job('mic', 1))
            with pytest.raises(RuntimeError, match='quota'):
                await queue.defer_final(job('mic', 2))
            queue.clear('mic')
            assert queue.depth == 0 and spool.used == 0
            assert not list(spool.directory.glob('*.f32'))
        finally:
            queue.close()
            await spool.close()
    asyncio.run(run())


def test_corrupt_snapshot_is_rejected_and_cleaned(tmp_path):
    async def run():
        spool = FinalSpool(SESSION, root=tmp_path)
        try:
            record = await spool.save(np.ones(1600, dtype=np.float32))
            record.path.write_bytes(b'broken')
            with pytest.raises(ValueError, match='Incomplete'):
                await spool.load(record)
            assert spool.used == 0
        finally:
            await spool.close()
    asyncio.run(run())


def test_cancelled_writer_is_joined_before_private_directory_cleanup(tmp_path):
    async def run():
        entered, release = threading.Event(), threading.Event()
        class SlowSpool(FinalSpool):
            def _write(self, record, samples):
                entered.set()
                if not release.wait(2):
                    raise RuntimeError('Test writer timed out')
                return super()._write(record, samples)
        spool = SlowSpool(SESSION, root=tmp_path)
        task = asyncio.create_task(spool.save(np.ones(1600, dtype=np.float32)))
        try:
            assert await asyncio.to_thread(entered.wait, 1)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            release.set()
            await spool.close()
        assert spool.used == 0
        assert not spool.directory.exists()
    asyncio.run(run())
