"""
cudawebdc.client.from_pretrained

Resolve a model reference into a live distributed model.

Accepts a Hugging Face repo id or a catalog name, optionally with an adapter
suffix ('llama-3.3-70b:legal-v3'). Loads only the gateway-side weights -
embedding, final norm, LM head - and binds the rest to a Route.

If the model is not yet installed on the cluster, this is where the ingest
pipeline is triggered and progress is reported.

Design reference: ../06, ../12 section 5
"""
