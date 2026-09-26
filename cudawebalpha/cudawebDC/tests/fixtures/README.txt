Generated fixtures only.

Petals commits libp2p peer identity files (bootstrap.id, server2.id) here.
We do not: CudaWeb identities are X.509 certificates issued by the cluster CA
during enrollment, and test certificates are generated per run by conftest.py.

Committing a private key to a repository is not a thing we do, even in tests.

See ../../11-security-and-trust.txt section 3.
