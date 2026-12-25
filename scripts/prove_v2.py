#!/usr/bin/env python3
"""Prove every Vavia v2 path on Stellar testnet in one run.

Classic release, auto-release, refund, dispute freeze + arbiter
refund, PQ release (hybrid ML-DSA-65), PQ dispute + arbiter split,
and the PQ silence escalation that pays the worker when the client
and then the arbiter stay silent. Negative controls: junk PQ key,
plain release/dispute/auto-release bypasses on a PQ escrow, wrong
ML-DSA key, corrupted signature, early refund/auto-release/escalate/
timeout claims, and auto-release on a disputed escrow.
Testnet only, 0.1 XLM per escrow, throwaway agent keys.
Requires: pip install stellar-sdk dilithium-py
Prints JSON evidence; secrets are never printed.
"""
import hashlib, json, sys, time, urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demo_server as demo
import vavia_pq as pq
from agent_demo import load_agent, EXCHANGE
from dilithium_py.ml_dsa import ML_DSA_65
from stellar_sdk import scval

AMOUNT = 1_000_000  # 0.1 XLM
REVIEW = 90
ev = {"product": "Vavia", "contract": "orbit-escrow",
      "contract_id": demo.CONTRACT_ID, "network": "testnet",
      "scheme": "ML-DSA-65 (FIPS 204) via CAP-87 verify_sig_ml_dsa_65"}
txs = []


def invoke(signer, fn, args):
    tx, val = demo.invoke(signer, fn, args)
    txs.append(tx)
    return tx, val


def rejected(label, signer, fn, args):
    try:
        demo.invoke(signer, fn, args)
    except Exception as exc:
        ev[label] = f"rejected ({type(exc).__name__})"
        return
    raise SystemExit(f"{label} unexpectedly succeeded")


def wait_until(ts):
    delay = ts + 8 - int(time.time())
    if delay > 0:
        time.sleep(delay)


