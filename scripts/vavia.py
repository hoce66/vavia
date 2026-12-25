#!/usr/bin/env python3
"""Vavia agent surface: JSON CLI and MCP stdio server (Stellar testnet).

Vavia, the payment promise that keeps itself even if the other side
disappears, for human and agent work on Stellar, with ML-DSA approval
on the post-quantum path. This classic surface has no ML-DSA.
Via plus Va (vault): the road to the vault, two Vs for the two sides.
Vavia is the promise layer on top of the deployed v2 escrow contract
(crate name orbit-escrow, kept as the technical contract name):
funds hold against a terms hash, delivery is recorded by hash, and the payment is kept even if one side disappears (release,
auto-release after the review window, refund after the deadline, or
dispute frozen for the named arbiter). This file adds no contract
changes; it only calls the deployed contract.

CLI (every command prints one JSON object):
  vavia.py status --id 8 --source G...
  vavia.py create --key-file client.json --worker G... --arbiter G... \
      --amount 0.1 --review-secs 600 --terms "milestone text"
  vavia.py accept --key-file worker.json --id 9 --expected-arbiter G...
vavia.py deliver --key-file worker.json --id 9 --proof "delivered text"
  vavia.py release|auto-release|refund|dispute --key-file k.json --id 9
  vavia.py resolve --key-file arbiter.json --id 9 --worker-bps 5000
  vavia.py token
  vavia.py muxed --muxed-id 42
  vavia.py mcp        # MCP server on stdio for other agents

Keys are never printed and never taken as a plain CLI argument: use
--key-file (JSON {"secret": "S..."} or a bare secret in a 0600 file)
or --secret-env VAR. For MCP, configure VAVIA_CLIENT_KEY_FILE,
VAVIA_WORKER_KEY_FILE and VAVIA_ARBITER_KEY_FILE in the server
environment (each role fails closed without its own file); tool
calls then name a
role, never a secret.

Environment: VAVIA_CONTRACT_ID (default: deployed v2 testnet
contract), VAVIA_RPC_URL (default: public Soroban testnet RPC).
Testnet only; the network passphrase is pinned to testnet.
"""
import argparse
import hashlib
import json
import os
import sys
import time
import urllib.request
from decimal import Decimal, InvalidOperation
from pathlib import Path

from stellar_sdk import (Address, Keypair, Network, SorobanServer, StrKey,
                         TransactionBuilder, scval)
from stellar_sdk.operation import InvokeHostFunction
from stellar_sdk.xdr import (HostFunction, HostFunctionType,
                             InvokeContractArgs, SCSymbol, TransactionMeta)

PRODUCT = "Vavia"
DEFAULT_CONTRACT_ID = "CADDY3T6FWIMCXCLOC6YUCJS6R2ALRV4MJDJ7LIFZYASCRNQUL7O35U6"
CONTRACT_ID = os.environ.get("VAVIA_CONTRACT_ID", DEFAULT_CONTRACT_ID)
RPC = os.environ.get("VAVIA_RPC_URL", "https://soroban-testnet.stellar.org")
from urllib.parse import urlparse as _urlparse
_rpc = _urlparse(RPC)
if not (_rpc.scheme == "https"
        or (_rpc.scheme == "http"
            and _rpc.hostname in ("localhost", "127.0.0.1", "::1"))):
    raise SystemExit("VAVIA_RPC_URL must be https (or localhost)")
STROOPS = 10_000_000

_server = None


def server():
    global _server
    if _server is None:
        _server = SorobanServer(RPC)
    return _server


class VaviaError(Exception):
    pass


