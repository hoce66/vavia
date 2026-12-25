#!/usr/bin/env python3
"""Deploy the Vavia escrow contract (crate orbit-escrow) to Stellar testnet via RPC (proxy-friendly).
Reads the deployer seed phrase from the Stellar CLI identity file;
never prints it. Usage: deploy_testnet.py <wasm> <identity.toml>"""
import hashlib, os, re, sys
from stellar_sdk import Keypair, Network, SorobanServer, TransactionBuilder, scval, Address
from stellar_sdk.operation import InvokeHostFunction
from stellar_sdk.xdr import (HostFunction, HostFunctionType, CreateContractArgsV2,
    ContractIDPreimage, ContractIDPreimageType, ContractIDPreimageFromAddress,
    ContractExecutable, ContractExecutableType, Hash, Uint256)

RPC = "https://soroban-testnet.stellar.org"
TOKEN = os.environ.get("VAVIA_TOKEN", "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC")  # native XLM SAC, testnet

def load_keypair(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        if st.st_mode & 0o077 or st.st_uid != os.getuid():
            raise SystemExit("identity file must be mode 0600 and owned by you")
        text = os.read(fd, 1_000_000).decode()
    finally:
        os.close(fd)
    m = re.search(r'seed_phrase\s*=\s*"([^"]+)"', text)
    if m: return Keypair.from_mnemonic_phrase(m.group(1))
    m = re.search(r'secret_key\s*=\s*"(S[A-Z2-7]+)"', text)
    if m: return Keypair.from_secret(m.group(1))
    raise SystemExit("no seed_phrase/secret_key in identity file")

def submit(server, kp, host_fn):
    account = server.load_account(kp.public_key)
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
          .append_operation(InvokeHostFunction(host_fn)).set_timeout(300).build())
    tx = server.prepare_transaction(tx)
    if tx.transaction.fee > int(os.environ.get("VAVIA_MAX_FEE_STROOPS", "100000000")):
        raise SystemExit("prepared fee exceeds cap")
    tx.sign(kp)
    resp = server.send_transaction(tx)
    print("sent", resp.hash, resp.status)
    final = server.poll_transaction(resp.hash)
    print("final", final.status)
    if str(final.status) not in ("SUCCESS", "GetTransactionStatus.SUCCESS"):
        raise SystemExit(f"tx failed: {final}")
    return resp.hash, final

def main():
    wasm_path, identity = sys.argv[1], sys.argv[2]
    kp = load_keypair(identity)
    print("deployer", kp.public_key)
    wasm = open(wasm_path, "rb").read()
    wasm_hash = hashlib.sha256(wasm).digest()
    print("wasm_hash", wasm_hash.hex())
    server = SorobanServer(RPC)
    print("health", server.get_health().status)
    up_hash, _ = submit(server, kp, HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_UPLOAD_CONTRACT_WASM, wasm=wasm))
    print("upload_tx", up_hash)
    salt = os.urandom(32)
    preimage = ContractIDPreimage(
        type=ContractIDPreimageType.CONTRACT_ID_PREIMAGE_FROM_ADDRESS,
        from_address=ContractIDPreimageFromAddress(
            address=Address(kp.public_key).to_xdr_sc_address(), salt=Uint256(salt)))
    args = CreateContractArgsV2(
        contract_id_preimage=preimage,
        executable=ContractExecutable(
            type=ContractExecutableType.CONTRACT_EXECUTABLE_WASM, wasm_hash=Hash(wasm_hash)),
        constructor_args=[scval.to_address(TOKEN)])
    create_hash, final = submit(server, kp, HostFunction(
        type=HostFunctionType.HOST_FUNCTION_TYPE_CREATE_CONTRACT_V2, create_contract_v2=args))
    print("deploy_tx", create_hash)
    from stellar_sdk.xdr import TransactionMeta
    meta = TransactionMeta.from_xdr(final.result_meta_xdr)
    rv = meta.v4.soroban_meta.return_value if meta.v4 else meta.v3.soroban_meta.return_value
    print("contract_id", scval.to_native(rv).address)

if __name__ == "__main__":
    main()
