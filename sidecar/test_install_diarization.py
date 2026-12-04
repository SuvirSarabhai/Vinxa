import io
import tarfile
import hashlib
import pytest
from sidecar import install_diarization as models


def test_only_fixed_regular_assets_are_installed(tmp_path, monkeypatch):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:bz2') as archive:
        for name in ['model.onnx', 'LICENSE', '../../unwanted.py']:
            info = tarfile.TarInfo(models.ARCHIVE+'/'+name)
            info.size = 5
            archive.addfile(info, io.BytesIO(b'asset'))
    monkeypatch.setattr(models, 'EMBEDDING_SHA', hashlib.sha256(b'voice').hexdigest())
    monkeypatch.setattr(models, 'acquire', lambda url, checksum: buffer.getvalue() if url.endswith('.bz2') else b'voice')
    models.install(tmp_path)
    assert (tmp_path/'segmentation.onnx').read_bytes() == b'asset'
    assert (tmp_path/models.EMBEDDING).read_bytes() == b'voice'
    assert sorted(p.name for p in tmp_path.iterdir()) == sorted([models.EMBEDDING, 'segmentation.onnx', 'segmentation-LICENSE'])


def test_corrupt_download_is_rejected(monkeypatch):
    monkeypatch.setattr(models.urllib.request, 'urlopen', lambda *args, **kwargs: io.BytesIO(b'corrupt'))
    with pytest.raises(ValueError, match='checksum'):
        models.acquire('https://example.test/model', '0'*64)