def load_keypair(key_file=None, secret_env=None, role=None):
    """Resolve a signer without ever echoing the secret."""
    secret = None
    if key_file:
        fd = os.open(key_file, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            st = os.fstat(fd)
            if st.st_mode & 0o077 or st.st_uid != os.getuid():
                raise VaviaError("key file must be mode 0600 and owned by you")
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
            raise VaviaError(f"environment variable {secret_env} is not set")
    elif role:
        # Audit D7: an explicit role never falls back to a generic key.
        role_file = os.environ.get(f"VAVIA_{role.upper()}_KEY_FILE")
        if not role_file:
            raise VaviaError(f"no key file configured for role {role}")
        return load_keypair(key_file=role_file)
    elif os.environ.get("VAVIA_KEY_FILE"):
        return load_keypair(key_file=os.environ["VAVIA_KEY_FILE"])
    elif os.environ.get("VAVIA_SECRET"):
        secret = os.environ["VAVIA_SECRET"]
    if not secret:
        raise VaviaError(
            "no signer configured: pass --key-file/--secret-env or set "
            "VAVIA_<ROLE>_KEY_FILE / VAVIA_KEY_FILE / VAVIA_SECRET")
    return Keypair.from_secret(secret)


def build_tx(source_public, fn, args, contract_id=None):
    account = server().load_account(source_public)
    host = HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_INVOKE_CONTRACT,
        invoke_contract=InvokeContractArgs(
            contract_address=Address(contract_id or CONTRACT_ID).to_xdr_sc_address(),
            function_name=SCSymbol(fn.encode()), args=args))
    return (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE,
                               base_fee=100)
            .append_operation(InvokeHostFunction(host))
            .set_timeout(300).build())


def invoke(signer, fn, args, contract_id=None):
    """Submit a contract call; return (tx_hash, native return value)."""
    tx = build_tx(signer.public_key, fn, args, contract_id)
    tx = server().prepare_transaction(tx)
    fee_cap = int(os.environ.get("VAVIA_MAX_FEE_STROOPS", "100000000"))
    if tx.transaction.fee > fee_cap:
        raise VaviaError("prepared fee exceeds VAVIA_MAX_FEE_STROOPS cap")
    tx.sign(signer)
    resp = server().send_transaction(tx)
    final = server().poll_transaction(resp.hash)
    if "SUCCESS" not in str(final.status):
        raise VaviaError(f"{fn} failed on-chain: {final.status} tx={resp.hash}")
    value = None
    if final.result_meta_xdr:
        meta = TransactionMeta.from_xdr(final.result_meta_xdr)
        soroban = meta.v4.soroban_meta if meta.v4 else meta.v3.soroban_meta
        if soroban and soroban.return_value:
            value = scval.to_native(soroban.return_value)
    return resp.hash, value


def simulate(source_public, fn, args, contract_id=None):
    """Read-only contract call via simulation; no transaction is sent."""
    tx = build_tx(source_public, fn, args, contract_id)
    resp = server().simulate_transaction(tx)
    if resp.error:
        print(f"simulation of {fn} failed: {resp.error}", file=sys.stderr)
        raise VaviaError(f"simulation of {fn} failed")
    if not resp.results or not resp.results[0].xdr:
        raise VaviaError(f"simulation of {fn} returned no result")
    from stellar_sdk.xdr import SCVal
    return scval.to_native(SCVal.from_xdr(resp.results[0].xdr))


def escrow_view(value, escrow_id):
    status = value["status"]
    if isinstance(status, (list, tuple)):
        status = status[0]

    def addr(v):
        return v.address if hasattr(v, "address") else str(v)

    def hexhash(v):
        return v.hex() if isinstance(v, (bytes, bytearray)) else v

    return {
        "id": escrow_id, "status": str(status),
        "client": addr(value["client"]), "worker": addr(value["worker"]),
        "arbiter": addr(value["arbiter"]),
        "amount_stroops": value["amount"],
        "amount": str(Decimal(value["amount"]) / STROOPS),
        "deadline": value["deadline"], "review_secs": value["review_secs"],
        "terms_hash": hexhash(value["terms_hash"]),
        "delivery_hash": hexhash(value["delivery_hash"]) if value.get("delivery_hash") else None,
        "delivered_at": value["delivered_at"],
        "disputed_at": value.get("disputed_at", 0),
        "dispute_silence": value.get("dispute_silence", False),
        "accepted": bool(value.get("accepted", False)),
        "pq_scheme": value.get("pq_scheme", 0),
        "pq_key_hash": hexhash(value["pq_key_hash"]) if value.get("pq_key_hash") else None,
    }


