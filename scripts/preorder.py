#!/usr/bin/env python3
"""Vavia group preorder: JSON CLI and MCP stdio server (Stellar testnet).

Commands: status, contribution, token, dashboard, receipt, export-orders,
create, contribute, contribute-cart, ship-buyer,
cancel-contribution, survey, update, refund, release-production, ship,
confirm, release-final, dispute, resolve, claim-dispute-share, cancel,
finalize-failed, dispute-timeout, ship-timeout, prepare, extend-ttl,
restore, mcp. Run with -h for flags; every command prints one JSON object.

Keys come from --key-file or --secret-env NAME, never as a plain argument
and never printed. MCP signing is off unless the operator enables it with
a campaign allowlist and caps; read tools load no key. Private survey and
tracking data stays off-chain, only salted hashes are committed.
VAVIA_PREORDER_CONTRACT_ID is required. Testnet passphrase is pinned.
"""
import argparse
import hashlib
import json
import os
import sys
import time
from decimal import Decimal, InvalidOperation
from urllib.parse import urlparse

from stellar_sdk import (Address, Keypair, Network, SorobanServer,
                         TransactionBuilder, scval)
from stellar_sdk.operation import (ExtendFootprintTTL, InvokeHostFunction,
                                   RestoreFootprint)
from stellar_sdk.xdr import (ContractDataDurability, Hash, HostFunction,
                             HostFunctionType, Int64, InvokeContractArgs,
                             LedgerEntryData, LedgerEntryType, LedgerFootprint,
                             LedgerKey, LedgerKeyContractCode,
                             LedgerKeyContractData, SCSymbol, SCVal,
                             SCValType, SorobanResources,
                             SorobanTransactionData,
                             SorobanTransactionDataExt, TransactionMeta,
                             Uint32)

PRODUCT = "Vavia"
CONTRACT_ID = os.environ.get("VAVIA_PREORDER_CONTRACT_ID", "")
RPC = os.environ.get("VAVIA_PREORDER_RPC_URL",
                     "https://soroban-testnet.stellar.org")
_rpc = urlparse(RPC)
if not (_rpc.scheme == "https"
        or (_rpc.scheme == "http"
            and _rpc.hostname in ("localhost", "127.0.0.1", "::1"))):
    raise SystemExit("VAVIA_PREORDER_RPC_URL must be https (or localhost)")
STROOPS = 10_000_000
# Contract bounds, mirrored for clear client-side errors. The
# contract stays authoritative.
MIN_PRODUCTION_BPS, MAX_PRODUCTION_BPS = 1000, 7000
MIN_REVIEW_SECS, MAX_REVIEW_SECS = 86400, 14 * 86400
MIN_SHIP_SECS, MAX_SHIP_SECS = 86400, 45 * 86400
MAX_DEADLINE_SECS = 45 * 86400
MAX_UNITS = 1_000_000
DEFAULT_MAX_FEE_STROOPS = 20_000_000  # 2 XLM; campaign entries with variants/code hashes pay persistent rent; override VAVIA_MAX_FEE_STROOPS
# Rent operations legitimately cost more: extending instance+code
# TTL measured about 25.5 XLM per 1,000,000 ledgers on testnet.
DEFAULT_MAX_RENT_FEE_STROOPS = 100_000_000  # 10 XLM
MAX_ENTRY_TTL = 3_110_400  # network config maximum entry TTL
DEFAULT_EXTEND_TO = 1_300_000  # above the contract guarantee threshold
XLM_SAC_TESTNET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"

_server = None

def server():
    global _server
    if _server is None:
        _server = SorobanServer(RPC)
    return _server

class PreorderError(Exception):
    pass

def validate_int(value, label, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, int):
        raise PreorderError(
            f"{label} must be an integer between {minimum} and {maximum}")
    if not minimum <= value <= maximum:
        raise PreorderError(
            f"{label} must be between {minimum} and {maximum}, got {value}")
    return value

def validate_id(campaign_id):
    return validate_int(campaign_id, "campaign_id", 1, 2**64 - 1)

def validate_address(value, label):
    if not isinstance(value, str) or not value.strip():
        raise PreorderError(f"{label} must be a Stellar address")
    try:
        Address(value.strip())
    except Exception:
        raise PreorderError(f"{label} is not a valid Stellar address")
    return value.strip()

def contract_id(explicit=None):
    cid = explicit or os.environ.get("VAVIA_PREORDER_CONTRACT_ID") \
        or CONTRACT_ID
    if not cid:
        raise PreorderError(
            "no contract configured: set VAVIA_PREORDER_CONTRACT_ID")
    return cid

def load_keypair(key_file=None, secret_env=None, role=None):
    """Resolve a signer without ever echoing the secret."""
    secret = None
    if key_file:
        fd = os.open(key_file, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            if st.st_mode & 0o077 or st.st_uid != os.getuid():
                raise PreorderError(
                    "key file must be mode 0600 and owned by you")
            text = os.read(fd, 1_000_000).decode().strip()
        finally:
            os.close(fd)
        try:
            secret = json.loads(text)["secret"]
        except Exception:
            secret = text
    elif secret_env:
        secret = os.environ.get(secret_env)
        if not secret:
            raise PreorderError(
                f"environment variable {secret_env} is not set")
    elif role:
        role_file = os.environ.get(
            f"VAVIA_PREORDER_{role.upper()}_KEY_FILE")
        if not role_file:
            raise PreorderError(f"no key file configured for role {role}")
        return load_keypair(key_file=role_file)
    elif os.environ.get("VAVIA_PREORDER_KEY_FILE"):
        return load_keypair(
            key_file=os.environ["VAVIA_PREORDER_KEY_FILE"])
    if not secret:
        raise PreorderError(
            "no signer configured: pass --key-file/--secret-env or set "
            "VAVIA_PREORDER_<ROLE>_KEY_FILE / VAVIA_PREORDER_KEY_FILE")
    try:
        return Keypair.from_secret(secret)
    except Exception:
        raise PreorderError("invalid signer secret") from None

def build_tx(source_public, fn, args, cid):
    account = server().load_account(source_public)
    host = HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_INVOKE_CONTRACT,
        invoke_contract=InvokeContractArgs(
            contract_address=Address(cid).to_xdr_sc_address(),
            function_name=SCSymbol(fn.encode()), args=args))
    return (TransactionBuilder(account,
                               Network.TESTNET_NETWORK_PASSPHRASE,
                               base_fee=100000)
            .append_operation(InvokeHostFunction(host))
            .set_timeout(300).build())

def _assert_prepared_matches(original, prepared, label):
    """Refuse to sign if RPC prepare changed the intended operation."""
    def fingerprint(tx):
        ops = tx.transaction.operations
        if len(ops) != 1:
            raise PreorderError(f"{label}: prepared transaction must contain exactly one operation")
        op = ops[0]
        body = op.to_xdr_object().body
        # Prepare adds auth entries; the host function is the intent.
        # Comparing the whole body would reject every prepared call
        # that needs authorization.
        invoke_op = getattr(body, "invoke_host_function_op", None)
        intent = invoke_op.host_function.to_xdr() if invoke_op \
            else body.type.to_xdr()
        return (tx.transaction.source.account_id, intent)
    if fingerprint(original) != fingerprint(prepared):
        raise PreorderError(
            f"{label}: prepared transaction does not match the intended "
            "source and operation; refusing to sign")

def invoke(signer, fn, args, cid=None):
    """Submit a contract call; return (tx_hash, native return value).

    A call the contract would reject fails at prepare/simulation and
    raises PreorderError; nothing is submitted in that case.
    """
    cid = contract_id(cid)
    for attempt in range(12):
        intended = build_tx(signer.public_key, fn, args, cid)
        try:
            tx = server().prepare_transaction(intended)
            _assert_prepared_matches(intended, tx, fn)
            break
        except Exception as exc:
            if "queue full" in str(exc) or "retry" in str(exc).lower():
                time.sleep(5 + attempt * 3)
                continue
            raise PreorderError(
                f"{fn} rejected in simulation: {exc}") from exc
    else:
        raise PreorderError(f"{fn}: RPC preflight queue stayed full")
    try:
        fee_cap = int(os.environ.get("VAVIA_MAX_FEE_STROOPS",
                                     str(DEFAULT_MAX_FEE_STROOPS)))
    except ValueError:
        raise PreorderError("VAVIA_MAX_FEE_STROOPS must be an integer")
    if fee_cap <= 0:
        raise PreorderError("VAVIA_MAX_FEE_STROOPS must be positive")
    if tx.transaction.fee > fee_cap:
        raise PreorderError(
            f"prepared fee {tx.transaction.fee} stroops exceeds "
            f"VAVIA_MAX_FEE_STROOPS cap {fee_cap}; a transaction that "
            "triggers a storage TTL top-up pays rent for elapsed "
            "time, so either raise the cap for this call or have an "
            "operator run extend-ttl first")
    tx.sign(signer)
    resp = server().send_transaction(tx)
    final = server().poll_transaction(resp.hash, max_attempts=240)
    if "SUCCESS" not in str(final.status):
        raise PreorderError(
            f"{fn} failed on-chain: {final.status} tx={resp.hash}")
    value = None
    if final.result_meta_xdr:
        meta = TransactionMeta.from_xdr(final.result_meta_xdr)
        soroban = meta.v4.soroban_meta if meta.v4 else meta.v3.soroban_meta
        if soroban and soroban.return_value:
            value = scval.to_native(soroban.return_value)
    return resp.hash, value

