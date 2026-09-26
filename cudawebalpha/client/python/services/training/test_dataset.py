"""
Unit tests for dataset helpers: load_and_validate_dataset, serialize_for_model.
Run with: python -m pytest training/test_dataset.py -v
Or: python training/test_dataset.py (if no pytest, runs basic checks)
"""

import sys
from pathlib import Path

# Add parent so "training" package is found
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from training.dataset import load_and_validate_dataset, serialize_for_model


def test_load_and_validate_dataset_valid():
    """Valid items (instruction and output both non-empty) are kept."""
    sources = [
        {"instruction": "Q1", "output": "A1"},
        {"instruction": "Q2", "output": "A2"},
        {"instruction": "Q3", "output": "A3"},
    ]
    result = load_and_validate_dataset(sources)
    assert len(result) == 3


def test_load_and_validate_dataset_invalid():
    """Items with empty instruction or empty output are skipped."""
    sources = [
        {"instruction": "Q1", "output": "A1"},
        {"instruction": "", "output": ""},
        {"instruction": "Q2", "output": ""},
        {"instruction": "", "output": "A3"},
    ]
    result = load_and_validate_dataset(sources)
    assert len(result) == 1
    assert result[0]["instruction"] == "Q1" and result[0]["output"] == "A1"


def test_serialize_for_model_fallback():
    """Without chat_template, fallback instruction/response format is used."""
    class MockTokenizer:
        chat_template = None

        def __call__(self, text, add_special_tokens=False, **kwargs):
            return {"input_ids": list(range(len(text)))}
    items = [
        {"instruction": "Say hi", "output": "Hi there"},
    ]
    train_texts, val_texts, train_lens, val_lens = serialize_for_model(
        items, MockTokenizer(), validation_split=0.0
    )
    assert len(train_texts) == 1
    assert "### Instruction:" in train_texts[0] and "### Response:" in train_texts[0]
    assert "Say hi" in train_texts[0] and "Hi there" in train_texts[0]
    assert len(train_lens) == 1
    assert len(val_lens) == 0


def test_serialize_for_model_chat_template():
    """With chat_template, apply_chat_template is used (mock returns fixed string)."""
    class MockTokenizer:
        def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False):
            return "<chat>" + " ".join(m.get("content", "") for m in messages) + "</chat>"

        def __call__(self, text, add_special_tokens=False, **kwargs):
            return {"input_ids": list(range(len(text)))}
    items = [
        {"instruction": "Say hi", "output": "Hi there"},
    ]
    train_texts, val_texts, train_lens, val_lens = serialize_for_model(
        items, MockTokenizer(), validation_split=0.0
    )
    assert len(train_texts) == 1
    assert "Say hi" in train_texts[0] and "Hi there" in train_texts[0]
    assert len(train_lens) == 1
    assert len(val_lens) == 0


if __name__ == "__main__":
    test_load_and_validate_dataset_valid()
    test_load_and_validate_dataset_invalid()
    test_serialize_for_model_fallback()
    test_serialize_for_model_chat_template()
    print("All dataset unit checks passed.")
