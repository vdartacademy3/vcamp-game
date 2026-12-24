import re
from typing import Iterable, Set

STOPWORDS: Set[str] = {
    "the", "a", "an", "is", "are", "was", "were", "do", "does", "did", "have", "has", "had",
    "you", "your", "yours", "we", "our", "in", "on", "at", "for", "of", "to", "with", "about",
    "how", "what", "when", "where", "why", "would", "could", "can", "recently", "current",
    "currently", "describe", "experiencing", "feel", "feeling", "work", "lately", "today",
    "been", "this", "that", "there", "any", "some", "too", "much", "very", "just",
}


def normalize_for_compare(text: str) -> str:
    return re.sub(r"[^a-z0-9\s]", " ", (text or "").lower()).strip()


def extract_content_tokens(text: str) -> Set[str]:
    norm = normalize_for_compare(text)
    return {w for w in norm.split() if len(w) > 2 and w not in STOPWORDS}


def extract_all_words(text: str) -> list[str]:
    return [w for w in normalize_for_compare(text).split() if w]


def word_jaccard(text_a: str, text_b: str) -> float:
    a = set(extract_all_words(text_a))
    b = set(extract_all_words(text_b))
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def bigram_similarity(text_a: str, text_b: str) -> float:
    wa = extract_all_words(text_a)
    wb = extract_all_words(text_b)
    if len(wa) < 2 or len(wb) < 2:
        return word_jaccard(text_a, text_b)
    ba = {f"{wa[i]} {wa[i + 1]}" for i in range(len(wa) - 1)}
    bb = {f"{wb[i]} {wb[i + 1]}" for i in range(len(wb) - 1)}
    if not ba or not bb:
        return 0.0
    return len(ba & bb) / len(ba | bb)


def is_too_similar_to_reference(generated: str, reference_text: str) -> bool:
    """Returns True if generated wording mirrors or quotes HR's uploaded reference too closely."""
    norm_gen = " ".join(extract_all_words(generated))
    norm_ref = " ".join(extract_all_words(reference_text))
    if not norm_gen or not norm_ref:
        return True
    if norm_gen == norm_ref or norm_ref in norm_gen or norm_gen in norm_ref:
        return True
    if word_jaccard(norm_gen, norm_ref) >= 0.65:
        return True
    if bigram_similarity(norm_gen, norm_ref) >= 0.52:
        return True
    return False


def is_similar_to_history(candidate: str, previous_texts: Iterable[str]) -> bool:
    """Checks whether candidate question repeats or closely paraphrases a question already asked."""
    norm_cand = " ".join(extract_all_words(candidate))
    if not norm_cand:
        return True
    for prev in previous_texts:
        norm_prev = " ".join(extract_all_words(prev))
        if not norm_prev:
            continue
        if norm_cand == norm_prev:
            return True
        if word_jaccard(norm_cand, norm_prev) >= 0.72:
            return True
        if bigram_similarity(norm_cand, norm_prev) >= 0.58:
            return True
    return False