def base(action, contract_id=None):
    return {"product": PRODUCT, "network": "testnet",
            "contract_id": contract_id or CONTRACT_ID, "action": action}


def parse_amount(amount=None, amount_stroops=None):
    if amount_stroops is not None:
        if isinstance(amount_stroops, bool) or not isinstance(amount_stroops, int):
            raise VaviaError("amount_stroops must be an integer")
        value = amount_stroops
    elif amount is not None:
        text = str(amount).strip()
        if len(text) > 40 or not text.replace(".", "", 1).isdigit():
            raise VaviaError(f"invalid amount: {amount!r}")
        try:
            scaled = Decimal(text) * STROOPS
            if scaled != scaled.to_integral_value():
                raise VaviaError("amount must be a whole number of stroops")
            value = int(scaled)
        except (InvalidOperation, ValueError, OverflowError):
            raise VaviaError(f"invalid amount: {amount!r}")
    else:
        raise VaviaError("amount is required (--amount or --amount-stroops)")
    if value <= 0:
        raise VaviaError("amount must be positive")
    try:
        cap = int(os.environ.get("VAVIA_MAX_AMOUNT_STROOPS", "1000000000000"))
    except ValueError:
        raise VaviaError("VAVIA_MAX_AMOUNT_STROOPS must be an integer")
    if value > cap:
        raise VaviaError("amount exceeds VAVIA_MAX_AMOUNT_STROOPS cap")
    return value


def hash_arg(text=None, hex_value=None, label="hash"):
    if hex_value:
        if not isinstance(hex_value, str) or len(hex_value) > 64:
            raise VaviaError(f"{label} must be 32 bytes of hex")
        try:
            raw = bytes.fromhex(hex_value)
        except ValueError:
            raise VaviaError(f"{label} must be 32 bytes of hex")
        if len(raw) != 32:
            raise VaviaError(f"{label} must be 32 bytes of hex")
        return raw
    if text is None or not isinstance(text, str):
        raise VaviaError(f"{label}: pass text or a 32-byte hex hash")
    return hashlib.sha256(text.encode()).digest()


# --- Core operations, shared by the CLI and the MCP tools. ---

_sim_source = None


