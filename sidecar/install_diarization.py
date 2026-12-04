"""Explicit acquisition of pinned ONNX data files; inference stays offline."""
import hashlib
import io
import os
from pathlib import Path
import tarfile
import urllib.request

BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/'
ARCHIVE = 'sherpa-onnx-pyannote-segmentation-3-0'
SEGMENTATION_SHA = '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488'
EMBEDDING = '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
EMBEDDING_SHA = '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5'


def acquire(url, checksum):
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read(40 * 1024 * 1024 + 1)
    if len(data) > 40 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != checksum:
        raise ValueError('Speaker model checksum mismatch')
    return data


def install(destination=None):
    destination = Path(destination or Path(os.environ['LOCALAPPDATA']) / 'Vinxa' / 'diarization')
    destination.mkdir(parents=True, exist_ok=True)
    embedding = destination / EMBEDDING
    if not embedding.is_file() or hashlib.sha256(embedding.read_bytes()).hexdigest() != EMBEDDING_SHA:
        data = acquire(BASE + 'speaker-recongition-models/' + EMBEDDING, EMBEDDING_SHA)
        temporary = embedding.with_suffix('.download')
        temporary.write_bytes(data)
        temporary.replace(embedding)
    data = acquire(BASE + 'speaker-segmentation-models/' + ARCHIVE + '.tar.bz2', SEGMENTATION_SHA)
    # Extract only fixed regular files, never paths or code from the archive.
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:bz2') as archive:
        for name, target in [('model.onnx', 'segmentation.onnx'), ('LICENSE', 'segmentation-LICENSE')]:
            member = archive.getmember(ARCHIVE + '/' + name)
            if not member.isfile() or member.size > 10 * 1024 * 1024:
                raise ValueError('Invalid speaker asset')
            temporary = destination / (target + '.download')
            temporary.write_bytes(archive.extractfile(member).read())
            temporary.replace(destination / target)
