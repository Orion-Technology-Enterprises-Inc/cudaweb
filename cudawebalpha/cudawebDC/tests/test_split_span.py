"""Does a span split across VRAM and system RAM compute the same answer?

Placement counts a machine's system RAM as usable capacity, which is what lets
a 6GB card carry a share of a model several times its VRAM. The block server
therefore fills the GPU and spills the remainder to CPU, and a span can
legitimately straddle both devices. That is only worth anything if where a
block happens to live makes no difference to the arithmetic.

These need a real CUDA device: the split branch does not execute at all on a
CPU-only machine, which is exactly how it could pass every other test in this
suite while being wrong.
"""
import tempfile

import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("transformers")

from transformers import AutoModelForCausalLM, LlamaConfig  # noqa: E402

from cudawebdc.server import backend as backend_module  # noqa: E402
from cudawebdc.server import block_functions  # noqa: E402
from cudawebdc.server.backend import BlockBackend  # noqa: E402

cuda_only = pytest.mark.skipif(
    not torch.cuda.is_available(), reason="the VRAM/RAM split only runs on a CUDA device"
)


@pytest.fixture(scope="module")
def tiny_model(tmp_path_factory):
    torch.manual_seed(0)
    config = LlamaConfig(
        vocab_size=256, hidden_size=64, intermediate_size=128,
        num_hidden_layers=8, num_attention_heads=4, num_key_value_heads=4,
        max_position_embeddings=128,
    )
    model = AutoModelForCausalLM.from_config(config).eval()
    path = tmp_path_factory.mktemp("split-llama")
    model.save_pretrained(path)
    return str(path)


def _tiny_budget_backend(monkeypatch, model_path, blocks_that_fit=2):
    """A backend whose card has room for only a couple of blocks."""
    probe = BlockBackend(device="cuda")
    one = backend_module._module_bytes(probe.load_span(model_path, 0, 1).blocks[0], torch.float16)
    probe.unload()

    monkeypatch.setattr(
        BlockBackend, "_vram_budget", lambda self: one * blocks_that_fit, raising=True
    )
    return BlockBackend(device="cuda")


@cuda_only
def test_a_span_larger_than_the_card_spills_to_ram(tiny_model, monkeypatch):
    backend = _tiny_budget_backend(monkeypatch, tiny_model)
    span = backend.load_span(tiny_model, 0, 8)

    assert span.split.get("cuda"), "nothing was placed on the card"
    assert span.split.get("cpu"), "the span did not spill, so the split is untested"
    assert sum(span.split.values()) == 8


@cuda_only
def test_splitting_a_span_does_not_change_the_computation(tiny_model, monkeypatch):
    hidden = torch.randn(1, 6, 64, dtype=torch.float16)

    whole = BlockBackend(device="cuda")
    whole.load_span(tiny_model, 0, 8)
    expected = block_functions.forward(
        backend=whole, model_id=tiny_model, hidden_states=hidden, block_range=(0, 8)
    ).float().cpu()

    split = _tiny_budget_backend(monkeypatch, tiny_model)
    split.load_span(tiny_model, 0, 8)
    actual = block_functions.forward(
        backend=split, model_id=tiny_model, hidden_states=hidden, block_range=(0, 8)
    ).float().cpu()

    # Not bitwise: the CPU tail runs in float32 and the GPU part in float16, so
    # they differ by rounding. What matters is that they agree to within
    # half-precision noise rather than diverging.
    delta = (expected - actual).abs().max().item()
    scale = expected.abs().max().item() or 1.0
    assert delta <= 0.05 * scale, f"splitting changed the result: {delta} against {scale}"


@cuda_only
def test_the_kv_cache_survives_the_device_boundary(tiny_model, monkeypatch):
    """Two steps, so the cache built on one device is used on the next call.

    A cache that lands on the wrong device raises. One that is silently dropped
    keeps producing fluent output that has stopped following the prompt, which
    no shape assertion would catch.
    """
    prompt = torch.randn(1, 5, 64, dtype=torch.float16)
    step = torch.randn(1, 1, 64, dtype=torch.float16)

    def two_steps(backend, session):
        block_functions.forward(
            backend=backend, model_id=tiny_model, hidden_states=prompt,
            session_id=session, block_range=(0, 8),
        )
        return block_functions.forward(
            backend=backend, model_id=tiny_model, hidden_states=step,
            session_id=session, block_range=(0, 8),
        ).float().cpu()

    whole = BlockBackend(device="cuda")
    whole.load_span(tiny_model, 0, 8)
    expected = two_steps(whole, "sess-whole")

    split = _tiny_budget_backend(monkeypatch, tiny_model)
    split.load_span(tiny_model, 0, 8)
    actual = two_steps(split, "sess-split")

    delta = (expected - actual).abs().max().item()
    scale = expected.abs().max().item() or 1.0
    assert delta <= 0.05 * scale, f"the cache did not survive the split: {delta} against {scale}"
