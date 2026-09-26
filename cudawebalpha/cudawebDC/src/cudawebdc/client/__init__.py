"""
cudawebdc.client

The side that assembles a whole model out of remote blocks.

'Client' here means the gateway process in a normal deployment - it is the
party that holds the embedding and LM head and drives the pipeline. The
package is separable so that a script can also drive a cluster directly.

Design reference: ../02 section 4
"""
