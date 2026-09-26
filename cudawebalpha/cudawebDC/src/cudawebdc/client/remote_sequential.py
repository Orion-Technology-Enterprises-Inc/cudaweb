"""
cudawebdc.client.remote_sequential

Presents the remote block stack as an ordinary torch.nn.Sequential-like
module, so that model code and training code can treat a cluster-hosted
decoder stack like a local one.

Design reference: ../04 section 2
"""
