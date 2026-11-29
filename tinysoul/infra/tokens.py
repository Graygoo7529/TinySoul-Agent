"""Deterministic capacity estimates, not provider tokenizer measurements."""

from .json import JsonValue, dumps_json


def estimate_text_tokens(text: str) -> int:
    """Round once for the entire string: 3.5 ASCII or one other character/token."""
    ascii_count = len(text) if text.isascii() else sum(ch.isascii() for ch in text)
    return len(text) - ascii_count + (2 * ascii_count + 6) // 7


def excerpt_text_tokens(
    text: str,
    max_tokens: int,
    *,
    head_ratio: float = 0.65,
    ellipsis: str = "\n...\n",
) -> tuple[str, bool]:
    """Fit original edges and their separator inside one estimated text budget."""
    if max_tokens <= 0:
        return "", bool(text)
    if estimate_text_tokens(text) <= max_tokens:
        return text, False

    def edge(budget: int, *, tail: bool = False) -> str:
        # Even an all-ASCII edge cannot be longer than 3.5 chars per token.
        lo, hi = 0, min(len(text), budget * 7 // 2)
        while lo < hi:
            mid = (lo + hi + 1) // 2
            piece = text[-mid:] if tail else text[:mid]
            if estimate_text_tokens(piece) <= budget:
                lo = mid
            else:
                hi = mid - 1
        return text[len(text) - lo :] if tail else text[:lo]

    available = max_tokens - estimate_text_tokens(ellipsis)
    if head_ratio >= 1 or available <= 4:
        marker = "..."
        body_budget = max_tokens - estimate_text_tokens(marker)
        return (
            edge(body_budget) + marker if body_budget > 0 else edge(max_tokens)
        ), True

    head_budget = max(1, min(available - 1, int(available * head_ratio)))
    head, tail = edge(head_budget), edge(available - head_budget, tail=True)
    if "\n" in ellipsis:
        cut = head.rfind("\n", len(head) * 85 // 100)
        if cut >= 0:
            head = head[:cut].rstrip("\r\n") or head
        cut = tail.find("\n", 0, (len(tail) * 15 + 99) // 100)
        if cut >= 0:
            tail = tail[cut + 1 :].lstrip("\r\n") or tail
    return head + ellipsis + tail, True


def estimate_json_tokens(value: JsonValue) -> int:
    """Charge keys, leaves and structural delimiters without copying whole trees."""
    if isinstance(value, dict):
        return (
            2
            + max(0, len(value) - 1)
            + sum(
                estimate_text_tokens(dumps_json(key)) + 1 + estimate_json_tokens(item)
                for key, item in value.items()
            )
        )
    if isinstance(value, list):
        return 2 + max(0, len(value) - 1) + sum(map(estimate_json_tokens, value))
    return estimate_text_tokens(dumps_json(value))


def estimate_image_tokens(byte_length: int) -> int:
    return max(85, byte_length // 750)