def simulate(source_public, fn, args, cid=None):
    cid = contract_id(cid)
    for attempt in range(12):
        tx = build_tx(source_public, fn, args, cid)
        try:
            resp = server().simulate_transaction(tx)
            break
        except Exception as exc:
            if "queue full" in str(exc):
                time.sleep(5 + attempt * 3)
                continue
            raise
    else:
        raise PreorderError(f"simulation of {fn}: RPC queue stayed full")
    if resp.error:
        raise PreorderError(f"simulation of {fn} failed: {resp.error}")
    if not resp.results or not resp.results[0].xdr:
        raise PreorderError(f"simulation of {fn} returned no result")
    from stellar_sdk.xdr import SCVal
    return scval.to_native(SCVal.from_xdr(resp.results[0].xdr))

_sim_source = None

def simulation_source():
    global _sim_source
    if _sim_source:
        return _sim_source
    if os.environ.get("VAVIA_SOURCE"):
        _sim_source = os.environ["VAVIA_SOURCE"]
        return _sim_source
    # Read commands have no network side effects: never create or
    # fund an account just to simulate.
    raise PreorderError(
        "no simulation source: pass --source G..., set VAVIA_SOURCE, "
        "read-only tools never open key files")

def _addr(v):
    return v.address if hasattr(v, "address") else str(v)

def _hex(v):
    return v.hex() if isinstance(v, (bytes, bytearray)) else v

def _status(v):
    if isinstance(v, (list, tuple)):
        v = v[0]
    return str(v)

def campaign_view(value, campaign_id):
    variants = []
    for i, v in enumerate(value.get("variants") or []):
        variants.append({
            "variant_id": i,
            "price_stroops": v["price"],
            "price": str(Decimal(v["price"]) / STROOPS),
            "max_units": v["max_units"],
            "sold_units": v["sold_units"],
            "slots_left": v["max_units"] - v["sold_units"],
        })
    return {
        "id": campaign_id,
        "status": _status(value["status"]),
        "seller": _addr(value["seller"]),
        "arbiter": _addr(value["arbiter"]),
        "fee_recipient": _addr(value["fee_recipient"]),
        "supplier": _addr(value["supplier"])
        if value.get("supplier") else None,
        "production_payee": _addr(value["supplier"])
        if value.get("supplier") else _addr(value["seller"]),
        "variants": variants,
        "min_units": value["min_units"],
        "min_raised_stroops": value.get("min_raised"),
        "max_units": value["max_units"],
        "max_raised_stroops": value.get("max_raised"),
        # Flat per active buyer; target and caps measure product
        # money only, shipping never counts toward them.
        "shipping_flat_stroops": value.get("shipping_flat") or 0,
        "shipping_total_stroops": value.get("shipping_total") or 0,
        "product_raised_stroops": value["total_raised"]
        - (value.get("shipping_total") or 0),
        "soft_cap_met": value["total_units"] >= value["min_units"]
        and value["total_raised"] - (value.get("shipping_total") or 0)
        >= (value.get("min_raised") or 0),
        "deadline": value["deadline"],
        "production_bps": value["production_bps"],
        "review_secs": value["review_secs"],
        "ship_secs": value.get("ship_secs"),
        "production_released_at": value.get("production_released_at"),
        "ship_deadline": (value["production_released_at"]
                          + value["ship_secs"])
        if value.get("production_released_at") and value.get("ship_secs")
        else None,
        "terms_hash": _hex(value["terms_hash"]),
        "total_units": value["total_units"],
        "total_raised_stroops": value["total_raised"],
        "remaining_locked_stroops": value["remaining_locked"],
        "fee_paid_stroops": value["fee_paid"],
        "production_paid_stroops": value["production_paid"],
        "final_paid_stroops": value["final_paid"],
        "refunded_total_stroops": value["refunded_total"],
        "confirmed_units": value["confirmed_units"],
        "shipment_hash": _hex(value["shipment_hash"])
        if value.get("shipment_hash") else None,
        "shipped_at": value["shipped_at"],
        "disputed_by": _addr(value["disputed_by"])
        if value.get("disputed_by") else None,
        "disputed_at": value.get("disputed_at"),
        "dispute_buyer_pool_stroops": value["dispute_buyer_pool"],
        "dispute_seller_paid_stroops": value["dispute_seller_paid"],
        "buyer_count": value.get("buyer_count"),
        "last_update_hash": _hex(value["last_update_hash"])
        if value.get("last_update_hash") else None,
        "last_update_at": value.get("last_update_at"),
        "update_count": value.get("update_count"),
    }

def base(action, cid=None):
    return {"product": PRODUCT, "network": "testnet",
            "contract_id": contract_id(cid), "action": action}

def parse_price(price=None, price_stroops=None):
    if price_stroops is not None:
        if isinstance(price_stroops, bool) \
                or not isinstance(price_stroops, int):
            raise PreorderError("price_stroops must be an integer")
        value = price_stroops
    elif price is not None:
        text = str(price).strip()
        if len(text) > 40 or not text.replace(".", "", 1).isdigit():
            raise PreorderError(f"invalid price: {price!r}")
        try:
            scaled = Decimal(text) * STROOPS
            if scaled != scaled.to_integral_value():
                raise PreorderError(
                    "price must be a whole number of stroops")
            value = int(scaled)
        except (InvalidOperation, ValueError, OverflowError):
            raise PreorderError(f"invalid price: {price!r}")
    else:
        raise PreorderError("price is required (--price or --price-stroops)")
    if value <= 0:
        raise PreorderError("price must be positive")
    return value

def hash_arg(text=None, hex_value=None, label="hash"):
    if hex_value:
        if not isinstance(hex_value, str) or len(hex_value) > 64:
            raise PreorderError(f"{label} must be 32 bytes of hex")
        try:
            raw = bytes.fromhex(hex_value)
        except ValueError:
            raise PreorderError(f"{label} must be 32 bytes of hex")
        if len(raw) != 32:
            raise PreorderError(f"{label} must be 32 bytes of hex")
        if raw == b"\x00" * 32:
            raise PreorderError(f"{label} must not be the zero hash")
        return raw
    if text is None or not isinstance(text, str) or not text.strip():
        raise PreorderError(
            f"{label} must not be empty: pass text or a 32-byte hex hash")
    return hashlib.sha256(text.encode()).digest()

def op_status(campaign_id, source=None, cid=None):
    campaign_id = validate_id(campaign_id)
    contract_id(cid)
    if not source:
        source = simulation_source()
    source = validate_address(source, "source")
    value = simulate(source, "get_campaign",
                     [scval.to_uint64(campaign_id)], cid)
    out = base("status", cid)
    out["campaign"] = campaign_view(value, campaign_id)
    out["simulated"] = True
    return out

def contribution_view(value, campaign_id):
    return {
        "campaign_id": campaign_id,
        "buyer": _addr(value["buyer"]),
        "qty": value["qty"],
        # amount is total paid, shipping included.
        "amount_stroops": value["amount"],
        "shipping_amount_stroops": value.get("shipping_amount") or 0,
        "product_amount_stroops": value["amount"]
        - (value.get("shipping_amount") or 0),
        "variant_qtys": list(value.get("variant_qtys") or []),
        "survey_hash": _hex(value["survey_hash"])
        if value.get("survey_hash") else None,
        "survey_submitted": bool(value.get("survey_hash")),
        "survey_at": value.get("survey_at"),
        "shipment_hash": _hex(value["shipment_hash"])
        if value.get("shipment_hash") else None,
        "shipment_committed": bool(value.get("shipment_hash")),
        "shipment_at": value.get("shipment_at"),
        "refunded": bool(value["refunded"]),
        "confirmed": bool(value["confirmed"]),
        "dispute_claimed": bool(value["dispute_claimed"]),
        "cancelled": bool(value.get("cancelled")),
    }

def op_contribution(campaign_id, buyer, source=None, cid=None):
    campaign_id = validate_id(campaign_id)
    contract_id(cid)
    buyer = validate_address(buyer, "buyer")
    if not source:
        source = simulation_source()
    source = validate_address(source, "source")
    value = simulate(source, "get_contribution",
                     [scval.to_uint64(campaign_id),
                      scval.to_address(buyer)], cid)
    out = base("contribution", cid)
    out["contribution"] = contribution_view(value, campaign_id)
    out["simulated"] = True
    return out

def op_token(source=None, cid=None):
    contract_id(cid)
    if not source:
        source = simulation_source()
    source = validate_address(source, "source")
    value = simulate(source, "token", [], cid)
    out = base("token", cid)
    out["token"] = _addr(value)
    out["simulated"] = True
    return out

def token_balance(address, source, token_id=XLM_SAC_TESTNET):
    return simulate(source, "balance",
                    [scval.to_address(address)], token_id)

