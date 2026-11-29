"""Deterministic capacity estimates, not provider tokenizer measurements."""

from .json import JsonValue, dumps_json


def estimate_text_tokens(text: str) -> int:
    """Round once for the entire string: 3.5 ASCII or one other character/token."""
    ascii_count = len(text) if text.isascii() else sum(ch.isascii() for ch in text)
    return len(text) - ascii_count + (2 * ascii_count + 6) // 7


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
