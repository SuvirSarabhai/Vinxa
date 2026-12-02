import asyncio
import json
import secrets
import uuid
from websockets.asyncio.client import connect
from sidecar.server import SidecarServer

from sidecar.test_streaming import Engine, EnergyScore, configuration, frame
from sidecar.streaming import StreamingPipeline


def test_mic_policy_discards_local_buffers_and_leaves_remote_and_committed_events_unchanged():
    async def run():
        events = []
        async def emit(event):
            events.append(dict(event))
        pipeline = StreamingPipeline(configuration(), emit, engine=Engine(), scorer_factory=EnergyScore)
        try:
            await pipeline.start()
            await pipeline.microphone_state(0, False)
            await pipeline.anchor('mic', 0)
            await pipeline.anchor('system', 0)
            for _ in range(12):
                await pipeline.ingest(frame('mic'))
                await pipeline.ingest(frame('system'))
            await pipeline.sources['mic'].inbox.join()
            await pipeline.sources['system'].inbox.join()
            committed = [dict(event) for event in events if event.get('type') == 'final' and event.get('text')]
            remote = pipeline.sources['system']
            remote_epoch, remote_expected = remote.epoch, remote.expected
            await pipeline.microphone_state(1, True)
            local = pipeline.sources['mic']
            assert local.inbox.empty() and local.held is None and local.current is None
            assert local.buffer.start == local.buffer.end
            assert pipeline.queue.peek('mic') is None
            before = local.expected
            for _ in range(4):
                await pipeline.ingest(frame('mic'))
                await pipeline.ingest(frame('system'))
            assert local.expected == before
            assert remote.epoch == remote_epoch and remote.expected == remote_expected + 6400
            assert all(event in events for event in committed)
            await pipeline.microphone_state(2, False)
            await pipeline.anchor('mic', before + 16000)
            await pipeline.ingest(frame('mic'))
            assert local.expected == before + 17600
            await pipeline._emit({'type': 'partial', 'source': 'mic', 'id': 'epoch-check', 'text': 'new', 'startMs': 0, 'endMs': 100})
            await pipeline._flush_events()
            assert any(event.get('id') == 'epoch-check' and event['micEpoch'] == 2 for event in events)
        finally:
            await pipeline.close()
    asyncio.run(run())


def test_transport_keeps_accepting_remote_while_local_mute_reset_is_pending():
    async def run():
        entered, release, remote_received = asyncio.Event(), asyncio.Event(), asyncio.Event()
        class Pipeline:
            ready = failed = paused = False
            def __init__(self, config, emit):
                self.config, self.emit = config, emit
            async def start(self):
                self.ready = True
                await self.emit({'type': 'status', 'status': 'ready', 'sessionId': self.config['sessionId'], 'generation': 0})
            async def microphone_state(self, epoch, muted):
                entered.set()
                await release.wait()
            async def ingest(self, frame):
                if frame.source == 'system':
                    remote_received.set()
            async def stop(self):
                pass
            async def close(self):
                pass
        token, identity = secrets.token_hex(32), str(uuid.uuid4())
        async with SidecarServer(token, identity, 0, pipeline_factory=Pipeline) as server:
            async with connect(f'ws://127.0.0.1:{server.port}') as socket:
                await socket.send(json.dumps({**configuration(), 'sessionId': identity, 'protocolVersion': 1,
                    'type': 'config', 'token': token, 'sampleRate': 16000, 'channels': 1, 'encoding': 'pcm_s16le', 'frameMs': 100}))
                while json.loads(await socket.recv()).get('status') != 'ready':
                    pass
                request = str(uuid.uuid4())
                await socket.send(json.dumps({'type': 'mic-state', 'sessionId': identity, 'generation': 0,
                    'requestId': request, 'epoch': 1, 'muted': True}))
                await asyncio.wait_for(entered.wait(), 1)
                await socket.send(b'\x01' + bytes(3200))
                await asyncio.wait_for(remote_received.wait(), 1)
                release.set()
                while json.loads(await socket.recv()).get('requestId') != request:
                    pass
    asyncio.run(run())