def validate_variants(variants):
    """variants: list of (price_stroops, max_units), 1 to 30 entries."""
    if not isinstance(variants, (list, tuple)) \
            or not 1 <= len(variants) <= 30:
        raise PreorderError("variants must list 1 to 30 entries")
    clean = []
    for entry in variants:
        try:
            price, cap = entry
        except Exception:
            raise PreorderError(
                "each variant must be (price_stroops, max_units)")
        price = validate_int(price, "variant price_stroops", 1, 2**127 - 1)
        cap = validate_int(cap, "variant max_units", 1, MAX_UNITS)
        clean.append((price, cap))
    return clean

def op_create(signer, arbiter, price_stroops, min_units,
              max_units, production_bps, review_secs, terms_hash,
              deadline=None, deadline_secs=604800, ship_secs=2592000,
              cid=None, supplier=None, variants=None,
              min_raised_stroops=None, max_raised_stroops=0,
              shipping_flat_stroops=0):
    arbiter = validate_address(arbiter, "arbiter")
    if supplier is not None:
        supplier = validate_address(supplier, "supplier")
        if supplier in (signer.public_key, arbiter):
            raise PreorderError(
                "supplier must differ from seller and arbiter")
    if variants is None:
        price_stroops = validate_int(price_stroops, "price_stroops",
                                     1, 2**127 - 1)
        variants = [(price_stroops, max_units)]
    variants = validate_variants(variants)
    min_units = validate_int(min_units, "min_units", 1, MAX_UNITS)
    max_units = validate_int(max_units, "max_units", 1, MAX_UNITS)
    if max_units < min_units:
        raise PreorderError("max_units must be at least min_units")
    if min_raised_stroops is None:
        min_raised_stroops = min_units * min(p for p, _ in variants)
    min_raised_stroops = validate_int(
        min_raised_stroops, "min_raised_stroops", 1, 2**127 - 1)
    max_raised_stroops = validate_int(
        max_raised_stroops, "max_raised_stroops", 0, 2**127 - 1)
    if max_raised_stroops and max_raised_stroops < min_raised_stroops:
        raise PreorderError(
            "max_raised_stroops must be 0 (no cap) or at least "
            "min_raised_stroops")
    shipping_flat_stroops = validate_int(
        shipping_flat_stroops, "shipping_flat_stroops", 0, 2**127 - 1)
    production_bps = validate_int(production_bps, "production_bps",
                                  MIN_PRODUCTION_BPS, MAX_PRODUCTION_BPS)
    review_secs = validate_int(review_secs, "review_secs",
                               MIN_REVIEW_SECS, MAX_REVIEW_SECS)
    ship_secs = validate_int(ship_secs, "ship_secs",
                             MIN_SHIP_SECS, MAX_SHIP_SECS)
    if not isinstance(terms_hash, (bytes, bytearray)) \
            or len(terms_hash) != 32 or bytes(terms_hash) == b"\x00" * 32:
        raise PreorderError("terms_hash must be 32 nonzero bytes")
    now = int(time.time())
    if deadline is None:
        deadline_secs = validate_int(deadline_secs, "deadline_secs",
                                     1, MAX_DEADLINE_SECS)
        deadline = now + deadline_secs
    else:
        deadline = validate_int(deadline, "deadline", now + 1,
                                now + MAX_DEADLINE_SECS)
    variant_vals = scval.to_vec([
        scval.to_struct({
            "price": scval.to_int128(price),
            "max_units": scval.to_uint32(cap),
            "sold_units": scval.to_uint32(0),
        }) for price, cap in variants])
    tx, campaign_id = invoke(signer, "create_campaign", [
        scval.to_address(signer.public_key),
        scval.to_address(arbiter),
        scval.to_address(supplier) if supplier else scval.to_void(),
        variant_vals,
        scval.to_uint32(min_units),
        scval.to_int128(min_raised_stroops),
        scval.to_uint32(max_units),
        scval.to_int128(max_raised_stroops),
        scval.to_uint64(deadline),
        scval.to_uint32(production_bps),
        scval.to_uint64(review_secs),
        scval.to_uint64(ship_secs),
        scval.to_bytes(bytes(terms_hash)),
        scval.to_int128(shipping_flat_stroops)], cid)
    out = base("create", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "seller": signer.public_key, "arbiter": arbiter,
                "fee_recipient": "deployment-locked official Vavia address",
                "supplier": supplier,
                "variants": [{"variant_id": i, "price_stroops": price,
                              "max_units": cap}
                             for i, (price, cap) in enumerate(variants)],
                "min_units": min_units,
                "min_raised_stroops": min_raised_stroops,
                "max_units": max_units,
                "max_raised_stroops": max_raised_stroops,
                "shipping_flat_stroops": shipping_flat_stroops,
                "deadline": deadline,
                "production_bps": production_bps,
                "review_secs": review_secs,
                "ship_secs": ship_secs,
                "terms_hash": bytes(terms_hash).hex()})
    return out

def op_contribute(signer, campaign_id, qty, cid=None, variant_id=0):
    campaign_id = validate_id(campaign_id)
    qty = validate_int(qty, "qty", 1, MAX_UNITS)
    variant_id = validate_int(variant_id, "variant_id", 0, 29)
    tx, amount = invoke(signer, "contribute", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_uint32(variant_id),
        scval.to_uint32(qty)], cid)
    out = base("contribute", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "buyer": signer.public_key, "variant_id": variant_id,
                "qty": qty, "amount_stroops": amount})
    return out

def validate_cart_items(items):
    """items: 1-8 entries of (variant_id, qty) or dicts with those keys."""
    if not isinstance(items, (list, tuple)) or not 1 <= len(items) <= 30:
        raise PreorderError("cart items must list 1 to 30 entries")
    clean = []
    for entry in items:
        if isinstance(entry, dict):
            entry = (entry.get("variant_id"), entry.get("qty"))
        try:
            variant_id, qty = entry
        except Exception:
            raise PreorderError(
                "each cart item must be (variant_id, qty)")
        variant_id = validate_int(variant_id, "variant_id", 0, 29)
        qty = validate_int(qty, "qty", 1, MAX_UNITS)
        clean.append((variant_id, qty))
    return clean

def op_contribute_cart(signer, campaign_id, items, cid=None):
    campaign_id = validate_id(campaign_id)
    items = validate_cart_items(items)
    # Soroban tuples encode as vecs of their elements.
    item_vals = scval.to_vec([
        scval.to_vec([scval.to_uint32(variant_id), scval.to_uint32(qty)])
        for variant_id, qty in items])
    tx, amount = invoke(signer, "contribute_cart", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        item_vals], cid)
    out = base("contribute-cart", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "buyer": signer.public_key,
                "items": [{"variant_id": variant_id, "qty": qty}
                          for variant_id, qty in items],
                "qty": sum(qty for _, qty in items),
                "amount_stroops": amount})
    return out

def op_signed_simple(signer, action, campaign_id, cid=None):
    campaign_id = validate_id(campaign_id)
    fn = {"refund": "claim_refund",
          "confirm": "confirm_received",
          "dispute": "dispute",
          "claim-dispute-share": "claim_dispute_share",
          "release-production": "release_production",
          "cancel": "cancel_campaign",
          "cancel-contribution": "cancel_contribution"}[action]
    tx, value = invoke(signer, fn, [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id)], cid)
    out = base(action, cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "signer": signer.public_key, "result_stroops": value})
    return out

def op_permissionless(signer, action, campaign_id, cid=None):
    campaign_id = validate_id(campaign_id)
    fn = {"finalize-failed": "finalize_failed",
          "release-final": "release_final",
          "dispute-timeout": "finalize_dispute_timeout",
          "ship-timeout": "finalize_ship_timeout"}[action]
    tx, value = invoke(signer, fn,
                       [scval.to_uint64(campaign_id)], cid)
    out = base(action, cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "signer": signer.public_key, "result_stroops": value})
    return out

def op_ship(signer, campaign_id, shipment_hash, cid=None):
    campaign_id = validate_id(campaign_id)
    if not isinstance(shipment_hash, (bytes, bytearray)) \
            or len(shipment_hash) != 32 \
            or bytes(shipment_hash) == b"\x00" * 32:
        raise PreorderError("shipment_hash must be 32 nonzero bytes")
    tx, _ = invoke(signer, "mark_shipped", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_bytes(bytes(shipment_hash))], cid)
    out = base("ship", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "seller": signer.public_key,
                "shipment_hash": bytes(shipment_hash).hex()})
    return out

def op_resolve(signer, campaign_id, seller_bps, cid=None):
    campaign_id = validate_id(campaign_id)
    seller_bps = validate_int(seller_bps, "seller_bps", 0, 10000)
    tx, value = invoke(signer, "resolve_dispute", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_uint32(seller_bps)], cid)
    out = base("resolve", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "arbiter": signer.public_key,
                "seller_bps": seller_bps,
                "seller_amount_stroops": value,
                "seller_amount_note": "net of the 2 percent fee when "
                "the dispute resolved before production release"})
    return out

def survey_hash_from_payload(payload):
    """Hash a private survey payload for on-chain commitment.

    The payload (name, address, phone) never leaves the buyer's and
    seller's hands; only this hash goes on-chain. A random salt of
    at least 16 characters is required so the hash cannot be
    dictionary-attacked from a guessed address.
    """
    if not isinstance(payload, dict):
        raise PreorderError("survey payload must be a JSON object")
    salt = payload.get("salt")
    if not isinstance(salt, str) or len(salt) < 16:
        raise PreorderError(
            "survey payload needs a random salt of at least 16 "
            "characters, kept off-chain with the survey")
    canonical = json.dumps(payload, sort_keys=True,
                           separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).digest()

