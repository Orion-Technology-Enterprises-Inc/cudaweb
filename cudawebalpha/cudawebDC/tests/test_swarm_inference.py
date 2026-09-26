"""Does the swarm actually run a model?

The only answer that counts is a token-for-token comparison: split the layers
across separate workers, generate, and check the output against the same model
running in one process. Anything less - "it produced text", "the tensors had
the right shape" - passes happily while the KV cache is being silently dropped
and the model has stopped following the prompt.

That is not hypothetical. The cache bug this test was written to catch produced
perfectly fluent output and matched on the FIRST token, diverging only from the
second.

Skipped when torch or transformers are missing, since neither is needed to run
the coordinator's own tests.
"""
import threading
import time

import pytest

torch = pytest.importorskip("torch")
transformers = pytest.importorskip("transformers")

from transformers import AutoModelForCausalLM, LlamaConfig  # noqa: E402

from cudawebdc.client.inference_session import Hop, InferenceSession  # noqa: E402
from cudawebdc.client.remote_generation import LocalHead, generate  # noqa: E402
from cudawebdc.coordinator.placement import plan_placement, routing_chain  # noqa: E402
from cudawebdc.server.backend import BlockBackend  # noqa: E402
from cudawebdc.server.handler import make_worker_server  # noqa: E402

GB = 1024**3
MAX_NEW = 12


class _FakeNode:
    """Just enough of a NodeProfile for the placement solver."""

    def __init__(self, node_id, vram, ram):
        self.node_id = self.hostname = node_id
        self.vram_total, self.ram_total = vram, ram
        self.spans = []


@pytest.fixture(scope="module")
def tiny_model(tmp_path_factory):
    """A real Llama, small enough to run in seconds.

    Structurally identical to a 70B for everything under test here: same
    blocks, same rotary embeddings, same cache behaviour.
    """
    torch.manual_seed(0)
    config = LlamaConfig(
        vocab_size=256, hidden_size=64, intermediate_size=128,
        num_hidden_layers=8, num_attention_heads=4, num_key_value_heads=4,
        max_position_embeddings=128,
    )
    model = AutoModelForCausalLM.from_config(config).eval()
    path = tmp_path_factory.mktemp("tiny-llama")
    model.save_pretrained(path)
    return str(path), config, model


def test_swarm_generation_matches_single_process(tiny_model):
    model_path, config, model = tiny_model
    prompt = torch.tensor([[1, 5, 9, 14, 22]])

    with torch.no_grad():
        reference = model.generate(
            prompt, max_new_tokens=MAX_NEW, do_sample=False, pad_token_id=0, use_cache=True
        )[0].tolist()

    # Two machines of different sizes, so the split is uneven - an even split
    # would hide an off-by-one in the span boundaries.
    nodes = [_FakeNode("w1", 8 * GB, 16 * GB), _FakeNode("w2", 4 * GB, 16 * GB)]
    plan = plan_placement("m", config.num_hidden_layers, nodes, bytes_per_layer=1024**2)
    assert plan["participants"] == 2, "the point is to split the model, not to place it whole"

    servers, ports = [], {}
    try:
        for index, node_id in enumerate(plan["byNode"]):
            server = make_worker_server(
                BlockBackend(device="cpu"), host="127.0.0.1", port=8811 + index
            )
            threading.Thread(target=server.serve_forever, daemon=True).start()
            servers.append(server)
            ports[node_id] = f"127.0.0.1:{8811 + index}"
        time.sleep(0.5)

        chain = routing_chain(plan["spans"], config.num_hidden_layers)
        hops = [
            Hop(node_id=c["node_id"], address=ports[c["node_id"]], start=c["start"], end=c["end"])
            for c in chain
        ]

        head = LocalHead(model_path, device="cpu")
        with InferenceSession(model_id=model_path, hops=hops) as session:
            swarm = generate(session, head, prompt, max_new_tokens=MAX_NEW, temperature=0.0)
    finally:
        for server in servers:
            server.shutdown()

    assert swarm[0].tolist() == reference, (
        "Distributing the layers changed the computation. A first-token match with "
        "later divergence means the KV cache is not surviving between steps."
    )


def test_a_worker_only_holds_its_own_layers(tiny_model):
    """The whole point of sharding: a node never materialises the full model."""
    model_path, config, _ = tiny_model
    backend = BlockBackend(device="cpu")
    span = backend.load_span(model_path, 2, 5)
    assert len(span.blocks) == 3
    assert len(span) == 3
    # Rotary embeddings travel with the span - without them every block call
    # fails on a missing position_embeddings.
    assert span.rotary is not None


def test_span_beyond_the_model_is_refused(tiny_model):
    model_path, config, _ = tiny_model
    backend = BlockBackend(device="cpu")
    with pytest.raises(ValueError) as excinfo:
        backend.load_span(model_path, 6, config.num_hidden_layers + 4)
    assert "runs past the end" in str(excinfo.value)
