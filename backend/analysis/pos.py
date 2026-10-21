"""Part-of-speech tagging with spaCy, aligned to our tokens by character offset."""

from functools import lru_cache

from .tokenize import Token


@lru_cache(maxsize=1)
def _nlp():
    # Keep storage and cached-profile routes usable in runtimes without spaCy.
    import spacy

    return spacy.load("en_core_web_sm", disable=["parser", "ner", "lemmatizer"])


def tag(line: str, tokens: list[Token]) -> list[str | None]:
    """UPOS tag for each token: the tag of the first spaCy token overlapping it."""
    doc = _nlp()(line)
    tags: list[str | None] = []
    for tok in tokens:
        match = None
        for st in doc:
            if st.idx < tok.end and st.idx + len(st.text) > tok.start:
                match = st.pos_
                break
        tags.append(match)
    return tags