def simulation_source(allow_friendbot=True):
    """A source account for read-only simulation. It never signs and is
    never charged. Order: VAVIA_SOURCE, a configured client key, then an
    ephemeral Friendbot-funded testnet account so status and token work
    with no signer configured at all."""
    global _sim_source
    if _sim_source:
        return _sim_source
    if os.environ.get("VAVIA_SOURCE"):
        _sim_source = os.environ["VAVIA_SOURCE"]
        return _sim_source
    try:
        _sim_source = load_keypair(role="client").public_key
        return _sim_source
    except VaviaError:
        pass
    if not allow_friendbot:
        raise VaviaError("set VAVIA_SOURCE or a client key file for MCP status")
    kp = Keypair.random()
    url = f"https://friendbot.stellar.org/?addr={kp.public_key}"
    req = urllib.request.Request(url, headers={"User-Agent": "vavia/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        resp.read()
    _sim_source = kp.public_key
    return _sim_source


def op_status(escrow_id, source=None, contract_id=None, allow_friendbot=True):
    if not source:
        source = simulation_source(allow_friendbot=allow_friendbot)
    value = simulate(source, "get_escrow", [scval.to_uint64(int(escrow_id))],
                     contract_id)
    out = base("status", contract_id)
    out["escrow"] = escrow_view(value, int(escrow_id))
    out["simulated"] = True
    return out


def op_token(source=None, contract_id=None):
    if not source:
        source = simulation_source()
    value = simulate(source, "token", [], contract_id)
    out = base("token", contract_id)
    out["token"] = value.address if hasattr(value, "address") else str(value)
    out["simulated"] = True
    return out


def op_create(signer, worker, arbiter, amount_stroops, review_secs,
              terms_hash, deadline=None, deadline_secs=3600, contract_id=None):
    if deadline is None:
        deadline = int(time.time()) + int(deadline_secs)
    tx, escrow_id = invoke(signer, "create", [
        scval.to_address(signer.public_key), scval.to_address(worker),
        scval.to_address(arbiter), scval.to_int128(int(amount_stroops)),
        scval.to_uint64(int(deadline)), scval.to_uint64(int(review_secs)),
        scval.to_bytes(terms_hash)], contract_id)
    out = base("create", contract_id)
    out.update({"tx": tx, "escrow_id": escrow_id,
                "client": signer.public_key, "worker": worker,
                "arbiter": arbiter, "amount_stroops": int(amount_stroops),
                "deadline": int(deadline), "review_secs": int(review_secs),
                "terms_hash": terms_hash.hex()})
    return out


def op_accept(signer, escrow_id, expected_arbiter, contract_id=None,
              expected_terms_hash=None, expected_review_secs=None,
              expected_amount_stroops=None):
    """Worker binds the terms hash, arbiter, review window, and amount
    on-chain. The expected arbiter comes from the off-chain agreement
    and is required, so acceptance is never a tautology: if the record
    names a different arbiter than agreed, this refuses before signing.
    Deliver is impossible before this step, so a client-named sybil
    arbiter can never resolve an unaccepted escrow."""
    view = op_status(escrow_id, source=signer.public_key,
                     contract_id=contract_id)["escrow"]
    if expected_arbiter != view["arbiter"]:
        raise VaviaError("record arbiter does not match expected arbiter; refusing to accept")
    if expected_terms_hash and expected_terms_hash != view["terms_hash"]:
        raise VaviaError("record terms hash does not match expected; refusing to accept")
    if expected_review_secs is not None and int(expected_review_secs) != view["review_secs"]:
        raise VaviaError("record review window does not match expected; refusing to accept")
    if expected_amount_stroops is not None and int(expected_amount_stroops) != view["amount_stroops"]:
        raise VaviaError("record amount does not match expected; refusing to accept")
    tx, _ = invoke(signer, "accept", [
        scval.to_uint64(int(escrow_id)),
        scval.to_bytes(bytes.fromhex(view["terms_hash"])),
        scval.to_address(view["arbiter"]),
        scval.to_uint64(view["review_secs"]),
        scval.to_int128(view["amount_stroops"])], contract_id)
    out = base("accept", contract_id)
    out.update({"tx": tx, "escrow_id": int(escrow_id),
                "arbiter": view["arbiter"], "review_secs": view["review_secs"],
                "amount_stroops": view["amount_stroops"],
                "terms_hash": view["terms_hash"]})
    return out


def op_deliver(signer, escrow_id, delivery_hash, contract_id=None):
    tx, _ = invoke(signer, "deliver",
                   [scval.to_uint64(int(escrow_id)),
                    scval.to_bytes(delivery_hash)], contract_id)
    out = base("deliver", contract_id)
    out.update({"tx": tx, "escrow_id": int(escrow_id),
                "delivery_hash": delivery_hash.hex()})
    return out


def op_simple(signer, action, escrow_id, contract_id=None):
    fn = {"auto-release": "auto_release"}.get(action, action)
    tx, _ = invoke(signer, fn, [scval.to_uint64(int(escrow_id))], contract_id)
    out = base(action, contract_id)
    out.update({"tx": tx, "escrow_id": int(escrow_id),
                "signer": signer.public_key})
    return out


def op_resolve(signer, escrow_id, worker_bps, contract_id=None):
    if not 0 <= int(worker_bps) <= 10000:
        raise VaviaError("worker_bps must be between 0 and 10000")
    tx, _ = invoke(signer, "resolve_dispute",
                   [scval.to_uint64(int(escrow_id)),
                    scval.to_uint32(int(worker_bps))], contract_id)
    out = base("resolve", contract_id)
    out.update({"tx": tx, "escrow_id": int(escrow_id),
                "worker_bps": int(worker_bps)})
    return out


def op_muxed(muxed_id, contract_id=None):
    """CAP-84: derive the W (muxed contract) form of the contract id.

    Honest limits, verified against the deployed contract: the W form
    is only accepted where a contract declares a MuxedAddress argument
    (for example the Stellar Asset Contract transfer `to`). Vavia's
    parties are plain Address parameters, so a W address cannot be a
    client/worker/arbiter and cannot invoke the contract. Sending
    tokens directly to the W form lands them in the contract pool
    with the muxed id in the transfer event; that is NOT escrow
    funding and the contract has no sweep, so do not send funds there.
    """
    cid = contract_id or CONTRACT_ID
    raw = StrKey.decode_contract(cid)
    w = StrKey.encode_muxed_contract(raw + int(muxed_id).to_bytes(8, "big"))
    out = base("muxed", contract_id)
    out.update({
        "muxed_id": int(muxed_id), "muxed_contract_address": w,
        "warning": ("W form is for MuxedAddress arguments only (e.g. SAC "
                    "transfer attribution). It cannot be a Vavia party "
                    "or invoke the contract, and tokens sent to it are "
                    "not escrow funding and cannot be swept.")})
    return out


# --- MCP stdio server (JSON-RPC 2.0, newline-delimited). ---

_mcp_session_spent = 0
ROLE_FOR = {"create": "client", "accept": "worker", "deliver": "worker", "release": "client",
            "auto-release": "worker", "refund": "worker",
            "dispute": "client", "resolve": "arbiter"}

TOOLS = [
    {"name": "vavia_status",
     "description": "Read a Vavia escrow by id (simulated, no transaction).",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"},
         "source": {"type": "string", "description": "Optional G... source account for simulation"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_create",
     "description": "Client funds a milestone escrow: hold until delivery, auto-release if the client goes silent, refund if undelivered by the deadline, dispute freezes for the arbiter.",
     "inputSchema": {"type": "object", "properties": {
         "worker": {"type": "string"}, "arbiter": {"type": "string"},
         "amount": {"type": "string", "description": "Decimal amount in the contract token, e.g. \"0.1\""},
         "review_secs": {"type": "integer"},
         "deadline_secs": {"type": "integer", "description": "Seconds from now, default 3600"},
         "terms": {"type": "string", "description": "Terms text; its SHA-256 is stored on-chain"}},
         "required": ["worker", "arbiter", "amount", "review_secs", "terms"]}},
    {"name": "vavia_accept",
     "description": "Worker accepts the terms hash, arbiter, review window, and amount on-chain. Required before deliver. expected_arbiter must come from the off-chain agreement; a record naming a different arbiter is refused before signing.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"},
         "expected_arbiter": {"type": "string", "description": "Arbiter address from the off-chain agreement"},
         "expected_terms_hash": {"type": "string"},
         "expected_review_secs": {"type": "integer"},
         "expected_amount_stroops": {"type": "integer"}},
         "required": ["escrow_id", "expected_arbiter"]}},
    {"name": "vavia_deliver",
     "description": "Worker records the SHA-256 hash of the delivered work on-chain.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"},
         "proof": {"type": "string", "description": "Delivered text; its SHA-256 is recorded"},
         "delivery_hash": {"type": "string", "description": "Or a 32-byte hex hash directly"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_release",
     "description": "Client releases the held payment to the worker.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_auto_release",
     "description": "Anyone triggers payment to the worker after delivery plus the review window (client silent).",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_refund",
     "description": "Refund the client when the deadline passed with no delivery.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_dispute",
     "description": "Client disputes a delivery inside the review window; payment freezes for the arbiter.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"}},
         "required": ["escrow_id"]}},
    {"name": "vavia_resolve",
     "description": "Arbiter splits a disputed escrow; worker_bps is the worker share in basis points.",
     "inputSchema": {"type": "object", "properties": {
         "escrow_id": {"type": "integer"},
         "worker_bps": {"type": "integer"}},
         "required": ["escrow_id", "worker_bps"]}},
]