def op_submit_survey(signer, campaign_id, survey_hash, cid=None):
    campaign_id = validate_id(campaign_id)
    if not isinstance(survey_hash, (bytes, bytearray)) \
            or len(survey_hash) != 32 \
            or bytes(survey_hash) == b"\x00" * 32:
        raise PreorderError("survey_hash must be 32 nonzero bytes")
    tx, _ = invoke(signer, "submit_survey", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_bytes(bytes(survey_hash))], cid)
    out = base("survey", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "buyer": signer.public_key,
                "survey_hash": bytes(survey_hash).hex(),
                "privacy": "only this salted hash is on-chain; name, "
                "address and phone stay off-chain"})
    return out

def op_post_update(signer, campaign_id, update_hash, cid=None):
    campaign_id = validate_id(campaign_id)
    if not isinstance(update_hash, (bytes, bytearray)) \
            or len(update_hash) != 32 \
            or bytes(update_hash) == b"\x00" * 32:
        raise PreorderError("update_hash must be 32 nonzero bytes")
    tx, _ = invoke(signer, "post_update", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_bytes(bytes(update_hash))], cid)
    out = base("update", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "signer": signer.public_key,
                "update_hash": bytes(update_hash).hex()})
    return out

def op_set_buyer_shipment(signer, campaign_id, buyer, shipment_hash,
                          cid=None):
    campaign_id = validate_id(campaign_id)
    buyer = validate_address(buyer, "buyer")
    if not isinstance(shipment_hash, (bytes, bytearray)) \
            or len(shipment_hash) != 32 \
            or bytes(shipment_hash) == b"\x00" * 32:
        raise PreorderError("shipment_hash must be 32 nonzero bytes")
    tx, _ = invoke(signer, "set_buyer_shipment", [
        scval.to_address(signer.public_key),
        scval.to_uint64(campaign_id),
        scval.to_address(buyer),
        scval.to_bytes(bytes(shipment_hash))], cid)
    out = base("ship-buyer", cid)
    out.update({"tx": tx, "campaign_id": campaign_id,
                "signer": signer.public_key, "buyer": buyer,
                "shipment_hash": bytes(shipment_hash).hex(),
                "privacy": "courier and tracking number stay "
                "off-chain and are shown only to this buyer; only "
                "the salted hash and shipped status are on-chain"})
    return out

def tracking_hash_from_payload(payload):
    """Salted hash of {courier, tracking_number, salt} for chain."""
    if not isinstance(payload, dict) \
            or not payload.get("courier") \
            or not payload.get("tracking_number"):
        raise PreorderError(
            "tracking payload needs courier and tracking_number")
    return survey_hash_from_payload(payload)

def _progress(campaign):
    def pct(done, goal):
        return round(100.0 * done / goal, 2) if goal else None
    return {
        "units": campaign["total_units"],
        "min_units": campaign["min_units"],
        "units_pct_of_soft_cap": pct(campaign["total_units"],
                                     campaign["min_units"]),
        "raised_stroops": campaign["total_raised_stroops"],
        # Progress toward min_raised is product money only.
        "product_raised_stroops": campaign["product_raised_stroops"],
        "shipping_total_stroops": campaign["shipping_total_stroops"],
        "min_raised_stroops": campaign["min_raised_stroops"],
        "raised_pct_of_soft_cap": pct(
            campaign["product_raised_stroops"],
            campaign["min_raised_stroops"] or 0),
        "soft_cap_met": campaign["soft_cap_met"],
        "hard_cap_units": campaign["max_units"],
        "slots_left": campaign["max_units"] - campaign["total_units"],
        "hard_cap_raised_stroops": campaign["max_raised_stroops"],
        "buyer_count": campaign["buyer_count"],
    }

def op_dashboard(campaign_id, source=None, cid=None):
    """Seller/operator dashboard from public on-chain data only."""
    status = op_status(campaign_id, source=source, cid=cid)
    campaign = status["campaign"]
    survey_count = 0
    shipment_count = 0
    if campaign["buyer_count"]:
        export = op_export_orders(campaign_id, source=source, cid=cid)
        survey_count = sum(1 for r in export["orders"]
                           if r["survey_submitted"])
        shipment_count = sum(1 for r in export["orders"]
                             if r["shipment_committed"])
    out = base("dashboard", cid)
    out.update({
        "campaign": campaign,
        "progress": _progress(campaign),
        "variants": campaign["variants"],
        "money": {
            "raised_stroops": campaign["total_raised_stroops"],
            "product_raised_stroops": campaign["product_raised_stroops"],
            "shipping_flat_stroops": campaign["shipping_flat_stroops"],
            "shipping_total_stroops": campaign["shipping_total_stroops"],
            "remaining_locked_stroops":
                campaign["remaining_locked_stroops"],
            "fee_paid_stroops": campaign["fee_paid_stroops"],
            "production_paid_stroops":
                campaign["production_paid_stroops"],
            "production_payee": campaign["production_payee"],
            "final_paid_stroops": campaign["final_paid_stroops"],
            "refunded_total_stroops":
                campaign["refunded_total_stroops"],
        },
        "fulfillment": {
            "update_count": campaign["update_count"],
            "last_update_hash": campaign["last_update_hash"],
            "last_update_at": campaign["last_update_at"],
            "shipment_hash": campaign["shipment_hash"],
            "shipped_at": campaign["shipped_at"],
            "survey_submitted_buyers": survey_count,
            "shipment_committed_buyers": shipment_count,
            "confirmed_units": campaign["confirmed_units"],
            "tracking_privacy": "per-buyer courier and tracking "
            "numbers are private off-chain; dashboard shows counts "
            "only, never every buyer's tracking data",
        },
        "privacy": "public on-chain data only; no name, address, "
        "phone or tracking number is stored on-chain",
        "simulated": True,
    })
    return out

def _fulfillment_status(campaign_status, contribution):
    if contribution["cancelled"]:
        return "cancelled"
    if contribution["refunded"]:
        return "refunded"
    if contribution["confirmed"]:
        return "delivered-confirmed"
    if contribution["shipment_committed"]:
        return "shipped"
    if campaign_status == "Shipped":
        return "shipped-awaiting-confirmation"
    if contribution["survey_submitted"]:
        return "survey-submitted"
    return campaign_status.lower()

def op_receipt(campaign_id, buyer, source=None, cid=None):
    """Buyer receipt: order, variant breakdown, rules, status."""
    campaign = op_status(campaign_id, source=source, cid=cid)["campaign"]
    contribution = op_contribution(
        campaign_id, buyer, source=source, cid=cid)["contribution"]
    lines = []
    for variant, qty in zip(campaign["variants"],
                            contribution["variant_qtys"]):
        if qty:
            lines.append({
                "variant_id": variant["variant_id"],
                "qty": qty,
                "unit_price_stroops": variant["price_stroops"],
                "line_total_stroops": qty * variant["price_stroops"],
            })
    out = base("receipt", cid)
    out.update({
        "campaign_id": campaign_id,
        "buyer": contribution["buyer"],
        "status": campaign["status"],
        "lines": lines,
        "total_qty": contribution["qty"],
        "product_total_stroops": contribution["product_amount_stroops"],
        "shipping_stroops": contribution["shipping_amount_stroops"],
        "total_paid_stroops": contribution["amount_stroops"],
        "survey_submitted": contribution["survey_submitted"],
        "survey_hash": contribution["survey_hash"],
        "fulfillment_status": _fulfillment_status(
            campaign["status"], contribution),
        "shipment_hash": contribution["shipment_hash"],
        "shipment_note": "your courier and tracking number are "
        "private off-chain data shown only to you by the seller; "
        "the chain holds only this salted hash and shipped status",
        "confirmed": contribution["confirmed"],
        "refunded": contribution["refunded"],
        "cancelled": contribution["cancelled"],
        "terms_hash": campaign["terms_hash"],
        "rules": {
            "soft_cap_units": campaign["min_units"],
            "soft_cap_raised_stroops": campaign["min_raised_stroops"],
            "deadline": campaign["deadline"],
            "fee": "2 percent of a successful campaign, paid by "
                   "the seller side; zero fee and 100 percent "
                   "refund if the soft cap is missed",
            "production_bps_of_net": campaign["production_bps"],
            "production_payee": campaign["production_payee"],
            "review_secs": campaign["review_secs"],
            "ship_secs": campaign["ship_secs"],
        },
        "privacy": "receipt shows public order data only; delivery "
        "details stay off-chain behind the survey hash",
        "simulated": True,
    })
    return out

