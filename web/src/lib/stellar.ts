import { isConnected, requestAccess, getNetworkDetails, signMessage, signTransaction } from '@stellar/freighter-api';
import {
  Address, BASE_FEE, Contract, Networks, TransactionBuilder,
  nativeToScVal, scValToNative, rpc, xdr,
} from '@stellar/stellar-sdk';

export const CONTRACT_ID = 'CAE2TVROC6A5XT7AN3DFTMYZYUSMRIX2W74NLYACPM4WGTSO4EWQXE6T';
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server(RPC_URL);

export type WalletState = { address: string; network: string } | null;

export async function connectWallet(): Promise<WalletState> {
  const conn = await isConnected();
  if (!conn.isConnected) throw new Error('Varial is not installed in this browser. Install the Varial extension, switch it to Stellar Testnet, then tap Connect Varial again.');
  const access = await requestAccess();
  if (access.error) throw new Error(access.error.message || 'Wallet access was declined.');
  const details = await getNetworkDetails();
  if (details.error) throw new Error(details.error.message || 'Could not read the wallet network.');
  if (details.networkPassphrase !== PASSPHRASE) {
    throw new Error('Switch Varial to Stellar Testnet, then connect again. Vavia never signs on another network here.');
  }
  return { address: access.address, network: details.network };
}

async function assertTestnet() {
  const details = await getNetworkDetails();
  if (details.error || details.networkPassphrase !== PASSPHRASE) {
    throw new Error('Varial is not on Stellar Testnet. Nothing was signed.');
  }
}

export type CartItem = { variantId: number; qty: number };
export type LiveAction =
  | 'contribute' | 'contribute_cart' | 'claim_refund' | 'release_production' | 'confirm_received'
  | 'cancel_contribution' | 'cancel_campaign' | 'dispute'
  | 'release_final' | 'finalize_failed';

function argsFor(action: LiveAction, address: string, campaignId: number, variantId: number, qty: number, cart: CartItem[] = []) {
  const who = new Address(address).toScVal();
  const id = nativeToScVal(BigInt(campaignId), { type: 'u64' });
  switch (action) {
    case 'contribute':
      return [who, id, nativeToScVal(variantId, { type: 'u32' }), nativeToScVal(qty, { type: 'u32' })];
    case 'contribute_cart':
      // Vec<(u32, u32)>: every size and color in one signed transfer.
      return [who, id, xdr.ScVal.scvVec(cart.map((item) => xdr.ScVal.scvVec([
        nativeToScVal(item.variantId, { type: 'u32' }),
        nativeToScVal(item.qty, { type: 'u32' }),
      ])))];
    case 'release_final':
    case 'finalize_failed':
      return [id];
    default:
      return [who, id];
  }
}

export async function invokeLive(
  action: LiveAction, address: string, campaignId: number, variantId = 0, qty = 1, cart: CartItem[] = [],
): Promise<{ hash: string; result: unknown }> {
  await assertTestnet();
  const account = await server.getAccount(address);
  const contract = new Contract(CONTRACT_ID);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(contract.call(action, ...argsFor(action, address, campaignId, variantId, qty, cart)))
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx); // simulation gate: rejects before signing
  const MAX_FEE_STROOPS = 10_000_000; // 1 XLM hard cap, shown to the user before signing
  if (Number(prepared.fee) > MAX_FEE_STROOPS) {
    throw new Error(`Prepared network fee ${prepared.fee} stroops exceeds the 1 XLM cap. Nothing was signed.`);
  }
  const signed = await signTransaction(prepared.toXDR(), { networkPassphrase: PASSPHRASE, address });
  if (signed.error) throw new Error(signed.error.message || 'Signing was declined. Nothing was submitted.');
  const signedTx = TransactionBuilder.fromXDR(signed.signedTxXdr, PASSPHRASE);
  if ('innerTransaction' in signedTx || signedTx.source !== prepared.source || signedTx.operations.length !== 1
      || JSON.stringify(signedTx.operations[0]) !== JSON.stringify(prepared.operations[0])
      || Number(signedTx.fee) > MAX_FEE_STROOPS) {
    throw new Error('Signed transaction does not match the reviewed transaction. Nothing was submitted.');
  }
  const sent = await server.sendTransaction(signedTx);
  if (sent.status === 'ERROR') throw new Error('The network rejected the transaction. Nothing was settled.');
  for (let i = 0; i < 30; i += 1) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === 'SUCCESS') {
      return { hash: sent.hash, result: got.returnValue ? scValToNative(got.returnValue) : null };
    }
    if (got.status === 'FAILED') throw new Error('The transaction failed on testnet. Check the hash on the explorer.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Submitted but not confirmed yet. Hash: ${sent.hash}`);
}

export async function readCampaign(campaignId: number, source: string): Promise<Record<string, unknown>> {
  const account = await server.getAccount(source);
  const contract = new Contract(CONTRACT_ID);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(contract.call('get_campaign', nativeToScVal(BigInt(campaignId), { type: 'u64' })))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  if (!sim.result) throw new Error('No result from simulation.');
  return scValToNative(sim.result.retval) as Record<string, unknown>;
}

export async function contractHealth(): Promise<{ liveUntilLedger: number; latestLedger: number }> {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(CONTRACT_ID).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent(),
  }));
  const res = await server.getLedgerEntries(key);
  const entry = res.entries[0];
  return { liveUntilLedger: entry?.liveUntilLedgerSeq ?? 0, latestLedger: res.latestLedger };
}

export const shortAddress = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`;

function signatureBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const clean = value.trim();
    if (/^[0-9a-fA-F]{128}$/.test(clean)) return Uint8Array.from(clean.match(/../g)!.map((x) => parseInt(x, 16)));
    return Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  }
  if (value && typeof value === 'object' && 'data' in value && Array.isArray((value as {data:unknown}).data)) {
    return Uint8Array.from((value as {data:number[]}).data);
  }
  throw new Error('Varial returned an unreadable signature.');
}

export async function signWalletMessage(message: string, address: string): Promise<{ base64: string; bytes: Uint8Array }> {
  await assertTestnet();
  const signed = await signMessage(message, { networkPassphrase: PASSPHRASE, address });
  if (signed.error || !signed.signedMessage) throw new Error(signed.error?.message || 'Message signing was declined.');
  if (signed.signerAddress && signed.signerAddress !== address) throw new Error('Varial signed with a different wallet.');
  const bytes = signatureBytes(signed.signedMessage);
  return { bytes, base64: btoa(String.fromCharCode(...bytes)) };
}
