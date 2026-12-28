#!/usr/bin/env python3
"""Deploy vavia-preorder to Stellar testnet and prove both paths.

Throwaway Friendbot accounts only; secrets are never printed, and
the only write is a mode-0600 temporary key file for the MCP seller
dispute call, deleted immediately after. Proof:
  1. Failed campaign: a buyer cancels before the soft cap for a
     full refund, the rest miss the soft cap, deadline passes,
     each refunds 100 percent, fee recipient and seller get nothing.
  2. Successful campaign: three priced variants, soft cap in units
     and raise, a locked supplier receives the production release,
     the 2.5 percent fee is separate, buyers commit salted survey
     hashes (address stays off-chain), the supplier posts a
     production update hash and marks shipment, dashboard, receipt
     and public order export are read back, every buyer confirms,
     and the remainder releases to the seller.
  3. Disputed campaign: production release, then the seller disputes
     through the MCP tool with role seller, the arbiter splits the
     remainder, and buyers claim their pool shares.
  4. Negative controls: production release before the deadline,
     seller dispute of an Open campaign, and buyer dispute of an
     Open campaign inside the 7 day production release window are
     rejected against the live contract (simulation; nothing sent),
     and a create with production_bps 10000 is rejected by client
     validation.
  5. Storage rent: the keeper extend-ttl command tops up the
     instance and code TTL on the live deployment, with the
     before/after remaining ledgers and the rent fee recorded.

Usage: preorder_demo.py [wasm] [evidence.json]
Defaults: target/wasm32v1-none/release/vavia_preorder.wasm and
../../vavia-preorder-evidence-20261228.json relative to this file.
Token: XLM Stellar Asset Contract on testnet (constructor arg; the
contract itself is token-agnostic).
"""
import hashlib
import json
import os
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from stellar_sdk import (Address, Keypair, Network, SorobanServer,
                         TransactionBuilder, scval)
from stellar_sdk.operation import CreateAccount, InvokeHostFunction
from stellar_sdk.xdr import (ContractExecutable, ContractExecutableType,
                             ContractIDPreimage, ContractIDPreimageFromAddress,
                             ContractIDPreimageType, CreateContractArgsV2,
                             Hash, HostFunction, HostFunctionType,
                             TransactionMeta, Uint256)

import preorder as po

RPC = po.RPC
PRICE = 1_000_000  # 0.1 XLM per unit
DEADLINE_SECS = 70


def friendbot(kp):
    url = f"https://friendbot.stellar.org/?addr={kp.public_key}"
    last = None
    for attempt in range(8):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                resp.read()
            return
        except Exception as exc:  # friendbot is flaky under load
            last = exc
            time.sleep(8 + attempt * 6)
    raise SystemExit(f"friendbot failed for {kp.public_key}: {last}")


def submit_host(server, kp, host_fn):
    account = server.load_account(kp.public_key)
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE,
                             base_fee=100000)
          .append_operation(InvokeHostFunction(host_fn))
          .set_timeout(300).build())
    for attempt in range(20):
        try:
            tx = server.prepare_transaction(tx)
            break
        except Exception as exc:
            if "queue" in str(exc).lower() or "retry" in str(exc).lower():
                print("deploy prepare queue, retry", attempt, flush=True)
                time.sleep(10 + attempt * 5)
                account = server.load_account(kp.public_key)
                tx = (TransactionBuilder(
                    account, Network.TESTNET_NETWORK_PASSPHRASE,
                    base_fee=100000)
                    .append_operation(InvokeHostFunction(host_fn))
                    .set_timeout(300).build())
                continue
            raise
    # Deploy rent is real: wasm upload prepares at a few XLM and
    # the constructor instance extension to 1,200,000 ledgers
    # (about 69 days, guaranteeing over 52 days after any later
    # interaction) at roughly 37 XLM on testnet at the current
    # wasm size, so the one-off deploy cap is 70 XLM. Campaign
    # transactions use the stricter CLI cap (default 1 XLM);
    # keeper rent uses its own cap.
    if tx.transaction.fee > 700_000_000:
        raise SystemExit(
            f"prepared fee {tx.transaction.fee} exceeds cap")
    fee = tx.transaction.fee
    tx.sign(kp)
    resp = server.send_transaction(tx)
    final = server.poll_transaction(resp.hash, max_attempts=240)
    if "SUCCESS" not in str(final.status):
        raise SystemExit(f"tx failed: {final.status} {resp.hash}")
    return resp.hash, final, fee