def op_export_orders(campaign_id, source=None, cid=None,
                     private_surveys=None):
    """Order export for production/fulfillment.

    Public rows come from the chain: buyer address, variant
    quantities, amount, status flags, survey hash. Private survey
    details are merged only when the seller passes their local
    survey mapping explicitly; they are never read from the chain
    and never returned by the MCP tool.
    """
    campaign = op_status(campaign_id, source=source, cid=cid)["campaign"]
    if not source:
        source = simulation_source()
    rows = []
    for index in range(campaign["buyer_count"] or 0):
        buyer = simulate(source, "get_buyer_at",
                         [scval.to_uint64(campaign_id),
                          scval.to_uint32(index)], cid)
        buyer = _addr(buyer)
        contribution = op_contribution(
            campaign_id, buyer, source=source, cid=cid)["contribution"]
        row = {
            "buyer": buyer,
            "variant_qtys": contribution["variant_qtys"],
            "total_qty": contribution["qty"],
            "amount_stroops": contribution["amount_stroops"],
            "product_amount_stroops":
                contribution["product_amount_stroops"],
            "shipping_amount_stroops":
                contribution["shipping_amount_stroops"],
            "survey_submitted": contribution["survey_submitted"],
            "survey_hash": contribution["survey_hash"],
            "shipment_committed": contribution["shipment_committed"],
            "fulfillment_status": _fulfillment_status(
                campaign["status"], contribution),
            "confirmed": contribution["confirmed"],
            "refunded": contribution["refunded"],
            "cancelled": contribution["cancelled"],
        }
        if private_surveys is not None:
            row["private_survey"] = private_surveys.get(buyer)
        rows.append(row)
    variant_totals = [v["sold_units"] for v in campaign["variants"]]
    out = base("export-orders", cid)
    out.update({
        "campaign_id": campaign_id,
        "status": campaign["status"],
        "variant_totals": variant_totals,
        "orders": rows,
        "includes_private_surveys": private_surveys is not None,
        "privacy": "buyer addresses, amounts and survey hashes are "
        "public on Stellar; name, address, phone and tracking "
        "numbers are private off-chain data merged only from the "
        "seller's local file when explicitly requested",
        "simulated": True,
    })
    return out

PREPARE_ACTIONS = {
    "refund": ("claim_refund", True),
    "confirm": ("confirm_received", True),
    "dispute": ("dispute", True),
    "claim-dispute-share": ("claim_dispute_share", True),
    "release-production": ("release_production", True),
    "cancel": ("cancel_campaign", True),
    "cancel-contribution": ("cancel_contribution", True),
    "finalize-failed": ("finalize_failed", False),
    "release-final": ("release_final", False),
    "dispute-timeout": ("finalize_dispute_timeout", False),
    "ship-timeout": ("finalize_ship_timeout", False),
}

def op_prepare(action, campaign_id, source, cid=None):
    """Build an unsigned transaction for a human wallet to sign.

    Read-only/prepare path for agents: no key file is loaded and
    nothing is signed or submitted. Simulation result is reported
    so the human sees whether it would succeed right now.
    """
    if action not in PREPARE_ACTIONS:
        raise PreorderError(
            f"prepare action must be one of "
            f"{', '.join(sorted(PREPARE_ACTIONS))}, got {action!r}")
    campaign_id = validate_id(campaign_id)
    source = validate_address(source, "source")
    cid = contract_id(cid)
    fn, needs_caller = PREPARE_ACTIONS[action]
    args = ([scval.to_address(source)] if needs_caller else []) \
        + [scval.to_uint64(campaign_id)]
    tx = build_tx(source, fn, args, cid)
    simulation = {"ok": None, "error": None,
                  "min_resource_fee_stroops": None}
    try:
        resp = server().simulate_transaction(tx)
        simulation["ok"] = not resp.error
        simulation["error"] = resp.error
        simulation["min_resource_fee_stroops"] = \
            int(resp.min_resource_fee) if resp.min_resource_fee else None
        if resp.transaction_data:
            from stellar_sdk.xdr import SorobanTransactionData as _STD
            tx.transaction.soroban_data = _STD.from_xdr(
                resp.transaction_data)
            if simulation["min_resource_fee_stroops"]:
                tx.transaction.fee = 100 \
                    + simulation["min_resource_fee_stroops"]
    except Exception as exc:
        simulation["ok"] = False
        simulation["error"] = str(exc)[:300]
    out = base("prepare", cid)
    out.update({
        "prepare_action": action,
        "contract_function": fn,
        "campaign_id": campaign_id,
        "source": source,
        "unsigned_tx_xdr": tx.to_xdr(),
        "simulation": simulation,
        "note": "unsigned; a human wallet reviews and signs. No "
        "key was loaded and nothing was submitted.",
    })
    return out

def _instance_key(cid):
    return LedgerKey(
        type=LedgerEntryType.CONTRACT_DATA,
        contract_data=LedgerKeyContractData(
            contract=Address(cid).to_xdr_sc_address(),
            key=SCVal(type=SCValType.SCV_LEDGER_KEY_CONTRACT_INSTANCE),
            durability=ContractDataDurability.PERSISTENT))

def _code_key(wasm_hash_hex):
    return LedgerKey(
        type=LedgerEntryType.CONTRACT_CODE,
        contract_code=LedgerKeyContractCode(
            hash=Hash(bytes.fromhex(wasm_hash_hex))))

def _data_key(cid, key_scval):
    return LedgerKey(
        type=LedgerEntryType.CONTRACT_DATA,
        contract_data=LedgerKeyContractData(
            contract=Address(cid).to_xdr_sc_address(),
            key=key_scval,
            durability=ContractDataDurability.PERSISTENT))

def instance_ttl(cid=None):
    """Live instance/code TTL from RPC; wasm_hash None if archived."""
    cid = contract_id(cid)
    resp = server().get_ledger_entries([_instance_key(cid)])
    if not resp.entries:
        return {"contract_id": cid, "archived": True,
                "latest_ledger": resp.latest_ledger,
                "live_until_ledger": None, "remaining_ledgers": None,
                "wasm_hash": None}
    entry = resp.entries[0]
    data = LedgerEntryData.from_xdr(entry.xdr)
    executable = data.contract_data.val.instance.executable
    wasm_hash = executable.wasm_hash.hash.hex() \
        if executable.wasm_hash else None
    return {"contract_id": cid, "archived": False,
            "latest_ledger": resp.latest_ledger,
            "live_until_ledger": entry.live_until_ledger,
            "remaining_ledgers": entry.live_until_ledger
            - resp.latest_ledger,
            "wasm_hash": wasm_hash}

def _submit_footprint_op(signer, operation, footprint, label,
                         max_fee_stroops=None):
    account = server().load_account(signer.public_key)
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE,
                             base_fee=100000)
          .append_operation(operation).set_timeout(300).build())
    tx.transaction.soroban_data = SorobanTransactionData(
        ext=SorobanTransactionDataExt(0),
        resources=SorobanResources(
            footprint=footprint, instructions=Uint32(0),
            disk_read_bytes=Uint32(0), write_bytes=Uint32(0)),
        resource_fee=Int64(0))
    intended = tx
    try:
        tx = server().prepare_transaction(intended)
        _assert_prepared_matches(intended, tx, label)
    except PreorderError:
        raise
    except Exception as exc:
        raise PreorderError(
            f"{label} rejected in simulation: {exc}") from exc
    cap = max_fee_stroops
    if cap is None:
        try:
            cap = int(os.environ.get(
                "VAVIA_MAX_FEE_STROOPS",
                str(DEFAULT_MAX_RENT_FEE_STROOPS)))
        except ValueError:
            raise PreorderError("VAVIA_MAX_FEE_STROOPS must be an integer")
    if cap <= 0:
        raise PreorderError("max fee must be positive")
    if tx.transaction.fee > cap:
        raise PreorderError(
            f"prepared fee {tx.transaction.fee} stroops exceeds cap "
            f"{cap}; pass a higher --max-fee-stroops if this rent "
            "payment is intended")
    fee = tx.transaction.fee
    tx.sign(signer)
    resp = server().send_transaction(tx)
    final = server().poll_transaction(resp.hash, max_attempts=240)
    if "SUCCESS" not in str(final.status):
        raise PreorderError(
            f"{label} failed on-chain: {final.status} tx={resp.hash}")
    return resp.hash, fee

def op_extend_ttl(signer, ledgers_to_extend=DEFAULT_EXTEND_TO,
                  cid=None, max_fee_stroops=None):
    """Top up instance+code TTL; anyone may pay the rent."""
    cid = contract_id(cid)
    ledgers_to_extend = validate_int(
        ledgers_to_extend, "ledgers_to_extend", 1, MAX_ENTRY_TTL)
    before = instance_ttl(cid)
    if before["archived"]:
        raise PreorderError(
            "contract instance is archived; run restore first "
            "(extend-ttl cannot extend an archived entry)")
    keys = [_instance_key(cid)]
    if before["wasm_hash"]:
        keys.append(_code_key(before["wasm_hash"]))
    tx, fee = _submit_footprint_op(
        signer, ExtendFootprintTTL(extend_to=ledgers_to_extend),
        LedgerFootprint(read_only=keys, read_write=[]),
        "extend-ttl", max_fee_stroops)
    out = base("extend-ttl", cid)
    out.update({"tx": tx, "signer": signer.public_key,
                "fee_stroops": fee,
                "ledgers_to_extend": ledgers_to_extend,
                "ttl_before": before, "ttl_after": instance_ttl(cid)})
    return out

