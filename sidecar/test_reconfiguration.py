from .reconfiguration import Reconfiguration


def test_revision_ack_is_idempotent_and_ignores_stale_revisions():
    state = Reconfiguration()
    assert state.acknowledge(2, "a", "a", True) == {"revision": 2, "ok": True}
    assert state.acknowledge(2, "a", "a", True) == {"revision": 2, "ok": True}
    assert state.acknowledge(1, "b", "b", True) is None
    assert not state.acknowledge(2, "b", "b", True)["ok"]


def test_active_or_unprepared_components_reject_without_advancing_revision():
    state = Reconfiguration()
    assert not state.acknowledge(1, "a", "a", False)["ok"]
    assert not state.acknowledge(1, "a", "b", True)["ok"]
    assert state.revision == -1
    assert state.acknowledge(1, "b", "b", True)["ok"]
