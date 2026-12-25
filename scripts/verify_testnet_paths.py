#!/usr/bin/env python3
"""Verify Vavia waited-out refund + auto-release on Stellar testnet.

Uses the throwaway demo accounts in .demo/ plus a fresh third-party
account, so refund/auto-release are proven permissionless (neither
client nor worker signs them). Negative controls first: refund before
the deadline and auto-release before the review window must fail.
Testnet only, 0.1 XLM per escrow. Prints JSON evidence.
"""
import hashlib, json, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demo_server as demo
from stellar_sdk import Keypair, scval

AMOUNT = 1_000_000  # 0.1 XLM in stroops
evidence = {"product": "Vavia", "contract_id": demo.CONTRACT_ID, "network": "testnet"}


def expect_fail(label, signer, fn, args):
    try:
        tx, _ = demo.invoke(signer, fn, args)
    except Exception as exc:
        evidence[label] = f"rejected as expected ({type(exc).__name__})"
        return
    raise SystemExit(f"{label}: unexpectedly succeeded tx={tx}")


def main():
    third = Keypair.random()
    demo.fund(third.public_key)
    evidence["third_party_caller"] = third.public_key
    evidence["client"] = demo.CLIENT.public_key
    evidence["worker"] = demo.WORKER.public_key

    # --- Refund path: short deadline, no delivery, wait it out. ---
    deadline = int(time.time()) + 30
    terms = hashlib.sha256(b"vavia refund verification").digest()
    tx, escrow_id = demo.invoke(demo.CLIENT, "create", [
        scval.to_address(demo.CLIENT.public_key),
        scval.to_address(demo.WORKER.public_key),
        scval.to_address(demo.ARBITER.public_key),
        scval.to_int128(AMOUNT), scval.to_uint64(deadline),
        scval.to_uint64(60), scval.to_bytes(terms)])
    evidence["refund_escrow_id"] = escrow_id
    evidence["refund_create_tx"] = tx
    evidence["refund_deadline_unix"] = deadline
    expect_fail("refund_before_deadline", third, "refund",
                [scval.to_uint64(escrow_id)])
    wait = deadline + 8 - int(time.time())
    if wait > 0:
        time.sleep(wait)
    tx, _ = demo.invoke(third, "refund", [scval.to_uint64(escrow_id)])
    evidence["refund_tx"] = tx
    view = demo.escrow_view(escrow_id)
    evidence["refund_final_status"] = view["status"]
    assert view["status"] == "Refunded", view

    # --- Auto-release path: deliver, short review window, wait it out. ---
    deadline = int(time.time()) + 3600
    terms = hashlib.sha256(b"vavia auto-release verification").digest()
    tx, escrow_id = demo.invoke(demo.CLIENT, "create", [
        scval.to_address(demo.CLIENT.public_key),
        scval.to_address(demo.WORKER.public_key),
        scval.to_address(demo.ARBITER.public_key),
        scval.to_int128(AMOUNT), scval.to_uint64(deadline),
        scval.to_uint64(20), scval.to_bytes(terms)])
    evidence["auto_escrow_id"] = escrow_id
    evidence["auto_create_tx"] = tx
    proof = hashlib.sha256(b"vavia delivery proof").digest()
    tx, _ = demo.invoke(demo.WORKER, "deliver",
                        [scval.to_uint64(escrow_id), scval.to_bytes(proof)])
    evidence["auto_deliver_tx"] = tx
    view = demo.escrow_view(escrow_id)
    evidence["auto_delivered_at"] = view["delivered_at"]
    evidence["auto_review_secs"] = view["review_secs"]
    expect_fail("auto_release_before_review", third, "auto_release",
                [scval.to_uint64(escrow_id)])
    ready = view["delivered_at"] + view["review_secs"] + 8
    wait = ready - int(time.time())
    if wait > 0:
        time.sleep(wait)
    tx, _ = demo.invoke(third, "auto_release", [scval.to_uint64(escrow_id)])
    evidence["auto_release_tx"] = tx
    view = demo.escrow_view(escrow_id)
    evidence["auto_final_status"] = view["status"]
    assert view["status"] == "Released", view

    print(json.dumps(evidence, indent=2))


if __name__ == "__main__":
    main()