def main():
    client = load_agent("client-agent")
    worker = load_agent("worker-agent")
    arbiter = load_agent("arbiter-agent")
    for kp in (client, worker, arbiter):
        demo.ensure_funded(kp)
    ev.update({"client_agent": client.public_key, "worker_agent": worker.public_key,
               "arbiter_agent": arbiter.public_key})
    pk, sk = pq.load_pq_key(EXCHANGE, "client-ml-dsa-65")
    ev["pq_public_key_sha256"] = hashlib.sha256(pk).hexdigest()
    now = int(time.time())
    terms = hashlib.sha256(b"vavia v2 proof terms").digest()
    good = hashlib.sha256(b"vavia v2 delivered work").digest()
    junk = hashlib.sha256(b"junk delivery").digest()

    def create(review, deadline):
        tx, eid = invoke(client, "create", [
            scval.to_address(client.public_key), scval.to_address(worker.public_key),
            scval.to_address(arbiter.public_key), scval.to_int128(AMOUNT),
            scval.to_uint64(deadline), scval.to_uint64(review), scval.to_bytes(terms)])
        return tx, eid

    def create_pq(review, deadline, nonce, pub=None, sign_sk=None):
        pub = pub or pk
        msg = pq.pq_message(pq.CTX_POP, demo.CONTRACT_ID, client.public_key,
                            worker.public_key, arbiter.public_key, 0, AMOUNT,
                            deadline, review, terms, None, pub, nonce)
        pop = pq.pq_sign(sign_sk or sk, pq.CTX_POP, msg)
        return invoke(client, "create_pq", [
            scval.to_address(client.public_key), scval.to_address(worker.public_key),
            scval.to_address(arbiter.public_key), scval.to_int128(AMOUNT),
            scval.to_uint64(deadline), scval.to_uint64(review), scval.to_bytes(terms),
            scval.to_bytes(pub), scval.to_bytes(pop), scval.to_uint64(nonce)])

    def deliver(eid, proof):
        accept_tx, _ = demo.accept_escrow(worker, eid)
        txs.append(accept_tx)
        tx, _ = invoke(worker, "deliver", [scval.to_uint64(eid), scval.to_bytes(proof)])
        return tx

    def action_sig(ctx, eid, deadline, review, proof, sign_sk=None, pub=None):
        pub = pub or pk
        msg = pq.pq_message(ctx, demo.CONTRACT_ID, client.public_key,
                            worker.public_key, arbiter.public_key, eid, AMOUNT,
                            deadline, review, terms, proof, pub)
        return pq.pq_sign(sign_sk or sk, ctx, msg)

    long_deadline = now + 3600
    # Junk key cannot be bound: no proof of possession.
    try:
        create_pq(REVIEW, long_deadline, now, pub=bytes([42]) * 1952)
        raise SystemExit("junk-key create_pq unexpectedly succeeded")
    except Exception as exc:
        ev["junk_key_create_pq"] = f"rejected ({type(exc).__name__})"

    # Sybil-arbiter chain closed: deliver before accept, accept with
    # wrong arbiter, and sybil resolve before accept all revert.
    sybil_id_tx, sybil_id = create(600, now + 3600)
    ev["sybil_escrow_id"] = sybil_id
    rejected("deliver_before_accept", worker, "deliver",
             [scval.to_uint64(sybil_id), scval.to_bytes(good)])
    rejected("accept_wrong_arbiter", worker, "accept",
             [scval.to_uint64(sybil_id), scval.to_bytes(terms),
              scval.to_address(client.public_key), scval.to_uint64(600),
              scval.to_int128(AMOUNT)])
    rejected("sybil_resolve_before_accept", arbiter, "resolve_dispute",
             [scval.to_uint64(sybil_id), scval.to_uint32(0)])
    ev["sybil_accept_tx"], _ = invoke(worker, "accept", [
        scval.to_uint64(sybil_id), scval.to_bytes(terms),
        scval.to_address(arbiter.public_key), scval.to_uint64(600),
        scval.to_int128(AMOUNT)])
    tx, _ = invoke(worker, "deliver", [scval.to_uint64(sybil_id), scval.to_bytes(good)])
    ev["sybil_deliver_tx"] = tx
    ev["sybil_release_tx"], _ = invoke(client, "release", [scval.to_uint64(sybil_id)])
    ev["sybil_final_status"] = "Released"

    refund_deadline = now + 240
    ev["refund_create_tx"], refund_id = create(600, refund_deadline)
    ev["refund_escrow_id"] = refund_id
    ev["auto_create_tx"], auto_id = create(REVIEW, long_deadline)
    ev["dispute_create_tx"], dispute_id = create(REVIEW, long_deadline)
    ev["pq_create_tx"], pq_id = create_pq(REVIEW, long_deadline, now + 1)
    ev["pq_silence_create_tx"], silence_id = create_pq(REVIEW, long_deadline, now + 2)
    ev["release_create_tx"], release_id = create(600, long_deadline)
    ev["pq_dispute_create_tx"], pq_dispute_id = create_pq(600, long_deadline, now + 3)
    ev.update({"auto_escrow_id": auto_id, "dispute_escrow_id": dispute_id,
               "pq_escrow_id": pq_id, "pq_silence_escrow_id": silence_id,
               "release_escrow_id": release_id, "pq_dispute_escrow_id": pq_dispute_id})

    ev["auto_deliver_tx"] = deliver(auto_id, good)
    ev["dispute_deliver_tx"] = deliver(dispute_id, junk)
    ev["pq_deliver_tx"] = deliver(pq_id, good)
    ev["pq_silence_deliver_tx"] = deliver(silence_id, good)
    ev["release_deliver_tx"] = deliver(release_id, good)
    ev["pq_dispute_deliver_tx"] = deliver(pq_dispute_id, junk)
    delivered_at = demo.escrow_view(silence_id)["delivered_at"]

    # Immediate negative controls.
    rejected("refund_before_deadline", arbiter, "refund", [scval.to_uint64(refund_id)])
    rejected("auto_release_before_review", arbiter, "auto_release", [scval.to_uint64(auto_id)])
    rejected("escalate_silence_too_early", worker, "escalate_silence", [scval.to_uint64(silence_id)])
    rejected("plain_release_bypass_pq", client, "release", [scval.to_uint64(pq_id)])
    rejected("plain_dispute_bypass_pq", client, "dispute", [scval.to_uint64(pq_id)])
    atk_pk, atk_sk = ML_DSA_65.keygen()
    rejected("wrong_key_release_pq", client, "release_pq",
             [scval.to_uint64(pq_id), scval.to_bytes(atk_pk),
              scval.to_bytes(action_sig(pq.CTX_RELEASE, pq_id, long_deadline, REVIEW,
                                        good, atk_sk, atk_pk))])
    sig = bytearray(action_sig(pq.CTX_RELEASE, pq_id, long_deadline, REVIEW, good))
    bad = bytes(sig[:100]) + bytes([sig[100] ^ 1]) + bytes(sig[101:])
    rejected("corrupted_signature_release_pq", client, "release_pq",
             [scval.to_uint64(pq_id), scval.to_bytes(pk), scval.to_bytes(bad)])

    # Classic release, classic dispute, PQ dispute + arbiter split.
    ev["release_tx"], _ = invoke(client, "release", [scval.to_uint64(release_id)])
    ev["dispute_tx"], _ = invoke(client, "dispute", [scval.to_uint64(dispute_id)])
    dsig = action_sig(pq.CTX_DISPUTE, pq_dispute_id, long_deadline, 600, junk)
    ev["pq_dispute_tx"], _ = invoke(client, "dispute_pq",
                                    [scval.to_uint64(pq_dispute_id),
                                     scval.to_bytes(pk), scval.to_bytes(dsig)])
    ev["pq_dispute_resolve_split_tx"], _ = invoke(
        arbiter, "resolve_dispute", [scval.to_uint64(pq_dispute_id), scval.to_uint32(2500)])
    assert demo.escrow_view(pq_dispute_id)["status"] == "Split"
    ev["pq_dispute_final_status"] = "Split (worker 25%, client 75%)"

    # After the review window: classic auto-release pays, PQ and
    # disputed escrows still cannot be auto-released.
    wait_until(delivered_at + REVIEW)
    ev["auto_release_tx"], _ = invoke(arbiter, "auto_release", [scval.to_uint64(auto_id)])
    rejected("auto_release_bypass_pq_after_review", worker, "auto_release",
             [scval.to_uint64(pq_id)])
    rejected("auto_release_on_disputed", worker, "auto_release",
             [scval.to_uint64(dispute_id)])
    ev["dispute_resolve_refund_tx"], _ = invoke(
        arbiter, "resolve_dispute", [scval.to_uint64(dispute_id), scval.to_uint32(0)])
    ev["pq_release_tx"], _ = invoke(client, "release_pq",
                                    [scval.to_uint64(pq_id), scval.to_bytes(pk),
                                     scval.to_bytes(bytes(sig))])

    # Refund after the deadline, called by the arbiter (permissionless).
    wait_until(refund_deadline)
    ev["refund_tx"], _ = invoke(arbiter, "refund", [scval.to_uint64(refund_id)])

    # PQ silence: review + grace pass, escalate, arbiter silent for
    # one more review window, timeout pays the worker in full.
    wait_until(delivered_at + 2 * REVIEW)
    ev["pq_silence_escalate_tx"], _ = invoke(worker, "escalate_silence",
                                             [scval.to_uint64(silence_id)])
    rejected("claim_dispute_timeout_too_early", arbiter, "claim_dispute_timeout",
             [scval.to_uint64(silence_id)])
    escalated_at = int(time.time())
    wait_until(escalated_at + REVIEW)
    ev["pq_silence_timeout_claim_tx"], _ = invoke(
        arbiter, "claim_dispute_timeout", [scval.to_uint64(silence_id)])

    for label, eid, want in [("release", release_id, "Released"),
                             ("auto", auto_id, "Released"),
                             ("dispute", dispute_id, "Refunded"),
                             ("pq", pq_id, "Released"),
                             ("pq_silence", silence_id, "Released"),
                             ("refund", refund_id, "Refunded")]:
        status = demo.escrow_view(eid)["status"]
        assert status == want, (label, status)
        ev[f"{label}_final_status"] = status

    # Verify every successful transaction on Horizon testnet.
    ledgers = {}
    for tx in txs:
        url = f"https://horizon-testnet.stellar.org/transactions/{tx}"
        with urllib.request.urlopen(url, timeout=30) as resp:
            data = json.loads(resp.read())
        assert data["successful"], tx
        ledgers[tx] = data["ledger"]
    ev["horizon_verified"] = {"all_successful": True, "tx_count": len(txs),
                              "ledgers": ledgers}
    print(json.dumps(ev, indent=2))


if __name__ == "__main__":
    main()
