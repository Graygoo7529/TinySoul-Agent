import pytest

from tinysoul.infra.tokens import (
    estimate_image_tokens,
    estimate_json_tokens,
    estimate_text_tokens,
    excerpt_text_tokens,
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


@pytest.mark.parametrize("text", ["", "x" * 70, "中" * 20, "x中🙂" * 25])
def test_excerpt_accounts_for_marker_and_honors_exact_limit(text):
    for budget in range(-1, estimate_text_tokens(text) + 2):
        result, shortened = excerpt_text_tokens(text, budget)
        assert estimate_text_tokens(result) <= max(0, budget)
        assert shortened == (estimate_text_tokens(text) > max(0, budget))
        if not shortened:
            assert result == text
        elif budget > 6:
            head, tail = result.split("\n...\n")
            assert head and tail and text.startswith(head) and text.endswith(tail)
            assert len(head) + len(tail) < len(text)
    assert excerpt_text_tokens("abc", 0) == ("", True)


def test_excerpt_can_end_on_lines_without_modifying_kept_code():
    line = "    work()\n"
    text = line * 200
    result, _ = excerpt_text_tokens(text, 120)
    head, tail = result.split("\n...\n")
    assert head + "\n" == line * (head.count("\n") + 1)
    assert tail == line * tail.count("\n")
    result, _ = excerpt_text_tokens(text, 50, head_ratio=1, ellipsis="...")
    assert result.endswith("...") and text.startswith(result[:-3])
