#!/usr/bin/env python3
"""Vavia one-command demo server (Stellar testnet only).

Generates three throwaway demo accounts in .demo/ (gitignored), funds them
with Friendbot, serves web/ and a small JSON API that signs testnet
transactions with the official stellar-sdk. No mainnet, no real funds.
"""
import hashlib, json, os, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from stellar_sdk import Keypair, Network, SorobanServer, TransactionBuilder, scval, Address
from stellar_sdk.operation import InvokeHostFunction
from stellar_sdk.xdr import HostFunction, HostFunctionType, InvokeContractArgs, SCSymbol, TransactionMeta

ROOT = Path(__file__).resolve().parent.parent
DEMO_DIR = ROOT / ".demo"
CONFIG = DEMO_DIR / "config.json"
RPC = "https://soroban-testnet.stellar.org"
# Current v2 deployment: dispute + arbiter, hybrid ML-DSA-65 release
# and dispute, proof-of-possession, no auto-release bypass.
CONTRACT_ID = os.environ.get(
    "VAVIA_CONTRACT_ID", "CADDY3T6FWIMCXCLOC6YUCJS6R2ALRV4MJDJ7LIFZYASCRNQUL7O35U6")
PORT = int(os.environ.get("VAVIA_DEMO_PORT", "8765"))
server = SorobanServer(RPC)


def load_or_create_accounts():
    DEMO_DIR.mkdir(exist_ok=True, mode=0o700)
    DEMO_DIR.chmod(0o700)
    if CONFIG.exists() and not CONFIG.is_symlink():
        CONFIG.chmod(0o600)
        fd = os.open(CONFIG, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd) as fh:
            cfg = json.loads(fh.read())
        client = Keypair.from_secret(cfg["client_secret"])
        worker = Keypair.from_secret(cfg["worker_secret"])
        if "arbiter_secret" in cfg:
            arbiter = Keypair.from_secret(cfg["arbiter_secret"])
        else:
            arbiter = Keypair.random()
            cfg["arbiter_secret"] = arbiter.secret
            fd = os.open(CONFIG, os.O_WRONLY | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as fh:
                fh.write(json.dumps(cfg, indent=2))
        for kp in (client, worker, arbiter):
            try:
                server.load_account(kp.public_key)
            except Exception:
                fund(kp.public_key)
        return client, worker, arbiter
    client, worker, arbiter = Keypair.random(), Keypair.random(), Keypair.random()
    fd = os.open(CONFIG, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps(
            {"client_secret": client.secret, "worker_secret": worker.secret,
             "arbiter_secret": arbiter.secret}, indent=2))
    for kp in (client, worker, arbiter):
        fund(kp.public_key)
    return client, worker, arbiter


def fund(public_key):
    url = f"https://friendbot.stellar.org/?addr={public_key}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "vavia-demo/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                resp.read()
            return
        except Exception:
            if attempt == 2:
                raise
            time.sleep(3)


CLIENT, WORKER, ARBITER = load_or_create_accounts()
SESSION_ESCROWS = set()
SESSION_SPENT_XLM = [0.0]
SESSION_LOCK = threading.Lock()


def ensure_funded(kp):
    try:
        server.load_account(kp.public_key)
    except Exception:
        fund(kp.public_key)


def invoke(signer, fn, args):
    ensure_funded(signer)
    account = server.load_account(signer.public_key)
    host = HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_INVOKE_CONTRACT,
        invoke_contract=InvokeContractArgs(
            contract_address=Address(CONTRACT_ID).to_xdr_sc_address(),
            function_name=SCSymbol(fn.encode()), args=args))
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
          .append_operation(InvokeHostFunction(host)).set_timeout(300).build())
    tx = server.prepare_transaction(tx)
    if tx.transaction.fee > 100_000_000:
        raise RuntimeError("prepared fee exceeds demo cap")
    tx.sign(signer)
    resp = server.send_transaction(tx)
    final = server.poll_transaction(resp.hash)
    if "SUCCESS" not in str(final.status):
        raise RuntimeError(f"{fn} failed: {final.status}")
    value = None
    if final.result_meta_xdr:
        meta = TransactionMeta.from_xdr(final.result_meta_xdr)
        soroban = meta.v4.soroban_meta if meta.v4 else meta.v3.soroban_meta
        if soroban and soroban.return_value:
            value = scval.to_native(soroban.return_value)
    return resp.hash, value


