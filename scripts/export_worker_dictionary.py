"""Export the installed CMUdict pronunciations with syllabify's exact boundaries.

Run with the project's Python environment; deployment uses the committed output.
"""
import json
from pathlib import Path

import cmudict
from syllabify.core import factory


def export():
    root = Path(__file__).resolve().parents[1] / 'frontend/cloudflare/data'
    entries = {}
    for word, variants in cmudict.dict().items():
        encoded = []
        for phones in variants:
            if not any(p[-1].isdigit() for p in phones):
                continue
            syllables = factory(' '.join(phones))
            encoded.append('/'.join(' '.join(str(p) for cluster in (s.onset, s.nucleus, s.coda)
                                           for p in (getattr(cluster, 'phonemes', None) or []))
                                    for s in syllables))
        entries[word] = encoded
    (root / 'cmudict.json').write_text(json.dumps(entries, separators=(',', ':')) + '\n')
    data = Path(cmudict.__file__).parent / 'data'
    (root / 'CMUDICT-LICENSE').write_text((data / 'LICENSE').read_text())
    print(f'Exported {len(entries)} entries')


if __name__ == '__main__':
    export()
