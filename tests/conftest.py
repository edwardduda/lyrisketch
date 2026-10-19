import pytest

SCAFFOLD = """[Verse 1]
Woke up to a different sky
Same old city, new goodbye
Footsteps echo down the street
Chasing something incomplete

[Chorus]
Another tomorrow
A little bit closer
To the person I wanna be
"""


@pytest.fixture
def scaffold_text() -> str:
    return SCAFFOLD