def op_restore(signer, campaign_id=None, buyer=None, wasm_hash=None,
               cid=None, max_fee_stroops=None):
    """Restore archived instance/code (and optionally one campaign
    and one contribution entry). Needs the wasm hash when the
    instance entry itself is archived and cannot be read."""
    cid = contract_id(cid)
    keys = [_instance_key(cid)]
    if not wasm_hash:
        wasm_hash = instance_ttl(cid)["wasm_hash"]
    if wasm_hash:
        if not isinstance(wasm_hash, str) or len(wasm_hash) != 64:
            raise PreorderError("wasm_hash must be 64 hex characters")
        try:
            bytes.fromhex(wasm_hash)
        except ValueError:
            raise PreorderError("wasm_hash must be 64 hex characters")
        keys.append(_code_key(wasm_hash))
    if campaign_id is not None:
        campaign_id = validate_id(campaign_id)
        keys.append(_data_key(cid, scval.to_vec(
            [scval.to_symbol("Campaign"),
             scval.to_uint64(campaign_id)])))
        if buyer is not None:
            buyer = validate_address(buyer, "buyer")
            keys.append(_data_key(cid, scval.to_vec(
                [scval.to_symbol("Contribution"),
                 scval.to_uint64(campaign_id),
                 scval.to_address(buyer)])))
    elif buyer is not None:
        raise PreorderError("--buyer needs --id")
    tx, fee = _submit_footprint_op(
        signer, RestoreFootprint(),
        LedgerFootprint(read_only=[], read_write=keys),
        "restore", max_fee_stroops)
    out = base("restore", cid)
    out.update({"tx": tx, "signer": signer.public_key,
                "fee_stroops": fee, "campaign_id": campaign_id,
                "buyer": buyer, "ttl_after": instance_ttl(cid)})
    return out

ROLE_FOR = {"create": "seller", "contribute": "buyer",
            "contribute-cart": "buyer",
            "refund": "buyer", "confirm": "buyer", "dispute": "buyer",
            "claim-dispute-share": "buyer",
            "cancel-contribution": "buyer", "survey": "buyer",
            "ship-buyer": "seller",
            "update": "seller",
            "release-production": "seller", "ship": "seller",
            "cancel": "seller", "resolve": "arbiter",
            "finalize-failed": "seller", "release-final": "seller",
            "dispute-timeout": "seller", "ship-timeout": "seller",
            "extend-ttl": "seller"}

TOOLS = [
    {"name": "vavia_preorder_status",
     "description": "Read a Vavia group preorder campaign by id (simulated, no transaction): progress, target, deadline, locked remainder, fee and stage payouts.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_create",
     "description": "Seller opens a group preorder campaign with immutable terms: 1-8 priced variants with per-variant caps (or one price), soft cap in units and raise, hard cap in units and optionally raise, deadline (max 45 days), production share 1000-7000 bps of net, review 1-14 days, ship window 1-45 days after production release, optional supplier who receives the production release directly. Signs with the configured seller key file.",
     "inputSchema": {"type": "object", "properties": {
         "arbiter": {"type": "string"},
         "supplier": {"type": "string"},
         "price_stroops": {"type": "integer"},
         "variants": {"type": "array", "items": {"type": "object",
             "properties": {"price_stroops": {"type": "integer"},
                            "max_units": {"type": "integer"}},
             "required": ["price_stroops", "max_units"]}},
         "min_units": {"type": "integer"},
         "min_raised_stroops": {"type": "integer"},
         "max_units": {"type": "integer"},
         "max_raised_stroops": {"type": "integer"},
         "shipping_flat_stroops": {"type": "integer"},
         "deadline_secs": {"type": "integer"},
         "production_bps": {"type": "integer"},
         "review_secs": {"type": "integer"},
         "ship_secs": {"type": "integer"},
         "terms": {"type": "string"}},
         "required": ["arbiter",
                      "min_units", "max_units", "production_bps",
                      "review_secs", "terms"]}},
    {"name": "vavia_preorder_contribute",
     "description": "Buyer contributes qty units of one variant (variant_id, default 0); flat shipping is added once if the buyer is not already active. Funds lock in the contract, not with the seller. Signs with the configured buyer key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "variant_id": {"type": "integer"},
         "qty": {"type": "integer"}},
         "required": ["campaign_id", "qty"]}},
    {"name": "vavia_preorder_contribute_cart",
     "description": "Buyer contributes a cart of variant quantities atomically in one transaction; any invalid entry rejects the whole cart. Flat shipping is added once if the buyer is not already active. Signs with the configured buyer key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "items": {"type": "array", "items": {"type": "object",
             "properties": {"variant_id": {"type": "integer"},
                            "qty": {"type": "integer"}},
             "required": ["variant_id", "qty"]}}},
         "required": ["campaign_id", "items"]}},
    {"name": "vavia_preorder_refund",
     "description": "Buyer claims a 100 percent refund from a campaign that missed its minimum by the deadline. No fee is taken.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_release_production",
     "description": "Seller releases production funds after the deadline with the minimum met: 2 percent fee to the fee recipient, production share of the net to the seller, remainder stays locked.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_ship",
     "description": "Seller marks shipment with a locally computed salted shipment hash, starting the buyer review window. Never pass a bare tracking number.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "shipment_hash": {"type": "string"}},
         "required": ["campaign_id", "shipment_hash"]}},
    {"name": "vavia_preorder_confirm",
     "description": "Buyer confirms receipt; when every unit is confirmed the locked remainder releases to the seller.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_release_final",
     "description": "Release the locked remainder to the seller after the review window expires with no dispute.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_dispute",
     "description": "Freeze the remaining locked funds for the named arbiter. Role buyer (default): a contributing buyer disputes after production release or shipment, or an Open campaign only after the seller's 7 day production release window passes in silence, freezing the whole raise. Role seller: the seller disputes after production release or shipment; the seller cannot dispute an Open campaign. Signs with the configured key file for the chosen role.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "role": {"type": "string", "enum": ["buyer", "seller"],
                  "default": "buyer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_resolve",
     "description": "Arbiter splits the frozen remainder: seller_bps is the seller share (the 2 percent fee is cut from it if production never released), the rest is a buyer pool claimed pro-rata. Signs with the configured arbiter key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "seller_bps": {"type": "integer"}},
         "required": ["campaign_id", "seller_bps"]}},
    {"name": "vavia_preorder_claim_dispute_share",
     "description": "Buyer claims their pro-rata share of the dispute buyer pool after resolution or a timeout.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_cancel",
     "description": "Seller cancels a campaign before the first contribution. Signs with the configured seller key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_finalize_failed",
     "description": "Mark a campaign Failed after the deadline below the minimum; buyers then claim full refunds. Permissionless on-chain; the configured seller key pays the network fee.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_dispute_timeout",
     "description": "After 30 days of arbiter silence, turn the frozen remainder into a buyer pool claimed pro-rata. Permissionless on-chain; the configured seller key pays the network fee.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_ship_timeout",
     "description": "After the seller ship window passes with no shipment marked, turn the locked remainder into a buyer pool claimed pro-rata. Permissionless on-chain; the configured seller key pays the network fee.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_extend_ttl",
     "description": "Keeper rent payment: top up the contract instance and code TTL to ledgers_to_extend (default 1300000, about 75 days) so a live campaign never archives before its ship timeout, dispute timeout, or pull claim matures. Permissionless on-chain; the configured seller key pays the rent.",
     "inputSchema": {"type": "object", "properties": {
         "ledgers_to_extend": {"type": "integer"}},
         "required": []}},
    {"name": "vavia_preorder_dashboard",
     "description": "Read-only seller dashboard from public on-chain data: progress against soft cap units and raise, hard cap slots, per-variant sold/cap/price, money locked and paid, fulfillment update and shipment hashes. No private delivery data exists on-chain.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_receipt",
     "description": "Read-only buyer receipt: variant lines, total paid, survey submitted flag and hash, campaign status and the locked rules (soft cap, fee, staged release). Public order data only.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "buyer": {"type": "string"}},
         "required": ["campaign_id", "buyer"]}},
    {"name": "vavia_preorder_export_orders",
     "description": "Read-only public order export for production: per-buyer variant quantities, amounts, status flags and survey hashes, plus variant totals. Private survey details (name, address, phone) are never on-chain and never returned here; the seller merges them locally with the CLI export.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_cancel_contribution",
     "description": "Buyer cancels their whole contribution for a full refund, only before the deadline and before the soft cap is reached; after the soft cap the order is locked. Signs with the configured buyer key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"}},
         "required": ["campaign_id"]}},
    {"name": "vavia_preorder_survey",
     "description": "Buyer commits the salted hash of their private delivery survey after the soft cap is met; name, address and phone stay off-chain, only the hash is public. Pass survey_hash as 64 hex characters computed locally. Signs with the configured buyer key file.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "survey_hash": {"type": "string"}},
         "required": ["campaign_id", "survey_hash"]}},
    {"name": "vavia_preorder_update",
     "description": "Seller posts a production update commitment hash; update text and photos stay off-chain. Signs with the configured seller key file (a locked supplier uses the CLI with their own key).",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "update": {"type": "string"}},
         "required": ["campaign_id", "update"]}},
    {"name": "vavia_preorder_ship_buyer",
     "description": "Seller commits one buyer's salted tracking hash (courier and tracking number stay private off-chain, shown only to that buyer). Pass shipment_hash as 64 hex characters computed locally. Signs with the configured seller key file; a locked supplier uses the CLI with their own key.",
     "inputSchema": {"type": "object", "properties": {
         "campaign_id": {"type": "integer"},
         "buyer": {"type": "string"},
         "shipment_hash": {"type": "string"}},
         "required": ["campaign_id", "buyer", "shipment_hash"]}},
    {"name": "vavia_preorder_prepare",
     "description": "Read-only prepare: build an unsigned transaction XDR for a human wallet to review and sign, with the simulation result. No key file is loaded and nothing is submitted. Actions: refund, confirm, dispute, claim-dispute-share, release-production, cancel, cancel-contribution, finalize-failed, release-final, dispute-timeout, ship-timeout.",
     "inputSchema": {"type": "object", "properties": {
         "action": {"type": "string"},
         "campaign_id": {"type": "integer"},
         "source": {"type": "string"}},
         "required": ["action", "campaign_id", "source"]}},
]

