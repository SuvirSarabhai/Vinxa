"""Inspect installed package metadata; does not import inference libraries or audit vulnerabilities."""
import importlib.metadata as metadata
import json
from datetime import datetime, timezone
from pathlib import Path

output = Path(__file__).resolve().parents[1] / 'release' / 'dependency-review'
output.mkdir(parents=True, exist_ok=True)
packages = []
for distribution in metadata.distributions():
    details = distribution.metadata
    packages.append({'name': details.get('Name'), 'version': distribution.version,
                     'declaredLicense': details.get('License-Expression') or details.get('License'),
                     'homePage': details.get('Home-page')})
(output / 'python-inventory.json').write_text(json.dumps({'generatedAt': datetime.now(timezone.utc).isoformat(),
    'format': 'Vinxa dependency inventory v1', 'vulnerabilityAuditPerformed': False,
    'packages': sorted(packages, key=lambda item: (item['name'] or '').lower())}, indent=2), encoding='utf-8')
print('Wrote Python dependency metadata inventory. Run a vulnerability audit separately.')