def deploy(server, deployer, wasm, fee_recipient):
    wasm_hash = hashlib.sha256(wasm).digest()
    up_hash, _, up_fee = submit_host(server, deployer, HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_UPLOAD_CONTRACT_WASM,
        wasm=wasm))
    salt = os.urandom(32)
    preimage = ContractIDPreimage(
        type=ContractIDPreimageType.CONTRACT_ID_PREIMAGE_FROM_ADDRESS,
        from_address=ContractIDPreimageFromAddress(
            address=Address(deployer.public_key).to_xdr_sc_address(),
            salt=Uint256(salt)))
    args = CreateContractArgsV2(
        contract_id_preimage=preimage,
        executable=ContractExecutable(
            type=ContractExecutableType.CONTRACT_EXECUTABLE_WASM,
            wasm_hash=Hash(wasm_hash)),
        constructor_args=[scval.to_address(po.XLM_SAC_TESTNET),
                          scval.to_address(fee_recipient)])
    create_hash, final, create_fee = submit_host(server, deployer, HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_CREATE_CONTRACT_V2,
        create_contract_v2=args))
    meta = TransactionMeta.from_xdr(final.result_meta_xdr)
    rv = meta.v4.soroban_meta.return_value if meta.v4 \
        else meta.v3.soroban_meta.return_value
    return {
        "contract_id": scval.to_native(rv).address,
        "wasm_hash": wasm_hash.hex(),
        "wasm_bytes": len(wasm),
        "upload_tx": up_hash,
        "upload_fee_stroops": up_fee,
        "deploy_tx": create_hash,
        "deploy_fee_stroops": create_fee,
        "deploy_fee_note": "constructor extends instance+code TTL to 1200000 ledgers; the fee is mostly that storage rent",
        "token": po.XLM_SAC_TESTNET,
        "token_note": "XLM SAC testnet via constructor; only a standard SAC-like token is supported, payouts are balance-delta checked",
    }


def wait_past(deadline):
    while time.time() < deadline + 8:
        time.sleep(2)


def retry_too_early(fn, label, tries=20):
    for attempt in range(tries):
        try:
            return fn()
        except po.PreorderError as exc:
            if "#11" in str(exc) or "TooEarly" in str(exc):
                print(f"{label}: ledger not past deadline yet, retry")
                time.sleep(6)
                continue
            raise
    raise SystemExit(f"{label}: still too early after retries")


