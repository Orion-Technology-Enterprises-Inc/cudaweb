"""A node loads its span, and nothing else.

THE REGRESSION THIS PINS
------------------------
`load_span` built the model skeleton on the meta device - correctly, and with a
docstring explaining that holding the whole model "would defeat the entire
purpose" - and then called `from_pretrained`, which materialises every layer in
system RAM before one of them reaches the card.

It passed every test in this suite, because the test models are tiny. On real
hardware it meant a laptop with 3.7GB free being asked for eleven layers of a
4B model read 8GB of weights and died in the CUDA allocator with 0xC0000005,
which reached the person placing the model as "the block server on this machine
is not answering" - true by then, and about the wrong machine's wrong problem.
For a 27B it cannot work at all: 54GB of RAM to hold a share that fits in 6.

Correctness is covered elsewhere - test_block_exact_match compares logits
against a single-process run, and test_swarm_inference compares generated
tokens. What is NOT covered by either is the memory property, because both
would pass just as happily with the whole model resident. So these assert the
property directly, by making the whole-model path unavailable.
"""
import pytest

torch = pytest.importorskip("torch")
pytest.importorskip("transformers")

import transformers  # noqa: E402
from transformers import AutoModelForCausalLM, LlamaConfig  # noqa: E402

from cudawebdc.server.backend import BlockBackend  # noqa: E402


@pytest.fixture(scope="module")
def tiny_model(tmp_path_factory):
    torch.manual_seed(0)
    config = LlamaConfig(
        vocab_size=256, hidden_size=64, intermediate_size=128,
        num_hidden_layers=8, num_attention_heads=4, num_key_value_heads=4,
        max_position_embeddings=128,
    )
    model = AutoModelForCausalLM.from_config(config).eval()
    path = tmp_path_factory.mktemp("span-only-llama")
    # safetensors, which is what every checkpoint the app downloads is, and
    # what the span reader needs to address individual tensors.
    model.save_pretrained(path, safe_serialization=True)
    return str(path)


def test_a_span_loads_without_building_the_whole_model(tiny_model, monkeypatch):
    """The proof is that it works with `from_pretrained` taken away."""
    def forbidden(*_args, **_kwargs):
        raise AssertionError(
            "load_span called from_pretrained, which materialises every layer - "
            "the failure this test exists to prevent"
        )

    monkeypatch.setattr(AutoModelForCausalLM, "from_pretrained", staticmethod(forbidden))
    monkeypatch.setattr(
        transformers.AutoModelForCausalLM, "from_pretrained", staticmethod(forbidden)
    )

    backend = BlockBackend(device="cpu")
    span = backend.load_span(tiny_model, 2, 5)

    assert len(span.blocks) == 3
    assert span.start == 2 and span.end == 5
    # Every block call needs position_embeddings, so a span that loads without
    # a rotary is one that fails on its first token instead of on load.
    assert span.rotary is not None


def test_only_the_assigned_layers_hold_weights(tiny_model):
    """Peak cost is the span, not the checkpoint.

    Counted from the blocks themselves rather than from process memory, which
    on Windows reflects the allocator's high-water mark and not what is live.
    """
    backend = BlockBackend(device="cpu")
    span = backend.load_span(tiny_model, 6, 8)

    assert len(span.blocks) == 2
    for block in span.blocks:
        for tensor in block.parameters():
            assert not tensor.is_meta, "a block was left on the meta device, holding nothing"

    # And the weights are the real ones, not uninitialised memory - which is
    # what a half-materialised module looks like from the outside, right up
    # until it produces confident nonsense.
    reference = AutoModelForCausalLM.from_pretrained(tiny_model)
    expected = reference.model.layers[6].self_attn.q_proj.weight
    got = span.blocks[0].self_attn.q_proj.weight
    assert torch.allclose(got.float(), expected.float(), atol=1e-6)


def test_a_vl_checkpoint_is_read_under_its_own_tensor_names():
    """Module paths and checkpoint keys drift apart, and silence is the cost.

    transformers 5 builds Qwen2.5-VL's text stack at `model.language_model.*`
    and remaps old checkpoints as it loads them. Every Qwen2.5-VL checkpoint in
    circulation still says `model.layers.*` on disk. Looking only for the
    module path missed every tensor, and BOTH loaders - the block server's span
    and the gateway's head - concluded the checkpoint could not be read tensor
    by tensor and quietly built the whole model instead. On every machine, for
    a model that had been sharded so that no machine had to.
    """
    from cudawebdc.models.checkpoint import _checkpoint_name

    # What a Qwen2.5-VL checkpoint actually contains.
    on_disk = {
        "model.layers.25.self_attn.q_proj.weight": "f",
        "model.embed_tokens.weight": "f",
        "model.norm.weight": "f",
    }

    assert (
        _checkpoint_name("model.language_model.layers.25.self_attn.q_proj.weight", on_disk)
        == "model.layers.25.self_attn.q_proj.weight"
    )
    assert _checkpoint_name("model.language_model.embed_tokens.weight", on_disk) == "model.embed_tokens.weight"

    # The reverse, for a checkpoint saved by a newer transformers.
    renamed = {"model.language_model.layers.0.mlp.up_proj.weight": "f"}
    assert (
        _checkpoint_name("model.layers.0.mlp.up_proj.weight", renamed)
        == "model.language_model.layers.0.mlp.up_proj.weight"
    )

    # An exact match still wins, and a genuine miss is still a miss - that is
    # what tells the caller to take the expensive path honestly.
    assert _checkpoint_name("model.norm.weight", on_disk) == "model.norm.weight"
    assert _checkpoint_name("model.nothing.like.this", on_disk) is None
