#!/usr/bin/env python3
"""Shared ML-DSA-65 helpers for the Vavia demos (FIPS 204, CAP-87).

Canonical v2 message, mirrored byte for byte by the contract:
context | network_id | length-prefixed strkeys (contract, client,
worker, arbiter, token) | escrow id | amount | deadline | review |
terms hash | delivery hash | pq key hash | nonce.
Proof-of-possession uses id 0, a zero delivery hash, and the client
nonce; release/dispute use nonce 0. The context string is also the
FIPS 204 context parameter. Testnet only.
Requires: pip install dilithium-py
"""
import hashlib, json, os
from pathlib import Path

from dilithium_py.ml_dsa import ML_DSA_65
from stellar_sdk import Network

# Legacy context strings: part of the signed ML-DSA message and the
# FIPS 204 context parameter of the deployed contract. Renaming them
# would break verification against that contract, so they stay as-is
# even though the product is now Vavia.
CTX_POP = b"keptly-pop-v2"
CTX_RELEASE = b"keptly-release-v2"
CTX_DISPUTE = b"keptly-dispute-v2"
NETWORK_ID = hashlib.sha256(Network.TESTNET_NETWORK_PASSPHRASE.encode()).digest()
TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"  # native XLM SAC, testnet


def load_pq_key(exchange: Path, name: str):
    exchange.mkdir(parents=True, exist_ok=True, mode=0o700)
    exchange.chmod(0o700)
    path = exchange / f"{name}.json"
    if path.exists():
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            if st.st_uid != os.getuid():
                raise SystemExit("secret file not owned by you")
            os.fchmod(fd, 0o600)
            d = json.loads(os.read(fd, 1_000_000))
        finally:
            os.close(fd)
        return bytes.fromhex(d["pk"]), bytes.fromhex(d["sk"])
    pk, sk = ML_DSA_65.keygen()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps({"pk": pk.hex(), "sk": sk.hex()}))
    return pk, sk


def pq_message(ctx, contract_id, client, worker, arbiter, escrow_id, amount,
               deadline, review_secs, terms_hash, delivery_hash, pq_public_key,
               nonce=0, token=TOKEN):
    msg = bytearray(ctx)
    msg += NETWORK_ID
    for addr in (contract_id, client, worker, arbiter, token):
        raw = addr.encode()
        msg += len(raw).to_bytes(4, "big") + raw
    msg += escrow_id.to_bytes(8, "big")
    msg += amount.to_bytes(16, "big", signed=True)
    msg += deadline.to_bytes(8, "big")
    msg += review_secs.to_bytes(8, "big")
    msg += terms_hash
    msg += delivery_hash or bytes(32)
    msg += hashlib.sha256(pq_public_key).digest()
    msg += nonce.to_bytes(8, "big")
    return bytes(msg)


def pq_sign(sk, ctx, msg):
    return ML_DSA_65.sign(sk, msg, ctx=ctx)
