"""Revision acknowledgement for an idle, already-prepared service; no ASR mutation."""
class Reconfiguration:
    def __init__(self):
        self.revision = -1
        self.last = None

    def acknowledge(self, revision, fingerprint, prepared_fingerprint, standby):
        if revision < self.revision:
            return None
        if revision == self.revision:
            if fingerprint != self.last[0]:
                return {"revision": revision, "ok": False, "error": "Revision already belongs to another configuration."}
            return dict(self.last[1])
        if not standby:
            return {"revision": revision, "ok": False, "error": "Finish recording before reconfiguring speech."}
        if not prepared_fingerprint or fingerprint != prepared_fingerprint:
            return {"revision": revision, "ok": False, "error": "Prepared speech configuration does not match."}
        result = {"revision": revision, "ok": True}
        self.revision, self.last = revision, (fingerprint, result)
        return dict(result)