def mcp_call(name, args):
    if not isinstance(args, dict):
        raise PreorderError("tool arguments must be an object")
    known = {tool["name"] for tool in TOOLS}
    if name not in known:
        raise PreorderError(
            f"unknown tool {name!r}; available tools: "
            + ", ".join(sorted(known)))
    action = name.removeprefix("vavia_preorder_").replace("_", "-")
    required = next(tool["inputSchema"].get("required", [])
                    for tool in TOOLS if tool["name"] == name)
    missing = [key for key in required if key not in args]
    if missing:
        raise PreorderError(
            f"{name} missing required argument(s): {', '.join(missing)}")
    if action == "status":
        return op_status(args["campaign_id"])
    if action == "dashboard":
        return op_dashboard(args["campaign_id"])
    if action == "receipt":
        return op_receipt(args["campaign_id"], args["buyer"])
    if action == "export-orders":
        return op_export_orders(args["campaign_id"])
    if action == "prepare":
        return op_prepare(args["action"], args["campaign_id"],
                          args["source"])
    if os.environ.get("VAVIA_MCP_ALLOW_SIGNING") != "1":
        raise PreorderError(
            "MCP signing is disabled by default (read-only/prepare "
            "mode). The operator must set VAVIA_MCP_ALLOW_SIGNING=1 "
            "to enable signing tools.")
    if action == "create" and os.environ.get("VAVIA_MCP_ALLOW_CREATE") != "1":
        raise PreorderError("MCP create needs separate operator opt-in VAVIA_MCP_ALLOW_CREATE=1")
    if action == "extend-ttl" and os.environ.get("VAVIA_MCP_ALLOW_EXTEND_TTL") != "1":
        raise PreorderError("MCP extend-ttl needs separate operator opt-in VAVIA_MCP_ALLOW_EXTEND_TTL=1")
    if action == "resolve" and os.environ.get("VAVIA_MCP_ALLOW_RESOLVE") != "1":
        raise PreorderError("MCP resolve needs separate arbiter opt-in VAVIA_MCP_ALLOW_RESOLVE=1")
    if "campaign_id" in args:
        allow = os.environ.get("VAVIA_MCP_CAMPAIGN_ALLOWLIST", "")
        if not allow:
            raise PreorderError("MCP signing requires VAVIA_MCP_CAMPAIGN_ALLOWLIST")
        allowed = {int(x) for x in allow.split(",") if x.strip()}
        if int(args["campaign_id"]) not in allowed:
            raise PreorderError("campaign_id is not in the operator allowlist")
    if action in ("contribute", "contribute-cart"):
        cap = int(os.environ.get("VAVIA_MCP_MAX_QTY", "10"))
        if action == "contribute":
            items = [(int(args.get("variant_id", 0)),
                      int(args.get("qty", 0)))]
        else:
            items = validate_cart_items(args.get("items"))
        qty = sum(q for _, q in items)
        if qty > cap:
            raise PreorderError(
                f"contribute qty exceeds operator cap VAVIA_MCP_MAX_QTY={cap}")
        value_cap = int(os.environ.get("VAVIA_MCP_MAX_VALUE_STROOPS", "100000000"))
        if value_cap <= 0:
            raise PreorderError("VAVIA_MCP_MAX_VALUE_STROOPS must be positive")
        campaign = op_status(args["campaign_id"])["campaign"]
        variants = campaign.get("variants") or []
        value = 0
        for variant_id, item_qty in items:
            if variant_id < 0 or variant_id >= len(variants):
                raise PreorderError("variant_id is not in the live campaign")
            value += int(variants[variant_id]["price_stroops"]) * item_qty
        # Worst case shipping: charged only if not already active,
        # but the operator cap must bound the largest possible charge.
        value += int(campaign.get("shipping_flat_stroops") or 0)
        if value > value_cap:
            raise PreorderError(
                f"contribute value {value} stroops exceeds operator cap "
                f"VAVIA_MCP_MAX_VALUE_STROOPS={value_cap}")
    if action == "dispute":
        role = args.get("role", "buyer")
        if role not in ("buyer", "seller"):
            raise PreorderError(
                f"dispute role must be 'buyer' or 'seller', got {role!r}")
        signer = load_keypair(role=role)
        return op_signed_simple(signer, "dispute", args["campaign_id"])
    signer = load_keypair(role=ROLE_FOR[action])
    if action == "extend-ttl":
        return op_extend_ttl(
            signer,
            ledgers_to_extend=args.get("ledgers_to_extend",
                                       DEFAULT_EXTEND_TO))
    if action == "create":
        variants = None
        if args.get("variants"):
            variants = [(v["price_stroops"], v["max_units"])
                        for v in args["variants"]]
        return op_create(
            signer, args["arbiter"],
            args.get("price_stroops"), args["min_units"],
            args["max_units"],
            args["production_bps"], args["review_secs"],
            hash_arg(text=args["terms"], label="terms"),
            deadline_secs=args.get("deadline_secs", 604800),
            ship_secs=args.get("ship_secs", 2592000),
            supplier=args.get("supplier"), variants=variants,
            min_raised_stroops=args.get("min_raised_stroops"),
            max_raised_stroops=args.get("max_raised_stroops", 0),
            shipping_flat_stroops=args.get("shipping_flat_stroops", 0))
    if action == "contribute":
        return op_contribute(signer, args["campaign_id"], args["qty"],
                             variant_id=args.get("variant_id", 0))
    if action == "contribute-cart":
        return op_contribute_cart(signer, args["campaign_id"],
                                  args["items"])
    if action == "survey":
        return op_submit_survey(
            signer, args["campaign_id"],
            hash_arg(hex_value=args["survey_hash"], label="survey"))
    if action == "ship-buyer":
        return op_set_buyer_shipment(
            signer, args["campaign_id"], args["buyer"],
            hash_arg(hex_value=args["shipment_hash"],
                     label="shipment"))
    if action == "update":
        return op_post_update(
            signer, args["campaign_id"],
            hash_arg(text=args["update"], label="update"))
    if action == "ship":
        return op_ship(signer, args["campaign_id"],
                       hash_arg(hex_value=args["shipment_hash"], label="shipment"))
    if action == "resolve":
        return op_resolve(signer, args["campaign_id"], args["seller_bps"])
    if action in ("finalize-failed", "release-final",
                  "dispute-timeout", "ship-timeout"):
        return op_permissionless(signer, action, args["campaign_id"])
    return op_signed_simple(signer, action, args["campaign_id"])

