#!/usr/bin/env python3
"""Vavia agent-to-agent demo on Stellar testnet.

Two separate agent processes with separate throwaway testnet wallets:
  client agent  orders work, funds a milestone escrow, verifies the
                delivered file hash against the on-chain delivery hash,
                then releases. A tampered file is rejected first
                (negative control).
  worker agent  produces the work product, records its SHA-256 hash
                on-chain via the contract's deliver(), and hands the
                file to the client agent.
A second escrow shows auto-release when the client agent stays silent
after delivery and the review window passes.

The escrow contract crate is orbit-escrow (unchanged technical name);
Vavia is the product name. Testnet only, no real funds. Prints JSON evidence; secrets stay
in .demo/agent-demo/ (gitignored) and are never printed.
"""
import hashlib, json, os, subprocess, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demo_server as demo
from stellar_sdk import Keypair, scval

ROOT = Path(__file__).resolve().parent.parent
EXCHANGE = ROOT / ".demo" / "agent-demo"
AMOUNT_RELEASE = 5_000_000   # 0.5 XLM
AMOUNT_AUTO = 1_000_000      # 0.1 XLM

WORK_ORDER = (
    "Write a one-paragraph market note: why milestone escrow matters "
    "for agent-to-agent work on Stellar."
)
WORK_PRODUCT = (
    "Market note, 25 Dec 2026. Agents can already do paid work, but two "
    "agents that do not know each other have no safe way to transact: "
    "whoever moves first carries all the risk. Milestone escrow removes "
    "that asymmetry. Funds lock against a terms hash, the worker records "
    "a SHA-256 hash of the delivered file on-chain, and payment releases "
    "only when the delivered file matches that hash. If the client "
    "vanishes after delivery, auto-release pays the worker after the "
    "review window, so silence cannot be used to steal work.\n"
)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_agent(name: str) -> Keypair:
    EXCHANGE.mkdir(parents=True, exist_ok=True, mode=0o700)
    EXCHANGE.chmod(0o700)
    path = EXCHANGE / f"{name}.json"
    if path.exists():
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            if st.st_uid != os.getuid():
                raise SystemExit("secret file not owned by you")
            os.fchmod(fd, 0o600)
            return Keypair.from_secret(json.loads(os.read(fd, 1_000_000))["secret"])
        finally:
            os.close(fd)
    kp = Keypair.random()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps({"secret": kp.secret}))
    demo.fund(kp.public_key)
    return kp


def worker_process(escrow_id: int, tag: str) -> dict:
    """Run the worker agent as a separate OS process."""
    out = EXCHANGE / f"worker-{tag}.json"
    subprocess.run(
        [sys.executable, __file__, "--worker", str(escrow_id), tag],
        check=True, capture_output=True, text=True, timeout=300)
    return json.loads(out.read_text())


def run_worker(escrow_id: int, tag: str):
    worker = load_agent("worker-agent")
    product = WORK_PRODUCT.encode()
    (EXCHANGE / f"delivered-{tag}.txt").write_bytes(product)
    proof = hashlib.sha256(product).digest()
    demo.accept_escrow(worker, escrow_id)
    tx, _ = demo.invoke(worker, "deliver",
                        [scval.to_uint64(escrow_id), scval.to_bytes(proof)])
    (EXCHANGE / f"worker-{tag}.json").write_text(json.dumps({
        "worker": worker.public_key, "deliver_tx": tx,
        "delivery_hash": proof.hex(), "file": f"delivered-{tag}.txt"}))


def create_escrow(client, worker_pub, arbiter_pub, amount, review_secs, terms_text):
    deadline = int(time.time()) + 3600
    terms = hashlib.sha256(terms_text.encode()).digest()
    tx, escrow_id = demo.invoke(client, "create", [
        scval.to_address(client.public_key), scval.to_address(worker_pub),
        scval.to_address(arbiter_pub),
        scval.to_int128(amount), scval.to_uint64(deadline),
        scval.to_uint64(review_secs), scval.to_bytes(terms)])
    return tx, escrow_id


def main():
    client = load_agent("client-agent")
    worker = load_agent("worker-agent")
    arbiter = load_agent("arbiter-agent")
    demo.ensure_funded(client)
    demo.ensure_funded(worker)
    demo.ensure_funded(arbiter)
    ev = {"product": "Vavia", "contract": "orbit-escrow",
          "contract_id": demo.CONTRACT_ID, "network": "testnet",
          "client_agent": client.public_key,
          "worker_agent": worker.public_key,
          "arbiter_agent": arbiter.public_key,
          "work_order": WORK_ORDER}

    # --- Flow A: order, deliver, verify hash, release. ---
    tx, eid = create_escrow(client, worker.public_key, arbiter.public_key, AMOUNT_RELEASE, 600,
                            "vavia agent order A: " + WORK_ORDER)
    ev["release_escrow_id"] = eid
    ev["release_create_tx"] = tx
    w = worker_process(eid, "a")
    ev["release_deliver_tx"] = w["deliver_tx"]
    ev["delivery_hash_onchain_expected"] = w["delivery_hash"]

    view = demo.escrow_view(eid)
    ev["delivery_hash_onchain"] = view["delivery_hash"]
    assert view["delivery_hash"] == w["delivery_hash"], view

    delivered = (EXCHANGE / w["file"]).read_bytes()
    # Negative control: a tampered file must fail verification.
    tampered = delivered.replace(b"silence", b"silence!")
    ev["negative_control_tampered_hash"] = sha256_hex(tampered)
    ev["negative_control_rejected"] = (
        sha256_hex(tampered) != view["delivery_hash"])
    assert ev["negative_control_rejected"]

    ev["delivered_file_hash"] = sha256_hex(delivered)
    assert ev["delivered_file_hash"] == view["delivery_hash"]
    ev["hash_verified_by_client_agent"] = True

    tx, _ = demo.invoke(client, "release", [scval.to_uint64(eid)])
    ev["release_tx"] = tx
    view = demo.escrow_view(eid)
    ev["release_final_status"] = view["status"]
    assert view["status"] == "Released", view

    # --- Flow B: client silent after delivery, auto-release. ---
    tx, eid = create_escrow(client, worker.public_key, arbiter.public_key, AMOUNT_AUTO, 20,
                            "vavia agent order B: " + WORK_ORDER)
    ev["auto_escrow_id"] = eid
    ev["auto_create_tx"] = tx
    w = worker_process(eid, "b")
    ev["auto_deliver_tx"] = w["deliver_tx"]
    view = demo.escrow_view(eid)
    ev["auto_delivered_at"] = view["delivered_at"]
    ev["auto_review_secs"] = view["review_secs"]
    try:
        demo.invoke(worker, "auto_release", [scval.to_uint64(eid)])
        raise SystemExit("auto_release before review window succeeded")
    except Exception as exc:
        ev["auto_release_before_review"] = f"rejected ({type(exc).__name__})"
    ready = view["delivered_at"] + view["review_secs"] + 8
    wait = ready - int(time.time())
    if wait > 0:
        time.sleep(wait)
    # Client agent stays silent; worker triggers the permissionless exit.
    tx, _ = demo.invoke(worker, "auto_release", [scval.to_uint64(eid)])
    ev["auto_release_tx"] = tx
    view = demo.escrow_view(eid)
    ev["auto_final_status"] = view["status"]
    assert view["status"] == "Released", view

    print(json.dumps(ev, indent=2))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--worker":
        run_worker(int(sys.argv[2]), sys.argv[3])
    else:
        main()
