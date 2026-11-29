import pytest

from tinysoul.infra.tokens import (
    estimate_image_tokens,
    estimate_json_tokens,
    estimate_text_tokens,
)


@pytest.mark.parametrize(
    ("text", "tokens"), [("", 0), ("print()", 2), ("汉字🙂", 3), ("中文abcd", 4)]
)
def test_text_tokens_round_once(text, tokens):
    assert estimate_text_tokens(text) == tokens


def test_container_and_image_costs_are_not_utf8_or_base64_lengths():
    assert estimate_json_tokens({"a": ["汉", True]}) > estimate_json_tokens(
        ["汉", True]
    )
    assert estimate_image_tokens(750000) == 1000
    assert estimate_image_tokens(100) == 85
