#!/usr/bin/env python3
"""Vavia post-quantum release demo on Stellar testnet.

The client agent binds an escrow to its ML-DSA-65 public key
(FIPS 204) at create_pq() time, proving possession of the key with a
signature over every create parameter; only the key hash and the
parameter set are stored. After the worker delivers a proof hash,
release requires BOTH the classic Ed25519 account auth and an
ML-DSA signature over the canonical v2 message (network, contract,
escrow, parties, arbiter, token, amount, terms, delivery), verified
on-chain through the CAP-87 host function verify_sig_ml_dsa_65
(Protocol 30). Plain release, plain dispute, and auto-release are
all rejected for PQ escrows, a junk key cannot be bound, a wrong
ML-DSA key is rejected, and a corrupted signature traps in host
verification, so no funds move.

Testnet only, throwaway keys in .demo/agent-demo/ (gitignored).
Requires: pip install stellar-sdk dilithium-py
Prints JSON evidence; secrets are never printed.
"""
import hashlib, json, os, sys, time
from pathlib import Path

os.environ.setdefault(
    "VAVIA_CONTRACT_ID",
    "CADDY3T6FWIMCXCLOC6YUCJS6R2ALRV4MJDJ7LIFZYASCRNQUL7O35U6")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import demo_server as demo
import vavia_pq as pq
from agent_demo import load_agent, EXCHANGE, WORK_ORDER, WORK_PRODUCT
from dilithium_py.ml_dsa import ML_DSA_65
from stellar_sdk import scval

AMOUNT = 5_000_000  # 0.5 XLM
REVIEW = 25


def expect_rejected(label, fn):
    try:
        fn()
    except Exception as exc:
        return f"rejected ({type(exc).__name__})"
    raise SystemExit(f"{label} unexpectedly succeeded")


def main():
    client = load_agent("client-agent")
    worker = load_agent("worker-agent")
    arbiter = load_agent("arbiter-agent")
    for kp in (client, worker, arbiter):
        demo.ensure_funded(kp)
    pk, sk = pq.load_pq_key(EXCHANGE, "client-ml-dsa-65")
    attacker_pk, attacker_sk = ML_DSA_65.keygen()

    ev = {"product": "Vavia", "contract": "orbit-escrow",
          "contract_id": demo.CONTRACT_ID, "network": "testnet",
          "scheme": "ML-DSA-65 (FIPS 204) via CAP-87 verify_sig_ml_dsa_65",
          "client_agent": client.public_key,
          "worker_agent": worker.public_key,
          "arbiter_agent": arbiter.public_key,
          "pq_public_key_sha256": hashlib.sha256(pk).hexdigest()}

    terms = hashlib.sha256(("vavia pq order: " + WORK_ORDER).encode()).digest()
    deadline = int(time.time()) + 3600
    nonce = int(time.time())

    def create_args(pub, pop):
        return [scval.to_address(client.public_key),
                scval.to_address(worker.public_key),
                scval.to_address(arbiter.public_key),
                scval.to_int128(AMOUNT), scval.to_uint64(deadline),
                scval.to_uint64(REVIEW), scval.to_bytes(terms),
                scval.to_bytes(pub), scval.to_bytes(pop),
                scval.to_uint64(nonce)]

    def pop_sig(sign_sk, pub):
        msg = pq.pq_message(pq.CTX_POP, demo.CONTRACT_ID, client.public_key,
                            worker.public_key, arbiter.public_key, 0, AMOUNT,
                            deadline, REVIEW, terms, None, pub, nonce)
        return pq.pq_sign(sign_sk, pq.CTX_POP, msg)

    # Negative control 0: a junk key cannot be bound (no proof of
    # possession), so funds can never lock behind a lost key.
    junk_pk = bytes([42]) * 1952
    ev["junk_key_create_pq"] = expect_rejected(
        "junk-key create_pq", lambda: demo.invoke(
            client, "create_pq", create_args(junk_pk, pop_sig(sk, junk_pk))))

    tx, eid = demo.invoke(client, "create_pq", create_args(pk, pop_sig(sk, pk)))
    ev["escrow_id"] = eid
    ev["create_pq_tx"] = tx

    product = WORK_PRODUCT.encode()
    proof = hashlib.sha256(product).digest()
    demo.accept_escrow(worker, eid)
    tx, _ = demo.invoke(worker, "deliver",
                        [scval.to_uint64(eid), scval.to_bytes(proof)])
    ev["deliver_tx"] = tx
    ev["delivery_hash"] = proof.hex()
    view = demo.escrow_view(eid)
    assert view["delivery_hash"] == proof.hex(), view

    def action_sig(sign_sk, pub, ctx):
        msg = pq.pq_message(ctx, demo.CONTRACT_ID, client.public_key,
                            worker.public_key, arbiter.public_key, eid,
                            AMOUNT, deadline, REVIEW, terms, proof, pub)
        return pq.pq_sign(sign_sk, ctx, msg)

    # Negative control 1: plain release() cannot bypass ML-DSA.
    ev["plain_release_bypass"] = expect_rejected(
        "plain release", lambda: demo.invoke(
            client, "release", [scval.to_uint64(eid)]))
    # Negative control 2: plain dispute() cannot bypass ML-DSA either.
    ev["plain_dispute_bypass"] = expect_rejected(
        "plain dispute", lambda: demo.invoke(
            client, "dispute", [scval.to_uint64(eid)]))
    # Negative control 3: attacker's ML-DSA key is not the bound key.
    ev["wrong_key_release_pq"] = expect_rejected(
        "wrong-key release_pq", lambda: demo.invoke(
            client, "release_pq", [scval.to_uint64(eid),
                                   scval.to_bytes(attacker_pk),
                                   scval.to_bytes(action_sig(
                                       attacker_sk, attacker_pk, pq.CTX_RELEASE))]))
    # Negative control 4: right key, corrupted signature traps on-chain.
    sig = bytearray(action_sig(sk, pk, pq.CTX_RELEASE))
    bad = bytes(sig[:100]) + bytes([sig[100] ^ 1]) + bytes(sig[101:])
    ev["corrupted_signature_release_pq"] = expect_rejected(
        "corrupted-signature release_pq", lambda: demo.invoke(
            client, "release_pq", [scval.to_uint64(eid),
                                   scval.to_bytes(pk),
                                   scval.to_bytes(bad)]))
    # Negative control 5: auto-release after the review window still
    # cannot bypass ML-DSA on a PQ escrow.
    ready = view["delivered_at"] + REVIEW + 8
    wait = ready - int(time.time())
    if wait > 0:
        time.sleep(wait)
    ev["auto_release_bypass_after_review"] = expect_rejected(
        "auto_release on PQ escrow", lambda: demo.invoke(
            worker, "auto_release", [scval.to_uint64(eid)]))

    # Valid hybrid ML-DSA approval releases.
    tx, _ = demo.invoke(client, "release_pq", [
        scval.to_uint64(eid), scval.to_bytes(pk),
        scval.to_bytes(bytes(sig))])
    ev["release_pq_tx"] = tx
    view = demo.escrow_view(eid)
    ev["final_status"] = view["status"]
    assert view["status"] == "Released", view

    print(json.dumps(ev, indent=2))


if __name__ == "__main__":
    main()
