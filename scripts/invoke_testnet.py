#!/usr/bin/env python3
import hashlib, re, sys, time
from stellar_sdk import Keypair, Network, SorobanServer, TransactionBuilder, scval, Address
from stellar_sdk.operation import InvokeHostFunction
from stellar_sdk.xdr import HostFunction, HostFunctionType, InvokeContractArgs, SCSymbol
RPC="https://soroban-testnet.stellar.org"
CONTRACT="CDNOCKTEBYPNBC6GS6GVABF5EVAQFOGFY32AXSJYUBRKF5JCWNJ6RKWM"
CLIENT="GBBC3SVDGBKBGSO2J2NXFJ3CBHHEM2WEBYEA7FSNGRRRU2QNZI2P3V7S"
WORKER="GCMENPOAAMEW24B3NDO5LER4SLU2OAJBH6EEVWUGKAZHLDPSYVB23AIP"
def kp(path):
    t=open(path).read(); m=re.search(r'seed_phrase\s*=\s*"([^"]+)"',t)
    return Keypair.from_mnemonic_phrase(m.group(1))
def call(server, signer, fn, args):
    account=server.load_account(signer.public_key)
    host=HostFunction(type=HostFunctionType.HOST_FUNCTION_TYPE_INVOKE_CONTRACT,
        invoke_contract=InvokeContractArgs(contract_address=Address(CONTRACT).to_xdr_sc_address(),
            function_name=SCSymbol(fn.encode()), args=args))
    tx=(TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_operation(InvokeHostFunction(host)).set_timeout(300).build())
    tx=server.prepare_transaction(tx); tx.sign(signer)
    resp=server.send_transaction(tx); print(fn,"tx",resp.hash)
    final=server.poll_transaction(resp.hash); print(fn,"status",final.status)
    return final
server=SorobanServer(RPC)
client=kp("/home/hatch/.config/stellar/identity/orbit-client.toml")
worker=kp("/home/hatch/.config/stellar/identity/orbit-worker.toml")
terms=hashlib.sha256(b"orbitescrow day1 terms: deliver hash proof").digest()
deadline=int(time.time())+3600
call(server, client, "create", [scval.to_address(CLIENT), scval.to_address(WORKER),
    scval.to_int128(10_000_000), scval.to_uint64(deadline), scval.to_uint64(600),
    scval.to_bytes(terms)])
delivery=hashlib.sha256(b"orbitescrow day1 delivery proof").digest()
call(server, worker, "deliver", [scval.to_uint64(1), scval.to_bytes(delivery)])
call(server, client, "release", [scval.to_uint64(1)])