def escrow_view(escrow_id):
    # Audit D1: reads simulate only, never sign or submit.
    account = server.load_account(CLIENT.public_key)
    host = HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_INVOKE_CONTRACT,
        invoke_contract=InvokeContractArgs(
            contract_address=Address(CONTRACT_ID).to_xdr_sc_address(),
            function_name=SCSymbol(b"get_escrow"),
            args=[scval.to_uint64(escrow_id)]))
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
          .append_operation(InvokeHostFunction(host)).set_timeout(300).build())
    resp = server.simulate_transaction(tx)
    if resp.error or not resp.results:
        raise RuntimeError("escrow not found")
    from stellar_sdk.xdr import SCVal
    value = scval.to_native(SCVal.from_xdr(resp.results[0].xdr))
    # stellar-sdk decodes contract structs to dicts and enums to lists/tuples.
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
        "arbiter": addr(value["arbiter"]), "pq_scheme": value.get("pq_scheme", 0),
        "amount_xlm": value["amount"] / 10_000_000,
        "deadline": value["deadline"], "review_secs": value["review_secs"],
        "terms_hash": hexhash(value["terms_hash"]),
        "delivery_hash": hexhash(value["delivery_hash"]) if value.get("delivery_hash") else None,
        "delivered_at": value["delivered_at"],
        "pq_key_hash": hexhash(value["pq_key_hash"]) if value.get("pq_key_hash") else None,
        "accepted": bool(value.get("accepted", False)),
    }


def accept_escrow(worker, escrow_id):
    """Worker binds the recorded terms hash, arbiter, review window,
    and amount on-chain. Required before deliver; a mismatch reverts."""
    view = escrow_view(escrow_id)
    return invoke(worker, "accept", [
        scval.to_uint64(int(escrow_id)),
        scval.to_bytes(bytes.fromhex(view["terms_hash"])),
        scval.to_address(view["arbiter"]),
        scval.to_uint64(view["review_secs"]),
        scval.to_int128(int(view["amount_xlm"] * 10_000_000))])