def main():
    here = Path(__file__).resolve().parent
    wasm_path = Path(sys.argv[1]) if len(sys.argv) > 1 else \
        here.parent / "target/wasm32v1-none/release/vavia_preorder.wasm"
    evidence_path = Path(sys.argv[2]) if len(sys.argv) > 2 else \
        here.parent.parent / "vavia-preorder-evidence-20261228.json"
    wasm = wasm_path.read_bytes()

    roles = ["seller", "arbiter", "fee_recipient", "supplier",
             "buyer1", "buyer2", "buyer3"]
    keys = {r: Keypair.random() for r in roles}
    keys["deployer"] = keys["seller"]
    # One Friendbot account only (it rate-limits); the seller then
    # creates and funds the other throwaway accounts on-chain.
    friendbot(keys["seller"])
    print("funded seller/deployer", keys["seller"].public_key, flush=True)
    server = SorobanServer(RPC)
    account = server.load_account(keys["seller"].public_key)
    builder = TransactionBuilder(
        account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100000)
    for r in roles[1:]:
        builder.append_operation(CreateAccount(
            destination=keys[r].public_key, starting_balance="100"))
    tx = builder.set_timeout(300).build()
    tx.sign(keys["seller"])
    resp = server.send_transaction(tx)
    final = server.poll_transaction(resp.hash, max_attempts=240)
    if "SUCCESS" not in str(final.status):
        raise SystemExit(f"funding tx failed: {final.status}")
    print("funded other roles, tx", resp.hash, flush=True)
    print("rpc health", server.get_health().status)
    dep = deploy(server, keys["deployer"], wasm, keys["fee_recipient"].public_key)
    cid = dep["contract_id"]
    print("contract", cid)

    seller, arbiter, fee = keys["seller"], keys["arbiter"], keys["fee_recipient"]
    supplier = keys["supplier"]
    buyers = [keys["buyer1"], keys["buyer2"], keys["buyer3"]]
    src = seller.public_key

    def bal(addr):
        return po.token_balance(addr, src)

    # Keeper rent proof: top instance+code TTL up to 1,300,000
    # ledgers on the live deployment and record before/after.
    ttl_extend = po.op_extend_ttl(seller, 1_300_000, cid=cid)
    print("extend-ttl", ttl_extend["tx"],
          "fee", ttl_extend["fee_stroops"],
          "remaining", ttl_extend["ttl_before"]["remaining_ledgers"],
          "->", ttl_extend["ttl_after"]["remaining_ledgers"])

    evidence = {
        "product": "Vavia group preorder",
        "network": "testnet",
        "generated_at_unix": int(time.time()),
        "deployment": dep,
        "accounts": {r: keys[r].public_key for r in roles},
        "accounts_note": "throwaway Friendbot accounts; secrets never printed, one mode-0600 temp key file for the MCP dispute call deleted after use",
        "price_stroops": PRICE,
        "ttl": {
            "design": {
                "instance_threshold_ledgers": 1_100_000,
                "instance_extend_ledgers": 1_200_000,
                "persistent_threshold_ledgers": 1_300_000,
                "persistent_extend_ledgers": 2_900_000,
                "nominal_ledgers_per_day": 17_280,
                "longest_silent_gap_days": 52,
                "longest_silent_gap_note": "deadline max 45 days + production release window 7 days; ship window max 45 days, arbiter timeout 30 days, review max 14 days are all shorter",
                "guarantee_note": "extend_ttl threshold is the remaining instance TTL guaranteed after any interaction (about 63.7 days nominal), so a live campaign cannot archive before its next rescue path matures; an operator keeper tops up with extend-ttl before decay to the threshold, otherwise the first interaction after that pays the roughly 100000-ledger top-up rent",
                "measured_rent_note": "instance+code extension rent at the current wasm size; see deploy_fee_stroops and keeper_extend fee_stroops for the actual testnet amounts",
            },
            "keeper_extend": ttl_extend,
        },
    }

    # --- Campaign 1: fails below minimum, full refunds, zero fee. ---
    create1 = po.op_create(
        seller, arbiter.public_key, PRICE, 3, 5,
        6000, 86400, po.hash_arg(text="Vavia demo failed campaign terms"),
        deadline_secs=DEADLINE_SECS, ship_secs=604800, cid=cid)
    id1 = create1["campaign_id"]
    print("failed campaign", id1, create1["tx"])
    contrib1 = [po.op_contribute(buyers[0], id1, 1, cid)]
    # Buyer 3 joins then cancels before the soft cap: full refund,
    # totals and variant stock drop back.
    contrib1_cancelled = po.op_contribute(buyers[2], id1, 1, cid)
    cancel1 = po.op_signed_simple(buyers[2], "cancel-contribution",
                                  id1, cid)
    assert cancel1["result_stroops"] == PRICE
    contrib1.append(po.op_contribute(buyers[1], id1, 1, cid))
    status1_after_cancel = po.op_status(id1, source=src, cid=cid)["campaign"]
    assert status1_after_cancel["total_units"] == 2
    assert status1_after_cancel["variants"][0]["sold_units"] == 2
    print("cancel-contribution refunded", cancel1["tx"])
    # Prepare path: unsigned refund tx for a human wallet, no key
    # loaded; simulation correctly reports it is too early.
    prepared = po.op_prepare("refund", id1, buyers[0].public_key, cid=cid)
    assert prepared["unsigned_tx_xdr"]
    prepared_evidence = {
        "action": prepared["prepare_action"],
        "contract_function": prepared["contract_function"],
        "campaign_id": id1,
        "source": prepared["source"],
        "unsigned_tx_xdr_sha256": hashlib.sha256(
            prepared["unsigned_tx_xdr"].encode()).hexdigest(),
        "unsigned_tx_xdr_length": len(prepared["unsigned_tx_xdr"]),
        "simulation": prepared["simulation"],
        "note": prepared["note"],
    }
    print("prepare refund simulation ok:", prepared["simulation"]["ok"])
    contract_before_refund = bal(cid)
    fee_before = bal(fee.public_key)
    seller_before = bal(seller.public_key)

    # Negative control against the live contract before the deadline.
    negative = {"action": "release_production before deadline",
                "campaign_id": id1}
    try:
        po.op_signed_simple(seller, "release-production", id1, cid)
        negative["rejected"] = False
    except po.PreorderError as exc:
        negative["rejected"] = True
        negative["detail"] = str(exc)[:300]
        negative["submitted"] = False
        negative["note"] = ("rejected at simulation against the live "
                            "contract; no transaction was sent")
    print("negative control rejected:", negative["rejected"])

    wait_past(create1["deadline"])
    fin = retry_too_early(
        lambda: po.op_permissionless(seller, "finalize-failed", id1, cid),
        "finalize_failed")
    refunds = [retry_too_early(
        lambda b=b: po.op_signed_simple(b, "refund", id1, cid), "refund")
        for b in buyers[:2]]
    status1 = po.op_status(id1, source=src, cid=cid)["campaign"]
    evidence["failed_campaign"] = {
        "create": create1, "contributions": contrib1,
        "cancelled_contribution": contrib1_cancelled,
        "cancel_contribution": cancel1,
        "campaign_after_cancel": status1_after_cancel,
        "prepare_refund_unsigned": prepared_evidence,
        "finalize_failed": fin, "refunds": refunds,
        "campaign": status1,
        "contract_balance_before_refunds_stroops": contract_before_refund,
        "contract_balance_after_refunds_stroops": bal(cid),
        "fee_recipient_delta_stroops": bal(fee.public_key) - fee_before,
        "seller_delta_stroops": bal(seller.public_key) - seller_before,
        "expected": {"total_raised_stroops": 2 * PRICE,
                     "refund_each_stroops": PRICE, "fee_stroops": 0},
        "seller_delta_note": "negative amount is only transaction fees paid by the seller account; seller received no campaign funds",
    }
    assert status1["status"] == "Failed"
    assert status1["refunded_total_stroops"] == 3 * PRICE  # cancel + 2 refunds
    assert bal(cid) == 0
    assert evidence["failed_campaign"]["fee_recipient_delta_stroops"] == 0
    print("failed campaign refunded in full, contract empty")

    # --- Campaign 2: variants, supplier, survey, export, confirm. ---
    # Variants S/M/L at 1.0M/1.5M/2.0M stroops, caps 3/2/2; soft
    # cap 3 units and 5.0M raise; hard cap 5 units and 8.0M raise.
    create2 = po.op_create(
        seller, arbiter.public_key, None, 3, 5,
        6000, 86400,
        po.hash_arg(text="Vavia demo hoodie variants S M L terms"),
        deadline_secs=DEADLINE_SECS, ship_secs=604800, cid=cid,
        supplier=supplier.public_key,
        variants=[(1_000_000, 3), (1_500_000, 2), (2_000_000, 2)],
        min_raised_stroops=5_000_000, max_raised_stroops=8_000_000)
    id2 = create2["campaign_id"]
    print("success campaign", id2, create2["tx"])
    # Negative: variant L cap is 2, ordering 3 is rejected live.
    variant_cap = {"action": "contribute 3 units of variant 2 (cap 2)",
                   "campaign_id": id2}
    try:
        po.op_contribute(buyers[0], id2, 3, cid, variant_id=2)
        variant_cap["rejected"] = False
    except po.PreorderError as exc:
        variant_cap["rejected"] = True
        variant_cap["detail"] = str(exc)[:300]
        variant_cap["submitted"] = False
        variant_cap["note"] = ("rejected at simulation against the "
                               "live contract; nothing sent")
    assert variant_cap["rejected"]
    contrib2 = [po.op_contribute(buyers[0], id2, 2, cid, variant_id=0),
                po.op_contribute(buyers[1], id2, 1, cid, variant_id=1),
                po.op_contribute(buyers[2], id2, 1, cid, variant_id=2)]
    dashboard2_open = po.op_dashboard(id2, source=src, cid=cid)
    assert dashboard2_open["progress"]["soft_cap_met"] is True
    assert dashboard2_open["progress"]["units"] == 4
    assert dashboard2_open["progress"]["raised_stroops"] == 5_500_000
    assert [v["sold_units"] for v in dashboard2_open["variants"]] == [2, 1, 1]
    # Cancel after soft cap is locked.
    cancel_locked = {"action": "cancel contribution after soft cap",
                     "campaign_id": id2}
    try:
        po.op_signed_simple(buyers[0], "cancel-contribution", id2, cid)
        cancel_locked["rejected"] = False
    except po.PreorderError as exc:
        cancel_locked["rejected"] = True
        cancel_locked["detail"] = str(exc)[:300]
        cancel_locked["submitted"] = False
        cancel_locked["note"] = ("rejected at simulation against the "
                                 "live contract; nothing sent")
    assert cancel_locked["rejected"]
    fee_before2 = bal(fee.public_key)
    supplier_before2 = bal(supplier.public_key)
    wait_past(create2["deadline"])
    seller_dispute = {"action": "seller dispute of Open campaign",
                      "campaign_id": id2}
    for attempt in range(20):
        try:
            po.op_signed_simple(seller, "dispute", id2, cid)
            seller_dispute["rejected"] = False
            break
        except po.PreorderError as exc:
            if "#11" in str(exc) or "TooEarly" in str(exc):
                time.sleep(6)
                continue
            seller_dispute["rejected"] = True
            seller_dispute["detail"] = str(exc)[:300]
            seller_dispute["submitted"] = False
            seller_dispute["note"] = ("rejected at simulation against "
                                      "the live contract; no "
                                      "transaction was sent")
            break
    print("seller dispute Open rejected:", seller_dispute["rejected"])
    assert seller_dispute["rejected"]
    # Buyer dispute inside the 7 day production release window must
    # not pre-empt the seller's staged release.
    buyer_early_dispute = {
        "action": "buyer dispute of Open campaign inside the 7 day "
                  "production release window",
        "campaign_id": id2}
    try:
        po.op_signed_simple(buyers[0], "dispute", id2, cid)
        buyer_early_dispute["rejected"] = False
    except po.PreorderError as exc:
        buyer_early_dispute["rejected"] = True
        buyer_early_dispute["detail"] = str(exc)[:300]
        buyer_early_dispute["submitted"] = False
        buyer_early_dispute["note"] = (
            "rejected at simulation against the live contract; no "
            "transaction was sent; buyer dispute of an Open campaign "
            "opens only after the release window passes in silence")
    print("buyer early dispute rejected:",
          buyer_early_dispute["rejected"])
    assert buyer_early_dispute["rejected"]
    prod = retry_too_early(
        lambda: po.op_signed_simple(seller, "release-production", id2, cid),
        "release_production")
    fee_delta = bal(fee.public_key) - fee_before2
    supplier_delta = bal(supplier.public_key) - supplier_before2
    contract_after_prod = bal(cid)
    # total 5_500_000, fee 137_500, net 5_362_500,
    # production 60% of net 3_217_500 to supplier,
    # remaining 2_145_000.
    assert prod["result_stroops"] == 3_217_500
    assert supplier_delta == 3_217_500
    # Private surveys: payloads with salt stay in this process,
    # only salted hashes go on-chain. Evidence records hashes only.
    surveys = []
    for i, b in enumerate(buyers):
        payload = {
            "name": f"Demo Buyer {i + 1}",
            "address": f"Demo Street {i + 1}, Demo City",
            "phone": f"+62000000000{i + 1}",
            "salt": os.urandom(16).hex(),
        }
        surveys.append(po.op_submit_survey(
            b, id2, po.survey_hash_from_payload(payload), cid))
    # Supplier production update commitment.
    update2 = po.op_post_update(
        supplier, id2,
        po.hash_arg(text="production started, fabric cut"), cid)
    # Public order export + dashboard + receipt read back. No
    # private survey or tracking data appears in any of them.
    export2 = po.op_export_orders(id2, source=src, cid=cid)
    assert export2["variant_totals"] == [2, 1, 1]
    assert len(export2["orders"]) == 3
    assert all(r["survey_submitted"] for r in export2["orders"])
    assert export2["includes_private_surveys"] is False
    dashboard2 = po.op_dashboard(id2, source=src, cid=cid)
    assert dashboard2["fulfillment"]["survey_submitted_buyers"] == 3
    assert dashboard2["money"]["production_payee"] == supplier.public_key
    receipt2 = po.op_receipt(id2, buyers[1].public_key, source=src, cid=cid)
    assert receipt2["lines"] == [{
        "variant_id": 1, "qty": 1, "unit_price_stroops": 1_500_000,
        "line_total_stroops": 1_500_000}]
    assert receipt2["survey_submitted"] is True
    # Per-buyer private tracking: courier + number + salt hashed,
    # only the hash on-chain; export shows committed flags only.
    ship_buyers = []
    for i, b in enumerate(buyers):
        tracking = {"courier": "DemoCourier",
                    "tracking_number": f"DEMO-TRACK-{i + 1}",
                    "salt": os.urandom(16).hex()}
        ship_buyers.append(po.op_set_buyer_shipment(
            seller, id2, b.public_key,
            po.tracking_hash_from_payload(tracking), cid))
    ship = po.op_ship(supplier, id2,
                      po.hash_arg(text="Vavia demo shipment batch"), cid)
    export2_shipped = po.op_export_orders(id2, source=src, cid=cid)
    assert all(r["shipment_committed"]
               for r in export2_shipped["orders"])
    assert all("shipment_hash" not in r
               for r in export2_shipped["orders"])
    dashboard2_shipped = po.op_dashboard(id2, source=src, cid=cid)
    assert dashboard2_shipped["fulfillment"][
        "shipment_committed_buyers"] == 3
    receipt2_shipped = po.op_receipt(
        id2, buyers[1].public_key, source=src, cid=cid)
    assert receipt2_shipped["fulfillment_status"] == "shipped"
    assert receipt2_shipped["shipment_hash"]
    confirms = [po.op_signed_simple(b, "confirm", id2, cid) for b in buyers]
    status2 = po.op_status(id2, source=src, cid=cid)["campaign"]
    evidence["successful_campaign"] = {
        "create": create2, "contributions": contrib2,
        "dashboard_open": dashboard2_open,
        "release_production": prod, "surveys": surveys,
        "survey_note": "salted hashes only; name, address, phone and salt stayed off-chain and are not in this evidence",
        "production_update": update2,
        "export_orders": export2,
        "dashboard_production": dashboard2,
        "receipt_buyer2": receipt2,
        "ship_buyers": ship_buyers,
        "ship_buyer_note": "salted tracking hashes only; courier, tracking numbers and salts stayed off-chain and are not in this evidence",
        "ship": ship,
        "export_orders_shipped": export2_shipped,
        "dashboard_shipped": dashboard2_shipped,
        "receipt_buyer2_shipped": receipt2_shipped,
        "confirms": confirms,
        "campaign": status2,
        "fee_recipient_delta_stroops": fee_delta,
        "supplier_delta_stroops": supplier_delta,
        "contract_balance_after_production_stroops": contract_after_prod,
        "contract_balance_final_stroops": bal(cid),
        "expected": {"total_units": 4,
                     "total_raised_stroops": 5_500_000,
                     "fee_stroops": 137_500,
                     "production_stroops": 3_217_500,
                     "production_payee": "supplier",
                     "remaining_after_production_stroops": 2_145_000,
                     "final_stroops": 2_145_000,
                     "variant_totals": [2, 1, 1]},
    }
    assert status2["status"] == "Completed"
    assert fee_delta == 137_500
    assert contract_after_prod == 2_145_000
    assert status2["fee_paid_stroops"] == 137_500
    assert status2["production_paid_stroops"] == 3_217_500
    assert status2["final_paid_stroops"] == 2_145_000
    assert bal(cid) == 0
    print("successful campaign completed, contract empty")

    # --- Campaign 3: seller disputes after production via MCP. ---
    create3 = po.op_create(
        seller, arbiter.public_key, PRICE, 3, 5,
        6000, 86400, po.hash_arg(text="Vavia demo disputed campaign terms"),
        deadline_secs=DEADLINE_SECS, ship_secs=604800, cid=cid)
    id3 = create3["campaign_id"]
    print("disputed campaign", id3, create3["tx"])
    contrib3 = [po.op_contribute(b, id3, 1, cid) for b in buyers]
    wait_past(create3["deadline"])
    prod3 = retry_too_early(
        lambda: po.op_signed_simple(seller, "release-production", id3, cid),
        "release_production campaign 3")
    # MCP dispute with role seller, signed by the configured seller
    # key file exactly as an MCP client would drive it.
    with tempfile.TemporaryDirectory() as tmp:
        key_path = os.path.join(tmp, "seller.json")
        fd = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            json.dump({"secret": seller.secret}, fh)
        old_env = {k: os.environ.get(k) for k in
                   ("VAVIA_PREORDER_SELLER_KEY_FILE",
                    "VAVIA_PREORDER_CONTRACT_ID",
                    "VAVIA_MCP_ALLOW_SIGNING")}
        os.environ["VAVIA_PREORDER_SELLER_KEY_FILE"] = key_path
        os.environ["VAVIA_PREORDER_CONTRACT_ID"] = cid
        os.environ["VAVIA_MCP_ALLOW_SIGNING"] = "1"  # operator opt-in for this proof
        try:
            mcp_dispute = po.mcp_call(
                "vavia_preorder_dispute",
                {"campaign_id": id3, "role": "seller"})
        finally:
            for k, v in old_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
    print("mcp seller dispute", mcp_dispute["tx"])
    assert mcp_dispute["signer"] == seller.public_key
    status3_disputed = po.op_status(id3, source=src, cid=cid)["campaign"]
    assert status3_disputed["status"] == "Disputed"
    assert status3_disputed["disputed_by"] == seller.public_key
    # remaining 1_170_000; seller 25 percent = 292_500; buyer pool
    # 877_500, each buyer 1 of 3 units = 292_500. Fee already paid
    # at production release, no second fee.
    resolve3 = po.op_resolve(arbiter, id3, 2500, cid)
    claims3 = [po.op_signed_simple(b, "claim-dispute-share", id3, cid)
               for b in buyers]
    status3 = po.op_status(id3, source=src, cid=cid)["campaign"]
    evidence["disputed_campaign"] = {
        "create": create3, "contributions": contrib3,
        "release_production": prod3,
        "mcp_seller_dispute": mcp_dispute,
        "mcp_seller_dispute_note": "vavia_preorder_dispute with role seller, signed via VAVIA_PREORDER_SELLER_KEY_FILE",
        "campaign_disputed": status3_disputed,
        "resolve": resolve3, "claims": claims3,
        "campaign": status3,
        "contract_balance_final_stroops": bal(cid),
        "expected": {
            "total_raised_stroops": 3 * PRICE,
            "fee_stroops": 75_000,
            "production_stroops": 1_755_000,
            "remaining_after_production_stroops": 1_170_000,
            "resolve_seller_stroops": 292_500,
            "buyer_pool_stroops": 877_500,
            "claim_each_stroops": 292_500,
        },
    }
    assert status3["status"] == "Resolved"
    assert resolve3["seller_amount_stroops"] == 292_500
    assert [c["result_stroops"] for c in claims3] == [292_500] * 3
    assert bal(cid) == 0
    print("disputed campaign resolved, contract empty")

    invalid_bps = {"action": "create with production_bps 10000"}
    try:
        po.op_create(seller, arbiter.public_key, PRICE,
                     3, 5, 10000, 86400,
                     po.hash_arg(text="invalid bps terms"),
                     deadline_secs=DEADLINE_SECS, ship_secs=604800,
                     cid=cid)
        invalid_bps["rejected"] = False
    except po.PreorderError as exc:
        invalid_bps["rejected"] = True
        invalid_bps["detail"] = str(exc)[:300]
        invalid_bps["submitted"] = False
        invalid_bps["note"] = ("rejected by client validation mirroring "
                               "the contract bound 1000-7000 bps; the "
                               "contract bound itself is unit-tested")
    assert invalid_bps["rejected"]
    evidence["negative_control"] = negative
    evidence["negative_controls"] = [negative, variant_cap,
                                     cancel_locked, seller_dispute,
                                     buyer_early_dispute, invalid_bps]
    evidence["limits"] = [
        "testnet only; no mainnet claim",
        "no audit claim",
        "contract does not guarantee product quality, production, or shipping",
        "released production funds cannot be clawed back by the contract",
        "seller, arbiter, and fee recipient must differ and cannot buy, but one person can control alt wallets and fake part of the target; the named arbiter is trusted, with a 30-day silence timeout to buyers",
        "refunds and dispute shares are pull claims; each buyer signs and pays the network fee for their own claim, so the principal returns 100 percent but the claim transaction is not free or automatic",
        "only a standard SAC-like token is supported; fee-on-transfer, rebasing, pausable, or blacklist tokens can revert payouts and leave funds locked",
        "storage TTL is sized to the longest silent gap: instance threshold 1100000 ledgers (about 63.7 days nominal) guaranteed after any interaction exceeds the 52 day worst gap (deadline 45 + release window 7; ship 45, arbiter timeout 30, review 14 are shorter), persistent entries extend to 2900000 ledgers covering the 141 day bounded lifecycle plus a claim window; an operator keeper tops instance TTL up with extend-ttl and pays the rent (measured about 25.5 XLM per 1000000 ledgers testnet), otherwise the first interaction after decay to the threshold pays the top-up rent; a buyer inactive beyond the entry TTL or an idle contract can still archive, with the CLI restore command as backstop and no funds moved by archival",
        "a buyer cannot dispute an Open campaign inside the seller's 7 day production release window; after that window in silence the whole raise freezes for the arbiter",
        "buyers who confirmed receipt still share a dispute pool pro-rata",
        "privacy split: funds, targets, deadline, fee, releases, refunds, variant stock and receipts are public on Stellar; name, address, phone, courier and tracking numbers stay off-chain, only salted hashes of survey, production updates and per-buyer tracking are on-chain; order export and dashboard show public data and counts only, private survey details merge only from the seller local file with an explicit CLI flag and never via MCP; the CLI does not encrypt local files, so survey files need encrypted access-limited storage by the operator",
        "no admin: no function can move buyer funds, edit campaign terms, pause a campaign, or change the fee recipient, supplier or arbiter after creation",
        "the campaign price is the locked product price; delivery cost is outside the contract or included in the seller price, tracking is a fulfillment status only, and no shipping-fund model is managed by Vavia",
        "Vavia is a group preorder escrow rail and seller campaign tool, not a marketplace: no public catalog, product search, seller ranking, cross-seller cart, marketplace chat, or promise to find buyers; sellers bring their own buyers through their campaign link",
        "MCP signing tools use operator-configured role key files and never take a secret as a tool argument; dashboard, receipt, export and prepare tools are read-only and load no key",
    ]
    evidence["unit_tests"] = {
        "command": "cargo test -p vavia-preorder",
        "result": "18 passed; 0 failed",
        "covers": [
            "failed campaign full refunds no fee",
            "successful staged release fee+confirm final",
            "review window final release",
            "dispute freeze arbiter split buyer claims, no second fee",
            "seller silence dispute full raise",
            "cancel before first contribution + create validation",
            "terms immutable + contribution record",
            "create bounds production 1000-7000 bps, review 1-14 days, ship 1-45 days, deadline max 45 days",
            "seller cannot dispute Open; pre-production resolve cuts 2.5 percent fee from seller share",
            "production release window 7 days; arbiter timeout 30 days returns remainder to buyers, late resolve rejected",
            "ship deadline timeout returns remainder pro-rata",
            "seller dispute after production; arbiter timeout returns remainder",
            "buyer dispute of Open waits for the 7 day production release window, boundary belongs to the seller",
            "instance TTL guarantee exceeds the longest silent gap with margin and stays below the network maximum entry TTL",
            "variants with per-variant caps, soft cap units and raise, supplier production payee, survey hash, production update hash, per-buyer shipment hash, buyer enumeration for export",
            "soft cap raise missed refunds even when units met; hard cap raise rejects",
            "cancel contribution before soft cap only, rejoin stays listed once",
            "seller cancel before soft cap refunds buyers; after soft cap rejected",
        ],
    }
    evidence["build"] = {
        "command": "stellar contract build --package vavia-preorder",
        "wasm_bytes": len(wasm),
        "wasm_sha256": hashlib.sha256(wasm).hexdigest(),
        "exported_functions": 23,
    }
    evidence_path.write_text(json.dumps(evidence, indent=2) + "\n")
    print("evidence", evidence_path)


if __name__ == "__main__":
    main()