def _mcp_int(args, key, lo=0, hi=2**64 - 1):
    value = args.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or not (lo <= value <= hi):
        raise VaviaError(f"{key} must be an integer in range")
    return value


def call_tool(name, args):
    if not isinstance(args, dict):
        raise VaviaError("arguments must be an object")
    action = name.removeprefix("vavia_").replace("_", "-")
    if action not in ("status", "create", "accept", "deliver", "release",
                      "auto-release", "refund", "dispute", "resolve"):
        raise VaviaError(f"unknown tool {name}")
    if action in ("status", "accept", "deliver", "release", "auto-release", "refund",
                  "dispute", "resolve"):
        args = dict(args, escrow_id=_mcp_int(args, "escrow_id"))
    if action == "resolve":
        args = dict(args, worker_bps=_mcp_int(args, "worker_bps", 0, 10_000))
    if action == "create":
        args = dict(args, review_secs=_mcp_int(args, "review_secs", 1, 30 * 86400))
        if "deadline_secs" in args:
            args = dict(args, deadline_secs=_mcp_int(args, "deadline_secs", 1, 60 * 86400))
        for key in ("worker", "arbiter", "amount", "terms"):
            if not isinstance(args.get(key), str) or len(args[key]) > 10_000:
                raise VaviaError(f"{key} must be a short string")
    if action == "status":
        return op_status(args["escrow_id"], source=args.get("source"), allow_friendbot=False)
    signer = load_keypair(role=ROLE_FOR[action])  # role is fixed per action, never caller-chosen
    if action == "create":
        amount_stroops = parse_amount(amount=args["amount"])
        global _mcp_session_spent
        session_cap = int(os.environ.get(
            "VAVIA_MCP_SESSION_CAP_STROOPS", "1000000000000"))
        if _mcp_session_spent + amount_stroops > session_cap:
            raise VaviaError("MCP session amount cap exceeded")
        _mcp_session_spent += amount_stroops
        return op_create(
            signer, args["worker"], args["arbiter"],
            amount_stroops, args["review_secs"],
            hash_arg(text=args["terms"], label="terms"),
            deadline_secs=args.get("deadline_secs", 3600))
    if action == "accept":
        if not isinstance(args.get("expected_arbiter"), str):
            raise VaviaError("expected_arbiter from the off-chain agreement is required")
        return op_accept(signer, args["escrow_id"], args["expected_arbiter"],
                         expected_terms_hash=args.get("expected_terms_hash"),
                         expected_review_secs=args.get("expected_review_secs"),
                         expected_amount_stroops=args.get("expected_amount_stroops"))
    if action == "deliver":
        return op_deliver(signer, args["escrow_id"], hash_arg(
            text=args.get("proof"), hex_value=args.get("delivery_hash"),
            label="delivery_hash"))
    if action == "resolve":
        return op_resolve(signer, args["escrow_id"], args["worker_bps"])
    return op_simple(signer, action, args["escrow_id"])