class Handler(BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, *args):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            host = self.headers.get("host", "")
            if host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
                return self.send_json({"error": "bad host"}, 403)
        try:
            if parsed.path in ("/", "/index.html"):
                body = (ROOT / "web" / "index.html").read_bytes()
                self.send_response(200)
                self.send_header("content-type", "text/html; charset=utf-8")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif parsed.path.startswith("/assets/"):
                assets = (ROOT / "web" / "assets").resolve()
                target = (assets / parsed.path.removeprefix("/assets/")).resolve()
                if assets not in target.parents or not target.is_file():
                    self.send_json({"error": "not found"}, 404)
                else:
                    body = target.read_bytes()
                    types = {".png": "image/png", ".jpg": "image/jpeg",
                             ".jpeg": "image/jpeg", ".svg": "image/svg+xml",
                             ".webp": "image/webp", ".ico": "image/x-icon"}
                    self.send_response(200)
                    self.send_header("content-type",
                                     types.get(target.suffix.lower(),
                                               "application/octet-stream"))
                    self.send_header("content-length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
            elif parsed.path == "/api/state":
                self.send_json({"contract_id": CONTRACT_ID, "client": CLIENT.public_key,
                                "worker": WORKER.public_key, "arbiter": ARBITER.public_key,
                                "network": "testnet"})
            elif parsed.path == "/api/escrow":
                escrow_id = int(parse_qs(parsed.query)["id"][0])
                self.send_json(escrow_view(escrow_id))
            else:
                self.send_json({"error": "not found"}, 404)
        except Exception as exc:
            print(f"demo GET error: {exc}", file=sys.stderr)
            self.send_json({"error": "request failed"}, 500)

    def do_POST(self):
        try:
            host = self.headers.get("host", "")
            origin = self.headers.get("origin", "")
            if host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
                return self.send_json({"error": "bad host"}, 403)
            if origin and origin not in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"):
                return self.send_json({"error": "bad origin"}, 403)
            length = int(self.headers.get("content-length", 0))
            if length < 0 or length > 65536:
                return self.send_json({"error": "body too large"}, 413)
            data = json.loads(self.rfile.read(length) or b"{}")
            path = urlparse(self.path).path
            if path == "/api/create":
                if data.get("worker") not in (None, WORKER.public_key):
                    return self.send_json({"error": "demo worker only"}, 400)
                if data.get("arbiter") not in (None, ARBITER.public_key):
                    return self.send_json({"error": "demo arbiter only"}, 400)
                # Validate everything before reserving session cap, so a
                # malformed request cannot leak the reservation.
                amt = data["amount_xlm"]
                if isinstance(amt, bool) or not isinstance(amt, (int, float)) \
                        or not (0 < amt <= 10):
                    return self.send_json({"error": "demo amount cap is 10 XLM"}, 400)
                amount = int(round(amt * 10_000_000))
                minutes, review = data["minutes"], data["review_minutes"]
                if not all(isinstance(v, int) and not isinstance(v, bool)
                           and 0 < v <= 60 * 24 * 30 for v in (minutes, review)):
                    return self.send_json({"error": "bad minutes"}, 400)
                if not isinstance(data["terms"], str) or not data["terms"]:
                    return self.send_json({"error": "terms required"}, 400)
                deadline = int(time.time()) + minutes * 60
                terms = hashlib.sha256(data["terms"].encode()).digest()
                with SESSION_LOCK:
                    if SESSION_SPENT_XLM[0] + amt > 50:
                        return self.send_json({"error": "demo session cap is 50 XLM"}, 400)
                    SESSION_SPENT_XLM[0] += amt
                try:
                    tx, escrow_id = invoke(CLIENT, "create", [
                        scval.to_address(CLIENT.public_key), scval.to_address(data.get("worker") or WORKER.public_key),
                        scval.to_address(data.get("arbiter") or ARBITER.public_key),
                        scval.to_int128(amount), scval.to_uint64(deadline),
                        scval.to_uint64(review * 60), scval.to_bytes(terms)])
                except Exception:
                    with SESSION_LOCK:
                        SESSION_SPENT_XLM[0] -= amt
                    raise
                with SESSION_LOCK:
                    SESSION_ESCROWS.add(int(escrow_id))
                self.send_json({"tx": tx, "id": escrow_id})
            elif path in ("/api/deliver", "/api/release", "/api/refund",
                          "/api/auto_release", "/api/dispute",
                          "/api/claim_dispute_timeout", "/api/escalate_silence",
                          "/api/resolve_dispute") and not (
                            isinstance(data.get("id"), int)
                            and not isinstance(data.get("id"), bool)
                            and data["id"] in SESSION_ESCROWS):
                return self.send_json({"error": "escrow not created in this demo session"}, 403)
            elif path == "/api/deliver":
                if not escrow_view(int(data["id"]))["accepted"]:
                    accept_escrow(WORKER, int(data["id"]))
                proof = hashlib.sha256(data["proof"].encode()).digest()
                tx, _ = invoke(WORKER, "deliver",
                               [scval.to_uint64(int(data["id"])), scval.to_bytes(proof)])
                self.send_json({"tx": tx})
            elif path in ("/api/release", "/api/refund", "/api/auto_release",
                          "/api/dispute", "/api/claim_dispute_timeout",
                          "/api/escalate_silence"):
                fn = path.rsplit("/", 1)[1]
                signer = CLIENT if fn in ("release", "dispute") else WORKER
                tx, _ = invoke(signer, fn, [scval.to_uint64(int(data["id"]))])
                self.send_json({"tx": tx})
            elif path == "/api/resolve_dispute":
                bps = data["worker_bps"]
                if not isinstance(bps, int) or isinstance(bps, bool):
                    return self.send_json({"error": "worker_bps out of range"}, 400)
                if not (0 <= bps <= 10000):
                    return self.send_json({"error": "worker_bps out of range"}, 400)
                tx, _ = invoke(ARBITER, "resolve_dispute",
                               [scval.to_uint64(int(data["id"])), scval.to_uint32(bps)])
                self.send_json({"tx": tx})
            else:
                self.send_json({"error": "not found"}, 404)
        except Exception as exc:
            print(f"demo POST error: {exc}", file=sys.stderr)
            self.send_json({"error": "request failed"}, 500)


if __name__ == "__main__":
    print(f"Vavia demo: http://127.0.0.1:{PORT}")
    print(f"Contract: {CONTRACT_ID}")
    print(f"Client: {CLIENT.public_key}")
    print(f"Worker: {WORKER.public_key}")
    print(f"Arbiter: {ARBITER.public_key}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
