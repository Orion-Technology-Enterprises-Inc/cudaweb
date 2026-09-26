"""
cudawebdc.client.sequential_autograd

torch.autograd.Function bridging the remote block stack into the local graph.

Forward sends activations along the route; backward sends hidden-state
gradients back along it. Base weights are frozen, so no weight gradient ever
crosses the network - only LoRA parameters are updated, locally, on the node
that owns the span. This is what keeps distributed training's network cost
at roughly twice inference rather than orders of magnitude more.

Design reference: ../12 section 4
"""