def run_mcp(stdin=None, stdout=None):
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout

    def send(obj):
        stdout.write(json.dumps(obj) + "\n")
        stdout.flush()

    while True:
        line = stdin.readline(1_000_001)
        if not line:
            break
        if len(line) > 1_000_000:
            while line and not line.endswith("\n"):
                line = stdin.readline(1_000_001)
            continue
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        method, mid = msg.get("method"), msg.get("id")
        params = msg.get("params") or {}
        if not isinstance(params, dict):
            params = {}
        if method == "initialize":
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": params.get("protocolVersion", "2024-11-05"),
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "vavia", "version": "1.0.0"}}})
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
        elif method == "tools/call" and mid is not None:
            try:
                result = call_tool(params["name"], params.get("arguments") or {})
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "content": [{"type": "text",
                                 "text": json.dumps(result, indent=2)}],
                    "isError": False}})
            except VaviaError as exc:
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "content": [{"type": "text",
                                 "text": json.dumps({"error": str(exc)})}],
                    "isError": True}})
            except Exception:
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "content": [{"type": "text",
                                 "text": json.dumps({"error": "internal error"}) }],
                    "isError": True}})
        elif mid is not None:
            send({"jsonrpc": "2.0", "id": mid, "error": {
                "code": -32601, "message": f"method not found: {method}"}})
        # Notifications (no id) need no reply.


