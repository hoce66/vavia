#!/usr/bin/env python3
"""OrbitEscrow one-command demo server (Stellar testnet only).

Generates two throwaway demo accounts in .demo/ (gitignored), funds them
with Friendbot, serves web/ and a small JSON API that signs testnet
transactions with the official stellar-sdk. No mainnet, no real funds.
"""
import hashlib, json, os, time, urllib.request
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
CONTRACT_ID = os.environ.get(
    "ORBIT_CONTRACT_ID", "CBY5DBYSIM3YPDVFB74H2YKFFXQ5X5KFL6WF4H33B5Z6OINZRLFI7WCK")
PORT = int(os.environ.get("ORBIT_DEMO_PORT", "8765"))
server = SorobanServer(RPC)


def load_or_create_accounts():
    DEMO_DIR.mkdir(exist_ok=True)
    if CONFIG.exists():
        cfg = json.loads(CONFIG.read_text())
        client = Keypair.from_secret(cfg["client_secret"])
        worker = Keypair.from_secret(cfg["worker_secret"])
        for kp in (client, worker):
            try:
                server.load_account(kp.public_key)
            except Exception:
                fund(kp.public_key)
        return client, worker
    client, worker = Keypair.random(), Keypair.random()
    CONFIG.write_text(json.dumps(
        {"client_secret": client.secret, "worker_secret": worker.secret}, indent=2))
    CONFIG.chmod(0o600)
    for kp in (client, worker):
        fund(kp.public_key)
    return client, worker


def fund(public_key):
    url = f"https://friendbot.stellar.org/?addr={public_key}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "orbitescrow-demo/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                resp.read()
            return
        except Exception:
            if attempt == 2:
                raise
            time.sleep(3)


CLIENT, WORKER = load_or_create_accounts()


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
    _, value = invoke(CLIENT, "get_escrow", [scval.to_uint64(escrow_id)])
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
        "amount_xlm": value["amount"] / 10_000_000,
        "deadline": value["deadline"], "review_secs": value["review_secs"],
        "terms_hash": hexhash(value["terms_hash"]),
        "delivery_hash": hexhash(value["delivery_hash"]) if value.get("delivery_hash") else None,
        "delivered_at": value["delivered_at"],
    }


class Handler(BaseHTTPRequestHandler):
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
        try:
            if parsed.path in ("/", "/index.html"):
                body = (ROOT / "web" / "index.html").read_bytes()
                self.send_response(200)
                self.send_header("content-type", "text/html; charset=utf-8")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            elif parsed.path == "/api/state":
                self.send_json({"contract_id": CONTRACT_ID, "client": CLIENT.public_key,
                                "worker": WORKER.public_key, "network": "testnet"})
            elif parsed.path == "/api/escrow":
                escrow_id = int(parse_qs(parsed.query)["id"][0])
                self.send_json(escrow_view(escrow_id))
            else:
                self.send_json({"error": "not found"}, 404)
        except Exception as exc:
            self.send_json({"error": str(exc)}, 500)

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length", 0))
            data = json.loads(self.rfile.read(length) or b"{}")
            path = urlparse(self.path).path
            if path == "/api/create":
                amount = int(round(float(data["amount_xlm"]) * 10_000_000))
                deadline = int(time.time()) + int(data["minutes"]) * 60
                terms = hashlib.sha256(data["terms"].encode()).digest()
                tx, escrow_id = invoke(CLIENT, "create", [
                    scval.to_address(CLIENT.public_key), scval.to_address(data["worker"]),
                    scval.to_int128(amount), scval.to_uint64(deadline),
                    scval.to_uint64(int(data["review_minutes"]) * 60), scval.to_bytes(terms)])
                self.send_json({"tx": tx, "id": escrow_id})
            elif path == "/api/deliver":
                proof = hashlib.sha256(data["proof"].encode()).digest()
                tx, _ = invoke(WORKER, "deliver",
                               [scval.to_uint64(int(data["id"])), scval.to_bytes(proof)])
                self.send_json({"tx": tx})
            elif path in ("/api/release", "/api/refund", "/api/auto_release"):
                fn = path.rsplit("/", 1)[1]
                signer = CLIENT if fn == "release" else WORKER
                tx, _ = invoke(signer, fn, [scval.to_uint64(int(data["id"]))])
                self.send_json({"tx": tx})
            else:
                self.send_json({"error": "not found"}, 404)
        except Exception as exc:
            self.send_json({"error": str(exc)}, 500)


if __name__ == "__main__":
    print(f"OrbitEscrow demo: http://127.0.0.1:{PORT}")
    print(f"Contract: {CONTRACT_ID}")
    print(f"Client: {CLIENT.public_key}")
    print(f"Worker: {WORKER.public_key}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
