"""Every TrainingArguments keyword we pass must exist in the installed transformers.

WHY THIS TEST EXISTS
--------------------
Training failed on a real machine with

    TrainingArguments.__init__() got an unexpected keyword argument 'warmup_ratio'

`warmup_ratio` was not renamed in transformers 5, it was DELETED, and so was
`evaluation_strategy`. Nothing caught it: the kwargs are a plain function call
that only fails when a user presses Train, and by then the failure looks like a
broken model rather than a library upgrade.

Reading the argument names straight out of train_core.py and checking them
against the signature of the transformers that is actually installed turns the
next such removal into a failing test. It costs no GPU and no dataset.
"""
from __future__ import annotations

import ast
import inspect
import pathlib

import pytest

transformers = pytest.importorskip("transformers")
from transformers import TrainingArguments  # noqa: E402

HERE = pathlib.Path(__file__).parent


def _kwargs_passed_to(call_name: str, source: pathlib.Path) -> list[tuple[str, int]]:
    tree = ast.parse(source.read_text(encoding="utf-8"))
    found = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and getattr(node.func, "id", None) == call_name:
            for keyword in node.keywords:
                if keyword.arg is not None:
                    found.append((keyword.arg, node.lineno))
    return found


def test_every_training_argument_exists_in_this_transformers():
    valid = set(inspect.signature(TrainingArguments.__init__).parameters)
    passed = _kwargs_passed_to("TrainingArguments", HERE / "train_core.py")

    assert passed, "no TrainingArguments call found - has train_core.py moved?"

    unknown = [(name, line) for name, line in passed if name not in valid]
    assert not unknown, (
        "train_core.py passes arguments that transformers "
        f"{transformers.__version__} does not accept: "
        + ", ".join(f"{name} (line {line})" for name, line in unknown)
    )


def test_warmup_is_expressed_in_steps():
    """The ratio is converted, not passed through.

    Pinned deliberately: `warmup_ratio` reads so naturally that it invites
    being put back, and it would fail only at the moment somebody trains.
    """
    passed = dict((name, line) for name, line in _kwargs_passed_to(
        "TrainingArguments", HERE / "train_core.py"
    ))
    assert "warmup_steps" in passed
    assert "warmup_ratio" not in passed