# --- CLI. ---

def main(argv=None):
    parser = argparse.ArgumentParser(prog="vavia", description=__doc__)
    parser.add_argument("--contract-id", default=None,
                        help="override VAVIA_CONTRACT_ID")
    sub = parser.add_subparsers(dest="command", required=True)

    def signer_args(p):
        p.add_argument("--key-file")
        p.add_argument("--secret-env")
        p.add_argument("--role")

    p = sub.add_parser("status"); p.add_argument("--id", type=int, required=True)
    p.add_argument("--source")
    p = sub.add_parser("token"); p.add_argument("--source")
    p = sub.add_parser("create"); signer_args(p)
    p.add_argument("--worker", required=True)
    p.add_argument("--arbiter", required=True)
    p.add_argument("--amount"); p.add_argument("--amount-stroops", type=int)
    p.add_argument("--review-secs", type=int, required=True)
    p.add_argument("--deadline", type=int)
    p.add_argument("--deadline-secs", type=int, default=3600)
    p.add_argument("--terms"); p.add_argument("--terms-hash")
    p = sub.add_parser("accept"); signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--expected-arbiter", required=True,
                   help="arbiter address from the off-chain agreement")
    p = sub.add_parser("deliver"); signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--proof"); p.add_argument("--delivery-hash")
    for name in ("release", "auto-release", "refund", "dispute"):
        p = sub.add_parser(name); signer_args(p)
        p.add_argument("--id", type=int, required=True)
    p = sub.add_parser("resolve"); signer_args(p)
    p.add_argument("--id", type=int, required=True)
    p.add_argument("--worker-bps", type=int, required=True)
    p = sub.add_parser("muxed"); p.add_argument("--muxed-id", type=int, required=True)
    sub.add_parser("mcp")

    args = parser.parse_args(argv)
    cid = args.contract_id
    try:
        if args.command == "mcp":
            run_mcp()
            return 0
        if args.command == "status":
            out = op_status(args.id, source=args.source, contract_id=cid)
        elif args.command == "token":
            out = op_token(source=args.source, contract_id=cid)
        elif args.command == "muxed":
            out = op_muxed(args.muxed_id, contract_id=cid)
        else:
            signer = load_keypair(args.key_file, args.secret_env,
                                  role=args.role or ROLE_FOR[args.command])
            if args.command == "create":
                out = op_create(
                    signer, args.worker, args.arbiter,
                    parse_amount(args.amount, args.amount_stroops),
                    args.review_secs,
                    hash_arg(args.terms, args.terms_hash, "terms"),
                    deadline=args.deadline,
                    deadline_secs=args.deadline_secs, contract_id=cid)
            elif args.command == "accept":
                out = op_accept(signer, args.id, args.expected_arbiter, cid)
            elif args.command == "deliver":
                out = op_deliver(signer, args.id, hash_arg(
                    args.proof, args.delivery_hash, "delivery_hash"), cid)
            elif args.command == "resolve":
                out = op_resolve(signer, args.id, args.worker_bps, cid)
            else:
                out = op_simple(signer, args.command, args.id, cid)
    except Exception as exc:
        print(json.dumps({"product": PRODUCT, "error": str(exc)}),
              file=sys.stderr)
        return 1
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
