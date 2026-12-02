"""Acquire pinned public benchmark assets; never upload meeting recordings."""
import hashlib
import json
from pathlib import Path
import urllib.request

BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/'
ASSETS = [
    ('wespeaker.onnx', BASE+'wespeaker_en_voxceleb_resnet34.onnx', '5ef208a9da1453335308a6b6f4e6dfbd7e183a38b604de0a57664f45d257fe94'),
    ('3dspeaker.onnx', BASE+'3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx', '98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5'),
    ('speechbrain-raw.onnx', 'https://huggingface.co/kenrunio/transcriber-speaker-onnx/resolve/4467ef1f92829ca0ff4bbdaa70d31f7d7d25c12c/ecapa-any-length.onnx', '700b63064ee98981186f59f247d28e56f7f6ab265d8b50ebb450db5a8ce21dc7'),
    ('speaker-a.wav', 'https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb/resolve/0f99f2d/example1.wav', 'bf2dde5cb516939ff619d62fc07d4f4bec5b5d521aee3d07ae51828c9d93be0b'),
    ('speaker-b.flac', 'https://huggingface.co/speechbrain/spkrec-ecapa-voxceleb/resolve/0f99f2d/example2.flac', '0bf6c0ab8a2a9e8cbf89486c33aab80b608a5033d72214436e0557e085484bc9'),
]


def main():
    import numpy as np
    import soundfile as sf
    folder = Path(__file__).resolve().parents[1]/'tmp/diarization-models'
    folder.mkdir(parents=True, exist_ok=True)
    manifest = []
    for name, url, checksum in ASSETS:
        path = folder/name
        if not path.exists():
            part = path.with_suffix('.download')
            urllib.request.urlretrieve(url, part)
            if hashlib.sha256(part.read_bytes()).hexdigest() != checksum:
                raise RuntimeError('Checksum mismatch: '+name)
            part.replace(path)
        if hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
            raise RuntimeError('Checksum mismatch: '+name)
        manifest.append({'file':name,'url':url,'sha256':checksum,'bytes':path.stat().st_size})
    (folder/'manifest.json').write_text(json.dumps(manifest,indent=2))
    a,rate_a=sf.read(folder/'speaker-a.wav',dtype='float32')
    b,rate_b=sf.read(folder/'speaker-b.flac',dtype='float32')
    if rate_a!=16000 or rate_b!=16000:
        raise RuntimeError('Expected 16 kHz public samples')
    a,b=a[:32000],b[:32000]
    for name,audio in [('a',a),('b',b),('mixed',np.concatenate([a[:16000],b[:16000]])),
                       ('overlap',(a+b)/2),('noise',np.random.default_rng(7).normal(0,0.01,32000))]:
        (folder/(name+'.pcm')).write_bytes((np.clip(audio,-1,1)*32767).astype('<i2').tobytes())
    print('Prepared and verified three speaker models and public replay samples.')


if __name__ == '__main__':
    main()