def run_mcp():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        method = req.get("method")
        rid = req.get("id")
        if method == "initialize":
            result = {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "vavia-preorder", "version": "1.0"}}
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "tools/call":
            params = req.get("params", {})
            try:
                out = mcp_call(params.get("name", ""),
                               params.get("arguments", {}))
                result = {"content": [{"type": "text",
                                       "text": json.dumps(out)}],
                          "isError": False}
            except Exception as exc:
                result = {"content": [{"type": "text", "text": str(exc)}],
                          "isError": True}
        elif method == "ping":
            result = {}
        else:
            if rid is None:
                continue
            print(json.dumps({"jsonrpc": "2.0", "id": rid, "error": {
                "code": -32601, "message": f"unknown method {method}"}}),
                flush=True)
            continue
        if rid is not None:
            print(json.dumps({"jsonrpc": "2.0", "id": rid,
                              "result": result}), flush=True)

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)

    def signer_args(p):
        p.add_argument("--key-file")
        p.add_argument("--secret-env")

    p = sub.add_parser("status")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--source")
    p = sub.add_parser("contribution")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--buyer", required=True)
    p.add_argument("--source")
    p = sub.add_parser("token")
    p.add_argument("--source")

    p = sub.add_parser("create")
    signer_args(p)
    p.add_argument("--arbiter", required=True)
    p.add_argument("--supplier")
    p.add_argument("--price")
    p.add_argument("--price-stroops", type=int)
    p.add_argument("--variant", action="append", default=[],
                   help="price_stroops:max_units, repeatable, max 8")
    p.add_argument("--min", type=int, required=True)
    p.add_argument("--min-raised-stroops", type=int)
    p.add_argument("--max", type=int, required=True)
    p.add_argument("--max-raised-stroops", type=int, default=0)
    p.add_argument("--shipping-flat-stroops", type=int, default=0,
                   help="flat shipping per active buyer, immutable")
    p.add_argument("--deadline", type=int)
    p.add_argument("--deadline-secs", type=int, default=604800)
    p.add_argument("--production-bps", type=int, required=True)
    p.add_argument("--review-secs", type=int, required=True)
    p.add_argument("--ship-secs", type=int, default=2592000)
    p.add_argument("--terms")
    p.add_argument("--terms-hash")

    p = sub.add_parser("contribute")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--variant", type=int, default=0)
    p.add_argument("--qty", type=int, required=True)

    p = sub.add_parser("contribute-cart")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--item", action="append", default=[],
                   help="variant_id:qty, repeatable, max 8")

    for name in ("refund", "confirm", "dispute", "claim-dispute-share",
                 "release-production", "cancel", "cancel-contribution",
                 "finalize-failed", "release-final",
                 "dispute-timeout", "ship-timeout"):
        p = sub.add_parser(name)
        signer_args(p)
        p.add_argument("--id", type=int, required=True)

    p = sub.add_parser("ship")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--shipment-hash", required=True,
                   help="64 hex salted shipment hash computed locally")

    p = sub.add_parser("resolve")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--seller-bps", type=int, required=True)

    p = sub.add_parser("extend-ttl")
    signer_args(p)
    p.add_argument("--ledgers-to-extend", type=int,
                   default=DEFAULT_EXTEND_TO)
    p.add_argument("--max-fee-stroops", type=int)

    p = sub.add_parser("restore")
    signer_args(p)
    p.add_argument("--id", type=int)
    p.add_argument("--buyer")
    p.add_argument("--wasm-hash")
    p.add_argument("--max-fee-stroops", type=int)

    p = sub.add_parser("dashboard")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--source")
    p = sub.add_parser("receipt")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--buyer", required=True)
    p.add_argument("--source")
    p = sub.add_parser("export-orders")
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--source")
    p.add_argument("--survey-file",
                   help="seller-local JSON mapping buyer address to "
                   "private survey details; merged only with "
                   "--include-private")
    p.add_argument("--include-private", action="store_true",
                   help="explicitly include private survey details "
                   "from --survey-file in the output")
    p.add_argument("--format", choices=("json", "csv"), default="json")
    p = sub.add_parser("survey")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--survey-file",
                   help="local JSON survey payload with salt; only "
                   "its hash goes on-chain")
    p.add_argument("--survey-hash")
    p = sub.add_parser("update")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--update")
    p.add_argument("--update-hash")
    p = sub.add_parser("ship-buyer")
    signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--buyer", required=True)
    p.add_argument("--tracking-file",
                   help="local JSON {courier, tracking_number, "
                   "salt}; only its hash goes on-chain")
    p.add_argument("--shipment-hash")
    p = sub.add_parser("prepare")
    p.add_argument("--action", required=True)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--source", required=True)

    sub.add_parser("mcp")

    args = parser.parse_args(argv)
    if args.cmd == "mcp":
        run_mcp()
        return
    try:
        if args.cmd == "status":
            out = op_status(args.id, source=args.source)
        elif args.cmd == "contribution":
            out = op_contribution(args.id, args.buyer, source=args.source)
        elif args.cmd == "token":
            out = op_token(source=args.source)
        elif args.cmd == "dashboard":
            out = op_dashboard(args.id, source=args.source)
        elif args.cmd == "receipt":
            out = op_receipt(args.id, args.buyer, source=args.source)
        elif args.cmd == "prepare":
            out = op_prepare(args.action, args.id, args.source)
        elif args.cmd == "export-orders":
            private = None
            if args.include_private:
                if not args.survey_file:
                    raise PreorderError(
                        "--include-private needs --survey-file")
                with open(args.survey_file) as fh:
                    private = json.load(fh)
                if not isinstance(private, dict):
                    raise PreorderError(
                        "survey file must map buyer address to "
                        "private survey details")
            out = op_export_orders(args.id, source=args.source,
                                   private_surveys=private)
            if args.format == "csv":
                import csv as _csv
                import io as _io
                buf = _io.StringIO()
                fields = ["buyer", "variant_qtys", "total_qty",
                          "amount_stroops", "survey_submitted",
                          "survey_hash", "confirmed", "refunded",
                          "cancelled"]
                if private is not None:
                    fields.append("private_survey")
                writer = _csv.DictWriter(buf, fieldnames=fields)
                writer.writeheader()
                def csv_cell(value):
                    text = json.dumps(value) if isinstance(
                        value, (list, dict)) else value
                    if isinstance(text, str) and text.lstrip()[:1] in (
                            "=", "+", "-", "@", "|", "%", "\t", "\r"):
                        return "'" + text
                    return text
                for row in out["orders"]:
                    writer.writerow({k: csv_cell(row.get(k)) for k in fields})
                print(buf.getvalue(), end="")
                return
        else:
            if getattr(args, "id", None) is not None:
                validate_id(args.id)
            if args.cmd == "contribute":
                validate_int(args.qty, "qty", 1, MAX_UNITS)
            if args.cmd == "resolve":
                validate_int(args.seller_bps, "seller_bps", 0, 10000)
            if args.cmd == "create":
                if not args.variant:
                    parse_price(args.price, args.price_stroops)
                hash_arg(args.terms, args.terms_hash, "terms")
                validate_int(args.production_bps, "production_bps",
                             MIN_PRODUCTION_BPS, MAX_PRODUCTION_BPS)
                validate_int(args.review_secs, "review_secs",
                             MIN_REVIEW_SECS, MAX_REVIEW_SECS)
                validate_int(args.ship_secs, "ship_secs",
                             MIN_SHIP_SECS, MAX_SHIP_SECS)
            if args.cmd == "ship":
                hash_arg(args.shipment, args.shipment_hash, "shipment")
            signer = load_keypair(key_file=args.key_file,
                                  secret_env=args.secret_env)
            if args.cmd == "create":
                variants = None
                if args.variant:
                    variants = []
                    for spec in args.variant:
                        try:
                            price_s, cap_s = spec.split(":")
                            variants.append((int(price_s), int(cap_s)))
                        except ValueError:
                            raise PreorderError(
                                "--variant must be "
                                "price_stroops:max_units")
                out = op_create(
                    signer, args.arbiter,
                    parse_price(args.price, args.price_stroops)
                    if not variants else None,
                    args.min, args.max, args.production_bps,
                    args.review_secs,
                    hash_arg(args.terms, args.terms_hash, "terms"),
                    deadline=args.deadline,
                    deadline_secs=args.deadline_secs,
                    ship_secs=args.ship_secs,
                    supplier=args.supplier, variants=variants,
                    min_raised_stroops=args.min_raised_stroops,
                    max_raised_stroops=args.max_raised_stroops,
                    shipping_flat_stroops=args.shipping_flat_stroops)
            elif args.cmd == "contribute":
                out = op_contribute(signer, args.id, args.qty,
                                    variant_id=args.variant)
            elif args.cmd == "contribute-cart":
                items = []
                for spec in args.item:
                    try:
                        variant_s, qty_s = spec.split(":")
                        items.append((int(variant_s), int(qty_s)))
                    except ValueError:
                        raise PreorderError(
                            "--item must be variant_id:qty")
                out = op_contribute_cart(signer, args.id, items)
            elif args.cmd == "survey":
                if args.survey_file:
                    with open(args.survey_file) as fh:
                        survey_hash = survey_hash_from_payload(
                            json.load(fh))
                else:
                    survey_hash = hash_arg(
                        hex_value=args.survey_hash, label="survey")
                out = op_submit_survey(signer, args.id, survey_hash)
            elif args.cmd == "ship-buyer":
                if args.tracking_file:
                    with open(args.tracking_file) as fh:
                        shipment_hash = tracking_hash_from_payload(
                            json.load(fh))
                else:
                    shipment_hash = hash_arg(
                        hex_value=args.shipment_hash,
                        label="shipment")
                out = op_set_buyer_shipment(
                    signer, args.id, args.buyer, shipment_hash)
            elif args.cmd == "update":
                out = op_post_update(
                    signer, args.id,
                    hash_arg(args.update, args.update_hash, "update"))
            elif args.cmd == "ship":
                out = op_ship(signer, args.id,
                              hash_arg(hex_value=args.shipment_hash,
                                       label="shipment"))
            elif args.cmd == "resolve":
                out = op_resolve(signer, args.id, args.seller_bps)
            elif args.cmd == "extend-ttl":
                out = op_extend_ttl(
                    signer, ledgers_to_extend=args.ledgers_to_extend,
                    max_fee_stroops=args.max_fee_stroops)
            elif args.cmd == "restore":
                out = op_restore(
                    signer, campaign_id=args.id, buyer=args.buyer,
                    wasm_hash=args.wasm_hash,
                    max_fee_stroops=args.max_fee_stroops)
            elif args.cmd in ("finalize-failed", "release-final",
                              "dispute-timeout", "ship-timeout"):
                out = op_permissionless(signer, args.cmd, args.id)
            else:
                out = op_signed_simple(signer, args.cmd, args.id)
    except (PreorderError, ValueError, KeyError, TypeError,
            OverflowError, OSError) as exc:
        print(json.dumps({"error": str(exc) or exc.__class__.__name__}))
        sys.exit(1)
    except Exception as exc:  # SDK/RPC failures still print JSON
        print(json.dumps(
            {"error": f"{exc.__class__.__name__}: {exc}"[:500]}))
        sys.exit(1)
    print(json.dumps(out))

if __name__ == "__main__":
    main()
